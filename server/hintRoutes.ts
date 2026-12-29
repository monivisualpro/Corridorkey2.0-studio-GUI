import crypto from 'node:crypto';
import type { Express, NextFunction, Request, Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import type { AppContext } from './app';
import { UploadError } from './clips';
import { ensureDir } from './env';
import { ValidationError } from './errors';
import { depthKey, grabFrame, readAll, makeKeyHintVideo, makeMaskVideo, normalizeDepthKey, normalizeKey, screenKey, takeToHintArgs, type ScreenKeyParams } from './hintmate';
import { encodeGrayPng } from './refine';
import { ensureScript } from './passes';
import { probeVideo, resolvePython, run } from './system';
import { normalizePoints, normalizeWand, wandSelect } from './wand';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ASSET = /^[0-9a-f]{8}$/i;

type Wrap = (fn: (req: Request, res: Response) => Promise<unknown> | unknown) => (req: Request, res: Response, next: NextFunction) => void;

export function mountHintMate(app: Express, ctx: AppContext, wrap: Wrap): void {
  const clipOrThrow = (id: string) => {
    if (!UUID.test(id)) throw new UploadError(404, 'Clip not found.');
    const clip = ctx.clips.get(id);
    if (!clip) throw new UploadError(404, 'Clip not found.');
    return clip;
  };

  /** The browser preview of the clip, its real pixel size, and one decoded frame of it. */
  const framesOf = async (clipId: string, frameRaw: unknown) => {
    const clip = clipOrThrow(clipId);
    if (clip.proxy !== 'ready') throw new ValidationError('The preview of this clip is not ready yet. Try again in a moment.');
    const proxy = ctx.clips.proxyPath(clipId);
    const cfg = ctx.config.get();
    const probe = await probeVideo(proxy, cfg);
    if (!probe || !probe.width || !probe.height) throw new ValidationError('The preview video of this clip could not be read.');
    const last = Math.max(0, (clip.frames || probe.frames || 1) - 1);
    const frame = Math.min(last, Math.max(0, Math.round(Number(frameRaw ?? 0)) || 0));
    return { clip, proxy, probe, frame, cfg };
  };

  const hintDir = (clipId: string) => ensureDir(path.join(ctx.clips.dir(clipId), 'hintmate'));

  const prune = (dir: string) => {
    try {
      const files = fs.readdirSync(dir).map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
      for (const x of files.slice(40)) fs.rmSync(path.join(dir, x.f), { force: true });
    } catch {
      /* best effort */
    }
  };

  // ---- screen-colour key of one frame, as a PNG for the painter to start from
  app.post('/api/clips/:id/hint-mate/key', wrap(async (req, res) => {
    const body = (req.body ?? {}) as { frame?: number; key?: unknown };
    const params = normalizeKey(body.key);
    const { clip, proxy, probe, frame, cfg } = await framesOf(req.params.id, body.frame);
    const rgb = await grabFrame(cfg.ffmpegBin, proxy, frame, clip.fps || probe.fps, probe.width, probe.height);
    const result = screenKey(rgb, probe.width, probe.height, params);
    if (!result.screen) {
      return res.json({ url: null, width: probe.width, height: probe.height, frame, screen: null, coverage: 0, note: `No ${typeof params.screen === 'string' ? params.screen : 'matching'} screen was found in this frame. Pick the screen colour with the eyedropper, or change the screen colour.` });
    }
    const key = crypto.createHash('sha1').update(JSON.stringify({ params, frame, s: result.screen })).digest('hex').slice(0, 16);
    const dir = hintDir(clip.id);
    const name = `key_${key}.png`;
    fs.writeFileSync(path.join(dir, name), encodeGrayPng(result.mask, probe.width, probe.height));
    prune(dir);
    res.json({ url: `/media/clips/${clip.id}/hintmate/${name}`, width: probe.width, height: probe.height, frame, screen: result.screen, coverage: result.coverage });
  }));

  // ---- eyedropper: the colour under a point of one frame (average of a small square)
  app.post('/api/clips/:id/hint-mate/sample', wrap(async (req, res) => {
    const body = (req.body ?? {}) as { frame?: number; x?: number; y?: number };
    const x = Number(body.x);
    const y = Number(body.y);
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) throw new ValidationError('x and y must be between 0 and 1.');
    const { clip, proxy, probe, frame, cfg } = await framesOf(req.params.id, body.frame);
    const rgb = await grabFrame(cfg.ffmpegBin, proxy, frame, clip.fps || probe.fps, probe.width, probe.height);
    const cx = Math.min(probe.width - 1, Math.round(x * (probe.width - 1)));
    const cy = Math.min(probe.height - 1, Math.round(y * (probe.height - 1)));
    let r = 0, g = 0, b = 0, n = 0;
    for (let yy = Math.max(0, cy - 2); yy <= Math.min(probe.height - 1, cy + 2); yy++) {
      for (let xx = Math.max(0, cx - 2); xx <= Math.min(probe.width - 1, cx + 2); xx++) {
        const i = (yy * probe.width + xx) * 3;
        r += rgb[i]; g += rgb[i + 1]; b += rgb[i + 2]; n++;
      }
    }
    res.json({ r: Math.round(r / n), g: Math.round(g / n), b: Math.round(b / n) });
  }));

  // ---- click to select: magic wand (always) or SAM 2.1 (when its model is installed)
  app.post('/api/clips/:id/hint-mate/select', wrap(async (req, res) => {
    const body = (req.body ?? {}) as { frame?: number; method?: string; points?: unknown; box?: unknown; key?: unknown };
    if (body.method !== undefined && body.method !== 'wand' && body.method !== 'sam2' && body.method !== 'sam3') throw new ValidationError('Unknown selection method. Use "wand", "sam2" or "sam3".');
    const method = body.method === 'sam3' ? 'sam3' : body.method === 'sam2' ? 'sam2' : 'wand';
    const rawText = (body as { text?: unknown }).text;
    const prompt = typeof rawText === 'string' ? rawText.trim().slice(0, 200) : '';
    if (method === 'sam3') {
      if (!prompt) throw new ValidationError('Describe the subject in a few words first, for example "the person in red".');
      if (!ctx.acks.has('sam3')) throw new ValidationError('SAM 3 has the SAM License and a gated download. Tick "I have read the licence" in the Smart select panel first.');
    }
    const points = normalizePoints(body.points ?? []);
    let box: number[] | null = null;
    if (body.box !== undefined && body.box !== null) {
      const b = body.box as unknown[];
      if (!Array.isArray(b) || b.length !== 4 || !b.every((v) => typeof v === 'number' && v >= 0 && v <= 1) || (b[2] as number) <= (b[0] as number) || (b[3] as number) <= (b[1] as number)) {
        throw new ValidationError('box must be [x0, y0, x1, y1] between 0 and 1, with x1 > x0 and y1 > y0.');
      }
      box = b as number[];
    }
    if (points.length === 0 && !box && method !== 'sam3') throw new ValidationError('Click the subject first.');
    const { clip, proxy, probe, frame, cfg } = await framesOf(req.params.id, body.frame);
    const dir = hintDir(clip.id);
    const hash = crypto.createHash('sha1').update(JSON.stringify({ method, points, box, prompt, k: body.key, frame })).digest('hex').slice(0, 16);
    const name = `key_${hash}.png`;
    let coverage = 0;
    if (method === 'wand') {
      if (!points.some((p) => p.positive)) throw new ValidationError('Click the subject (not only outside it).');
      const rgb = await grabFrame(cfg.ffmpegBin, proxy, frame, clip.fps || probe.fps, probe.width, probe.height);
      const r = wandSelect(rgb, probe.width, probe.height, points, normalizeWand(body.key));
      fs.writeFileSync(path.join(dir, name), encodeGrayPng(r.mask, probe.width, probe.height));
      coverage = r.coverage;
    } else {
      const synthetic = process.env.CK_SEGMENT_BACKEND === 'synthetic';
      if (method === 'sam2' && !synthetic && !fs.existsSync(path.join(cfg.engineDir, 'vfms', 'sam2', 'sam2.1_hiera_small.pt'))) {
        throw new ValidationError('The SAM 2 model is not downloaded. Open Models, "Optional models", and download Meta SAM 2.1 (small). Or use the magic wand.');
      }
      const img = path.join(dir, `frame_${hash}.png`);
      const t = Math.max(0, (frame + 0.5) / Math.max(1, clip.fps || probe.fps));
      const f = await run(cfg.ffmpegBin, ['-y', '-v', 'error', '-ss', String(t), '-i', proxy, '-frames:v', '1', img], { timeoutMs: 60_000 });
      if (f.error || f.code !== 0 || !fs.existsSync(img)) throw new ValidationError('That frame could not be read from the preview video.');
      const py = await resolvePython(cfg);
      const out = path.join(dir, name);
      const args = [...py.preArgs, ensureScript('ck_segment.py'), '--image', img, '--points', JSON.stringify(points.map((p) => ({ x: p.x, y: p.y, label: p.positive ? 1 : 0 }))), '--box', JSON.stringify(box), '--out', out, '--engine_dir', cfg.engineDir, '--backend', synthetic ? 'synthetic' : method, ...(method === 'sam3' ? ['--text', prompt] : [])];
      const r = await readAll(py.command, args, 180_000, { cwd: cfg.engineDir, env: { ...process.env, PYTHONUNBUFFERED: '1', CUDA_VISIBLE_DEVICES: cfg.cudaDevice, ...(method === 'sam3' && ctx.hfToken.get() ? { HF_TOKEN: ctx.hfToken.get()!.token } : {}) } });
      fs.rmSync(img, { force: true });
      const text = `${r.out.toString()}\n${r.err}`;
      if (r.code !== 0 || !fs.existsSync(out)) {
        const line = `${r.out.toString()}\n${r.err}`.split('\n').reverse().find((l) => /error/i.test(l)) ?? `${method === 'sam3' ? 'SAM 3' : 'SAM 2'} stopped unexpectedly.`;
        throw new ValidationError(line.replace(/^error:\s*/i, '').trim());
      }
      const m = /coverage ([\d.]+)/.exec(text);
      coverage = m ? Number(m[1]) : 0;
    }
    prune(dir);
    res.json({ url: `/media/clips/${clip.id}/hintmate/${name}`, width: probe.width, height: probe.height, frame, screen: null, coverage, method });
  }));

  // ---- keyframes: paint a hint on a few frames and let the motion of the picture carry it to the rest
  const kfDir = (clipId: string) => ensureDir(path.join(ctx.clips.dir(clipId), 'keyframes'));
  const kfList = (clipId: string): number[] => {
    const dir = path.join(ctx.clips.dir(clipId), 'keyframes');
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).map((f) => /^kf_(\d{1,7})\.png$/.exec(f)?.[1]).filter((x): x is string => !!x).map(Number).sort((a, b) => a - b);
  };
  const frameParam = (clipId: string, v: unknown): number => {
    const clip = clipOrThrow(clipId);
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0 || n >= Math.max(1, clip.frames)) throw new ValidationError(`frame must be a whole number from 0 to ${Math.max(0, clip.frames - 1)}.`);
    return n;
  };

  app.get('/api/clips/:id/hint-mate/keyframes', wrap(async (req, res) => {
    clipOrThrow(req.params.id);
    res.json({ frames: kfList(req.params.id) });
  }));
  app.post('/api/clips/:id/hint-mate/keyframes', wrap(async (req, res) => {
    const frame = frameParam(req.params.id, req.query.frame);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req as AsyncIterable<Buffer>) {
      size += c.length;
      if (size > 20 * 1024 * 1024) throw new ValidationError('That keyframe image is too large.');
      chunks.push(c);
    }
    const buf = Buffer.concat(chunks);
    if (buf.length < 8 || !buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) throw new ValidationError('A keyframe must be a PNG image.');
    fs.writeFileSync(path.join(kfDir(req.params.id), `kf_${frame}.png`), buf);
    res.status(201).json({ frames: kfList(req.params.id) });
  }));
  app.delete('/api/clips/:id/hint-mate/keyframes/:frame', wrap(async (req, res) => {
    const frame = frameParam(req.params.id, req.params.frame);
    fs.rmSync(path.join(kfDir(req.params.id), `kf_${frame}.png`), { force: true });
    res.json({ frames: kfList(req.params.id) });
  }));
  app.get('/media/clips/:id/hintmate/keyframe/:frame', (req, res) => {
    if (!UUID.test(req.params.id) || !/^\d{1,7}$/.test(req.params.frame)) return res.status(404).end();
    const p = path.join(ctx.clips.dir(req.params.id), 'keyframes', `kf_${Number(req.params.frame)}.png`);
    if (!fs.existsSync(p)) return res.status(404).end();
    res.type('image/png').sendFile(p);
  });
  app.post('/api/clips/:id/hint-mate/propagate', wrap(async (req, res) => {
    const { clip, proxy, probe, cfg } = await framesOf(req.params.id, 0);
    const frames = kfList(clip.id);
    if (frames.length === 0) throw new ValidationError('Add at least one keyframe first: paint the subject on a frame and press "Add as keyframe".');
    const dir = hintDir(clip.id);
    const out = path.join(dir, `propagate_${Date.now()}.mp4`);
    const py = await resolvePython(cfg);
    const keyframes = JSON.stringify(frames.map((f) => ({ frame: f, mask: path.join(ctx.clips.dir(clip.id), 'keyframes', `kf_${f}.png`) })));
    const args = [...py.preArgs, ensureScript('ck_propagate.py'), '--video', proxy, '--keyframes', keyframes, '--out', out, '--width', String(probe.width), '--height', String(probe.height), '--fps', String(clip.fps || probe.fps), '--ffmpeg_bin', cfg.ffmpegBin];
    try {
      const r = await readAll(py.command, args, 60 * 60_000, { cwd: cfg.engineDir });
      const text = `${r.out.toString()}\n${r.err}`;
      if (r.code !== 0 || !fs.existsSync(out)) {
        const line = text.split('\n').reverse().find((l) => /error|No module/i.test(l)) ?? 'The hint could not be carried across the clip.';
        throw new ValidationError(/No module named/.test(line) ? 'The engine\'s Python is missing numpy or OpenCV. Open Setup and run "Install engine".' : line.replace(/^error:\s*/i, '').trim());
      }
      const hint = await ctx.clips.replaceHintFromFile(clip.id, 'video', out, 'hint-mate-keyframes.mp4');
      res.json({ hint, clip: ctx.clips.get(clip.id), keyframes: frames.length });
    } finally {
      fs.rmSync(out, { force: true });
    }
  }));

  // ---- make the key the current hint: one frame (first-frame hint) or the whole clip (hint video)
  app.post('/api/clips/:id/hint-mate/key-apply', wrap(async (req, res) => {
    const body = (req.body ?? {}) as { frame?: number; key?: unknown; kind?: string };
    const kind = body.kind === 'video' ? 'video' : body.kind === 'first_frame' ? 'first_frame' : null;
    if (!kind) throw new ValidationError('kind must be "first_frame" or "video".');
    const params: ScreenKeyParams = normalizeKey(body.key);
    const { clip, proxy, probe, frame, cfg } = await framesOf(req.params.id, body.frame);
    const fps = clip.fps || probe.fps;
    const sample = await grabFrame(cfg.ffmpegBin, proxy, frame, fps, probe.width, probe.height);
    const first = screenKey(sample, probe.width, probe.height, params);
    if (!first.screen) throw new ValidationError('No screen colour was found in this frame, so there is nothing to key. Pick the screen colour first.');
    const tmp = ensureDir(path.join(ctx.clips.dir(clip.id), 'hintmate'));
    if (kind === 'first_frame') {
      const file = path.join(tmp, `apply_${Date.now()}.png`);
      fs.writeFileSync(file, encodeGrayPng(first.mask, probe.width, probe.height));
      try {
        const hint = await ctx.clips.replaceHintFromFile(clip.id, 'first_frame', file, 'hint-mate-screen.png');
        return res.json({ hint, clip: ctx.clips.get(clip.id), screen: first.screen, coverage: first.coverage });
      } finally {
        fs.rmSync(file, { force: true });
      }
    }
    const file = path.join(tmp, `apply_${Date.now()}.mp4`);
    try {
      const made = await makeKeyHintVideo({ ffmpeg: cfg.ffmpegBin, video: proxy, out: file, w: probe.width, h: probe.height, fps, params, screen: first.screen });
      const hint = await ctx.clips.replaceHintFromFile(clip.id, 'video', file, 'hint-mate-screen.mp4');
      res.json({ hint, clip: ctx.clips.get(clip.id), screen: made.screen, frames: made.frames });
    } finally {
      fs.rmSync(file, { force: true });
    }
  }));

  // ---- depth slice as a hint: the subject is whatever lies in a band of the depth pass
  const depthOf = async (clipId: string, runId: unknown, frameRaw: unknown) => {
    const clip = clipOrThrow(clipId);
    const run = typeof runId === 'string' && UUID.test(runId) ? ctx.passes.get(runId) : undefined;
    if (!run || run.clipId !== clip.id) throw new ValidationError('Make the depth pass for this clip first (Passes).');
    const file = run.status === 'completed' ? ctx.passes.previewFile(run.id, 'depth') : null;
    if (!file) throw new ValidationError('That pass run has no depth pass. Make passes with Depth switched on.');
    const cfg = ctx.config.get();
    const probe = await probeVideo(file, cfg);
    if (!probe || !probe.width || !probe.height) throw new ValidationError('The depth preview could not be read.');
    const frame = Math.max(0, Math.round(Number(frameRaw ?? 0)) || 0);
    const rel = frame - run.startFrame;
    if (rel < 0 || rel >= run.totalFrames) {
      throw new ValidationError(`The depth pass covers frames ${run.startFrame + 1} to ${run.startFrame + run.totalFrames}. Move to a frame inside that range.`);
    }
    return { clip, run, file, probe, frame, rel, cfg, fps: clip.fps || probe.fps };
  };

  app.post('/api/clips/:id/hint-mate/depth', wrap(async (req, res) => {
    const body = (req.body ?? {}) as { runId?: string; frame?: number; key?: unknown };
    const params = normalizeDepthKey(body.key);
    const d = await depthOf(req.params.id, body.runId, body.frame);
    const rgb = await grabFrame(d.cfg.ffmpegBin, d.file, d.rel, d.fps, d.probe.width, d.probe.height);
    const result = depthKey(rgb, d.probe.width, d.probe.height, params);
    const key = crypto.createHash('sha1').update(JSON.stringify({ params, frame: d.frame, run: d.run.id })).digest('hex').slice(0, 16);
    const dir = hintDir(d.clip.id);
    const name = `key_${key}.png`;
    fs.writeFileSync(path.join(dir, name), encodeGrayPng(result.mask, d.probe.width, d.probe.height));
    prune(dir);
    res.json({ url: `/media/clips/${d.clip.id}/hintmate/${name}`, width: d.probe.width, height: d.probe.height, frame: d.frame, screen: null, coverage: result.coverage });
  }));

  app.post('/api/clips/:id/hint-mate/depth-apply', wrap(async (req, res) => {
    const body = (req.body ?? {}) as { runId?: string; frame?: number; key?: unknown; kind?: string };
    const kind = body.kind === 'video' ? 'video' : body.kind === 'first_frame' ? 'first_frame' : null;
    if (!kind) throw new ValidationError('kind must be "first_frame" or "video".');
    const params = normalizeDepthKey(body.key);
    const d = await depthOf(req.params.id, body.runId, body.frame);
    const tmp = hintDir(d.clip.id);
    if (kind === 'first_frame') {
      const rgb = await grabFrame(d.cfg.ffmpegBin, d.file, d.rel, d.fps, d.probe.width, d.probe.height);
      const r = depthKey(rgb, d.probe.width, d.probe.height, params);
      const file = path.join(tmp, `apply_${Date.now()}.png`);
      fs.writeFileSync(file, encodeGrayPng(r.mask, d.probe.width, d.probe.height));
      try {
        const hint = await ctx.clips.replaceHintFromFile(d.clip.id, 'first_frame', file, 'hint-mate-depth.png');
        return res.json({ hint, clip: ctx.clips.get(d.clip.id), coverage: r.coverage });
      } finally {
        fs.rmSync(file, { force: true });
      }
    }
    const file = path.join(tmp, `apply_${Date.now()}.mp4`);
    const { width: w, height: h } = d.probe;
    try {
      const frames = await makeMaskVideo({
        ffmpeg: d.cfg.ffmpegBin, video: d.file, out: file, w, h, fps: d.fps,
        frameFn: (rgb) => depthKey(rgb, w, h, params).mask,
        padStart: d.run.startFrame,
        padEnd: Math.max(0, (d.clip.frames || 0) - d.run.startFrame - d.run.totalFrames),
      });
      const hint = await ctx.clips.replaceHintFromFile(d.clip.id, 'video', file, 'hint-mate-depth.mp4');
      res.json({ hint, clip: ctx.clips.get(d.clip.id), frames });
    } finally {
      fs.rmSync(file, { force: true });
    }
  }));

  // ---- a finished render becomes the hint for the next one
  app.post('/api/jobs/:id/take-to-hint', wrap(async (req, res) => {
    if (!UUID.test(req.params.id)) throw new UploadError(404, 'Job not found.');
    const job = ctx.jobs.get(req.params.id);
    if (!job) throw new UploadError(404, 'Job not found.');
    if (job.status !== 'completed') throw new ValidationError('Only a finished render can become a hint.');
    const clip = ctx.clips.get(job.clipId);
    if (!clip) throw new ValidationError('The clip of this render no longer exists.');
    const source = (req.body as { source?: string } | undefined)?.source === 'refined' ? 'refined' : 'raw';
    const pick = (list: typeof job.outputs) => list.find((o) => o.kind === 'alpha' && !o.isDirectory && /\.(mp4|mov)$/i.test(o.fileName));
    const out = source === 'refined' ? (job.refine?.status === 'completed' ? pick(job.refine.outputs) : undefined) : pick(job.outputs.filter((o) => !o.refined));
    if (!out) {
      throw new ValidationError(source === 'refined' ? 'This render has no refined matte. Apply the matte tools first.' : 'This render has no Alpha matte video (it may have been written as EXR). Render again with "Alpha matte" and the video file type.');
    }
    const file = path.join(job.outputDir, source === 'refined' ? 'refined' : '', out.fileName);
    if (!fs.existsSync(file)) throw new ValidationError('The matte file is missing from disk.');
    const start = job.startFrame ?? 0;
    const padEnd = Math.max(0, (clip.frames || 0) - start - job.totalFrames);
    const tmp = path.join(hintDir(clip.id), `take_${Date.now()}.mp4`);
    try {
      const r = await run(ctx.config.get().ffmpegBin, takeToHintArgs(file, tmp, start, padEnd), { timeoutMs: 30 * 60_000 });
      if (r.error || r.code !== 0 || !fs.existsSync(tmp)) throw new ValidationError(`The hint video could not be made: ${(r.stderr || r.error || '').trim().split('\n').slice(-1)[0]}`);
      const hint = await ctx.clips.replaceHintFromFile(clip.id, 'video', tmp, `hint-from-${job.name.replace(/[^\w.-]+/g, '_').slice(0, 40)}.mp4`);
      res.json({ hint, clip: ctx.clips.get(clip.id), paddedStart: start, paddedEnd: padEnd });
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }));

  // ---- media
  app.get('/media/clips/:id/hintmate/:name', (req, res) => {
    if (!UUID.test(req.params.id) || !/^key_[0-9a-f]{16}\.png$/.test(req.params.name)) return res.status(404).end();
    const p = path.join(ctx.clips.dir(req.params.id), 'hintmate', req.params.name);
    if (!fs.existsSync(p)) return res.status(404).end();
    res.type('image/png').sendFile(p);
  });
  app.get('/media/clips/:id/hints/:hintId/view', wrap(async (req, res) => {
    if (!UUID.test(req.params.id) || !ASSET.test(req.params.hintId)) return res.status(404).end();
    const v = await ctx.clips.hintView(req.params.id, req.params.hintId);
    if (!v) return res.status(404).end();
    res.type(v.type).sendFile(v.file);
  }));
}
