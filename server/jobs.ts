import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { AppConfig, Job, JobOutput, JobParams, OutputKind, Preflight, RefineParams } from '../shared/types';
import type { ClipStore } from './clips';
import { DATA_DIR, ensureDir, isWindows, safeFileName } from './env';
import { buildInferArgs, normalizeParams, ValidationError } from './params';
import { prepareSequence, prepareVideo, restoreBlueOutputs } from './blue';
import { runRefine, renderRefinePreview } from './refineRun';
import { normalizeRefine, isIdentity } from './refine';
import { ValidationError as VErr } from './errors';
import { hasAudio, muxAudio } from './audio';
import { GpuGate } from './gpuGate';
import { killProcessTree, probeVideo, resolvePython, run } from './system';

const MAX_LOG_LINES = 5000;
const jobsFile = () => path.join(DATA_DIR, 'jobs.json');

export class PreflightError extends Error {
  constructor(public preflight: Preflight) {
    super('The engine is not ready to render.');
  }
}

/** Translate raw engine failures into something an artist can act on. */
export function explainFailure(lines: string[], exitCode: number | null): string {
  const text = lines.slice(-80).join('\n');
  if (/CUDA out of memory|OutOfMemoryError/i.test(text)) {
    return 'The GPU ran out of memory. Turn on "Low VRAM mode" or pick a smaller Hann window, then render again.';
  }
  if (/requires a CUDA GPU/i.test(text)) return 'No CUDA GPU was found. CorridorKey 2.0 needs an NVIDIA RTX 30-series or newer card.';
  if (/missing.*(weights|checkpoint)|No such file.*(safetensors|\.pt|\.npz)/i.test(text)) {
    return 'A model file is missing. Open Models and download everything that is not marked as installed.';
  }
  if (/ffmpeg/i.test(text) && /not found|No such file|not recognized/i.test(text)) {
    return 'ffmpeg could not be started. Install ffmpeg and make sure it is on your PATH.';
  }
  const mod = /No module named '([^']+)'/.exec(text);
  if (mod) {
    const root = mod[1].split('.')[0];
    if (root === 'moge' || root === 'corridorkey') {
      return `An engine file is missing (${mod[1]}). Open Setup and press "Repair engine files", then render again.`;
    }
    return `A Python package is missing (${mod[1]}). Open Setup and run "Install engine", then render again.`;
  }
  const err = [...lines].reverse().find((l) => /(Error|Exception):/.test(l));
  if (err) return err.trim().slice(0, 300);
  return `The engine stopped unexpectedly (exit code ${exitCode ?? 'unknown'}). Open the log for details.`;
}

/** Parse one engine log line and return progress hints. */
export function parseEngineLine(
  line: string,
  total: number,
): { stage?: string; progress?: number; frame?: number } | null {
  let m = /window\s+(\d+)\/(\d+)\s+\[(\d+):(\d+)\]/.exec(line);
  if (m) {
    const t1 = Number(m[4]);
    const frames = total > 0 ? Math.min(total, t1) : t1;
    const ratio = total > 0 ? frames / total : Number(m[1]) / Number(m[2]);
    return { stage: `Keying frames (window ${m[1]} of ${m[2]})`, progress: Math.round(6 + 90 * ratio), frame: frames };
  }
  if (/Loading CorridorKey v2 runtime weights/i.test(line)) return { stage: 'Loading model weights', progress: 1 };
  if (/RVM continuous prepass/i.test(line)) return { stage: 'Temporal prepass (RVM)', progress: 3 };
  if (/frozen VFM prepass/i.test(line)) return { stage: 'Foundation features (C-RADIO, MoGe)', progress: 4 };
  if (/Hann stage1/i.test(line)) return { stage: 'Keying frames', progress: 6 };
  m = /wrote\s+\d+\s+output/i.exec(line);
  if (m) return { stage: 'Finishing outputs', progress: 98 };
  return null;
}

export function classifyOutput(name: string): OutputKind | 'other' {
  const n = name.toLowerCase();
  if (/_alpha(_exr)?(\.[a-z0-9]+)?$/.test(n)) return 'alpha';
  if (/_checker_comp_despill\d+(_exr)?(\.[a-z0-9]+)?$/.test(n)) return 'checker';
  if (/_cutout(_exr)?(\.[a-z0-9]+)?$/.test(n)) return 'cutout';
  if (/_fg(_exr)?(\.[a-z0-9]+)?$/.test(n)) return 'fg';
  return 'other';
}

export class JobManager {
  private jobs: Job[] = [];
  private procs = new Map<string, ChildProcess>();
  private cancelRequested = new Set<string>();
  private running = false;
  private saveTimer: NodeJS.Timeout | null = null;

  constructor(
    private getConfig: () => AppConfig,
    private clips: ClipStore,
    private preflight: () => Promise<Preflight>,
    private gate: GpuGate = new GpuGate(),
  ) {
    try {
      this.jobs = JSON.parse(fs.readFileSync(jobsFile(), 'utf-8')) as Job[];
    } catch {
      this.jobs = [];
    }
    for (const j of this.jobs) {
      if (!j.projectId) j.projectId = this.clips.get(j.clipId)?.projectId;
      if (j.refine?.status === 'running') {
        j.refine = { ...j.refine, status: 'failed', error: 'The app was closed while the matte tools were running.' };
      }
      if (j.status === 'processing' || j.status === 'queued') {
        j.status = 'failed';
        j.error = 'The app was closed while this job was running.';
        j.finishedAt = new Date().toISOString();
      }
    }
    this.save(true);
  }

  // ------------------------------------------------------------ persistence
  private save(immediate = false): void {
    const write = () => {
      this.saveTimer = null;
      try {
        ensureDir(DATA_DIR);
        const tmp = `${jobsFile()}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(this.jobs));
        fs.renameSync(tmp, jobsFile());
      } catch (e) {
        console.error('Could not save job history:', e);
      }
    };
    if (immediate) return write();
    if (!this.saveTimer) this.saveTimer = setTimeout(write, 750);
  }

  // ----------------------------------------------------------------- reads
  list(logTail = 40, projectId?: string): Job[] {
    return this.jobs.filter((j) => !projectId || j.projectId === projectId).map((j) => ({ ...j, logs: j.logs.slice(-logTail) }));
  }

  get(id: string): Job | undefined {
    return this.jobs.find((j) => j.id === id);
  }

  isClipInUse(clipId: string): boolean {
    return this.jobs.some((j) => j.clipId === clipId && (j.status === 'queued' || j.status === 'processing'));
  }

  // --------------------------------------------------------------- enqueue
  async enqueue(clipId: string, rawParams: unknown, name?: string): Promise<Job> {
    const cfg = this.getConfig();
    const clip = this.clips.get(clipId);
    if (!clip) throw new ValidationError('That clip no longer exists. Import it again.');
    const params = normalizeParams(rawParams, cfg, clip);

    const pre = await this.preflight();
    if (!pre.ready) throw new PreflightError(pre);

    const id = randomUUID();
    const folder = `${safeFileName(clip.name, 'clip')}_${id.slice(0, 8)}`;
    const job: Job = {
      id,
      name: (name && name.trim().slice(0, 120)) || clip.name,
      clipId,
      clipName: clip.name,
      projectId: clip.projectId,
      status: 'queued',
      stage: 'Waiting in queue',
      progress: 0,
      currentFrame: 0,
      totalFrames: ((): number => {
        const avail = params.rangeStart !== undefined && params.rangeEnd !== undefined ? params.rangeEnd - params.rangeStart + 1 : clip.frames;
        return params.numFrames > 0 ? Math.min(params.numFrames, avail || params.numFrames) : avail;
      })(),
      startFrame: params.rangeStart ?? 0,
      fps: 0,
      params,
      logs: [],
      outputDir: path.join(cfg.outputPath, folder),
      outputs: [],
      createdAt: new Date().toISOString(),
    };
    this.jobs.unshift(job);
    this.save();
    void this.pump();
    return job;
  }

  // ---------------------------------------------------------------- control
  cancel(id: string): boolean {
    const job = this.get(id);
    if (!job) return false;
    if (job.status === 'queued') {
      job.status = 'cancelled';
      job.stage = 'Cancelled';
      job.finishedAt = new Date().toISOString();
      this.save();
      return true;
    }
    if (job.status === 'processing') {
      this.cancelRequested.add(id);
      const child = this.procs.get(id);
      if (child) killProcessTree(child);
      return true;
    }
    return false;
  }

  remove(id: string, deleteFiles: boolean): boolean {
    const job = this.get(id);
    if (!job) return false;
    if (job.status === 'processing') throw new ValidationError('Cancel the running job before removing it.');
    this.jobs = this.jobs.filter((j) => j.id !== id);
    if (deleteFiles) fs.rmSync(job.outputDir, { recursive: true, force: true });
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

  // ----------------------------------------------------------------- runner
  private async pump(): Promise<void> {
    if (this.running) return;
    const next = [...this.jobs].reverse().find((j) => j.status === 'queued');
    if (!next) return;
    this.running = true;
    let release: (() => void) | undefined;
    try {
      release = await this.gate.acquire(); // a pass run may be using the card
      if (next.status !== 'queued') return; // cancelled while waiting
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

  private log(job: Job, line: string): void {
    job.logs.push(line);
    if (job.logs.length > MAX_LOG_LINES) job.logs.splice(0, job.logs.length - MAX_LOG_LINES);
  }

  private async execute(job: Job): Promise<void> {
    const cfg = this.getConfig();
    job.status = 'processing';
    job.stage = 'Starting engine';
    job.startedAt = new Date().toISOString();
    this.save();

    const pre = await this.preflight();
    if (!pre.ready) {
      job.status = 'failed';
      job.error = pre.issues.map((i) => i.message).join(' ');
      job.finishedAt = new Date().toISOString();
      return;
    }
    const py = await resolvePython(cfg);
    const inputPath = this.clips.inputPath(job.clipId);
    if (!inputPath || !fs.existsSync(inputPath)) {
      job.status = 'failed';
      job.error = 'The source clip file is missing from disk.';
      job.finishedAt = new Date().toISOString();
      return;
    }
    const hintPath = job.params.hintAssetId ? this.clips.hintPath(job.clipId, job.params.hintAssetId) : undefined;
    ensureDir(job.outputDir);
    ensureDir(cfg.tempPath);

    const clip = this.clips.get(job.clipId);
    let engineInput = inputPath;
    let hintForEngine = hintPath;
    let prepDir: string | null = null;
    const blue = job.params.screenColor === 'blue';
    const range = job.params.rangeStart !== undefined && job.params.rangeEnd !== undefined
      ? { start: job.params.rangeStart, count: job.params.rangeEnd - job.params.rangeStart + 1 }
      : null;
    if (blue || range) {
      job.stage = range ? 'Trimming the clip to the render range' : 'Preparing blue-screen conversion';
      if (blue) this.log(job, '[Studio] Blue-screen mode (experimental): swapping the blue and green channels before keying.');
      if (range) this.log(job, `[Studio] Render range: source frames ${range.start + 1} to ${range.start + range.count} (${range.count} frames).`);
      prepDir = path.join(cfg.tempPath, `prep_${job.id.slice(0, 8)}`);
      const stem = clip?.name ?? 'clip';
      let err: string | null = null;
      if (clip?.kind === 'sequence') {
        const dir = path.join(prepDir, stem);
        err = range ? prepareSequence(inputPath, dir, range.start, range.count) : null;
        engineInput = dir;
      } else {
        const prepared = path.join(prepDir, `${stem}.mov`);
        err = await prepareVideo(cfg.ffmpegBin, inputPath, prepared, { swap: blue, start: range?.start, count: range?.count, maxFrames: job.params.numFrames });
        engineInput = prepared;
      }
      if (!err && range && job.params.hintMode === 'video' && hintPath) {
        // a hint video has one frame per source frame, so it needs the same trim
        const trimmed = path.join(prepDir, 'hint', `hint.mov`);
        err = await prepareVideo(cfg.ffmpegBin, hintPath, trimmed, { swap: false, start: range.start, count: range.count, maxFrames: job.params.numFrames });
        hintForEngine = trimmed;
      }
      if (err) {
        fs.rmSync(prepDir, { recursive: true, force: true });
        job.status = 'failed';
        job.stage = 'Failed';
        job.error = `Could not prepare the clip for rendering: ${err}`;
        job.finishedAt = new Date().toISOString();
        return;
      }
    }

    const inferArgs = buildInferArgs({
      sequence: clip?.kind === 'sequence' && clip.sequence ? { fps: clip.sequence.fps, linear: clip.sequence.linear } : undefined,
      params: job.params,
      inputPath: engineInput,
      outputDir: job.outputDir,
      tempDir: cfg.tempPath,
      ffmpegBin: cfg.ffmpegBin,
      hintPath: hintForEngine,
    });
    const args = [...py.preArgs, '-u', path.join(cfg.engineDir, 'infer.py'), ...inferArgs];
    this.log(job, `$ ${py.command} ${args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ')}`);

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PYTHONUNBUFFERED: '1',
      PYTHONIOENCODING: 'utf-8',
      CUDA_VISIBLE_DEVICES: cfg.cudaDevice,
      HF_HUB_OFFLINE: '1',
      TRANSFORMERS_OFFLINE: '1',
    };

    const startedAt = Date.now();
    const exit = await new Promise<{ code: number | null; spawnError?: string }>((resolve) => {
      let child: ChildProcess;
      try {
        child = spawn(py.command, args, {
          cwd: cfg.engineDir,
          env,
          detached: !isWindows,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (e) {
        return resolve({ code: null, spawnError: (e as Error).message });
      }
      this.procs.set(job.id, child);

      const onData = (buf: Buffer, carry: { s: string }) => {
        carry.s += buf.toString('utf-8');
        const parts = carry.s.split(/\r\n|\n|\r/);
        carry.s = parts.pop() ?? '';
        for (const raw of parts) {
          const line = raw.trimEnd();
          if (!line) continue;
          this.log(job, line);
          const hint = parseEngineLine(line, job.totalFrames);
          if (hint) {
            if (hint.stage) job.stage = hint.stage;
            if (hint.progress !== undefined) job.progress = Math.max(job.progress, Math.min(99, hint.progress));
            if (hint.frame !== undefined) {
              job.currentFrame = Math.max(job.currentFrame, hint.frame);
              const secs = (Date.now() - startedAt) / 1000;
              if (secs > 1) job.fps = Math.round((job.currentFrame / secs) * 10) / 10;
            }
          }
        }
        this.save();
      };
      const outCarry = { s: '' };
      const errCarry = { s: '' };
      child.stdout?.on('data', (b: Buffer) => onData(b, outCarry));
      child.stderr?.on('data', (b: Buffer) => onData(b, errCarry));
      child.on('error', (e) => resolve({ code: null, spawnError: e.message }));
      child.on('close', (code) => {
        for (const c of [outCarry, errCarry]) if (c.s.trim()) this.log(job, c.s.trim());
        resolve({ code });
      });
    });
    this.procs.delete(job.id);
    if (prepDir) fs.rmSync(prepDir, { recursive: true, force: true });
    job.finishedAt = new Date().toISOString();

    if (this.cancelRequested.delete(job.id)) {
      job.status = 'cancelled';
      job.stage = 'Cancelled';
      return;
    }
    if (exit.spawnError || exit.code !== 0) {
      job.status = 'failed';
      job.stage = 'Failed';
      job.error = exit.spawnError ?? explainFailure(job.logs, exit.code);
      return;
    }

    const secs = Math.max(0.001, (Date.now() - startedAt) / 1000);
    job.currentFrame = job.totalFrames;
    job.fps = Math.round((job.totalFrames / secs) * 10) / 10;
    if (job.params.screenColor === 'blue') {
      job.stage = 'Restoring colours';
      job.progress = 97;
      const err = await restoreBlueOutputs(cfg.ffmpegBin, job);
      if (err) {
        job.status = 'failed';
        job.stage = 'Failed';
        job.error = err;
        return;
      }
    }
    job.stage = 'Building previews';
    job.progress = 99;
    job.outputs = await this.collectOutputs(job);
    if (job.params.autoRefine) {
      job.stage = 'Refining matte';
      await this.runRefineJob(job, job.params.autoRefine);
    }
    job.status = 'completed';
    job.stage = 'Done';
    job.progress = 100;
    this.log(job, `[Studio] Finished in ${secs.toFixed(1)} s (${job.fps} frames per second).`);
  }

  // ---------------------------------------------------------------- outputs
  private async collectOutputs(job: Job): Promise<JobOutput[]> {
    const cfg = this.getConfig();
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(job.outputDir, { withFileTypes: true });
    } catch {
      return [];
    }
    const outputs: JobOutput[] = [];
    const previewDir = ensureDir(path.join(job.outputDir, '.previews'));
    const clip = this.clips.get(job.clipId);
    await this.restoreAudio(job, entries.filter((e) => e.isFile() && !e.name.startsWith('.')).map((e) => e.name));

    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const full = path.join(job.outputDir, e.name);
      const kind = classifyOutput(e.name);
      const out: JobOutput = {
        kind,
        fileName: e.name,
        sizeBytes: e.isDirectory() ? dirSize(full) : fs.statSync(full).size,
        isDirectory: e.isDirectory(),
      };
      if (!e.isDirectory()) {
        out.downloadUrl = `/media/jobs/${job.id}/files/${encodeURIComponent(e.name)}?download=1`;
        if (kind !== 'other' && /\.(mp4|mov)$/i.test(e.name)) {
          const prev = path.join(previewDir, `${kind}.mp4`);
          const ok = await this.makePreview(cfg.ffmpegBin, full, prev, kind === 'cutout', clip?.width, clip?.height);
          if (ok) out.previewUrl = `/media/jobs/${job.id}/preview/${kind}.mp4`;
        }
      }
      outputs.push(out);
    }
    const order = ['alpha', 'fg', 'checker', 'cutout', 'other'];
    return outputs.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  }

  /** The engine writes silent video. Put the original sound into the picture results. */
  private async restoreAudio(job: Job, names: string[]): Promise<void> {
    if (job.params.keepAudio === false) return;
    const clip = this.clips.get(job.clipId);
    if (!clip || clip.kind === 'sequence') return;
    const source = this.clips.inputPath(job.clipId);
    const cfg = this.getConfig();
    if (!source || !fs.existsSync(source) || !(await hasAudio(cfg.ffmpegBin, source))) return;
    const fps = clip.fps || 24;
    const start = (job.startFrame ?? 0) / fps;
    const dur = Math.max(1, job.totalFrames) / fps;
    let done = 0;
    for (const name of names) {
      const kind = classifyOutput(name);
      if (kind === 'other' || kind === 'alpha' || !/\.(mp4|mov)$/i.test(name)) continue; // the matte stays silent
      if (await muxAudio(cfg.ffmpegBin, path.join(job.outputDir, name), source, start, dur)) done++;
    }
    if (done > 0) this.log(job, `[Studio] Added the original sound to ${done} result file${done === 1 ? '' : 's'}.`);
  }

  private makePreview(ffmpeg: string, src: string, dest: string, overBackdrop: boolean, w?: number, h?: number): Promise<boolean> {
    return makePreviewVideo(ffmpeg, src, dest, overBackdrop, w, h);
  }

  // ----------------------------------------------------------------- refine
  private refining = new Set<string>();

  private rawAlphaOf(job: Job): string | null {
    const a = job.outputs.find((o) => o.kind === 'alpha' && !o.isDirectory && !o.refined && /\.(mp4|mov)$/i.test(o.fileName));
    return a ? path.join(job.outputDir, a.fileName) : null;
  }

  private async runRefineJob(job: Job, params: RefineParams): Promise<void> {
    const cfg = this.getConfig();
    job.refine = { status: 'running', params, outputs: [] };
    try {
      const clip = this.clips.get(job.clipId);
      const res = await runRefine(
        cfg.ffmpegBin,
        job.outputDir,
        job.outputs.filter((o) => !o.refined),
        params,
        { crf: job.params.crf, pixFmt: job.params.pixFmt },
        (src, dest, backdrop) => this.makePreview(cfg.ffmpegBin, src, dest, backdrop, clip?.width, clip?.height),
        job.id,
      );
      job.refine = { status: 'completed', params, outputs: res.outputs, note: res.note, finishedAt: new Date().toISOString() };
      this.log(job, `[Studio] Matte tools applied: ${res.outputs.map((o) => o.kind).join(', ')}.`);
    } catch (e) {
      job.refine = { status: 'failed', params, outputs: [], error: (e as Error).message, finishedAt: new Date().toISOString() };
      this.log(job, `[Studio] Matte tools failed: ${(e as Error).message}`);
    }
  }

  /** Apply matte tools to a finished render. The engine's own files are never touched. */
  async refine(id: string, raw: unknown): Promise<Job> {
    const job = this.get(id);
    if (!job) throw new VErr('Job not found.');
    if (job.status !== 'completed') throw new VErr('Matte tools can be applied once the render has finished.');
    if (job.params.outputFormat === 'exr') throw new VErr('Matte tools work on video outputs. This render wrote EXR sequences.');
    if (!this.rawAlphaOf(job)) throw new VErr('This render has no Alpha matte video. Render again with "Alpha matte" ticked.');
    if (this.refining.has(id)) throw new VErr('Matte tools are already running for this render.');
    const params = normalizeRefine(raw);
    if (isIdentity(params)) throw new VErr('Nothing to apply yet. Change a matte tool first.');
    this.refining.add(id);
    try {
      await this.runRefineJob(job, params);
    } finally {
      this.refining.delete(id);
      this.save();
    }
    return job;
  }

  removeRefine(id: string): boolean {
    const job = this.get(id);
    if (!job || !job.refine) return false;
    if (this.refining.has(id)) throw new VErr('Matte tools are still running.');
    fs.rmSync(path.join(job.outputDir, 'refined'), { recursive: true, force: true });
    for (const k of ['alpha', 'cutout', 'checker']) fs.rmSync(path.join(job.outputDir, '.previews', `refined_${k}.mp4`), { force: true });
    delete job.refine;
    this.save();
    return true;
  }

  /** Raw and refined matte of one frame, as images, for the live before/after view. */
  async refinePreview(id: string, raw: unknown, frame: number): Promise<{ beforeUrl: string; afterUrl: string }> {
    const job = this.get(id);
    if (!job || job.status !== 'completed') throw new VErr('Job not found or not finished.');
    const alpha = this.rawAlphaOf(job);
    if (!alpha) throw new VErr('This render has no Alpha matte video.');
    const params = normalizeRefine(raw);
    if (!Number.isInteger(frame) || frame < 0 || frame > 10_000_000) throw new VErr('Invalid frame.');
    const probe = await probeVideo(alpha, { ffmpegBin: this.getConfig().ffmpegBin });
    if (!probe) throw new VErr('The alpha video could not be read.');
    const f = Math.min(frame, Math.max(0, probe.frames - 1));
    const dir = path.join(job.outputDir, '.previews');
    const r = await renderRefinePreview({ ffmpeg: this.getConfig().ffmpegBin, alpha, params, frame: f, fps: probe.fps, w: probe.width, h: probe.height, dir });
    this.prunePreviews(dir);
    return { beforeUrl: `/media/jobs/${id}/preview/${path.basename(r.before)}`, afterUrl: `/media/jobs/${id}/preview/${path.basename(r.after)}` };
  }

  private prunePreviews(dir: string): void {
    try {
      const files = fs.readdirSync(dir).filter((f) => /^(matte_|mask_)/.test(f)).map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
      for (const x of files.slice(80)) fs.rmSync(path.join(dir, x.f), { force: true });
    } catch {
      /* best effort */
    }
  }

  /** Absolute path of a file that belongs to a job, or null if it escapes the job folder. */
  jobFile(id: string, kind: 'files' | 'preview' | 'refined', name: string): string | null {
    const job = this.get(id);
    if (!job) return null;
    const root = kind === 'preview' ? path.join(job.outputDir, '.previews') : kind === 'refined' ? path.join(job.outputDir, 'refined') : job.outputDir;
    const p = path.resolve(root, name);
    const rel = path.relative(root, p);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel.includes(path.sep)) return null;
    return fs.existsSync(p) && fs.statSync(p).isFile() ? p : null;
  }
}

export async function makePreviewVideo(ffmpeg: string, src: string, dest: string, overBackdrop: boolean, w = 1280, h = 720): Promise<boolean> {
  const width = Math.min(1280, w || 1280);
  const height = Math.max(2, Math.round(((width * (h || 720)) / (w || 1280)) / 2) * 2);
  const base = ['-y', '-v', 'error'];
  const encode = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-g', '12', '-an', '-movflags', '+faststart', dest];
  const args = overBackdrop
    ? [...base, '-i', src, '-f', 'lavfi', '-i', `color=c=0x2b303b:s=${width}x${height}`, '-filter_complex',
       `[0:v]scale=${width}:${height}[fg];[1:v][fg]overlay=shortest=1,format=yuv420p`, ...encode]
    : [...base, '-i', src, '-vf', "scale='min(1280,iw)':-2:flags=bicubic,format=yuv420p", ...encode];
  const r = await run(ffmpeg, args, { timeoutMs: 30 * 60_000 });
  return !r.error && r.code === 0 && fs.existsSync(dest);
}

function dirSize(dir: string): number {
  let total = 0;
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      total += e.isDirectory() ? dirSize(p) : fs.statSync(p).size;
    }
  } catch {
    /* ignore */
  }
  return total;
}

export type { JobParams };
