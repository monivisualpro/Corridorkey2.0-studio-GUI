import { useId, useState } from 'react';

/** Raw matte vs refined matte of one frame, with a drag slider. */
export function MatteCompare({ beforeUrl, afterUrl, loading, error }: { beforeUrl: string | null; afterUrl: string | null; loading: boolean; error: string | null }) {
  const [pos, setPos] = useState(50);
  const id = useId();
  if (error) return <p role="alert" className="text-xs text-danger">{error}</p>;
  if (!beforeUrl) return <p className="text-xs text-ink-faint">{loading ? 'Rendering preview…' : 'Pause on a frame to preview.'}</p>;
  return (
    <div className="space-y-1.5">
      <div className="checker relative aspect-video w-full overflow-hidden rounded-md border border-line" aria-busy={loading}>
        <img src={beforeUrl} alt="Matte before" className="absolute inset-0 h-full w-full object-contain" draggable={false} />
        {afterUrl && (
          <img src={afterUrl} alt="Matte after" className="absolute inset-0 h-full w-full object-contain" style={{ clipPath: `inset(0 0 0 ${pos}%)` }} draggable={false} />
        )}
        <div className="pointer-events-none absolute inset-y-0 w-0.5 bg-signal" style={{ left: `${pos}%` }} />
        <span className="pointer-events-none absolute left-1.5 top-1.5 rounded bg-black/70 px-1 text-[11px] text-ink-soft">Before</span>
        <span className="pointer-events-none absolute right-1.5 top-1.5 rounded bg-black/70 px-1 text-[11px] text-signal">After</span>
        {loading && <span className="absolute bottom-1.5 right-1.5 rounded bg-black/70 px-1 text-[11px] text-ink-soft">updating…</span>}
      </div>
      <label htmlFor={id} className="sr-only">Before and after position</label>
      <input id={id} type="range" min={0} max={100} value={pos} onChange={(e) => setPos(Number(e.target.value))} className="h-5 w-full" />
    </div>
  );
}
