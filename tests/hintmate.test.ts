import './isolate';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { estimateScreenColor, fillEnclosedHoles, keepLargestRegion, normalizeKey, screenKey, takeToHintArgs, DEFAULT_KEY } from '../server/hintmate';
import { normalizePoints, normalizeWand, wandSelect, DEFAULT_WAND } from '../server/wand';
import { boot, json, uploadClip, waitFor, type Booted } from './helpers';

process.env.CK_SEGMENT_BACKEND = 'synthetic'; // SAM 2 is replaced by a stand-in that draws a disc around the clicks

const SCREEN: [number, number, number] = [0, 177, 64];
const GRAY: [number, number, number] = [128, 128, 128];

/** A w x h green frame with filled rectangles painted over it. */
function frame(w: number, h: number, rects: { x: number; y: number; w: number; h: number; c: [number, number, number] }[], bg: [number, number, number] = SCREEN): Uint8Array {
  const px = new Uint8Array(w * h * 3);
  for (let i = 0; i < w * h; i++) px.set(bg, i * 3);
  for (const r of rects) {
    for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) px.set(r.c, (y * w + x) * 3);
  }
  return px;
}
const at = (m: Uint8Array, w: number, x: number, y: number) => m[y * w + x];

describe('hint mate: screen key (pure)', () => {
  const W = 80;
  const H = 60;
  const params = { ...DEFAULT_KEY, cleanup: 0, fillHoles: false, keepLargest: false, feather: 0 };

  it('separates a subject from a green screen', () => {
    const img = frame(W, H, [{ x: 20, y: 10, w: 40, h: 40, c: GRAY }]);
    const r = screenKey(img, W, H, params);
    assert.deepEqual(r.screen, { r: 0, g: 177, b: 64 });
    assert.equal(at(r.mask, W, 40, 30), 255, 'inside the subject');
    assert.equal(at(r.mask, W, 5, 5), 0, 'on the screen');
    assert.ok(Math.abs(r.coverage - (40 * 40) / (W * H)) < 0.01, `coverage ${r.coverage}`);
  });

  it('treats a shadow on the screen as screen, not as subject', () => {
    const img = frame(W, H, [{ x: 0, y: 0, w: 30, h: 60, c: [0, 100, 36] }, { x: 45, y: 20, w: 20, h: 20, c: GRAY }]);
    const r = screenKey(img, W, H, params);
    assert.equal(at(r.mask, W, 10, 30), 0, 'darker green of the same hue is still screen');
    assert.equal(at(r.mask, W, 55, 30), 255);
  });

  it('keeps dark and green-tinted subjects', () => {
    const img = frame(W, H, [{ x: 10, y: 10, w: 20, h: 20, c: [10, 10, 10] }, { x: 40, y: 10, w: 20, h: 20, c: [150, 165, 120] }]);
    const r = screenKey(img, W, H, params);
    assert.equal(at(r.mask, W, 20, 20), 255, 'black clothing');
    assert.equal(at(r.mask, W, 50, 20), 255, 'skin with a little spill');
  });

  it('tolerance decides how close to the screen colour still counts as screen', () => {
    const near: [number, number, number] = [40, 170, 70]; // slightly off the screen colour
    const img = frame(W, H, [{ x: 20, y: 10, w: 40, h: 40, c: near }]);
    const tight = screenKey(img, W, H, { ...params, tolerance: 0.01, softness: 0.01 }, { r: 0, g: 177, b: 64 });
    const loose = screenKey(img, W, H, { ...params, tolerance: 0.3 }, { r: 0, g: 177, b: 64 });
    assert.equal(at(tight.mask, W, 40, 30), 255);
    assert.equal(at(loose.mask, W, 40, 30), 0);
  });

  it('fills enclosed holes only when asked', () => {
    const img = frame(W, H, [{ x: 20, y: 10, w: 40, h: 40, c: GRAY }, { x: 35, y: 25, w: 8, h: 8, c: SCREEN }]);
    const off = screenKey(img, W, H, params);
    const on = screenKey(img, W, H, { ...params, fillHoles: true });
    assert.equal(at(off.mask, W, 38, 28), 0);
    assert.equal(at(on.mask, W, 38, 28), 255);
    assert.equal(at(on.mask, W, 5, 5), 0, 'the outside stays background');
  });

  it('a hole that touches the frame edge is background, not a hole', () => {
    const mask = new Uint8Array(W * H);
    for (let y = 10; y < 50; y++) for (let x = 10; x < 50; x++) mask[y * W + x] = 1;
    for (let y = 10; y < 20; y++) for (let x = 10; x < 20; x++) mask[y * W + x] = 0; // notch, still open to the outside
    const out = fillEnclosedHoles(mask, W, H);
    assert.equal(out[12 * W + 12], 0);
  });

  it('removes specks and keeps only the largest region when asked', () => {
    const img = frame(W, H, [{ x: 20, y: 10, w: 30, h: 40, c: GRAY }, { x: 60, y: 5, w: 3, h: 3, c: GRAY }, { x: 2, y: 50, w: 12, h: 6, c: GRAY }]);
    const clean = screenKey(img, W, H, { ...params, cleanup: 2 });
    assert.equal(at(clean.mask, W, 61, 6), 0, 'a 3 px speck is removed by clean-up 2');
    assert.equal(at(clean.mask, W, 8, 53), 255, 'a 12x6 patch survives clean-up 2');
    const largest = screenKey(img, W, H, { ...params, cleanup: 2, keepLargest: true });
    assert.equal(at(largest.mask, W, 8, 53), 0, 'the small patch is dropped');
    assert.equal(at(largest.mask, W, 35, 30), 255);
    assert.equal(keepLargestRegion(new Uint8Array(W * H), W, H).every((v) => v === 0), true);
  });

  it('closes pin-holes and keeps a subject that touches the frame edge', () => {
    const img = frame(W, H, [{ x: 0, y: 10, w: 40, h: 40, c: GRAY }, { x: 20, y: 28, w: 1, h: 1, c: SCREEN }]);
    const r = screenKey(img, W, H, { ...params, cleanup: 2 });
    assert.equal(at(r.mask, W, 20, 28), 255, 'a one pixel hole is closed');
    assert.equal(at(r.mask, W, 0, 30), 255, 'edge pixels of a subject are not eaten by the clean-up');
  });

  it('invert and feather behave', () => {
    const img = frame(W, H, [{ x: 20, y: 10, w: 40, h: 40, c: GRAY }]);
    const inv = screenKey(img, W, H, { ...params, invert: true });
    assert.equal(at(inv.mask, W, 40, 30), 0);
    assert.equal(at(inv.mask, W, 5, 5), 255);
    const soft = screenKey(img, W, H, { ...params, feather: 3 });
    const edge = at(soft.mask, W, 20, 30);
    assert.ok(edge > 20 && edge < 235, `a feathered edge is partly transparent, got ${edge}`);
    assert.equal(at(soft.mask, W, 40, 30), 255);
  });

  it('reports no screen when the frame has none, and detects blue', () => {
    const grayFrame = frame(W, H, [], GRAY);
    assert.equal(estimateScreenColor(grayFrame, W, H, 'green'), null);
    assert.equal(screenKey(grayFrame, W, H, params).screen, null);
    const blue = frame(W, H, [{ x: 20, y: 10, w: 40, h: 40, c: GRAY }], [20, 40, 200]);
    const c = estimateScreenColor(blue, W, H, 'blue');
    assert.deepEqual(c, { r: 20, g: 40, b: 200 });
    const r = screenKey(blue, W, H, { ...params, screen: 'blue' });
    assert.equal(at(r.mask, W, 40, 30), 255);
    assert.equal(at(r.mask, W, 2, 2), 0);
  });

  it('a picked colour is used as given', () => {
    const odd: [number, number, number] = [200, 40, 120];
    const img = frame(W, H, [{ x: 20, y: 10, w: 40, h: 40, c: GRAY }], odd);
    const r = screenKey(img, W, H, { ...params, screen: { r: 200, g: 40, b: 120 } });
    assert.equal(at(r.mask, W, 40, 30), 255);
    assert.equal(at(r.mask, W, 2, 2), 0);
  });

  it('validates parameters', () => {
    assert.equal(normalizeKey({}).tolerance, DEFAULT_KEY.tolerance);
    assert.throws(() => normalizeKey({ tolerance: 2 }), /between/);
    assert.throws(() => normalizeKey({ cleanup: 99 }), /between/);
    assert.throws(() => normalizeKey({ screen: 'red' }), /green.*blue/);
    assert.throws(() => normalizeKey({ screen: { r: 300, g: 0, b: 0 } }), /0 and 255/);
    assert.deepEqual(normalizeKey({ screen: { r: 1.4, g: 2, b: 3 } }).screen, { r: 1, g: 2, b: 3 });
  });
});

// ------------------------------------------------------------------- API
let s: Booted;
let greenId = '';
const dir = () => path.dirname(s.clipPath);
const post = (url: string, body: unknown) =>
  fetch(s.base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/** Gray values of a whole video as one buffer (one byte per pixel, frame after frame). */
function grayFrames(file: string, w: number, h: number): Buffer {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', `scale=${w}:${h}`, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 256 << 20 });
  return r.stdout;
}
const px = (buf: Buffer, w: number, h: number, frameNo: number, x: number, y: number) => buf[frameNo * w * h + y * w + x];

before(async () => {
  s = await boot();
  // 2 s of green screen with a gray box that moves to the right after one second
  const green = path.join(dir(), 'green.mp4');
  const r = spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x00b141:s=320x180:r=25:d=2', '-vf', "drawbox=x=100:y=40:w=100:h=100:color=0x808080:t=fill:enable='lt(n,25)',drawbox=x=160:y=40:w=100:h=100:color=0x808080:t=fill:enable='gte(n,25)',format=yuv420p", green]);
  assert.equal(r.status, 0, String(r.stderr));
  const up = await uploadClip(s.base, green);
  greenId = (await json(up)).clip.id;
  await s.ctx.clips.idle();
});
after(async () => s.close());

describe('hint mate: API', () => {
  it('keys one frame and serves the matte as a PNG', async () => {
    const res = await post(`/api/clips/${greenId}/hint-mate/key`, { frame: 3, key: { tolerance: 0.2 } });
    const body = await json(res);
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.ok(body.screen && body.screen.g > 150 && body.screen.r < 30, JSON.stringify(body.screen));
    assert.equal(body.width, 320);
    assert.ok(body.coverage > 0.15 && body.coverage < 0.25, `coverage ${body.coverage}`);
    const png = await fetch(s.base + body.url);
    assert.equal(png.status, 200);
    assert.equal(png.headers.get('content-type'), 'image/png');
    const f = path.join(dir(), 'key.png');
    fs.writeFileSync(f, Buffer.from(await png.arrayBuffer()));
    const g = grayFrames(f, 320, 180);
    assert.equal(px(g, 320, 180, 0, 150, 90), 255, 'subject');
    assert.equal(px(g, 320, 180, 0, 20, 20), 0, 'screen');
  });

  it('follows the subject to another frame', async () => {
    const body = await json(await post(`/api/clips/${greenId}/hint-mate/key`, { frame: 40, key: { tolerance: 0.2 } }));
    const f = path.join(dir(), 'key40.png');
    fs.writeFileSync(f, Buffer.from(await (await fetch(s.base + body.url)).arrayBuffer()));
    const g = grayFrames(f, 320, 180);
    assert.equal(px(g, 320, 180, 0, 200, 90), 255, 'the box has moved right');
    assert.equal(px(g, 320, 180, 0, 110, 90), 0, 'and left its old place');
  });

  it('eyedropper returns the colour under a point', async () => {
    const screen = await json(await post(`/api/clips/${greenId}/hint-mate/sample`, { frame: 0, x: 0.05, y: 0.05 }));
    assert.ok(screen.g > 150 && screen.r < 30, JSON.stringify(screen));
    const box = await json(await post(`/api/clips/${greenId}/hint-mate/sample`, { frame: 0, x: 0.47, y: 0.5 }));
    assert.ok(Math.abs(box.r - 128) < 12 && Math.abs(box.g - 128) < 12, JSON.stringify(box));
    assert.equal((await post(`/api/clips/${greenId}/hint-mate/sample`, { frame: 0, x: 2, y: 0 })).status, 400);
  });

  it('says so when there is no screen, and rejects bad input', async () => {
    const plain = await json(await post(`/api/clips/${greenId}/hint-mate/key`, { frame: 0, key: { screen: 'blue' } }));
    assert.equal(plain.screen, null);
    assert.match(plain.note, /No blue screen/);
    const bad = await post(`/api/clips/${greenId}/hint-mate/key`, { frame: 0, key: { tolerance: 9 } });
    assert.equal(bad.status, 400);
    const gone = await post('/api/clips/00000000-0000-4000-8000-000000000000/hint-mate/key', { frame: 0 });
    assert.equal(gone.status, 404);
  });

  it('makes the key the first-frame hint and replaces it on the next call', async () => {
    const one = await json(await post(`/api/clips/${greenId}/hint-mate/key-apply`, { kind: 'first_frame', frame: 0, key: {} }));
    assert.equal(one.hint.kind, 'first_frame');
    const two = await json(await post(`/api/clips/${greenId}/hint-mate/key-apply`, { kind: 'first_frame', frame: 0, key: { tolerance: 0.25 } }));
    const hints = two.clip.hints.filter((h: { kind: string }) => h.kind === 'first_frame');
    assert.equal(hints.length, 1, 'there is one current first-frame hint');
    assert.equal(hints[0].id, two.hint.id);
    // and the viewable copy is a PNG
    const view = await fetch(`${s.base}/media/clips/${greenId}/hints/${two.hint.id}/view`);
    assert.equal(view.status, 200);
    assert.equal(view.headers.get('content-type'), 'image/png');
  });

  it('writes a hint video with one frame per source frame that follows the subject', async () => {
    const res = await post(`/api/clips/${greenId}/hint-mate/key-apply`, { kind: 'video', frame: 0, key: { tolerance: 0.2 } });
    const body = await json(res);
    assert.equal(res.status, 200, JSON.stringify(body));
    const clip = body.clip;
    assert.equal(body.frames, clip.frames);
    const file = s.ctx.clips.hintPath(greenId, body.hint.id)!;
    const g = grayFrames(file, 320, 180);
    assert.equal(g.length / (320 * 180), clip.frames);
    assert.equal(px(g, 320, 180, 5, 150, 90), 255);
    assert.equal(px(g, 320, 180, 5, 20, 20), 0);
    assert.equal(px(g, 320, 180, 40, 200, 90), 255, 'moved box in a later frame');
    assert.equal(px(g, 320, 180, 40, 110, 90), 0);
    // replaced, not piled up
    const again = await json(await post(`/api/clips/${greenId}/hint-mate/key-apply`, { kind: 'video', frame: 0, key: {} }));
    assert.equal(again.clip.hints.filter((h: { kind: string }) => h.kind === 'video').length, 1);
    const view = await fetch(`${s.base}/media/clips/${greenId}/hints/${again.hint.id}/view`);
    assert.equal(view.headers.get('content-type'), 'video/mp4');
  });

  it('rejects a view of a hint that does not exist', async () => {
    assert.equal((await fetch(`${s.base}/media/clips/${greenId}/hints/deadbeef/view`)).status, 404);
    assert.equal((await fetch(`${s.base}/media/clips/${greenId}/hints/..%2F..%2Fx/view`)).status, 404);
  });

  it('the painter can replace a first-frame hint when it uploads', async () => {
    const png = path.join(dir(), 'paint.png');
    spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=white:s=64x36', '-frames:v', '1', png]);
    const up = (q: string) => fetch(`${s.base}/api/clips/${greenId}/hints?kind=first_frame&name=paint.png${q}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: fs.readFileSync(png) });
    await up('');
    const res = await json(await up('&replace=1'));
    assert.equal(res.clip.hints.filter((h: { kind: string }) => h.kind === 'first_frame').length, 1);
  });
});

describe('hint mate: take to hint', () => {
  it('pads a trimmed render so it lines up with the source frames', () => {
    // 15-frame matte: black for 5 frames then white
    const alpha = path.join(dir(), 'alpha15.mp4');
    let r = spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=64x36:r=25:d=0.2', '-f', 'lavfi', '-i', 'color=c=white:s=64x36:r=25:d=0.4', '-filter_complex', '[0][1]concat=n=2:v=1:a=0,format=yuv444p10le', '-c:v', 'libx264', '-crf', '10', '-pix_fmt', 'yuv444p10le', alpha]);
    assert.equal(r.status, 0, String(r.stderr));
    const out = path.join(dir(), 'hint_take.mp4');
    r = spawnSync('ffmpeg', takeToHintArgs(alpha, out, 10, 25));
    assert.equal(r.status, 0, String(r.stderr));
    const g = grayFrames(out, 64, 36);
    const frames = g.length / (64 * 36);
    assert.equal(frames, 10 + 15 + 25);
    assert.ok(px(g, 64, 36, 3, 30, 18) < 10, 'before the render: black');
    assert.ok(px(g, 64, 36, 12, 30, 18) < 10, 'render frame 3: still black');
    assert.ok(px(g, 64, 36, 20, 30, 18) > 245, 'render frame 10: white');
    assert.ok(px(g, 64, 36, 40, 30, 18) < 10, 'after the render: black again');
  });

  it('turns a finished render into the video hint', async () => {
    const created = await json(await post('/api/jobs', { clipId: greenId, params: { outputs: ['alpha', 'fg'] } }));
    const job = await waitFor(async () => {
      const j = (await json(await fetch(`${s.base}/api/jobs/${created.job.id}`))).job;
      return j.status === 'completed' || j.status === 'failed' ? j : false;
    }, 60000);
    assert.equal(job.status, 'completed', job.error);
    const res = await post(`/api/jobs/${job.id}/take-to-hint`, { source: 'raw' });
    const body = await json(res);
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.clip.hints.filter((h: { kind: string }) => h.kind === 'video').length, 1);
    const file = s.ctx.clips.hintPath(greenId, body.hint.id)!;
    const g = grayFrames(file, 320, 180);
    assert.ok(g.length > 0);
    assert.equal(px(g, 320, 180, 3, 100, 60), 255, 'the fake engine matte is a white box');
  });

  it('refuses refined matte that does not exist and unknown jobs', async () => {
    const jobs = (await json(await fetch(`${s.base}/api/jobs`))).jobs as { id: string }[];
    const r = await post(`/api/jobs/${jobs[0].id}/take-to-hint`, { source: 'refined' });
    assert.equal(r.status, 400);
    assert.match((await json(r)).error, /refined matte/);
    assert.equal((await post('/api/jobs/00000000-0000-4000-8000-000000000000/take-to-hint', {})).status, 404);
  });
});

describe('hint mate: click to select', () => {
  const W = 80, H = 60;
  const two = (): Uint8Array => frame(W, H, [{ x: 10, y: 10, w: 25, h: 40, c: [200, 60, 60] }, { x: 45, y: 10, w: 25, h: 40, c: [60, 60, 200] }], [90, 90, 90]);

  it('the magic wand selects the area that was clicked and nothing else', () => {
    const r = wandSelect(two(), W, H, [{ x: 20 / W, y: 30 / H, positive: true }], { ...DEFAULT_WAND, cleanup: 0 });
    assert.equal(at(r.mask, W, 20, 30), 255);
    assert.equal(at(r.mask, W, 55, 30), 0, 'the other box is a different colour');
    assert.equal(at(r.mask, W, 3, 3), 0);
    assert.ok(Math.abs(r.coverage - (25 * 40) / (W * H)) < 0.01, `coverage ${r.coverage}`);
  });

  it('more clicks add areas, negative clicks take them away, tolerance widens the area', () => {
    const both = wandSelect(two(), W, H, [{ x: 20 / W, y: 30 / H, positive: true }, { x: 55 / W, y: 30 / H, positive: true }], { ...DEFAULT_WAND, cleanup: 0 });
    assert.equal(at(both.mask, W, 20, 30), 255);
    assert.equal(at(both.mask, W, 55, 30), 255);
    const minus = wandSelect(two(), W, H, [{ x: 20 / W, y: 30 / H, positive: true }, { x: 55 / W, y: 30 / H, positive: true }, { x: 55 / W, y: 30 / H, positive: false }], { ...DEFAULT_WAND, cleanup: 0 });
    assert.equal(at(minus.mask, W, 55, 30), 0);
    assert.equal(at(minus.mask, W, 20, 30), 255);
    const wide = wandSelect(two(), W, H, [{ x: 20 / W, y: 30 / H, positive: true }], { ...DEFAULT_WAND, cleanup: 0, tolerance: 0.6 });
    assert.equal(at(wide.mask, W, 55, 30), 255, 'a very loose tolerance spills into the other colours');
  });

  it('validates clicks', () => {
    assert.throws(() => normalizePoints('x'), /list/);
    assert.throws(() => normalizePoints([{ x: 2, y: 0 }]), /between 0 and 1/);
    assert.throws(() => normalizePoints(Array.from({ length: 40 }, () => ({ x: 0.5, y: 0.5 }))), /At most/);
    assert.deepEqual(normalizePoints([{ x: 0.1, y: 0.2, label: 0 }]), [{ x: 0.1, y: 0.2, positive: false }]);
    assert.throws(() => normalizeWand({ tolerance: 5 }), /between/);
  });

  it('API: wand and the SAM 2 route (stand-in model) return a mask PNG', async () => {
    const s2 = await boot();
    try {
      const green = path.join(path.dirname(s2.clipPath), 'green.mp4');
      const g = spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x00b141:s=320x180:r=25:d=2', '-vf', 'drawbox=x=100:y=40:w=100:h=100:color=0x808080:t=fill,format=yuv420p', green]);
      assert.equal(g.status, 0);
      const id = (await json(await uploadClip(s2.base, green))).clip.id;
      await s2.ctx.clips.idle();
      const call = (body: unknown) => fetch(`${s2.base}/api/clips/${id}/hint-mate/select`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const decode = async (url: string) => {
        const f = path.join(path.dirname(s2.clipPath), `sel_${Math.random().toString(36).slice(2)}.png`);
        fs.writeFileSync(f, Buffer.from(await (await fetch(s2.base + url)).arrayBuffer()));
        return spawnSync('ffmpeg', ['-v', 'error', '-i', f, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 1 << 26 }).stdout;
      };
      // wand: click the grey box
      const w = await json(await call({ frame: 0, method: 'wand', points: [{ x: 0.47, y: 0.5, label: 1 }] }));
      assert.ok(w.url, JSON.stringify(w));
      assert.ok(w.coverage > 0.15 && w.coverage < 0.25, `wand coverage ${w.coverage}`);
      const wm = await decode(w.url);
      assert.equal(wm[Math.round(0.5 * w.height) * w.width + Math.round(0.47 * w.width)], 255);
      assert.equal(wm[5 * w.width + 5], 0);
      // SAM 2 stand-in: a disc around the click, a negative click carves a hole
      const sam = await json(await call({ frame: 0, method: 'sam2', points: [{ x: 0.5, y: 0.5, label: 1 }] }));
      assert.ok(sam.url, JSON.stringify(sam));
      assert.ok(sam.coverage > 0.05 && sam.coverage < 0.25, `sam coverage ${sam.coverage}`);
      const sm = await decode(sam.url);
      assert.equal(sm[Math.round(0.5 * sam.height) * sam.width + Math.round(0.5 * sam.width)], 255);
      const carved = await json(await call({ frame: 0, method: 'sam2', points: [{ x: 0.5, y: 0.5, label: 1 }, { x: 0.5, y: 0.5, label: 0 }] }));
      assert.ok(carved.coverage < sam.coverage);
      // box prompt
      assert.equal((await call({ frame: 0, method: 'sam2', box: [0.4, 0.4, 0.3, 0.6] })).status, 400);
      assert.ok((await json(await call({ frame: 0, method: 'sam2', box: [0.3, 0.3, 0.7, 0.7] }))).url);
      // SAM 3 by words: needs the licence confirmed first, then (stand-in model) draws a disc in the middle
      const refused = await call({ frame: 0, method: 'sam3', text: 'the grey box' });
      assert.equal(refused.status, 400);
      assert.match((await json(refused)).error, /read the licence/);
      assert.equal((await fetch(`${s2.base}/api/licences`).then((r) => r.json())).sam3, false);
      const ack = await fetch(`${s2.base}/api/models/sam3/licence`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accepted: true }) });
      assert.equal((await json(ack)).licenceAccepted, true);
      assert.equal((await fetch(`${s2.base}/api/licences`).then((r) => r.json())).sam3, true);
      const words = await json(await call({ frame: 0, method: 'sam3', text: 'the grey box' }));
      assert.ok(words.url, JSON.stringify(words));
      assert.ok(words.coverage > 0.05 && words.coverage < 0.3, `sam3 coverage ${words.coverage}`);
      const wd = await decode(words.url);
      assert.equal(wd[Math.round(0.5 * words.height) * words.width + Math.round(0.5 * words.width)], 255);
      assert.equal(wd[3 * words.width + 3], 0);
      const noText = await call({ frame: 0, method: 'sam3', text: '   ' });
      assert.equal(noText.status, 400);
      assert.match((await json(noText)).error, /Describe the subject/);
      const unknown = await call({ frame: 0, method: 'sam4', points: [{ x: 0.5, y: 0.5, label: 1 }] });
      assert.equal(unknown.status, 400);
      assert.match((await json(unknown)).error, /Unknown selection method/);
      // refusals
      for (const [body, re] of [
        [{ frame: 0, points: [] }, /Click the subject/],
        [{ frame: 0, method: 'wand', points: [{ x: 0.5, y: 0.5, label: 0 }] }, /Click the subject/],
        [{ frame: 0, points: [{ x: 3, y: 0 }] }, /between 0 and 1/],
      ] as [unknown, RegExp][]) {
        const r = await call(body);
        assert.equal(r.status, 400);
        assert.match((await json(r)).error, re);
      }
      // without the stand-in, a missing SAM 2 model is explained
      process.env.CK_SEGMENT_BACKEND = 'real';
      try {
        const r = await call({ frame: 0, method: 'sam2', points: [{ x: 0.5, y: 0.5, label: 1 }] });
        assert.equal(r.status, 400);
        assert.match((await json(r)).error, /Models.*Optional models/);
      } finally {
        process.env.CK_SEGMENT_BACKEND = 'synthetic';
      }
    } finally {
      await s2.close();
    }
  });
});

describe('hint mate: keyframes', () => {
  it('stores keyframes and carries them across a moving clip', async () => {
    const s3 = await boot();
    try {
      const move = path.join(path.dirname(s3.clipPath), 'move.mp4');
      const g = spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x30a050:s=320x180:r=25:d=2,noise=alls=40:allf=u:all_seed=7', '-f', 'lavfi', '-i', 'color=c=0x909090:s=80x80:r=25:d=2,noise=alls=40:allf=u:all_seed=11', '-filter_complex', "[0][1]overlay=x='20+t*60':y=50,format=yuv420p", '-c:v', 'libx264', '-crf', '12', move]);
      assert.equal(g.status, 0, String(g.stderr));
      const id = (await json(await uploadClip(s3.base, move))).clip.id;
      await s3.ctx.clips.idle();
      const png = (x: number) => {
        const f = path.join(path.dirname(s3.clipPath), `kfsrc${x}.png`);
        const r = spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=320x180', '-vf', `drawbox=x=${x}:y=50:w=80:h=80:color=white:t=fill`, '-frames:v', '1', f]);
        assert.equal(r.status, 0);
        return fs.readFileSync(f);
      };
      const put = (frame: number, body: Buffer) => fetch(`${s3.base}/api/clips/${id}/hint-mate/keyframes?frame=${frame}`, { method: 'POST', headers: { "Content-Type": "application/octet-stream" }, body: new Uint8Array(body) });
      assert.equal((await fetch(`${s3.base}/api/clips/${id}/hint-mate/keyframes`).then((r) => r.json())).frames.length, 0);
      assert.equal((await post2(s3, id)).status, 400, 'nothing to carry yet');
      assert.equal((await put(0, png(20))).status, 201);
      const two = await json(await put(49, png(137)));
      assert.deepEqual(two.frames, [0, 49]);
      assert.equal((await put(500, png(20))).status, 400, 'outside the clip');
      assert.equal((await put(3, Buffer.from('not a png at all'))).status, 400);
      assert.equal((await fetch(`${s3.base}/media/clips/${id}/hintmate/keyframe/49`)).headers.get('content-type'), 'image/png');
      assert.equal((await fetch(`${s3.base}/media/clips/${id}/hintmate/keyframe/7`)).status, 404);

      const res = await post2(s3, id);
      const body = await json(res);
      assert.equal(res.status, 200, JSON.stringify(body));
      assert.equal(body.keyframes, 2);
      const file = s3.ctx.clips.hintPath(id, body.hint.id)!;
      const raw = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 1 << 28 }).stdout;
      const n = raw.length / (320 * 180);
      assert.equal(n, body.clip.frames);
      const px = (f: number, x: number, y: number) => raw[f * 320 * 180 + y * 320 + x];
      assert.equal(px(25, 120, 90), 255, 'the box has moved to about x = 80..160 by frame 26');
      assert.equal(px(25, 30, 90), 0);
      assert.equal(px(25, 220, 90), 0);
      // removing a keyframe
      assert.deepEqual((await fetch(`${s3.base}/api/clips/${id}/hint-mate/keyframes/49`, { method: 'DELETE' }).then((r) => r.json())).frames, [0]);
    } finally {
      await s3.close();
    }
  });
});
const post2 = (b: Booted, id: string) => fetch(`${b.base}/api/clips/${id}/hint-mate/propagate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
