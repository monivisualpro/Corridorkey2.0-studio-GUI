import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { channelMatrix, computeScopes, displayTransfer, matteStats, normalizeCounts } from '../src/lib/scopes';

const frame = (w: number, h: number, fill: (x: number, y: number) => [number, number, number]) => {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d.set([...fill(x, y), 255], (y * w + x) * 4);
  return d;
};

describe('scopes', () => {
  it('histogram, statistics and waveform of a two-colour frame', () => {
    const w = 10, h = 4;
    const img = frame(w, h, (x) => (x < 5 ? [0, 177, 64] : [200, 200, 200]));
    const s = computeScopes(img, w, h);
    assert.equal(s.hist.g[177], 20); assert.equal(s.hist.g[200], 20);
    assert.equal(s.hist.r[0], 20); assert.equal(s.hist.r[200], 20);
    assert.deepEqual(s.stats.min, [0, 177, 64]); assert.deepEqual(s.stats.max, [200, 200, 200]);
    assert.ok(Math.abs(s.stats.mean[0] - 100) < 1e-9);
    // waveform: column 0 holds only the luma of the green, column 9 only that of the grey
    const lg = Math.round(0.7152 * 177 + 0.0722 * 64);
    assert.equal(s.waveform[0 * 256 + lg], h); assert.equal(s.waveform[9 * 256 + 200], h);
    assert.equal(s.parade.r[0 * 256 + 0], h); assert.equal(s.parade.b[9 * 256 + 200], h);
    assert.equal(s.waveform.reduce((a, b) => a + b, 0), w * h);
  });

  it('vectorscope: grey sits at the centre, green is below and to the left, red is above', () => {
    const grey = computeScopes(frame(4, 4, () => [128, 128, 128]), 4, 4);
    assert.equal(grey.vector[128 * 256 + 128], 16);
    const green = computeScopes(frame(4, 4, () => [0, 177, 64]), 4, 4);
    const i = green.vector.findIndex((v) => v > 0);
    const cb = i % 256, cr = Math.floor(i / 256);
    assert.ok(cb < 128 && cr < 128, `green is at cb ${cb}, cr ${cr}`);
    const red = computeScopes(frame(4, 4, () => [220, 30, 30]), 4, 4);
    const j = red.vector.findIndex((v) => v > 0);
    assert.ok(Math.floor(j / 256) > 150, 'red has a high Cr');
  });

  it('matte statistics say how decisive a matte is', () => {
    const w = 10, h = 10;
    const m = frame(w, h, (x, y) => { const v = y < 5 ? 255 : y < 7 ? 128 : 0; return [v, v, v]; });
    const s = matteStats(m, w, h);
    assert.ok(Math.abs(s.opaque - 0.5) < 1e-9 && Math.abs(s.semi - 0.2) < 1e-9 && Math.abs(s.transparent - 0.3) < 1e-9);
    assert.ok(Math.abs(s.opaque + s.semi + s.transparent - 1) < 1e-9);
    assert.ok(Math.abs(s.mean - (0.5 + 0.2 * 128 / 255)) < 1e-9);
  });

  it('normalising counts for drawing, and the display transfer', () => {
    const n = normalizeCounts(new Uint32Array([0, 1, 100]));
    assert.equal(n[0], 0); assert.ok(n[1] > 0 && n[1] < n[2]); assert.equal(n[2], 255);
    assert.equal(normalizeCounts(new Uint32Array(4)).every((v) => v === 0), true);
    assert.deepEqual(displayTransfer(0, 1), { slope: 1, exponent: 1 });
    assert.deepEqual(displayTransfer(2, 2), { slope: 4, exponent: 0.5 });
    assert.equal(displayTransfer(0, 0).exponent, 20, 'a zero gamma cannot divide by zero');
  });

  it('channel views are 4x5 colour matrices', () => {
    for (const v of ['rgb', 'r', 'g', 'b', 'luma'] as const) assert.equal(channelMatrix(v).split(' ').length, 20);
    assert.equal(channelMatrix('rgb'), '1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 1 0');
    const g = channelMatrix('g').split(' ').map(Number);
    assert.deepEqual(g.slice(0, 5), [0, 1, 0, 0, 0]); assert.deepEqual(g.slice(5, 10), [0, 1, 0, 0, 0]);
  });
});
