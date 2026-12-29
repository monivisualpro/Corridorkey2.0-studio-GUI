import { useCallback, useEffect, useState } from 'react';
import { Button, useToast } from './ui';

function useUpdate() {
  const toast = useToast();
  const [u, setU] = useState<any>(null);
  const send = useCallback(async (action = '', body?: object) => {
    try {
      const r = await fetch(`/api/update${action}`, action ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) } : undefined);
      const data = await r.json();
      if (!r.ok) throw new Error(data.error?.message ?? data.error ?? 'Request failed');
      setU(data);
    } catch (e) {
      if (action) toast.error((e as Error).message);
    }
  }, [toast]);
  const active = ['downloading', 'retrying', 'verifying'].includes(u?.download?.state);
  useEffect(() => {
    void send();
    const t = setInterval(() => void send(), active ? 1000 : 10000);
    return () => clearInterval(t);
  }, [send, active]);
  return { u, send, active };
}

const mb = (n = 0) => `${(n / 1e6).toFixed(0)} MB`;
const installLabel = (u: any) => (u.platform === 'darwin' ? 'Open installer' : u.platform === 'linux' && !u.appImage ? 'Show file' : 'Install and restart');
const installNote = (u: any) =>
  u.platform === 'darwin' ? 'The disk image opens. Drag the app over the old one. The build is unsigned, so macOS may warn you.'
    : u.platform === 'win32' ? 'The setup program starts and the app closes.'
      : u.appImage ? 'The AppImage is replaced and the app restarts.' : 'Replace your old copy with the downloaded file yourself.';

const Page = ({ u }: { u: any }) => (u.releasePage ? <a className="underline" href={u.releasePage} target="_blank" rel="noreferrer">Release page</a> : null);

/** Floating card, shown on every screen while there is something to do. */
export function UpdateCard() {
  const { u, send, active } = useUpdate();
  const [hidden, setHidden] = useState('');
  if (!u) return null;
  const d = u.download;
  const ready = d.state === 'ready' && !d.later;
  const offer = u.status === 'available' && !active && d.state !== 'ready' && d.state !== 'installing' && (!u.auto || d.state === 'error' || u.portable || !u.asset) && hidden !== u.latest;
  if (!ready && !active && !offer) return null;
  return (
    <aside aria-label="Software update" role="status" className="fixed bottom-10 right-4 z-40 w-80 space-y-2 rounded-lg border border-line bg-surface p-4 text-sm shadow-lg">
      <h2 className="font-semibold">{ready ? 'Update ready' : active ? 'Downloading update' : 'Update available'}: {d.version ?? u.latest}</h2>
      {!ready && u.notes && <p className="max-h-24 overflow-auto whitespace-pre-wrap text-xs text-ink-faint">{u.notes}</p>}
      {ready && <p className="text-xs">{d.message ?? installNote(u)}</p>}
      {active && (
        <>
          <progress aria-label="Download progress" className="w-full" max={d.total || undefined} value={d.total ? d.received : undefined} />
          <p className="text-xs">{d.state === 'retrying' ? 'Connection lost. Retrying shortly.' : d.state === 'verifying' ? 'Checking the file.' : `${mb(d.received)} of ${d.total ? mb(d.total) : 'unknown size'}`}</p>
          <Button onClick={() => send('/cancel')}>Cancel</Button>
        </>
      )}
      {ready && (
        <div className="flex gap-2">
          <Button onClick={() => send('/install')}>{installLabel(u)}</Button>
          <Button onClick={() => send('/later')}>Later</Button>
        </div>
      )}
      {offer && (
        <>
          {d.error && <p className="text-xs text-danger">{d.error}</p>}
          {u.portable && <p className="text-xs">Portable copy: get the new portable build from the release page.</p>}
          {u.asset?.sizeBytes > 0 && <p className="text-xs">Size: {mb(u.asset.sizeBytes)}</p>}
          <div className="flex items-center gap-2">
            {u.asset?.sha256 && !u.portable && <Button onClick={() => send('/download')}>Download</Button>}
            <Button onClick={() => setHidden(u.latest)}>Later</Button>
            <Page u={u} />
          </div>
        </>
      )}
    </aside>
  );
}

export function UpdatePanel() {
  const { u, send } = useUpdate();
  const [busy, setBusy] = useState(false);
  if (!u) return null;
  const text = u.status === 'idle' ? 'Not checked yet.' : u.status === 'error' ? u.error : u.status === 'current' ? 'You are up to date.'
    : u.status === 'conflict' ? `Version ${u.latest}: the two update servers disagree, so download is off.` : `Version ${u.latest} is available.`;
  return (
    <section aria-label="Updates" className="space-y-2 p-4 text-sm">
      <h2 className="font-semibold">Updates</h2>
      <p>Current version {u.current}. {text} <Page u={u} /></p>
      <p className="text-xs text-ink-faint">Last checked: {u.checkedAt ? new Date(u.checkedAt).toLocaleString() : 'never'}. Source: {u.source === 'primary' ? 'Firebase Hosting' : u.source === 'live' ? 'Cloudflare Worker' : 'none'}.</p>
      <label className="flex gap-2"><input type="checkbox" checked={u.auto} onChange={(e) => send('/auto', { auto: e.target.checked })} />Download updates automatically</label>
      <div className="flex gap-2">
        <Button busy={busy} onClick={async () => { setBusy(true); await send('/check'); setBusy(false); }}>Check now</Button>
        {u.download.state === 'ready' && <Button onClick={() => send('/install')}>{installLabel(u)}</Button>}
      </div>
    </section>
  );
}
