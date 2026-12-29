import { useRef } from 'react';
import { clamp, timecode } from '../lib/format';
import { Button } from './ui';

export interface FrameRange {
  start: number;
  end: number;
}
export interface RenderedBar extends FrameRange {
  id: string;
  label: string;
}

interface Props {
  frames: number;
  fps: number;
  /** Source frame under the playhead (0-based). */
  frame: number;
  onSeek: (frame: number) => void;
  filmstripUrl: string | null;
  /** Frames chosen for the next render (0-based, inclusive). null = the whole clip. */
  range: FrameRange | null;
  onRange: (r: FrameRange | null) => void;
  rendered: RenderedBar[];
}

/**
 * Thumbnail strip with a playhead, in/out handles for the next render and bars for ranges that
 * were already rendered. Everything is keyboard accessible; frame numbers shown to people are 1-based.
 */
export function Timeline({ frames, fps, frame, onSeek, filmstripUrl, range, onRange, rendered }: Props) {
  const track = useRef<HTMLDivElement>(null);
  const last = Math.max(0, frames - 1);
  const pct = (f: number) => (last === 0 ? 0 : (f / last) * 100);
  const lo = range?.start ?? 0;
  const hi = range?.end ?? last;

  const frameAt = (clientX: number) => {
    const r = track.current!.getBoundingClientRect();
    return clamp(Math.round(((clientX - r.left) / r.width) * last), 0, last);
  };
  const commit = (start: number, end: number) => {
    const a = clamp(Math.min(start, end), 0, last);
    const b = clamp(Math.max(start, end), 0, last);
    onRange(a === 0 && b === last ? null : { start: a, end: b });
  };

  const drag = (which: 'in' | 'out' | 'head') => (e: React.PointerEvent) => {
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    (e.currentTarget as HTMLElement).dataset.dragging = which;
  };
  const move = (which: 'in' | 'out' | 'head') => (e: React.PointerEvent) => {
    if ((e.currentTarget as HTMLElement).dataset.dragging !== which) return;
    const f = frameAt(e.clientX);
    if (which === 'head') onSeek(f);
    else if (which === 'in') commit(Math.min(f, hi), hi);
    else commit(lo, Math.max(f, lo));
  };
  const drop = (e: React.PointerEvent) => {
    delete (e.currentTarget as HTMLElement).dataset.dragging;
  };

  const handleKeys = (which: 'in' | 'out') => (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 10 : 1;
    const dir = e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : 0;
    if (!dir) return;
    e.preventDefault();
    e.stopPropagation();
    if (which === 'in') commit(clamp(lo + dir * step, 0, hi), hi);
    else commit(lo, clamp(hi + dir * step, lo, last));
  };

  const count = hi - lo + 1;
  const dimmed = range !== null;

  return (
    <div className="border-t border-line bg-surface px-3 pb-2 pt-2" role="group" aria-label="Timeline and render range">
      <div
        ref={track}
        className="relative h-14 cursor-pointer select-none overflow-hidden rounded-md border border-line bg-bg"
        style={filmstripUrl ? { backgroundImage: `url(${filmstripUrl})`, backgroundSize: '100% 100%' } : undefined}
        onPointerDown={(e) => {
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          (e.currentTarget as HTMLElement).dataset.dragging = 'head';
          onSeek(frameAt(e.clientX));
        }}
        onPointerMove={(e) => {
          if ((e.currentTarget as HTMLElement).dataset.dragging === 'head') onSeek(frameAt(e.clientX));
        }}
        onPointerUp={drop}
      >
        {/* already rendered ranges */}
        {rendered.map((r) => (
          <div key={r.id} title={`${r.label}: frames ${r.start + 1} to ${r.end + 1}`} className="pointer-events-none absolute top-0 h-1.5 bg-amber" style={{ left: `${pct(r.start)}%`, width: `${Math.max(0.4, pct(r.end) - pct(r.start))}%` }} />
        ))}
        {/* outside the chosen range */}
        {dimmed && (
          <>
            <div className="pointer-events-none absolute inset-y-0 left-0 bg-black/60" style={{ width: `${pct(lo)}%` }} />
            <div className="pointer-events-none absolute inset-y-0 right-0 bg-black/60" style={{ width: `${100 - pct(hi)}%` }} />
          </>
        )}
        <div className="pointer-events-none absolute inset-y-0 border-y-2 border-signal" style={{ left: `${pct(lo)}%`, width: `${Math.max(0.3, pct(hi) - pct(lo))}%`, opacity: dimmed ? 1 : 0.35 }} />
        {/* handles */}
        {(['in', 'out'] as const).map((w) => {
          const value = w === 'in' ? lo : hi;
          return (
            <div
              key={w}
              role="slider"
              tabIndex={0}
              aria-label={w === 'in' ? 'Render range start' : 'Render range end'}
              aria-valuemin={w === 'in' ? 1 : lo + 1}
              aria-valuemax={w === 'in' ? hi + 1 : last + 1}
              aria-valuenow={value + 1}
              aria-valuetext={`frame ${value + 1}`}
              onKeyDown={handleKeys(w)}
              onPointerDown={drag(w)}
              onPointerMove={move(w)}
              onPointerUp={drop}
              className="absolute inset-y-0 z-10 w-3 cursor-ew-resize touch-none"
              style={{ left: `calc(${pct(value)}% - ${w === 'in' ? 0 : 12}px)` }}
            >
              <div className={`h-full w-full bg-signal ${w === 'in' ? 'rounded-l-md' : 'rounded-r-md'}`} />
            </div>
          );
        })}
        {/* playhead */}
        <div
          role="slider"
          tabIndex={-1}
          aria-label="Timeline playhead"
          aria-valuemin={1}
          aria-valuemax={frames}
          aria-valuenow={frame + 1}
          onPointerDown={drag('head')}
          onPointerMove={move('head')}
          onPointerUp={drop}
          className="absolute inset-y-0 z-20 w-3 -translate-x-1/2 cursor-ew-resize touch-none"
          style={{ left: `${pct(frame)}%` }}
        >
          <div className="mx-auto h-full w-0.5 bg-white shadow-[0_0_0_1px_rgba(0,0,0,0.6)]" />
        </div>
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
        <p className="text-ink-soft" aria-live="polite">
          {range ? (
            <>
              <span className="text-signal">Render range</span> frames <span className="font-mono text-ink">{lo + 1}</span> to <span className="font-mono text-ink">{hi + 1}</span> ({count} of {frames} frames, {timecode(count, fps)})
            </>
          ) : (
            <>Rendering the whole clip ({frames} frames). Drag the green handles or press <kbd className="rounded border border-line px-1 font-mono">I</kbd> / <kbd className="rounded border border-line px-1 font-mono">O</kbd> to set a range.</>
          )}
        </p>
        <div className="flex gap-1.5">
          <Button size="sm" variant="secondary" onClick={() => commit(Math.min(frame, hi), hi)} title="Set the range start at the playhead (I)">
            Set in
          </Button>
          <Button size="sm" variant="secondary" onClick={() => commit(lo, Math.max(frame, lo))} title="Set the range end at the playhead (O)">
            Set out
          </Button>
          <Button size="sm" variant="ghost" disabled={!range} onClick={() => onRange(null)}>
            Whole clip
          </Button>
        </div>
      </div>
    </div>
  );
}
