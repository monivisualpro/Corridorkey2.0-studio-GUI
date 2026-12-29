/**
 * Types shared by the Express backend (server/) and the React frontend (src/).
 * Keep this file free of runtime imports so both sides can consume it.
 */

// ---------------------------------------------------------------- config
export type EngineFlavor = 'cuda128' | 'cuda126';

export interface AppConfig {
  /** Folder that holds the CorridorKey python package (infer.py lives here). */
  engineDir: string;
  /** Where rendered outputs are written. */
  outputPath: string;
  /** Scratch space handed to the engine (--temp_dir). Needs lots of free space for 4K. */
  tempPath: string;
  /** Optional explicit python interpreter. Empty = auto-detect (engine venv first). */
  pythonPath: string;
  ffmpegBin: string;
  /** Hugging Face host used for weight downloads (change to use a mirror). */
  hfEndpoint: string;
  engine: EngineFlavor;
  cudaDevice: string;
  /** When true the engine picks the Hann window from free VRAM (recommended). */
  autoHann: boolean;
  defaultHannChunk: number;
  defaultHannStride: number;
  lowVramMode: boolean;
}

// ---------------------------------------------------------------- models
export type ModelCategory = 'core' | 'foundation' | 'recurrent' | 'geometry' | 'optional';
export type ModelStatus =
  | 'downloaded'
  | 'downloading'
  | 'paused'
  | 'not_downloaded'
  | 'queued'
  | 'error';

/** May the weights be used for paid work? yes = free for commercial use, terms = yes under the licence's conditions, no = non-commercial. */
export type CommercialUse = 'yes' | 'terms' | 'no';

export interface ModelInfo {
  id: string;
  name: string;
  category: ModelCategory;
  description: string;
  publisher: string;
  license: string;
  commercial: CommercialUse;
  commercialNote: string;
  /** True when the licence is not plain permissive: the person must confirm they have read it before the download starts. */
  needsAcceptance: boolean;
  licenceAccepted: boolean;
  licenseUrl: string;
  sourceUrl: string;
  /** Path relative to the engine folder, e.g. "weights/corridorkey_v2.safetensors". */
  destination: string;
  fileCount: number;
  /** Real size once known (from the host), otherwise the catalogue estimate. */
  totalBytes: number;
  sizeIsEstimate: boolean;
  progressBytes: number;
  status: ModelStatus;
  speedBytesPerSec: number;
  etaSeconds: number;
  error?: string;
  /** Short human readable state, e.g. "Verifying checksum" or "Retrying in 4 s". */
  detail?: string;
  /** null = never verified, true = checksum matched, false = mismatch */
  verified: boolean | null;
}

export interface ModelsStatus {
  models: ModelInfo[];
  totalBytes: number;
  downloadedBytes: number;
  percentage: number;
  isComplete: boolean;
  freeDiskBytes: number | null;
  paths: {
    engineDir: string;
    weightsPath: string;
    vfmsPath: string;
    weightsRealPath: string;
    vfmsRealPath: string;
    weightsIsLink: boolean;
    vfmsIsLink: boolean;
  };
}

// ---------------------------------------------------------------- system
export interface GpuInfo {
  name: string;
  memoryMb: number;
  driver: string;
}

export interface TorchProbe {
  ok: boolean;
  torch?: string;
  cuda?: string | null;
  cudaAvailable?: boolean;
  deviceName?: string;
  error?: string;
  probedAt: string;
}

export interface SystemStatus {
  platform: string;
  arch: string;
  cpus: number;
  totalMemoryGb: number;
  freeMemoryGb: number;
  python: { found: boolean; command: string; version: string; inEngineVenv: boolean };
  ffmpeg: { found: boolean; version: string };
  ffprobe: { found: boolean };
  git: { found: boolean };
  gpus: GpuInfo[];
  torch: TorchProbe | null;
  engineFound: boolean;
  config: AppConfig;
  appVersion: string;
}

export interface PreflightIssue {
  code:
    | 'engine_missing'
    | 'python_missing'
    | 'torch_missing'
    | 'cuda_unavailable'
    | 'ffmpeg_missing'
    | 'weights_missing'
    | 'engine_incomplete';
  message: string;
  fix: 'setup' | 'models' | 'repair' | 'none';
}

export interface Preflight {
  ready: boolean;
  issues: PreflightIssue[];
}

export interface DiagnosticTest {
  name: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
}

export interface DiagnosticReport {
  tests: DiagnosticTest[];
  timestamp: string;
}

export interface SetupTask {
  id: string;
  engine: EngineFlavor;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  step: string;
  stepIndex: number;
  stepCount: number;
  /** Estimated from the growth of pip's download folders. */
  downloadedBytes?: number;
  bytesPerSec?: number;
  logs: string[];
  startedAt: string;
  finishedAt?: string;
}

// ---------------------------------------------------------------- clips
export interface HintAsset {
  id: string;
  fileName: string;
  sizeBytes: number;
  kind: 'first_frame' | 'video';
}

export interface SequenceInfo {
  fps: number;
  /** Frames are scene-linear (typical for EXR) and are passed to the engine with --frame_dir_linear. */
  linear: boolean;
  ext: string;
}

export interface ClipInfo {
  id: string;
  name: string;
  /** 'video' (default, also for clips saved by older versions) or an image sequence. */
  kind?: 'video' | 'sequence';
  /** The project this clip belongs to (clips from older versions are moved into the first project). */
  projectId?: string;
  sequence?: SequenceInfo;
  /** A sequence that is still receiving frames. */
  pending?: boolean;
  fileName: string;
  sizeBytes: number;
  width: number;
  height: number;
  fps: number;
  frames: number;
  durationSec: number;
  codec: string;
  pixFmt: string;
  createdAt: string;
  /** A thumbnail strip exists for the timeline. */
  filmstrip?: boolean;
  /** 'pending' while the browser proxy is being transcoded. */
  proxy: 'pending' | 'ready' | 'failed';
  hints: HintAsset[];
}

// ---------------------------------------------------------------- jobs
export type OutputKind = 'alpha' | 'fg' | 'checker' | 'cutout';
export type HintMode = 'none' | 'first_frame' | 'video';

export interface GarbagePolygon {
  id: string;
  /** keep = only the inside survives; remove = the inside is cut away. */
  mode: 'keep' | 'remove';
  /** Corners in 0..1 of the frame width and height. */
  points: { x: number; y: number }[];
}

/** Non-destructive matte clean-up applied to a finished render ("Refine"). */
export interface RefineParams {
  garbage: GarbagePolygon[];
  /** Soft edge of the garbage matte in pixels. */
  garbageFeather: number;
  /** Positive pulls the matte edge in, negative pushes it out (pixels). */
  shrink: number;
  /** Gaussian blur of the matte edge in pixels. */
  feather: number;
  /** Alpha at or below this becomes fully transparent (0..0.9). */
  clipBlack: number;
  /** Alpha at or above this becomes fully opaque (0.1..1). */
  clipWhite: number;
  /** Close see-through holes up to this radius in pixels. */
  closeHoles: number;
  invert: boolean;
}

export interface JobRefine {
  status: 'running' | 'completed' | 'failed';
  params: RefineParams;
  outputs: JobOutput[];
  note?: string;
  error?: string;
  finishedAt?: string;
}

export interface JobParams {
  hintMode: HintMode;
  hintAssetId?: string;
  hintQuality: number;
  carryHint: boolean;
  carryHintQuality: number;
  autoHann: boolean;
  hannChunk: number;
  hannStride: number;
  lowVram: boolean;
  despillStrength: number;
  linearBrightness: number;
  linearContrast: number;
  outputs: OutputKind[];
  outputFormat: 'video' | 'exr';
  exrDtype: 'half' | 'float';
  cutoutLinear: boolean;
  pixFmt: 'yuv444p10le' | 'yuv444p';
  crf: number;
  /** -1 = whole clip. A small value gives a quick test render. */
  numFrames: number;
  /** Render only these source frames (0-based, inclusive). Both set, or neither. */
  rangeStart?: number;
  rangeEnd?: number;
  /** 'blue' is experimental: the blue and green channels are swapped around the engine. */
  screenColor?: 'green' | 'blue';
  /** Run Refine automatically after the render finishes. */
  autoRefine?: RefineParams | null;
  /** Put the original sound back into the picture results (default on; image sequences have no sound). */
  keepAudio?: boolean;
}

export interface JobOutput {
  kind: OutputKind | 'other';
  refined?: boolean;
  fileName: string;
  sizeBytes: number;
  isDirectory: boolean;
  /** Browser-playable proxy, when one could be made. */
  previewUrl?: string;
  downloadUrl?: string;
}

export type JobStatus = 'queued' | 'processing' | 'completed' | 'failed' | 'cancelled';

export interface Job {
  id: string;
  projectId?: string;
  name: string;
  clipId: string;
  clipName: string;
  status: JobStatus;
  stage: string;
  progress: number;
  currentFrame: number;
  totalFrames: number;
  /** Index of the first source frame that was rendered (0 unless a range was set). */
  startFrame?: number;
  fps: number;
  params: JobParams;
  logs: string[];
  error?: string;
  outputDir: string;
  outputs: JobOutput[];
  /** Matte tools result. Original outputs above are never modified. */
  refine?: JobRefine;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
}

// ---------------------------------------------------------------- licences
export interface LicenseComponent {
  id: string;
  name: string;
  role: string;
  holder: string;
  licenseName: string;
  spdx: string;
  url: string;
  scope: 'this-gui' | 'engine' | 'model' | 'npm';
  text: string;
}

export interface LicenseData {
  components: LicenseComponent[];
  engineTerms: string[];
}

export interface IntegrationFile {
  name: string;
  language: string;
  description: string;
  content: string;
}

export interface IntegrationDoc {
  id: string;
  name: string;
  description: string;
  files: IntegrationFile[];
}

export interface ApiError {
  error: string;
  issues?: PreflightIssue[];
}

export interface EngineFilesReport {
  ok: boolean;
  /** Files the engine imports that are not on disk, relative to the engine folder. */
  missingFiles: string[];
  problems: { file: string; line: number; kind: string; module?: string; name?: string }[];
  checked: boolean;
  error?: string;
}

export interface EngineRepairResult {
  restored: string[];
  remaining: string[];
  report: EngineFilesReport;
}

export interface LiveStatus {
  gpus: { name: string; usedMb: number; totalMb: number; utilPct: number }[];
  outputFreeBytes: number | null;
  tempFreeBytes: number | null;
  ramFreeBytes: number;
  ramTotalBytes: number;
  at: string;
}

// ---------------------------------------------------------------- projects
export interface ProjectSettings {
  /** Render settings as the Studio keeps them (validated again when a job is created). */
  draft?: Record<string, unknown>;
  refine?: Record<string, unknown>;
  autoRefine?: boolean;
  /** Render range per clip id (0-based, inclusive). */
  ranges?: Record<string, { start: number; end: number } | null>;
}

export interface Project {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  selectedClipId?: string;
  settings?: ProjectSettings;
  clipCount: number;
  jobCount: number;
}

// ----------------------------------------------------------------- presets
export interface Preset {
  id: string;
  name: string;
  builtIn?: boolean;
  /** Output and quality choices. Never contains a hint, a range or a frame limit (those belong to one clip). */
  draft: Partial<JobParams>;
  refine?: Omit<RefineParams, 'garbage'>;
  autoRefine?: boolean;
}

// ------------------------------------------------------------- hint mate
export type HintScreen = 'green' | 'blue' | { r: number; g: number; b: number };

/** Settings of the screen-colour hint (see server/hintmate.ts). */
export interface HintKeyParams {
  screen: HintScreen;
  tolerance: number;
  softness: number;
  cleanup: number;
  fillHoles: boolean;
  keepLargest: boolean;
  feather: number;
  invert: boolean;
}

export interface HintKeyResult {
  url: string | null;
  width: number;
  height: number;
  frame: number;
  screen: { r: number; g: number; b: number } | null;
  coverage: number;
  note?: string;
}

// ----------------------------------------------------------------- passes
export type PassKind = 'depth' | 'normal' | 'ao' | 'flat' | 'specular' | 'roughness' | 'metallic';
export const PASS_KINDS: PassKind[] = ['depth', 'normal', 'ao', 'flat', 'specular', 'roughness', 'metallic'];
/** Passes only the AI method can make. */
export const AI_PASS_KINDS: PassKind[] = ['roughness', 'metallic'];

/** Models that can make depth and normals. */
export type GeometryModel = 'moge' | 'da3' | 'da2_small' | 'da2_base' | 'da2_large';
export const GEOMETRY_MODELS: GeometryModel[] = ['moge', 'da3', 'da2_small', 'da2_base', 'da2_large'];

export interface PassParams {
  kinds: PassKind[];
  /** png = 16-bit PNG (normalised, universal). exr = float EXR (true depth, VFX). */
  format: 'png' | 'exr';
  /** Long edge of the image the model sees. 0 = full resolution. Outputs are always written at clip size. */
  workLongEdge: number;
  /** First and last source frame (0-based, inclusive). Both unset = the whole clip. */
  rangeStart?: number;
  rangeEnd?: number;
  /** 0..0.9, smoothing of depth over time. */
  depthSmooth: number;
  depthInvert: boolean;
  depthNear?: number;
  depthFar?: number;
  normalConvention: 'opengl' | 'directx';
  /** Reach of the ambient occlusion as a share of the median scene depth. */
  aoRadius: number;
  aoStrength: number;
  flatStrength: number;
  specGain: number;
  /** fast = built-in approximations. ai = Marigold IID (optional model) for Flat colour and Specular, and the only way to make Roughness and Metallic. */
  material: 'fast' | 'ai';
  /** Which model makes depth and normals (see GEOMETRY_MODELS). da2_* give relative depth only. */
  geometry: GeometryModel;
  /** MoGe resolution level 0..9. */
  quality: number;
}

export interface PassOutput {
  kind: PassKind;
  /** Folder name inside the run folder that holds the image sequence. */
  dirName: string;
  frames: number;
  sizeBytes: number;
  /** Browser-playable preview of the sequence. */
  previewUrl?: string;
}

export interface PassRun {
  id: string;
  projectId?: string;
  clipId: string;
  clipName: string;
  name: string;
  status: JobStatus;
  stage: string;
  progress: number;
  currentFrame: number;
  totalFrames: number;
  /** Index of the first source frame (the preview videos start here). */
  startFrame: number;
  params: PassParams;
  logs: string[];
  error?: string;
  outputDir: string;
  outputs: PassOutput[];
  /** Clip-wide depth range found, in model units. */
  depth?: { near: number; far: number };
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
}

/** Settings of the depth-slice hint (see server/hintmate.ts). */
export interface HintDepthParams {
  /** Keep what lies between these values of the depth pass: 1 = nearest, 0 = farthest. */
  min: number;
  max: number;
  soften: number;
  cleanup: number;
  fillHoles: boolean;
  keepLargest: boolean;
  feather: number;
  invert: boolean;
}

// ------------------------------------------------------ hugging face token
export interface HfTokenStatus {
  set: boolean;
  source?: 'saved' | 'environment';
  /** First and last characters only. */
  masked?: string;
}
