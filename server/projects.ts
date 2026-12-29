import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Project, ProjectSettings } from '../shared/types';
import { DATA_DIR, ensureDir } from './env';
import { ValidationError } from './errors';

type StoredProject = Omit<Project, 'clipCount' | 'jobCount'>;
const file = () => path.join(DATA_DIR, 'projects.json');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SETTINGS_BYTES = 200_000;

export function cleanName(raw: unknown, what = 'Project'): string {
  if (typeof raw !== 'string') throw new ValidationError(`${what} name must be text.`);
  const name = raw.replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!name) throw new ValidationError(`Give the ${what.toLowerCase()} a name.`);
  if (name.length > 80) throw new ValidationError(`${what} names can have at most 80 characters.`);
  return name;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Keep only what the Studio saves; refuse anything else. */
export function sanitizeSettings(raw: unknown): ProjectSettings {
  if (!isPlainObject(raw)) throw new ValidationError('Project settings must be an object.');
  const json = JSON.stringify(raw);
  if (json.length > MAX_SETTINGS_BYTES) throw new ValidationError('The project settings are too large.');
  // round trip drops functions and prototype tricks
  const src = JSON.parse(json, (k, v) => (k === '__proto__' || k === 'constructor' ? undefined : v)) as Record<string, unknown>;
  const out: ProjectSettings = {};
  if (src.draft !== undefined) {
    if (!isPlainObject(src.draft)) throw new ValidationError('draft must be an object.');
    out.draft = src.draft;
  }
  if (src.refine !== undefined) {
    if (!isPlainObject(src.refine)) throw new ValidationError('refine must be an object.');
    out.refine = src.refine;
  }
  if (src.autoRefine !== undefined) {
    if (typeof src.autoRefine !== 'boolean') throw new ValidationError('autoRefine must be true or false.');
    out.autoRefine = src.autoRefine;
  }
  if (src.ranges !== undefined) {
    if (!isPlainObject(src.ranges)) throw new ValidationError('ranges must be an object.');
    out.ranges = {};
    for (const [clipId, r] of Object.entries(src.ranges)) {
      if (!UUID.test(clipId)) continue;
      if (r === null) {
        out.ranges[clipId] = null;
        continue;
      }
      const o = r as { start?: unknown; end?: unknown };
      if (!Number.isInteger(o?.start) || !Number.isInteger(o?.end) || (o.start as number) < 0 || (o.end as number) < (o.start as number) || (o.end as number) > 10_000_000) {
        throw new ValidationError('A render range must be whole frame numbers with the end after the start.');
      }
      out.ranges[clipId] = { start: o.start as number, end: o.end as number };
    }
  }
  return out;
}

export class ProjectStore {
  private projects: StoredProject[] = [];

  constructor() {
    try {
      this.projects = JSON.parse(fs.readFileSync(file(), 'utf-8')) as StoredProject[];
    } catch {
      this.projects = [];
    }
    if (this.projects.length === 0) {
      const now = new Date().toISOString();
      this.projects = [{ id: randomUUID(), name: 'My project', createdAt: now, updatedAt: now }];
      this.save();
    }
  }

  private save(): void {
    ensureDir(DATA_DIR);
    const tmp = `${file()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.projects, null, 2));
    fs.renameSync(tmp, file());
  }

  /** Clips and renders from before projects existed live here. */
  defaultId(): string {
    return this.projects[0].id;
  }

  has(id: string | undefined): boolean {
    return !!id && this.projects.some((p) => p.id === id);
  }

  /** Unknown or missing ids fall back to the first project, so old clients keep working. */
  resolve(id: unknown): string {
    return typeof id === 'string' && this.has(id) ? id : this.defaultId();
  }

  list(counts: (id: string) => { clipCount: number; jobCount: number }): Project[] {
    return this.projects.map((p) => ({ ...p, ...counts(p.id) }));
  }

  get(id: string): StoredProject | undefined {
    return this.projects.find((p) => p.id === id);
  }

  create(rawName: unknown, settings?: ProjectSettings): StoredProject {
    if (this.projects.length >= 200) throw new ValidationError('That is a lot of projects. Delete some first.');
    const now = new Date().toISOString();
    const p: StoredProject = { id: randomUUID(), name: cleanName(rawName), createdAt: now, updatedAt: now, ...(settings ? { settings } : {}) };
    this.projects.push(p);
    this.save();
    return p;
  }

  update(id: string, patch: { name?: unknown; selectedClipId?: unknown; settings?: unknown }): StoredProject | undefined {
    const p = this.get(id);
    if (!p) return undefined;
    if (patch.name !== undefined) p.name = cleanName(patch.name);
    if (patch.selectedClipId !== undefined) {
      if (patch.selectedClipId !== null && (typeof patch.selectedClipId !== 'string' || !UUID.test(patch.selectedClipId))) throw new ValidationError('Invalid clip id.');
      p.selectedClipId = (patch.selectedClipId as string | null) ?? undefined;
    }
    if (patch.settings !== undefined) p.settings = sanitizeSettings(patch.settings);
    p.updatedAt = new Date().toISOString();
    this.save();
    return p;
  }

  remove(id: string): void {
    if (this.projects.length <= 1) throw new ValidationError('You need at least one project. Rename this one instead.');
    this.projects = this.projects.filter((p) => p.id !== id);
    this.save();
  }
}
