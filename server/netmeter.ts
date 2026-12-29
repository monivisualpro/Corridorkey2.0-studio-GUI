import fs from 'node:fs/promises';
import path from 'node:path';

async function sizeOf(dir: string): Promise<number> {
  let total = 0;
  for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = path.join(dir, e.name);
    total += e.isDirectory() ? await sizeOf(p) : ((await fs.stat(p).catch(() => null))?.size ?? 0);
  }
  return total;
}

/** pip prints no progress when piped, so measure how fast its download folders grow. */
export function meter(dir: string, report: (bytes: number, bytesPerSec: number) => void, everyMs = 2000): () => void {
  let last: number | null = null;
  let total = 0;
  let at = Date.now();
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    const size = await sizeOf(dir);
    const now = Date.now();
    const delta = last === null ? 0 : Math.max(0, size - last);
    total += delta;
    report(total, (delta * 1000) / Math.max(1, now - at));
    last = size;
    at = now;
    busy = false;
  };
  void tick();
  const timer = setInterval(() => void tick(), everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
