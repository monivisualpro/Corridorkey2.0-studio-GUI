// Download and install of updates, ported from ImgSea's electron/updateInstaller.cjs.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const HOSTS = ['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com', 'monivisualpro.web.app', 'monivisualpro.firebaseapp.com', 'moni-r2-worker.tahsinirshad7370.workers.dev'];
const EXT: Record<string, string> = { win32: '.exe', darwin: '.dmg', linux: '.appimage' };
const RETRY_MS = [5000, 20000, 60000, 180000];

export function allowedUrl(u: string): boolean {
  try {
    const x = new URL(u);
    return x.protocol === 'https:' && !x.username && !x.password && !x.port && HOSTS.includes(x.hostname);
  } catch { return false; }
}

export interface Asset { url: string; fileName: string; sha256: string; sizeBytes: number }
export interface Desktop { open(file: string): Promise<string>; show(file: string): void; relaunch(file: string): void; quit(): void }
export interface DownloadState {
  state: 'idle' | 'downloading' | 'retrying' | 'verifying' | 'ready' | 'installing' | 'error';
  version?: string; received?: number; total?: number; error?: string; later?: boolean; message?: string;
}
class Retryable extends Error {}

async function sha256File(file: string): Promise<string> {
  const h = createHash('sha256');
  for await (const c of createReadStream(file)) h.update(c as Buffer);
  return h.digest('hex');
}

export class Installer {
  state: DownloadState = { state: 'idle' };
  private ctrl: AbortController | null = null;
  private file = '';
  private sha = '';
  private cancelled = new Set<string>();
  constructor(private deps: {
    platform?: string; env?: NodeJS.ProcessEnv; dir?: string; fetchFn?: typeof fetch; desktop?: () => Desktop | undefined;
    sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  } = {}) {}

  private get platform() { return this.deps.platform ?? process.platform; }
  /** A portable Windows copy cannot be updated by running the setup program. */
  get portable() { return this.platform === 'win32' && !!(this.deps.env ?? process.env).PORTABLE_EXECUTABLE_DIR; }

  async download(asset: Asset | null | undefined, version: string, auto = false): Promise<void> {
    if (this.ctrl || this.state.state === 'installing') return;
    if (auto && (this.cancelled.has(version) || this.portable || (this.state.state === 'ready' && this.state.version === version))) return;
    const fail = (error: string) => { this.state = { state: 'error', version, error }; };
    if (this.portable) return fail('This is a portable copy. Download the new portable build from the release page.');
    if (!asset || !/^[a-f0-9]{64}$/.test(asset.sha256)) return fail('No verified installer is listed for this computer. Use the release page.');
    if (!allowedUrl(asset.url)) return fail('The download address is not on the allowed list.');
    const name = path.basename(asset.fileName || decodeURIComponent(new URL(asset.url).pathname.split('/').pop() ?? '')).replace(/[^\w.\- ()]/g, '_').replace(/^\.+/, '').slice(-120);
    if (path.extname(name).toLowerCase() !== EXT[this.platform]) return fail(`The installer must be a ${EXT[this.platform]} file.`);
    const ctrl = (this.ctrl = new AbortController());
    this.cancelled.delete(version);
    this.sha = asset.sha256;
    this.file = path.join(this.deps.dir ?? path.join(os.tmpdir(), 'corridorkey-studio-updates'), version.replace(/[^\w.-]/g, '_'), name);
    this.state = { state: 'downloading', version, received: 0, total: asset.sizeBytes };
    const part = `${this.file}.part`;
    try {
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      if ((await sha256File(this.file).catch(() => '')) !== asset.sha256) {
        for (let attempt = 0; ; attempt++) {
          try { await this.fetchTo(asset.url, part, ctrl.signal); break; }
          catch (e) {
            if (ctrl.signal.aborted || !(e instanceof Retryable) || attempt >= RETRY_MS.length) throw e;
            this.state = { ...this.state, state: 'retrying', error: e.message };
            await (this.deps.sleep ?? sleep)(RETRY_MS[attempt], ctrl.signal);
            ctrl.signal.throwIfAborted();
          }
        }
        this.state = { ...this.state, state: 'verifying' };
        if ((await sha256File(part)) !== asset.sha256) throw new Error('The downloaded file failed the SHA-256 check and was deleted.');
        await fs.rename(part, this.file);
      }
      ctrl.signal.throwIfAborted();
      this.state = { state: 'ready', version };
    } catch (e) {
      await fs.rm(part, { force: true });
      this.state = ctrl.signal.aborted ? { state: 'idle' } : { state: 'error', version, error: (e as Error).message };
    } finally {
      this.ctrl = null;
    }
  }

  private async fetchTo(url: string, dest: string, cancel: AbortSignal): Promise<void> {
    const stall = new AbortController();
    let timer = setTimeout(() => stall.abort(), 30_000);
    const signal = AbortSignal.any([cancel, stall.signal]);
    try {
      let res: Response | undefined;
      for (let hop = 0; hop < 6; hop++) {
        res = await (this.deps.fetchFn ?? fetch)(url, { redirect: 'manual', signal }).catch((e) => { throw new Retryable(`Network problem: ${e.message}`); });
        if (res.status < 300 || res.status >= 400) break;
        url = new URL(res.headers.get('location') ?? '', url).toString();
        if (!allowedUrl(url)) throw new Error('The download was redirected to an address that is not allowed.');
      }
      if (!res?.ok || !res.body) {
        const msg = `The download server answered ${res?.status}.`;
        throw (res?.status ?? 0) >= 500 || res?.status === 429 ? new Retryable(msg) : new Error(msg);
      }
      const out = await fs.open(dest, 'w');
      let received = 0;
      try {
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
          signal.throwIfAborted();
          await out.write(chunk);
          received += chunk.length;
          this.state = { ...this.state, state: 'downloading', received, error: undefined };
          clearTimeout(timer);
          timer = setTimeout(() => stall.abort(), 30_000);
        }
      } catch (e) {
        throw new Retryable(`The connection was interrupted: ${(e as Error).message}`);
      } finally {
        await out.close();
      }
    } finally {
      clearTimeout(timer);
    }
  }

  cancel(): void {
    if (!this.ctrl) return;
    this.cancelled.add(this.state.version!);
    this.ctrl.abort();
  }

  later(): void {
    if (this.state.state === 'ready') this.state = { ...this.state, later: true };
  }

  async install(busy: boolean): Promise<void> {
    const desktop = this.deps.desktop?.() ?? (globalThis as { ckDesktop?: Desktop }).ckDesktop;
    if (this.state.state !== 'ready') throw new Error('No verified update is ready.');
    if (busy) throw new Error('A render is running. Install after it finishes.');
    if (!desktop) throw new Error('Installing works only in the desktop app.');
    const version = this.state.version;
    this.state = { state: 'installing', version };
    try {
      if ((await sha256File(this.file)) !== this.sha) {
        await fs.rm(this.file, { force: true });
        throw new Error('The file changed after download and was deleted.');
      }
      const current = (this.deps.env ?? process.env).APPIMAGE;
      if (this.platform === 'linux' && current) {
        await fs.copyFile(this.file, `${current}.new`);
        await fs.chmod(`${current}.new`, 0o755);
        await fs.rename(`${current}.new`, current);
        desktop.relaunch(current);
        return desktop.quit();
      }
      if (this.platform === 'linux') {
        desktop.show(this.file);
        this.state = { state: 'ready', version, message: 'Opened the folder. Replace your old copy with this file.' };
        return;
      }
      const error = await desktop.open(this.file);
      if (error) throw new Error(error);
      if (this.platform === 'win32') return desktop.quit();
      this.state = { state: 'ready', version, message: 'Drag the app onto the old one in Applications, then reopen it.' };
    } catch (e) {
      this.state = { state: 'error', version, error: (e as Error).message };
      throw e;
    }
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((done) => {
    const t = setTimeout(done, ms);
    signal.addEventListener('abort', () => { clearTimeout(t); done(); }, { once: true });
  });
}
