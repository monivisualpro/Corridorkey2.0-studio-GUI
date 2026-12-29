import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AppConfig, EngineFilesReport, EngineRepairResult } from '../shared/types';
import { APP_ROOT, ensureDir, isInside } from './env';
import { pythonIsNewEnough, resolvePython, run } from './system';

const SCRIPT_NAME = 'check_engine_imports.py';

/**
 * Python cannot read files inside an Electron asar archive, so the checker is copied to
 * a real temp file first (and only rewritten when its content changes).
 */
function scriptPath(): string | null {
  let src: string;
  try {
    src = fs.readFileSync(path.join(APP_ROOT, 'scripts', SCRIPT_NAME), 'utf-8');
  } catch {
    return null;
  }
  const dest = path.join(os.tmpdir(), `corridorkey-${process.getuid?.() ?? 'u'}-${SCRIPT_NAME}`);
  try {
    if (!fs.existsSync(dest) || fs.readFileSync(dest, 'utf-8') !== src) fs.writeFileSync(dest, src);
    return dest;
  } catch {
    return null;
  }
}

let cache: { key: string; at: number; value: EngineFilesReport } | null = null;

export function invalidateEngineCheck(): void {
  cache = null;
}

/** Statically verify that every first-party import of the engine resolves to a file. Never throws. */
export async function checkEngineFiles(cfg: AppConfig, force = false): Promise<EngineFilesReport> {
  const key = cfg.engineDir;
  if (!force && cache && cache.key === key && Date.now() - cache.at < 20_000) return cache.value;
  const unchecked = (error: string): EngineFilesReport => ({ ok: true, checked: false, missingFiles: [], problems: [], error });

  const py = await resolvePython(cfg);
  const script = scriptPath();
  let value: EngineFilesReport;
  if (!py.found || !script) {
    value = unchecked(!py.found ? 'Python was not found.' : 'The checker script is missing.');
  } else {
    const r = await run(py.command, [...py.preArgs, script, cfg.engineDir], { timeoutMs: 30_000 });
    try {
      const j = JSON.parse(r.stdout.trim().split(/\r?\n/).pop() ?? '{}') as Partial<EngineFilesReport>;
      value = { ok: !!j.ok, checked: true, missingFiles: j.missingFiles ?? [], problems: j.problems ?? [], error: (j as { error?: string }).error };
    } catch {
      value = unchecked(r.error ?? 'The engine check produced no result.');
    }
  }
  cache = { key, at: Date.now(), value };
  return value;
}

const RAW_BASE = () => (process.env.CK_MOGE_RAW_BASE ?? 'https://raw.githubusercontent.com/microsoft/MoGe/main').replace(/\/+$/, '');
const MOGE_PREFIX = 'third_party/MoGe/';

/**
 * Restore missing files of the vendored MoGe package from Microsoft's repository (MIT).
 * Works in rounds because one restored file can reveal the next missing one.
 */
export async function repairEngineFiles(cfg: AppConfig): Promise<EngineRepairResult> {
  const restored: string[] = [];
  let report = await checkEngineFiles(cfg, true);
  for (let round = 0; round < 6 && report.missingFiles.length > 0; round++) {
    let progress = false;
    for (const rel of report.missingFiles) {
      if (!rel.startsWith(MOGE_PREFIX) || !rel.endsWith('.py') || rel.includes('..')) continue;
      const dest = path.join(cfg.engineDir, ...rel.split('/'));
      if (!isInside(cfg.engineDir, dest)) continue;
      const url = `${RAW_BASE()}/${rel.slice(MOGE_PREFIX.length)}`;
      let res: Response;
      try {
        res = await fetch(url, { signal: AbortSignal.timeout(30_000), headers: { 'User-Agent': 'CorridorKey-Studio/2.1' } });
      } catch (e) {
        throw new Error(`Could not download ${rel} from ${new URL(url).host}: ${(e as Error).message}. Check your internet connection.`);
      }
      if (!res.ok) throw new Error(`The host answered HTTP ${res.status} for ${rel}.`);
      const text = await res.text();
      if (!text.trim() || text.trimStart().startsWith('<')) throw new Error(`The downloaded ${rel} is not a Python file.`);
      ensureDir(path.dirname(dest));
      fs.writeFileSync(dest, text);
      restored.push(rel);
      progress = true;
    }
    if (!progress) break;
    report = await checkEngineFiles(cfg, true);
  }
  return { restored, remaining: report.missingFiles, report };
}

export { pythonIsNewEnough };
