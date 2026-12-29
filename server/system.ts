import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AppConfig, GpuInfo, SystemStatus, TorchProbe } from '../shared/types';
import { APP_VERSION, isWindows } from './env';

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  /** Set when the process could not be started or timed out. */
  error?: string;
}

/** Promise wrapper around execFile that never rejects. */
export function run(
  cmd: string,
  args: string[],
  opts: { timeoutMs?: number; cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      {
        timeout: opts.timeoutMs ?? 15000,
        cwd: opts.cwd,
        env: opts.env ?? process.env,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
      },
      (err, stdout, stderr) => {
        if (err) {
          const e = err as NodeJS.ErrnoException & { killed?: boolean };
          resolve({
            code: typeof e.code === 'number' ? e.code : null,
            stdout: String(stdout ?? ''),
            stderr: String(stderr ?? ''),
            error: e.killed ? 'timed out' : e.code === 'ENOENT' ? 'not found' : e.message,
          });
        } else {
          resolve({ code: 0, stdout: String(stdout), stderr: String(stderr) });
        }
      },
    );
  });
}

// ------------------------------------------------------------------ python
export interface PythonInfo {
  found: boolean;
  command: string;
  preArgs: string[];
  version: string;
  major: number;
  minor: number;
  inEngineVenv: boolean;
}

const NO_PYTHON: PythonInfo = {
  found: false,
  command: '',
  preArgs: [],
  version: 'Not detected',
  major: 0,
  minor: 0,
  inEngineVenv: false,
};

export function venvPythonPath(engineDir: string): string {
  return isWindows
    ? path.join(engineDir, 'venv', 'Scripts', 'python.exe')
    : path.join(engineDir, 'venv', 'bin', 'python');
}

let pythonCache: { key: string; at: number; value: PythonInfo } | null = null;

export function invalidateSystemCaches(): void {
  pythonCache = null;
  torchCache = null;
}

export async function resolvePython(cfg: AppConfig, force = false): Promise<PythonInfo> {
  const key = `${cfg.pythonPath}|${cfg.engineDir}`;
  if (!force && pythonCache && pythonCache.key === key && Date.now() - pythonCache.at < 30_000) {
    return pythonCache.value;
  }
  const venvPy = venvPythonPath(cfg.engineDir);
  const candidates: { cmd: string; pre: string[]; venv: boolean }[] = [];
  if (cfg.pythonPath) candidates.push({ cmd: cfg.pythonPath, pre: [], venv: false });
  if (fs.existsSync(venvPy)) candidates.push({ cmd: venvPy, pre: [], venv: true });
  if (isWindows) {
    candidates.push({ cmd: 'python', pre: [], venv: false });
    candidates.push({ cmd: 'py', pre: ['-3'], venv: false });
  } else {
    candidates.push({ cmd: 'python3', pre: [], venv: false });
    candidates.push({ cmd: 'python', pre: [], venv: false });
  }
  let result = NO_PYTHON;
  for (const c of candidates) {
    const r = await run(c.cmd, [...c.pre, '--version'], { timeoutMs: 8000 });
    const m = /Python\s+(\d+)\.(\d+)\.?(\d*)/i.exec(`${r.stdout} ${r.stderr}`);
    if (!r.error && m) {
      result = {
        found: true,
        command: c.cmd,
        preArgs: c.pre,
        version: m[0],
        major: Number(m[1]),
        minor: Number(m[2]),
        inEngineVenv: c.venv,
      };
      break;
    }
  }
  pythonCache = { key, at: Date.now(), value: result };
  return result;
}

export function pythonIsNewEnough(p: PythonInfo): boolean {
  return p.found && (p.major > 3 || (p.major === 3 && p.minor >= 10));
}

// ------------------------------------------------------------------- torch
let torchCache: TorchProbe | null = null;

const TORCH_SCRIPT = [
  'import json,sys',
  'try:',
  '    import torch',
  '    ok = torch.cuda.is_available()',
  '    print(json.dumps({"torch": torch.__version__, "cuda": torch.version.cuda, "available": ok,',
  '                      "device": torch.cuda.get_device_name(0) if ok else ""}))',
  'except Exception as e:',
  '    print(json.dumps({"error": f"{type(e).__name__}: {e}"}))',
].join('\n');

export function lastTorchProbe(): TorchProbe | null {
  return torchCache;
}

export async function probeTorch(cfg: AppConfig, force = false): Promise<TorchProbe> {
  if (!force && torchCache && Date.now() - Date.parse(torchCache.probedAt) < 5 * 60_000) {
    return torchCache;
  }
  const py = await resolvePython(cfg);
  const now = new Date().toISOString();
  if (!py.found) {
    torchCache = { ok: false, error: 'Python was not found.', probedAt: now };
    return torchCache;
  }
  const env = { ...process.env, CUDA_VISIBLE_DEVICES: cfg.cudaDevice };
  const r = await run(py.command, [...py.preArgs, '-c', TORCH_SCRIPT], { timeoutMs: 90_000, env });
  try {
    const line = r.stdout.trim().split(/\r?\n/).filter(Boolean).pop() ?? '';
    const j = JSON.parse(line) as {
      torch?: string;
      cuda?: string | null;
      available?: boolean;
      device?: string;
      error?: string;
    };
    if (j.error) {
      torchCache = { ok: false, error: j.error, probedAt: now };
    } else {
      torchCache = {
        ok: true,
        torch: j.torch,
        cuda: j.cuda ?? null,
        cudaAvailable: !!j.available,
        deviceName: j.device || undefined,
        probedAt: now,
      };
    }
  } catch {
    torchCache = {
      ok: false,
      error: r.error ?? (r.stderr.trim().split('\n').pop() || 'Could not query PyTorch.'),
      probedAt: now,
    };
  }
  return torchCache;
}

// --------------------------------------------------------------------- gpu
export async function detectGpus(): Promise<GpuInfo[]> {
  const r = await run(
    'nvidia-smi',
    ['--query-gpu=name,memory.total,driver_version', '--format=csv,noheader,nounits'],
    { timeoutMs: 8000 },
  );
  if (r.error || r.code !== 0) return [];
  return r.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const [name, mem, driver] = l.split(',').map((s) => s.trim());
      return { name, memoryMb: Number(mem) || 0, driver: driver ?? '' };
    });
}

// -------------------------------------------------------------------- ffmpeg
export function ffprobeBin(ffmpegBin: string): string {
  const base = path.basename(ffmpegBin);
  if (/^ffmpeg(\.exe)?$/i.test(base)) {
    return base === ffmpegBin ? base.replace(/ffmpeg/i, 'ffprobe') : path.join(path.dirname(ffmpegBin), base.replace(/ffmpeg/i, 'ffprobe'));
  }
  return 'ffprobe';
}

export interface VideoProbe {
  width: number;
  height: number;
  fps: number;
  frames: number;
  durationSec: number;
  codec: string;
  pixFmt: string;
}

function parseRate(rate: string | undefined): number {
  if (!rate) return 0;
  const [n, d] = rate.split('/').map(Number);
  if (!n) return 0;
  return d ? n / d : n;
}

export async function probeVideo(file: string, cfg: Pick<AppConfig, 'ffmpegBin'>): Promise<VideoProbe | null> {
  const r = await run(
    ffprobeBin(cfg.ffmpegBin),
    [
      '-v', 'error',
      '-select_streams', 'v:0',
      '-count_packets',
      '-show_entries', 'stream=width,height,r_frame_rate,avg_frame_rate,nb_frames,nb_read_packets,duration,codec_name,pix_fmt:format=duration',
      '-of', 'json',
      file,
    ],
    { timeoutMs: 60_000 },
  );
  if (r.error || r.code !== 0) return null;
  try {
    const j = JSON.parse(r.stdout) as {
      streams?: Record<string, string>[];
      format?: { duration?: string };
    };
    const s = j.streams?.[0];
    if (!s) return null;
    const fps = parseRate(s.avg_frame_rate) || parseRate(s.r_frame_rate) || 24;
    const duration = Number(s.duration) || Number(j.format?.duration) || 0;
    const frames =
      Number(s.nb_frames) || Number(s.nb_read_packets) || Math.round(duration * fps) || 0;
    return {
      width: Number(s.width) || 0,
      height: Number(s.height) || 0,
      fps: Math.round(fps * 1000) / 1000,
      frames,
      durationSec: duration || (fps ? frames / fps : 0),
      codec: s.codec_name ?? 'unknown',
      pixFmt: s.pix_fmt ?? 'unknown',
    };
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ status
export async function getSystemStatus(cfg: AppConfig): Promise<SystemStatus> {
  const [py, ff, gpus, git, ffp] = await Promise.all([
    resolvePython(cfg),
    run(cfg.ffmpegBin, ['-version'], { timeoutMs: 8000 }),
    detectGpus(),
    run('git', ['--version'], { timeoutMs: 8000 }),
    run(ffprobeBin(cfg.ffmpegBin), ['-version'], { timeoutMs: 8000 }),
  ]);
  const ffOk = !ff.error && ff.code === 0;
  return {
    platform: os.platform(),
    arch: os.arch(),
    cpus: os.cpus().length,
    totalMemoryGb: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
    freeMemoryGb: Math.round((os.freemem() / 1024 ** 3) * 10) / 10,
    python: { found: py.found, command: py.command, version: py.version, inEngineVenv: py.inEngineVenv },
    ffmpeg: { found: ffOk, version: ffOk ? (ff.stdout.split('\n')[0].split(' ')[2] ?? 'installed') : 'Not detected' },
    ffprobe: { found: !ffp.error && ffp.code === 0 },
    git: { found: !git.error && git.code === 0 },
    gpus,
    torch: lastTorchProbe(),
    engineFound: fs.existsSync(path.join(cfg.engineDir, 'infer.py')),
    config: cfg,
    appVersion: APP_VERSION,
  };
}

/** Stop a child process and everything it spawned (ffmpeg, pip, ...). */
export function killProcessTree(child: ChildProcess): void {
  if (!child.pid) return;
  try {
    if (isWindows) {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
    } else {
      process.kill(-child.pid, 'SIGTERM');
      setTimeout(() => {
        try {
          process.kill(-child.pid!, 'SIGKILL');
        } catch {
          /* already exited */
        }
      }, 5000).unref();
    }
  } catch {
    child.kill('SIGKILL');
  }
}
