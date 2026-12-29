import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AppConfig, ClipInfo } from '../shared/types';
import { sanitizePatch } from '../server/config';
import { classifyOutput, explainFailure, parseEngineLine } from '../server/jobs';
import { buildInferArgs, normalizeParams, ValidationError } from '../server/params';
import { safeFileName, isInside } from '../server/env';
import { parseNvidiaSmi } from '../server/live';

const cfg = {
  autoHann: true, defaultHannChunk: 80, defaultHannStride: 40, lowVramMode: false,
} as AppConfig;
const clip = { id: 'c', hints: [{ id: 'h1', fileName: 'm.png', sizeBytes: 1, kind: 'first_frame' }] } as ClipInfo;

describe('normalizeParams', () => {
  it('fills safe defaults', () => {
    const p = normalizeParams({}, cfg, clip);
    assert.deepEqual(p.outputs, ['alpha', 'fg']);
    assert.equal(p.hintMode, 'none');
    assert.equal(p.despillStrength, 0.5);
    assert.equal(p.numFrames, -1);
  });
  it('rejects out-of-range and unknown values', () => {
    assert.throws(() => normalizeParams({ despillStrength: 2 }, cfg, clip), ValidationError);
    assert.throws(() => normalizeParams({ outputs: ['evil'] }, cfg, clip), ValidationError);
    assert.throws(() => normalizeParams({ outputs: [] }, cfg, clip), ValidationError);
    assert.throws(() => normalizeParams({ crf: 99 }, cfg, clip), ValidationError);
    assert.throws(() => normalizeParams({ numFrames: 0 }, cfg, clip), ValidationError);
    assert.throws(() => normalizeParams({ autoHann: false, hannChunk: 8, hannStride: 9 }, cfg, clip), ValidationError);
  });
  it('requires an uploaded hint of the right kind', () => {
    assert.throws(() => normalizeParams({ hintMode: 'first_frame' }, cfg, clip), ValidationError);
    assert.throws(() => normalizeParams({ hintMode: 'video', hintAssetId: 'h1' }, cfg, clip), ValidationError);
    const p = normalizeParams({ hintMode: 'first_frame', hintAssetId: 'h1' }, cfg, clip);
    assert.equal(p.hintAssetId, 'h1');
  });
});

describe('buildInferArgs', () => {
  const base = { inputPath: '/in.mp4', outputDir: '/out', tempDir: '/tmp/x', ffmpegBin: 'ffmpeg' };
  it('leaves Hann sizing to the engine when auto', () => {
    const a = buildInferArgs({ ...base, params: normalizeParams({}, cfg, clip) });
    assert.ok(!a.includes('--hann_chunk'));
    assert.ok(!a.includes('--low_vram'));
    assert.deepEqual(a.slice(a.indexOf('--outputs') + 1, a.indexOf('--outputs') + 3), ['alpha', 'fg']);
  });
  it('passes manual Hann, hints and frame limit', () => {
    const params = normalizeParams({ autoHann: false, hannChunk: 8, hannStride: 4, hintMode: 'first_frame', hintAssetId: 'h1', numFrames: 12, outputs: ['cutout'], carryHint: false }, cfg, clip);
    const a = buildInferArgs({ ...base, params, hintPath: '/m.png' });
    assert.equal(a[a.indexOf('--hann_chunk') + 1], '8');
    assert.equal(a[a.indexOf('--hann_stride') + 1], '4');
    assert.equal(a[a.indexOf('--hint_first_frame') + 1], '/m.png');
    assert.ok(a.includes('--no_carry_hint'));
    assert.equal(a[a.indexOf('--num_frames') + 1], '12');
  });
  it('uses low VRAM instead of Hann flags, and EXR options', () => {
    const params = normalizeParams({ lowVram: true, autoHann: false, outputFormat: 'exr', exrDtype: 'float' }, cfg, clip);
    const a = buildInferArgs({ ...base, params });
    assert.ok(a.includes('--low_vram'));
    assert.ok(!a.includes('--hann_chunk'));
    assert.equal(a[a.indexOf('--exr_dtype') + 1], 'float');
    assert.ok(!a.includes('--crf'));
  });
});

describe('engine log parsing', () => {
  it('maps window lines to progress', () => {
    const r = parseEngineLine('      window 3/6 [40:60]', 120)!;
    assert.equal(r.frame, 60);
    assert.equal(r.progress, Math.round(6 + 90 * 0.5));
  });
  it('recognises stages and ignores noise', () => {
    assert.equal(parseEngineLine('Loading CorridorKey v2 runtime weights: x', 10)?.stage, 'Loading model weights');
    assert.equal(parseEngineLine('hello', 10), null);
  });
  it('explains common failures', () => {
    assert.match(explainFailure(['CUDA out of memory'], 1), /Low VRAM/);
    assert.match(explainFailure(['RuntimeError: boom'], 1), /boom/);
    assert.match(explainFailure([], 3), /exit code 3/);
    // the exact crash reported from a real render
    const moge = explainFailure(["ModuleNotFoundError: No module named 'moge.utils.geometry_torch'"], 1);
    assert.match(moge, /engine file is missing/);
    assert.match(moge, /Repair engine files/);
    assert.match(explainFailure(["ModuleNotFoundError: No module named 'cv2'"], 1), /Python package is missing.*Install engine/);
  });
  it('classifies outputs', () => {
    assert.equal(classifyOutput('a_alpha.mp4'), 'alpha');
    assert.equal(classifyOutput('a_fg.mp4'), 'fg');
    assert.equal(classifyOutput('a_checker_comp_despill050.mp4'), 'checker');
    assert.equal(classifyOutput('a_cutout.mov'), 'cutout');
    assert.equal(classifyOutput('a_cutout_exr'), 'cutout');
    assert.equal(classifyOutput('a_settings.txt'), 'other');
  });
});

describe('config + path safety', () => {
  it('validates settings patches', () => {
    assert.throws(() => sanitizePatch({ cudaDevice: 'abc' }), /CUDA/);
    assert.throws(() => sanitizePatch({ hfEndpoint: 'ftp://x' }), /http/);
    assert.throws(() => sanitizePatch({ defaultHannChunk: 0 }));
    assert.throws(() => sanitizePatch([]));
    assert.deepEqual(sanitizePatch({ unknownKey: 1, autoHann: false }), { autoHann: false });
    assert.equal(sanitizePatch({ hfEndpoint: 'https://hf-mirror.com/' }).hfEndpoint, 'https://hf-mirror.com');
  });
  it('sanitises file names and containment', () => {
    assert.equal(safeFileName('../../etc/passwd'), 'passwd');
    assert.equal(safeFileName('a<b>:c.mp4'), 'a_b__c.mp4');
    assert.equal(safeFileName('...'), 'file');
    assert.ok(isInside('/a/b', '/a/b/c'));
    assert.ok(!isInside('/a/b', '/a/bc'));
    assert.ok(!isInside('/a/b', '/a/b/../x'));
  });
});

describe('live GPU status parsing', () => {
  it('parses nvidia-smi rows, including names with commas and multiple cards', () => {
    const g = parseNvidiaSmi('NVIDIA GeForce RTX 4090, 8800, 24564, 63\nNVIDIA RTX A6000, Ada, 120, 49140, 4\n');
    assert.equal(g.length, 2);
    assert.deepEqual(g[0], { name: 'NVIDIA GeForce RTX 4090', usedMb: 8800, totalMb: 24564, utilPct: 63 });
    assert.equal(g[1].name, 'NVIDIA RTX A6000, Ada');
    assert.equal(g[1].totalMb, 49140);
  });
  it('ignores junk and empty output', () => {
    assert.deepEqual(parseNvidiaSmi(''), []);
    assert.deepEqual(parseNvidiaSmi('NVIDIA-SMI has failed because it could not communicate'), []);
  });
});
