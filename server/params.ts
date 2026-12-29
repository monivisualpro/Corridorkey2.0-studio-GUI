import type { AppConfig, ClipInfo, JobParams, OutputKind } from '../shared/types';
import { ValidationError } from './errors';
import { isIdentity, normalizeRefine } from './refine';

export { ValidationError };

const OUTPUTS: OutputKind[] = ['alpha', 'fg', 'checker', 'cutout'];

function num(v: unknown, name: string, min: number, max: number, fallback: number): number {
  if (v === undefined || v === null || v === '') return fallback;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new ValidationError(`${name} must be between ${min} and ${max}.`);
  }
  return n;
}

function int(v: unknown, name: string, min: number, max: number, fallback: number): number {
  const n = num(v, name, min, max, fallback);
  if (!Number.isInteger(n)) throw new ValidationError(`${name} must be a whole number.`);
  return n;
}

function oneOf<T extends string>(v: unknown, name: string, allowed: readonly T[], fallback: T): T {
  if (v === undefined || v === null || v === '') return fallback;
  if (!allowed.includes(v as T)) throw new ValidationError(`${name} must be one of: ${allowed.join(', ')}.`);
  return v as T;
}

function flag(v: unknown, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : fallback;
}

/** Validate untrusted request data into a complete, safe JobParams object. */
export function normalizeParams(input: unknown, cfg: AppConfig, clip: ClipInfo): JobParams {
  const p = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;

  const hintMode = oneOf(p.hintMode, 'Hint mode', ['none', 'first_frame', 'video'] as const, 'none');
  let hintAssetId: string | undefined;
  if (hintMode !== 'none') {
    const wanted = hintMode === 'video' ? 'video' : 'first_frame';
    const asset = clip.hints.find((h) => h.id === p.hintAssetId && h.kind === wanted);
    if (!asset) {
      throw new ValidationError(
        hintMode === 'video'
          ? 'Upload a hint video for this clip first, or switch the hint mode to "No hint".'
          : 'Upload a first-frame matte for this clip first, or switch the hint mode to "No hint".',
      );
    }
    hintAssetId = asset.id;
  }

  const autoHann = flag(p.autoHann, cfg.autoHann);
  const hannChunk = int(p.hannChunk, 'Hann window', 1, 256, cfg.defaultHannChunk);
  const hannStride = int(p.hannStride, 'Hann stride', 1, 256, Math.max(1, Math.floor(hannChunk / 2)));
  if (!autoHann && hannStride > hannChunk) {
    throw new ValidationError('Hann stride cannot be larger than the Hann window.');
  }

  let outputs: OutputKind[] = ['alpha', 'fg'];
  if (p.outputs !== undefined) {
    if (!Array.isArray(p.outputs) || p.outputs.length === 0) {
      throw new ValidationError('Choose at least one output.');
    }
    const bad = p.outputs.filter((o) => !OUTPUTS.includes(o as OutputKind));
    if (bad.length) throw new ValidationError(`Unknown output: ${String(bad[0])}.`);
    outputs = [...new Set(p.outputs as OutputKind[])];
  }

  const numFrames = int(p.numFrames, 'Frame limit', -1, 1_000_000, -1);
  if (numFrames === 0) throw new ValidationError('Frame limit must be -1 (all frames) or at least 1.');

  let rangeStart: number | undefined;
  let rangeEnd: number | undefined;
  if (p.rangeStart !== undefined || p.rangeEnd !== undefined) {
    const last = Math.max(0, (clip.frames || 1) - 1);
    const a = int(p.rangeStart, 'Range start', 0, 10_000_000, 0);
    const b = int(p.rangeEnd, 'Range end', 0, 10_000_000, last);
    if (a > last) throw new ValidationError(`The range starts at frame ${a + 1}, but the clip has only ${last + 1} frames.`);
    if (b < a) throw new ValidationError('The range end must not be before its start.');
    const end = Math.min(b, last);
    if (!(a === 0 && end === last)) {
      rangeStart = a;
      rangeEnd = end;
    }
  }

  const outputFormat = oneOf(p.outputFormat, 'Output format', ['video', 'exr'] as const, 'video');
  const screenColor = oneOf(p.screenColor, 'Screen colour', ['green', 'blue'] as const, 'green');
  if (screenColor === 'blue') {
    if (outputFormat === 'exr') throw new ValidationError('Blue-screen mode works with video output only. Switch the file type to Video preview.');
    if (clip.kind === 'sequence') throw new ValidationError('Blue-screen mode is not available for image sequences yet. Import the shot as a video file instead.');
  }
  let autoRefine = null as JobParams['autoRefine'];
  if (p.autoRefine) {
    const r = normalizeRefine(p.autoRefine);
    if (!isIdentity(r)) {
      if (outputFormat === 'exr') throw new ValidationError('Matte tools work on video outputs. Switch the file type to Video preview.');
      if (!outputs.includes('alpha')) throw new ValidationError('Matte tools need the Alpha matte output. Tick "Alpha matte" or turn off the matte tools.');
      autoRefine = r;
    }
  }

  return {
    hintMode,
    hintAssetId,
    hintQuality: num(p.hintQuality, 'Hint quality', 0, 1, 0.95),
    carryHint: flag(p.carryHint, true),
    carryHintQuality: num(p.carryHintQuality, 'Carry hint quality', 0, 1, 0.95),
    autoHann,
    hannChunk,
    hannStride,
    lowVram: flag(p.lowVram, cfg.lowVramMode),
    despillStrength: num(p.despillStrength, 'Despill strength', 0, 1, 0.5),
    linearBrightness: num(p.linearBrightness, 'Brightness', 0.01, 8, 1),
    linearContrast: num(p.linearContrast, 'Contrast', 0.01, 8, 1),
    outputs,
    outputFormat,
    exrDtype: oneOf(p.exrDtype, 'EXR precision', ['half', 'float'] as const, 'half'),
    cutoutLinear: flag(p.cutoutLinear, false),
    pixFmt: oneOf(p.pixFmt, 'Pixel format', ['yuv444p10le', 'yuv444p'] as const, 'yuv444p10le'),
    crf: int(p.crf, 'Quality (CRF)', 0, 51, 12),
    numFrames,
    screenColor,
    autoRefine,
    keepAudio: flag(p.keepAudio, true),
    rangeStart,
    rangeEnd,
  };
}

export interface ArgInputs {
  params: JobParams;
  inputPath: string;
  outputDir: string;
  tempDir: string;
  ffmpegBin: string;
  hintPath?: string;
  /** Set for image-sequence clips: the engine reads the input as a folder of frames. */
  sequence?: { fps: number; linear: boolean };
}

/** Build the argument list for engine/infer.py. Pure so it can be unit tested. */
export function buildInferArgs(a: ArgInputs): string[] {
  const p = a.params;
  const args = ['--input', a.inputPath, '--output_dir', a.outputDir, '--temp_dir', a.tempDir];

  if (p.hintMode === 'first_frame' && a.hintPath) args.push('--hint_first_frame', a.hintPath);
  if (p.hintMode === 'video' && a.hintPath) args.push('--hint_video', a.hintPath);
  if (p.hintMode !== 'none') {
    args.push('--hint_quality', String(p.hintQuality));
    args.push('--carry_hint_quality', String(p.carryHintQuality));
    if (!p.carryHint) args.push('--no_carry_hint');
  }

  // Passing --low_vram or --hann_chunk switches the engine's automatic VRAM planner off.
  if (p.lowVram) {
    args.push('--low_vram');
  } else if (!p.autoHann) {
    args.push('--hann_chunk', String(p.hannChunk), '--hann_stride', String(p.hannStride));
  }

  args.push('--outputs', ...p.outputs);
  args.push('--output_format', p.outputFormat);
  if (p.outputFormat === 'exr') args.push('--exr_dtype', p.exrDtype);
  else args.push('--pix_fmt', p.pixFmt, '--crf', String(p.crf));
  if (p.cutoutLinear) args.push('--cutout_linear');

  args.push('--despill_strength', String(p.despillStrength));
  args.push('--linear_brightness', String(p.linearBrightness));
  args.push('--linear_contrast', String(p.linearContrast));
  if (p.numFrames > 0) args.push('--num_frames', String(p.numFrames));
  if (a.sequence) {
    args.push('--frame_dir_fps', String(a.sequence.fps));
    if (a.sequence.linear) args.push('--frame_dir_linear');
  }
  args.push('--ffmpeg_bin', a.ffmpegBin);
  return args;
}
