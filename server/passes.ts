import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AI_PASS_KINDS, GEOMETRY_MODELS, PASS_KINDS, type AppConfig, type PassKind, type PassOutput, type PassParams, type PassRun } from '../shared/types';
import type { ClipStore } from './clips';
import { APP_ROOT, DATA_DIR, ensureDir, isWindows, safeFileName } from './env';
import { ValidationError } from './errors';
import type { GpuGate } from './gpuGate';
import { killProcessTree, resolvePython } from './system';

const passesFile = () => path.join(DATA_DIR, 'passes.json');
const MAX_LOG_LINES = 400;
const SCRIPT_NAME = 'ck_passes.py';

export const DEFAULT_PASS_PARAMS: PassParams = {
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

const num = (v: unknown, name: string, min: number, max: number, fallback: number): number => {
  if (v === undefined || v === null || v === '') return fallback;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new ValidationError(`${name} must be between ${min} and ${max}.`);
  return n;
};

export function normalizePassParams(input: unknown, clipFrames: number): PassParams {
  const p = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  let kinds = DEFAULT_PASS_PARAMS.kinds;
  if (p.kinds !== undefined) {
    if (!Array.isArray(p.kinds)) throw new ValidationError('kinds must be a list.');
    const bad = p.kinds.filter((k) => !PASS_KINDS.includes(k as PassKind));
    if (bad.length) throw new ValidationError(`Unknown pass: ${String(bad[0])}. Use depth, normal, ao, flat, specular, roughness or metallic.`);
    kinds = PASS_KINDS.filter((k) => (p.kinds as unknown[]).includes(k));
    if (kinds.length === 0) throw new ValidationError('Choose at least one pass.');
  }
  const format = p.format === undefined ? DEFAULT_PASS_PARAMS.format : p.format;
  if (format !== 'png' && format !== 'exr') throw new ValidationError('format must be "png" or "exr".');
  const conv = p.normalConvention === undefined ? 'opengl' : p.normalConvention;
  if (conv !== 'opengl' && conv !== 'directx') throw new ValidationError('normalConvention must be "opengl" or "directx".');
  const edge = Math.round(num(p.workLongEdge, 'Working size', 0, 8192, DEFAULT_PASS_PARAMS.workLongEdge));
  if (edge !== 0 && edge < 256) throw new ValidationError('Working size must be 0 (full) or at least 256.');

  let rangeStart: number | undefined;
  let rangeEnd: number | undefined;
  if (p.rangeStart !== undefined || p.rangeEnd !== undefined) {
    const a = Math.round(num(p.rangeStart, 'Range start', 0, Math.max(0, clipFrames - 1), 0));
    const b = Math.round(num(p.rangeEnd, 'Range end', 0, Math.max(0, clipFrames - 1), Math.max(0, clipFrames - 1)));
    if (b < a) throw new ValidationError('Range end must not be before range start.');
    rangeStart = a;
    rangeEnd = b;
  }
  const near = p.depthNear === undefined || p.depthNear === null || p.depthNear === '' ? undefined : num(p.depthNear, 'Depth near', 0, 1e6, 0);
  const far = p.depthFar === undefined || p.depthFar === null || p.depthFar === '' ? undefined : num(p.depthFar, 'Depth far', 0, 1e6, 0);
  if (near !== undefined && far !== undefined && far <= near) throw new ValidationError('Depth far must be larger than depth near.');
  const material = p.material === 'ai' ? 'ai' : p.material === undefined || p.material === 'fast' ? 'fast' : (() => { throw new ValidationError('material must be "fast" or "ai".'); })();
  if (material !== 'ai' && kinds.some((k) => AI_PASS_KINDS.includes(k))) {
    throw new ValidationError('Roughness and metallic are made by the AI method only. Choose "AI (Marigold IID)" for the material method.');
  }
  const geometry = p.geometry === undefined ? 'moge' : p.geometry;
  if (!GEOMETRY_MODELS.includes(geometry as never)) throw new ValidationError(`geometry must be one of: ${GEOMETRY_MODELS.join(', ')}.`);
  return {
    kinds,
    format,
    workLongEdge: edge,
    rangeStart,
    rangeEnd,
    depthSmooth: num(p.depthSmooth, 'Depth smoothing', 0, 0.9, DEFAULT_PASS_PARAMS.depthSmooth),
    depthInvert: p.depthInvert === true,
    depthNear: near,
    depthFar: far,
    normalConvention: conv,
    aoRadius: num(p.aoRadius, 'AO reach', 0.01, 1, DEFAULT_PASS_PARAMS.aoRadius),
    aoStrength: num(p.aoStrength, 'AO strength', 0, 2, DEFAULT_PASS_PARAMS.aoStrength),
    flatStrength: num(p.flatStrength, 'Flat colour strength', 0, 1, DEFAULT_PASS_PARAMS.flatStrength),
    specGain: num(p.specGain, 'Specular gain', 0, 4, DEFAULT_PASS_PARAMS.specGain),
    material,
    geometry: geometry as PassParams['geometry'],
    quality: Math.round(num(p.quality, 'Geometry quality', 0, 9, DEFAULT_PASS_PARAMS.quality)),
  };
}

export interface PassArgInputs {
  params: PassParams;
  input: string;
  inputKind: 'video' | 'sequence';
  seqExt?: string;
  linear?: boolean;
  fps: number;
  width: number;
  height: number;
  start: number;
  count: number;
  outputDir: string;
  name: string;
  engineDir: string;
  ffmpegBin: string;
  backend: PassParams['geometry'] | 'synthetic';
}

/** Command line for scripts/ck_passes.py. Kept pure so it can be tested. */
export function buildPassArgs(a: PassArgInputs): string[] {
  const p = a.params;
  const args = [
    '--input', a.input, '--input_kind', a.inputKind, '--fps', String(a.fps), '--width', String(a.width), '--height', String(a.height),
    '--start', String(a.start), '--count', String(a.count), '--output_dir', a.outputDir, '--name', a.name, '--engine_dir', a.engineDir,
    '--passes', ...p.kinds, '--format', p.format, '--work_long_edge', String(p.workLongEdge), '--backend', a.backend, '--quality', String(p.quality),
    '--depth_smooth', String(p.depthSmooth), '--normal_convention', p.normalConvention, '--ao_radius', String(p.aoRadius),
    '--ao_strength', String(p.aoStrength), '--flat_strength', String(p.flatStrength), '--spec_gain', String(p.specGain), '--material', p.material, '--ffmpeg_bin', a.ffmpegBin,
  ];
  if (p.depthInvert) args.push('--depth_invert');
  if (p.depthNear !== undefined) args.push('--depth_near', String(p.depthNear));
  if (p.depthFar !== undefined) args.push('--depth_far', String(p.depthFar));
  if (a.inputKind === 'sequence') {
    args.push('--seq_ext', a.seqExt ?? '.png');
    if (a.linear) args.push('--linear');
  }
  return args;
}

export function explainPassFailure(logs: string[], code: number | null): string {
  const text = logs.slice(-40).join('\n');
  if (/CUDA out of memory|OutOfMemoryError/i.test(text)) return 'The graphics card ran out of memory. Lower the working size (for example 960) and try again.';
  if (/requires a CUDA GPU/i.test(text)) return 'No CUDA GPU was found. The geometry model needs the same NVIDIA card as CorridorKey.';
  if (/MoGe weights are missing/i.test(text)) return 'The MoGe-2 geometry model is not downloaded. Open Models and download MoGe-2.';
  const mod = /No module named '([^']+)'/.exec(text);
  if (mod && ['diffusers', 'accelerate'].includes(mod[1])) return 'The Python package "diffusers" is missing. In the engine environment run: pip install diffusers accelerate';
  if (mod && mod[1] === 'transformers') return 'The Python package "transformers" is missing. In the engine environment run: pip install transformers';
  if (/error: (a Python package for Marigold is missing|the Marigold IID model is missing|a Python package for Depth Anything V2 is missing|the Depth Anything V2 .* model is missing)/.test(text)) return (text.match(/error: ([^\n]+)/)?.[1] ?? 'A model is not ready.').trim();
  if (mod && mod[1].startsWith('depth_anything_3')) return 'The Python package for Depth Anything 3 is missing. In the engine environment run: pip install depth-anything-3';
  if (/error: (a Python package for Depth Anything 3 is missing|the Depth Anything 3 model is missing)/.test(text)) return (text.match(/error: ([^\n]+)/)?.[1] ?? 'Depth Anything 3 is not ready.').trim();
  if (mod) return `A Python package is missing (${mod[1]}). Open Setup and run "Install engine", then try again.`;
  if (/OpenCV.*EXR|EXR support/i.test(text)) return 'This Python cannot write EXR files. Choose PNG instead.';
  const err = [...logs].reverse().find((l) => /(Error|error):/.test(l));
  if (err) return err.trim().slice(0, 300);
  return `The passes script stopped unexpectedly (exit code ${code ?? 'unknown'}). Open the log for details.`;
}

/** Copy the script out of the app bundle (it may sit inside an archive Python cannot read). */
export function ensureScript(name: string = SCRIPT_NAME): string {
  const src = fs.readFileSync(path.join(APP_ROOT, 'scripts', name), 'utf-8');
  const dest = path.join(os.tmpdir(), `corridorkey-${process.getuid?.() ?? 'u'}-${name}`);
  try {
    if (!fs.existsSync(dest) || fs.readFileSync(dest, 'utf-8') !== src) fs.writeFileSync(dest, src);
  } catch {
    fs.writeFileSync(dest, src);
  }
  return dest;
}

export class PassManager {
  private runs: PassRun[] = [];
  private procs = new Map<string, ChildProcess>();
  private cancelRequested = new Set<string>();
  private running = false;
  private saveTimer: NodeJS.Timeout | null = null;

  constructor(
    private getConfig: () => AppConfig,
    private clips: ClipStore,
    private gate: GpuGate,
  ) {
    try {
      this.runs = JSON.parse(fs.readFileSync(passesFile(), 'utf-8')) as PassRun[];
    } catch {
      this.runs = [];
    }
    for (const r of this.runs) {
      if (r.status === 'processing' || r.status === 'queued') {
        r.status = 'failed';
        r.error = 'The app was closed while this run was in progress.';
        r.finishedAt = new Date().toISOString();
      }
    }
    this.save(true);
  }

  private save(immediate = false): void {
    const write = () => {
      this.saveTimer = null;
      try {
        ensureDir(DATA_DIR);
        const tmp = `${passesFile()}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(this.runs));
        fs.renameSync(tmp, passesFile());
      } catch {
        /* history is best effort */
      }
    };
    if (immediate) {
      if (this.saveTimer) clearTimeout(this.saveTimer);
      write();
    } else if (!this.saveTimer) this.saveTimer = setTimeout(write, 500);
  }

  list(limit = 40, projectId?: string, clipId?: string): PassRun[] {
    return this.runs
      .filter((r) => (!projectId || r.projectId === projectId) && (!clipId || r.clipId === clipId))
      .slice(0, limit)
      .map((r) => ({ ...r, logs: r.logs.slice(-60) }));
  }
  get(id: string): PassRun | undefined {
    return this.runs.find((r) => r.id === id);
  }

  /** Which backend runs the geometry. The synthetic scene exists for the automated tests only. */
  private backend(params?: PassParams): PassParams['geometry'] | 'synthetic' {
    return process.env.CK_PASSES_BACKEND === 'synthetic' ? 'synthetic' : params?.geometry ?? 'moge';
  }

  async enqueue(clipId: string, rawParams: unknown, name?: string): Promise<PassRun> {
    const cfg = this.getConfig();
    const clip = this.clips.get(clipId);
    if (!clip) throw new ValidationError('That clip no longer exists. Import it again.');
    const params = normalizePassParams(rawParams, clip.frames);
    const needsGeometry = params.kinds.some((k) => k === 'depth' || k === 'normal' || k === 'ao' || (k === 'flat' && params.material !== 'ai'));
    const geo = this.backend(params);
    if (needsGeometry && geo !== 'synthetic' && geo !== 'moge') {
      const folder = geo === 'da3' ? 'da3-metric-large' : `da2-${geo.slice(4)}`;
      const label = geo === 'da3' ? 'Depth Anything 3 (metric, large)' : `Depth Anything V2 (${geo.slice(4)})`;
      if (!fs.existsSync(path.join(cfg.engineDir, 'vfms', folder, 'config.json'))) {
        throw new ValidationError(`The ${label} model is not downloaded. Open Models, "Optional models", and download it. Or choose MoGe-2 as the depth model.`);
      }
    }
    if (params.material === 'ai' && geo !== 'synthetic') {
      const missing = (kind: string) => !fs.existsSync(path.join(cfg.engineDir, 'vfms', `marigold-iid-${kind}`, 'model_index.json'));
      if ((params.kinds.includes('flat') || params.kinds.includes('specular')) && missing('lighting')) {
        throw new ValidationError('The Marigold IID lighting model is not downloaded. Open Models, "Optional models", and download Marigold IID, lighting v1.1. Or choose the Fast method.');
      }
      if (params.kinds.some((k) => AI_PASS_KINDS.includes(k)) && missing('appearance')) {
        throw new ValidationError('The Marigold IID appearance model is not downloaded. Open Models, "Optional models", and download Marigold IID, appearance v1.1.');
      }
    }
    if (this.backend(params) === 'moge' && needsGeometry) {
      if (!fs.existsSync(path.join(cfg.engineDir, 'infer.py'))) throw new ValidationError('The CorridorKey engine was not found. Open Setup first.');
      if (!fs.existsSync(path.join(cfg.engineDir, 'vfms', 'moge', 'model.pt'))) {
        throw new ValidationError('The MoGe-2 geometry model is not downloaded yet. Open Models and download it. It is also used by CorridorKey itself.');
      }
    }
    const start = params.rangeStart ?? 0;
    const end = params.rangeEnd ?? Math.max(0, clip.frames - 1);
    const id = randomUUID();
    const run: PassRun = {
      id,
      projectId: clip.projectId,
      clipId,
      clipName: clip.name,
      name: (name && name.trim().slice(0, 120)) || `${clip.name} passes`,
      status: 'queued',
      stage: 'Waiting in queue',
      progress: 0,
      currentFrame: 0,
      totalFrames: Math.max(1, end - start + 1),
      startFrame: start,
      params,
      logs: [],
      outputDir: path.join(cfg.outputPath, `${safeFileName(clip.name, 'clip')}_passes_${id.slice(0, 8)}`),
      outputs: [],
      createdAt: new Date().toISOString(),
    };
    this.runs.unshift(run);
    this.save();
    void this.pump();
    return run;
  }

  cancel(id: string): boolean {
    const run = this.get(id);
    if (!run) return false;
    if (run.status === 'queued') {
      run.status = 'cancelled';
      run.stage = 'Cancelled';
      run.finishedAt = new Date().toISOString();
      this.save();
      return true;
    }
    if (run.status === 'processing') {
      this.cancelRequested.add(id);
      const child = this.procs.get(id);
      if (child) killProcessTree(child);
      return true;
    }
    return false;
  }

  remove(id: string, deleteFiles: boolean): boolean {
    const run = this.get(id);
    if (!run) return false;
    if (run.status === 'processing') throw new ValidationError('Cancel the running pass job before removing it.');
    this.runs = this.runs.filter((r) => r.id !== id);
    if (deleteFiles) fs.rmSync(run.outputDir, { recursive: true, force: true });
    this.save();
    return true;
  }

  async shutdown(): Promise<void> {
    for (const [id, child] of this.procs) {
      this.cancelRequested.add(id);
      killProcessTree(child);
    }
    this.save(true);
  }

  /** The preview video of one pass, or null. */
  previewFile(id: string, kind: string): string | null {
    const run = this.get(id);
    if (!run || !PASS_KINDS.includes(kind as PassKind)) return null;
    const f = path.join(run.outputDir, '.previews', `${kind}.mp4`);
    return fs.existsSync(f) ? f : null;
  }

  manifestFile(id: string): string | null {
    const run = this.get(id);
    const f = run && path.join(run.outputDir, 'manifest.json');
    return f && fs.existsSync(f) ? f : null;
  }

  // ----------------------------------------------------------------- runner
  private async pump(): Promise<void> {
    if (this.running) return;
    const next = [...this.runs].reverse().find((r) => r.status === 'queued');
    if (!next) return;
    this.running = true;
    let release: (() => void) | undefined;
    try {
      release = await this.gate.acquire();
      if (next.status !== 'queued') return;
      await this.execute(next);
    } catch (e) {
      next.status = 'failed';
      next.error = (e as Error).message;
      next.finishedAt = new Date().toISOString();
    } finally {
      release?.();
      this.running = false;
      this.save();
      void this.pump();
    }
  }

  private log(run: PassRun, line: string): void {
    run.logs.push(line);
    if (run.logs.length > MAX_LOG_LINES) run.logs.splice(0, run.logs.length - MAX_LOG_LINES);
  }

  private fail(run: PassRun, message: string): void {
    run.status = 'failed';
    run.stage = 'Failed';
    run.error = message;
    run.finishedAt = new Date().toISOString();
  }

  private async execute(run: PassRun): Promise<void> {
    const cfg = this.getConfig();
    run.status = 'processing';
    run.stage = 'Starting';
    run.startedAt = new Date().toISOString();
    this.save();

    const clip = this.clips.get(run.clipId);
    const input = this.clips.inputPath(run.clipId);
    if (!clip || !input || !fs.existsSync(input)) return this.fail(run, 'The source clip file is missing from disk.');
    const py = await resolvePython(cfg);
    ensureDir(run.outputDir);
    const script = ensureScript();
    const args = [
      ...py.preArgs, '-u', script,
      ...buildPassArgs({
        params: run.params,
        input,
        inputKind: clip.kind === 'sequence' ? 'sequence' : 'video',
        seqExt: clip.sequence?.ext,
        linear: clip.sequence?.linear,
        fps: clip.sequence?.fps ?? clip.fps ?? 24,
        width: clip.width,
        height: clip.height,
        start: run.startFrame,
        count: run.totalFrames,
        outputDir: run.outputDir,
        name: safeFileName(clip.name, 'clip'),
        engineDir: cfg.engineDir,
        ffmpegBin: cfg.ffmpegBin,
        backend: this.backend(run.params),
      }),
    ];
    this.log(run, `$ ${py.command} ${args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ')}`);
    const env: NodeJS.ProcessEnv = { ...process.env, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8', CUDA_VISIBLE_DEVICES: cfg.cudaDevice, HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1' };

    const exit = await new Promise<{ code: number | null; spawnError?: string }>((resolve) => {
      let child: ChildProcess;
      try {
        child = spawn(py.command, args, { cwd: cfg.engineDir, env, detached: !isWindows, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (e) {
        return resolve({ code: null, spawnError: (e as Error).message });
      }
      this.procs.set(run.id, child);
      let stage = { k: 1, of: 1, name: '' };
      const feed = (buf: Buffer, carry: { s: string }) => {
        carry.s += buf.toString('utf-8');
        const parts = carry.s.split(/\r\n|\n|\r/);
        carry.s = parts.pop() ?? '';
        for (const raw of parts) {
          const line = raw.trimEnd();
          if (!line) continue;
          this.log(run, line);
          const st = /\[passes\] stage (\d+)\/(\d+): (.+)$/.exec(line);
          const f = /\[passes\] frame (\d+)\/(\d+)/.exec(line);
          if (st) {
            stage = { k: Number(st[1]), of: Number(st[2]), name: st[3] };
            run.stage = `Stage ${stage.k} of ${stage.of}: ${stage.name}`;
            run.progress = Math.max(run.progress, 2 + Math.round(((stage.k - 1) / stage.of) * 92));
          } else if (f) {
            run.currentFrame = Number(f[1]);
            const part = Number(f[1]) / Math.max(1, run.totalFrames);
            run.progress = Math.min(95, Math.max(run.progress, 2 + Math.round(((stage.k - 1 + part) / stage.of) * 92)));
            run.stage = `${stage.of > 1 ? `Stage ${stage.k} of ${stage.of}: ` : ''}${stage.name || 'Making passes'} (frame ${f[1]} of ${run.totalFrames})`;
          } else if (/loading the (MoGe|Depth Anything|Marigold)/i.test(line)) {
            run.stage = `${stage.of > 1 ? `Stage ${stage.k} of ${stage.of}: ` : ''}Loading ${/Marigold/i.test(line) ? 'a Marigold model' : 'the depth model'}`;
          } else if (/model unloaded/i.test(line)) {
            run.stage = `${stage.of > 1 ? `Stage ${stage.k} of ${stage.of}: ` : ''}Model unloaded, graphics memory freed`;
          } else if (/depth range over the clip/i.test(line)) {
            const m = /near ([\d.]+), far ([\d.]+)/.exec(line);
            if (m) run.depth = { near: Number(m[1]), far: Number(m[2]) };
          }
        }
        this.save();
      };
      const o = { s: '' };
      const e = { s: '' };
      child.stdout?.on('data', (b: Buffer) => feed(b, o));
      child.stderr?.on('data', (b: Buffer) => feed(b, e));
      child.on('error', (err) => resolve({ code: null, spawnError: err.message }));
      child.on('close', (code) => {
        for (const c of [o, e]) if (c.s.trim()) this.log(run, c.s.trim());
        resolve({ code });
      });
    });
    this.procs.delete(run.id);
    run.finishedAt = new Date().toISOString();

    if (this.cancelRequested.delete(run.id)) {
      run.status = 'cancelled';
      run.stage = 'Cancelled';
      return;
    }
    if (exit.spawnError || exit.code !== 0) return this.fail(run, exit.spawnError ?? explainPassFailure(run.logs, exit.code));

    run.outputs = this.collect(run);
    if (run.outputs.length === 0) return this.fail(run, 'The script finished but wrote no passes.');
    run.currentFrame = run.totalFrames;
    run.progress = 100;
    run.status = 'completed';
    run.stage = 'Done';
  }

  private collect(run: PassRun): PassOutput[] {
    const outs: PassOutput[] = [];
    for (const kind of run.params.kinds) {
      const dir = fs.readdirSync(run.outputDir).find((d) => d.endsWith(`_${kind}`) && fs.statSync(path.join(run.outputDir, d)).isDirectory());
      if (!dir) continue;
      const files = fs.readdirSync(path.join(run.outputDir, dir)).filter((f) => /\.(png|exr)$/i.test(f));
      const size = files.reduce((n, f) => n + fs.statSync(path.join(run.outputDir, dir, f)).size, 0);
      const hasPreview = fs.existsSync(path.join(run.outputDir, '.previews', `${kind}.mp4`));
      outs.push({ kind, dirName: dir, frames: files.length, sizeBytes: size, previewUrl: hasPreview ? `/media/passes/${run.id}/preview/${kind}.mp4` : undefined });
    }
    return outs;
  }
}
