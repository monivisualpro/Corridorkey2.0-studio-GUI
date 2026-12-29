import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import type { AppConfig, CommercialUse, ModelCategory, ModelInfo, ModelsStatus } from '../shared/types';
import { DATA_DIR, ensureDir, isInside, isWindows } from './env';

// ------------------------------------------------------------------ catalogue
// Sources and pinned revisions mirror engine/CorridorKey2.0/scripts/download_weights.py
// so the GUI fetches exactly what the upstream script would.
const CRADIO_REVISION = 'c0457f5dc26ca145f954cd4fc5bb6114e5705ad8';
const MOGE_REVISION = 'ca5f0e07ff01d3e5a364c1d954ed12ee1814b368';
const RVM_FILE = 'pretrain_rvm_small16_256_204031069.npz';
const RVM_URL = `https://storage.googleapis.com/representations4d/checkpoints/${RVM_FILE}`;
const RVM_MD5_B64 = 'ZJb6kj8+tasiJbVeplXu7Q==';

export interface CatalogFile {
  /** Path relative to the entry's destination folder. */
  rel: string;
  url: string;
  size?: number;
  sha256?: string;
  md5b64?: string;
}

export interface CatalogEntry {
  id: string;
  name: string;
  category: ModelCategory;
  description: string;
  publisher: string;
  license: string;
  /** Whether the weights may be used for paid work. 'terms' = yes, under the licence's conditions. */
  commercial: CommercialUse;
  commercialNote: string;
  licenseUrl: string;
  sourceUrl: string;
  /** Folder relative to the engine folder. */
  destDir: string;
  approxBytes: number;
  /** Hugging Face repo listing, resolved at download time. */
  hf?: { repo: string; revision: string; only?: string[]; ignore?: RegExp };
  /** Fixed file list for non-HF hosts. */
  files?: CatalogFile[];
  /** Files that, when present, prove a manual / pre-existing install. */
  markers: string[];
}

export const CATALOG: CatalogEntry[] = [
  {
    id: 'corridorkey_v2',
    name: 'CorridorKey 2.0 weights',
    category: 'core',
    description: 'The dual-stage keying transformer by Zachary Harris and Corridor Digital.',
    publisher: 'Corridor Digital',
    license: 'Corridor Key Licence 2.0 (CC BY-NC-SA 4.0 + terms)',
    commercial: 'terms',
    commercialNote: 'Commercial projects are allowed and the results are yours. The tool and weights may not be resold, offered as a paid service or built into commercial software without written permission; organisations over US$20M revenue need plugin seats.',
    licenseUrl: 'https://huggingface.co/nikopueringer/CorridorKey2.0',
    sourceUrl: 'https://huggingface.co/nikopueringer/CorridorKey2.0',
    destDir: 'weights',
    approxBytes: 2_661_698_720,
    hf: { repo: 'nikopueringer/CorridorKey2.0', revision: 'main', only: ['corridorkey_v2.safetensors'] },
    markers: ['corridorkey_v2.safetensors'],
  },
  {
    id: 'foundation_stats',
    name: 'Foundation statistics',
    category: 'core',
    description: 'Channel statistics used to normalise the C-RADIO and MoGe features.',
    publisher: 'Corridor Digital',
    license: 'Corridor Key Licence 2.0 (CC BY-NC-SA 4.0 + terms)',
    commercial: 'terms',
    commercialNote: "Part of CorridorKey's weights: same conditions as the CorridorKey model.",
    licenseUrl: 'https://huggingface.co/nikopueringer/CorridorKey2.0',
    sourceUrl: 'https://huggingface.co/nikopueringer/CorridorKey2.0',
    destDir: 'weights',
    approxBytes: 18_864,
    hf: { repo: 'nikopueringer/CorridorKey2.0', revision: 'main', only: ['foundation_stats.safetensors'] },
    markers: ['foundation_stats.safetensors'],
  },
  {
    id: 'cradio',
    name: 'NVIDIA C-RADIOv4-SO400M',
    category: 'foundation',
    description: 'Frozen vision backbone that gives the keyer its semantic understanding.',
    publisher: 'NVIDIA Corporation',
    license: 'NVIDIA Open Model License',
    commercial: 'terms',
    commercialNote: 'Commercial use is allowed under the NVIDIA Open Model License; read its conditions.',
    licenseUrl: 'https://developer.download.nvidia.com/licenses/nvidia-open-model-license-agreement-june-2024.pdf',
    sourceUrl: 'https://huggingface.co/nvidia/C-RADIOv4-SO400M',
    destDir: 'vfms/cradio/C-RADIOv4-SO400M',
    approxBytes: 1_800_000_000,
    hf: { repo: 'nvidia/C-RADIOv4-SO400M', revision: CRADIO_REVISION, ignore: /\.pth\.tar$/ },
    markers: ['model.safetensors', 'config.json'],
  },
  {
    id: 'moge',
    name: 'Microsoft MoGe-2 ViT-B',
    category: 'geometry',
    description: 'Frozen geometry model that supplies surface normals and depth cues.',
    publisher: 'Microsoft Corporation',
    license: 'MIT',
    commercial: 'yes',
    commercialNote: 'MIT: free for commercial use.',
    licenseUrl: 'https://github.com/microsoft/MoGe/blob/main/LICENSE',
    sourceUrl: 'https://huggingface.co/Ruicheng/moge-2-vitb-normal',
    destDir: 'vfms/moge',
    approxBytes: 419_110_160,
    hf: { repo: 'Ruicheng/moge-2-vitb-normal', revision: MOGE_REVISION, only: ['model.pt'] },
    markers: ['model.pt'],
  },
  {
    id: 'rvm',
    name: 'DeepMind RVM (small)',
    category: 'recurrent',
    description: 'Recurrent video model that keeps the matte steady from frame to frame.',
    publisher: 'Google DeepMind',
    license: 'Apache-2.0 (code) / CC BY 4.0 (weights)',
    commercial: 'yes',
    commercialNote: 'Apache-2.0 code and CC BY 4.0 weights: free for commercial use with attribution.',
    licenseUrl: 'https://github.com/google-deepmind/representations4d',
    sourceUrl: 'https://github.com/google-deepmind/representations4d',
    destDir: 'vfms/rvm',
    approxBytes: 270_086_372,
    files: [{ rel: RVM_FILE, url: RVM_URL, md5b64: RVM_MD5_B64 }],
    markers: [RVM_FILE],
  },
  // ---- optional: used only by Hint Mate and Passes, never by a render
  {
    id: 'sam2_small',
    name: 'Meta SAM 2.1 (small)',
    category: 'optional',
    description: 'Click-to-select for Hint Mate: click the subject and get a mask. Needs the Python package "sam2" in the engine environment (pip install sam2).',
    publisher: 'Meta AI',
    license: 'Apache-2.0',
    commercial: 'yes',
    commercialNote: 'Apache-2.0: free for commercial use.',
    licenseUrl: 'https://github.com/facebookresearch/sam2/blob/main/LICENSE',
    sourceUrl: 'https://github.com/facebookresearch/sam2',
    destDir: 'vfms/sam2',
    approxBytes: 184_309_650,
    files: [{ rel: 'sam2.1_hiera_small.pt', url: 'https://dl.fbaipublicfiles.com/segment_anything_2/092824/sam2.1_hiera_small.pt' }],
    markers: ['sam2.1_hiera_small.pt'],
  },
  {
    id: 'da3_metric_large',
    name: 'Depth Anything 3, metric (large)',
    category: 'optional',
    description: 'An alternative depth model for the Depth, Normal and AO passes: metric depth in metres from one image. Needs the Python package "depth-anything-3" in the engine environment (pip install depth-anything-3).',
    publisher: 'ByteDance Seed',
    license: 'Apache-2.0',
    commercial: 'yes',
    commercialNote: 'Apache-2.0: free for commercial use.',
    licenseUrl: 'https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/LICENSE',
    sourceUrl: 'https://huggingface.co/depth-anything/DA3METRIC-LARGE',
    destDir: 'vfms/da3-metric-large',
    approxBytes: 1_400_000_000,
    hf: { repo: 'depth-anything/DA3METRIC-LARGE', revision: 'main', ignore: /\.(bin|ckpt|onnx|msgpack|h5)$/ },
    markers: ['config.json'],
  },
  {
    id: 'da2_small',
    name: 'Depth Anything V2, small',
    category: 'optional',
    description: 'Relative depth (no real distances) for the Depth, Normal and AO passes: small and quick. Needs the Python package "transformers" in the engine environment (pip install transformers).',
    publisher: 'HKU and TikTok',
    license: 'Apache-2.0',
    commercial: 'yes',
    commercialNote: 'Apache-2.0: free for commercial use.',
    licenseUrl: 'https://huggingface.co/depth-anything/Depth-Anything-V2-Small-hf',
    sourceUrl: 'https://huggingface.co/depth-anything/Depth-Anything-V2-Small-hf',
    destDir: 'vfms/da2-small',
    approxBytes: 100_000_000,
    hf: { repo: 'depth-anything/Depth-Anything-V2-Small-hf', revision: 'main', ignore: /\.(bin|ckpt|onnx|msgpack|h5)$/ },
    markers: ['config.json'],
  },
  {
    id: 'da2_base',
    name: 'Depth Anything V2, base',
    category: 'optional',
    description: 'Relative depth (no real distances), better detail than small. Needs the Python package "transformers" in the engine environment (pip install transformers).',
    publisher: 'HKU and TikTok',
    license: 'CC BY-NC 4.0',
    commercial: 'no',
    commercialNote: 'Non-commercial licence (CC BY-NC 4.0): not for paid or commercial work. For commercial work use MoGe-2, Depth Anything 3 or Depth Anything V2 small.',
    licenseUrl: 'https://huggingface.co/depth-anything/Depth-Anything-V2-Base-hf',
    sourceUrl: 'https://huggingface.co/depth-anything/Depth-Anything-V2-Base-hf',
    destDir: 'vfms/da2-base',
    approxBytes: 390_000_000,
    hf: { repo: 'depth-anything/Depth-Anything-V2-Base-hf', revision: 'main', ignore: /\.(bin|ckpt|onnx|msgpack|h5)$/ },
    markers: ['config.json'],
  },
  {
    id: 'da2_large',
    name: 'Depth Anything V2, large',
    category: 'optional',
    description: 'Relative depth (no real distances), the most detailed of the three. Needs the Python package "transformers" in the engine environment (pip install transformers).',
    publisher: 'HKU and TikTok',
    license: 'CC BY-NC 4.0',
    commercial: 'no',
    commercialNote: 'Non-commercial licence (CC BY-NC 4.0): not for paid or commercial work. For commercial work use MoGe-2, Depth Anything 3 or Depth Anything V2 small.',
    licenseUrl: 'https://huggingface.co/depth-anything/Depth-Anything-V2-Large-hf',
    sourceUrl: 'https://huggingface.co/depth-anything/Depth-Anything-V2-Large-hf',
    destDir: 'vfms/da2-large',
    approxBytes: 1_340_000_000,
    hf: { repo: 'depth-anything/Depth-Anything-V2-Large-hf', revision: 'main', ignore: /\.(bin|ckpt|onnx|msgpack|h5)$/ },
    markers: ['config.json'],
  },
  {
    id: 'marigold_iid_lighting',
    name: 'Marigold IID, lighting v1.1',
    category: 'optional',
    description: 'Better Flat colour and Specular passes: splits a picture into albedo, shading and non-diffuse residual. Needs the Python packages "diffusers" and "accelerate" (pip install diffusers accelerate). Large download.',
    publisher: 'ETH Zurich, Photogrammetry and Remote Sensing',
    license: 'CreativeML Open RAIL++-M',
    commercial: 'terms',
    commercialNote: 'Commercial use is allowed, with use-based restrictions (it may not be used for the purposes the licence lists as prohibited). Read the licence.',
    licenseUrl: 'https://huggingface.co/prs-eth/marigold-iid-lighting-v1-1/blob/main/LICENSE.md',
    sourceUrl: 'https://huggingface.co/prs-eth/marigold-iid-lighting-v1-1',
    destDir: 'vfms/marigold-iid-lighting',
    approxBytes: 5_500_000_000,
    hf: { repo: 'prs-eth/marigold-iid-lighting-v1-1', revision: 'main', ignore: /\.(bin|ckpt|onnx|msgpack|h5)$/ },
    markers: ['model_index.json'],
  },
  {
    id: 'marigold_iid_appearance',
    name: 'Marigold IID, appearance v1.1',
    category: 'optional',
    description: 'Roughness and Metallic passes: estimates the material of what is in the picture. Needs the Python packages "diffusers" and "accelerate". Large download.',
    publisher: 'ETH Zurich, Photogrammetry and Remote Sensing',
    license: 'CreativeML Open RAIL++-M',
    commercial: 'terms',
    commercialNote: 'Commercial use is allowed, with use-based restrictions (it may not be used for the purposes the licence lists as prohibited). Read the licence.',
    licenseUrl: 'https://huggingface.co/prs-eth/marigold-iid-appearance-v1-1/blob/main/LICENSE.md',
    sourceUrl: 'https://huggingface.co/prs-eth/marigold-iid-appearance-v1-1',
    destDir: 'vfms/marigold-iid-appearance',
    approxBytes: 5_500_000_000,
    hf: { repo: 'prs-eth/marigold-iid-appearance-v1-1', revision: 'main', ignore: /\.(bin|ckpt|onnx|msgpack|h5)$/ },
    markers: ['model_index.json'],
  },
];

/** Optional models whose licence is not plain permissive need the person's confirmation before they download. */
export const needsAcceptance = (e: { category: string; commercial: string }) => e.category === 'optional' && e.commercial !== 'yes';

// ------------------------------------------------------------------- helpers
interface Manifest {
  files: { rel: string; size: number; sha256?: string; md5b64?: string }[];
  completedAt: string;
  verified: boolean;
}

const LISTING_CACHE = () => path.join(DATA_DIR, 'model-listing-cache.json');

function readListingCache(): Record<string, CatalogFile[]> {
  try {
    return JSON.parse(fs.readFileSync(LISTING_CACHE(), 'utf-8'));
  } catch {
    return {};
  }
}

function writeListingCache(cache: Record<string, CatalogFile[]>): void {
  try {
    ensureDir(DATA_DIR);
    fs.writeFileSync(LISTING_CACHE(), JSON.stringify(cache));
  } catch {
    /* cache is best effort */
  }
}

export function entryDir(cfg: AppConfig, e: CatalogEntry): string {
  return path.join(cfg.engineDir, ...e.destDir.split('/'));
}

const manifestPath = (cfg: AppConfig, e: CatalogEntry) =>
  path.join(entryDir(cfg, e), `.ck-manifest-${e.id}.json`);

function fileSize(p: string): number {
  try {
    return fs.statSync(p).size;
  } catch {
    return -1;
  }
}

function readManifest(cfg: AppConfig, e: CatalogEntry): Manifest | null {
  try {
    return JSON.parse(fs.readFileSync(manifestPath(cfg, e), 'utf-8')) as Manifest;
  } catch {
    return null;
  }
}

export interface InstallState {
  complete: boolean;
  verified: boolean | null;
  partBytes: number;
  completeBytes: number;
}

/** Look at the disk and decide whether an entry is installed. */
export function installState(cfg: AppConfig, e: CatalogEntry): InstallState {
  const dir = entryDir(cfg, e);
  const m = readManifest(cfg, e);
  if (m) {
    const ok = m.files.every((f) => fileSize(path.join(dir, f.rel)) === f.size);
    if (ok) {
      return {
        complete: true,
        verified: m.verified ? true : null,
        partBytes: 0,
        completeBytes: m.files.reduce((a, f) => a + f.size, 0),
      };
    }
  }
  const markerSizes = e.markers.map((r) => fileSize(path.join(dir, r)));
  if (markerSizes.every((s) => s > 0)) {
    return { complete: true, verified: null, partBytes: 0, completeBytes: markerSizes.reduce((a, b) => a + b, 0) };
  }
  let part = 0;
  let done = 0;
  const walk = (d: string, depth: number) => {
    let items: fs.Dirent[] = [];
    try {
      items = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const it of items) {
      const p = path.join(d, it.name);
      if (it.isDirectory() && depth < 3) walk(p, depth + 1);
      else if (it.isFile() && it.name.endsWith('.part')) part += Math.max(0, fileSize(p));
      else if (it.isFile() && !it.name.startsWith('.ck-')) done += Math.max(0, fileSize(p));
    }
  };
  walk(dir, 0);
  return { complete: false, verified: null, partBytes: part, completeBytes: done };
}

/** Whether every model the engine needs is on disk. Used by the pre-render check. */
export function missingModels(cfg: AppConfig): string[] {
  return CATALOG.filter((e) => e.category !== 'optional' && !installState(cfg, e).complete).map((e) => e.name);
}

async function freeDiskBytes(dir: string): Promise<number | null> {
  try {
    let probe = dir;
    while (!fs.existsSync(probe)) {
      const up = path.dirname(probe);
      if (up === probe) break;
      probe = up;
    }
    const s = await fs.promises.statfs(probe);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
}

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

function describeHttp(status: number, url: string, tokenSent = false, hfHost = ''): string {
  if ((status === 401 || status === 403) && hfHost && new URL(url).host === hfHost) {
    return tokenSent
      ? `Hugging Face refused the request even with your token (HTTP ${status}). Open the model's page while signed in to the same account and accept its licence or request access, and check that the token has read access.`
      : `Hugging Face asks for a login (HTTP ${status}). This model is gated: create a free token, paste it under "Hugging Face access" on this page, and accept the model's licence on its Hugging Face page.`;
  }
  if (status === 401 || status === 403)
    return `The host refused access (HTTP ${status}). The model may need a login or licence acceptance at ${new URL(url).host}.`;
  if (status === 404) return `The file was not found (HTTP 404) at ${new URL(url).host}.`;
  if (status === 429) return 'The host is rate limiting requests (HTTP 429).';
  return `The host answered HTTP ${status}.`;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      resolve();
    });
  });

async function hashFile(file: string, algo: 'sha256' | 'md5', signal?: AbortSignal): Promise<string> {
  const h = createHash(algo);
  await pipeline(fs.createReadStream(file), async function* (src) {
    for await (const chunk of src) {
      h.update(chunk as Buffer);
      yield chunk;
    }
  }, async function (sink) {
    for await (const _ of sink) void _;
  }, { signal });
  return algo === 'md5' ? h.digest('base64') : h.digest('hex');
}

// -------------------------------------------------------------------- tasks
type StopReason = 'pause' | 'cancel' | 'shutdown';

interface Task {
  id: string;
  state: 'queued' | 'running' | 'paused' | 'error';
  total: number;
  totalIsEstimate: boolean;
  done: number;
  speed: number;
  detail?: string;
  error?: string;
  controller?: AbortController;
  stop?: StopReason;
  bytesAtLastTick: number;
}

export interface DownloadTuning {
  maxParallel: number;
  maxRetries: number;
  retryBaseMs: number;
}

export class LicenceNotAccepted extends Error {}

export class ModelManager {
  private tasks = new Map<string, Task>();
  private queue: string[] = [];
  private listing = readListingCache();
  private ticker: NodeJS.Timeout | null = null;
  private tuning: DownloadTuning = { maxParallel: 2, maxRetries: 6, retryBaseMs: 1500 };

  constructor(
    private getConfig: () => AppConfig,
    tuning?: Partial<DownloadTuning>,
    private catalog: CatalogEntry[] = CATALOG,
    private getToken: () => string | null = () => null,
    private acks: { has(id: string): boolean } = { has: () => true },
  ) {
    Object.assign(this.tuning, tuning);
  }

  allIds(): string[] {
    return this.catalog.filter((e) => e.category !== 'optional').map((e) => e.id);
  }

  // ---------------------------------------------------------------- status
  async status(): Promise<ModelsStatus> {
    const cfg = this.getConfig();
    const models: ModelInfo[] = this.catalog.map((e) => this.describe(cfg, e));
    const needed = models.filter((m) => m.category !== 'optional');
    const totalBytes = needed.reduce((a, m) => a + m.totalBytes, 0);
    const downloadedBytes = needed.reduce(
      (a, m) => a + (m.status === 'downloaded' ? m.totalBytes : Math.min(m.progressBytes, m.totalBytes)),
      0,
    );
    const real = (p: string) => {
      try {
        return fs.realpathSync(p);
      } catch {
        return p;
      }
    };
    const isLink = (p: string) => {
      try {
        return fs.lstatSync(p).isSymbolicLink();
      } catch {
        return false;
      }
    };
    const weights = path.join(cfg.engineDir, 'weights');
    const vfms = path.join(cfg.engineDir, 'vfms');
    return {
      models,
      totalBytes,
      downloadedBytes,
      percentage: totalBytes ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100)) : 0,
      isComplete: needed.every((m) => m.status === 'downloaded'),
      freeDiskBytes: await freeDiskBytes(cfg.engineDir),
      paths: {
        engineDir: cfg.engineDir,
        weightsPath: weights,
        vfmsPath: vfms,
        weightsRealPath: real(weights),
        vfmsRealPath: real(vfms),
        weightsIsLink: isLink(weights),
        vfmsIsLink: isLink(vfms),
      },
    };
  }

  private describe(cfg: AppConfig, e: CatalogEntry): ModelInfo {
    const task = this.tasks.get(e.id);
    const disk = installState(cfg, e);
    const cached = this.listing[e.id];
    const knownTotal = cached ? cached.reduce((a, f) => a + (f.size ?? 0), 0) : 0;
    const totalBytes = task?.total || knownTotal || (disk.complete ? disk.completeBytes : 0) || e.approxBytes;
    const sizeIsEstimate = !(task && !task.totalIsEstimate) && !knownTotal && !disk.complete;

    let status: ModelInfo['status'] = 'not_downloaded';
    let progress = 0;
    let detail: string | undefined;
    let error: string | undefined;
    let speed = 0;

    if (task) {
      progress = task.done;
      detail = task.detail;
      error = task.error;
      speed = task.speed;
      status =
        task.state === 'running' ? 'downloading'
        : task.state === 'queued' ? 'queued'
        : task.state === 'paused' ? 'paused'
        : 'error';
    } else if (disk.complete) {
      status = 'downloaded';
      progress = totalBytes;
    } else if (disk.partBytes > 0) {
      status = 'paused';
      progress = disk.partBytes + disk.completeBytes;
      detail = 'Partial download kept on disk';
    }
    const remaining = Math.max(0, totalBytes - progress);
    return {
      id: e.id,
      name: e.name,
      category: e.category,
      description: e.description,
      publisher: e.publisher,
      license: e.license,
      commercial: e.commercial,
      commercialNote: e.commercialNote,
      needsAcceptance: needsAcceptance(e),
      licenceAccepted: !needsAcceptance(e) || this.acks.has(e.id),
      licenseUrl: e.licenseUrl,
      sourceUrl: e.sourceUrl,
      destination: `${e.destDir}/`,
      fileCount: cached?.length ?? e.files?.length ?? e.hf?.only?.length ?? 1,
      totalBytes,
      sizeIsEstimate,
      progressBytes: progress,
      status,
      speedBytesPerSec: speed,
      etaSeconds: speed > 0 ? Math.ceil(remaining / speed) : 0,
      error,
      detail,
      verified: disk.complete ? disk.verified : null,
    };
  }

  // --------------------------------------------------------------- control
  start(ids: string[]): { started: string[]; unknown: string[] } {
    const started: string[] = [];
    const unknown: string[] = [];
    for (const id of ids) {
      const entry = this.catalog.find((e) => e.id === id);
      if (!entry) {
        unknown.push(id);
        continue;
      }
      if (needsAcceptance(entry) && !this.acks.has(entry.id)) {
        throw new LicenceNotAccepted(`${entry.name} has a ${entry.commercial === 'no' ? 'non-commercial' : 'restricted'} licence (${entry.license}). Read it, tick "I have read the licence" on its card, then download.`);
      }
      const existing = this.tasks.get(id);
      if (existing && (existing.state === 'running' || existing.state === 'queued')) continue;
      if (!existing && installState(this.getConfig(), entry).complete) continue;
      this.tasks.set(id, {
        id,
        state: 'queued',
        total: 0,
        totalIsEstimate: true,
        done: 0,
        speed: 0,
        bytesAtLastTick: 0,
        detail: 'Waiting for a free download slot',
      });
      this.queue.push(id);
      started.push(id);
    }
    this.ensureTicker();
    this.pump();
    return { started, unknown };
  }

  pause(id: string): boolean {
    const t = this.tasks.get(id);
    if (!t) return false;
    if (t.state === 'queued') {
      this.queue = this.queue.filter((q) => q !== id);
      t.state = 'paused';
      t.detail = 'Paused';
      return true;
    }
    if (t.state !== 'running') return false;
    t.stop = 'pause';
    t.controller?.abort();
    return true;
  }

  resume(id: string): boolean {
    const t = this.tasks.get(id);
    if (t && (t.state === 'running' || t.state === 'queued')) return true;
    this.tasks.delete(id);
    return this.start([id]).started.length > 0;
  }

  cancel(id: string): boolean {
    const cfg = this.getConfig();
    const entry = this.catalog.find((e) => e.id === id);
    if (!entry) return false;
    const t = this.tasks.get(id);
    this.queue = this.queue.filter((q) => q !== id);
    if (t?.state === 'running') {
      t.stop = 'cancel';
      t.controller?.abort();
    } else {
      this.tasks.delete(id);
      this.removePartFiles(cfg, entry);
    }
    return true;
  }

  async shutdown(): Promise<void> {
    for (const t of this.tasks.values()) {
      t.stop = 'shutdown';
      t.controller?.abort();
    }
    if (this.ticker) clearInterval(this.ticker);
  }

  isBusy(): boolean {
    return [...this.tasks.values()].some((t) => t.state === 'running' || t.state === 'queued');
  }

  private removePartFiles(cfg: AppConfig, e: CatalogEntry): void {
    const walk = (d: string) => {
      let items: fs.Dirent[] = [];
      try {
        items = fs.readdirSync(d, { withFileTypes: true });
      } catch {
        return;
      }
      for (const it of items) {
        const p = path.join(d, it.name);
        if (it.isDirectory()) walk(p);
        else if (it.name.endsWith('.part')) fs.rmSync(p, { force: true });
      }
    };
    walk(entryDir(cfg, e));
  }

  private ensureTicker(): void {
    if (this.ticker) return;
    this.ticker = setInterval(() => {
      for (const t of this.tasks.values()) {
        if (t.state !== 'running') {
          t.speed = 0;
          continue;
        }
        const delta = t.done - t.bytesAtLastTick;
        t.bytesAtLastTick = t.done;
        // exponential moving average keeps the number readable
        t.speed = t.speed === 0 ? delta : t.speed * 0.6 + delta * 0.4;
      }
    }, 1000);
    this.ticker.unref();
  }

  private pump(): void {
    const running = [...this.tasks.values()].filter((t) => t.state === 'running').length;
    let slots = this.tuning.maxParallel - running;
    while (slots > 0 && this.queue.length > 0) {
      const id = this.queue.shift()!;
      const t = this.tasks.get(id);
      const entry = this.catalog.find((e) => e.id === id);
      if (!t || !entry || t.state !== 'queued') continue;
      slots--;
      t.state = 'running';
      t.detail = 'Preparing download';
      void this.runTask(t, entry).finally(() => this.pump());
    }
  }

  /** The Hugging Face token, but only for requests to the Hugging Face address the app is set to. */
  private authHeaders(url: string): Record<string, string> {
    const token = this.getToken();
    if (!token) return {};
    try {
      return new URL(url).host === new URL(this.getConfig().hfEndpoint).host ? { Authorization: `Bearer ${token}` } : {};
    } catch {
      return {};
    }
  }

  private hfHost(): string {
    try {
      return new URL(this.getConfig().hfEndpoint).host;
    } catch {
      return '';
    }
  }

  // -------------------------------------------------------------- download
  private async resolveFiles(cfg: AppConfig, e: CatalogEntry, signal: AbortSignal, allowFallback = true): Promise<CatalogFile[]> {
    if (e.files) return e.files;
    const hf = e.hf!;
    const base = cfg.hfEndpoint.replace(/\/+$/, '');
    const url = `${base}/api/models/${hf.repo}/tree/${hf.revision}?recursive=true`;
    try {
      const auth = this.authHeaders(url);
      const res = await fetch(url, { signal, headers: { 'User-Agent': 'CorridorKey-Studio/2.1', ...auth } });
      if (!res.ok) throw new HttpError(res.status, describeHttp(res.status, url, !!auth.Authorization, this.hfHost()));
      const items = (await res.json()) as {
        type: string;
        path: string;
        size?: number;
        lfs?: { oid?: string; size?: number };
      }[];
      const files = items
        .filter((i) => i.type === 'file')
        .filter((i) => !hf.only || hf.only.includes(i.path))
        .filter((i) => !hf.ignore || !hf.ignore.test(i.path))
        .map<CatalogFile>((i) => ({
          rel: i.path,
          url: `${base}/${hf.repo}/resolve/${hf.revision}/${i.path.split('/').map(encodeURIComponent).join('/')}`,
          size: i.lfs?.size ?? i.size,
          sha256: i.lfs?.oid,
        }));
      if (files.length === 0) throw new Error('The host returned an empty file list.');
      if (hf.only && files.length !== hf.only.length) {
        throw new Error(`Expected ${hf.only.join(', ')} but the host listed ${files.map((f) => f.rel).join(', ') || 'nothing'}.`);
      }
      this.listing[e.id] = files;
      writeListingCache(this.listing);
      return files;
    } catch (err) {
      if (signal.aborted || !allowFallback) throw err;
      // Offline fallback: a previous listing, or a fixed file name we already know.
      if (this.listing[e.id]) return this.listing[e.id];
      if (hf.only) {
        return hf.only.map((rel) => ({
          rel,
          url: `${base}/${hf.repo}/resolve/${hf.revision}/${rel}`,
        }));
      }
      throw new Error(`Could not list ${hf.repo} on ${new URL(base).host}: ${(err as Error).message}`);
    }
  }

  private async runTask(t: Task, e: CatalogEntry): Promise<void> {
    const cfg = this.getConfig();
    const controller = new AbortController();
    t.controller = controller;
    t.stop = undefined;
    t.error = undefined;
    try {
      const files = await this.resolveFiles(cfg, e, controller.signal);
      const dir = entryDir(cfg, e);
      ensureDir(dir);

      const known = files.every((f) => typeof f.size === 'number');
      t.total = known ? files.reduce((a, f) => a + (f.size ?? 0), 0) : e.approxBytes;
      t.totalIsEstimate = !known;
      t.done = files.reduce((a, f) => {
        const dest = path.join(dir, f.rel);
        const sz = fileSize(dest);
        if (sz > 0 && (f.size === undefined || sz === f.size)) return a + sz;
        return a + Math.max(0, fileSize(`${dest}.part`));
      }, 0);
      t.bytesAtLastTick = t.done;

      const need = Math.max(0, t.total - t.done);
      const free = await freeDiskBytes(dir);
      if (free !== null && free < need + 256 * 1024 * 1024) {
        throw new Error(
          `Not enough free disk space: ${(need / 1024 ** 3).toFixed(1)} GB needed, ${(free / 1024 ** 3).toFixed(1)} GB available. Move the models folder to a larger drive.`,
        );
      }

      const manifest: Manifest = { files: [], completedAt: '', verified: false };
      for (const f of files) {
        const dest = path.join(dir, f.rel);
        ensureDir(path.dirname(dest));
        const outcome = await this.downloadFile(t, f, dest, controller.signal);
        manifest.files.push({ rel: f.rel, size: outcome.size, sha256: outcome.sha256, md5b64: outcome.md5b64 });
        // Small files without a published checksum are size-checked only; the model counts as
        // verified once every file that does have a checksum has passed it.
        if (outcome.checked) manifest.verified = true;
      }
      manifest.completedAt = new Date().toISOString();
      fs.writeFileSync(manifestPath(cfg, e), JSON.stringify(manifest, null, 2));
      this.tasks.delete(e.id);
    } catch (err) {
      const stop = t.stop;
      t.controller = undefined;
      t.speed = 0;
      if (stop === 'cancel') {
        this.tasks.delete(e.id);
        this.removePartFiles(cfg, e);
      } else if (stop === 'pause' || stop === 'shutdown') {
        t.state = 'paused';
        t.detail = 'Paused. Partial download kept on disk.';
      } else {
        t.state = 'error';
        t.error = (err as Error).message;
        t.detail = undefined;
      }
    }
  }

  private async downloadFile(
    t: Task,
    f: CatalogFile,
    dest: string,
    signal: AbortSignal,
  ): Promise<{ size: number; sha256?: string; md5b64?: string; checked: boolean }> {
    const part = `${dest}.part`;
    const existing = fileSize(dest);
    if (existing > 0 && (f.size === undefined || existing === f.size)) {
      // Already complete from an earlier run.
      return this.finalizeFile(t, f, dest, existing, signal, false);
    }

    let attempt = 0;
    for (;;) {
      try {
        let offset = Math.max(0, fileSize(part));
        if (f.size !== undefined && offset > f.size) {
          fs.rmSync(part, { force: true });
          offset = 0;
        }
        if (f.size !== undefined && offset === f.size) {
          fs.renameSync(part, dest);
          return this.finalizeFile(t, f, dest, offset, signal, true);
        }
        const headers: Record<string, string> = { 'User-Agent': 'CorridorKey-Studio/2.1', ...this.authHeaders(f.url) };
        if (offset > 0) headers.Range = `bytes=${offset}-`;
        t.detail = offset > 0 ? 'Resuming download' : 'Downloading';
        const res = await fetch(f.url, { headers, signal, redirect: 'follow' });

        if (res.status === 416) {
          // Our .part is not a valid prefix any more; start again cleanly.
          fs.rmSync(part, { force: true });
          t.done = Math.max(0, t.done - offset);
          continue;
        }
        if (!res.ok || !res.body) throw new HttpError(res.status, describeHttp(res.status, f.url, !!headers.Authorization, this.hfHost()));

        let append = offset > 0;
        if (offset > 0 && res.status !== 206) {
          // The server ignored Range, so we must restart from byte 0.
          t.done = Math.max(0, t.done - offset);
          append = false;
        }
        if (f.size === undefined) {
          const len = Number(res.headers.get('content-length'));
          if (Number.isFinite(len) && len > 0) {
            const total = len + (append ? offset : 0);
            f = { ...f, size: total };
          }
        }

        const counter = new Transform({
          transform(chunk, _enc, cb) {
            t.done += (chunk as Buffer).length;
            cb(null, chunk);
          },
        });
        await pipeline(
          Readable.fromWeb(res.body as never),
          counter,
          fs.createWriteStream(part, { flags: append ? 'a' : 'w' }),
          { signal },
        );

        const finalSize = fileSize(part);
        if (f.size !== undefined && finalSize !== f.size) {
          throw new Error(`The connection closed early (${finalSize} of ${f.size} bytes).`);
        }
        fs.renameSync(part, dest);
        return this.finalizeFile(t, f, dest, finalSize, signal, true);
      } catch (err) {
        if (signal.aborted) throw err;
        const fatal = err instanceof HttpError && err.status >= 400 && err.status < 500 && err.status !== 429 && err.status !== 408;
        if (fatal || (err as Error).message.startsWith('Checksum')) throw err;
        attempt++;
        if (attempt > this.tuning.maxRetries) {
          throw new Error(`Download failed after ${attempt} attempts: ${(err as Error).message}`);
        }
        const wait = Math.min(30_000, this.tuning.retryBaseMs * 2 ** (attempt - 1));
        t.detail = `Connection problem, retrying in ${Math.ceil(wait / 1000)} s (attempt ${attempt}/${this.tuning.maxRetries})`;
        await sleep(wait, signal);
        if (signal.aborted) throw err;
      }
    }
  }

  private async finalizeFile(
    t: Task,
    f: CatalogFile,
    dest: string,
    size: number,
    signal: AbortSignal,
    _freshlyDownloaded: boolean,
  ): Promise<{ size: number; sha256?: string; md5b64?: string; checked: boolean }> {
    let sha256: string | undefined;
    let md5b64: string | undefined;
    let checked = false;
    if (f.sha256) {
      t.detail = 'Verifying SHA-256';
      sha256 = await hashFile(dest, 'sha256', signal);
      if (sha256 !== f.sha256) {
        fs.rmSync(dest, { force: true });
        t.done = Math.max(0, t.done - size);
        throw new Error(`Checksum mismatch for ${f.rel}. The corrupt file was deleted; start the download again.`);
      }
      checked = true;
    } else if (f.md5b64) {
      t.detail = 'Verifying MD5';
      md5b64 = await hashFile(dest, 'md5', signal);
      if (md5b64 !== f.md5b64) {
        fs.rmSync(dest, { force: true });
        t.done = Math.max(0, t.done - size);
        throw new Error(`Checksum mismatch for ${f.rel}. The corrupt file was deleted; start the download again.`);
      }
      checked = true;
    }
    return { size, sha256, md5b64, checked };
  }

  // ---------------------------------------------------------------- verify
  async verify(id: string): Promise<{ ok: boolean; checked: number; problems: string[]; note?: string }> {
    const cfg = this.getConfig();
    const e = this.catalog.find((c) => c.id === id);
    if (!e) throw new Error('Unknown model.');
    if (this.tasks.has(id)) throw new Error('Finish or cancel the active download first.');
    const dir = entryDir(cfg, e);
    const problems: string[] = [];
    let checked = 0;
    const manifest = readManifest(cfg, e);

    let expected: CatalogFile[];
    if (manifest) {
      expected = manifest.files.map((m) => ({ rel: m.rel, url: '', size: m.size, sha256: m.sha256, md5b64: m.md5b64 }));
    } else if (e.files?.some((f) => f.sha256 || f.md5b64)) {
      expected = e.files;
    } else {
      // Installed by hand (or shipped with the engine): ask the publisher for the checksums.
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 20_000);
      try {
        expected = await this.resolveFiles(cfg, e, ac.signal, false);
      } catch (err) {
        const host = new URL(cfg.hfEndpoint).host;
        throw new Error(
          `Could not fetch the published checksums from ${host} (${ac.signal.aborted ? 'timed out' : (err as Error).message}). Check your internet connection or the download host on this page.`,
        );
      } finally {
        clearTimeout(timer);
      }
    }

    for (const f of expected) {
      const p = path.join(dir, f.rel);
      const size = fileSize(p);
      if (size < 0) {
        problems.push(`${f.rel} is missing.`);
        continue;
      }
      if (f.size !== undefined && size !== f.size) {
        problems.push(`${f.rel} has the wrong size (${size} bytes, expected ${f.size}).`);
        continue;
      }
      if (f.sha256) {
        checked++;
        if ((await hashFile(p, 'sha256')) !== f.sha256) problems.push(`${f.rel} failed the SHA-256 check. Delete it and download it again.`);
      } else if (f.md5b64) {
        checked++;
        if ((await hashFile(p, 'md5')) !== f.md5b64) problems.push(`${f.rel} failed the MD5 check. Delete it and download it again.`);
      }
    }

    const ok = problems.length === 0;
    if (ok && checked > 0 && !manifest) {
      // Promote a manually placed install to a verified one so the badge stays.
      const files = expected.map((f) => ({ rel: f.rel, size: fileSize(path.join(dir, f.rel)), sha256: f.sha256, md5b64: f.md5b64 }));
      fs.writeFileSync(
        manifestPath(cfg, e),
        JSON.stringify({ files, completedAt: new Date().toISOString(), verified: true } satisfies Manifest, null, 2),
      );
    }
    const note =
      ok && checked === 0
        ? 'File sizes match the published files. The host does not publish a checksum for small files, so the content itself could not be checked.'
        : undefined;
    return { ok, checked, problems, note };
  }

  // -------------------------------------------------------------- relocate
  /**
   * Move the weights/ and vfms/ folders to `targetRoot` and leave a link behind,
   * because the engine only looks for them inside its own folder.
   */
  async relocate(targetRoot: string): Promise<{ moved: string[]; targetRoot: string }> {
    const cfg = this.getConfig();
    if (this.isBusy()) throw new Error('Pause or cancel the running downloads before moving the models.');
    if (!targetRoot || typeof targetRoot !== 'string' || targetRoot.includes('\0')) {
      throw new Error('Choose a destination folder.');
    }
    if (!path.isAbsolute(targetRoot)) throw new Error('The destination must be a full path such as D:\\Models or /mnt/models.');
    const target = path.resolve(targetRoot);
    const engine = path.resolve(cfg.engineDir);
    const moved: string[] = [];

    for (const name of ['weights', 'vfms'] as const) {
      const link = path.join(engine, name);
      const dst = target === engine ? link : path.join(target, name);
      let realSrc = link;
      let isLink = false;
      try {
        isLink = fs.lstatSync(link).isSymbolicLink();
        if (isLink || fs.existsSync(link)) realSrc = fs.realpathSync(link);
      } catch {
        realSrc = link;
      }
      const srcExists = fs.existsSync(realSrc);

      if (target === engine) {
        // Moving back home: dissolve the link and bring the files with it.
        if (isLink && srcExists) {
          const tmp = `${link}.restoring`;
          fs.rmSync(link, { force: true, recursive: false });
          await fs.promises.cp(realSrc, tmp, { recursive: true });
          fs.renameSync(tmp, link);
          await fs.promises.rm(realSrc, { recursive: true, force: true });
          moved.push(name);
        }
        continue;
      }

      if (path.resolve(realSrc) === path.resolve(dst)) continue; // already there
      if (isInside(realSrc, dst) || isInside(dst, realSrc)) {
        throw new Error('The destination cannot be inside the current models folder (or the reverse).');
      }
      ensureDir(target);
      if (srcExists) {
        if (!fs.existsSync(dst)) {
          try {
            fs.renameSync(realSrc, dst);
          } catch {
            await fs.promises.cp(realSrc, dst, { recursive: true });
            await fs.promises.rm(realSrc, { recursive: true, force: true });
          }
        } else {
          await fs.promises.cp(realSrc, dst, { recursive: true, force: false, errorOnExist: false });
          await fs.promises.rm(realSrc, { recursive: true, force: true });
        }
        moved.push(name);
      } else {
        ensureDir(dst);
      }
      // Replace whatever is at the engine path with a link to the new home.
      try {
        fs.rmSync(link, { force: true, recursive: !isLink });
      } catch {
        /* already gone */
      }
      fs.symlinkSync(dst, link, isWindows ? 'junction' : 'dir');
    }
    return { moved, targetRoot: target };
  }
}
