import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { AppConfig, ClipInfo } from '../shared/types';
import { buildInferArgs, normalizeParams } from '../server/params';

const engine = path.resolve('engine/CorridorKey2.0');
const cfg = { autoHann: true, defaultHannChunk: 80, defaultHannStride: 40, lowVramMode: false } as AppConfig;
const clip = { id: 'c', hints: [{ id: 'h', fileName: 'm.png', sizeBytes: 1, kind: 'first_frame' }, { id: 'v', fileName: 'v.mp4', sizeBytes: 1, kind: 'video' }] } as ClipInfo;

function parseWithRealEngine(args: string[]): { status: number | null; ns: Record<string, unknown>; err: string } {
  const r = spawnSync('python3', [path.resolve('tests/fixtures/parse_real_args.py'), engine, ...args], { encoding: 'utf-8' });
  let ns: Record<string, unknown> = {};
  try { ns = JSON.parse(r.stdout.trim().split('\n').pop() ?? '{}'); } catch { /* keep empty */ }
  return { status: r.status, ns, err: r.stderr };
}

const base = { inputPath: '/in.mp4', outputDir: '/out', tempDir: '/tmp/t', ffmpegBin: 'ffmpeg' };

describe('our command line is accepted by the real infer.py parser', () => {
  const cases: [string, unknown, string?][] = [
    ['defaults', {}],
    ['all outputs, manual hann', { outputs: ['alpha', 'fg', 'checker', 'cutout'], autoHann: false, hannChunk: 48, hannStride: 24 }],
    ['low vram', { lowVram: true }],
    ['exr float', { outputFormat: 'exr', exrDtype: 'float', cutoutLinear: true, outputs: ['cutout'] }],
    ['first-frame hint', { hintMode: 'first_frame', hintAssetId: 'h', hintQuality: 0.75, carryHint: false }, '/m.png'],
    ['hint video', { hintMode: 'video', hintAssetId: 'v', carryHintQuality: 0.5 }, '/v.mp4'],
    ['colour + frame limit', { despillStrength: 0.8, linearBrightness: 1.2, linearContrast: 0.9, numFrames: 24, pixFmt: 'yuv444p', crf: 18 }],
  ];
  for (const [name, input, hint] of cases) {
    it(name, () => {
      const args = buildInferArgs({ ...base, params: normalizeParams(input, cfg, clip), hintPath: hint });
      const r = parseWithRealEngine(args);
      assert.equal(r.status, 0, `real parser rejected: ${args.join(' ')}\n${r.err.slice(-400)}`);
      assert.equal(r.ns.input, '/in.mp4');
      assert.equal(r.ns.output_dir, '/out');
    });
  }
  it('image-sequence input (folder + fps + linear) is accepted by the real parser', () => {
    const args = buildInferArgs({ ...base, inputPath: '/frames/shot', sequence: { fps: 23.976, linear: true }, params: normalizeParams({ screenColor: 'green' }, cfg, clip) });
    const r = parseWithRealEngine(args);
    assert.equal(r.status, 0, `real parser rejected: ${args.join(' ')}\n${r.err.slice(-400)}`);
    assert.equal(r.ns.input, '/frames/shot');
    assert.equal(r.ns.frame_dir_fps, 23.976);
    assert.equal(r.ns.frame_dir_linear, true);
  });
  it('values arrive where we expect them', () => {
    const p = normalizeParams({ autoHann: false, hannChunk: 48, hannStride: 24, despillStrength: 0.8, numFrames: 24, outputs: ['alpha', 'cutout'] }, cfg, clip);
    const r = parseWithRealEngine(buildInferArgs({ ...base, params: p }));
    assert.equal(r.ns.hann_chunk, 48);
    assert.equal(r.ns.hann_stride, 24);
    assert.equal(r.ns.despill_strength, 0.8);
    assert.equal(r.ns.num_frames, 24);
    assert.deepEqual(r.ns.outputs, ['alpha', 'cutout']);
  });
});
