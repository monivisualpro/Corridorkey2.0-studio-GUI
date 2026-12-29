import type { GarbagePolygon } from '@shared/types';
import { useEffect, useRef } from 'react';

export interface Drawing {
  mode: 'keep' | 'remove';
  points: { x: number; y: number }[];
}

interface Props {
  shapes: GarbagePolygon[];
  drawing: Drawing | null;
  onDrawing: (d: Drawing | null) => void;
  onFinish: (d: Drawing) => void;
  onMovePoint: (shapeId: string, index: number, p: { x: number; y: number }) => void;
}

const COLORS = { keep: { stroke: '#3ddc97', fill: 'rgba(61,220,151,0.10)' }, remove: { stroke: '#ff6b7a', fill: 'rgba(255,107,122,0.28)' } };

/** Drawing layer on top of the viewer. Everything is stored as 0..1 of the frame, so it survives zoom and resolution. */
export function GarbageEditor({ shapes, drawing, onDrawing, onFinish, onMovePoint }: Props) {
  const box = useRef<HTMLDivElement>(null);

  const toFrame = (clientX: number, clientY: number) => {
    const r = box.current!.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (clientY - r.top) / r.height)) };
  };

  useEffect(() => {
    if (!drawing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onDrawing(null);
      if (e.key === 'Enter' && drawing.points.length >= 3) onFinish(drawing);
      if (e.key === 'Backspace' && drawing.points.length) {
        e.preventDefault();
        onDrawing({ ...drawing, points: drawing.points.slice(0, -1) });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawing, onDrawing, onFinish]);

  const pts = (p: { x: number; y: number }[]) => p.map((q) => `${q.x},${q.y}`).join(' ');

  return (
    <div ref={box} className="absolute inset-0">
      <svg viewBox="0 0 1 1" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden>
        {shapes.map((s) => (
          <polygon key={s.id} points={pts(s.points)} fill={COLORS[s.mode].fill} stroke={COLORS[s.mode].stroke} strokeWidth={2} vectorEffect="non-scaling-stroke" strokeDasharray={s.mode === 'remove' ? '6 4' : undefined} />
        ))}
        {drawing && drawing.points.length > 0 && (
          <polyline points={pts(drawing.points)} fill="none" stroke={COLORS[drawing.mode].stroke} strokeWidth={2} vectorEffect="non-scaling-stroke" />
        )}
      </svg>

      {/* corner handles of finished shapes */}
      {!drawing &&
        shapes.flatMap((s) =>
          s.points.map((p, i) => (
            <div
              key={`${s.id}-${i}`}
              role="button"
              tabIndex={-1}
              aria-label={`Move corner ${i + 1} of ${s.mode} shape`}
              onPointerDown={(e) => {
                e.stopPropagation();
                (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
              }}
              onPointerMove={(e) => {
                if (e.buttons === 1) onMovePoint(s.id, i, toFrame(e.clientX, e.clientY));
              }}
              className="absolute z-10 size-3 -translate-x-1/2 -translate-y-1/2 cursor-move rounded-full border-2 bg-bg"
              style={{ left: `${p.x * 100}%`, top: `${p.y * 100}%`, borderColor: COLORS[s.mode].stroke }}
            />
          )),
        )}

      {/* click-to-place layer while drawing */}
      {drawing && (
        <div
          className="absolute inset-0 z-20 cursor-crosshair"
          onPointerDown={(e) => {
            e.stopPropagation();
            const p = toFrame(e.clientX, e.clientY);
            const first = drawing.points[0];
            const r = box.current!.getBoundingClientRect();
            if (first && drawing.points.length >= 3 && Math.hypot((first.x - p.x) * r.width, (first.y - p.y) * r.height) < 14) {
              onFinish(drawing);
            } else {
              onDrawing({ ...drawing, points: [...drawing.points, p] });
            }
          }}
          onDoubleClick={(e) => {
            e.stopPropagation();
            if (drawing.points.length >= 3) onFinish(drawing);
          }}
        >
          {drawing.points.map((p, i) => (
            <div key={i} className="absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 bg-bg" style={{ left: `${p.x * 100}%`, top: `${p.y * 100}%`, borderColor: COLORS[drawing.mode].stroke, ...(i === 0 && drawing.points.length >= 3 ? { boxShadow: `0 0 0 4px ${COLORS[drawing.mode].fill}` } : {}) }} />
          ))}
        </div>
      )}
    </div>
  );
}
