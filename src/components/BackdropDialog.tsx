import type { ClipInfo, Job } from '@shared/types';
import { X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { grabFrame as grab } from '../lib/frames';
import { Button, IconButton, Segmented, Slider } from './ui';

interface Props {
  job: Job;
  clip: ClipInfo;
  /** Playhead, as a source frame. */
  frame: number;
  onClose: () => void;
}

type Kind = 'colour' | 'gradient' | 'checker' | 'image';
const WORK = 640;

/** Blur one channel of a grey map with the browser's own blur filter. */
function blurred(map: Float32Array, w: number, h: number, radius: number): Float32Array {
  const src = document.createElement('canvas');
  src.width = w;
  src.height = h;
  const sg = src.getContext('2d')!;
  const img = sg.createImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    const v = Math.round(map[i] * 255);
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  sg.putImageData(img, 0, 0);
  const dst = document.createElement('canvas');
  dst.width = w;
  dst.height = h;
  const dg = dst.getContext('2d', { willReadFrequently: true })!;
  dg.filter = `blur(${radius}px)`;
  dg.drawImage(src, 0, 0);
  const d = dg.getImageData(0, 0, w, h).data;
  const out = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = d[i * 4] / 255;
  return out;
}

/**
 * Judge a key in context: the foreground and its matte over a colour, gradient, checker or your own picture,
 * with backdrop blur and light wrap. A preview made in the browser from the render's preview videos.
 */
export function BackdropDialog({ job, clip, frame, onClose }: Props) {
  const out = useRef<HTMLCanvasElement>(null);
  const data = useRef<{ fg?: Uint8ClampedArray; alpha?: Float32Array }>({});
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState<Kind>('colour');
  const [colour, setColour] = useState('#c0392b');
  const [colour2, setColour2] = useState('#1b2a49');
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [blur, setBlur] = useState(0);
  const [wrap, setWrap] = useState(0.35);
  const [showMatte, setShowMatte] = useState(false);

  const w = WORK;
  const h = Math.max(2, Math.round((WORK * clip.height) / Math.max(1, clip.width)));
  const fps = clip.fps || 24;
  const fgUrl = job.outputs.find((o) => o.kind === 'fg' && o.previewUrl)?.previewUrl;
  const refinedAlpha = job.refine?.status === 'completed' ? job.refine.outputs.find((o) => o.kind === 'alpha' && o.previewUrl)?.previewUrl : undefined;
  const alphaUrl = refinedAlpha ?? job.outputs.find((o) => o.kind === 'alpha' && !o.refined && o.previewUrl)?.previewUrl;
  const rel = frame - (job.startFrame ?? 0);
  const inRange = rel >= 0 && rel < job.totalFrames;

  useEffect(() => {
    if (!fgUrl || !alphaUrl || !inRange) return;
    let cancelled = false;
    (async () => {
      setError(null);
      try {
        const t = (rel + 0.5) / fps;
        const [fg, a] = await Promise.all([grab(fgUrl, t, w, h), grab(alphaUrl, t, w, h)]);
        if (cancelled) return;
        const alpha = new Float32Array(w * h);
        for (let i = 0; i < w * h; i++) alpha[i] = a[i * 4] / 255;
        data.current = { fg, alpha };
        setReady(true);
      } catch (e) {
        if (!cancelled) setError((e as Error).message);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job.id, frame, fgUrl, alphaUrl, inRange]);

  const backdrop = useCallback((): Uint8ClampedArray => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d', { willReadFrequently: true })!;
    if (kind === 'colour') {
      g.fillStyle = colour;
      g.fillRect(0, 0, w, h);
    } else if (kind === 'gradient') {
      const grad = g.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, colour);
      grad.addColorStop(1, colour2);
      g.fillStyle = grad;
      g.fillRect(0, 0, w, h);
    } else if (kind === 'checker') {
      for (let y = 0; y < h; y += 20) for (let x = 0; x < w; x += 20) {
        g.fillStyle = ((x + y) / 20) % 2 ? '#3a3f4b' : '#555b69';
        g.fillRect(x, y, 20, 20);
      }
    } else if (image) {
      const s = Math.max(w / image.width, h / image.height); // cover the frame
      g.drawImage(image, (w - image.width * s) / 2, (h - image.height * s) / 2, image.width * s, image.height * s);
    } else {
      g.fillStyle = '#222';
      g.fillRect(0, 0, w, h);
    }
    if (blur > 0) {
      const b = document.createElement('canvas');
      b.width = w;
      b.height = h;
      const bg = b.getContext('2d', { willReadFrequently: true })!;
      bg.filter = `blur(${blur}px)`;
      bg.drawImage(c, 0, 0);
      return bg.getImageData(0, 0, w, h).data;
    }
    return g.getImageData(0, 0, w, h).data;
  }, [kind, colour, colour2, image, blur, w, h]);

  const compose = useCallback(() => {
    const canvas = out.current;
    const { fg, alpha } = data.current;
    if (!canvas || !fg || !alpha) return;
    const g = canvas.getContext('2d')!;
    const img = g.createImageData(w, h);
    const o = img.data;
    if (showMatte) {
      for (let i = 0; i < w * h; i++) {
        const v = alpha[i] * 255;
        o[i * 4] = o[i * 4 + 1] = o[i * 4 + 2] = v;
        o[i * 4 + 3] = 255;
      }
      g.putImageData(img, 0, 0);
      return;
    }
    const bgPx = backdrop();
    // light wrap: the backdrop, softened, bleeds into the inside edge of the subject
    let wrapMap: Float32Array | null = null;
    let softBg: Uint8ClampedArray | null = null;
    if (wrap > 0) {
      const inv = new Float32Array(w * h);
      for (let i = 0; i < w * h; i++) inv[i] = 1 - alpha[i];
      wrapMap = blurred(inv, w, h, Math.max(3, w / 80));
      const sb = document.createElement('canvas');
      sb.width = w;
      sb.height = h;
      const sg = sb.getContext('2d', { willReadFrequently: true })!;
      const tmp = document.createElement('canvas');
      tmp.width = w;
      tmp.height = h;
      const tg = tmp.getContext('2d')!;
      tg.putImageData(new ImageData(new Uint8ClampedArray(bgPx), w, h), 0, 0);
      sg.filter = `blur(${Math.max(6, w / 40)}px)`;
      sg.drawImage(tmp, 0, 0);
      softBg = sg.getImageData(0, 0, w, h).data;
    }
    for (let i = 0; i < w * h; i++) {
      const p = i * 4;
      const a = alpha[i];
      const k = wrapMap && softBg ? wrap * a * wrapMap[i] : 0;
      for (let c = 0; c < 3; c++) {
        const f = fg[p + c] + (softBg ? (softBg[p + c] - fg[p + c]) * Math.min(1, k) : 0);
        o[p + c] = f * a + bgPx[p + c] * (1 - a);
      }
      o[p + 3] = 255;
    }
    g.putImageData(img, 0, 0);
  }, [backdrop, wrap, showMatte, w, h]);

  useEffect(() => {
    if (ready) compose();
  }, [ready, compose]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const pickImage = (file: File | undefined) => {
    if (!file) return;
    const img = new Image();
    img.onload = () => {
      setImage(img);
      setKind('image');
    };
    img.src = URL.createObjectURL(file);
  };

  const missing = !fgUrl || !alphaUrl;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-labelledby="backdrop-title" className="flex max-h-full w-full max-w-5xl flex-col gap-3 overflow-auto rounded-xl border border-line-strong bg-surface p-4 shadow-2xl lg:flex-row">
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex items-center justify-between">
            <h2 id="backdrop-title" className="text-base font-semibold">Backdrop preview (frame {frame + 1})</h2>
            <IconButton label="Close the backdrop preview" onClick={onClose} className="!size-8 lg:hidden"><X className="size-4" /></IconButton>
          </div>
          {missing && <p role="alert" className="rounded-md border border-amber/40 bg-amber/10 p-3 text-sm">This render needs both the Alpha matte and Foreground (fg) outputs as video. Render again with both switched on.</p>}
          {!missing && !inRange && <p role="alert" className="rounded-md border border-amber/40 bg-amber/10 p-3 text-sm">This render covers frames {(job.startFrame ?? 0) + 1} to {(job.startFrame ?? 0) + job.totalFrames}. Move the playhead into that range.</p>}
          {error && <p role="alert" className="text-sm text-danger">{error}</p>}
          <div className="relative overflow-hidden rounded-md border border-line bg-black" style={{ aspectRatio: `${clip.width} / ${clip.height}` }}>
            <canvas ref={out} width={w} height={h} className="h-full w-full" data-testid="backdrop-canvas" aria-label="The subject over the chosen backdrop" />
            {!ready && !missing && inRange && !error && <p className="absolute inset-0 grid place-items-center text-sm text-ink-soft">Reading the render…</p>}
          </div>
          <p className="text-xs text-ink-faint">A preview made in your browser from the render's preview videos (the refined matte when there is one). Use it to judge edges in context; it is not a final composite.</p>
        </div>
        <div className="w-full shrink-0 space-y-3 lg:w-72">
          <div className="hidden justify-end lg:flex"><IconButton label="Close the backdrop preview" onClick={onClose} className="!size-8"><X className="size-4" /></IconButton></div>
          <Segmented label="Backdrop" value={kind} onChange={setKind} options={[{ value: 'colour', label: 'Colour' }, { value: 'gradient', label: 'Gradient' }, { value: 'checker', label: 'Checker' }, { value: 'image', label: 'Picture' }]} />
          {(kind === 'colour' || kind === 'gradient') && (
            <div className="flex gap-3">
              <label className="flex items-center gap-2 text-xs text-ink-soft">{kind === 'gradient' ? 'Top' : 'Colour'}<input type="color" value={colour} onChange={(e) => setColour(e.target.value)} aria-label="Backdrop colour" className="h-8 w-12 cursor-pointer rounded border border-line-strong bg-bg" /></label>
              {kind === 'gradient' && <label className="flex items-center gap-2 text-xs text-ink-soft">Bottom<input type="color" value={colour2} onChange={(e) => setColour2(e.target.value)} aria-label="Backdrop bottom colour" className="h-8 w-12 cursor-pointer rounded border border-line-strong bg-bg" /></label>}
            </div>
          )}
          {kind === 'image' && (
            <label className="block text-xs text-ink-soft">
              Choose a picture
              <input type="file" accept="image/*" onChange={(e) => pickImage(e.target.files?.[0])} aria-label="Backdrop picture" className="mt-1 block w-full text-xs" />
              {!image && <span className="mt-1 block text-ink-faint">Nothing chosen yet.</span>}
            </label>
          )}
          <Slider label="Blur the backdrop" value={blur} min={0} max={24} step={1} onChange={setBlur} format={(v) => (v === 0 ? 'off' : `${v} px`)} hint="A shallow depth of field helps the subject sit in the shot." />
          <Slider label="Light wrap" value={wrap} min={0} max={1} step={0.05} onChange={setWrap} format={(v) => `${Math.round(v * 100)}%`} hint="Lets the backdrop's light spill onto the subject's edges." />
          <label className="flex items-center gap-2 text-xs text-ink-soft"><input type="checkbox" role="switch" checked={showMatte} onChange={(e) => setShowMatte(e.target.checked)} className="size-4 accent-[var(--color-signal)]" />Show the matte</label>
          <Button onClick={() => { setBlur(0); setWrap(0.35); setKind('colour'); }}>Reset</Button>
        </div>
      </div>
    </div>
  );
}
