import './isolate';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { GpuGate } from '../server/gpuGate';
import { buildPassArgs, DEFAULT_PASS_PARAMS, explainPassFailure, normalizePassParams } from '../server/passes';
import { boot, json, uploadClip, waitFor, type Booted } from './helpers';

process.env.CK_PASSES_BACKEND = 'synthetic'; // the geometry model is replaced by an exact test scene

describe('passes: parameters and arguments', () => {
  it('has sensible defaults and validates', () => {
    const p = normalizePassParams({}, 50);
    assert.deepEqual(p.kinds, ['depth', 'normal', 'ao']);
    assert.equal(p.format, 'png');
    assert.deepEqual(normalizePassParams({ kinds: ['specular', 'depth'] }, 50).kinds, ['depth', 'specular'], 'kept in a fixed order');
    assert.throws(() => normalizePassParams({ kinds: [] }, 50), /at least one/);
    assert.throws(() => normalizePassParams({ kinds: ['gloss'] }, 50), /Unknown pass/);
    assert.throws(() => normalizePassParams({ kinds: ['gloss'] }, 50), /Unknown pass/);
    assert.throws(() => normalizePassParams({ kinds: ['roughness'] }, 50), /AI method only/);
    assert.deepEqual(normalizePassParams({ kinds: ['metallic', 'roughness'], material: 'ai' }, 50).kinds, ['roughness', 'metallic']);
    assert.equal(normalizePassParams({}, 50).material, 'fast');
    assert.throws(() => normalizePassParams({ material: 'magic' }, 50), /fast.*ai/);
    for (const g of ['moge', 'da3', 'da2_small', 'da2_base', 'da2_large']) assert.equal(normalizePassParams({ geometry: g }, 50).geometry, g);
    assert.throws(() => normalizePassParams({ format: 'tga' }, 50), /png.*exr/);
    assert.throws(() => normalizePassParams({ workLongEdge: 100 }, 50), /at least 256/);
    assert.equal(normalizePassParams({ workLongEdge: 0 }, 50).workLongEdge, 0);
    assert.throws(() => normalizePassParams({ rangeStart: 10, rangeEnd: 5 }, 50), /before/);
    assert.throws(() => normalizePassParams({ rangeStart: 60 }, 50), /between/);
    assert.throws(() => normalizePassParams({ depthNear: 5, depthFar: 3 }, 50), /larger/);
    assert.throws(() => normalizePassParams({ aoStrength: 9 }, 50), /between/);
    assert.throws(() => normalizePassParams({ normalConvention: 'maya' }, 50), /opengl/);
    assert.equal(normalizePassParams({}, 50).geometry, 'moge');
    assert.equal(normalizePassParams({ geometry: 'da3' }, 50).geometry, 'da3');
    assert.throws(() => normalizePassParams({ geometry: 'zoe' }, 50), /geometry must be one of/);
    const r = normalizePassParams({ rangeStart: 4 }, 50);
    assert.deepEqual([r.rangeStart, r.rangeEnd], [4, 49]);
  });

  it('builds the command line', () => {
    const a = buildPassArgs({ params: { ...DEFAULT_PASS_PARAMS, kinds: ['depth', 'ao'], depthInvert: true, depthNear: 1, depthFar: 9, format: 'exr' }, input: '/in.mp4', inputKind: 'video', fps: 25, width: 1920, height: 1080, start: 10, count: 20, outputDir: '/out', name: 'shot', engineDir: '/eng', ffmpegBin: 'ffmpeg', backend: 'moge' });
    const at = (k: string) => a[a.indexOf(k) + 1];
    assert.equal(at('--start'), '10'); assert.equal(at('--count'), '20'); assert.equal(at('--format'), 'exr'); assert.equal(at('--backend'), 'moge');
    assert.deepEqual(a.slice(a.indexOf('--passes') + 1, a.indexOf('--passes') + 3), ['depth', 'ao']);
    assert.ok(a.includes('--depth_invert')); assert.equal(at('--depth_near'), '1'); assert.equal(at('--depth_far'), '9');
    assert.ok(!a.includes('--seq_ext'));
    const s = buildPassArgs({ params: DEFAULT_PASS_PARAMS, input: '/frames', inputKind: 'sequence', seqExt: '.exr', linear: true, fps: 24, width: 10, height: 10, start: 0, count: 3, outputDir: '/o', name: 'n', engineDir: '/e', ffmpegBin: 'ffmpeg', backend: 'moge' });
    assert.ok(s.includes('--linear')); assert.equal(s[s.indexOf('--seq_ext') + 1], '.exr');
  });

  it('explains failures in plain words', () => {
    assert.match(explainPassFailure(['torch.OutOfMemoryError: CUDA out of memory'], 1), /working size/);
    assert.match(explainPassFailure(['RuntimeError: requires a CUDA GPU: the geometry'], 1), /No CUDA GPU/);
    assert.match(explainPassFailure(['FileNotFoundError: MoGe weights are missing: x'], 1), /Models/);
    assert.match(explainPassFailure(["ModuleNotFoundError: No module named 'cv2'"], 1), /cv2/);
    assert.match(explainPassFailure(["ModuleNotFoundError: No module named 'depth_anything_3'"], 1), /pip install depth-anything-3/);
    assert.match(explainPassFailure(['error: the Depth Anything 3 model is missing: /x'], 1), /Depth Anything 3 model is missing/);
    assert.match(explainPassFailure(["ModuleNotFoundError: No module named 'diffusers'"], 1), /pip install diffusers/);
    assert.match(explainPassFailure(["ModuleNotFoundError: No module named 'transformers'"], 1), /pip install transformers/);
    assert.match(explainPassFailure(['error: the Marigold IID model is missing: /x'], 1), /Marigold IID model is missing/);
    assert.match(explainPassFailure(['error: the Depth Anything V2 large model is missing: /x'], 1), /Depth Anything V2 large model is missing/);
    assert.match(explainPassFailure(['boom'], 3), /exit code 3/);
  });
});

const frames_total = (n: number) => n;

describe('gpu gate', () => {
  it('lets one holder at a time through, in order', async () => {
    const gate = new GpuGate();
    const order: string[] = [];
    const task = async (name: string, ms: number) => {
      const release = await gate.acquire();
      order.push(`${name}:start`);
      await new Promise((r) => setTimeout(r, ms));
      order.push(`${name}:end`);
      release();
    };
    await Promise.all([task('a', 40), task('b', 5), task('c', 5)]);
    assert.deepEqual(order, ['a:start', 'a:end', 'b:start', 'b:end', 'c:start', 'c:end']);
  });
});

describe('passes: API', () => {
  let s: Booted;
  let clipId = '';
  let frames = 0;
  const post = (url: string, body: unknown) => fetch(s.base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const finish = (id: string) =>
    waitFor(async () => {
      const r = (await json(await fetch(`${s.base}/api/passes/${id}`))).run;
      return r.status === 'completed' || r.status === 'failed' || r.status === 'cancelled' ? r : false;
    }, 120000);

  before(async () => {
    s = await boot();
    const up = await json(await uploadClip(s.base, s.clipPath));
    clipId = up.clip.id;
    frames = up.clip.frames;
    await s.ctx.clips.idle();
  });
  after(async () => s.close());

  it('makes every pass for a whole clip, with previews and a manifest', async () => {
    const res = await post('/api/passes', { clipId, params: { kinds: ['depth', 'normal', 'ao', 'flat', 'specular'], workLongEdge: 256 } });
    assert.equal(res.status, 201);
    const run = await finish((await json(res)).run.id);
    assert.equal(run.status, 'completed', run.error ?? run.logs.slice(-6).join('\n'));
    assert.equal(run.progress, 100);
    assert.equal(run.totalFrames, frames);
    assert.equal(run.outputs.length, 5);
    assert.ok(run.depth && run.depth.near < run.depth.far, JSON.stringify(run.depth));
    for (const o of run.outputs) {
      assert.equal(o.frames, frames, o.kind);
      assert.ok(o.sizeBytes > 0);
      const files = fs.readdirSync(path.join(run.outputDir, o.dirName));
      assert.equal(files.length, frames);
      assert.ok(files[0].endsWith('.000000.png'));
      const prev = await fetch(s.base + o.previewUrl);
      assert.equal(prev.status, 200, `${o.kind} preview`);
      assert.equal(prev.headers.get('content-type'), 'video/mp4');
    }
    const manifest = await json(await fetch(`${s.base}/media/passes/${run.id}/manifest.json`));
    assert.equal(manifest.sourceFrames.count, frames);
    assert.deepEqual(Object.keys(manifest.passes).sort(), ['ao', 'depth', 'flat', 'normal', 'specular']);
    const dl = await fetch(`${s.base}/media/passes/${run.id}/manifest.json?download=1`);
    assert.match(dl.headers.get('content-disposition') ?? '', /attachment/);
  });

  it('lists runs for a clip and finds one by id', async () => {
    const list = (await json(await fetch(`${s.base}/api/passes?clip=${clipId}`))).runs;
    assert.ok(list.length >= 1);
    assert.equal((await fetch(`${s.base}/api/passes/${list[0].id}`)).status, 200);
    assert.equal((await json(await fetch(`${s.base}/api/passes?clip=00000000-0000-4000-8000-000000000000`))).runs.length, 0);
  });

  it('honours a frame range and EXR output', async () => {
    const res = await post('/api/passes', { clipId, params: { kinds: ['depth'], rangeStart: 5, rangeEnd: 9, format: 'exr', workLongEdge: 256 } });
    const run = await finish((await json(res)).run.id);
    assert.equal(run.status, 'completed', run.error);
    assert.equal(run.totalFrames, 5);
    assert.equal(run.startFrame, 5);
    const files = fs.readdirSync(path.join(run.outputDir, run.outputs[0].dirName)).sort();
    assert.equal(files.length, 5);
    assert.ok(files[0].endsWith('.000005.exr') && files[4].endsWith('.000009.exr'), files.join());
    // a real OpenEXR file whose single channel is named Z (the pixel data is checked in tests/passes/test_passes.py)
    const head = fs.readFileSync(path.join(run.outputDir, run.outputs[0].dirName, files[0])).subarray(0, 220);
    assert.equal(head.readInt32LE(0), 20000630);
    assert.ok(head.includes(Buffer.from('channels\0chlist\0')) && head.includes(Buffer.from('Z\0\x02\0\0\0')));
  });

  it('rejects bad requests clearly', async () => {
    for (const [body, re] of [
      [{}, /clipId/],
      [{ clipId: '00000000-0000-4000-8000-000000000000' }, /no longer exists/],
      [{ clipId, params: { kinds: ['gloss'] } }, /Unknown pass/],
      [{ clipId, params: { kinds: ['gloss'] } }, /Unknown pass/],
      [{ clipId, params: { kinds: ['roughness'] } }, /AI method only/],
      [{ clipId, params: { format: 'tga' } }, /png/],
    ] as [unknown, RegExp][]) {
      const r = await post('/api/passes', body);
      assert.equal(r.status, 400);
      assert.match((await json(r)).error, re);
    }
    assert.equal((await fetch(`${s.base}/api/passes/not-an-id`)).status, 404);
    assert.equal((await fetch(`${s.base}/media/passes/not-an-id/preview/depth.mp4`)).status, 404);
  });

  it('cancels a queued run and removes finished runs with their files', async () => {
    const a = (await json(await post('/api/passes', { clipId, params: { kinds: ['ao'], workLongEdge: 256 } }))).run;
    const b = (await json(await post('/api/passes', { clipId, params: { kinds: ['ao'], workLongEdge: 256 } }))).run;
    assert.equal((await post(`/api/passes/${b.id}/cancel`, {})).status, 200);
    const cancelled = await finish(b.id);
    assert.equal(cancelled.status, 'cancelled');
    const done = await finish(a.id);
    assert.equal(done.status, 'completed', done.error);
    assert.equal((await post(`/api/passes/${a.id}/cancel`, {})).status, 400, 'a finished run cannot be cancelled');
    const del = await fetch(`${s.base}/api/passes/${a.id}?deleteFiles=1`, { method: 'DELETE' });
    assert.equal(del.status, 200);
    assert.equal(fs.existsSync(done.outputDir), false);
    assert.equal((await fetch(`${s.base}/api/passes/${a.id}`)).status, 404);
  });

  it('turns a slice of the depth pass into a hint (frame and whole clip)', async () => {
    const made = await post('/api/passes', { clipId, params: { kinds: ['depth'], rangeStart: 5, rangeEnd: 9, workLongEdge: 256 } });
    const run = await finish((await json(made)).run.id);
    assert.equal(run.status, 'completed', run.error);
    const gray = (file: string) => spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 1 << 28 }).stdout;

    // a frame inside the range: the near sphere is the subject, the far wall is not
    const r = await json(await post(`/api/clips/${clipId}/hint-mate/depth`, { runId: run.id, frame: 6, key: { min: 0.5, max: 1 } }));
    assert.ok(r.url, JSON.stringify(r));
    assert.ok(r.coverage > 0.06 && r.coverage < 0.25, `coverage ${r.coverage}`);
    const png = path.join(path.dirname(s.clipPath), 'depthkey.png');
    fs.writeFileSync(png, Buffer.from(await (await fetch(s.base + r.url)).arrayBuffer()));
    const g = gray(png);
    const at = (x: number, y: number) => g[Math.round(y * r.height) * r.width + Math.round(x * r.width)];
    assert.equal(at(0.5, 0.5), 255, 'sphere');
    assert.equal(at(0.05, 0.05), 0, 'wall');
    // the opposite slice (far things) picks the wall instead
    const far = await json(await post(`/api/clips/${clipId}/hint-mate/depth`, { runId: run.id, frame: 6, key: { min: 0, max: 0.3 } }));
    assert.ok(far.coverage > 0.6, `far coverage ${far.coverage}`);

    // frames outside the pass range, and bad input, are refused in plain words
    const outside = await post(`/api/clips/${clipId}/hint-mate/depth`, { runId: run.id, frame: 20, key: {} });
    assert.equal(outside.status, 400);
    assert.match((await json(outside)).error, /frames 6 to 10/);
    assert.equal((await post(`/api/clips/${clipId}/hint-mate/depth`, { runId: run.id, frame: 6, key: { min: 0.8, max: 0.2 } })).status, 400);
    assert.equal((await post(`/api/clips/${clipId}/hint-mate/depth`, { runId: 'nope', frame: 6, key: {} })).status, 400);

    // first-frame hint
    const first = await json(await post(`/api/clips/${clipId}/hint-mate/depth-apply`, { runId: run.id, frame: 6, kind: 'first_frame', key: {} }));
    assert.equal(first.hint.kind, 'first_frame');

    // hint video: black before and after the passes, the sphere inside
    const vid = await json(await post(`/api/clips/${clipId}/hint-mate/depth-apply`, { runId: run.id, frame: 6, kind: 'video', key: { min: 0.5, max: 1 } }));
    assert.equal(vid.clip.hints.filter((h: { kind: string }) => h.kind === 'video').length, 1);
    const file = s.ctx.clips.hintPath(clipId, vid.hint.id)!;
    const frames = gray(file);
    const probe = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file]).stdout.toString().trim().split(',').map(Number);
    const [w, h] = probe;
    assert.equal(frames.length / (w * h), frames.length / (w * h) | 0);
    assert.equal(frames.length / (w * h), frames_total(vid.clip.frames), 'one frame per source frame');
    const px = (n: number, x: number, y: number) => frames[n * w * h + Math.round(y * h) * w + Math.round(x * w)];
    assert.equal(px(2, 0.5, 0.5), 0, 'before the passes: black');
    assert.equal(px(7, 0.5, 0.5), 255, 'inside the passes: the sphere');
    assert.equal(px(30, 0.5, 0.5), 0, 'after the passes: black');
  });

  it('runs in stages, loads only what the chosen passes need, and reports each stage', async () => {
    const run = async (kinds: string[]) => {
      const r = await finish((await json(await post('/api/passes', { clipId, params: { kinds, workLongEdge: 256 } }))).run.id);
      assert.equal(r.status, 'completed', r.error ?? r.logs.slice(-5).join('\n'));
      return r;
    };
    const all = await run(['depth', 'flat', 'specular']);
    assert.ok(all.logs.some((l: string) => l.includes('stages: geometry -> image maths')));
    const at = (t: string) => all.logs.findIndex((l: string) => l.includes(t));
    assert.ok(at('geometry model unloaded') > -1 && at('geometry model unloaded') < at('stage 2/2: image maths'));
    assert.equal(all.progress, 100);
    const specular = await run(['specular']);
    assert.ok(specular.logs.some((l: string) => l.includes('stages: image maths (')), 'specular alone loads no model');
    assert.ok(!specular.logs.some((l: string) => /loading the (MoGe|Depth)/.test(l)));
    const manifest = await json(await fetch(`${s.base}/media/passes/${specular.id}/manifest.json`));
    assert.deepEqual(manifest.stages, ['image maths']);
    assert.equal(manifest.depth, undefined, 'only what was asked for is described');
  });

  it('AI material passes run as their own stages; AI alone never loads a depth model', async () => {
    const run = async (kinds: string[], extra: object = {}) => {
      const r = await finish((await json(await post('/api/passes', { clipId, params: { kinds, material: 'ai', workLongEdge: 256, ...extra } }))).run.id);
      assert.equal(r.status, 'completed', r.error ?? r.logs.slice(-5).join('\n'));
      return r;
    };
    const all = await run(['depth', 'flat', 'roughness']);
    assert.ok(all.logs.some((l: string) => l.includes('stages: geometry -> image maths -> lighting -> appearance')));
    const at = (t: string) => all.logs.findIndex((l: string) => l.includes(t));
    assert.ok(at('geometry model unloaded') < at('loading the Marigold IID lighting model'));
    assert.ok(at('lighting model unloaded') < at('loading the Marigold IID appearance model'));
    assert.deepEqual(all.outputs.map((o: { kind: string }) => o.kind), ['depth', 'flat', 'roughness']);
    for (const o of all.outputs) assert.equal((await fetch(s.base + o.previewUrl)).status, 200);
    const alone = await run(['flat', 'specular', 'metallic']);
    assert.ok(alone.logs.some((l: string) => l.includes('stages: lighting -> appearance')));
    assert.ok(!alone.logs.some((l: string) => /loading the (MoGe|Depth)/.test(l)));
    const manifest = await json(await fetch(`${s.base}/media/passes/${alone.id}/manifest.json`));
    assert.match(manifest.flat.method, /marigold/); assert.equal(manifest.metallic.method, 'marigold-iid-appearance');
  });

  it('Marigold models missing: asked for by name before anything runs', async () => {
    process.env.CK_PASSES_BACKEND = 'moge';
    try {
      const r = await post('/api/passes', { clipId, params: { kinds: ['specular', 'flat'], material: 'ai' } });
      assert.equal(r.status, 400);
      assert.match((await json(r)).error, /Marigold IID lighting model.*Models/);
      const a = await post('/api/passes', { clipId, params: { kinds: ['roughness'], material: 'ai' } });
      assert.match((await json(a)).error, /appearance model/);
    } finally {
      process.env.CK_PASSES_BACKEND = 'synthetic';
    }
  });

  it('Depth Anything V2 models: each is asked for by name when missing', async () => {
    process.env.CK_PASSES_BACKEND = 'moge';
    try {
      for (const g of ['da2_small', 'da2_base', 'da2_large']) {
        const r = await post('/api/passes', { clipId, params: { kinds: ['depth'], geometry: g } });
        assert.equal(r.status, 400, g);
        assert.match((await json(r)).error, new RegExp(`Depth Anything V2 \\(${g.slice(4)}\\).*Models`));
      }
    } finally {
      process.env.CK_PASSES_BACKEND = 'synthetic';
    }
    const ok = await post('/api/passes', { clipId, params: { kinds: ['depth'], geometry: 'da2_base', workLongEdge: 256 } });
    const run = await finish((await json(ok)).run.id);
    assert.equal(run.status, 'completed', run.error ?? run.logs.slice(-4).join('\n'));
  });

  it('Depth Anything 3 as the depth model: asked for the model when missing, runs with the stand-in', async () => {
    process.env.CK_PASSES_BACKEND = 'moge';
    try {
      const r = await post('/api/passes', { clipId, params: { kinds: ['depth'], geometry: 'da3' } });
      assert.equal(r.status, 400);
      assert.match((await json(r)).error, /Depth Anything 3.*Models/);
      // specular alone needs no depth model, so the missing model is not asked for
      assert.equal((await post('/api/passes', { clipId, params: { kinds: ['specular'], geometry: 'da3', workLongEdge: 256 } })).status, 201);
    } finally {
      process.env.CK_PASSES_BACKEND = 'synthetic';
    }
    const ok = await post('/api/passes', { clipId, params: { kinds: ['depth'], geometry: 'da3', workLongEdge: 256 } });
    const run = await finish((await json(ok)).run.id);
    assert.equal(run.status, 'completed', run.error ?? run.logs.slice(-4).join('\n'));
  });

  it('asks for the geometry model when the real backend is used without it', async () => {
    fs.rmSync(path.join(s.engineDir, 'vfms/moge/model.pt'));
    process.env.CK_PASSES_BACKEND = 'moge';
    try {
      const r = await post('/api/passes', { clipId, params: {} });
      assert.equal(r.status, 400);
      assert.match((await json(r)).error, /MoGe-2.*Models/);
    } finally {
      process.env.CK_PASSES_BACKEND = 'synthetic';
    }
  });
});
