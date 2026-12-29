import type { ClipInfo, HintDepthParams, HintKeyParams, Job, PassRun } from '@shared/types';
import { Brush, Eraser, MousePointerClick, Pipette, Redo2, RectangleHorizontal, Trash2, Undo2, Lasso, FlipHorizontal2 } from 'lucide-react';
import { useEffect, useState, type RefObject } from 'react';
import { api } from '../lib/api';
import type { HintPainterHandle, HintTool } from './HintPainter';
import { Button, IconButton, Notice, Segmented, Slider, Toggle, useToast } from './ui';

export const DEFAULT_HINT_KEY: HintKeyParams = { screen: 'green', tolerance: 0.16, softness: 0.1, cleanup: 2, fillHoles: true, keepLargest: false, feather: 0, invert: false };

export const DEFAULT_HINT_DEPTH: HintDepthParams = { min: 0.5, max: 1, soften: 0.04, cleanup: 2, fillHoles: true, keepLargest: false, feather: 0, invert: false };

export interface PainterState {
  canUndo: boolean;
  canRedo: boolean;
  painted: boolean;
}

interface Props {
  clip: ClipInfo;
  /** The frame the first-frame hint describes: the first frame of the render range (or frame 1). */
  hintFrame: number;
  frame: number;
  onSeek: (f: number) => void;
  open: boolean;
  onOpen: (open: boolean) => void;
  tool: HintTool;
  onTool: (t: HintTool) => void;
  size: number;
  onSize: (v: number) => void;
  softness: number;
  onSoftness: (v: number) => void;
  opacity: number;
  onOpacity: (v: number) => void;
  painter: RefObject<HintPainterHandle | null>;
  painterState: PainterState;
  keyParams: HintKeyParams;
  onKey: (patch: Partial<HintKeyParams>) => void;
  shownJob: Job | null;
  /** Newest finished pass run that has a depth pass, if any. */
  depthRun: PassRun | null;
  onClipsChanged: () => void;
  /** Paint on any frame to make keyframes (the painter then stays visible away from the hint frame). */
  anywhere: boolean;
  onAnywhere: (v: boolean) => void;
  select: { method: 'wand' | 'sam2' | 'sam3'; tolerance: number; count: number };
  onSelectMethod: (m: 'wand' | 'sam2' | 'sam3') => void;
  /** Find the subject from a description (SAM 3). */
  onSelectText: (text: string) => Promise<void>;
  onSelectTolerance: (v: number) => void;
  onSelectClear: () => void;
  /** Called after a hint was made so the Studio can switch the hint mode to it. */
  onHintMade: (kind: 'first_frame' | 'video') => void;
}

const TOOLS: { id: HintTool; label: string; icon: React.ReactNode }[] = [
  { id: 'brush', label: 'Brush: paint the subject', icon: <Brush className="size-4" /> },
  { id: 'erase', label: 'Eraser: remove paint', icon: <Eraser className="size-4" /> },
  { id: 'lasso', label: 'Lasso: fill an outline with the subject', icon: <Lasso className="size-4" /> },
  { id: 'lassoCut', label: 'Lasso cut: clear an outline', icon: <Lasso className="size-4 text-danger" /> },
  { id: 'rect', label: 'Rectangle: fill a box with the subject', icon: <RectangleHorizontal className="size-4" /> },
  { id: 'rectCut', label: 'Rectangle cut: clear a box', icon: <RectangleHorizontal className="size-4 text-danger" /> },
  { id: 'select', label: 'Smart select: click the subject (Shift or right-click: not the subject)', icon: <MousePointerClick className="size-4" /> },
  { id: 'eyedropper', label: 'Eyedropper: pick the screen colour', icon: <Pipette className="size-4" /> },
];

export function HintMatePanel(p: Props) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [depth, setDepth] = useState<HintDepthParams>(DEFAULT_HINT_DEPTH);
  const [depthNote, setDepthNote] = useState<string | null>(null);
  const [samReady, setSamReady] = useState(false);
  const [words, setWords] = useState('');
  const [finding, setFinding] = useState(false);
  const [sam3Ack, setSam3Ack] = useState(false);
  useEffect(() => {
    let on = true;
    api.licences().then((l) => on && setSam3Ack(l.sam3)).catch(() => undefined);
    return () => { on = false; };
  }, []);
  const [kfs, setKfs] = useState<number[]>([]);
  const loadKfs = () => api.keyframes(p.clip.id).then((r) => setKfs(r.frames)).catch(() => undefined);
  useEffect(() => {
    setKfs([]);
    void loadKfs();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.clip.id]);
  useEffect(() => {
    let on = true;
    api.models().then((r) => on && setSamReady(r.models.some((m) => m.id === 'sam2_small' && m.status === 'downloaded'))).catch(() => undefined);
    return () => { on = false; };
  }, []);
  const onHintFrame = p.frame === p.hintFrame;
  const picked = typeof p.keyParams.screen === 'object';
  const screenMode: 'green' | 'blue' | 'picked' = typeof p.keyParams.screen === 'object' ? 'picked' : p.keyParams.screen;
  const firstHint = p.clip.hints.find((h) => h.kind === 'first_frame');
  const videoHint = p.clip.hints.find((h) => h.kind === 'video');

  const guard = async (what: string, fn: () => Promise<void>) => {
    setBusy(what);
    setNote(null);
    try {
      await fn();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const ensurePainter = () => {
    if (!p.open) p.onOpen(true);
    if (!p.anywhere && p.frame !== p.hintFrame) p.onSeek(p.hintFrame);
  };
  const workFrame = p.anywhere ? p.frame : p.hintFrame;

  const previewKey = () =>
    guard('preview', async () => {
      ensurePainter();
      const r = await api.hintKey(p.clip.id, workFrame, p.keyParams);
      if (!r.url || !r.screen) {
        setNote(r.note ?? 'No screen was found in this frame.');
        return;
      }
      // the painter mounts a moment after it is opened
      for (let i = 0; i < 20 && !p.painter.current; i++) await new Promise((res) => setTimeout(res, 50));
      await p.painter.current?.loadImage(r.url, 'replace');
      setNote(`Screen colour found: rgb(${r.screen.r}, ${r.screen.g}, ${r.screen.b}). The subject covers ${Math.round(r.coverage * 100)}% of the frame. Paint over it to fix mistakes, then save it as the hint.`);
    });

  const previewDepth = () =>
    guard('dpreview', async () => {
      if (!p.depthRun) return;
      ensurePainter();
      const r = await api.hintDepth(p.clip.id, p.depthRun.id, workFrame, depth);
      if (!r.url) return;
      for (let i = 0; i < 20 && !p.painter.current; i++) await new Promise((res) => setTimeout(res, 50));
      await p.painter.current?.loadImage(r.url, 'replace');
      setDepthNote(`The slice covers ${Math.round(r.coverage * 100)}% of the frame. Paint over it to fix mistakes, then save it as the hint.`);
    });
  const applyDepth = (kind: 'first_frame' | 'video') =>
    guard(`d${kind}`, async () => {
      if (!p.depthRun) return;
      const r = await api.hintDepthApply(p.clip.id, p.depthRun.id, kind, p.hintFrame, depth);
      p.onClipsChanged();
      p.onHintMade(kind);
      toast.success(kind === 'video' ? `Made a hint video of ${r.frames ?? p.clip.frames} frames from the depth slice.` : `Used the depth slice as the first-frame hint for frame ${p.hintFrame + 1}.`);
    });

  const addKeyframe = () =>
    guard('kf', async () => {
      const blob = await p.painter.current?.toPngBlob();
      if (!blob) return;
      const res = await fetch(`/api/clips/${p.clip.id}/hint-mate/keyframes?frame=${p.frame}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: blob });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `The keyframe could not be saved (${res.status}).`);
      setKfs(((await res.json()) as { frames: number[] }).frames);
      p.painter.current?.clear();
      toast.success(`Keyframe added at frame ${p.frame + 1}.`);
    });
  const carry = () =>
    guard('carry', async () => {
      const r = await api.propagateHint(p.clip.id);
      p.onClipsChanged();
      p.onHintMade('video');
      toast.success(`Carried ${r.keyframes} keyframe${r.keyframes === 1 ? '' : 's'} across the clip as a hint video.`);
    });
  const editKeyframe = (f: number) =>
    guard('kfedit', async () => {
      if (!p.open) p.onOpen(true);
      p.onSeek(f);
      for (let i = 0; i < 20 && !p.painter.current; i++) await new Promise((res) => setTimeout(res, 50));
      await p.painter.current?.loadImage(`/media/clips/${p.clip.id}/hintmate/keyframe/${f}`, 'replace');
    });
  const removeKeyframe = (f: number) => guard('kfdel', async () => setKfs((await api.deleteKeyframe(p.clip.id, f)).frames));

  const savePainting = () =>
    guard('save', async () => {
      if (p.frame !== p.hintFrame) throw new Error(`The first-frame hint is for frame ${p.hintFrame + 1}. Go there, or use "Add as keyframe" to paint this frame.`);
      const blob = await p.painter.current?.toPngBlob();
      if (!blob) return;
      const res = await fetch(`/api/clips/${p.clip.id}/hints?kind=first_frame&name=hint-mate-painted.png&replace=1`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: blob });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `The hint could not be saved (${res.status}).`);
      p.onClipsChanged();
      p.onHintMade('first_frame');
      toast.success(`Saved as the first-frame hint for frame ${p.hintFrame + 1}.`);
    });

  const keyVideo = () =>
    guard('video', async () => {
      const r = await api.hintKeyApply(p.clip.id, 'video', p.hintFrame, p.keyParams);
      p.onClipsChanged();
      p.onHintMade('video');
      toast.success(`Made a hint video of ${r.frames ?? p.clip.frames} frames from the screen colour.`);
    });

  const keyFirst = () =>
    guard('first', async () => {
      await api.hintKeyApply(p.clip.id, 'first_frame', p.hintFrame, p.keyParams);
      p.onClipsChanged();
      p.onHintMade('first_frame');
      toast.success(`Used the screen colour as the first-frame hint for frame ${p.hintFrame + 1}.`);
    });

  const takeToHint = (source: 'raw' | 'refined') =>
    guard('take', async () => {
      if (!p.shownJob) return;
      await api.takeToHint(p.shownJob.id, source);
      p.onClipsChanged();
      p.onHintMade('video');
      toast.success(`The ${source === 'refined' ? 'refined ' : ''}matte of "${p.shownJob.name}" is now the hint video. Turn off "Carry the model's own hints forward" to follow it closely.`);
    });

  const editCurrent = () =>
    guard('edit', async () => {
      if (!firstHint) return;
      ensurePainter();
      for (let i = 0; i < 20 && !p.painter.current; i++) await new Promise((res) => setTimeout(res, 50));
      await p.painter.current?.loadImage(`/media/clips/${p.clip.id}/hints/${firstHint.id}/view`, 'replace');
    });

  const refinedAvailable = p.shownJob?.refine?.status === 'completed' && p.shownJob.refine.outputs.some((o) => o.kind === 'alpha');
  const alphaAvailable = !!p.shownJob?.outputs.some((o) => o.kind === 'alpha' && !o.isDirectory && /\.(mp4|mov)$/i.test(o.fileName));

  return (
    <div className="space-y-3.5">
      <p className="text-xs text-ink-soft">
        Show CorridorKey what the subject is. Paint it, or let the screen colour make a first guess and fix that. A rough hint is fine: set <em>Hint quality</em> lower for rough ones.
      </p>

      <div className="flex items-center justify-between gap-2">
        <Button size="sm" variant={p.open ? 'primary' : 'secondary'} icon={<Brush className="size-3.5" aria-hidden />} aria-pressed={p.open} onClick={() => { p.onOpen(!p.open); if (!p.open && p.frame !== p.hintFrame) p.onSeek(p.hintFrame); }}>
          {p.open ? 'Painting on frame' : 'Paint on frame'}
        </Button>
        <span className="font-mono text-xs text-ink-faint">frame {p.hintFrame + 1}</span>
      </div>

      {p.open && !onHintFrame && !p.anywhere && (
        <Notice tone="warn" action={<Button size="sm" onClick={() => p.onSeek(p.hintFrame)}>Go to frame {p.hintFrame + 1}</Button>}>
          The first-frame hint is for frame {p.hintFrame + 1} (the start of the render range). Move there to paint.
        </Notice>
      )}

      {p.open && (
        <>
          <div role="toolbar" aria-label="Hint tools" className="flex flex-wrap gap-1">
            {TOOLS.map((t) => (
              <IconButton key={t.id} label={t.label} aria-pressed={p.tool === t.id} onClick={() => p.onTool(t.id)} className={`!size-8 ${p.tool === t.id ? 'bg-signal-dim text-signal' : ''}`}>
                {t.icon}
              </IconButton>
            ))}
          </div>
          {(p.tool === 'brush' || p.tool === 'erase') && (
            <>
              <Slider label="Brush size" value={p.size} min={2} max={300} step={1} onChange={p.onSize} format={(v) => `${v} px`} />
              <Slider label="Edge softness" value={p.softness} min={0} max={1} step={0.05} onChange={p.onSoftness} format={(v) => `${Math.round(v * 100)}%`} />
            </>
          )}
          {(p.tool === 'lasso' || p.tool === 'lassoCut') && <p className="text-xs text-ink-faint">Click corners. Enter, double-click or click the first corner to finish. Backspace removes the last corner, Esc cancels.</p>}
          {p.tool === 'select' && (
            <div className="space-y-2.5 rounded-md border border-line p-2.5">
              <Segmented label="Selection method" value={p.select.method} onChange={p.onSelectMethod} options={[{ value: 'wand', label: 'Magic wand' }, { value: 'sam2', label: 'SAM 2 (AI)' }, { value: 'sam3', label: 'SAM 3 (words)' }]} />
              {p.select.method === 'sam3' ? (
                <div className="space-y-2">
                  <label className="block text-xs font-medium text-ink-soft">Describe the subject
                    <input value={words} onChange={(e) => setWords(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && words.trim() && sam3Ack) { setFinding(true); void p.onSelectText(words).finally(() => setFinding(false)); } }} placeholder="the person in red" aria-label="Describe the subject" className="mt-1 h-9 w-full rounded-md border border-line-strong bg-bg px-2 text-sm text-ink" />
                  </label>
                  <label className="flex items-start gap-2 text-xs text-ink-soft">
                    <input type="checkbox" checked={sam3Ack} onChange={(e) => { setSam3Ack(e.target.checked); void api.setLicence('sam3', e.target.checked).catch(() => setSam3Ack(!e.target.checked)); }} className="mt-0.5 size-4 accent-[var(--color-signal)]" aria-label="I have read the SAM 3 licence" />
                    <span>I have read the <a className="underline underline-offset-2" href="https://github.com/facebookresearch/sam3/blob/main/LICENSE" target="_blank" rel="noreferrer">SAM License</a> and accept its conditions (commercial use is allowed with conditions).</span>
                  </label>
                  <Button size="sm" busy={finding} disabled={!words.trim() || !sam3Ack} onClick={() => { setFinding(true); void p.onSelectText(words).finally(() => setFinding(false)); }}>Find in this frame</Button>
                  <p className="text-xs text-ink-faint">SAM 3 finds every match for your words. Its download is <strong className="font-medium text-ink-soft">gated</strong>: ask for access to <span className="font-mono">facebook/sam3</span> on Hugging Face, then save your token under Models, Hugging Face access. The <span className="font-mono">sam3</span> package downloads the model the first time (Python 3.12+, PyTorch 2.7+).</p>
                </div>
              ) : p.select.method === 'wand' ? (
                <Slider label="Colour tolerance" value={p.select.tolerance} min={0.01} max={0.5} step={0.01} onChange={p.onSelectTolerance} format={(v) => v.toFixed(2)} hint="How different a colour may be and still count as the same area." />
              ) : samReady ? (
                <p className="text-xs text-ink-faint">The AI finds the whole object under your click. Shift-click or right-click what is not part of it.</p>
              ) : (
                <p className="text-xs text-amber">SAM 2 is not downloaded. Open Models, Optional models, and download Meta SAM 2.1 (small), then install its Python package as described there.</p>
              )}
              {p.select.method !== 'sam3' && (
                <>
                  <p className="text-xs text-ink-faint">Click the subject. Shift-click or right-click marks what is <em>not</em> the subject. {p.select.count} click{p.select.count === 1 ? '' : 's'} so far.</p>
                  <Button size="sm" disabled={p.select.count === 0} onClick={p.onSelectClear}>Clear the clicks</Button>
                </>
              )}
            </div>
          )}
          {p.tool === 'eyedropper' && <p className="text-xs text-ink-faint">Click the screen in the picture to use that exact colour.</p>}
          <Slider label="Red tint over the picture" value={p.opacity} min={0.1} max={1} step={0.05} onChange={p.onOpacity} format={(v) => `${Math.round(v * 100)}%`} />
          <div className="flex flex-wrap gap-1">
            <IconButton label="Undo paint" disabled={!p.painterState.canUndo} onClick={() => p.painter.current?.undo()} className="!size-8"><Undo2 className="size-4" /></IconButton>
            <IconButton label="Redo paint" disabled={!p.painterState.canRedo} onClick={() => p.painter.current?.redo()} className="!size-8"><Redo2 className="size-4" /></IconButton>
            <IconButton label="Invert the painting" onClick={() => p.painter.current?.invert()} className="!size-8"><FlipHorizontal2 className="size-4" /></IconButton>
            <IconButton label="Clear the painting" onClick={() => p.painter.current?.clear()} className="!size-8"><Trash2 className="size-4" /></IconButton>
          </div>
        </>
      )}

      <fieldset className="space-y-3 rounded-md border border-line p-3">
        <legend className="px-1 text-xs font-semibold text-ink-soft">First guess from the screen colour</legend>
        <Segmented
          label="Screen colour"
          value={screenMode}
          onChange={(v) => v !== 'picked' && p.onKey({ screen: v })}
          options={[{ value: 'green', label: 'Green' }, { value: 'blue', label: 'Blue' }, { value: 'picked', label: picked ? 'Picked' : 'Pick…' }]}
        />
        {picked && typeof p.keyParams.screen === 'object' && (
          <p className="flex items-center gap-2 text-xs text-ink-soft">
            <span className="inline-block size-4 rounded border border-line-strong" style={{ background: `rgb(${p.keyParams.screen.r},${p.keyParams.screen.g},${p.keyParams.screen.b})` }} aria-hidden />
            rgb({p.keyParams.screen.r}, {p.keyParams.screen.g}, {p.keyParams.screen.b})
          </p>
        )}
        {!picked && <p className="text-xs text-ink-faint">Use the eyedropper in the paint tools to pick a screen colour that is not plain green or blue.</p>}
        <Slider label="Tolerance" value={p.keyParams.tolerance} min={0} max={0.6} step={0.01} onChange={(v) => p.onKey({ tolerance: v })} format={(v) => v.toFixed(2)} hint="How far from the screen colour still counts as screen." />
        <Slider label="Edge softness" value={p.keyParams.softness} min={0} max={0.4} step={0.01} onChange={(v) => p.onKey({ softness: v })} format={(v) => v.toFixed(2)} />
        <Slider label="Clean-up" value={p.keyParams.cleanup} min={0} max={12} step={1} onChange={(v) => p.onKey({ cleanup: v })} format={(v) => `${v} px`} hint="Removes specks and closes pin-holes." />
        <Toggle label="Fill holes" checked={p.keyParams.fillHoles} onChange={(v) => p.onKey({ fillHoles: v })} hint="Anything enclosed by the subject becomes subject." />
        <Toggle label="Keep the largest region only" checked={p.keyParams.keepLargest} onChange={(v) => p.onKey({ keepLargest: v })} hint="Drops rigs and stands. Turn off for several subjects." />
        <div className="flex flex-wrap gap-2">
          <Button size="sm" busy={busy === 'preview'} onClick={previewKey}>Show on frame</Button>
          <Button size="sm" busy={busy === 'first'} onClick={keyFirst}>Use as first-frame hint</Button>
          <Button size="sm" busy={busy === 'video'} onClick={keyVideo}>Make hint video (all frames)</Button>
        </div>
        {note && <p role="status" className="text-xs text-ink-soft">{note}</p>}
      </fieldset>

      <fieldset className="space-y-3 rounded-md border border-line p-3">
        <legend className="px-1 text-xs font-semibold text-ink-soft">First guess from depth</legend>
        {p.depthRun ? (
          <>
            <p className="text-xs text-ink-faint">The subject is whatever lies in a band of the depth pass (frames {p.depthRun.startFrame + 1} to {p.depthRun.startFrame + p.depthRun.totalFrames}). Good when the subject is clearly nearer than what is behind it.</p>
            <Slider label="From (farthest kept)" value={depth.min} min={0} max={0.98} step={0.01} onChange={(v) => setDepth((d) => ({ ...d, min: Math.min(v, d.max - 0.02) }))} format={(v) => `${Math.round(v * 100)}%`} hint="100% is the nearest point in the clip, 0% the farthest." />
            <Slider label="To (nearest kept)" value={depth.max} min={0.02} max={1} step={0.01} onChange={(v) => setDepth((d) => ({ ...d, max: Math.max(v, d.min + 0.02) }))} format={(v) => `${Math.round(v * 100)}%`} />
            <Slider label="Edge softness" value={depth.soften} min={0} max={0.3} step={0.01} onChange={(v) => setDepth((d) => ({ ...d, soften: v }))} format={(v) => v.toFixed(2)} />
            <Slider label="Clean-up" value={depth.cleanup} min={0} max={12} step={1} onChange={(v) => setDepth((d) => ({ ...d, cleanup: v }))} format={(v) => `${v} px`} />
            <Toggle label="Keep the largest region only" checked={depth.keepLargest} onChange={(v) => setDepth((d) => ({ ...d, keepLargest: v }))} />
            <div className="flex flex-wrap gap-2">
              <Button size="sm" busy={busy === 'dpreview'} onClick={previewDepth}>Show on frame</Button>
              <Button size="sm" busy={busy === 'dfirst_frame'} onClick={() => applyDepth('first_frame')}>Use as first-frame hint</Button>
              <Button size="sm" busy={busy === 'dvideo'} onClick={() => applyDepth('video')}>Make hint video</Button>
            </div>
            {depthNote && <p role="status" className="text-xs text-ink-soft">{depthNote}</p>}
          </>
        ) : (
          <p className="text-xs text-ink-faint">Make the Depth pass for this clip (Passes) and it can be sliced into a hint here.</p>
        )}
      </fieldset>

      {p.open && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="primary" busy={busy === 'save'} disabled={!p.painterState.painted} onClick={savePainting}>Save painting as first-frame hint</Button>
          {firstHint && <Button size="sm" busy={busy === 'edit'} onClick={editCurrent}>Edit the current hint</Button>}
        </div>
      )}

      <fieldset className="space-y-2 rounded-md border border-line p-3">
        <legend className="px-1 text-xs font-semibold text-ink-soft">Keyframes (paint a few frames)</legend>
        <p className="text-xs text-ink-faint">Paint the subject on a frame, add it as a keyframe, move on and paint another. The motion of the picture carries the hint between them. Add a keyframe where it drifts (about every 20 frames for fast motion).</p>
        <Toggle label="Paint on any frame" checked={p.anywhere} onChange={(v) => { p.onAnywhere(v); if (v && !p.open) p.onOpen(true); }} hint="Keeps the painter visible away from the hint frame." />
        <div className="flex flex-wrap gap-2">
          <Button size="sm" busy={busy === 'kf'} disabled={!p.open || !p.painterState.painted} onClick={addKeyframe}>Add as keyframe (frame {p.frame + 1})</Button>
          <Button size="sm" variant="primary" busy={busy === 'carry'} disabled={kfs.length === 0} onClick={carry}>Carry across the clip ({kfs.length})</Button>
        </div>
        {kfs.length > 0 && (
          <ul className="flex flex-wrap gap-1.5" aria-label="Keyframes">
            {kfs.map((f) => (
              <li key={f} className="flex items-center gap-1 rounded-md border border-line px-1.5 py-0.5 text-xs">
                <button className="font-mono hover:text-signal" onClick={() => editKeyframe(f)} title="Go to this keyframe and load it into the painter">{f + 1}</button>
                <button aria-label={`Remove the keyframe at frame ${f + 1}`} className="text-ink-faint hover:text-danger" onClick={() => removeKeyframe(f)}>×</button>
              </li>
            ))}
          </ul>
        )}
      </fieldset>

      <fieldset className="space-y-2 rounded-md border border-line p-3">
        <legend className="px-1 text-xs font-semibold text-ink-soft">Use a render as the hint</legend>
        <p className="text-xs text-ink-faint">Iterate: take the matte of a finished render, fix it with the matte tools, and use it to steer the next render.</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" busy={busy === 'take'} disabled={!alphaAvailable} onClick={() => takeToHint('raw')}>Use shown take</Button>
          <Button size="sm" busy={busy === 'take'} disabled={!refinedAvailable} onClick={() => takeToHint('refined')}>Use its refined matte</Button>
        </div>
        {!alphaAvailable && <p className="text-xs text-ink-faint">Render with the Alpha matte output (video) first.</p>}
        {videoHint && <p className="truncate text-xs text-ink-soft">Current hint video: {videoHint.fileName}</p>}
      </fieldset>
    </div>
  );
}
