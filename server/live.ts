import fs from 'node:fs';
import os from 'node:os';
import type { AppConfig, LiveStatus } from '../shared/types';
import { ensureDir } from './env';
import { run } from './system';

/** Parse `nvidia-smi --query-gpu=name,memory.used,memory.total,utilization.gpu --format=csv,noheader,nounits`. */
export function parseNvidiaSmi(text: string): LiveStatus['gpus'] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const parts = l.split(',').map((p) => p.trim());
      const [util, total, used] = [parts.pop(), parts.pop(), parts.pop()];
      return { name: parts.join(', '), usedMb: Number(used) || 0, totalMb: Number(total) || 0, utilPct: Number(util) || 0 };
    })
    .filter((g) => g.totalMb > 0);
}

async function freeBytes(dir: string): Promise<number | null> {
  try {
    ensureDir(dir);
    const s = await fs.promises.statfs(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
}

/** Cheap enough to poll every few seconds. */
export async function getLiveStatus(cfg: AppConfig): Promise<LiveStatus> {
  const smi = await run('nvidia-smi', ['--query-gpu=name,memory.used,memory.total,utilization.gpu', '--format=csv,noheader,nounits'], { timeoutMs: 4000 });
  return {
    gpus: smi.error || smi.code !== 0 ? [] : parseNvidiaSmi(smi.stdout),
    outputFreeBytes: await freeBytes(cfg.outputPath),
    tempFreeBytes: await freeBytes(cfg.tempPath),
    ramFreeBytes: os.freemem(),
    ramTotalBytes: os.totalmem(),
    at: new Date().toISOString(),
  };
}
