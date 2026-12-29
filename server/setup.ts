import fs from 'node:fs';
import { meter } from './netmeter';
import { DATA_DIR } from './env';
import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import type { AppConfig, EngineFlavor, SetupTask } from '../shared/types';
import { isWindows } from './env';
import {
  invalidateSystemCaches,
  killProcessTree,
  probeTorch,
  pythonIsNewEnough,
  resolvePython,
  run,
  venvPythonPath,
} from './system';

export const ENGINE_BUILDS: { id: EngineFlavor; name: string; recommended: boolean; note: string; indexUrl: string }[] = [
  {
    id: 'cuda128',
    name: 'PyTorch 2.9.1 + CUDA 12.8',
    recommended: true,
    note: 'The build CorridorKey 2.0 was tested with. RTX 30, 40 and 50 series.',
    indexUrl: 'https://download.pytorch.org/whl/cu128',
  },
  {
    id: 'cuda126',
    name: 'PyTorch 2.9.1 + CUDA 12.6',
    recommended: false,
    note: 'Experimental. Use it only if your driver is too old for CUDA 12.8.',
    indexUrl: 'https://download.pytorch.org/whl/cu126',
  },
];

interface Step {
  title: string;
  cmd: string;
  args: string[];
  /** Skip when this returns true. */
  skip?: () => boolean;
}

const MAX_LOG = 3000;

export class SetupManager {
  private task: SetupTask | null = null;
  private child: ChildProcess | null = null;
  private cancelled = false;

  constructor(private getConfig: () => AppConfig) {}

  current(): SetupTask | null {
    return this.task;
  }

  isRunning(): boolean {
    return this.task?.status === 'running';
  }

  private log(line: string): void {
    if (!this.task) return;
    this.task.logs.push(line);
    if (this.task.logs.length > MAX_LOG) this.task.logs.splice(0, this.task.logs.length - MAX_LOG);
  }

  async start(flavor: EngineFlavor): Promise<SetupTask> {
    if (this.isRunning()) throw new Error('An engine installation is already running.');
    const build = ENGINE_BUILDS.find((b) => b.id === flavor);
    if (!build) throw new Error('Unknown engine build.');
    const cfg = this.getConfig();

    const base = await resolvePython(cfg, true);
    const venvPy = venvPythonPath(cfg.engineDir);
    if (!pythonIsNewEnough(base)) {
      throw new Error(
        base.found
          ? `${base.version} is too old. Install Python 3.10 or newer from python.org and try again.`
          : 'Python was not found. Install Python 3.10 or newer from python.org (tick "Add python.exe to PATH") and try again.',
      );
    }
    const git = await run('git', ['--version'], { timeoutMs: 8000 });
    if (git.error || git.code !== 0) {
      throw new Error('Git is required because one engine dependency (utils3d) is installed from GitHub. Install Git from git-scm.com and try again.');
    }

    const venvExists = base.inEngineVenv;
    const dry = process.env.CK_SETUP_DRY_RUN === '1';
    const steps: Step[] = [
      {
        title: 'Create the Python environment',
        cmd: base.command,
        args: [...base.preArgs, '-m', 'venv', path.join(cfg.engineDir, 'venv')],
        skip: () => venvExists,
      },
      { title: 'Update pip', cmd: venvPy, args: ['-m', 'pip', 'install', '--upgrade', 'pip'] },
      {
        title: `Install ${build.name}`,
        cmd: venvPy,
        args: ['-m', 'pip', 'install', 'torch==2.9.1', 'torchvision==0.24.1', '--index-url', build.indexUrl],
      },
      {
        title: 'Install engine requirements',
        cmd: venvPy,
        args: ['-m', 'pip', 'install', '-r', path.join(cfg.engineDir, 'requirements.txt')],
      },
    ];

    this.cancelled = false;
    this.task = {
      id: randomUUID(),
      engine: flavor,
      status: 'running',
      step: 'Starting',
      stepIndex: 0,
      stepCount: steps.length + 1,
      logs: [],
      startedAt: new Date().toISOString(),
    };
    const task = this.task;
    void this.runSteps(task, steps, cfg, dry);
    return task;
  }

  cancel(): boolean {
    if (!this.isRunning()) return false;
    this.cancelled = true;
    if (this.child) killProcessTree(this.child);
    return true;
  }

  private async runSteps(task: SetupTask, steps: Step[], cfg: AppConfig, dry: boolean): Promise<void> {
    try {
      for (let i = 0; i < steps.length; i++) {
        const s = steps[i];
        task.stepIndex = i + 1;
        task.step = s.title;
        this.log(`\n=== Step ${i + 1} of ${task.stepCount}: ${s.title} ===`);
        if (s.skip?.()) {
          this.log('Already done, skipping.');
          continue;
        }
        this.log(`$ ${[s.cmd, ...s.args].join(' ')}`);
        if (dry) continue;
        const code = await this.exec(s.cmd, s.args, cfg);
        if (this.cancelled) throw new Error('Cancelled.');
        if (code !== 0) throw new Error(`"${s.title}" failed (exit code ${code}). Scroll up in the log for the reason.`);
      }
      task.stepIndex = task.stepCount;
      task.step = 'Check PyTorch and the GPU';
      this.log(`\n=== Step ${task.stepCount} of ${task.stepCount}: ${task.step} ===`);
      invalidateSystemCaches();
      if (!dry) {
        const torch = await probeTorch(cfg, true);
        if (!torch.ok) throw new Error(`PyTorch could not be imported: ${torch.error}`);
        this.log(`PyTorch ${torch.torch} (CUDA ${torch.cuda ?? 'none'})`);
        if (torch.cudaAvailable) this.log(`GPU ready: ${torch.deviceName ?? 'CUDA device'}`);
        else this.log('WARNING: PyTorch is installed but cannot see a CUDA GPU. Update your NVIDIA driver, then run the check again.');
      }
      task.status = 'completed';
      task.step = 'Finished';
    } catch (e) {
      task.status = this.cancelled ? 'cancelled' : 'failed';
      task.step = this.cancelled ? 'Cancelled' : 'Failed';
      this.log(this.cancelled ? 'Installation cancelled.' : `ERROR: ${(e as Error).message}`);
    } finally {
      task.finishedAt = new Date().toISOString();
      this.child = null;
      invalidateSystemCaches();
    }
  }

  private exec(cmd: string, args: string[], cfg: AppConfig): Promise<number | null> {
    const work = path.join(DATA_DIR, 'pip');
    const [tmp, cache] = [path.join(work, 'tmp'), path.join(work, 'cache')];
    fs.mkdirSync(tmp, { recursive: true });
    const task = this.task;
    const stop = meter(work, (bytes, speed) => {
      if (task) Object.assign(task, { downloadedBytes: (task.downloadedBytes ?? 0) + Math.max(0, bytes - seen), bytesPerSec: speed });
      seen = bytes;
    });
    let seen = 0;
    return new Promise<number | null>((resolve) => {
      let child: ChildProcess;
      try {
        child = spawn(cmd, args, {
          cwd: cfg.engineDir,
          env: { ...process.env, PIP_DISABLE_PIP_VERSION_CHECK: '1', PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8', TMPDIR: tmp, TEMP: tmp, TMP: tmp, PIP_CACHE_DIR: cache },
          detached: !isWindows,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (e) {
        this.log(`Could not start the command: ${(e as Error).message}`);
        return resolve(-1);
      }
      this.child = child;
      let carry = '';
      const feed = (b: Buffer) => {
        carry += b.toString('utf-8');
        const parts = carry.split(/\r\n|\n|\r/);
        carry = parts.pop() ?? '';
        for (const p of parts) if (p.trim()) this.log(p.trimEnd());
      };
      child.stdout?.on('data', feed);
      child.stderr?.on('data', feed);
      child.on('error', (e) => {
        this.log(`Could not start the command: ${e.message}`);
        resolve(-1);
      });
      child.on('close', (code) => {
        if (carry.trim()) this.log(carry.trim());
        resolve(code);
      });
    }).finally(() => {
      stop();
      if (task) task.bytesPerSec = 0;
    });
  }
}
