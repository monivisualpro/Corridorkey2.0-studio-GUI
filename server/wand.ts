import { finishMask } from './hintmate';
import { ValidationError } from './errors';

export interface SelectPoint {
  /** 0..1 across and down the frame. */
  x: number;
  y: number;
  /** true = this is the subject, false = this is not. */
  positive: boolean;
}

export interface WandParams {
  /** Colour distance (0..1) from the clicked colour that still belongs to the same area. */
  tolerance: number;
  cleanup: number;
  fillHoles: boolean;
  feather: number;
}

export const DEFAULT_WAND: WandParams = { tolerance: 0.1, cleanup: 1, fillHoles: true, feather: 0 };

const MAX_POINTS = 32;

export function normalizePoints(input: unknown): SelectPoint[] {
  if (!Array.isArray(input)) throw new ValidationError('points must be a list of clicks.');
  if (input.length > MAX_POINTS) throw new ValidationError(`At most ${MAX_POINTS} clicks are used.`);
  return input.map((p) => {
    const o = (p ?? {}) as Record<string, unknown>;
    const x = Number(o.x);
    const y = Number(o.y);
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) throw new ValidationError('Every click needs x and y between 0 and 1.');
    const label = o.label === 0 || o.label === false || o.positive === false ? 0 : 1;
    return { x, y, positive: label === 1 };
  });
}

export function normalizeWand(input: unknown): WandParams {
  const p = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const n = (v: unknown, name: string, min: number, max: number, d: number) => {
    if (v === undefined || v === '') return d;
    const x = Number(v);
    if (!Number.isFinite(x) || x < min || x > max) throw new ValidationError(`${name} must be between ${min} and ${max}.`);
    return x;
  };
  return {
    tolerance: n(p.tolerance, 'Tolerance', 0.005, 0.6, DEFAULT_WAND.tolerance),
    cleanup: Math.round(n(p.cleanup, 'Clean-up', 0, 12, DEFAULT_WAND.cleanup)),
    fillHoles: typeof p.fillHoles === 'boolean' ? p.fillHoles : DEFAULT_WAND.fillHoles,
    feather: n(p.feather, 'Feather', 0, 8, DEFAULT_WAND.feather),
  };
}

/** Grow a region from one pixel over neighbours whose colour is close to the colour that was clicked. */
function grow(rgb: Uint8Array, w: number, h: number, sx: number, sy: number, tol: number, into: Uint8Array): void {
  // colour of the click: the average of a small square, so noise in one pixel does not matter
  let r = 0, g = 0, b = 0, n = 0;
  for (let y = Math.max(0, sy - 2); y <= Math.min(h - 1, sy + 2); y++) {
    for (let x = Math.max(0, sx - 2); x <= Math.min(w - 1, sx + 2); x++) {
      const i = (y * w + x) * 3;
      r += rgb[i]; g += rgb[i + 1]; b += rgb[i + 2]; n++;
    }
  }
  r /= n; g /= n; b /= n;
  const lim2 = (tol * 441.67) ** 2;
  const seen = new Uint8Array(w * h);
  const stack = [sy * w + sx];
  seen[sy * w + sx] = 1;
  while (stack.length) {
    const i = stack.pop()!;
    const p = i * 3;
    const d2 = (rgb[p] - r) ** 2 + (rgb[p + 1] - g) ** 2 + (rgb[p + 2] - b) ** 2;
    if (d2 > lim2) continue;
    into[i] = 1;
    const x = i % w;
    const y = (i - x) / w;
    if (x > 0 && !seen[i - 1]) { seen[i - 1] = 1; stack.push(i - 1); }
    if (x < w - 1 && !seen[i + 1]) { seen[i + 1] = 1; stack.push(i + 1); }
    if (y > 0 && !seen[i - w]) { seen[i - w] = 1; stack.push(i - w); }
    if (y < h - 1 && !seen[i + w]) { seen[i + w] = 1; stack.push(i + w); }
  }
}

/** Magic wand: every positive click selects the connected area of similar colour, every negative click removes one. */
export function wandSelect(rgb: Uint8Array, w: number, h: number, points: SelectPoint[], params: WandParams): { mask: Uint8Array; coverage: number } {
  const px = w * h;
  const add = new Uint8Array(px);
  const cut = new Uint8Array(px);
  const at = (p: SelectPoint) => [Math.min(w - 1, Math.round(p.x * (w - 1))), Math.min(h - 1, Math.round(p.y * (h - 1)))];
  for (const p of points) {
    const [x, y] = at(p);
    grow(rgb, w, h, x, y, params.tolerance, p.positive ? add : cut);
  }
  const soft = new Float32Array(px);
  for (let i = 0; i < px; i++) soft[i] = add[i] && !cut[i] ? 1 : 0;
  const mask = finishMask(soft, w, h, { cleanup: params.cleanup, fillHoles: params.fillHoles, keepLargest: false, feather: params.feather, invert: false });
  let on = 0;
  for (let i = 0; i < px; i++) on += mask[i];
  return { mask, coverage: on / 255 / px };
}
