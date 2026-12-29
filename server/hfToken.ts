import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, ensureDir } from './env';
import { ValidationError } from './errors';

/**
 * The Hugging Face access token, for models that need a login (gated models) and for fewer rate limits.
 *
 * It is kept in one file in the data folder that only the current user can read, is never sent to the browser
 * (the page only ever gets a masked form), is only attached to requests for the Hugging Face address the app is
 * set to, and is never written to the log. An HF_TOKEN set in the environment is used when no token is saved.
 */
export interface HfTokenStatus {
  set: boolean;
  source?: 'saved' | 'environment';
  /** First and last characters only, e.g. "hf_a…x9Qz". */
  masked?: string;
}

const TOKEN_SHAPE = /^hf_[A-Za-z0-9]{16,}$/;

export const maskToken = (t: string) => `${t.slice(0, 4)}…${t.slice(-4)}`;

export class HfTokenStore {
  constructor(private file = path.join(DATA_DIR, 'hf-token')) {}

  get(): { token: string; source: 'saved' | 'environment' } | null {
    try {
      const saved = fs.readFileSync(this.file, 'utf-8').trim();
      if (TOKEN_SHAPE.test(saved)) return { token: saved, source: 'saved' };
    } catch {
      /* no saved token */
    }
    const env = (process.env.HF_TOKEN ?? process.env.HUGGING_FACE_HUB_TOKEN ?? '').trim();
    return TOKEN_SHAPE.test(env) ? { token: env, source: 'environment' } : null;
  }

  status(): HfTokenStatus {
    const t = this.get();
    return t ? { set: true, source: t.source, masked: maskToken(t.token) } : { set: false };
  }

  save(raw: unknown): void {
    const token = typeof raw === 'string' ? raw.trim() : '';
    if (!token) throw new ValidationError('Paste your Hugging Face token first.');
    if (!TOKEN_SHAPE.test(token)) {
      throw new ValidationError('That does not look like a Hugging Face token. Tokens start with "hf_" and have no spaces. Create one at huggingface.co/settings/tokens.');
    }
    ensureDir(path.dirname(this.file));
    fs.writeFileSync(this.file, token, { mode: 0o600 });
    try {
      fs.chmodSync(this.file, 0o600); // a file that already existed keeps its old mode otherwise
    } catch {
      /* not supported on this file system */
    }
  }

  clear(): void {
    fs.rmSync(this.file, { force: true });
  }
}

export type TokenCheck = { ok: true; user: string } | { ok: false; reason: 'invalid' | 'unreachable'; message: string };

/** Ask Hugging Face who this token belongs to. */
export async function checkToken(endpoint: string, token: string, timeoutMs = 15_000): Promise<TokenCheck> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(`${endpoint.replace(/\/+$/, '')}/api/whoami-v2`, { headers: { Authorization: `Bearer ${token}`, 'User-Agent': 'CorridorKey-Studio/2.5' }, signal: ac.signal });
    if (res.status === 401 || res.status === 403) return { ok: false, reason: 'invalid', message: 'Hugging Face did not accept this token. It may be mistyped, expired or revoked.' };
    if (!res.ok) return { ok: false, reason: 'unreachable', message: `Hugging Face answered HTTP ${res.status}, so the token could not be checked.` };
    const body = (await res.json()) as { name?: string; fullname?: string };
    return { ok: true, user: body.name ?? body.fullname ?? 'your account' };
  } catch (e) {
    return { ok: false, reason: 'unreachable', message: `The token could not be checked (${ac.signal.aborted ? 'timed out' : (e as Error).message}). Check your internet connection or the download host.` };
  } finally {
    clearTimeout(timer);
  }
}
