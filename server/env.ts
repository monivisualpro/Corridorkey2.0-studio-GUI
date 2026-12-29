import pkg from '../package.json' with { type: 'json' };
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Folder that contains package.json / engine / dist. Electron overrides it. */
export const APP_ROOT = path.resolve(process.env.CK_APP_ROOT ?? process.cwd());

/** Writable user data (config, uploads, renders, job history). */
export const DATA_DIR = path.resolve(process.env.CK_DATA_DIR ?? path.join(APP_ROOT, 'data'));

export const HOST = process.env.HOST ?? '127.0.0.1';
export const PORT = Number(process.env.PORT ?? 3000);

export const APP_VERSION: string = pkg.version;

/** Maximum accepted upload in bytes (default 20 GB). */
export const MAX_UPLOAD_BYTES = Number(process.env.CK_MAX_UPLOAD_GB ?? 20) * 1024 ** 3;

export function resolveEngineDir(): string {
  const candidates = [
    process.env.CK_ENGINE_DIR,
    path.join(APP_ROOT, 'engine', 'CorridorKey2.0'),
    path.join(APP_ROOT, 'engine'),
  ].filter(Boolean) as string[];
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, 'infer.py'))) return path.resolve(c);
  }
  return path.resolve(candidates[0] ?? path.join(APP_ROOT, 'engine', 'CorridorKey2.0'));
}

export const isWindows = process.platform === 'win32';

export function defaultTempPath(): string {
  return path.join(os.tmpdir(), 'corridorkey_v2');
}

export function ensureDir(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** True when `child` is inside (or equal to) `parent` after resolving both. */
export function isInside(parent: string, child: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function safeFileName(name: string, fallback = 'file'): string {
  const base = path.basename(String(name ?? ''));
  const cleaned = base
    .normalize('NFKC')
    .replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_')
    .replace(/^\.+/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return cleaned || fallback;
}

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}
