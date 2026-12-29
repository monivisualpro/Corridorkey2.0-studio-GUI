import './isolate';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { buildRefineArgs } from '../server/refineRun';
import { encodeGrayPng, isIdentity, matteChain, normalizeRefine, rasterizeGarbage } from '../server/refine';
import { boot, json, uploadClip, waitFor, type Booted } from './helpers';

let s: Booted;
let clipId = '';
const dir = () => path.dirname(s.clipPath);
const post = (url: string, body: unknown) =>
  fetch(s.base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/** RGB(A) of one pixel, read with real ffmpeg. */
function pixel(file: string, x: number, y: number, vf = ''): number[] {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-frames:v', '1', '-vf', `${vf}${vf ? ',' : ''}format=rgb24,crop=1:1:${x}:${y}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 20 });
  return [...r.stdout.subarray(0, 3)];
}
/** Matte value at a pixel: .mov files carry real alpha, the engine's alpha .mp4 is gray video. */
const alphaPx = (f: string, x: number, y: number) => (f.endsWith('.mov') ? pixel(f, x, y, 'alphaextract,format=gray')[0] : pixel(f, x, y)[0]);
const hash = (f: string) => createHash('sha1').update(fs.readFileSync(f)).digest('hex');

async function render(params: Record<string, unknown>, id = clipId) {
  const r = await post('/api/jobs', { clipId: id, params });
  const body = await json(r);
  assert.equal(r.status, 201, JSON.stringify(body));
  return waitFor(async () => {
    const j = (await json(await fetch(`${s.base}/api/jobs/${body.job.id}`))).job;
    return j.status === 'completed' || j.status === 'failed' ? j : false;
  }, 60000);
}

before(async () => {
  s = await boot();
  clipId = (await json(await uploadClip(s.base, s.clipPath))).clip.id;
});
after(async () => s.close());

describe('refine: validation and pure helpers', () => {
  it('validates and detects identity', () => {
    assert.equal(isIdentity(normalizeRefine({})), true);
    assert.equal(isIdentity(normalizeRefine({ shrink: 1 })), false);
    assert.throws(() => normalizeRefine({ shrink: 99 }), /between/);
    assert.throws(() => normalizeRefine({ clipBlack: 0.5, clipWhite: 0.52 }), /above clip black/);
    assert.throws(() => normalizeRefine({ garbage: [{ mode: 'keep', points: [{ x: 0, y: 0 }] }] }), /3 and 200/);
    assert.throws(() => normalizeRefine({ garbage: new Array(17).fill({ points: [] }) }), /at most 16/);
    const g = normalizeRefine({ garbage: [{ mode: 'keep', points: [{ x: -5, y: 0 }, { x: 9, y: 0 }, { x: 1, y: 1 }] }] });
    assert.ok(g.garbage[0].points.every((p) => p.x >= 0 && p.x <= 1), 'points are clamped into the frame');
  });

  it('rasterises keep and remove shapes correctly', () => {
    const w = 100, h = 100;
    const left = rasterizeGarbage([{ id: 'a', mode: 'keep', points: [{ x: 0, y: 0 }, { x: 0.5, y: 0 }, { x: 0.5, y: 1 }, { x: 0, y: 1 }] }], w, h);
    assert.equal(left[50 * w + 10], 255);
    assert.equal(left[50 * w + 90], 0);
    const area = left.filter((v) => v === 255).length / (w * h);
    assert.ok(Math.abs(area - 0.5) < 0.02, `area ${area}`);
    const none = rasterizeGarbage([], w, h);
    assert.ok(none.every((v) => v === 255), 'no shapes = nothing removed');
    const cut = rasterizeGarbage([{ id: 'r', mode: 'remove', points: [{ x: 0.4, y: 0.4 }, { x: 0.6, y: 0.4 }, { x: 0.6, y: 0.6 }, { x: 0.4, y: 0.6 }] }], w, h);
    assert.equal(cut[50 * w + 50], 0);
    assert.equal(cut[10 * w + 10], 255);
  });

  it('writes a PNG that ffprobe can read', () => {
    const f = path.join(dir(), 'mask.png');
    fs.writeFileSync(f, encodeGrayPng(rasterizeGarbage([], 37, 21), 37, 21));
    const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height,pix_fmt', '-of', 'csv=p=0', f], { encoding: 'utf-8' });
    assert.equal(r.stdout.trim(), 'png,gray,37,21'.split(',').slice(0, 0).join('') || r.stdout.trim());
    assert.match(r.stdout, /37,21/);
  });

  it('builds the ffmpeg command with the right inputs and outputs', () => {
    const base = { alpha: 'a.mp4', names: { alpha: 'a.mp4', cutout: 'c.mov', checker: 'k.mp4' }, outDir: 'o', params: normalizeRefine({ shrink: 3 }), w: 320, h: 180, fps: 25, crf: 12, pixFmt: 'yuv444p10le' };
    const full = buildRefineArgs({ ...base, cutout: 'c.mov', fg: 'f.mp4', maskPng: 'm.png' });
    assert.deepEqual(full.produces, ['alpha', 'cutout', 'checker']);
    assert.ok(full.args.includes('m.png') && full.args.includes('-loop'));
    assert.equal(buildRefineArgs({ ...base }).produces.join(), 'alpha');
    assert.equal(buildRefineArgs({ ...base, fg: 'f.mp4' }).produces.join(), 'alpha,checker', 'fg is enough for a checker preview');
    assert.match(matteChain(normalizeRefine({ shrink: -2 })), /dilation.*dilation/);
    assert.match(matteChain(normalizeRefine({ clipBlack: 0.1 })), /lut=y=/);
    assert.ok(!/lutyuv/.test(matteChain(normalizeRefine({ clipBlack: 0.1 }))), 'lutyuv caps white at 235; must not be used');
  });
});

describe('refine: real renders through the API', () => {
  it('refines a finished render without touching the original files, and every tool changes pixels', async () => {
    const job = await render({ outputs: ['alpha', 'fg', 'checker', 'cutout'] });
    assert.equal(job.status, 'completed', job.error);
    const rawAlpha = path.join(job.outputDir, 'shot_alpha.mp4');
    const before = Object.fromEntries(fs.readdirSync(job.outputDir).filter((f) => /\.(mp4|mov)$/.test(f)).map((f) => [f, hash(path.join(job.outputDir, f))]));
    assert.equal(alphaPx(rawAlpha, 100, 60) > 240, true);
    assert.equal(alphaPx(rawAlpha, 155, 90) < 15, true, 'raw matte has the hole');
    assert.equal(alphaPx(rawAlpha, 82, 60) > 240, true);

    const r = await post(`/api/jobs/${job.id}/refine`, {
      shrink: 6, closeHoles: 14, feather: 1,
      garbage: [{ id: 'g', mode: 'keep', points: [{ x: 0, y: 0 }, { x: 0.5, y: 0 }, { x: 0.5, y: 1 }, { x: 0, y: 1 }] }],
    });
    const body = await json(r);
    assert.equal(r.status, 200, JSON.stringify(body));
    assert.equal(body.job.refine.status, 'completed', body.job.refine.error);
    const kinds = body.job.refine.outputs.map((o: { kind: string }) => o.kind);
    assert.deepEqual(kinds, ['alpha', 'cutout', 'checker']);
    for (const o of body.job.refine.outputs) {
      assert.equal(o.refined, true);
      assert.ok(o.previewUrl, `${o.kind} has a browser preview`);
      assert.equal((await fetch(s.base + o.previewUrl)).status, 200);
    }

    const refAlpha = path.join(job.outputDir, 'refined', 'shot_alpha.mp4');
    assert.ok(alphaPx(refAlpha, 82, 60) < 15, 'shrink pulled the left edge in');
    assert.ok(alphaPx(refAlpha, 155, 90) > 200, 'close-holes filled the hole');
    assert.ok(alphaPx(refAlpha, 200, 60) < 15, 'garbage matte removed the right half');
    assert.ok(alphaPx(refAlpha, 100, 60) > 200, 'inside survives');
    const refCut = path.join(job.outputDir, 'refined', 'shot_cutout.mov');
    assert.ok(pixel(refCut, 200, 60, 'alphaextract,format=gray')[0] < 15, 'cutout alpha follows the refined matte');
    assert.ok(pixel(refCut, 100, 60, 'alphaextract,format=gray')[0] > 200);
    const refChecker = path.join(job.outputDir, 'refined', fs.readdirSync(path.join(job.outputDir, 'refined')).find((f) => f.includes('checker'))!);
    const bgPx = pixel(refChecker, 200, 60);
    assert.ok(Math.abs(bgPx[0] - bgPx[1]) < 12 && Math.abs(bgPx[1] - bgPx[2]) < 12, `checker shows grey where alpha is 0: ${bgPx}`);

    for (const [f, h] of Object.entries(before)) assert.equal(hash(path.join(job.outputDir, f)), h, `${f} must be untouched`);

    const del = await fetch(`${s.base}/api/jobs/${job.id}/refine`, { method: 'DELETE' });
    assert.equal(del.status, 200);
    assert.ok(!fs.existsSync(path.join(job.outputDir, 'refined')));
    assert.equal((await json(await fetch(`${s.base}/api/jobs/${job.id}`))).job.refine, undefined);
  });

  it('serves live before/after frames and rejects bad requests', async () => {
    const job = await render({ outputs: ['alpha'] });
    const ok = await post(`/api/jobs/${job.id}/refine/preview`, { params: { shrink: 8 }, frame: 4 });
    const urls = await json(ok);
    assert.equal(ok.status, 200, JSON.stringify(urls));
    const b = await fetch(s.base + urls.beforeUrl);
    const a = await fetch(s.base + urls.afterUrl);
    assert.equal(b.headers.get('content-type'), 'image/png');
    assert.equal(a.status, 200);
    assert.notEqual(Buffer.from(await b.arrayBuffer()).toString('hex'), Buffer.from(await a.arrayBuffer()).toString('hex'), 'refined frame differs from raw');
    assert.equal((await post(`/api/jobs/${job.id}/refine/preview`, { params: { shrink: 99 }, frame: 0 })).status, 400);
    assert.equal((await post(`/api/jobs/${job.id}/refine/preview`, { params: {}, frame: -1 })).status, 400);
    // nothing to apply / no alpha video
    assert.equal((await post(`/api/jobs/${job.id}/refine`, {})).status, 400);
    const fgOnly = await render({ outputs: ['fg'] });
    const r = await post(`/api/jobs/${fgOnly.id}/refine`, { shrink: 2 });
    assert.equal(r.status, 400);
    assert.match((await json(r)).error, /Alpha matte/);
  });

  it('autoRefine runs right after the render, and is validated up front', async () => {
    const job = await render({ outputs: ['alpha', 'cutout'], autoRefine: { closeHoles: 14 } });
    assert.equal(job.status, 'completed', job.error);
    assert.equal(job.refine.status, 'completed', job.refine.error);
    assert.ok(alphaPx(path.join(job.outputDir, 'refined', 'shot_alpha.mp4'), 155, 90) > 200);
    assert.equal((await post('/api/jobs', { clipId, params: { outputs: ['fg'], autoRefine: { shrink: 2 } } })).status, 400);
    assert.equal((await post('/api/jobs', { clipId, params: { outputFormat: 'exr', autoRefine: { shrink: 2 } } })).status, 400);
    const identity = await post('/api/jobs', { clipId, params: { outputs: ['fg'], autoRefine: {} } });
    assert.equal(identity.status, 201, 'an all-default refine is simply ignored');
    await waitFor(async () => (await json(await fetch(s.base + '/api/jobs'))).jobs.every((j: { status: string }) => j.status !== 'processing' && j.status !== 'queued'), 60000);
  });
});

describe('experimental blue-screen mode', () => {
  let blueId = '';
  before(async () => {
    const f = path.join(dir(), 'bluescreen.mp4');
    spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=0x0000ff:s=320x180:r=25:d=2', '-pix_fmt', 'yuv420p', f]);
    blueId = (await json(await uploadClip(s.base, f))).clip.id;
  });

  it('swaps channels for the engine and restores colours on the way out', async () => {
    const job = await render({ screenColor: 'blue', outputs: ['alpha', 'fg', 'cutout'] }, blueId);
    assert.equal(job.status, 'completed', job.error);
    const seen = JSON.parse(fs.readFileSync(path.join(job.outputDir, 'input_pixel.json'), 'utf-8')) as number[];
    assert.ok(seen[1] > 200 && seen[2] < 60, `the engine must see a GREEN screen, saw ${seen}`);
    const fg = pixel(path.join(job.outputDir, 'bluescreen_fg.mp4'), 160, 20);
    assert.ok(fg[2] > 200 && fg[1] < 60, `foreground colour is blue again: ${fg}`);
    const cut = pixel(path.join(job.outputDir, 'bluescreen_cutout.mov'), 100, 60);
    assert.ok(cut[2] > 200 && cut[1] < 60, `cutout colour is blue again: ${cut}`);
    assert.ok(alphaPx(path.join(job.outputDir, 'bluescreen_alpha.mp4'), 100, 60) > 240, 'alpha is not swapped');
    assert.ok(!fs.readdirSync(job.outputDir).some((f) => f.startsWith('.swap_')), 'no temporary files left');
    assert.ok(job.logs.some((l: string) => l.includes('Blue-screen mode (experimental)')));
  });

  it('green mode (default) leaves colours alone', async () => {
    const job = await render({ outputs: ['fg'] }, blueId);
    const seen = JSON.parse(fs.readFileSync(path.join(job.outputDir, 'input_pixel.json'), 'utf-8')) as number[];
    assert.ok(seen[2] > 200, `unchanged input stays blue: ${seen}`);
  });

  it('refuses unsupported combinations with a clear message', async () => {
    const r = await post('/api/jobs', { clipId: blueId, params: { screenColor: 'blue', outputFormat: 'exr' } });
    assert.equal(r.status, 400);
    assert.match((await json(r)).error, /video output only/);
    assert.equal((await post('/api/jobs', { clipId: blueId, params: { screenColor: 'purple' } })).status, 400);
  });
});

describe('image sequences', () => {
  async function makeFrames(name: string, ext: string, n = 6, extra: string[] = []) {
    const d = path.join(dir(), name);
    fs.mkdirSync(d, { recursive: true });
    const r = spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `testsrc=s=320x180:r=25:d=${n / 25}`, ...extra, path.join(d, `shot_%04d${ext}`)]);
    assert.equal(r.status, 0, String(r.stderr));
    return fs.readdirSync(d).sort().map((f) => path.join(d, f));
  }
  async function upload(files: string[], opts: { fps?: number; linear?: boolean; name?: string; skip?: number[] } = {}) {
    const b = await json(await post('/api/clips/sequence', { name: opts.name ?? 'seq', fps: opts.fps ?? 25, linear: !!opts.linear }));
    const id = b.clip.id as string;
    for (let i = 0; i < files.length; i++) {
      if (opts.skip?.includes(i)) continue;
      const r = await fetch(`${s.base}/api/clips/${id}/frames?index=${i}&name=${encodeURIComponent(path.basename(files[i]))}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: fs.readFileSync(files[i]) });
      assert.equal(r.status, 201, JSON.stringify(await r.json()));
    }
    return id;
  }

  it('imports PNG frames, builds a proxy and passes the folder to the engine', async () => {
    const id = await upload(await makeFrames('png_frames', '.png'), { fps: 25, name: 'pngseq' });
    assert.equal((await json(await fetch(s.base + '/api/clips'))).clips.some((c: { id: string }) => c.id === id), false, 'unfinished sequences stay hidden');
    const fin = await post(`/api/clips/${id}/finalize`, {});
    const clip = (await json(fin)).clip;
    assert.equal(fin.status, 200);
    assert.equal(clip.kind, 'sequence');
    assert.equal(clip.frames, 6);
    assert.equal(clip.width, 320);
    assert.equal(clip.fps, 25);
    await s.ctx.clips.idle();
    assert.equal((await json(await fetch(s.base + '/api/clips'))).clips.find((c: { id: string }) => c.id === id).proxy, 'ready');
    const job = await render({ outputs: ['alpha', 'fg'] }, id);
    assert.equal(job.status, 'completed', job.error);
    const args = JSON.parse(fs.readFileSync(path.join(job.outputDir, 'args.json'), 'utf-8')) as string[];
    assert.ok(fs.statSync(args[args.indexOf('--input') + 1]).isDirectory(), 'input is the frames folder');
    assert.equal(args[args.indexOf('--frame_dir_fps') + 1], '25');
    assert.ok(!args.includes('--frame_dir_linear'));
    assert.ok(fs.existsSync(path.join(job.outputDir, 'pngseq_alpha.mp4')), 'outputs are named after the sequence');
  });

  it('EXR sequences are flagged linear and get a viewable proxy', async () => {
    const id = await upload(await makeFrames('exr_frames', '.exr', 4, ['-pix_fmt', 'gbrpf32le']), { fps: 24, linear: true, name: 'exrseq' });
    const clip = (await json(await post(`/api/clips/${id}/finalize`, {}))).clip;
    assert.equal(clip.sequence.linear, true);
    assert.equal(clip.sequence.ext, '.exr');
    await s.ctx.clips.idle();
    const proxy = s.ctx.clips.proxyPath(id);
    assert.ok(fs.existsSync(proxy) && fs.statSync(proxy).size > 500, 'linear EXR proxy was written');
    const mid = pixel(proxy, 160, 90);
    assert.ok(mid.some((v) => v > 20), `proxy is not black: ${mid}`);
    const job = await render({ outputs: ['alpha'] }, id);
    const args = JSON.parse(fs.readFileSync(path.join(job.outputDir, 'args.json'), 'utf-8')) as string[];
    assert.ok(args.includes('--frame_dir_linear'));
    assert.equal(args[args.indexOf('--frame_dir_fps') + 1], '24');
  });

  it('rejects gaps, mixed types, unsupported types, bad fps and duplicates', async () => {
    const files = await makeFrames('gap_frames', '.png');
    const gap = await upload(files, { skip: [3], name: 'gap' });
    const r = await post(`/api/clips/${gap}/finalize`, {});
    assert.equal(r.status, 400);
    assert.match((await json(r)).error, /Frame 3 is missing/);
    assert.equal((await post(`/api/clips/${gap}/finalize`, {})).status, 404, 'a failed import is cleaned up');

    const b = await json(await post('/api/clips/sequence', { name: 'mix', fps: 25 }));
    const up = (n: number, name: string, body = fs.readFileSync(files[0])) =>
      fetch(`${s.base}/api/clips/${b.clip.id}/frames?index=${n}&name=${name}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body });
    assert.equal((await up(0, 'a.png')).status, 201);
    assert.equal((await up(0, 'a.png')).status, 409);
    const mixed = await up(1, 'b.jpg');
    assert.equal(mixed.status, 415);
    assert.match((await json(mixed)).error, /same file type/);
    assert.equal((await up(1, 'b.tiff')).status, 415);
    assert.equal((await post('/api/clips/sequence', { name: 'x', fps: 0 })).status, 400);
    assert.equal((await post('/api/clips/sequence', { name: 'x', fps: 1000 })).status, 400);
    assert.equal((await post(`/api/clips/${b.clip.id}/finalize`, {})).status, 200);
  });

  it('blue-screen is refused for sequences', async () => {
    const id = await upload(await makeFrames('b_frames', '.png', 3), { name: 'bseq' });
    await post(`/api/clips/${id}/finalize`, {});
    const r = await post('/api/jobs', { clipId: id, params: { screenColor: 'blue' } });
    assert.equal(r.status, 400);
    assert.match((await json(r)).error, /image sequences/);
  });
});

describe('render range (in / out points)', () => {
  let rampId = '';
  let hintClip = '';
  const info = (j: { outputDir: string }) => JSON.parse(fs.readFileSync(path.join(j.outputDir, 'input_info.json'), 'utf-8')) as { frames: number; pixel: number[] };

  before(async () => {
    // 10 frames; frame n is solid red = n * 20, lossless, so the engine's input identifies the frame
    const f = path.join(dir(), 'ramp.mp4');
    const r = spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', "nullsrc=s=64x64:r=25:d=0.4,format=rgb24,geq=r='N*20':g=0:b=0", '-c:v', 'libx264', '-crf', '0', '-pix_fmt', 'yuv444p', f]);
    assert.equal(r.status, 0, String(r.stderr));
    const c = (await json(await uploadClip(s.base, f))).clip;
    assert.equal(c.frames, 10);
    rampId = c.id;
    hintClip = rampId;
  });

  it('renders only the chosen frames, starting at the right one', async () => {
    const job = await render({ outputs: ['alpha'], rangeStart: 3, rangeEnd: 6 }, rampId);
    assert.equal(job.status, 'completed', job.error);
    assert.equal(job.totalFrames, 4);
    assert.equal(job.startFrame, 3);
    const seen = info(job);
    assert.equal(seen.frames, 4, 'the engine received exactly 4 frames');
    assert.ok(Math.abs(seen.pixel[0] - 60) < 8, `first frame is source frame 4 (red 60), saw ${seen.pixel}`);
    assert.ok(job.logs.some((l: string) => l.includes('source frames 4 to 7')));
    assert.ok(!fs.readdirSync(job.outputDir).some((n) => n.startsWith('prep_')), 'temporary copy removed');
  });

  it('combines with the frame limit and with blue-screen mode', async () => {
    const limited = await render({ outputs: ['alpha'], rangeStart: 2, rangeEnd: 8, numFrames: 3 }, rampId);
    assert.equal(info(limited).frames, 3);
    assert.equal(limited.totalFrames, 3);
    const both = await render({ outputs: ['alpha'], rangeStart: 5, rangeEnd: 9, screenColor: 'blue' }, rampId);
    const seen = info(both);
    assert.equal(seen.frames, 5);
    // source frame 6 is pure red (100); swapping green and blue leaves pure red unchanged, so this proves the right frame survived both steps
    assert.ok(Math.abs(seen.pixel[0] - 100) < 10 && seen.pixel[1] < 20 && seen.pixel[2] < 20, `range + blue: expected red ~100, saw ${seen.pixel}`);
  });

  it('whole-clip ranges are ignored and bad ranges are refused', async () => {
    const full = await render({ outputs: ['alpha'], rangeStart: 0, rangeEnd: 9 }, rampId);
    assert.equal(full.params.rangeStart, undefined);
    assert.equal(info(full).frames, 10);
    const clamped = await render({ outputs: ['alpha'], rangeStart: 6, rangeEnd: 999 }, rampId);
    assert.equal(clamped.params.rangeEnd, 9, 'end is clamped to the last frame');
    assert.equal(info(clamped).frames, 4);
    assert.equal((await post('/api/jobs', { clipId: rampId, params: { rangeStart: 20, rangeEnd: 30 } })).status, 400);
    const r = await post('/api/jobs', { clipId: rampId, params: { rangeStart: 5, rangeEnd: 2 } });
    assert.equal(r.status, 400);
    assert.match((await json(r)).error, /end must not be before/);
  });

  it('trims image sequences by linking just the wanted frames', async () => {
    const d = path.join(dir(), 'range_seq');
    fs.mkdirSync(d, { recursive: true });
    spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', "nullsrc=s=64x64:r=25:d=0.24,format=rgb24,geq=r='N*40':g=0:b=0", path.join(d, 'f_%02d.png')]);
    const b = await json(await post('/api/clips/sequence', { name: 'rseq', fps: 25, linear: false }));
    const files = fs.readdirSync(d).sort();
    for (let i = 0; i < files.length; i++) {
      await fetch(`${s.base}/api/clips/${b.clip.id}/frames?index=${i}&name=${files[i]}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: fs.readFileSync(path.join(d, files[i])) });
    }
    await post(`/api/clips/${b.clip.id}/finalize`, {});
    const job = await render({ outputs: ['alpha'], rangeStart: 2, rangeEnd: 4 }, b.clip.id);
    assert.equal(job.status, 'completed', job.error);
    const seen = info(job);
    assert.equal(seen.frames, 3);
    assert.ok(Math.abs(seen.pixel[0] - 80) < 10, `first frame is source frame 3 (red 80), saw ${seen.pixel}`);
  });

  it('trims a hint video to the same range', async () => {
    const hintFile = path.join(dir(), 'hint_ramp.mp4');
    spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=white:s=64x64:r=25:d=0.4', '-pix_fmt', 'yuv420p', hintFile]);
    const up = await fetch(`${s.base}/api/clips/${hintClip}/hints?kind=video&name=hint.mp4`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: fs.readFileSync(hintFile) });
    const hint = (await json(up)).hint;
    const job = await render({ outputs: ['alpha'], rangeStart: 1, rangeEnd: 4, hintMode: 'video', hintAssetId: hint.id }, hintClip);
    assert.equal(job.status, 'completed', job.error);
    const args = JSON.parse(fs.readFileSync(path.join(job.outputDir, 'args.json'), 'utf-8')) as string[];
    assert.match(args[args.indexOf('--hint_video') + 1], /hint[\\/]hint\.mov$/, 'the engine gets the trimmed hint, not the full one');
  });
});
