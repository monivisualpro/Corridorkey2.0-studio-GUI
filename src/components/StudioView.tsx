import { ResizeHandle, usePanelWidth } from './ResizeHandle';
import { ModelBar } from './ModelBar';
import type { AppConfig, ClipInfo, GarbagePolygon, HintAsset, HintKeyParams, PassRun, Job, JobParams, OutputKind, Preflight, Preset, Project, RefineParams } from '@shared/types';
import { AlertTriangle, ArrowLeftRight, ChevronDown, Film, FlaskConical, FolderOpen, Layers, Play, Redo2, Trash2, Undo2, Upload, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiFailure, clipUploadUrl, frameUploadUrl, hintUploadUrl, uploadFile } from '../lib/api';
import { formatBytes, formatDuration } from '../lib/format';
import { useLocalState } from '../lib/hooks';
import { GarbageEditor, type Drawing } from './GarbageEditor';
import { PresetMenu } from './PresetMenu';
import { DEFAULT_REFINE, RefinePanel, refineIsIdentity } from './RefinePanel';
import { extOf, SEQUENCE_EXT, SequenceDialog, type SequenceChoice } from './SequenceDialog';
import { Timeline, type FrameRange, type RenderedBar } from './Timeline';
import type { Tab } from './TopBar';
import { Badge, Button, EmptyState, Field, IconButton, Notice, ProgressBar, Segmented, Select, Slider, Toggle, useToast } from './ui';
import { PassesPanel, PASS_INFO } from './PassesPanel';
import { BackdropDialog } from './BackdropDialog';
import { RelightDialog } from './RelightDialog';
import { HintMatePanel, DEFAULT_HINT_KEY, type PainterState } from './HintMatePanel';
import { HintPainter, type HintPainterHandle, type HintTool } from './HintPainter';
import { ScopesDialog } from './ScopesDialog';
import { DEFAULT_DISPLAY, Viewer, type CompareMode, type DisplaySettings, type Layer, type SliderDirection } from './Viewer';

type Draft = Omit<JobParams, 'hintAssetId' | 'autoRefine'>;

const DEFAULT_DRAFT: Draft = {
  hintMode: 'none',
  hintQuality: 0.95,
  carryHint: true,
  carryHintQuality: 0.95,
  autoHann: true,
  hannChunk: 80,
  hannStride: 40,
  lowVram: false,
  despillStrength: 0.5,
  linearBrightness: 1,
  linearContrast: 1,
  outputs: ['alpha', 'fg', 'checker', 'cutout'],
  outputFormat: 'video',
  exrDtype: 'half',
  cutoutLinear: false,
  keepAudio: true,
  pixFmt: 'yuv444p10le',
  crf: 12,
  numFrames: -1,
  screenColor: 'green',
};

const OUTPUT_LABELS: Record<OutputKind, { label: string; hint: string }> = {
  alpha: { label: 'Alpha matte', hint: 'Black and white matte' },
  fg: { label: 'Foreground', hint: 'Raw predicted colour' },
  checker: { label: 'Checker preview', hint: 'Over a checkerboard, despilled' },
  cutout: { label: 'Cutout (RGBA)', hint: 'Straight colour plus alpha, despilled' },
};
const KIND_NAME: Record<string, string> = { alpha: 'Alpha', fg: 'Foreground', checker: 'Checker', cutout: 'Cutout' };

/** READY / QUEUED / RENDERING / DONE / FAILED chip for a clip card, from its newest job. */
function clipStatus(clip: ClipInfo, jobs: Job[]): { label: string; tone: 'neutral' | 'ok' | 'bad' | 'info' | 'warn'; detail?: string } {
  const mine = jobs.filter((j) => j.clipId === clip.id);
  const active = mine.find((j) => j.status === 'processing' || j.status === 'queued');
  if (active) return active.status === 'queued' ? { label: 'QUEUED', tone: 'neutral' } : { label: `RENDERING ${active.progress}%`, tone: 'info' };
  if (mine[0]?.status === 'failed') return { label: 'FAILED', tone: 'bad' };
  const done = mine.find((j) => j.status === 'completed');
  if (done) return { label: 'DONE', tone: 'ok', detail: done.totalFrames < clip.frames ? `${done.totalFrames} of ${clip.frames} frames` : undefined };
  return { label: 'READY', tone: 'neutral' };
}

const VIDEO_EXT = /\.(mp4|mov|mkv|webm|avi|m4v|mxf|mpg|mpeg|mts|m2ts|wmv)$/i;

interface UploadItem {
  id: number;
  name: string;
  progress: number;
  abort: AbortController;
}

interface Props {
  /** The project shown. The parent remounts the Studio when it changes. */
  project: Project;
  /** False while another tab is showing: the Studio stays mounted (nothing is lost) but ignores keyboard shortcuts. */
  active: boolean;
  /** Lets the parent save pending edits before the project is switched. */
  registerFlush: (fn: (() => Promise<void>) | null) => void;
  clips: ClipInfo[];
  jobs: Job[];
  preflight: Preflight | null;
  config: AppConfig | null;
  focus: { clipId?: string; jobId?: string } | null;
  onClipsChanged: () => void;
  onJobsChanged: () => void;
  goTo: (t: Tab) => void;
}

export function StudioView({ project, active, registerFlush, clips, jobs, preflight, config, focus, onClipsChanged, onJobsChanged, goTo }: Props) {
  const toast = useToast();
  const [selectedId, setSelectedId] = useState<string | null>(project.selectedClipId ?? null);
  // Settings live in the project (saved on the server). Older versions kept them in the browser, so those are the fallback.
  const legacy = <T,>(key: string, fallback: T): T => {
    try {
      const raw = localStorage.getItem(key);
      return raw ? (JSON.parse(raw) as T) : fallback;
    } catch {
      return fallback;
    }
  };
  const [draft, setDraftRaw] = useState<Draft>(() => ({ ...DEFAULT_DRAFT, ...((project.settings?.draft as Partial<Draft> | undefined) ?? legacy<Partial<Draft>>('ck.draft.v2', {})) }));
  const [refine, setRefine] = useState<RefineParams>(() => ({ ...DEFAULT_REFINE, ...((project.settings?.refine as Partial<RefineParams> | undefined) ?? legacy<Partial<RefineParams>>('ck.refine.v1', {})) }));
  const [autoRefine, setAutoRefine] = useState<boolean>(() => project.settings?.autoRefine ?? legacy<boolean>('ck.autorefine.v1', false));
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const [dragging, setDragging] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<'full' | 'quick' | null>(null);
  const [serverIssues, setServerIssues] = useState<string | null>(null);
  const [sampleBusy, setSampleBusy] = useState(false);
  const [seqFiles, setSeqFiles] = useState<{ files: File[]; name: string } | null>(null);
  // comparison
  const [mode, setMode] = useState<CompareMode>('slider');
  const [direction, setDirection] = useState<SliderDirection>('vertical');
  const [aId, setAId] = useState<string | null>(null);
  const [bId, setBId] = useState<string | null>(null);
  const [overlayShow, setOverlayShow] = useState<'subject' | 'background'>('background');
  const [overlayOpacity, setOverlayOpacity] = useState(0.6);
  // playhead + drawing
  const [frame, setFrame] = useState(0);
  const [drawing, setDrawing] = useState<Drawing | null>(null);
  const [rangeByClip, setRangeByClip] = useState<Record<string, FrameRange | null>>(() => project.settings?.ranges ?? {});
  const [seek, setSeek] = useState<{ frame: number; token: number }>({ frame: 0, token: 0 });
  const seekToken = useRef(0);
  // hint mate (painting a hint on the frame)
  const [hintOpen, setHintOpen] = useState(false);
  const [hintTool, setHintTool] = useState<HintTool>('brush');
  const [hintSize, setHintSize] = useState(48);
  const [hintSoft, setHintSoft] = useState(0.25);
  const [hintOpacity, setHintOpacity] = useState(0.6);
  const [hintKey, setHintKey] = useState<HintKeyParams>(DEFAULT_HINT_KEY);
  const [painterState, setPainterState] = useState<PainterState>({ canUndo: false, canRedo: false, painted: false });
  const painterRef = useRef<HintPainterHandle>(null);
  const [paintAnywhere, setPaintAnywhere] = useState(false);
  const [selMethod, setSelMethod] = useState<'wand' | 'sam2' | 'sam3'>('wand');
  const [selTol, setSelTol] = useState(0.1);
  const [selPoints, setSelPoints] = useState<{ x: number; y: number; positive: boolean }[]>([]);
  // compositing passes
  const [passRuns, setPassRuns] = useState<PassRun[]>([]);
  const left = usePanelWidth('ck-left-width', 256, 200, 480);
  const right = usePanelWidth('ck-right-width', 320, 280, 640);
  const [setup, setSetup] = useState<'key' | 'maps' | 'depth'>('key');
  const [depthColour, setDepthColour] = useState(true);
  const [relightRun, setRelightRun] = useState<PassRun | null>(null);
  const [backdropOpen, setBackdropOpen] = useState(false);
  const [scopesOpen, setScopesOpen] = useState(false);
  const [displayOpen, setDisplayOpen] = useState(false);
  const [display, setDisplay] = useLocalState<DisplaySettings>('ck.display', DEFAULT_DISPLAY);
  const loadPasses = useCallback(async () => {
    if (!selectedId) return setPassRuns([]);
    try {
      setPassRuns((await api.passes(selectedId)).runs);
    } catch {
      /* the panel simply shows no runs */
    }
  }, [selectedId]);
  const passesActive = passRuns.some((r) => r.status === 'queued' || r.status === 'processing');
  useEffect(() => {
    void loadPasses();
  }, [loadPasses]);
  useEffect(() => {
    if (!passesActive) return;
    const t = setInterval(() => void loadPasses(), 1500);
    return () => clearInterval(t);
  }, [passesActive, loadPasses]);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const uploadSeq = useRef(0);

  const d: Draft = { ...DEFAULT_DRAFT, ...draft };
  const setDraft = (patch: Partial<Draft>) => setDraftRaw({ ...DEFAULT_DRAFT, ...draft, ...patch });
  const refineParams: RefineParams = { ...DEFAULT_REFINE, ...refine };
  const patchRefine = (patch: Partial<RefineParams>) => setRefine({ ...refineParams, ...patch });

  useEffect(() => {
    if (focus?.clipId && clips.some((c) => c.id === focus.clipId)) {
      setSelectedId(focus.clipId);
      setJobId(focus.jobId ?? null);
    }
  }, [focus, clips]);
  useEffect(() => {
    if (clips.length > 0 && (!selectedId || !clips.some((c) => c.id === selectedId))) setSelectedId(clips[0].id);
  }, [clips, selectedId]);

  const clip = clips.find((c) => c.id === selectedId) ?? null;
  const clipJobs = useMemo(() => jobs.filter((j) => j.clipId === clip?.id), [jobs, clip?.id]);
  const doneJobs = clipJobs.filter((j) => j.status === 'completed');
  const activeJob = clipJobs.find((j) => j.status === 'processing' || j.status === 'queued');
  const shownJob = doneJobs.find((j) => j.id === jobId) ?? doneJobs[0] ?? null;
  const range = clip ? (rangeByClip[clip.id] ?? null) : null;
  const setRange = useCallback((r: FrameRange | null) => setRangeByClip((m) => (clip ? { ...m, [clip.id]: r } : m)), [clip]);
  const seekTo = useCallback((f: number) => setSeek({ frame: f, token: ++seekToken.current }), []);
  // Takes: completed renders of this clip, oldest first, lettered like the official Workbench (Take A, Take B ...)
  const takes = useMemo(() => [...doneJobs].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map((job, i) => ({ job, letter: i < 26 ? String.fromCharCode(65 + i) : String(i + 1) })), [doneJobs]);
  const rendered: RenderedBar[] = useMemo(
    () => clipJobs.filter((j) => j.status === 'completed' || j.status === 'processing').map((j) => ({ id: j.id, label: j.name, start: j.startFrame ?? 0, end: (j.startFrame ?? 0) + Math.max(1, j.totalFrames) - 1 })),
    [clipJobs],
  );

  // Garbage shapes belong to one clip's framing: start fresh when the clip changes.
  const lastClip = useRef<string | null>(null);
  useEffect(() => {
    if (lastClip.current !== null && lastClip.current !== selectedId) {
      setDrawing(null);
      setHintOpen(false);
      setSelPoints([]);
      setPaintAnywhere(false);
      setAId(null);
      setBId(null);
      if (refineParams.garbage.length) patchRefine({ garbage: [] });
    }
    lastClip.current = selectedId;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);
  useEffect(() => setBId(null), [shownJob?.id]);

  // ---------------------------------------------------------------- layers
  const sourceUrl = clip && clip.proxy === 'ready' ? `/media/clips/${clip.id}/proxy.mp4?v=${clip.sizeBytes}-${clip.frames}` : null;
  const layers: Layer[] = useMemo(() => {
    const out: Layer[] = [];
    if (sourceUrl) out.push({ id: 'source', label: 'Source', url: sourceUrl });
    const ordered = shownJob ? [shownJob, ...doneJobs.filter((j) => j.id !== shownJob.id)] : doneJobs;
    for (const j of ordered) {
      const suffix = ordered.length > 1 ? ` · ${j.name}` : '';
      for (const o of j.outputs) {
        if (o.previewUrl && o.kind !== 'other') out.push({ id: `${j.id}:${o.kind}`, label: `${KIND_NAME[o.kind]}${suffix}`, url: `${o.previewUrl}?v=${j.finishedAt ?? ''}`, transparent: o.kind === 'cutout', offset: j.startFrame ?? 0, frames: j.totalFrames });
      }
      if (j.refine?.status === 'completed') {
        for (const o of j.refine.outputs) {
          if (o.previewUrl) out.push({ id: `${j.id}:r:${o.kind}`, label: `${KIND_NAME[o.kind]} (refined)${suffix}`, url: `${o.previewUrl}?v=${j.refine.finishedAt ?? ''}`, transparent: o.kind === 'cutout', offset: j.startFrame ?? 0, frames: j.totalFrames });
        }
      }
    }
    const hintVideo = clip?.hints.find((h) => h.kind === 'video');
    if (clip && hintVideo) out.push({ id: 'hint', label: 'Hint video', url: `/media/clips/${clip.id}/hints/${hintVideo.id}/view`, offset: 0, frames: clip.frames });
    // each pass comes from the newest finished run that made it
    const seen = new Set<string>();
    for (const run of passRuns.filter((r) => r.status === 'completed')) {
      for (const o of run.outputs) {
        if (o.previewUrl && !seen.has(o.kind) && seen.add(o.kind)) out.push({ id: `pass-${o.kind}`, label: PASS_INFO[o.kind].label, url: `${o.previewUrl}?v=${run.finishedAt ?? ''}`, offset: run.startFrame, frames: run.totalFrames, colormap: o.kind === 'depth' && depthColour ? 'turbo' : undefined });
      }
    }
    return out;
  }, [sourceUrl, shownJob, doneJobs, clip, passRuns, depthColour]);

  const resultLayers = layers.filter((l) => l.id !== 'source');
  const defaultB = resultLayers.find((l) => l.id === `${shownJob?.id}:alpha`) ?? resultLayers[0] ?? null;
  const layerA = layers.find((l) => l.id === aId) ?? layers.find((l) => l.id === 'source') ?? null;
  const layerB = layers.find((l) => l.id === bId) ?? defaultB;
  const comparable = resultLayers.length > 0 && !!layerA && !!layerB;
  const effectiveMode: CompareMode = comparable ? mode : 'a';
  const viewerFrames = clip?.frames ?? 1;

  // ---------------------------------------------------------------- import
  const uploadSequence = useCallback(
    async (c: SequenceChoice) => {
      const id = ++uploadSeq.current;
      const abort = new AbortController();
      setUploads((u) => [...u, { id, name: `${c.name} (${c.files.length} frames)`, progress: 0, abort }]);
      let begun: string | null = null;
      try {
        const { clip: made } = await api.beginSequence(c.name, c.fps, c.linear, project.id);
        begun = made.id;
        const queue = c.files.map((file, index) => ({ file, index }));
        let done = 0;
        const worker = async () => {
          for (;;) {
            if (abort.signal.aborted) throw new ApiFailure('Upload cancelled.', 0);
            const next = queue.shift();
            if (!next) return;
            await uploadFile(frameUploadUrl(made.id, next.index, next.file.name), next.file, () => undefined, abort.signal);
            done++;
            setUploads((u) => u.map((x) => (x.id === id ? { ...x, progress: done / c.files.length } : x)));
          }
        };
        await Promise.all(Array.from({ length: 4 }, worker));
        const { clip: fin } = await api.finalizeSequence(made.id);
        setSelectedId(fin.id);
        onClipsChanged();
        toast.success(`Imported ${c.files.length} frames as "${fin.name}".`);
      } catch (e) {
        if (begun) void api.deleteClip(begun).catch(() => undefined);
        if ((e as Error).message !== 'Upload cancelled.') toast.error(`${c.name}: ${(e as Error).message}`);
      } finally {
        setUploads((u) => u.filter((x) => x.id !== id));
      }
    },
    [onClipsChanged, toast, project.id],
  );

  const importFiles = useCallback(
    async (files: FileList | File[], folderName?: string) => {
      const list = [...files];
      const videos = list.filter((f) => VIDEO_EXT.test(f.name));
      const images = list.filter((f) => SEQUENCE_EXT.includes(extOf(f.name)));
      const other = list.length - videos.length - images.length;
      if (other > 0) toast.error(`Skipped ${other} file${other === 1 ? '' : 's'} that are not video or EXR/PNG/JPEG images.`);
      if (images.length === 1) toast.error('One image is not a sequence. Choose all the frames at once.');
      if (images.length >= 2) {
        const base = folderName ?? images.slice().sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))[0].name.replace(/[._-]?\d+\.[^.]+$/, '').replace(/\.[^.]+$/, '');
        setSeqFiles({ files: images, name: base || 'sequence' });
      }
      for (const file of videos) {
        const id = ++uploadSeq.current;
        const abort = new AbortController();
        setUploads((u) => [...u, { id, name: file.name, progress: 0, abort }]);
        try {
          const { clip: added } = await uploadFile<{ clip: ClipInfo }>(clipUploadUrl(file.name, project.id), file, (p) => setUploads((u) => u.map((x) => (x.id === id ? { ...x, progress: p } : x))), abort.signal);
          setUploads((u) => u.filter((x) => x.id !== id));
          setSelectedId(added.id);
          onClipsChanged();
          toast.success(`Imported ${file.name}`);
        } catch (e) {
          setUploads((u) => u.filter((x) => x.id !== id));
          if ((e as Error).message !== 'Upload cancelled.') toast.error(`${file.name}: ${(e as Error).message}`);
        }
      }
    },
    [onClipsChanged, toast, project.id],
  );

  const importSample = async () => {
    setSampleBusy(true);
    try {
      const { clip: c } = await api.importSample(project.id);
      setSelectedId(c.id);
      onClipsChanged();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSampleBusy(false);
    }
  };

  const removeClip = async (c: ClipInfo) => {
    if (!window.confirm(`Remove "${c.name}" from the library? Rendered results are kept.`)) return;
    try {
      await api.deleteClip(c.id);
      onClipsChanged();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  // ------------------------------------------------------------ hint mate
  const hintFrame = range?.start ?? 0;
  const pickScreen = async (x: number, y: number) => {
    if (!clip) return;
    try {
      const c = await api.hintSample(clip.id, hintFrame, x, y);
      setHintKey((k) => ({ ...k, screen: c }));
      setHintTool('brush');
      toast.success(`Screen colour set to rgb(${c.r}, ${c.g}, ${c.b}).`);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const runText = async (text: string) => {
    if (!clip) return;
    try {
      const r = await api.hintSelect(clip.id, paintAnywhere ? frame : hintFrame, 'sam3', [], selTol, text);
      if (r.url) await painterRef.current?.loadImage(r.url, 'replace');
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const runSelect = async (points: { x: number; y: number; positive: boolean }[], method: 'wand' | 'sam2' | 'sam3' = selMethod, tol = selTol) => {
    if (!clip || method === 'sam3') return;
    if (!points.some((p) => p.positive)) {
      painterRef.current?.clear();
      return;
    }
    try {
      const r = await api.hintSelect(clip.id, paintAnywhere ? frame : hintFrame, method, points.map((p) => ({ x: p.x, y: p.y, label: p.positive ? 1 : 0 })), tol);
      if (r.url) await painterRef.current?.loadImage(r.url, 'replace');
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const selectClick = (x: number, y: number, positive: boolean) => {
    const next = [...selPoints, { x, y, positive }];
    setSelPoints(next);
    void runSelect(next);
  };
  useEffect(() => {
    if (!hintOpen) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(t.tagName)) return;
      if (e.key === '[') setHintSize((v) => Math.max(2, v - (v > 40 ? 10 : 4)));
      if (e.key === ']') setHintSize((v) => Math.min(300, v + (v >= 40 ? 10 : 4)));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [hintOpen]);

  // ----------------------------------------------------------------- hints
  const hintKind: HintAsset['kind'] | null = d.hintMode === 'first_frame' ? 'first_frame' : d.hintMode === 'video' ? 'video' : null;
  const hintAsset = clip && hintKind ? clip.hints.find((h) => h.kind === hintKind) : undefined;
  const [hintProgress, setHintProgress] = useState<number | null>(null);
  const uploadHint = async (file: File) => {
    if (!clip || !hintKind) return;
    setHintProgress(0);
    try {
      await uploadFile(hintUploadUrl(clip.id, hintKind, file.name), file, setHintProgress);
      onClipsChanged();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setHintProgress(null);
    }
  };
  const removeHint = async (h: HintAsset) => {
    if (!clip) return;
    try {
      await api.deleteHint(clip.id, h.id);
      onClipsChanged();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  // ------------------------------------------------------- batch + presets
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const togglePick = (id: string) =>
    setPicked((p) => {
      const n = new Set(p);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const pickedClips = clips.filter((c) => picked.has(c.id));

  const applyPreset = (pr: Preset) => {
    setDraftRaw({ ...DEFAULT_DRAFT, ...d, ...pr.draft, hintMode: d.hintMode });
    setRefine(pr.refine ? { ...refineParams, ...pr.refine } : { ...DEFAULT_REFINE, garbage: refineParams.garbage });
    setAutoRefine(!!pr.autoRefine);
    toast.success(`Applied "${pr.name}".`);
  };
  const saveCurrentAsPreset = async (name: string) => (await api.savePreset({ name, draft: d, refine: refineParams, autoRefine })).preset;

  // ---------------------------------------------------------------- render
  const blockers = preflight && !preflight.ready ? preflight.issues : [];
  const hintMissing = d.hintMode !== 'none' && !hintAsset;
  const noOutputs = d.outputs.length === 0;
  const isSeq = clip?.kind === 'sequence';
  const blueBlocked = d.screenColor === 'blue' && (d.outputFormat === 'exr' || isSeq);
  const autoNeedsAlpha = autoRefine && !refineIsIdentity(refineParams) && (!d.outputs.includes('alpha') || d.outputFormat === 'exr');
  const cannotRender = !clip || blockers.length > 0 || hintMissing || noOutputs || !!activeJob || blueBlocked || autoNeedsAlpha;
  const reason = !clip
    ? 'Import a clip first.'
    : blockers.length
      ? 'Fix the engine setup problems above first.'
      : hintMissing
        ? 'Upload a hint file or switch the hint mode to "No hint".'
        : noOutputs
          ? 'Choose at least one output.'
          : blueBlocked
            ? 'Blue-screen mode needs a video clip and video output. Switch back to Green or change the file type.'
            : autoNeedsAlpha
              ? 'Automatic matte tools need the Alpha matte output and video file type.'
              : activeJob
                ? 'This clip is already rendering.'
                : '';

  const startRender = async (quick: boolean) => {
    if (!clip) return;
    setSubmitting(quick ? 'quick' : 'full');
    setServerIssues(null);
    try {
      const params = {
        ...d,
        hintAssetId: hintAsset?.id,
        numFrames: quick ? 24 : d.numFrames,
        ...(range ? { rangeStart: range.start, rangeEnd: range.end } : {}),
        autoRefine: autoRefine && !refineIsIdentity(refineParams) ? refineParams : null,
      };
      await api.createJob(clip.id, quick ? `${clip.name} (test)` : clip.name, params);
      toast.success(quick ? `Test render queued (24 frames${range ? ` from frame ${range.start + 1}` : ''}).` : range ? `Render queued: frames ${range.start + 1} to ${range.end + 1}.` : 'Render queued.');
      onJobsChanged();
    } catch (e) {
      const f = e as ApiFailure;
      setServerIssues(f.issues?.map((i) => i.message).join(' ') ?? f.message);
      toast.error(f.message);
    } finally {
      setSubmitting(null);
    }
  };

  const renderBatch = async () => {
    setBatchBusy(true);
    let queued = 0;
    const skipped: string[] = [];
    const done = new Set<string>();
    for (const c of pickedClips) {
      if (jobs.some((j) => j.clipId === c.id && (j.status === 'processing' || j.status === 'queued'))) {
        skipped.push(`${c.name}: already rendering`);
        continue;
      }
      const hint = hintKind ? c.hints.find((h) => h.kind === hintKind) : undefined;
      if (d.hintMode !== 'none' && !hint) {
        skipped.push(`${c.name}: no ${d.hintMode === 'video' ? 'hint video' : 'first-frame matte'} uploaded`);
        continue;
      }
      try {
        await api.createJob(c.id, c.name, { ...d, hintAssetId: hint?.id, autoRefine: autoRefine && !refineIsIdentity(refineParams) ? refineParams : null });
        queued++;
        done.add(c.id);
      } catch (e) {
        skipped.push(`${c.name}: ${(e as Error).message}`);
      }
    }
    setBatchBusy(false);
    setPicked((p) => new Set([...p].filter((id) => !done.has(id))));
    if (queued) toast.success(`Queued ${queued} clip${queued === 1 ? '' : 's'}. They render one after another.`);
    if (skipped.length) toast.error(`Skipped ${skipped.length}: ${skipped.slice(0, 3).join('; ')}${skipped.length > 3 ? '…' : ''}`);
    onJobsChanged();
  };

  const toggleOutput = (o: OutputKind) => setDraft({ outputs: d.outputs.includes(o) ? d.outputs.filter((x) => x !== o) : [...d.outputs, o] });
  const vramNote = config?.lowVramMode ? 'Low VRAM is on by default in Setup.' : undefined;

  // ------------------------------------------------- auto-save into the project
  const settingsJson = JSON.stringify({ draft: d, refine: refineParams, autoRefine, ranges: rangeByClip });
  const lastSaved = useRef('');
  const latest = useRef({ body: {} as unknown, key: '' });
  {
    const body = { settings: JSON.parse(settingsJson) as unknown, selectedClipId: selectedId };
    latest.current = { body, key: JSON.stringify(body) };
  }
  const flush = useCallback(async () => {
    const { body, key } = latest.current;
    if (key === lastSaved.current) return;
    lastSaved.current = key;
    await api.patchProject(project.id, body as { settings?: unknown; selectedClipId?: string | null }).catch(() => undefined);
  }, [project.id]);
  useEffect(() => {
    const t = setTimeout(() => void flush(), 800);
    return () => clearTimeout(t);
  }, [settingsJson, selectedId, flush]);
  // Save anything still pending when this project is left, and let the parent do the same before switching.
  useEffect(() => {
    registerFlush(flush);
    return () => {
      registerFlush(null);
      void flush();
    };
  }, [flush, registerFlush]);

  // ---------------------------------------------------------- undo / redo
  const snapshot = JSON.stringify({ draft: d, refine: refineParams, auto: autoRefine });
  const hist = useRef<{ stack: string[]; i: number }>({ stack: [snapshot], i: 0 });
  const [, bump] = useState(0);
  useEffect(() => {
    const t = setTimeout(() => {
      const h = hist.current;
      if (h.stack[h.i] === snapshot) return;
      h.stack = [...h.stack.slice(0, h.i + 1), snapshot].slice(-60);
      h.i = h.stack.length - 1;
      bump((n) => n + 1);
    }, 600);
    return () => clearTimeout(t);
  }, [snapshot]);
  const restore = (i: number) => {
    const h = hist.current;
    if (i < 0 || i >= h.stack.length) return;
    const v = JSON.parse(h.stack[i]) as { draft: Draft; refine: RefineParams; auto: boolean };
    h.i = i;
    setDraftRaw(v.draft);
    setRefine(v.refine);
    setAutoRefine(v.auto);
    bump((n) => n + 1);
  };
  const canUndo = hist.current.i > 0;
  const canRedo = hist.current.i < hist.current.stack.length - 1;

  // I / O set the render range at the playhead; Ctrl+Z / Ctrl+Y undo and redo render settings.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      const typing = t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || (t.tagName === 'INPUT' && !['range', 'checkbox', 'radio'].includes((t as HTMLInputElement).type));
      if (!active || typing || e.altKey || !clip) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        restore(e.shiftKey ? hist.current.i + 1 : hist.current.i - 1);
      } else if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        restore(hist.current.i + 1);
      } else if (!mod && (e.key === 'i' || e.key === 'I')) {
        setRange({ start: Math.min(frame, range?.end ?? clip.frames - 1), end: range?.end ?? clip.frames - 1 });
      } else if (!mod && (e.key === 'o' || e.key === 'O')) {
        setRange({ start: range?.start ?? 0, end: Math.max(frame, range?.start ?? 0) });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clip, frame, range, active]);

  // ------------------------------------------------------- matte tools state
  const hasRawAlpha = !!shownJob?.outputs.some((o) => o.kind === 'alpha' && !o.refined && !o.isDirectory && /\.(mp4|mov)$/i.test(o.fileName));
  const refineUnavailable = !shownJob
    ? 'Render the clip first. Matte tools clean up a finished render.'
    : shownJob.params.outputFormat === 'exr'
      ? 'This render wrote EXR sequences. Matte tools work on video renders.'
      : !hasRawAlpha
        ? 'This render has no Alpha matte video. Render again with Alpha matte ticked.'
        : null;
  const finishDrawing = (dr: Drawing) => {
    if (dr.points.length < 3) return;
    const shape: GarbagePolygon = { id: `g${Date.now().toString(36)}`, mode: dr.mode, points: dr.points };
    patchRefine({ garbage: [...refineParams.garbage, shape] });
    setDrawing(null);
  };
  const movePoint = (id: string, index: number, p: { x: number; y: number }) =>
    patchRefine({ garbage: refineParams.garbage.map((g) => (g.id === id ? { ...g, points: g.points.map((q, i) => (i === index ? p : q)) } : g)) });

  const showEditor = !!drawing || (refineParams.garbage.length > 0 && !!shownJob);

  return (
    <div
      className="flex min-h-0 flex-1 flex-col lg:flex-row"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        if (e.dataTransfer.files.length) void importFiles(e.dataTransfer.files);
      }}
    >
      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center bg-bg/80 backdrop-blur-sm">
          <div className="rounded-xl border-2 border-dashed border-signal px-10 py-8 text-center">
            <Upload className="mx-auto mb-2 size-8 text-signal" aria-hidden />
            <p className="text-lg font-semibold">Drop video files or image frames</p>
          </div>
        </div>
      )}
      {seqFiles && (
        <SequenceDialog
          files={seqFiles.files}
          suggestedName={seqFiles.name}
          onCancel={() => setSeqFiles(null)}
          onImport={(c) => {
            setSeqFiles(null);
            void uploadSequence(c);
          }}
        />
      )}

      {/* ------------------------------------------------------ clip library */}
      <aside aria-label="Clip library" style={{ '--panel': `${left.width}px` } as React.CSSProperties} className="flex max-h-56 w-full shrink-0 flex-col border-b border-line bg-surface lg:max-h-none lg:w-[var(--panel)] lg:border-b-0 lg:border-r">
        <div className="flex items-center justify-between gap-1 px-3 py-2.5">
          <h2 className="text-sm font-semibold">Clips</h2>
          <div className="flex items-center gap-1">
            <IconButton label="Import an image sequence folder (EXR, PNG, JPEG)" onClick={() => folderInput.current?.click()}>
              <FolderOpen className="size-4" />
            </IconButton>
            <Button size="sm" variant="primary" icon={<Upload className="size-3.5" aria-hidden />} onClick={() => fileInput.current?.click()}>
              Import
            </Button>
          </div>
          <input ref={fileInput} type="file" accept="video/*,image/png,image/jpeg,.exr,.mkv,.mxf,.mov,.mts,.m2ts" multiple className="sr-only" tabIndex={-1} aria-label="Choose video files or image frames"
            onChange={(e) => { if (e.target.files) void importFiles(e.target.files); e.target.value = ''; }} />
          <input ref={folderInput} type="file" multiple className="sr-only" tabIndex={-1} aria-label="Choose a folder of image frames"
            {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
            onChange={(e) => {
              const fs = e.target.files;
              if (fs && fs.length) {
                const rel = (fs[0] as File & { webkitRelativePath?: string }).webkitRelativePath ?? '';
                void importFiles(fs, rel.split('/')[0] || undefined);
              }
              e.target.value = '';
            }} />
        </div>
        {clips.length > 1 && (
          <div className="flex items-center justify-between px-3 pb-1.5 text-xs text-ink-faint">
            <button className="underline-offset-2 hover:text-ink hover:underline" onClick={() => setPicked(picked.size === clips.length ? new Set() : new Set(clips.map((c) => c.id)))}>
              {picked.size === clips.length ? 'Select none' : 'Select all'}
            </button>
            {picked.size > 0 && <span>{picked.size} selected</span>}
          </div>
        )}
        {picked.size > 0 && (
          <div className="mx-2 mb-2 space-y-1.5 rounded-md border border-signal/40 bg-raised p-2.5" role="region" aria-label="Batch render">
            <Button className="w-full" size="sm" variant="primary" busy={batchBusy} disabled={blockers.length > 0} icon={<Play className="size-3.5" aria-hidden />} onClick={() => void renderBatch()}>
              Render {picked.size} clip{picked.size === 1 ? '' : 's'}
            </Button>
            <p className="text-xs text-ink-faint">Uses the current settings. Render ranges are not applied to batches. Clips render one after another.</p>
          </div>
        )}
        <ul className="scroll-thin min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-2">
          {uploads.map((u) => (
            <li key={u.id} className="rounded-md border border-line bg-bg p-2.5">
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="truncate text-xs text-ink">{u.name}</span>
                <IconButton label={`Cancel upload of ${u.name}`} className="!size-6" onClick={() => u.abort.abort()}>
                  <X className="size-3.5" />
                </IconButton>
              </div>
              <ProgressBar value={u.progress * 100} label={`Uploading ${u.name}`} />
            </li>
          ))}
          {clips.map((c) => (
            <li key={c.id}>
              <div className={`group flex items-center gap-1 rounded-md border transition-colors ${c.id === selectedId ? 'border-signal/50 bg-raised' : 'border-transparent hover:bg-raised/60'}`}>
                <input
                  type="checkbox"
                  aria-label={`Select ${c.name} for batch render`}
                  checked={picked.has(c.id)}
                  onChange={() => togglePick(c.id)}
                  className="ml-2 size-3.5 shrink-0 accent-[var(--color-signal)]"
                />
                <button onClick={() => setSelectedId(c.id)} aria-current={c.id === selectedId} className="min-w-0 flex-1 px-2 py-2 text-left">
                  <span className="flex items-center gap-2">
                    {c.kind === 'sequence' ? <Layers className="size-3.5 shrink-0 text-ink-faint" aria-hidden /> : <Film className="size-3.5 shrink-0 text-ink-faint" aria-hidden />}
                    <span className="truncate text-sm text-ink">{c.name}</span>
                    {c.kind === 'sequence' && <Badge>{c.sequence?.ext.replace('.', '').toUpperCase()}</Badge>}
                  </span>
                  <span className="mt-0.5 block truncate pl-5 text-xs text-ink-faint">
                    {c.width}×{c.height} · {c.fps} fps · {c.kind === 'sequence' ? `${c.frames} frames` : formatDuration(c.durationSec)}
                  </span>
                  {(() => {
                    const st = clipStatus(c, jobs);
                    return (
                      <span className="mt-1 flex items-center gap-1.5 pl-5">
                        <Badge tone={st.tone}>{st.label}</Badge>
                        {st.detail && <span className="truncate text-xs text-ink-faint">{st.detail}</span>}
                      </span>
                    );
                  })()}
                </button>
                <IconButton label={`Remove ${c.name}`} onClick={() => removeClip(c)} className="mr-1 !size-8 opacity-0 focus-visible:opacity-100 group-hover:opacity-100">
                  <Trash2 className="size-3.5" />
                </IconButton>
              </div>
            </li>
          ))}
          {clips.length === 0 && uploads.length === 0 && (
            <li className="px-2 py-6 text-center text-xs text-ink-faint">Nothing here yet. Import a green screen clip or image sequence, or drop files anywhere in this window.</li>
          )}
        </ul>
      </aside>
      <ResizeHandle panel={left} side="left" label="Resize clip panel" />

      {/* ------------------------------------------------------------ viewer */}
      <section aria-label="Viewer" className="flex min-h-[22rem] min-w-0 flex-1 flex-col bg-bg">
        {blockers.length > 0 && (
          <div className="space-y-2 border-b border-line bg-surface p-3">
            <Notice
              tone="warn"
              title="This computer is not ready to render yet"
              action={
                <Button size="sm" onClick={() => goTo(blockers.length === 1 && blockers[0].fix === 'models' ? 'models' : 'setup')}>
                  {blockers.length === 1 && blockers[0].fix === 'models' ? 'Open Models' : 'Open Setup'}
                </Button>
              }
            >
              <ul className="list-disc space-y-0.5 pl-4">
                {blockers.map((b) => (
                  <li key={b.code}>{b.message}</li>
                ))}
              </ul>
            </Notice>
          </div>
        )}

        {clip ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-surface px-3 py-2">
              <div className="min-w-0">
                <h1 className="truncate text-sm font-semibold">{clip.name}</h1>
                <p className="truncate text-xs text-ink-faint">
                  {clip.width}×{clip.height} · {clip.fps} fps · {clip.frames} frames · {clip.kind === 'sequence' ? `${clip.sequence?.ext} sequence${clip.sequence?.linear ? ', linear' : ''}` : `${clip.codec} ${clip.pixFmt}`} · {formatBytes(clip.sizeBytes)}
                </p>
              </div>
              {takes.length > 0 && (
                <div role="tablist" aria-label="Takes (finished renders of this clip)" className="flex max-w-full gap-1 overflow-x-auto">
                  {takes.map(({ job, letter }) => (
                    <button
                      key={job.id}
                      role="tab"
                      aria-selected={job.id === shownJob?.id}
                      onClick={() => setJobId(job.id)}
                      title={`${job.name} · ${new Date(job.finishedAt ?? job.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · ${job.totalFrames} frames${job.refine?.status === 'completed' ? ' · matte tools applied' : ''}`}
                      className={`h-8 shrink-0 rounded-md border px-3 text-xs font-medium transition-colors ${job.id === shownJob?.id ? 'border-signal/60 bg-raised text-ink' : 'border-transparent text-ink-soft hover:bg-raised/60 hover:text-ink'}`}
                    >
                      Take {letter}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {comparable && (
              <div role="toolbar" aria-label="Compare" className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-surface px-3 py-2">
                <div className="w-[26rem] max-w-full">
                  <Segmented
                    label="Compare mode"
                    value={mode}
                    onChange={setMode}
                    options={[
                      { value: 'a', label: 'A' },
                      { value: 'slider', label: 'Slider' },
                      { value: 'side', label: 'Side by side' },
                      { value: 'b', label: 'B' },
                      { value: 'overlay', label: 'Red overlay' },
                    ]}
                  />
                </div>
                <label className="flex items-center gap-1.5 text-xs text-ink-soft">
                  A
                  <Select aria-label="Layer A (before)" value={layerA?.id ?? ''} onChange={(e) => setAId(e.target.value)} className="!h-8 !w-44 text-xs">
                    {layers.map((l) => (
                      <option key={l.id} value={l.id}>{l.label}</option>
                    ))}
                  </Select>
                </label>
                <IconButton label="Swap A and B" onClick={() => { const a = layerA?.id ?? null; setAId(layerB?.id ?? null); setBId(a); }} className="!size-8">
                  <ArrowLeftRight className="size-4" />
                </IconButton>
                <label className="flex items-center gap-1.5 text-xs text-ink-soft">
                  B
                  <Select aria-label="Layer B (after)" value={layerB?.id ?? ''} onChange={(e) => setBId(e.target.value)} className="!h-8 !w-44 text-xs">
                    {layers.map((l) => (
                      <option key={l.id} value={l.id}>{l.label}</option>
                    ))}
                  </Select>
                </label>
                {shownJob && shownJob.outputs.some((o) => o.kind === 'fg' && o.previewUrl) && (
                  <Button size="sm" onClick={() => setBackdropOpen(true)}>Backdrop preview</Button>
                )}
                {mode === 'slider' && (
                  <div className="w-64">
                    <Segmented label="Slider direction" value={direction} onChange={setDirection} options={[{ value: 'vertical', label: 'Left | Right' }, { value: 'horizontal', label: 'Top / Bottom' }]} />
                  </div>
                )}
                {mode === 'overlay' && (
                  <>
                    <div className="w-44">
                      <Segmented label="Red shows" value={overlayShow} onChange={setOverlayShow} options={[{ value: 'background', label: 'Removed' }, { value: 'subject', label: 'Kept' }]} />
                    </div>
                    <div className="w-36">
                      <Slider label="Strength" value={overlayOpacity} min={0.1} max={1} step={0.05} onChange={setOverlayOpacity} format={(v) => `${Math.round(v * 100)}%`} />
                    </div>
                  </>
                )}
              </div>
            )}
            {comparable && mode === 'overlay' && layerB && !/alpha/i.test(layerB.label) && (
              <p className="border-b border-line bg-amber-dim px-3 py-1.5 text-xs text-amber">Red overlay works best with an Alpha layer as B (black and white matte).</p>
            )}

            <div className="border-b border-line bg-surface/60 px-3 py-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" aria-expanded={displayOpen} onClick={() => setDisplayOpen((v) => !v)}>Display{display.exposure !== 0 || display.gamma !== 1 || display.channel !== 'rgb' ? ' •' : ''}</Button>
                <Button size="sm" onClick={() => setScopesOpen(true)} disabled={layers.length === 0}>Scopes</Button>
                <span className="text-xs text-ink-faint">Wheel zooms, middle button pans.</span>
              </div>
              {displayOpen && (
                <div className="mt-2 grid gap-x-6 gap-y-2 sm:grid-cols-3" role="group" aria-label="Display settings">
                  <Slider label="Exposure" value={display.exposure} min={-4} max={4} step={0.1} onChange={(v) => setDisplay({ ...display, exposure: v })} format={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} stops`} />
                  <Slider label="Gamma" value={display.gamma} min={0.4} max={2.5} step={0.05} onChange={(v) => setDisplay({ ...display, gamma: v })} format={(v) => v.toFixed(2)} />
                  <div className="space-y-2">
                    <Segmented label="Channel" value={display.channel} onChange={(v) => setDisplay({ ...display, channel: v })} options={[{ value: 'rgb', label: 'RGB' }, { value: 'r', label: 'R' }, { value: 'g', label: 'G' }, { value: 'b', label: 'B' }, { value: 'luma', label: 'Luma' }]} />
                    <Button size="sm" onClick={() => setDisplay(DEFAULT_DISPLAY)}>Reset the display</Button>
                  </div>
                  <p className="text-xs text-ink-faint sm:col-span-3">Changes what you see, not the files. Raise the exposure and lower the gamma to check dark edges and spill; look at one channel to find a noisy channel.</p>
                </div>
              )}
            </div>
            <Viewer
              display={display}
              proxyState={clip.proxy}
              a={effectiveMode === 'b' ? null : layerA}
              b={layerB && effectiveMode !== 'a' ? layerB : null}
              mode={effectiveMode === 'b' ? 'b' : effectiveMode}
              direction={direction}
              overlayShow={overlayShow}
              overlayOpacity={overlayOpacity}
              fps={clip.fps}
              frames={viewerFrames}
              width={clip.width}
              height={clip.height}
              onFrame={setFrame}
              seek={seek}
              editor={
                hintOpen && !drawing ? (
                  <div className={`absolute inset-0 ${frame === hintFrame || paintAnywhere ? '' : 'hidden'}`}>
                    <HintPainter ref={painterRef} width={clip.width} height={clip.height} tool={hintTool} size={hintSize} softness={hintSoft} opacity={hintOpacity} onPick={pickScreen} onSelect={selectClick} marks={selPoints} onChange={setPainterState} />
                  </div>
                ) : showEditor ? (
                  <GarbageEditor shapes={refineParams.garbage} drawing={drawing} onDrawing={setDrawing} onFinish={finishDrawing} onMovePoint={movePoint} />
                ) : undefined
              }
              emptyMessage={clip.proxy === 'pending' ? 'Preparing a preview of this clip…' : undefined}
            />

            <Timeline
              frames={clip.frames}
              fps={clip.fps}
              frame={frame}
              onSeek={seekTo}
              filmstripUrl={clip.filmstrip ? `/media/clips/${clip.id}/filmstrip.jpg?v=${clip.sizeBytes}-${clip.frames}` : null}
              range={range}
              onRange={setRange}
              rendered={rendered}
            />

            {activeJob && (
              <div className="flex items-center gap-4 border-t border-line bg-surface px-4 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="mb-1 flex items-center justify-between gap-3 text-xs">
                    <span className="truncate text-ink">{activeJob.status === 'queued' ? 'Waiting in queue' : activeJob.stage}</span>
                    <span className="shrink-0 font-mono text-ink-soft">{activeJob.progress}%{activeJob.fps > 0 && ` · ${activeJob.fps} fps`}</span>
                  </div>
                  <ProgressBar value={activeJob.progress} label="Render progress" indeterminate={activeJob.status === 'queued'} />
                </div>
                <Button size="sm" variant="ghost" onClick={() => goTo('queue')}>Details</Button>
                <Button size="sm" variant="danger" onClick={async () => { try { await api.cancelJob(activeJob.id); onJobsChanged(); } catch (e) { toast.error((e as Error).message); } }}>Cancel</Button>
              </div>
            )}
            {!activeJob && clipJobs[0]?.status === 'failed' && (
              <div className="border-t border-line bg-surface p-3">
                <Notice tone="bad" title="The last render failed" action={<Button size="sm" onClick={() => goTo(/Setup/.test(clipJobs[0].error ?? '') ? 'setup' : 'queue')}>{/Setup/.test(clipJobs[0].error ?? '') ? 'Open Setup' : 'See log'}</Button>}>
                  {clipJobs[0].error}
                </Notice>
              </div>
            )}
          </>
        ) : (
          <EmptyState
            icon={<Film className="size-10" />}
            title="Key your first clip"
            action={
              <div className="flex flex-wrap justify-center gap-2">
                <Button variant="primary" icon={<Upload className="size-4" aria-hidden />} onClick={() => fileInput.current?.click()}>Import a clip</Button>
                <Button icon={<FolderOpen className="size-4" aria-hidden />} onClick={() => folderInput.current?.click()}>Import image sequence</Button>
                <Button busy={sampleBusy} onClick={importSample}>Try the sample clip</Button>
              </div>
            }
          >
            Import footage shot against a green screen (blue is experimental), as a video file or an EXR/PNG/JPEG sequence. Everything stays on this computer.
          </EmptyState>
        )}
      </section>

      {/* --------------------------------------------------------- inspector */}
      <ResizeHandle panel={right} side="right" label="Resize settings panel" />
      <aside aria-label="Render settings" style={{ '--panel': `${right.width}px` } as React.CSSProperties} className="scroll-thin flex max-h-[50vh] w-full shrink-0 flex-col overflow-y-auto border-t border-line bg-surface lg:max-h-none lg:w-[var(--panel)] lg:border-l lg:border-t-0">
        <div role="tablist" aria-label="Setup" className="flex shrink-0 border-b border-line">
          {([['key', 'Keying'], ['maps', 'Materials'], ['depth', 'Depth map']] as const).map(([id, label]) => (
            <button key={id} role="tab" aria-selected={setup === id} onClick={() => setSetup(id)} className={`flex-1 py-2 text-xs font-semibold ${setup === id ? 'border-b-2 border-current' : 'text-ink-faint'}`}>{label}</button>
          ))}
        </div>
        {setup === 'key' && (
          <>
            <label className="px-4 pt-2 text-xs">Keying model <select className="ml-1 bg-surface"><option>CorridorKey 2.0</option></select></label>
            <ModelBar modelId="corridorkey_v2" commercial licence="Corridor Key Licence 2.0: your footage and results are yours. No reselling, paid API or paid software integration without written permission; companies over US$20M revenue need plugin seats." />
          </>
        )}
        <div className={setup === 'key' ? 'contents' : 'hidden'}>
        <div className="flex items-center justify-between border-b border-line px-4 py-1.5">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-ink-faint">Inspector</h2>
          <div className="flex items-center gap-0.5">
            <PresetMenu onApply={applyPreset} onSaveCurrent={saveCurrentAsPreset} />
            <IconButton label="Undo settings change (Ctrl+Z)" disabled={!canUndo} onClick={() => restore(hist.current.i - 1)} className="!size-8"><Undo2 className="size-4" /></IconButton>
            <IconButton label="Redo settings change (Ctrl+Y)" disabled={!canRedo} onClick={() => restore(hist.current.i + 1)} className="!size-8"><Redo2 className="size-4" /></IconButton>
          </div>
        </div>
        <div className="flex-1 divide-y divide-line">
          <Section title="Outputs" defaultOpen>
            <fieldset className="space-y-2.5">
              <legend className="sr-only">Outputs to render</legend>
              {(Object.keys(OUTPUT_LABELS) as OutputKind[]).map((o) => (
                <Toggle key={o} label={OUTPUT_LABELS[o].label} hint={OUTPUT_LABELS[o].hint} checked={d.outputs.includes(o)} onChange={() => toggleOutput(o)} />
              ))}
              <p className="text-xs text-ink-faint">Every extra output adds GPU work and encoding time.</p>
            </fieldset>
            <Field label="File type">
              {() => (
                <Segmented label="File type" value={d.outputFormat} onChange={(v) => setDraft({ outputFormat: v })} options={[{ value: 'video', label: 'Video preview' }, { value: 'exr', label: 'EXR sequence' }]} />
              )}
            </Field>
            {d.outputFormat === 'exr' ? (
              <Field label="EXR precision" hint="Half is the VFX standard. Float only for extreme HDR values.">
                {(id) => (
                  <Select id={id} value={d.exrDtype} onChange={(e) => setDraft({ exrDtype: e.target.value as Draft['exrDtype'] })}>
                    <option value="half">16-bit half float</option>
                    <option value="float">32-bit float</option>
                  </Select>
                )}
              </Field>
            ) : (
              <>
                <Field label="Video colour format" hint="Use 8-bit if your player cannot open 10-bit 4:4:4 H.264.">
                  {(id) => (
                    <Select id={id} value={d.pixFmt} onChange={(e) => setDraft({ pixFmt: e.target.value as Draft['pixFmt'] })}>
                      <option value="yuv444p10le">10-bit 4:4:4 (best)</option>
                      <option value="yuv444p">8-bit 4:4:4 (compatible)</option>
                    </Select>
                  )}
                </Field>
                <Slider label="Encode quality (CRF)" value={d.crf} min={0} max={30} step={1} onChange={(v) => setDraft({ crf: v })} hint="Lower is better quality and a bigger file." />
                <Toggle label="Cutout in linear light" hint="Straight linear RGB instead of sRGB." checked={d.cutoutLinear} onChange={(v) => setDraft({ cutoutLinear: v })} />
              </>
            )}
            <Toggle label="Keep the original sound" hint="Puts the clip's audio back into the picture results (the matte stays silent). Not for image sequences." checked={d.keepAudio ?? true} onChange={(v) => setDraft({ keepAudio: v })} />
          </Section>

          <Section title="Screen colour" defaultOpen={d.screenColor === 'blue'}>
            <Segmented label="Screen colour" value={d.screenColor ?? 'green'} onChange={(v) => setDraft({ screenColor: v })} options={[{ value: 'green', label: 'Green screen' }, { value: 'blue', label: 'Blue (experimental)' }]} />
            {d.screenColor === 'blue' ? (
              <div className="space-y-1.5 text-xs text-ink-faint">
                <p><strong className="text-amber">Experimental.</strong> CorridorKey is trained for green screens. Blue mode swaps the blue and green channels before keying and swaps them back afterwards, so quality may be lower than with green.</p>
                <p>Needs a video clip and video output (not EXR, not image sequences). The clip is converted once to a temporary high-quality copy.</p>
                {blueBlocked && <p role="alert" className="text-danger">Not available with the current clip or file type.</p>}
              </div>
            ) : (
              <p className="text-xs text-ink-faint">The model is trained for green screens. Choose Blue only for blue-screen footage.</p>
            )}
          </Section>

          <Section title="Despill and colour" defaultOpen>
            <Slider label="Despill strength" value={d.despillStrength} min={0} max={1} step={0.05} onChange={(v) => setDraft({ despillStrength: v })} format={(v) => v.toFixed(2)} hint="Removes screen colour reflected on the subject. Applies to Checker and Cutout." />
            <Slider label="Brightness" value={d.linearBrightness} min={0.25} max={4} step={0.05} onChange={(v) => setDraft({ linearBrightness: v })} format={(v) => v.toFixed(2)} />
            <Slider label="Contrast" value={d.linearContrast} min={0.25} max={4} step={0.05} onChange={(v) => setDraft({ linearContrast: v })} format={(v) => v.toFixed(2)} />
          </Section>

          <Section title="Hint">
            <Segmented label="Hint mode" value={d.hintMode} onChange={(v) => setDraft({ hintMode: v })} options={[{ value: 'none', label: 'None' }, { value: 'first_frame', label: 'First frame' }, { value: 'video', label: 'Video' }]} />
            {range && d.hintMode !== 'none' && <p className="text-xs text-amber">A render range is set: the first-frame hint is used for frame {range.start + 1}, and a hint video is trimmed to the same range.</p>}
            <p className="text-xs text-ink-faint">
              {d.hintMode === 'none' && 'The model decides what the subject is. Fastest, best for simple shots.'}
              {d.hintMode === 'first_frame' && 'A matte of frame 1 (white = subject) tells the model what to follow.'}
              {d.hintMode === 'video' && 'A matte or roto video with one frame per frame of the clip. The most controlled mode.'}
            </p>
            {hintKind && clip && (
              <div className="space-y-2">
                {hintAsset ? (
                  <div className="flex items-center justify-between gap-2 rounded-md border border-line bg-bg px-3 py-2">
                    <span className="min-w-0 truncate text-xs text-ink">{hintAsset.fileName}</span>
                    <IconButton label={`Remove ${hintAsset.fileName}`} onClick={() => removeHint(hintAsset)} className="!size-7"><X className="size-3.5" /></IconButton>
                  </div>
                ) : (
                  <label className="flex h-10 items-center justify-center gap-2 rounded-md border border-dashed border-line-strong text-xs text-ink-soft hover:border-signal hover:text-ink">
                    <Upload className="size-3.5" aria-hidden />
                    {hintKind === 'video' ? 'Choose hint video' : 'Choose first-frame matte'}
                    <input type="file" className="sr-only" accept={hintKind === 'video' ? 'video/*' : 'image/*,.exr'} onChange={(e) => { const f = e.target.files?.[0]; if (f) void uploadHint(f); e.target.value = ''; }} />
                  </label>
                )}
                {hintProgress !== null && <ProgressBar value={hintProgress * 100} label="Uploading hint" />}
                <Slider label="Hint quality" value={d.hintQuality} min={0} max={1} step={0.05} onChange={(v) => setDraft({ hintQuality: v })} format={(v) => v.toFixed(2)} hint="0.95 for a clean matte, 0.75 for a rough one, 0.5 for a scribble." />
                <Toggle label="Carry the model's own hints forward" checked={d.carryHint} onChange={(v) => setDraft({ carryHint: v })} hint={d.hintMode === 'video' ? 'Turn off to follow your hint video literally.' : undefined} />
              </div>
            )}
          </Section>

          <Section title="Hint Mate (paint and select)" defaultOpen={hintOpen}>
            {clip ? (
              <HintMatePanel
                clip={clip}
                hintFrame={hintFrame}
                frame={frame}
                onSeek={seekTo}
                open={hintOpen}
                onOpen={setHintOpen}
                tool={hintTool}
                onTool={setHintTool}
                size={hintSize}
                onSize={setHintSize}
                softness={hintSoft}
                onSoftness={setHintSoft}
                opacity={hintOpacity}
                onOpacity={setHintOpacity}
                painter={painterRef}
                painterState={painterState}
                anywhere={paintAnywhere}
                onAnywhere={setPaintAnywhere}
                select={{ method: selMethod, tolerance: selTol, count: selPoints.length }}
                onSelectMethod={(m) => { setSelMethod(m); if (selPoints.length) void runSelect(selPoints, m, selTol); }}
                onSelectTolerance={(v) => { setSelTol(v); if (selPoints.length) void runSelect(selPoints, selMethod, v); }}
                onSelectClear={() => setSelPoints([])}
                onSelectText={runText}
                keyParams={hintKey}
                onKey={(patch) => setHintKey((k) => ({ ...k, ...patch }))}
                shownJob={shownJob}
                depthRun={passRuns.find((r) => r.status === 'completed' && r.outputs.some((o) => o.kind === 'depth')) ?? null}
                onClipsChanged={onClipsChanged}
                onHintMade={(kind) => setDraft({ hintMode: kind })}
              />
            ) : (
              <p className="text-xs text-ink-faint">Import a clip to paint a hint.</p>
            )}
          </Section>

          <Section title="Matte tools" defaultOpen={refineParams.garbage.length > 0 || !!drawing}>
            <RefinePanel
              job={shownJob}
              unavailable={refineUnavailable}
              frame={frame}
              params={refineParams}
              onParams={patchRefine}
              drawing={drawing}
              onDrawing={setDrawing}
              onFinishDrawing={finishDrawing}
              auto={autoRefine}
              onAuto={setAutoRefine}
              onJobsChanged={onJobsChanged}
            />
          </Section>

          <Section title="Memory and speed">
            <Toggle label="Low VRAM mode" hint={vramNote ?? 'Slower, but fits smaller GPUs (4 to 6 GB).'} checked={d.lowVram} onChange={(v) => setDraft({ lowVram: v })} />
            <Toggle label="Choose the Hann window automatically" hint="Recommended. Uses the largest window that fits free GPU memory." checked={d.autoHann} disabled={d.lowVram} onChange={(v) => setDraft({ autoHann: v })} />
            {!d.autoHann && !d.lowVram && (
              <>
                <Slider label="Hann window (frames)" value={d.hannChunk} min={1} max={96} step={1} onChange={(v) => setDraft({ hannChunk: v, hannStride: Math.max(1, Math.min(d.hannStride, v)) })} hint="Larger is steadier but needs more VRAM. 80 is the maximum tested." />
                <Slider label="Hann stride (frames)" value={Math.min(d.hannStride, d.hannChunk)} min={1} max={d.hannChunk} step={1} onChange={(v) => setDraft({ hannStride: v })} hint="Half the window gives 50% overlap." />
              </>
            )}
          </Section>
        </div>

        <div className="sticky bottom-0 space-y-2 border-t border-line bg-surface p-3">
          {serverIssues && <p role="alert" className="text-xs text-danger">{serverIssues}</p>}
          {cannotRender && reason && <p id="render-reason" className="flex items-center gap-1.5 text-xs text-amber"><AlertTriangle className="size-3.5 shrink-0" aria-hidden />{reason}</p>}
          <Button className="w-full" variant="primary" icon={<Play className="size-4" aria-hidden />} disabled={cannotRender} busy={submitting === 'full'} onClick={() => startRender(false)} aria-describedby={cannotRender ? 'render-reason' : undefined}>
            Render clip
          </Button>
          <Button className="w-full" size="sm" variant="secondary" icon={<FlaskConical className="size-3.5" aria-hidden />} disabled={cannotRender} busy={submitting === 'quick'} onClick={() => startRender(true)}>
            {range ? `Test render (24 frames from ${range.start + 1})` : 'Test render (first 24 frames)'}
          </Button>
          <div className="flex items-center justify-between">
            <Badge tone={preflight?.ready ? 'ok' : preflight ? 'warn' : 'neutral'}>{preflight?.ready ? 'Ready' : preflight ? 'Not ready' : 'Checking'}</Badge>
            <button className="text-xs text-ink-faint underline-offset-2 hover:text-ink hover:underline" onClick={() => setDraftRaw(DEFAULT_DRAFT)}>Reset settings</button>
          </div>
        </div>
              </div>
          <div className={setup === 'maps' ? 'px-4 py-2' : 'hidden'}>
            {clip ? (
              <PassesPanel
                only={['normal', 'ao', 'flat', 'specular', 'roughness', 'metallic']}
                clip={clip}
                range={range}
                runs={passRuns}
                onChanged={loadPasses}
                depthColour={depthColour}
                onDepthColour={setDepthColour}
                onRelight={setRelightRun}
                onShow={(id) => {
                  setBId(id);
                  setMode((m) => (m === 'a' ? 'slider' : m));
                }}
              />
            ) : (
              <p className="text-xs text-ink-faint">Import a clip to make passes.</p>
            )}
                    </div>
          <div className={setup === 'depth' ? 'px-4 py-2' : 'hidden'}>
            {clip ? (
              <PassesPanel
                only={['depth']}
                clip={clip}
                range={range}
                runs={passRuns}
                onChanged={loadPasses}
                depthColour={depthColour}
                onDepthColour={setDepthColour}
                onRelight={setRelightRun}
                onShow={(id) => {
                  setBId(id);
                  setMode((m) => (m === 'a' ? 'slider' : m));
                }}
              />
            ) : (
              <p className="text-xs text-ink-faint">Import a clip to make passes.</p>
            )}
                    </div>
      </aside>
      {scopesOpen && clip && <ScopesDialog layers={layers} initialId={layerB?.id ?? layerA?.id ?? null} frame={frame} fps={clip.fps || 24} width={clip.width} height={clip.height} onClose={() => setScopesOpen(false)} />}
      {backdropOpen && shownJob && clip && <BackdropDialog job={shownJob} clip={clip} frame={frame} onClose={() => setBackdropOpen(false)} />}
      {relightRun && clip && <RelightDialog run={relightRun} clip={clip} frame={frame} sourceUrl={sourceUrl} onClose={() => setRelightRun(null)} />}
    </div>
  );
}

function Section({ title, defaultOpen = false, children }: { title: string; defaultOpen?: boolean; children: React.ReactNode }) {
  return (
    <details open={defaultOpen} className="group">
      <summary className="flex h-11 list-none items-center justify-between px-4 text-sm font-semibold text-ink marker:hidden hover:bg-raised/40 [&::-webkit-details-marker]:hidden">
        {title}
        <ChevronDown className="size-4 text-ink-faint transition-transform group-open:rotate-180" aria-hidden />
      </summary>
      <div className="space-y-3.5 px-4 pb-4 pt-1">{children}</div>
    </details>
  );
}
