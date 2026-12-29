import fs from 'node:fs';
import path from 'node:path';
import type { AppConfig, Preflight, PreflightIssue } from '../shared/types';
import { checkEngineFiles } from './engineCheck';
import { missingModels } from './models';
import { probeTorch, pythonIsNewEnough, resolvePython, run } from './system';

/** Everything that must be true before a render can start. Never throws. */
export async function runPreflight(cfg: AppConfig): Promise<Preflight> {
  const issues: PreflightIssue[] = [];

  if (!fs.existsSync(path.join(cfg.engineDir, 'infer.py'))) {
    issues.push({
      code: 'engine_missing',
      message: `The CorridorKey engine was not found in ${cfg.engineDir}. Reinstall the app or set CK_ENGINE_DIR.`,
      fix: 'none',
    });
    return { ready: false, issues };
  }

  const py = await resolvePython(cfg);
  if (!py.found || !pythonIsNewEnough(py)) {
    issues.push({
      code: 'python_missing',
      message: py.found ? `${py.version} is too old. Python 3.10 or newer is required.` : 'Python 3.10 or newer was not found.',
      fix: 'setup',
    });
  } else if (process.env.CK_SKIP_GPU_CHECK !== '1') {
    const torch = await probeTorch(cfg);
    if (!torch.ok) {
      issues.push({
        code: 'torch_missing',
        message: 'PyTorch is not installed in the engine environment. Run the one-click engine install.',
        fix: 'setup',
      });
    } else if (!torch.cudaAvailable) {
      issues.push({
        code: 'cuda_unavailable',
        message: `PyTorch ${torch.torch ?? ''} cannot see a CUDA GPU. CorridorKey 2.0 needs an NVIDIA RTX 30-series or newer card with a current driver.`,
        fix: 'setup',
      });
    }
  }

  if (py.found) {
    const files = await checkEngineFiles(cfg);
    if (files.checked && !files.ok) {
      issues.push({
        code: 'engine_incomplete',
        message: `The engine folder is missing files it needs: ${files.missingFiles.slice(0, 3).join(', ') || 'see Setup'}${files.missingFiles.length > 3 ? ' and more' : ''}. Use "Repair engine files" in Setup.`,
        fix: 'repair',
      });
    }
  }

  const ff = await run(cfg.ffmpegBin, ['-version'], { timeoutMs: 8000 });
  if (ff.error || ff.code !== 0) {
    issues.push({ code: 'ffmpeg_missing', message: 'ffmpeg was not found on your PATH.', fix: 'setup' });
  }

  const missing = missingModels(cfg);
  if (missing.length) {
    issues.push({
      code: 'weights_missing',
      message: `Model files are missing: ${missing.join(', ')}.`,
      fix: 'models',
    });
  }
  return { ready: issues.length === 0, issues };
}
