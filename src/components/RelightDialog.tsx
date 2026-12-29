import type { ClipInfo, PassKind, PassRun } from '@shared/types';
import { X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { whenSeeked } from '../lib/frames';
import { Button, IconButton, Slider, Toggle } from './ui';

interface Props {
  run: PassRun;
  clip: ClipInfo;
  /** Playhead, as a source frame. */
  frame: number;
  /** Browser preview of the source clip, used as the colour when there is no Flat colour pass. */
  sourceUrl: string | null;
  onClose: () => void;
}

const WORK = 640;
const srgbToLin = new Float32Array(256).map((_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});
const linToSrgb = (x: number) => {
  const c = x <= 0 ? 0 : x >= 1 ? 1 : x;
  return (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055) * 255;
};

/**
 * A quick 2.5D relight: the Flat colour (or the source), Normal, AO and Specular passes
 * lit by one movable light. It shows what the passes are good for before they are exported.
 */
export function RelightDialog({ run, clip, frame, sourceUrl, onClose }: Props) {
  const out = useRef<HTMLCanvasElement>(null);
  const layers = useRef<{ normal?: Uint8ClampedArray; albedo?: Uint8ClampedArray; ao?: Uint8ClampedArray; spec?: Uint8ClampedArray; original?: Uint8ClampedArray }>({});
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [light, setLight] = useState({ x: -0.6, y: 0.5 });
  const [intensity, setIntensity] = useState(1.3);
  const [ambient, setAmbient] = useState(0.25);
  const [aoAmount, setAoAmount] = useState(1);
  const [shine, setShine] = useState(32);
  const [specAmount, setSpecAmount] = useState(1);
  const [tint, setTint] = useState('#fff3e0');
  const [original, setOriginal] = useState(false);
  const dragging = useRef(false);

  const has = (k: PassKind) => run.outputs.some((o) => o.kind === k && o.previewUrl);
  const w = WORK;
  const h = Math.max(2, Math.round((WORK * clip.height) / Math.max(1, clip.width)));
  const rel = frame - run.startFrame;
  const inRange = rel >= 0 && rel < run.totalFrames;
  const fps = clip.fps || 24;

  // load the pixels of every pass for the current frame
  useEffect(() => {
    if (!inRange) {
      setReady(false);
      return;
    }
    let cancelled = false;
    const holder = document.createElement('div');
    const grab = async (url: string, t: number): Promise<Uint8ClampedArray> => {
      const v = document.createElement('video');
      v.muted = true;
      v.preload = 'auto';
      v.playsInline = true;
      v.src = url;
      holder.appendChild(v);
      await whenSeeked(v, t);
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const g = c.getContext('2d', { willReadFrequently: true })!;
      g.drawImage(v, 0, 0, w, h);
      const px = g.getImageData(0, 0, w, h).data;
      v.removeAttribute('src');
      v.load();
      return px;
    };
    (async () => {
      setError(null);
      try {
        const t = (rel + 0.5) / fps;
        const urlOf = (k: PassKind) => run.outputs.find((o) => o.kind === k)!.previewUrl!;
        const next: typeof layers.current = {};
        next.normal = await grab(urlOf('normal'), t);
        if (has('flat')) next.albedo = await grab(urlOf('flat'), t);
        if (has('ao')) next.ao = await grab(urlOf('ao'), t);
        if (has('specular')) next.spec = await grab(urlOf('specular'), t);
        if (sourceUrl) {
          next.original = await grab(sourceUrl, (frame + 0.5) / fps);
          if (!next.albedo) next.albedo = next.original;
        }
        if (cancelled) return;
        layers.current = next;
        setReady(true);
      } catch (e) {
        if (!cancelled) setError((e as Error).message);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run.id, frame, sourceUrl, inRange]);

  const shade = useCallback(() => {
    const canvas = out.current;
    const L = layers.current;
    if (!canvas || !L.normal) return;
    const g = canvas.getContext('2d')!;
    const img = g.createImageData(w, h);
    const o = img.data;
    if (original && L.original) {
      o.set(L.original);
      g.putImageData(img, 0, 0);
      return;
    }
    const lz = Math.sqrt(Math.max(0.02, 1 - Math.min(1, light.x * light.x + light.y * light.y)));
    const ln = Math.hypot(light.x, light.y, lz) || 1;
    const lx = light.x / ln, ly = light.y / ln, lzn = lz / ln;
    const hx = lx, hy = ly, hz = lzn + 1; // half vector with the viewer straight ahead
    const hn = Math.hypot(hx, hy, hz) || 1;
    const tr = parseInt(tint.slice(1, 3), 16) / 255, tg = parseInt(tint.slice(3, 5), 16) / 255, tb = parseInt(tint.slice(5, 7), 16) / 255;
    const flipY = run.params.normalConvention === 'directx' ? -1 : 1;
    const n = L.normal, a = L.albedo, ao = L.ao, sp = L.spec;
    for (let i = 0; i < w * h; i++) {
      const p = i * 4;
      let nx = (n[p] / 255) * 2 - 1, ny = ((n[p + 1] / 255) * 2 - 1) * flipY, nz = (n[p + 2] / 255) * 2 - 1;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;
      const diffuse = Math.max(0, nx * lx + ny * ly + nz * lzn);
      const occ = ao ? 1 - aoAmount * (1 - ao[p] / 255) : 1;
      const lit = ambient * occ + intensity * diffuse * (0.5 + 0.5 * occ);
      const specTerm = sp ? (sp[p] / 255) * specAmount * Math.max(0, (nx * hx + ny * hy + nz * hz) / hn) ** shine * 4 : 0;
      const ar = a ? srgbToLin[a[p]] : 0.5, ag = a ? srgbToLin[a[p + 1]] : 0.5, ab = a ? srgbToLin[a[p + 2]] : 0.5;
      o[p] = linToSrgb(ar * lit * tr + specTerm * tr);
      o[p + 1] = linToSrgb(ag * lit * tg + specTerm * tg);
      o[p + 2] = linToSrgb(ab * lit * tb + specTerm * tb);
      o[p + 3] = 255;
    }
    g.putImageData(img, 0, 0);
  }, [w, h, light, intensity, ambient, aoAmount, shine, specAmount, tint, original, run.params.normalConvention]);

  useEffect(() => {
    if (ready) shade();
  }, [ready, shade]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const moveLight = (e: React.PointerEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setLight({ x: Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width) * 2 - 1)), y: Math.max(-1, Math.min(1, 1 - ((e.clientY - r.top) / r.height) * 2)) });
  };

  const lightX = ((light.x + 1) / 2) * 100;
  const lightY = ((1 - light.y) / 2) * 100;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-labelledby="relight-title" className="flex max-h-full w-full max-w-5xl flex-col gap-3 overflow-auto rounded-xl border border-line-strong bg-surface p-4 shadow-2xl lg:flex-row">
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex items-center justify-between">
            <h2 id="relight-title" className="text-base font-semibold">Relight preview (frame {frame + 1})</h2>
            <IconButton label="Close the relight preview" onClick={onClose} className="!size-8 lg:hidden"><X className="size-4" /></IconButton>
          </div>
          {!inRange && <p role="alert" className="rounded-md border border-amber/40 bg-amber/10 p-3 text-sm">The passes cover frames {run.startFrame + 1} to {run.startFrame + run.totalFrames}. Move the playhead into that range.</p>}
          {error && <p role="alert" className="text-sm text-danger">{error}</p>}
          <div
            className="relative touch-none overflow-hidden rounded-md border border-line bg-black"
            style={{ aspectRatio: `${clip.width} / ${clip.height}`, cursor: 'crosshair' }}
            onPointerDown={(e) => { dragging.current = true; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); moveLight(e); }}
            onPointerMove={(e) => dragging.current && moveLight(e)}
            onPointerUp={() => (dragging.current = false)}
          >
            <canvas ref={out} width={w} height={h} className="h-full w-full" data-testid="relight-canvas" aria-label="Relit picture. Drag on it to move the light." />
            {!original && <div className="pointer-events-none absolute size-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-amber bg-amber/30" style={{ left: `${lightX}%`, top: `${lightY}%` }} aria-hidden />}
            {!ready && inRange && !error && <p className="absolute inset-0 grid place-items-center text-sm text-ink-soft">Reading the passes…</p>}
          </div>
          <p className="text-xs text-ink-faint">Drag on the picture to move the light. This is a preview made from the passes, not a render.</p>
        </div>

        <div className="w-full shrink-0 space-y-3 lg:w-72">
          <div className="hidden justify-end lg:flex"><IconButton label="Close the relight preview" onClick={onClose} className="!size-8"><X className="size-4" /></IconButton></div>
          <Slider label="Light: left to right" value={light.x} min={-1} max={1} step={0.02} onChange={(v) => setLight((l) => ({ ...l, x: v }))} format={(v) => v.toFixed(2)} />
          <Slider label="Light: down to up" value={light.y} min={-1} max={1} step={0.02} onChange={(v) => setLight((l) => ({ ...l, y: v }))} format={(v) => v.toFixed(2)} />
          <Slider label="Light strength" value={intensity} min={0} max={3} step={0.05} onChange={setIntensity} format={(v) => v.toFixed(2)} />
          <Slider label="Ambient light" value={ambient} min={0} max={1} step={0.02} onChange={setAmbient} format={(v) => v.toFixed(2)} />
          {has('ao') && <Slider label="Contact shadow (AO)" value={aoAmount} min={0} max={1} step={0.05} onChange={setAoAmount} format={(v) => `${Math.round(v * 100)}%`} />}
          {has('specular') ? (
            <>
              <Slider label="Shine" value={specAmount} min={0} max={2} step={0.05} onChange={setSpecAmount} format={(v) => v.toFixed(2)} />
              <Slider label="Shine tightness" value={shine} min={4} max={128} step={2} onChange={setShine} format={(v) => String(v)} />
            </>
          ) : (
            <p className="text-xs text-ink-faint">Make the Specular pass to add shine.</p>
          )}
          <label className="flex items-center justify-between gap-3 text-xs font-medium text-ink-soft">
            Light colour
            <input type="color" value={tint} onChange={(e) => setTint(e.target.value)} aria-label="Light colour" className="h-8 w-14 cursor-pointer rounded border border-line-strong bg-bg" />
          </label>
          <Toggle label="Show the original" checked={original} onChange={setOriginal} />
          {!has('flat') && <p className="text-xs text-ink-faint">There is no Flat colour pass, so the original picture (with its own lighting) is lit again. Make Flat colour for a cleaner result.</p>}
          <Button onClick={() => setLight({ x: -0.6, y: 0.5 })}>Reset the light</Button>
        </div>
      </div>
    </div>
  );
}
