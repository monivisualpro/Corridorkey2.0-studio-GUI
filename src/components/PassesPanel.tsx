import type { ClipInfo, PassKind, PassParams, PassRun } from '@shared/types';
import { AI_PASS_KINDS, GEOMETRY_MODELS, PASS_KINDS, type GeometryModel } from '@shared/types';
import { Eye, FolderOpen, Lightbulb, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { ModelBar } from './ModelBar';
import { api } from '../lib/api';
import { formatBytes } from '../lib/format';
import { Badge, Button, IconButton, ProgressBar, Segmented, Select, Slider, Toggle, useToast, Field } from './ui';

export const PASS_INFO: Record<PassKind, { label: string; what: string }> = {
  depth: { label: 'Depth (Z)', what: 'How far each pixel is from the camera. For fog, defocus, depth-based grading and depth slices.' },
  normal: { label: 'Normal', what: 'Which way each surface faces. For relighting, rim light and reflections.' },
  ao: { label: 'Ambient occlusion', what: 'Soft contact shadows from the shape. Multiply it over colour to ground a subject.' },
  flat: { label: 'Diffuse (flat colour)', what: 'The picture with the lighting taken out (approximate). For recolouring and relighting from scratch.' },
  specular: { label: 'Specular', what: 'Shine and highlights only (approximate with the Fast method). To add, remove or match highlights.' },
  roughness: { label: 'Roughness', what: 'How matte or glossy each surface is (AI). For physically based relighting.' },
  metallic: { label: 'Metallic', what: 'Which parts look like metal (AI). For physically based relighting.' },
};

export const GEOMETRY_INFO: Record<GeometryModel, { label: string; note: string; commercial: boolean }> = {
  moge: { label: 'MoGe-2', note: 'Already installed with CorridorKey: depth, normals and camera in one pass. MIT licence.', commercial: true },
  da3: { label: 'Depth Anything 3', note: 'Metric depth in metres; normals are worked out from it. Optional model, Apache-2.0.', commercial: true },
  da2_small: { label: 'Depth Anything V2 small', note: 'Relative depth only (no true distances). Optional model, Apache-2.0.', commercial: true },
  da2_base: { label: 'Depth Anything V2 base', note: 'Relative depth only. Optional model, CC BY-NC 4.0: NON-COMMERCIAL.', commercial: false },
  da2_large: { label: 'Depth Anything V2 large', note: 'Relative depth only. Optional model, CC BY-NC 4.0: NON-COMMERCIAL.', commercial: false },
};

export const DEFAULT_PASSES: PassParams = {
  kinds: ['depth', 'normal', 'ao'],
  format: 'png',
  workLongEdge: 1280,
  depthSmooth: 0.3,
  depthInvert: false,
  normalConvention: 'opengl',
  aoRadius: 0.1,
  aoStrength: 1,
  flatStrength: 1,
  specGain: 1,
  material: 'fast',
  geometry: 'moge',
  quality: 9,
};

interface Props {
  clip: ClipInfo;
  /** The Studio's frame range (inclusive, 0-based), or null for the whole clip. */
  range: { start: number; end: number } | null;
  runs: PassRun[];
  onChanged: () => void;
  depthColour: boolean;
  onDepthColour: (v: boolean) => void;
  /** Show a pass in the viewer (layer id such as "pass-depth"). */
  onShow: (layerId: string) => void;
  onRelight: (run: PassRun) => void;
  /** Which passes this tab offers. */
  only: PassKind[];
}

const statusTone = (s: PassRun['status']) => (s === 'completed' ? 'ok' : s === 'failed' ? 'bad' : s === 'processing' ? 'info' : 'neutral');

export function PassesPanel({ clip, range, runs, onChanged, depthColour, onDepthColour, onShow, onRelight, only }: Props) {
  const toast = useToast();
  const [p, setP] = useState<PassParams>({ ...DEFAULT_PASSES, kinds: only.includes('normal') ? ['normal', 'ao', 'flat', 'specular'] : ['depth'] });
  const [useRange, setUseRange] = useState(true);
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<PassParams>) => setP((x) => ({ ...x, ...patch }));
  const has = (k: PassKind) => p.kinds.includes(k);
  const toggle = (k: PassKind) => set({ kinds: has(k) ? p.kinds.filter((x) => x !== k) : PASS_KINDS.filter((x) => x === k || p.kinds.includes(x)) });

  const frames = range && useRange ? range.end - range.start + 1 : clip.frames;
  const start = async () => {
    setBusy(true);
    try {
      await api.startPasses(clip.id, { ...p, ...(range && useRange ? { rangeStart: range.start, rangeEnd: range.end } : {}) });
      onChanged();
      toast.success(`Making ${p.kinds.length} pass${p.kinds.length === 1 ? '' : 'es'} for ${frames} frame${frames === 1 ? '' : 's'}.`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const mine = runs.filter((r) => r.params.kinds.some((k) => only.includes(k)));
  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    try {
      await fn();
      if (ok) toast.success(ok);
      onChanged();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <div className="space-y-3.5">
      <p className="text-xs text-ink-soft">
        Extra layers for compositing: put the subject in a 3D scene, relight it, add fog or defocus. They describe the whole picture, so cut them with the matte.
      </p>

      <fieldset className="space-y-2">
        <legend className="sr-only">Passes to make</legend>
        {PASS_KINDS.filter((k) => only.includes(k)).map((k) => {
          const aiOnly = AI_PASS_KINDS.includes(k);
          const locked = aiOnly && p.material !== 'ai';
          return <Toggle key={k} label={PASS_INFO[k].label} hint={locked ? `${PASS_INFO[k].what} Choose the AI material method below to use it.` : PASS_INFO[k].what} checked={has(k)} disabled={locked} onChange={() => toggle(k)} />;
        })}
      </fieldset>

      <Segmented
        label="File type"
        value={p.format}
        onChange={(v) => set({ format: v })}
        options={[{ value: 'png', label: 'PNG 16-bit' }, { value: 'exr', label: 'EXR float' }]}
      />
      <p className="text-xs text-ink-faint">
        {p.format === 'png' ? 'PNG works everywhere. Depth is saved from near (white) to far (black) over the whole clip.' : 'EXR keeps true depth values (float) and is the choice for Nuke, Fusion and Blender.'}
      </p>

      {(has('depth') || has('normal') || has('ao') || (has('flat') && p.material === 'fast')) && (
        <>
          <Field label={only.includes('depth') ? 'Depth model' : 'Geometry model (normals, AO, flat colour)'}>
            {(id) => (
              <Select id={id} value={p.geometry} onChange={(e) => set({ geometry: e.target.value as GeometryModel })}>
                {GEOMETRY_MODELS.map((g) => <option key={g} value={g}>{GEOMETRY_INFO[g].label}{GEOMETRY_INFO[g].commercial ? '' : ' (non-commercial)'}</option>)}
              </Select>
            )}
          </Field>
          <ModelBar modelId={p.geometry === 'da3' ? 'da3_metric_large' : p.geometry} commercial={GEOMETRY_INFO[p.geometry].commercial} licence={GEOMETRY_INFO[p.geometry].note} />
        </>
      )}
      {only.includes('normal') && <Segmented
        label="Material method (flat, specular, roughness, metallic)"
        value={p.material}
        onChange={(v) => set({ material: v, ...(v === 'fast' ? { kinds: p.kinds.filter((k) => !AI_PASS_KINDS.includes(k)) } : {}) })}
        options={[{ value: 'fast', label: 'Fast (approximate)' }, { value: 'ai', label: 'AI (Marigold IID)' }]}
      />}
      {only.includes('normal') && (
        <>
      <p className="text-xs text-ink-faint">
        {p.material === 'ai'
          ? 'AI makes Flat colour and Specular better and unlocks Roughness and Metallic. Needs the optional Marigold models (Models page; RAIL licence: commercial use with use restrictions). No Hint Mate hint is involved.'
          : 'Fast is built in: quick, no download, approximate. Roughness and Metallic are only available with AI.'}
      </p>
          {p.material === 'ai' && (
            <>
              <ModelBar modelId="marigold_iid_lighting" commercial licence="Marigold lighting (flat colour, specular): RAIL licence, commercial use with use restrictions." />
              <ModelBar modelId="marigold_iid_appearance" commercial licence="Marigold appearance (roughness, metallic): RAIL licence, commercial use with use restrictions." />
            </>
          )}
        </>
      )}

      <p className="rounded-md border border-line bg-raised/40 p-2.5 text-xs text-ink-soft">
        <strong className="font-medium text-ink">Graphics memory:</strong> nothing is loaded until you press Make passes. Each model loads for its own stage, is unloaded and its memory handed back before the next one loads, and everything is gone when the run ends. Rendering, passes and click-to-select each use the card on their own, one at a time. Specular (Fast) needs no model, and matte tools and compositing previews use no graphics card.
      </p>

      <Field label="Working size">
        {(id) => (
          <Select id={id} value={p.workLongEdge} onChange={(e) => set({ workLongEdge: Number(e.target.value) })}>
            <option value={960}>Fast (960 px)</option>
            <option value={1280}>Balanced (1280 px)</option>
            <option value={1920}>Detailed (1920 px)</option>
            <option value={0}>Full resolution (slow)</option>
          </Select>
        )}
      </Field>
      <p className="text-xs text-ink-faint">The model works at this size. Files are written at the full size of your clip.</p>

      {range && <Toggle label={`Only the render range (frames ${range.start + 1} to ${range.end + 1})`} checked={useRange} onChange={setUseRange} />}

      <details className="rounded-md border border-line p-3">
        <summary className="cursor-pointer text-xs font-semibold text-ink-soft">Options for each pass</summary>
        <div className="mt-3 space-y-3">
          {has('depth') && (
            <>
              <Slider label="Depth smoothing over time" value={p.depthSmooth} min={0} max={0.9} step={0.05} onChange={(v) => set({ depthSmooth: v })} format={(v) => (v === 0 ? 'off' : v.toFixed(2))} hint="Calms flicker between frames. Too much lags behind fast moves." />
              <Toggle label="Far is white" checked={p.depthInvert} onChange={(v) => set({ depthInvert: v })} hint="PNG only. Off: near is white." />
            </>
          )}
          {has('normal') && (
            <Segmented
              label="Normal convention"
              value={p.normalConvention}
              onChange={(v) => set({ normalConvention: v })}
              options={[{ value: 'opengl', label: 'OpenGL (Y up)' }, { value: 'directx', label: 'DirectX (Y down)' }]}
            />
          )}
          {has('ao') && (
            <>
              <Slider label="AO reach" value={p.aoRadius} min={0.02} max={0.6} step={0.01} onChange={(v) => set({ aoRadius: v })} format={(v) => `${Math.round(v * 100)}% of depth`} hint="How far a shape can shade its neighbours." />
              <Slider label="AO strength" value={p.aoStrength} min={0} max={2} step={0.05} onChange={(v) => set({ aoStrength: v })} format={(v) => v.toFixed(2)} />
            </>
          )}
          {has('flat') && <Slider label="Flat colour strength" value={p.flatStrength} min={0} max={1} step={0.05} onChange={(v) => set({ flatStrength: v })} format={(v) => `${Math.round(v * 100)}%`} hint="How much of the lighting is taken out." />}
          {has('specular') && <Slider label="Specular gain" value={p.specGain} min={0} max={4} step={0.1} onChange={(v) => set({ specGain: v })} format={(v) => `${v.toFixed(1)}×`} />}
        </div>
      </details>

      <Button variant="primary" busy={busy} disabled={p.kinds.length === 0} onClick={start}>
        Make passes ({frames} frame{frames === 1 ? '' : 's'})
      </Button>

      {only.includes('depth') && <Toggle label="Show depth in colour in the viewer" checked={depthColour} onChange={onDepthColour} hint="Viewer only. The files stay grey." />}

      {mine.length > 0 && (
        <ul className="space-y-2" aria-label="Pass runs for this clip">
          {mine.slice(0, 6).map((r) => (
            <li key={r.id} className="space-y-2 rounded-md border border-line p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-xs font-medium">{r.params.kinds.map((k) => PASS_INFO[k].label.split(' ')[0]).join(', ')}</span>
                <Badge tone={statusTone(r.status)}>{r.status}</Badge>
              </div>
              {(r.status === 'processing' || r.status === 'queued') && (
                <>
                  <ProgressBar value={r.progress} label={`Passes progress: ${r.stage}`} indeterminate={r.status === 'queued'} />
                  <p className="text-xs text-ink-soft">{r.stage}</p>
                </>
              )}
              {r.status === 'failed' && <p role="alert" className="text-xs text-danger">{r.error}</p>}
              {r.status === 'completed' && (
                <>
                  <p className="text-xs text-ink-faint">
                    {r.totalFrames} frames, {r.params.format.toUpperCase()}, {formatBytes(r.outputs.reduce((n, o) => n + o.sizeBytes, 0))}
                    {r.depth ? ` · depth ${r.depth.near.toFixed(2)} to ${r.depth.far.toFixed(2)}` : ''}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {r.outputs.map((o) => (
                      <Button key={o.kind} size="sm" icon={<Eye className="size-3.5" aria-hidden />} onClick={() => onShow(`pass-${o.kind}`)}>
                        {PASS_INFO[o.kind].label.split(' ')[0]}
                      </Button>
                    ))}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {r.outputs.some((o) => o.kind === 'normal') && (
                      <Button size="sm" icon={<Lightbulb className="size-3.5" aria-hidden />} onClick={() => onRelight(r)}>Relight preview</Button>
                    )}
                    <a className="inline-flex h-8 items-center rounded-md border border-line px-2.5 text-xs text-ink-soft hover:bg-raised" href={`/media/passes/${r.id}/manifest.json?download=1`}>Manifest</a>
                    <IconButton label="Open the folder with the image sequences" className="!size-8" onClick={() => act(async () => { const x = await api.revealPasses(r.id); toast.success(`Folder: ${x.path}`); })}>
                      <FolderOpen className="size-4" />
                    </IconButton>
                  </div>
                </>
              )}
              <div className="flex justify-end gap-1">
                {(r.status === 'processing' || r.status === 'queued') && (
                  <IconButton label="Cancel this pass run" className="!size-8" onClick={() => act(() => api.cancelPasses(r.id))}>
                    <X className="size-4" />
                  </IconButton>
                )}
                {r.status !== 'processing' && (
                  <IconButton label="Remove this pass run and its files" className="!size-8" onClick={() => act(() => api.removePasses(r.id, true), 'Pass run removed.')}>
                    <Trash2 className="size-4" />
                  </IconButton>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
