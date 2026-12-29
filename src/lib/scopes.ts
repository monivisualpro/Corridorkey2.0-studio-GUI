/** Scope maths for the viewer: histograms, waveform, RGB parade, vectorscope and matte statistics. Pure functions on RGBA bytes. */

export interface ScopeData {
  w: number;
  h: number;
  /** 256-bin histograms of red, green, blue and luma. */
  hist: { r: Uint32Array; g: Uint32Array; b: Uint32Array; l: Uint32Array };
  /** Luma waveform: for every column, how many pixels have each of 256 levels. Index = x * 256 + level. */
  waveform: Uint32Array;
  /** The same per channel (the RGB parade). */
  parade: { r: Uint32Array; g: Uint32Array; b: Uint32Array };
  /** Vectorscope: 256 x 256 counts of Cb (across) and Cr (up), centre = no colour. Index = cr * 256 + cb. */
  vector: Uint32Array;
  stats: { mean: [number, number, number]; min: [number, number, number]; max: [number, number, number]; luma: number };
}

export const luma709 = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

export function computeScopes(rgba: Uint8ClampedArray | Uint8Array, w: number, h: number): ScopeData {
  const hist = { r: new Uint32Array(256), g: new Uint32Array(256), b: new Uint32Array(256), l: new Uint32Array(256) };
  const waveform = new Uint32Array(w * 256);
  const parade = { r: new Uint32Array(w * 256), g: new Uint32Array(w * 256), b: new Uint32Array(w * 256) };
  const vector = new Uint32Array(256 * 256);
  const sum = [0, 0, 0];
  const min: [number, number, number] = [255, 255, 255];
  const max: [number, number, number] = [0, 0, 0];
  let lumaSum = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
      const l = Math.round(luma709(r, g, b));
      hist.r[r]++; hist.g[g]++; hist.b[b]++; hist.l[l]++;
      waveform[x * 256 + l]++;
      parade.r[x * 256 + r]++; parade.g[x * 256 + g]++; parade.b[x * 256 + b]++;
      const cb = Math.max(0, Math.min(255, Math.round(128 + (b - luma709(r, g, b)) / 1.8556)));
      const cr = Math.max(0, Math.min(255, Math.round(128 + (r - luma709(r, g, b)) / 1.5748)));
      vector[cr * 256 + cb]++;
      sum[0] += r; sum[1] += g; sum[2] += b; lumaSum += l;
      if (r < min[0]) min[0] = r; if (g < min[1]) min[1] = g; if (b < min[2]) min[2] = b;
      if (r > max[0]) max[0] = r; if (g > max[1]) max[1] = g; if (b > max[2]) max[2] = b;
    }
  }
  const n = Math.max(1, w * h);
  return { w, h, hist, waveform, parade, vector, stats: { mean: [sum[0] / n, sum[1] / n, sum[2] / n], min, max, luma: lumaSum / n } };
}

export interface MatteStats {
  /** Shares of the frame, 0..1. They add up to 1. */
  opaque: number;
  transparent: number;
  /** Partly transparent pixels: edges, hair, motion blur, and anything that is a leftover grey. */
  semi: number;
  /** Mean of all alpha values. */
  mean: number;
}

/** How decisive a matte is. `lo` and `hi` are the levels (0..255) below and above which a pixel counts as transparent or opaque. */
export function matteStats(rgba: Uint8ClampedArray | Uint8Array, w: number, h: number, lo = 8, hi = 247): MatteStats {
  let opaque = 0, transparent = 0, semi = 0, sum = 0;
  const n = w * h;
  for (let i = 0; i < n; i++) {
    const a = rgba[i * 4]; // a matte is grey, so any channel will do
    sum += a;
    if (a >= hi) opaque++;
    else if (a <= lo) transparent++;
    else semi++;
  }
  return { opaque: opaque / Math.max(1, n), transparent: transparent / Math.max(1, n), semi: semi / Math.max(1, n), mean: sum / Math.max(1, n) / 255 };
}

/** Scale counts to 0..255 for drawing; `gain` brightens sparse scopes. */
export function normalizeCounts(counts: Uint32Array, gain = 1): Uint8ClampedArray {
  let peak = 0;
  for (let i = 0; i < counts.length; i++) if (counts[i] > peak) peak = counts[i];
  const out = new Uint8ClampedArray(counts.length);
  if (peak === 0) return out;
  for (let i = 0; i < counts.length; i++) out[i] = counts[i] ? Math.min(255, 40 + Math.sqrt(counts[i] / peak) * 215 * gain) : 0;
  return out;
}

/** Display filter values for the viewer: exposure in stops, then gamma. Returns what an SVG feComponentTransfer needs. */
export function displayTransfer(exposureStops: number, gamma: number): { slope: number; exponent: number } {
  return { slope: 2 ** exposureStops, exponent: 1 / Math.max(0.05, gamma) };
}

export type ChannelView = 'rgb' | 'r' | 'g' | 'b' | 'luma';

/** Rows of an feColorMatrix (4x5, row-major, 20 numbers) that show one channel as grey. */
export function channelMatrix(view: ChannelView): string {
  const row = (r: number, g: number, b: number) => [r, g, b, 0, 0];
  const rows =
    view === 'rgb' ? [[1, 0, 0, 0, 0], [0, 1, 0, 0, 0], [0, 0, 1, 0, 0]]
      : view === 'r' ? [row(1, 0, 0), row(1, 0, 0), row(1, 0, 0)]
        : view === 'g' ? [row(0, 1, 0), row(0, 1, 0), row(0, 1, 0)]
          : view === 'b' ? [row(0, 0, 1), row(0, 0, 1), row(0, 0, 1)]
            : [row(0.2126, 0.7152, 0.0722), row(0.2126, 0.7152, 0.0722), row(0.2126, 0.7152, 0.0722)];
  return [...rows.flat(), 0, 0, 0, 1, 0].join(' ');
}
