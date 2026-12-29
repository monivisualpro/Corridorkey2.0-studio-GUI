// Update check, ported from ImgSea's electron/updates.cjs. Runs in the main process.
export const SOFTWARE_ID = 'corridorkey-studio';
export const SOURCES = [
  `https://monivisualpro.web.app/updates/${SOFTWARE_ID}/latest.json`,
  `https://moni-r2-worker.tahsinirshad7370.workers.dev/updates/${SOFTWARE_ID}/latest.json`,
];
const MAX_BYTES = 128 * 1024;
const EVERY_MS = 12 * 60 * 60 * 1000;

export function isSafeHttps(u: unknown): boolean {
  try {
    const x = new URL(String(u));
    const h = x.hostname;
    return x.protocol === 'https:' && !x.username && !x.password && h.includes('.') && !h.startsWith('[') && !/^[\d.]+$/.test(h);
  } catch { return false; }
}

function parseVersion(v: unknown) {
  const m = /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?:-([0-9A-Za-z.-]{1,40}))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(v ?? '').trim());
  return m ? { n: [+m[1], +m[2], +m[3]], pre: m[4]?.split('.') ?? [] } : null;
}

export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) return 0;
  for (let i = 0; i < 3; i++) if (x.n[i] !== y.n[i]) return Math.sign(x.n[i] - y.n[i]);
  if (!x.pre.length || !y.pre.length) return Math.sign(y.pre.length - x.pre.length);
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i], q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    const pn = /^\d+$/.test(p), qn = /^\d+$/.test(q);
    if (pn && qn) { if (+p !== +q) return Math.sign(+p - +q); }
    else if (pn !== qn) return pn ? -1 : 1;
    else if (p !== q) return p > q ? 1 : -1;
  }
  return 0;
}

const plain = (s: unknown, max: number) =>
  String(s ?? '').replace(/<[^>]*>/g, '').replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '').trim().slice(0, max);
const OS: Record<string, string> = { win32: 'windows', darwin: 'macos', linux: 'linux' };

function cleanAsset(a: any) {
  if (!a || !isSafeHttps(a.url)) return null;
  const sha256 = /^[a-f0-9]{64}$/i.test(a.sha256) ? String(a.sha256).toLowerCase() : '';
  const size = Number(a.sizeBytes);
  return {
    url: String(a.url), fileName: plain(a.fileName, 200), format: plain(a.format, 24), arch: plain(a.arch, 10) || 'unknown',
    sizeBytes: size > 0 ? Math.round(size) : 0, sha256,
    checksumStatus: !sha256 ? 'unavailable' : a.checksumStatus === 'verified' ? 'verified' : 'manual',
  };
}

export function selectAsset(entry: any, arch: string) {
  const v = entry?.variants ?? {};
  const exact = cleanAsset(v[arch] && { arch, ...v[arch] }) ?? cleanAsset(v.universal);
  if (exact) return exact;
  const main = cleanAsset(entry);
  return main && (main.arch === arch || main.arch === 'unknown') ? main : null;
}

export function parseManifest(text: string, platform: string, arch: string) {
  let d: any;
  try { d = JSON.parse(text); } catch { throw new Error('The update file is not valid JSON.'); }
  const withdrawn = d?.version === '0.0.0';
  if (!withdrawn && (d?.softwareId !== SOFTWARE_ID || d?.schemaVersion !== 1)) throw new Error('The update file is for another program or format.');
  if (!parseVersion(d?.version)) throw new Error('The update file has no usable version.');
  const notes = Array.isArray(d.notes) ? d.notes.slice(0, 50).map((n: unknown) => plain(n, 300)).join('\n') : plain(d.notes, 8000);
  return {
    version: String(d.version).replace(/^v/, ''), notes, prerelease: d.prerelease === true || String(d.version).includes('-'),
    releasePage: isSafeHttps(d.releasePage) ? String(d.releasePage) : '',
    asset: withdrawn ? null : selectAsset(d.platforms?.[OS[platform]], arch),
  };
}

export interface UpdateState {
  status: 'idle' | 'error' | 'current' | 'available' | 'conflict';
  current: string; latest?: string; source?: 'primary' | 'live'; checkedAt?: string; error?: string;
  notes?: string; releasePage?: string; asset?: ReturnType<typeof cleanAsset>;
}

async function fetchText(url: string, fetchFn: typeof fetch, timeoutMs: number): Promise<string> {
  const res = await fetchFn(url, { signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' });
  if (res.status !== 200 || (res.url && !isSafeHttps(res.url)) || !res.body) throw new Error(`The update server answered ${res.status}.`);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    if ((size += chunk.length) > MAX_BYTES) throw new Error('The update file is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf-8');
}

export async function checkForUpdate(current: string, { fetchFn = fetch, platform = process.platform as string, arch = process.arch as string, timeoutMs = 10_000 } = {}): Promise<UpdateState> {
  const checkedAt = new Date().toISOString();
  const got = await Promise.allSettled(SOURCES.map(async (u) => parseManifest(await fetchText(u, fetchFn, timeoutMs), platform, arch)));
  const good = got.flatMap((r, i) => (r.status === 'fulfilled' ? [{ i, m: r.value }] : []));
  if (!good.length) return { status: 'error', current, checkedAt, error: 'Could not reach the update server.' };
  good.sort((a, b) => compareVersions(b.m.version, a.m.version) || a.i - b.i);
  const { i, m } = good[0];
  const hashes = new Set(good.filter((g) => compareVersions(g.m.version, m.version) === 0 && g.m.asset?.sha256).map((g) => g.m.asset!.sha256));
  const newer = m.version !== '0.0.0' && compareVersions(m.version, current) > 0 && (!m.prerelease || current.includes('-'));
  const status = !newer ? 'current' : hashes.size > 1 ? 'conflict' : 'available';
  return { status, current, checkedAt, latest: m.version, source: i ? 'live' : 'primary', notes: m.notes, releasePage: m.releasePage, asset: status === 'available' ? m.asset : null };
}

export class Updater {
  state: UpdateState;
  onResult?: (s: UpdateState) => void;
  private running: Promise<UpdateState> | null = null;
  constructor(private current: string, private run = checkForUpdate) { this.state = { status: 'idle', current }; }
  check(): Promise<UpdateState> {
    this.running ??= this.run(this.current).then((s) => { this.state = s; this.onResult?.(s); return s; }).finally(() => (this.running = null));
    return this.running;
  }
  start(): void {
    void this.check();
    setInterval(() => void this.check(), EVERY_MS).unref();
  }
}
