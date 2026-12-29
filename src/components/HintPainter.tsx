import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';

export type HintTool = 'brush' | 'erase' | 'lasso' | 'lassoCut' | 'rect' | 'rectCut' | 'eyedropper' | 'select';

export interface HintPainterHandle {
  /** The painting as a PNG: white = subject, black = everything else. */
  toPngBlob(): Promise<Blob>;
  /** Load a grey image (white = subject). `replace` clears the painting first, otherwise the image is added. */
  loadImage(url: string, mode: 'replace' | 'add'): Promise<void>;
  clear(): void;
  invert(): void;
  undo(): void;
  redo(): void;
  hasPaint(): boolean;
}

interface Props {
  /** Clip size in pixels. Only its shape matters; the painting is kept at most 1280 px on the long side. */
  width: number;
  height: number;
  tool: HintTool;
  /** Brush diameter in painting pixels. */
  size: number;
  /** 0 = hard edge, 1 = fully soft. */
  softness: number;
  /** Strength of the red tint over the picture. */
  opacity: number;
  onPick?: (x: number, y: number) => void;
  /** Click to select: positive = this is the subject (plain click), negative = it is not (Shift, Alt or right click). */
  onSelect?: (x: number, y: number, positive: boolean) => void;
  /** Clicks made so far, drawn as dots. */
  marks?: { x: number; y: number; positive: boolean }[];
  /** Called after every change so the panel can enable Save, Undo and Redo. */
  onChange?: (state: { canUndo: boolean; canRedo: boolean; painted: boolean }) => void;
}

type Pt = { x: number; y: number };
const MAX_LONG_EDGE = 1280;
const MAX_UNDO = 16;

export function paintingSize(width: number, height: number): { w: number; h: number } {
  const s = Math.min(1, MAX_LONG_EDGE / Math.max(1, width, height));
  return { w: Math.max(1, Math.round(width * s)), h: Math.max(1, Math.round(height * s)) };
}

/** Red-tinted painting layer that sits on top of the viewer and records brush, lasso and rectangle strokes. */
export const HintPainter = forwardRef<HintPainterHandle, Props>(function HintPainter({ width, height, tool, size, softness, opacity, onPick, onSelect, marks, onChange }, ref) {
  const { w, h } = paintingSize(width, height);
  const view = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const mask = useRef<HTMLCanvasElement | null>(null);
  const undo = useRef<ImageData[]>([]);
  const redo = useRef<ImageData[]>([]);
  const stroke = useRef<{ last: Pt } | null>(null);
  const [poly, setPoly] = useState<Pt[]>([]);
  const [rectDrag, setRectDrag] = useState<{ a: Pt; b: Pt } | null>(null);
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);

  const ctxOf = () => mask.current!.getContext('2d', { willReadFrequently: true })!;

  const hasPaint = useCallback(() => {
    if (!mask.current) return false;
    const d = ctxOf().getImageData(0, 0, w, h).data;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 8) return true;
    return false;
  }, [w, h]);

  const report = useCallback(() => onChange?.({ canUndo: undo.current.length > 0, canRedo: redo.current.length > 0, painted: hasPaint() }), [onChange, hasPaint]);

  const redraw = useCallback(() => {
    const v = view.current;
    if (!v || !mask.current) return;
    const c = v.getContext('2d')!;
    c.globalCompositeOperation = 'source-over';
    c.clearRect(0, 0, w, h);
    c.drawImage(mask.current, 0, 0);
    c.globalCompositeOperation = 'source-in';
    c.fillStyle = '#ff2d4f';
    c.fillRect(0, 0, w, h);
    c.globalCompositeOperation = 'source-over';
  }, [w, h]);

  // (Re)create the painting when the clip shape changes.
  useEffect(() => {
    const m = document.createElement('canvas');
    m.width = w;
    m.height = h;
    mask.current = m;
    undo.current = [];
    redo.current = [];
    redraw();
    report();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [w, h]);

  const snapshot = () => {
    undo.current.push(ctxOf().getImageData(0, 0, w, h));
    if (undo.current.length > MAX_UNDO) undo.current.shift();
    redo.current = [];
  };

  const toPoint = (e: { clientX: number; clientY: number }): Pt => {
    const r = view.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * w, y: ((e.clientY - r.top) / r.height) * h };
  };

  const stamp = (p: Pt, erase: boolean) => {
    const c = ctxOf();
    const r = Math.max(0.5, size / 2);
    c.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
    if (softness <= 0.02) {
      c.fillStyle = '#fff';
    } else {
      const g = c.createRadialGradient(p.x, p.y, r * (1 - softness), p.x, p.y, r);
      g.addColorStop(0, 'rgba(255,255,255,1)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      c.fillStyle = g;
    }
    c.beginPath();
    c.arc(p.x, p.y, r, 0, Math.PI * 2);
    c.fill();
    c.globalCompositeOperation = 'source-over';
  };

  const strokeTo = (from: Pt, to: Pt, erase: boolean) => {
    const step = Math.max(1, size * 0.2);
    const dist = Math.hypot(to.x - from.x, to.y - from.y);
    const n = Math.max(1, Math.ceil(dist / step));
    for (let i = 1; i <= n; i++) stamp({ x: from.x + ((to.x - from.x) * i) / n, y: from.y + ((to.y - from.y) * i) / n }, erase);
  };

  const fillPoly = (pts: Pt[], erase: boolean) => {
    if (pts.length < 3) return;
    snapshot();
    const c = ctxOf();
    c.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
    c.fillStyle = '#fff';
    c.beginPath();
    pts.forEach((p, i) => (i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y)));
    c.closePath();
    c.fill();
    c.globalCompositeOperation = 'source-over';
    redraw();
    report();
  };

  const lassoErase = tool === 'lassoCut';

  // Enter closes a lasso, Backspace removes the last corner, Escape cancels.
  useEffect(() => {
    if (poly.length === 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPoly([]);
      else if (e.key === 'Enter' && poly.length >= 3) {
        fillPoly(poly, lassoErase);
        setPoly([]);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        setPoly((p) => p.slice(0, -1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [poly, lassoErase]);
  useEffect(() => {
    setPoly([]);
    setRectDrag(null);
  }, [tool]);

  const restore = (img: ImageData) => {
    ctxOf().putImageData(img, 0, 0);
    redraw();
    report();
  };

  useImperativeHandle(ref, () => ({
    toPngBlob: () =>
      new Promise<Blob>((resolve, reject) => {
        const out = document.createElement('canvas');
        out.width = w;
        out.height = h;
        const c = out.getContext('2d')!;
        c.fillStyle = '#000';
        c.fillRect(0, 0, w, h);
        c.drawImage(mask.current!, 0, 0);
        out.toBlob((b) => (b ? resolve(b) : reject(new Error('The painting could not be saved as an image.'))), 'image/png');
      }),
    loadImage: (url, mode) =>
      new Promise<void>((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
          snapshot();
          const tmp = document.createElement('canvas');
          tmp.width = w;
          tmp.height = h;
          const t = tmp.getContext('2d', { willReadFrequently: true })!;
          t.drawImage(img, 0, 0, w, h);
          const data = t.getImageData(0, 0, w, h);
          // grey level becomes the opacity of white paint
          for (let i = 0; i < data.data.length; i += 4) {
            const v = data.data[i];
            data.data[i] = 255;
            data.data[i + 1] = 255;
            data.data[i + 2] = 255;
            data.data[i + 3] = v;
          }
          t.putImageData(data, 0, 0);
          const c = ctxOf();
          if (mode === 'replace') c.clearRect(0, 0, w, h);
          c.drawImage(tmp, 0, 0);
          redraw();
          report();
          resolve();
        };
        img.onerror = () => reject(new Error('The hint image could not be loaded.'));
        img.src = url;
      }),
    clear: () => {
      snapshot();
      ctxOf().clearRect(0, 0, w, h);
      redraw();
      report();
    },
    invert: () => {
      snapshot();
      const c = ctxOf();
      const d = c.getImageData(0, 0, w, h);
      for (let i = 0; i < d.data.length; i += 4) {
        d.data[i] = d.data[i + 1] = d.data[i + 2] = 255;
        d.data[i + 3] = 255 - d.data[i + 3];
      }
      c.putImageData(d, 0, 0);
      redraw();
      report();
    },
    undo: () => {
      const prev = undo.current.pop();
      if (!prev) return;
      redo.current.push(ctxOf().getImageData(0, 0, w, h));
      restore(prev);
    },
    redo: () => {
      const next = redo.current.pop();
      if (!next) return;
      undo.current.push(ctxOf().getImageData(0, 0, w, h));
      restore(next);
    },
    hasPaint,
  }));

  // ------------------------------------------------------------ pointers
  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0 && !(e.button === 2 && tool === 'select')) return;
    e.stopPropagation();
    const p = toPoint(e);
    if (tool === 'select') {
      onSelect?.(Math.min(1, Math.max(0, p.x / w)), Math.min(1, Math.max(0, p.y / h)), !(e.shiftKey || e.altKey || e.button === 2));
      return;
    }
    if (tool === 'eyedropper') {
      onPick?.(Math.min(1, Math.max(0, p.x / w)), Math.min(1, Math.max(0, p.y / h)));
      return;
    }
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    if (tool === 'brush' || tool === 'erase') {
      snapshot();
      stroke.current = { last: p };
      stamp(p, tool === 'erase');
      redraw();
    } else if (tool === 'rect' || tool === 'rectCut') {
      setRectDrag({ a: p, b: p });
    } else {
      const first = poly[0];
      const r = view.current!.getBoundingClientRect();
      if (first && poly.length >= 3 && Math.hypot(((first.x - p.x) / w) * r.width, ((first.y - p.y) / h) * r.height) < 14) {
        fillPoly(poly, lassoErase);
        setPoly([]);
      } else setPoly((q) => [...q, p]);
    }
  };
  const onMove = (e: React.PointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    setCursor({ x: e.clientX - r.left, y: e.clientY - r.top });
    const p = toPoint(e);
    if (stroke.current) {
      strokeTo(stroke.current.last, p, tool === 'erase');
      stroke.current.last = p;
      redraw();
    } else if (rectDrag) setRectDrag({ a: rectDrag.a, b: p });
  };
  const onUp = () => {
    if (stroke.current) {
      stroke.current = null;
      report();
    }
    if (rectDrag) {
      const { a, b } = rectDrag;
      if (Math.abs(a.x - b.x) > 2 && Math.abs(a.y - b.y) > 2) {
        fillPoly([a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }], tool === 'rectCut');
      }
      setRectDrag(null);
    }
  };

  const brushLike = tool === 'brush' || tool === 'erase';
  const cssDiameter = view.current ? (size / w) * view.current.getBoundingClientRect().width : size;
  const toPct = (p: Pt) => `${(p.x / w) * 100},${(p.y / h) * 100}`;
  const cutting = tool === 'lassoCut' || tool === 'rectCut' || tool === 'erase';

  return (
    <div ref={box} className="absolute inset-0" data-testid="hint-painter">
      <canvas ref={view} width={w} height={h} className="pointer-events-none absolute inset-0 h-full w-full" style={{ opacity }} aria-hidden />
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden>
        {poly.length > 0 && <polyline points={poly.map(toPct).join(' ')} fill="none" stroke={cutting ? '#ffb4bd' : '#3ddc97'} strokeWidth={2} vectorEffect="non-scaling-stroke" />}
        {rectDrag && (
          <rect
            x={(Math.min(rectDrag.a.x, rectDrag.b.x) / w) * 100}
            y={(Math.min(rectDrag.a.y, rectDrag.b.y) / h) * 100}
            width={(Math.abs(rectDrag.a.x - rectDrag.b.x) / w) * 100}
            height={(Math.abs(rectDrag.a.y - rectDrag.b.y) / h) * 100}
            fill="none"
            stroke={cutting ? '#ffb4bd' : '#3ddc97'}
            strokeWidth={2}
            vectorEffect="non-scaling-stroke"
            strokeDasharray="6 4"
          />
        )}
      </svg>
      {(marks ?? []).map((m, i) => (
        <div key={`m${i}`} data-testid="select-mark" className={`pointer-events-none absolute size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white ${m.positive ? 'bg-signal' : 'bg-danger'}`} style={{ left: `${m.x * 100}%`, top: `${m.y * 100}%` }} aria-hidden />
      ))}
      {poly.map((p, i) => (
        <div key={i} className="pointer-events-none absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-signal bg-bg" style={{ left: `${(p.x / w) * 100}%`, top: `${(p.y / h) * 100}%` }} />
      ))}
      <div
        className={`absolute inset-0 z-20 touch-none ${tool === 'eyedropper' || tool === 'select' ? 'cursor-copy' : 'cursor-crosshair'}`}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerLeave={() => setCursor(null)}
        onContextMenu={(e) => tool === 'select' && e.preventDefault()}
        onDoubleClick={(e) => {
          e.stopPropagation();
          if (poly.length >= 3 && (tool === 'lasso' || tool === 'lassoCut')) {
            fillPoly(poly, lassoErase);
            setPoly([]);
          }
        }}
        role="application"
        aria-label="Hint painting surface. Paint white where the subject is."
      >
        {brushLike && cursor && (
          <div className={`pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full border ${tool === 'erase' ? 'border-danger' : 'border-signal'}`} style={{ left: cursor.x, top: cursor.y, width: cssDiameter, height: cssDiameter }} />
        )}
      </div>
    </div>
  );
});
