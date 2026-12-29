import { useEffect, useState } from 'react';
import { Button, useToast } from './ui';

export function ModelBar({ modelId, licence, commercial }: { modelId: string; licence: string; commercial: boolean }) {
  const toast = useToast();
  const [state, setState] = useState<{ loaded: string | null; bytes: number }>({ loaded: null, bytes: 0 });
  const [busy, setBusy] = useState(false);
  const call = async (url: string, method = 'POST') => {
    setBusy(true);
    try {
      const r = await fetch(url, { method });
      const body = await r.json();
      if (!r.ok) throw new Error(body.error?.message ?? body.error ?? 'Request failed');
      setState(body);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => { void call('/api/vram', 'GET'); }, [modelId]);
  return (
    <div className="space-y-2 border-b border-line px-4 py-2 text-xs">
      <p className={commercial ? 'text-ink-faint' : 'text-danger'}><strong>{commercial ? 'Commercial work: allowed. ' : 'Non-commercial only. '}</strong>{licence}</p>
      <div className="flex gap-1">
        <Button busy={busy} onClick={() => call(`/api/vram/load/${modelId}`)}>Load</Button>
        <Button disabled={!state.loaded || busy} onClick={() => call('/api/vram/unload')}>Unload / free VRAM</Button>
      </div>
      <p className="text-ink-faint">{state.loaded ? `${state.loaded} on GPU (${(state.bytes / 1e9).toFixed(1)} GB)` : 'No model held on the GPU'}. Jobs load their own copy and unload this first.</p>
    </div>
  );
}
