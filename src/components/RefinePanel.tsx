import type { GarbagePolygon, Job, RefineParams } from '@shared/types';
import { Eraser, PenTool, Trash2, Undo2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, ApiFailure } from '../lib/api';
import type { Drawing } from './GarbageEditor';
import { MatteCompare } from './MatteCompare';
import { Badge, Button, IconButton, Slider, Toggle, useToast } from './ui';

export const DEFAULT_REFINE: RefineParams = { garbage: [], garbageFeather: 0, shrink: 0, feather: 0, clipBlack: 0, clipWhite: 1, closeHoles: 0, invert: false };

export function refineIsIdentity(r: RefineParams): boolean {
  return r.garbage.length === 0 && r.shrink === 0 && r.feather === 0 && r.clipBlack === 0 && r.clipWhite === 1 && r.closeHoles === 0 && !r.invert;
}

interface Props {
  job: Job | null;
  /** Why matte tools cannot be used right now (no render yet, EXR output, no alpha...). */
  unavailable: string | null;
  frame: number;
  params: RefineParams;
  onParams: (patch: Partial<RefineParams>) => void;
  drawing: Drawing | null;
  onDrawing: (d: Drawing | null) => void;
  onFinishDrawing: (d: Drawing) => void;
  auto: boolean;
  onAuto: (v: boolean) => void;
  onJobsChanged: () => void;
}

export function RefinePanel({ job, unavailable, frame, params, onParams, drawing, onDrawing, onFinishDrawing, auto, onAuto, onJobsChanged }: Props) {
  const toast = useToast();
  const [preview, setPreview] = useState(false);
  const [urls, setUrls] = useState<{ before: string; after: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  const seq = useRef(0);
  const identity = refineIsIdentity(params);
  const key = JSON.stringify(params);

  // Live before/after of the paused frame, debounced so dragging a slider stays smooth.
  useEffect(() => {
    if (!preview || !job || unavailable) return;
    const mine = ++seq.current;
    setLoading(true);
    const t = setTimeout(async () => {
      try {
        const r = await api.refinePreview(job.id, params, frame);
        if (mine === seq.current) {
          setUrls({ before: `${r.beforeUrl}`, after: `${r.afterUrl}` });
          setError(null);
        }
      } catch (e) {
        if (mine === seq.current) setError((e as ApiFailure).message);
      } finally {
        if (mine === seq.current) setLoading(false);
      }
    }, 280);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preview, job?.id, frame, key, unavailable]);

  if (unavailable) return <p className="text-xs text-ink-faint">{unavailable}</p>;

  const apply = async () => {
    if (!job) return;
    setApplying(true);
    try {
      const r = await api.refineJob(job.id, params);
      if (r.job.refine?.status === 'failed') toast.error(r.job.refine.error ?? 'The matte tools failed.');
      else toast.success('Matte tools applied. Pick "Alpha (refined)" in the viewer to compare.');
      onJobsChanged();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setApplying(false);
    }
  };

  const removeShape = (id: string) => onParams({ garbage: params.garbage.filter((g) => g.id !== id) });
  const shapeName = (g: GarbagePolygon, i: number) => `${g.mode === 'keep' ? 'Keep' : 'Remove'} shape ${i + 1}`;

  return (
    <div className="space-y-3.5">
      <p className="text-xs text-ink-faint">Cleans up the finished matte without re-keying. Your original renders are never changed; results go to a separate &ldquo;refined&rdquo; set.</p>

      <Slider label="Shrink / grow edge" value={params.shrink} min={-25} max={25} step={1} onChange={(v) => onParams({ shrink: v })} format={(v) => (v === 0 ? 'off' : v > 0 ? `in ${v} px` : `out ${-v} px`)} hint="Pull the matte in to remove a green fringe, push it out to recover lost hair." />
      <Slider label="Feather" value={params.feather} min={0} max={40} step={0.5} onChange={(v) => onParams({ feather: v })} format={(v) => (v === 0 ? 'off' : `${v} px`)} />
      <Slider label="Close small holes" value={params.closeHoles} min={0} max={25} step={1} onChange={(v) => onParams({ closeHoles: v })} format={(v) => (v === 0 ? 'off' : `up to ${v * 2} px`)} hint="Fills see-through spots inside a solid subject." />
      <Slider label="Clip black" value={params.clipBlack} min={0} max={0.9} step={0.01} onChange={(v) => onParams({ clipBlack: Math.min(v, params.clipWhite - 0.05) })} format={(v) => v.toFixed(2)} hint="Greys at or below this become fully transparent (cleans background noise)." />
      <Slider label="Clip white" value={params.clipWhite} min={0.1} max={1} step={0.01} onChange={(v) => onParams({ clipWhite: Math.max(v, params.clipBlack + 0.05) })} format={(v) => v.toFixed(2)} hint="Greys at or above this become fully opaque (solidifies the subject)." />
      <Toggle label="Invert matte" checked={params.invert} onChange={(v) => onParams({ invert: v })} />

      <div className="space-y-2 rounded-md border border-line p-3">
        <div className="flex items-center justify-between">
          <h4 className="text-xs font-semibold text-ink">Garbage matte</h4>
          <Badge>{params.garbage.length} shape{params.garbage.length === 1 ? '' : 's'}</Badge>
        </div>
        <p className="text-xs text-ink-faint">Draw on the viewer. <strong className="text-signal">Keep</strong> = only the inside survives. <strong className="text-danger">Remove</strong> = the inside is cut away (rigs, stands, studio edges). Same shape on every frame.</p>
        {drawing ? (
          <div className="space-y-2">
            <p role="status" className="text-xs text-amber">Click on the viewer to add corners ({drawing.points.length}). Click the first dot, double-click or press Enter to close. Backspace undoes, Esc cancels.</p>
            <div className="flex gap-2">
              <Button size="sm" variant="primary" disabled={drawing.points.length < 3} onClick={() => onFinishDrawing(drawing)}>Finish shape</Button>
              <Button size="sm" variant="ghost" icon={<Undo2 className="size-3.5" aria-hidden />} disabled={drawing.points.length === 0} onClick={() => onDrawing({ ...drawing, points: drawing.points.slice(0, -1) })}>Undo point</Button>
              <Button size="sm" variant="ghost" onClick={() => onDrawing(null)}>Cancel</Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" icon={<PenTool className="size-3.5" aria-hidden />} onClick={() => onDrawing({ mode: 'keep', points: [] })}>Draw keep shape</Button>
            <Button size="sm" icon={<Eraser className="size-3.5" aria-hidden />} onClick={() => onDrawing({ mode: 'remove', points: [] })}>Draw remove shape</Button>
          </div>
        )}
        {params.garbage.length > 0 && (
          <ul className="space-y-1">
            {params.garbage.map((g, i) => (
              <li key={g.id} className="flex items-center justify-between rounded bg-bg px-2 py-1 text-xs">
                <span className={g.mode === 'keep' ? 'text-signal' : 'text-danger'}>{shapeName(g, i)}</span>
                <IconButton label={`Delete ${shapeName(g, i)}`} className="!size-7" onClick={() => removeShape(g.id)}>
                  <Trash2 className="size-3.5" />
                </IconButton>
              </li>
            ))}
          </ul>
        )}
        {params.garbage.length > 0 && <Slider label="Garbage edge softness" value={params.garbageFeather} min={0} max={60} step={1} onChange={(v) => onParams({ garbageFeather: v })} format={(v) => (v === 0 ? 'hard' : `${v} px`)} />}
      </div>

      <Toggle label="Preview this frame before and after" hint="Shows the matte of the frame under the playhead. Pause the viewer on a frame first." checked={preview} onChange={setPreview} />
      {preview && <MatteCompare beforeUrl={urls?.before ?? null} afterUrl={identity ? null : (urls?.after ?? null)} loading={loading} error={error} />}

      <div className="flex flex-wrap gap-2">
        <Button variant="primary" size="sm" busy={applying} disabled={identity || !job} onClick={apply}>Apply to whole clip</Button>
        <Button size="sm" variant="ghost" disabled={identity} onClick={() => onParams({ ...DEFAULT_REFINE })}>Reset tools</Button>
        {job?.refine && (
          <Button
            size="sm"
            variant="ghost"
            onClick={async () => {
              try {
                await api.removeRefine(job.id);
                onJobsChanged();
              } catch (e) {
                toast.error((e as Error).message);
              }
            }}
          >
            Remove refined files
          </Button>
        )}
      </div>
      {job?.refine?.status === 'failed' && <p role="alert" className="text-xs text-danger">{job.refine.error}</p>}
      {job?.refine?.status === 'completed' && <p className="text-xs text-signal">Refined files are ready: choose them as A or B in the comparison bar.{job.refine.note ? ` ${job.refine.note}` : ''}</p>}

      <Toggle label="Apply automatically to new renders" hint="Uses the settings above after every render. Needs Alpha matte and video output." checked={auto} onChange={onAuto} disabled={identity} />
    </div>
  );
}
