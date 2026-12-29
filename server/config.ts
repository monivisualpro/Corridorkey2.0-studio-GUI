import fs from 'node:fs';
import path from 'node:path';
import type { AppConfig, EngineFlavor } from '../shared/types';
import { DATA_DIR, defaultTempPath, ensureDir, resolveEngineDir } from './env';

const CONFIG_FILE = () => path.join(DATA_DIR, 'config.json');

export function defaultConfig(): AppConfig {
  return {
    engineDir: resolveEngineDir(),
    outputPath: process.env.CK_OUTPUT_DIR ? path.resolve(process.env.CK_OUTPUT_DIR) : path.join(DATA_DIR, 'renders'),
    tempPath: defaultTempPath(),
    pythonPath: '',
    ffmpegBin: 'ffmpeg',
    hfEndpoint: 'https://huggingface.co',
    engine: 'cuda128',
    cudaDevice: '0',
    autoHann: true,
    defaultHannChunk: 80,
    defaultHannStride: 40,
    lowVramMode: false,
  };
}

const ENGINES: EngineFlavor[] = ['cuda128', 'cuda126'];

/** Validate an untrusted patch; throws Error with a user-readable message. */
export function sanitizePatch(patch: unknown): Partial<AppConfig> {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new Error('Settings must be a JSON object.');
  }
  const p = patch as Record<string, unknown>;
  const out: Partial<AppConfig> = {};

  const str = (key: keyof AppConfig, max = 1024, allowEmpty = true) => {
    if (!(key in p)) return;
    const v = p[key];
    if (typeof v !== 'string') throw new Error(`"${key}" must be text.`);
    const t = v.trim();
    if (!allowEmpty && !t) throw new Error(`"${key}" cannot be empty.`);
    if (t.length > max) throw new Error(`"${key}" is too long.`);
    if (t.includes('\0')) throw new Error(`"${key}" contains an invalid character.`);
    (out as Record<string, unknown>)[key] = t;
  };
  const int = (key: keyof AppConfig, min: number, max: number) => {
    if (!(key in p)) return;
    const v = Number(p[key]);
    if (!Number.isInteger(v) || v < min || v > max) {
      throw new Error(`"${key}" must be a whole number between ${min} and ${max}.`);
    }
    (out as Record<string, unknown>)[key] = v;
  };
  const bool = (key: keyof AppConfig) => {
    if (!(key in p)) return;
    if (typeof p[key] !== 'boolean') throw new Error(`"${key}" must be true or false.`);
    (out as Record<string, unknown>)[key] = p[key];
  };

  str('outputPath', 1024, false);
  str('tempPath', 1024, false);
  str('pythonPath');
  str('ffmpegBin', 512, false);
  str('cudaDevice', 32, false);
  if ('hfEndpoint' in p) {
    str('hfEndpoint', 256, false);
    try {
      const u = new URL(String(out.hfEndpoint));
      if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('x');
      out.hfEndpoint = u.origin;
    } catch {
      throw new Error('The download host must be a valid http(s) address.');
    }
  }
  if (out.cudaDevice !== undefined && !/^\d+(,\d+)*$/.test(out.cudaDevice)) {
    throw new Error('CUDA device must be an index like 0 or a list like 0,1.');
  }
  if ('engine' in p) {
    if (!ENGINES.includes(p.engine as EngineFlavor)) throw new Error('Unknown engine build.');
    out.engine = p.engine as EngineFlavor;
  }
  int('defaultHannChunk', 1, 256);
  int('defaultHannStride', 1, 256);
  bool('autoHann');
  bool('lowVramMode');
  return out;
}

export class ConfigStore {
  private cfg: AppConfig;

  constructor() {
    this.cfg = this.load();
  }

  private load(): AppConfig {
    const base = defaultConfig();
    try {
      const raw = JSON.parse(fs.readFileSync(CONFIG_FILE(), 'utf-8'));
      // Re-validate persisted values so a hand-edited file cannot break the app.
      const clean = sanitizePatch(raw);
      return { ...base, ...clean };
    } catch {
      return base;
    }
  }

  get(): AppConfig {
    // The engine folder can change between launches (e.g. packaged app), always re-resolve.
    return { ...this.cfg, engineDir: resolveEngineDir() };
  }

  update(patch: unknown): AppConfig {
    const clean = sanitizePatch(patch);
    this.cfg = { ...this.cfg, ...clean };
    ensureDir(DATA_DIR);
    fs.writeFileSync(CONFIG_FILE(), JSON.stringify(this.cfg, null, 2));
    return this.get();
  }
}
