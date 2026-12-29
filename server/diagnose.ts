import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AppConfig, DiagnosticReport, DiagnosticTest } from '../shared/types';
import { ensureDir } from './env';
import { checkEngineFiles } from './engineCheck';
import { detectGpus, ffprobeBin, probeTorch, pythonIsNewEnough, resolvePython, run } from './system';

async function freeGb(dir: string): Promise<number | null> {
  try {
    ensureDir(dir);
    const s = await fs.promises.statfs(dir);
    return (Number(s.bavail) * Number(s.bsize)) / 1024 ** 3;
  } catch {
    return null;
  }
}

function writable(dir: string): string | null {
  try {
    ensureDir(dir);
    const f = path.join(dir, `.write_test_${process.pid}`);
    fs.writeFileSync(f, 'ok');
    fs.rmSync(f);
    return null;
  } catch (e) {
    return (e as Error).message;
  }
}

export async function diagnose(cfg: AppConfig): Promise<DiagnosticReport> {
  const tests: DiagnosticTest[] = [];
  const add = (name: string, status: DiagnosticTest['status'], detail: string) => tests.push({ name, status, detail });

  const py = await resolvePython(cfg, true);
  if (!py.found) add('Python', 'fail', 'Python was not found. Install Python 3.10 or newer and tick "Add to PATH".');
  else if (!pythonIsNewEnough(py)) add('Python', 'fail', `${py.version} is too old. Python 3.10 or newer is required.`);
  else add('Python', 'pass', `${py.version}${py.inEngineVenv ? ' (engine environment)' : ' (system)'}`);

  if (py.found) {
    const files = await checkEngineFiles(cfg, true);
    if (!files.checked) add('Engine files', 'warn', files.error ?? 'Could not be checked.');
    else if (files.ok) add('Engine files', 'pass', 'Every module the engine imports is present.');
    else add('Engine files', 'fail', `Missing: ${files.missingFiles.join(', ')}. Use "Repair engine files".`);
  }

  const gpus = await detectGpus();
  if (gpus.length === 0) {
    add('NVIDIA GPU', 'fail', 'nvidia-smi found no GPU. CorridorKey 2.0 needs an NVIDIA RTX 30-series or newer card.');
  } else {
    for (const g of gpus) {
      const gb = g.memoryMb / 1024;
      add(
        `GPU: ${g.name}`,
        gb >= 4 ? 'pass' : 'warn',
        `${gb.toFixed(1)} GB VRAM, driver ${g.driver}${gb < 4 ? '. At least 4 GB is needed for footage up to 1440p.' : gb < 6 ? '. 4K footage needs about 6 GB; use Low VRAM mode.' : ''}`,
      );
    }
  }

  if (py.found) {
    const torch = await probeTorch(cfg, true);
    if (!torch.ok) add('PyTorch', 'fail', 'Not installed in the engine environment. Use "Install engine" below.');
    else if (!torch.cudaAvailable) add('PyTorch + CUDA', 'fail', `PyTorch ${torch.torch} is installed but cannot use the GPU. Update the NVIDIA driver or reinstall the CUDA build.`);
    else add('PyTorch + CUDA', 'pass', `PyTorch ${torch.torch}, CUDA ${torch.cuda}, ${torch.deviceName ?? 'GPU ready'}`);
  }

  const ff = await run(cfg.ffmpegBin, ['-version'], { timeoutMs: 8000 });
  if (ff.error || ff.code !== 0) add('ffmpeg', 'fail', 'Not found on PATH. Install ffmpeg (for example: winget install Gyan.FFmpeg).');
  else add('ffmpeg', 'pass', ff.stdout.split('\n')[0]);

  const fp = await run(ffprobeBin(cfg.ffmpegBin), ['-version'], { timeoutMs: 8000 });
  add('ffprobe', fp.error || fp.code !== 0 ? 'fail' : 'pass', fp.error || fp.code !== 0 ? 'Not found. It ships with ffmpeg and is needed to read clips.' : fp.stdout.split('\n')[0]);

  const git = await run('git', ['--version'], { timeoutMs: 8000 });
  add('Git', git.error || git.code !== 0 ? 'warn' : 'pass', git.error || git.code !== 0 ? 'Not found. It is only needed once, to install the engine requirements.' : git.stdout.trim());

  for (const [label, dir] of [
    ['Models folder', path.join(cfg.engineDir, 'weights')],
    ['Output folder', cfg.outputPath],
    ['Temp folder', cfg.tempPath],
  ] as const) {
    const err = writable(dir);
    add(`${label} is writable`, err ? 'fail' : 'pass', err ?? dir);
  }

  const free = await freeGb(cfg.tempPath);
  if (free !== null) {
    add('Free space for temp files', free >= 20 ? 'pass' : 'warn', `${free.toFixed(0)} GB free in ${cfg.tempPath}${free < 20 ? '. 4K clips can need tens of GB.' : ''}`);
  }

  const freeMem = os.freemem() / 1024 ** 3;
  add('Memory', freeMem >= 8 ? 'pass' : 'warn', `${freeMem.toFixed(1)} GB free of ${(os.totalmem() / 1024 ** 3).toFixed(1)} GB, ${os.cpus().length} CPU threads`);

  return { tests, timestamp: new Date().toISOString() };
}
