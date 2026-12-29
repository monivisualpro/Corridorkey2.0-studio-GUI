import { useEffect, useState } from 'react';
import { Button } from './ui';

export function UpdateCheck() {
  const [s, setS] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const load = async (path: string, method = 'GET') => {
    setBusy(true);
    try { setS(await (await fetch(path, { method })).json()); } catch { setS({ status: 'error', error: 'Could not check for updates.' }); }
    setBusy(false);
  };
  useEffect(() => { void load('/api/update'); }, []);
  const text = !s || s.status === 'idle' ? 'Not checked yet.'
    : s.status === 'error' ? s.error
    : s.status === 'current' ? 'You are up to date.'
    : s.status === 'conflict' ? `Version ${s.latest}: the two update servers disagree. Use the release page.`
    : `Version ${s.latest} is available.`;
  return (
    <div className="space-y-1 p-4 text-sm">
      <p>Version {s?.current}. {text}</p>
      {s?.releasePage && s.status !== 'current' && <a className="underline" href={s.releasePage} target="_blank" rel="noreferrer">Open release page</a>}
      <Button busy={busy} onClick={() => load('/api/update/check', 'POST')}>Check for updates</Button>
    </div>
  );
}
