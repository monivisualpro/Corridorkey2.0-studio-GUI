import type {
  ApiError,
  AppConfig,
  ClipInfo,
  DiagnosticReport,
  EngineFilesReport,
  EngineRepairResult,
  EngineFlavor,
  HfTokenStatus,
  HintAsset,
  PassParams,
  PassRun,
  HintDepthParams,
  HintKeyParams,
  HintKeyResult,
  IntegrationDoc,
  Job,
  LicenseData,
  LiveStatus,
  ModelsStatus,
  Preflight,
  Preset,
  Project,
  RefineParams,
  PreflightIssue,
  SetupTask,
  SystemStatus,
} from '@shared/types';

export class ApiFailure extends Error {
  constructor(
    message: string,
    public status: number,
    public issues?: PreflightIssue[],
  ) {
    super(message);
  }
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiFailure('Cannot reach the CorridorKey server. Is it still running?', 0);
  }
  const text = await res.text();
  let data: unknown = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    /* non-JSON error page */
  }
  if (!res.ok) {
    const e = data as Partial<ApiError>;
    throw new ApiFailure(e.error ?? `The server answered ${res.status}.`, res.status, e.issues);
  }
  return data as T;
}

const get = <T,>(url: string) => request<T>('GET', url);
const post = <T,>(url: string, body: unknown = {}) => request<T>('POST', url, body);

export const api = {
  systemStatus: () => get<SystemStatus>('/api/system/status'),
  live: () => get<LiveStatus>('/api/system/live'),
  preflight: () => get<Preflight>('/api/preflight'),
  diagnose: () => post<DiagnosticReport>('/api/environment/diagnose'),
  config: () => get<{ config: AppConfig; engines: { id: EngineFlavor; name: string; recommended: boolean; note: string }[] }>('/api/config'),
  patchConfig: (patch: Partial<AppConfig>) => request<{ config: AppConfig }>('PATCH', '/api/config', patch),

  engineFiles: () => get<EngineFilesReport>('/api/environment/engine-files'),
  repairEngine: () => post<EngineRepairResult>('/api/environment/repair'),
  setupCurrent: () => get<{ task: SetupTask | null }>('/api/environment/setup'),
  setupStart: (engine: EngineFlavor) => post<{ task: SetupTask }>('/api/environment/setup', { engine }),
  setupCancel: () => post<{ ok: boolean }>('/api/environment/setup/cancel'),

  models: () => get<ModelsStatus>('/api/models'),
  downloadModel: (modelId: string) => post<{ started: string[] }>('/api/models/download', { modelId }),
  downloadAllModels: () => post<{ started: string[] }>('/api/models/download', { all: true }),
  modelAction: (action: 'pause' | 'resume' | 'cancel', modelId: string) => post<{ ok: boolean }>(`/api/models/${action}`, { modelId }),
  verifyModel: (modelId: string) => post<{ ok: boolean; checked: number; problems: string[]; note?: string }>('/api/models/verify', { modelId }),
  relocateModels: (targetPath: string) => post<{ moved: string[]; targetRoot: string }>('/api/models/relocate', { targetPath }),

  clips: (project?: string | null) => get<{ clips: ClipInfo[] }>(`/api/clips${project ? `?project=${project}` : ''}`),
  importSample: (project?: string | null) => post<{ clip: ClipInfo }>('/api/clips/sample', { project }),
  deleteClip: (id: string) => request<{ ok: boolean }>('DELETE', `/api/clips/${id}`),
  deleteHint: (clipId: string, hintId: string) => request<{ clip: ClipInfo }>('DELETE', `/api/clips/${clipId}/hints/${hintId}`),

  jobs: () => get<{ jobs: Job[] }>('/api/jobs'),
  job: (id: string) => get<{ job: Job }>(`/api/jobs/${id}`),
  createJob: (clipId: string, name: string, params: unknown) => post<{ job: Job }>('/api/jobs', { clipId, name, params }),
  rerunJob: (id: string) => post<{ job: Job }>(`/api/jobs/${id}/rerun`),
  cancelJob: (id: string) => post<{ ok: boolean }>(`/api/jobs/${id}/cancel`),
  deleteJob: (id: string, deleteFiles: boolean) => request<{ ok: boolean }>('DELETE', `/api/jobs/${id}${deleteFiles ? '?deleteFiles=1' : ''}`),
  revealJob: (id: string) => post<{ ok: boolean; path: string }>(`/api/jobs/${id}/reveal`),

  beginSequence: (name: string, fps: number, linear: boolean, project?: string | null) => post<{ clip: ClipInfo }>('/api/clips/sequence', { name, fps, linear, project }),
  finalizeSequence: (id: string) => post<{ clip: ClipInfo }>(`/api/clips/${id}/finalize`),
  refineJob: (id: string, params: RefineParams) => post<{ job: Job }>(`/api/jobs/${id}/refine`, params),
  removeRefine: (id: string) => request<{ ok: boolean; job: Job }>('DELETE', `/api/jobs/${id}/refine`),
  refinePreview: (id: string, params: RefineParams, frame: number) => post<{ beforeUrl: string; afterUrl: string }>(`/api/jobs/${id}/refine/preview`, { params, frame }),
  projects: () => get<{ projects: Project[]; defaultId: string }>('/api/projects'),
  createProject: (name: string, copySettingsFrom?: string) => post<{ project: Project }>('/api/projects', { name, copySettingsFrom }),
  patchProject: (id: string, patch: { name?: string; selectedClipId?: string | null; settings?: unknown }) => request<{ project: Project }>('PATCH', `/api/projects/${id}`, patch),
  deleteProject: (id: string, deleteFiles: boolean) => request<{ ok: boolean; removedClips: number }>('DELETE', `/api/projects/${id}${deleteFiles ? '?deleteFiles=1' : ''}`),
  presets: () => get<{ presets: Preset[] }>('/api/presets'),
  savePreset: (preset: { name: string; draft: unknown; refine?: unknown; autoRefine?: boolean }) => post<{ preset: Preset }>('/api/presets', preset),
  deletePreset: (id: string) => request<{ ok: boolean }>('DELETE', `/api/presets/${id}`),
  passes: (clipId?: string) => get<{ runs: PassRun[] }>(`/api/passes${clipId ? `?clip=${clipId}` : ''}`),
  startPasses: (clipId: string, params: Partial<PassParams>) => post<{ run: PassRun }>('/api/passes', { clipId, params }),
  cancelPasses: (id: string) => post<{ ok: boolean }>(`/api/passes/${id}/cancel`, {}),
  removePasses: (id: string, deleteFiles: boolean) => request<{ ok: boolean }>('DELETE', `/api/passes/${id}${deleteFiles ? '?deleteFiles=1' : ''}`),
  revealPasses: (id: string) => post<{ ok: boolean; path: string }>(`/api/passes/${id}/reveal`, {}),
  hintKey: (clipId: string, frame: number, key: HintKeyParams) => post<HintKeyResult>(`/api/clips/${clipId}/hint-mate/key`, { frame, key }),
  hintKeyApply: (clipId: string, kind: 'first_frame' | 'video', frame: number, key: HintKeyParams) => post<{ hint: HintAsset; clip: ClipInfo; frames?: number }>(`/api/clips/${clipId}/hint-mate/key-apply`, { kind, frame, key }),
  hintDepth: (clipId: string, runId: string, frame: number, key: HintDepthParams) => post<HintKeyResult>(`/api/clips/${clipId}/hint-mate/depth`, { runId, frame, key }),
  hintDepthApply: (clipId: string, runId: string, kind: 'first_frame' | 'video', frame: number, key: HintDepthParams) => post<{ hint: HintAsset; clip: ClipInfo; frames?: number }>(`/api/clips/${clipId}/hint-mate/depth-apply`, { runId, kind, frame, key }),
  hintSelect: (clipId: string, frame: number, method: 'wand' | 'sam2' | 'sam3', points: { x: number; y: number; label: 0 | 1 }[], tolerance: number, text?: string) =>
    post<HintKeyResult & { method: string }>(`/api/clips/${clipId}/hint-mate/select`, { frame, method, points, text, key: { tolerance } }),
  licences: () => get<{ sam3: boolean }>('/api/licences'),
  setLicence: (modelId: string, accepted: boolean) => request<{ id: string; licenceAccepted: boolean }>('PUT', `/api/models/${modelId}/licence`, { accepted }),
  hfToken: () => get<HfTokenStatus>('/api/hf-token'),
  saveHfToken: (token: string) => request<HfTokenStatus & { verified: boolean; user?: string; note?: string }>('PUT', '/api/hf-token', { token }),
  removeHfToken: () => request<HfTokenStatus>('DELETE', '/api/hf-token'),
  keyframes: (clipId: string) => get<{ frames: number[] }>(`/api/clips/${clipId}/hint-mate/keyframes`),
  deleteKeyframe: (clipId: string, frame: number) => request<{ frames: number[] }>('DELETE', `/api/clips/${clipId}/hint-mate/keyframes/${frame}`),
  propagateHint: (clipId: string) => post<{ hint: HintAsset; clip: ClipInfo; keyframes: number }>(`/api/clips/${clipId}/hint-mate/propagate`, {}),
  hintSample: (clipId: string, frame: number, x: number, y: number) => post<{ r: number; g: number; b: number }>(`/api/clips/${clipId}/hint-mate/sample`, { frame, x, y }),
  takeToHint: (jobId: string, source: 'raw' | 'refined') => post<{ hint: HintAsset; clip: ClipInfo }>(`/api/jobs/${jobId}/take-to-hint`, { source }),
  integrations: () => get<{ integrations: IntegrationDoc[] }>('/api/integrations'),
  licenses: () => get<LicenseData>('/api/licenses'),
};

/** Upload a file with progress. The server stores it and returns JSON. */
export function uploadFile<T>(
  url: string,
  file: File,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onerror = () => reject(new ApiFailure('The upload was interrupted. Check that the server is still running.', 0));
    xhr.onabort = () => reject(new ApiFailure('Upload cancelled.', 0));
    xhr.onload = () => {
      let data: Partial<ApiError> & Record<string, unknown> = {};
      try {
        data = JSON.parse(xhr.responseText || '{}');
      } catch {
        /* ignore */
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data as T);
      else reject(new ApiFailure((data.error as string) ?? `Upload failed (${xhr.status}).`, xhr.status));
    };
    signal?.addEventListener('abort', () => xhr.abort());
    xhr.send(file);
  });
}

export const frameUploadUrl = (clipId: string, index: number, name: string) =>
  `/api/clips/${clipId}/frames?index=${index}&name=${encodeURIComponent(name)}`;
export const clipUploadUrl = (name: string, project?: string | null) => `/api/clips?name=${encodeURIComponent(name)}${project ? `&project=${project}` : ''}`;
export const hintUploadUrl = (clipId: string, kind: HintAsset['kind'], name: string, replace = false) =>
  `/api/clips/${clipId}/hints?kind=${kind}&name=${encodeURIComponent(name)}${replace ? '&replace=1' : ''}`;
