import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AppConfig, ClipInfo, JobParams, Preset } from '../shared/types';
import { DATA_DIR, ensureDir } from './env';
import { ValidationError } from './errors';
import { normalizeParams } from './params';
import { cleanName } from './projects';
import { isIdentity, normalizeRefine } from './refine';

const file = () => path.join(DATA_DIR, 'presets.json');
const MAX_USER_PRESETS = 50;

/** Choices that make sense for any clip. Hints, ranges and frame limits belong to one clip and are never stored. */
const DRAFT_KEYS: (keyof JobParams)[] = [
  'outputs', 'outputFormat', 'exrDtype', 'cutoutLinear', 'pixFmt', 'crf', 'despillStrength', 'linearBrightness', 'linearContrast',
  'hintQuality', 'carryHint', 'carryHintQuality', 'autoHann', 'hannChunk', 'hannStride', 'lowVram', 'screenColor',
];

/** Plain output and format combinations. They make no promise about quality. */
export const BUILT_IN_PRESETS: Preset[] = [
  { id: 'builtin-quick', name: 'Quick preview (alpha + checker, 8-bit)', builtIn: true, draft: { outputs: ['alpha', 'checker'], outputFormat: 'video', pixFmt: 'yuv444p', crf: 20 } },
  { id: 'builtin-delivery', name: 'Alpha + cutout (10-bit video)', builtIn: true, draft: { outputs: ['alpha', 'cutout'], outputFormat: 'video', pixFmt: 'yuv444p10le', crf: 12 } },
  { id: 'builtin-vfx', name: 'VFX: EXR sequence (half float)', builtIn: true, draft: { outputs: ['alpha', 'fg'], outputFormat: 'exr', exrDtype: 'half' } },
  { id: 'builtin-lowvram', name: 'Small GPU (Low VRAM mode)', builtIn: true, draft: { lowVram: true } },
];

const dummyClip = { id: 'preset', hints: [], frames: 1_000_000, kind: 'video' } as unknown as ClipInfo;

export class PresetStore {
  private user: Preset[] = [];

  constructor() {
    try {
      this.user = (JSON.parse(fs.readFileSync(file(), 'utf-8')) as Preset[]).filter((p) => p && typeof p.id === 'string' && !p.builtIn);
    } catch {
      this.user = [];
    }
  }

  private persist(): void {
    ensureDir(DATA_DIR);
    const tmp = `${file()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.user, null, 2));
    fs.renameSync(tmp, file());
  }

  list(): Preset[] {
    return [...BUILT_IN_PRESETS, ...this.user];
  }

  /** Saving under an existing name replaces that preset. */
  save(input: unknown, cfg: AppConfig): Preset {
    const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
    const name = cleanName(o.name, 'Preset');
    const raw = (o.draft && typeof o.draft === 'object' ? o.draft : {}) as Record<string, unknown>;
    const full = normalizeParams({ ...raw, hintMode: 'none', numFrames: -1, rangeStart: undefined, rangeEnd: undefined, autoRefine: undefined }, cfg, dummyClip);
    const draft: Partial<JobParams> = {};
    for (const k of DRAFT_KEYS) (draft as Record<string, unknown>)[k] = full[k];
    let refine: Preset['refine'];
    if (o.refine) {
      const r = normalizeRefine({ ...(o.refine as object), garbage: [] });
      if (!isIdentity(r)) {
        const { garbage: _g, ...rest } = r;
        refine = rest;
      }
    }
    const existing = this.user.find((p) => p.name.toLowerCase() === name.toLowerCase());
    if (!existing && this.user.length >= MAX_USER_PRESETS) throw new ValidationError('You have 50 presets already. Delete one first.');
    const preset: Preset = { id: existing?.id ?? randomUUID(), name, draft, ...(refine ? { refine } : {}), autoRefine: o.autoRefine === true && !!refine };
    this.user = existing ? this.user.map((p) => (p.id === existing.id ? preset : p)) : [...this.user, preset];
    this.persist();
    return preset;
  }

  remove(id: string): boolean {
    if (BUILT_IN_PRESETS.some((p) => p.id === id)) throw new ValidationError('Built-in presets cannot be deleted.');
    const before = this.user.length;
    this.user = this.user.filter((p) => p.id !== id);
    if (this.user.length === before) return false;
    this.persist();
    return true;
  }
}
