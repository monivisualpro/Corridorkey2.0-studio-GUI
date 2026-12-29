import { deflateSync } from 'node:zlib';
import type { GarbagePolygon, RefineParams } from '../shared/types';
import { ValidationError } from './errors';

// ------------------------------------------------------------- validation
const num = (v: unknown, name: string, min: number, max: number, fallback: number): number => {
  if (v === undefined || v === null || v === '') return fallback;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new ValidationError(`${name} must be between ${min} and ${max}.`);
  return n;
};

export const DEFAULT_REFINE: RefineParams = {
  garbage: [],
  garbageFeather: 0,
  shrink: 0,
  feather: 0,
  clipBlack: 0,
  clipWhite: 1,
  closeHoles: 0,
  invert: false,
};

export function normalizeRefine(input: unknown): RefineParams {
  const p = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const garbage: GarbagePolygon[] = [];
  if (p.garbage !== undefined) {
    if (!Array.isArray(p.garbage)) throw new ValidationError('Garbage mattes must be a list.');
    if (p.garbage.length > 16) throw new ValidationError('Use at most 16 garbage mattes.');
    p.garbage.forEach((g, i) => {
      const o = (g ?? {}) as Record<string, unknown>;
      if (!Array.isArray(o.points) || o.points.length < 3 || o.points.length > 200) {
        throw new ValidationError(`Garbage matte ${i + 1} needs between 3 and 200 corner points.`);
      }
      const points = o.points.map((pt) => {
        const q = (pt ?? {}) as Record<string, unknown>;
        const x = Number(q.x);
        const y = Number(q.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) throw new ValidationError(`Garbage matte ${i + 1} has an invalid point.`);
        return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
      });
      const mode = o.mode === 'remove' ? 'remove' : 'keep';
      garbage.push({ id: String(o.id ?? `g${i}`).slice(0, 40), mode, points });
    });
  }
  const clipBlack = num(p.clipBlack, 'Clip black', 0, 0.9, 0);
  const clipWhite = num(p.clipWhite, 'Clip white', 0.1, 1, 1);
  if (clipWhite - clipBlack < 0.05) throw new ValidationError('Clip white must be above clip black.');
  return {
    garbage,
    garbageFeather: num(p.garbageFeather, 'Garbage edge softness', 0, 60, 0),
    shrink: Math.round(num(p.shrink, 'Shrink / grow', -25, 25, 0)),
    feather: num(p.feather, 'Feather', 0, 40, 0),
    clipBlack,
    clipWhite,
    closeHoles: Math.round(num(p.closeHoles, 'Close holes', 0, 25, 0)),
    invert: p.invert === true,
  };
}

export function isIdentity(r: RefineParams): boolean {
  return (
    r.garbage.length === 0 && r.shrink === 0 && r.feather === 0 && r.clipBlack === 0 && r.clipWhite === 1 && r.closeHoles === 0 && !r.invert
  );
}

// ------------------------------------------------------- polygon rasteriser
/** Scanline even-odd fill. Returns 255 inside the polygon, 0 outside. */
function fillPolygon(mask: Uint8Array, w: number, h: number, pts: { x: number; y: number }[]): void {
  const xs = pts.map((p) => p.x * w);
  const ys = pts.map((p) => p.y * h);
  const minY = Math.max(0, Math.floor(Math.min(...ys)));
  const maxY = Math.min(h - 1, Math.ceil(Math.max(...ys)));
  const n = pts.length;
  for (let y = minY; y <= maxY; y++) {
    const cy = y + 0.5;
    const hits: number[] = [];
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const y1 = ys[j];
      const y2 = ys[i];
      if ((y1 <= cy && y2 > cy) || (y2 <= cy && y1 > cy)) {
        hits.push(xs[j] + ((cy - y1) / (y2 - y1)) * (xs[i] - xs[j]));
      }
    }
    hits.sort((a, b) => a - b);
    for (let k = 0; k + 1 < hits.length; k += 2) {
      const a = Math.max(0, Math.round(hits[k]));
      const b = Math.min(w, Math.round(hits[k + 1]));
      mask.fill(255, y * w + a, y * w + b);
    }
  }
}

/** Combine keep and remove shapes into one 8-bit mask (255 = keep the matte). */
export function rasterizeGarbage(polys: GarbagePolygon[], w: number, h: number): Uint8Array {
  const keeps = polys.filter((p) => p.mode === 'keep');
  const removes = polys.filter((p) => p.mode === 'remove');
  const out = new Uint8Array(w * h);
  if (keeps.length === 0) out.fill(255);
  else for (const k of keeps) fillPolygon(out, w, h, k.points);
  if (removes.length) {
    const cut = new Uint8Array(w * h);
    for (const r of removes) fillPolygon(cut, w, h, r.points);
    for (let i = 0; i < out.length; i++) if (cut[i]) out[i] = 0;
  }
  return out;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** Minimal 8-bit grayscale PNG encoder (no dependencies). */
export function encodeGrayPng(pixels: Uint8Array, w: number, h: number): Buffer {
  const raw = Buffer.alloc((w + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w + 1)] = 0;
    Buffer.from(pixels.buffer, pixels.byteOffset + y * w, w).copy(raw, y * (w + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // grayscale
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// -------------------------------------------------------------- ffmpeg chain
const repeat = (filter: string, times: number) => Array.from({ length: times }, () => filter).join(',');

/**
 * Filter chain that turns a gray16le matte into the refined matte.
 * Order: levels, close holes, shrink/grow, feather, invert. The garbage mask is
 * multiplied last by the caller so its own edge softness stays under its control.
 */
export function matteChain(r: RefineParams): string {
  const parts: string[] = [];
  if (r.clipBlack > 0 || r.clipWhite < 1) {
    const b = r.clipBlack.toFixed(4);
    const w = r.clipWhite.toFixed(4);
    // plain "lut" on purpose: "lutyuv" treats gray as limited-range video and caps white at 235
    parts.push(`lut=y='clip((val-${b}*65535)/(${w}-${b}),0,65535)'`);
  }
  if (r.closeHoles > 0) parts.push(repeat('dilation=threshold0=65535', r.closeHoles), repeat('erosion=threshold0=65535', r.closeHoles));
  if (r.shrink > 0) parts.push(repeat('erosion=threshold0=65535', r.shrink));
  if (r.shrink < 0) parts.push(repeat('dilation=threshold0=65535', -r.shrink));
  if (r.feather > 0) parts.push(`gblur=sigma=${r.feather.toFixed(2)}:steps=2`);
  if (r.invert) parts.push('negate');
  return parts.join(',');
}

/** Decode the engine's alpha video back to a true full-range gray16le matte. */
export const DECODE_ALPHA = 'format=gbrp16le,extractplanes=g';
