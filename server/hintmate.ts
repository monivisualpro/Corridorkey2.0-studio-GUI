import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { ValidationError } from './errors';

/**
 * Hint Mate: make the matte that tells CorridorKey "this is the subject" from the shot itself.
 *
 * Everything here is plain arithmetic on RGB frames, so it needs no model and no GPU and is
 * tested pixel by pixel. The result is only a *hint*: it can be rough. CorridorKey still does
 * the real keying (hair, motion blur, spill). The hint quality slider tells the engine how
 * much to trust it.
 */

export type ScreenChoice = 'green' | 'blue' | { r: number; g: number; b: number };

export interface ScreenKeyParams {
  /** The screen colour. 'green' and 'blue' are detected from the frame; an object is a picked colour (0..255). */
  screen: ScreenChoice;
  /** Colour distance (0..1, in chromaticity) up to which a pixel is certainly the screen. */
  tolerance: number;
  /** Width (0..1) of the soft transition above the tolerance. */
  softness: number;
  /** Remove specks and close pin-holes up to this many pixels (0..12). */
  cleanup: number;
  /** Anything enclosed by the subject becomes subject (fills holes such as a dark eye or a seam). */
  fillHoles: boolean;
  /** Keep only the largest connected region (drops rigs, stands and noise). */
  keepLargest: boolean;
  /** Blur the edge of the finished hint by this many pixels (0..8). */
  feather: number;
  invert: boolean;
}

export const DEFAULT_KEY: ScreenKeyParams = {
  screen: 'green',
  tolerance: 0.16,
  softness: 0.1,
  cleanup: 2,
  fillHoles: true,
  keepLargest: false,
  feather: 0,
  invert: false,
};

const num = (v: unknown, name: string, min: number, max: number, fallback: number): number => {
  if (v === undefined || v === null || v === '') return fallback;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new ValidationError(`${name} must be between ${min} and ${max}.`);
  return n;
};

export function normalizeKey(input: unknown): ScreenKeyParams {
  const p = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  let screen: ScreenChoice = 'green';
  if (p.screen === 'blue' || p.screen === 'green') screen = p.screen;
  else if (p.screen && typeof p.screen === 'object') {
    const o = p.screen as Record<string, unknown>;
    const r = Number(o.r);
    const g = Number(o.g);
    const b = Number(o.b);
    if (![r, g, b].every((v) => Number.isFinite(v) && v >= 0 && v <= 255)) throw new ValidationError('The screen colour needs red, green and blue values between 0 and 255.');
    screen = { r: Math.round(r), g: Math.round(g), b: Math.round(b) };
  } else if (p.screen !== undefined) throw new ValidationError('The screen must be "green", "blue" or a picked colour.');
  return {
    screen,
    tolerance: num(p.tolerance, 'Tolerance', 0, 1, DEFAULT_KEY.tolerance),
    softness: num(p.softness, 'Softness', 0, 1, DEFAULT_KEY.softness),
    cleanup: Math.round(num(p.cleanup, 'Clean-up', 0, 12, DEFAULT_KEY.cleanup)),
    fillHoles: typeof p.fillHoles === 'boolean' ? p.fillHoles : DEFAULT_KEY.fillHoles,
    keepLargest: typeof p.keepLargest === 'boolean' ? p.keepLargest : DEFAULT_KEY.keepLargest,
    feather: num(p.feather, 'Feather', 0, 8, DEFAULT_KEY.feather),
    invert: p.invert === true,
  };
}

// ------------------------------------------------------------------ colour
/**
 * Chromaticity of an 8-bit RGB triple: its red and green share of the total brightness.
 * Unlike a plain colour difference this does not change when the screen is in shadow
 * (a darker green has the same chromaticity), and the small constant keeps near-black
 * noise from looking like a strong colour.
 */
function chromaticity(r: number, g: number, b: number): [number, number] {
  const s = r + g + b + 24;
  return [r / s, g / s];
}

function median(hist: Uint32Array, total: number): number {
  let acc = 0;
  for (let i = 0; i < 256; i++) {
    acc += hist[i];
    if (acc * 2 >= total) return i;
  }
  return 255;
}

/**
 * Find the screen colour: the median colour of the pixels in which the chosen channel clearly dominates.
 * Returns null when there are too few such pixels (no screen in this frame).
 */
export function estimateScreenColor(rgb: Uint8Array, w: number, h: number, kind: 'green' | 'blue'): { r: number; g: number; b: number } | null {
  const hr = new Uint32Array(256);
  const hg = new Uint32Array(256);
  const hb = new Uint32Array(256);
  let n = 0;
  const px = w * h;
  for (let i = 0; i < px; i++) {
    const r = rgb[i * 3];
    const g = rgb[i * 3 + 1];
    const b = rgb[i * 3 + 2];
    const dom = kind === 'green' ? g > 1.25 * Math.max(r, b) + 10 : b > 1.25 * Math.max(r, g) + 10;
    if (!dom) continue;
    hr[r]++;
    hg[g]++;
    hb[b]++;
    n++;
  }
  if (n < px * 0.005) return null;
  return { r: median(hr, n), g: median(hg, n), b: median(hb, n) };
}

const smooth = (e0: number, e1: number, x: number): number => {
  if (e1 <= e0) return x >= e0 ? 1 : 0;
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

// ------------------------------------------------------------- morphology
/** Square-window erosion (min) or dilation (max) of a 0/1 mask, separable, radius r. */
function morph(src: Uint8Array, w: number, h: number, r: number, mode: 'min' | 'max'): Uint8Array {
  if (r <= 0) return src;
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  const keep = mode === 'min' ? 1 : 0; // value that survives when every neighbour agrees
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = keep;
      const a = Math.max(0, x - r);
      const b = Math.min(w - 1, x + r);
      for (let k = a; k <= b; k++) {
        const s = src[y * w + k];
        if (mode === 'min' ? s === 0 : s === 1) {
          v = 1 - keep;
          break;
        }
      }
      // pixels outside the frame are ignored, so a subject that touches the frame edge is not eaten
      tmp[y * w + x] = v;
    }
  }
  for (let y = 0; y < h; y++) {
    const a = Math.max(0, y - r);
    const b = Math.min(h - 1, y + r);
    for (let x = 0; x < w; x++) {
      let v = keep;
      for (let k = a; k <= b; k++) {
        const s = tmp[k * w + x];
        if (mode === 'min' ? s === 0 : s === 1) {
          v = 1 - keep;
          break;
        }
      }
      out[y * w + x] = v;
    }
  }
  return out;
}

/** Everything that is background (0) and not connected to the frame border becomes subject (1). */
export function fillEnclosedHoles(mask: Uint8Array, w: number, h: number): Uint8Array {
  const seen = new Uint8Array(w * h);
  const stack: number[] = [];
  const push = (i: number) => {
    if (!seen[i] && mask[i] === 0) {
      seen[i] = 1;
      stack.push(i);
    }
  };
  for (let x = 0; x < w; x++) {
    push(x);
    push((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    push(y * w);
    push(y * w + w - 1);
  }
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % w;
    const y = (i - x) / w;
    if (x > 0) push(i - 1);
    if (x < w - 1) push(i + 1);
    if (y > 0) push(i - w);
    if (y < h - 1) push(i + w);
  }
  const out = new Uint8Array(mask);
  for (let i = 0; i < out.length; i++) if (!seen[i]) out[i] = 1;
  return out;
}

/** Keep only the largest 4-connected region of subject pixels. */
export function keepLargestRegion(mask: Uint8Array, w: number, h: number): Uint8Array {
  const label = new Int32Array(w * h);
  let best = 0;
  let bestSize = 0;
  let next = 0;
  const stack: number[] = [];
  for (let s = 0; s < mask.length; s++) {
    if (mask[s] !== 1 || label[s] !== 0) continue;
    next++;
    let size = 0;
    label[s] = next;
    stack.push(s);
    while (stack.length) {
      const i = stack.pop()!;
      size++;
      const x = i % w;
      const y = (i - x) / w;
      const tryPush = (j: number) => {
        if (mask[j] === 1 && label[j] === 0) {
          label[j] = next;
          stack.push(j);
        }
      };
      if (x > 0) tryPush(i - 1);
      if (x < w - 1) tryPush(i + 1);
      if (y > 0) tryPush(i - w);
      if (y < h - 1) tryPush(i + w);
    }
    if (size > bestSize) {
      bestSize = size;
      best = next;
    }
  }
  const out = new Uint8Array(w * h);
  if (best) for (let i = 0; i < out.length; i++) if (label[i] === best) out[i] = 1;
  return out;
}

function boxBlur(src: Float32Array, w: number, h: number, r: number): Float32Array {
  if (r <= 0) return src;
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const win = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    let acc = 0;
    for (let k = -r; k <= r; k++) acc += src[y * w + Math.min(w - 1, Math.max(0, k))];
    for (let x = 0; x < w; x++) {
      tmp[y * w + x] = acc / win;
      acc += src[y * w + Math.min(w - 1, x + r + 1)] - src[y * w + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let k = -r; k <= r; k++) acc += tmp[Math.min(h - 1, Math.max(0, k)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / win;
      acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}

// ------------------------------------------------------------- the key
export interface KeyResult {
  /** 0 = screen / background, 255 = subject. */
  mask: Uint8Array;
  /** The screen colour that was used. Null when none was found. */
  screen: { r: number; g: number; b: number } | null;
  /** Share of the frame that is subject, 0..1. */
  coverage: number;
}

/** Turn one RGB frame into a rough subject matte, using how far each pixel's chromaticity is from the screen colour. */
export function screenKey(rgb: Uint8Array, w: number, h: number, params: ScreenKeyParams, fixedScreen?: { r: number; g: number; b: number } | null): KeyResult {
  const px = w * h;
  let screen: { r: number; g: number; b: number } | null;
  if (fixedScreen) screen = fixedScreen;
  else if (typeof params.screen === 'object') screen = params.screen;
  else screen = estimateScreenColor(rgb, w, h, params.screen);
  if (!screen) return { mask: new Uint8Array(px), screen: null, coverage: 0 };

  const [cx0, cy0] = chromaticity(screen.r, screen.g, screen.b);
  const soft = new Float32Array(px);
  const e0 = params.tolerance;
  const e1 = params.tolerance + Math.max(0.0001, params.softness);
  for (let i = 0; i < px; i++) {
    const r = rgb[i * 3];
    const g = rgb[i * 3 + 1];
    const b = rgb[i * 3 + 2];
    const sum = r + g + b + 24;
    const d = Math.hypot(r / sum - cx0, g / sum - cy0);
    const a = smooth(e0, e1, d);
    soft[i] = a;
  }

  const mask = finishMask(soft, w, h, params);
  let on = 0;
  for (let i = 0; i < px; i++) on += mask[i];
  return { mask, screen, coverage: on / 255 / px };
}

/** Shared clean-up for every kind of first guess: a soft 0..1 subject map in, an 8-bit hint out. */
export function finishMask(
  soft: Float32Array,
  w: number,
  h: number,
  params: Pick<ScreenKeyParams, 'cleanup' | 'fillHoles' | 'keepLargest' | 'feather' | 'invert'>,
): Uint8Array {
  const px = w * h;
  const hard = new Uint8Array(px);
  for (let i = 0; i < px; i++) hard[i] = soft[i] >= 0.5 ? 1 : 0;
  let m: Uint8Array = hard;
  if (params.cleanup > 0) {
    m = morph(morph(m, w, h, params.cleanup, 'min'), w, h, params.cleanup, 'max'); // open: removes specks
    m = morph(morph(m, w, h, params.cleanup, 'max'), w, h, params.cleanup, 'min'); // close: fills pin-holes
  }
  if (params.fillHoles) m = fillEnclosedHoles(m, w, h);
  if (params.keepLargest) m = keepLargestRegion(m, w, h);

  // keep the soft edge where the hard decision did not change, so edges stay natural
  const f = new Float32Array(px);
  for (let i = 0; i < px; i++) f[i] = m[i] === hard[i] ? (m[i] ? Math.max(0.5, soft[i]) : Math.min(0.5, soft[i])) : m[i];
  const finalF = params.feather > 0 ? boxBlur(f, w, h, Math.round(params.feather)) : f;

  const mask = new Uint8Array(px);
  for (let i = 0; i < px; i++) {
    const v = Math.round(Math.min(1, Math.max(0, finalF[i])) * 255);
    mask[i] = params.invert ? 255 - v : v;
  }
  return mask;
}

// ------------------------------------------------------------- depth key
export interface DepthKeyParams {
  /** Keep what lies between these two values of the depth pass (1 = nearest, 0 = farthest). */
  min: number;
  max: number;
  /** Width (0..0.5) of the soft transition at both ends. */
  soften: number;
  cleanup: number;
  fillHoles: boolean;
  keepLargest: boolean;
  feather: number;
  invert: boolean;
}

export const DEFAULT_DEPTH_KEY: DepthKeyParams = { min: 0.5, max: 1, soften: 0.04, cleanup: 2, fillHoles: true, keepLargest: false, feather: 0, invert: false };

export function normalizeDepthKey(input: unknown): DepthKeyParams {
  const p = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const min = num(p.min, 'Depth from', 0, 1, DEFAULT_DEPTH_KEY.min);
  const max = num(p.max, 'Depth to', 0, 1, DEFAULT_DEPTH_KEY.max);
  if (max <= min) throw new ValidationError('"Depth to" must be larger than "Depth from".');
  return {
    min,
    max,
    soften: num(p.soften, 'Softness', 0, 0.5, DEFAULT_DEPTH_KEY.soften),
    cleanup: Math.round(num(p.cleanup, 'Clean-up', 0, 12, DEFAULT_DEPTH_KEY.cleanup)),
    fillHoles: typeof p.fillHoles === 'boolean' ? p.fillHoles : DEFAULT_DEPTH_KEY.fillHoles,
    keepLargest: typeof p.keepLargest === 'boolean' ? p.keepLargest : DEFAULT_DEPTH_KEY.keepLargest,
    feather: num(p.feather, 'Feather', 0, 8, DEFAULT_DEPTH_KEY.feather),
    invert: p.invert === true,
  };
}

/** A depth slice as a hint: the subject is whatever lies in the chosen band of the depth pass. */
export function depthKey(rgb: Uint8Array, w: number, h: number, params: DepthKeyParams): { mask: Uint8Array; coverage: number } {
  const px = w * h;
  const soft = new Float32Array(px);
  const s = Math.max(0.0001, params.soften);
  for (let i = 0; i < px; i++) {
    const v = rgb[i * 3] / 255; // the preview is grey, so any channel will do
    soft[i] = smooth(params.min - s, params.min, v) * (1 - smooth(params.max, params.max + s, v));
  }
  const mask = finishMask(soft, w, h, params);
  let on = 0;
  for (let i = 0; i < px; i++) on += mask[i];
  return { mask, coverage: on / 255 / px };
}

// ------------------------------------------------------------- ffmpeg I/O
export function readAll(cmd: string, args: string[], timeoutMs: number, opts: { env?: NodeJS.ProcessEnv; cwd?: string } = {}): Promise<{ code: number | null; out: Buffer; err: string }> {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: opts.env, cwd: opts.cwd });
    } catch (e) {
      return resolve({ code: null, out: Buffer.alloc(0), err: (e as Error).message });
    }
    const chunks: Buffer[] = [];
    let err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (c: Buffer) => chunks.push(c));
    child.stderr.on('data', (c: Buffer) => (err += c.toString()));
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: null, out: Buffer.alloc(0), err: e.message });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out: Buffer.concat(chunks), err });
    });
  });
}

/** One frame of a video as raw RGB. */
export async function grabFrame(ffmpeg: string, video: string, frame: number, fps: number, w: number, h: number): Promise<Uint8Array> {
  const t = Math.max(0, (frame + 0.5) / Math.max(1, fps));
  const r = await readAll(ffmpeg, ['-v', 'error', '-ss', String(t), '-i', video, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], 60_000);
  if (r.code !== 0 || r.out.length < w * h * 3) throw new ValidationError(`That frame could not be read from the preview video${r.err ? `: ${r.err.trim().split('\n').slice(-1)[0]}` : '.'}`);
  return new Uint8Array(r.out.buffer, r.out.byteOffset, w * h * 3);
}

export interface HintVideoResult {
  frames: number;
  screen: { r: number; g: number; b: number } | null;
}

/**
 * Turn every frame of a video into a hint with `frameFn` and write the result as a hint video.
 * `padStart` and `padEnd` add black frames before and after, so a video that covers only part
 * of the clip still lines up with the source frames.
 */
export async function makeMaskVideo(opts: {
  ffmpeg: string;
  video: string;
  out: string;
  w: number;
  h: number;
  fps: number;
  frameFn: (rgb: Uint8Array) => Uint8Array;
  padStart?: number;
  padEnd?: number;
}): Promise<number> {
  const { ffmpeg, video, out, w, h, fps, frameFn } = opts;
  const frameBytes = w * h * 3;
  const dec = spawn(ffmpeg, ['-v', 'error', '-i', video, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const enc = spawn(
    ffmpeg,
    ['-y', '-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${w}x${h}`, '-r', String(fps), '-i', 'pipe:0', '-vf', 'format=yuv420p', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '14', '-movflags', '+faststart', out],
    { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] },
  );
  let decErr = '';
  let encErr = '';
  dec.stderr.on('data', (c: Buffer) => (decErr += c.toString()));
  enc.stderr.on('data', (c: Buffer) => (encErr += c.toString()));
  const encDone = new Promise<number | null>((res) => {
    enc.on('error', () => res(null));
    enc.on('close', (code) => res(code));
  });
  enc.stdin.on('error', () => undefined);
  const write = async (buf: Buffer) => {
    if (!enc.stdin.write(buf)) await new Promise<void>((r) => enc.stdin.once('drain', () => r()));
  };
  const black = Buffer.alloc(w * h);

  let carry: Buffer = Buffer.alloc(0);
  let frames = 0;
  try {
    for (let i = 0; i < (opts.padStart ?? 0); i++) await write(black);
    for await (const chunk of dec.stdout as AsyncIterable<Buffer>) {
      carry = carry.length ? Buffer.concat([carry, chunk]) : chunk;
      while (carry.length >= frameBytes) {
        const mask = frameFn(new Uint8Array(carry.buffer, carry.byteOffset, frameBytes));
        await write(Buffer.from(mask.buffer, mask.byteOffset, mask.length));
        frames++;
        carry = Buffer.from(carry.subarray(frameBytes));
      }
    }
    for (let i = 0; i < (opts.padEnd ?? 0); i++) await write(black);
  } finally {
    enc.stdin.end();
  }
  const code = await encDone;
  if (code !== 0 || !fs.existsSync(out)) {
    throw new ValidationError(`The hint video could not be written${encErr ? `: ${encErr.trim().split('\n').slice(-1)[0]}` : decErr ? `: ${decErr.trim().split('\n').slice(-1)[0]}` : '.'}`);
  }
  if (frames === 0) throw new ValidationError('The video has no frames to make a hint from.');
  return frames;
}

/**
 * Key every frame of a preview video and write the result as a hint video.
 * The screen colour is measured once (on the frame the person looked at) so the matte does not flicker.
 */
export async function makeKeyHintVideo(opts: {
  ffmpeg: string;
  video: string;
  out: string;
  w: number;
  h: number;
  fps: number;
  params: ScreenKeyParams;
  screen: { r: number; g: number; b: number } | null;
}): Promise<HintVideoResult> {
  let used = opts.screen;
  const frames = await makeMaskVideo({
    ffmpeg: opts.ffmpeg, video: opts.video, out: opts.out, w: opts.w, h: opts.h, fps: opts.fps,
    frameFn: (rgb) => {
      const res = screenKey(rgb, opts.w, opts.h, opts.params, used);
      if (!used && res.screen) used = res.screen;
      return res.mask;
    },
  });
  return { frames, screen: used };
}

/** ffmpeg arguments that turn a render's alpha video into a hint video that lines up with the source clip. */
export function takeToHintArgs(alpha: string, out: string, padStart: number, padEnd: number): string[] {
  // one tpad filter for both ends: two chained tpad filters lose frames
  const opts = [
    padStart > 0 ? `start=${padStart}:start_mode=add` : '',
    padEnd > 0 ? `stop=${padEnd}:stop_mode=add` : '',
  ].filter(Boolean);
  const pad = opts.length ? [`tpad=${opts.join(':')}:color=black`] : [];
  // pad after the conversion: black in yuv420p is the correct limited-range black, in gray16 it is not
  const vf = ['format=gbrp16le', 'extractplanes=g', 'format=yuv420p', ...pad].join(',');
  return ['-y', '-v', 'error', '-i', alpha, '-vf', vf, '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '14', '-movflags', '+faststart', out];
}
