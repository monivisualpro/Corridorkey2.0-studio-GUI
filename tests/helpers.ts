import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

export interface Booted {
  base: string;
  dataDir: string;
  engineDir: string;
  clipPath: string;
  close: () => Promise<void>;
  ctx: import('../server/app').AppContext;
}

/** Start the real Express app against a temp data dir and the fake engine. */
export async function boot(opts: { weights?: boolean; seed?: (c: { dataDir: string; clipPath: string }) => void } = {}): Promise<Booted> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ck-test-'));
  const dataDir = path.join(root, 'data');
  const engineDir = path.join(root, 'engine');
  fs.cpSync(path.join(import.meta.dirname, 'fixtures', 'fake-engine'), engineDir, { recursive: true });
  if (opts.weights !== false) {
    fs.mkdirSync(path.join(engineDir, 'weights'), { recursive: true });
    fs.mkdirSync(path.join(engineDir, 'vfms/cradio/C-RADIOv4-SO400M'), { recursive: true });
    fs.mkdirSync(path.join(engineDir, 'vfms/moge'), { recursive: true });
    fs.mkdirSync(path.join(engineDir, 'vfms/rvm'), { recursive: true });
    const w = (p: string) => fs.writeFileSync(path.join(engineDir, p), 'x'.repeat(2048));
    w('weights/corridorkey_v2.safetensors');
    w('weights/foundation_stats.safetensors');
    w('vfms/cradio/C-RADIOv4-SO400M/model.safetensors');
    w('vfms/cradio/C-RADIOv4-SO400M/config.json');
    w('vfms/moge/model.pt');
    w('vfms/rvm/pretrain_rvm_small16_256_204031069.npz');
  }
  process.env.CK_DATA_DIR = dataDir;
  process.env.CK_ENGINE_DIR = engineDir;
  process.env.CK_SKIP_GPU_CHECK = '1';
  process.env.HOST = '127.0.0.1';

  const clipPath = path.join(root, 'shot.mp4');
  const r = spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=25:duration=2', '-pix_fmt', 'yuv420p', clipPath]);
  if (r.status !== 0) throw new Error('ffmpeg is required to run the tests');

  opts.seed?.({ dataDir, clipPath });

  const { createApp, createContext, errorHandler } = await import('../server/app');
  const ctx = createContext();
  const app = createApp(ctx);
  app.use('/api', (_q, res) => res.status(404).json({ error: 'Unknown API route.' }));
  app.use(errorHandler);
  const server = http.createServer(app);
  await new Promise<void>((r2) => server.listen(0, '127.0.0.1', r2));
  const port = (server.address() as AddressInfo).port;
  return {
    base: `http://127.0.0.1:${port}`,
    dataDir,
    engineDir,
    clipPath,
    ctx,
    close: async () => {
      await ctx.jobs.shutdown();
      await ctx.passes.shutdown();
      await ctx.models.shutdown();
      server.closeAllConnections();
      await new Promise<void>((r2) => server.close(() => r2()));
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

export async function json<T = any>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

export async function uploadClip(base: string, file: string, name = path.basename(file)) {
  return fetch(`${base}/api/clips?name=${encodeURIComponent(name)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: fs.readFileSync(file),
  });
}

export async function waitFor<T>(fn: () => Promise<T | undefined | false>, timeoutMs = 30000, stepMs = 150): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('Timed out waiting for condition');
    await new Promise((r) => setTimeout(r, stepMs));
  }
}
