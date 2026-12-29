import { useEffect, useState } from 'react';
import type { HfTokenStatus } from '@shared/types';
import { api } from '../lib/api';
import { Badge, Button, useToast } from './ui';

/** The Hugging Face token: status, save (checked with Hugging Face), remove, and how to get one. */
export function HfAccessCard() {
  const toast = useToast();
  const [status, setStatus] = useState<HfTokenStatus | null>(null);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState<'save' | 'remove' | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    let on = true;
    api.hfToken().then((s) => on && setStatus(s)).catch(() => undefined);
    return () => { on = false; };
  }, []);

  const save = async () => {
    setBusy('save');
    setNote(null);
    try {
      const r = await api.saveHfToken(value);
      setStatus({ set: r.set, source: r.source, masked: r.masked });
      setValue('');
      if (r.verified) toast.success(`Token saved. Hugging Face says it belongs to ${r.user}.`);
      else setNote(`Token saved, but it could not be checked: ${r.note ?? 'no answer from Hugging Face.'}`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    setBusy('remove');
    try {
      setStatus(await api.removeHfToken());
      toast.success('The saved token was removed from this computer.');
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <section aria-labelledby="hf-access" className="space-y-3 rounded-lg border border-line bg-surface p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="hf-access" className="text-base font-semibold">Hugging Face access</h2>
        {status?.set ? <Badge tone="ok">Token {status.masked} ({status.source === 'environment' ? 'from HF_TOKEN' : 'saved'})</Badge> : <Badge>No token</Badge>}
      </div>
      <p className="text-sm text-ink-soft">
        Optional. Some models on Hugging Face ask you to sign in and accept their licence before they download, and a token also avoids download rate limits. None of the models offered here needs one today; use it if a download answers "asks for a login".
      </p>

      <div className="flex flex-wrap items-end gap-2">
        <label className="min-w-64 flex-1 text-xs font-medium text-ink-soft">
          Hugging Face token
          <input
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && value.trim() && void save()}
            placeholder="hf_…"
            aria-label="Hugging Face token"
            className="mt-1 h-9 w-full rounded-md border border-line-strong bg-bg px-2 font-mono text-sm text-ink"
          />
        </label>
        <Button variant="primary" busy={busy === 'save'} disabled={!value.trim()} onClick={() => void save()}>Save and check</Button>
        <Button busy={busy === 'remove'} disabled={!status?.set || status.source === 'environment'} onClick={() => void remove()}>Remove</Button>
      </div>
      {note && <p role="status" className="text-xs text-amber">{note}</p>}

      <details className="rounded-md border border-line p-3">
        <summary className="cursor-pointer text-sm font-medium">How to get a token, step by step</summary>
        <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm text-ink-soft">
          <li>Create a free account at <a className="underline underline-offset-2 hover:text-ink" href="https://huggingface.co/join" target="_blank" rel="noreferrer">huggingface.co/join</a> and confirm your email.</li>
          <li>Open <a className="underline underline-offset-2 hover:text-ink" href="https://huggingface.co/settings/tokens" target="_blank" rel="noreferrer">huggingface.co/settings/tokens</a>, press <strong className="font-medium text-ink">Create new token</strong>, choose the type <strong className="font-medium text-ink">Read</strong> (a fine-grained token also works if it has read access to the repositories you need), give it a name such as "Corridorkey2.0 studio-GUI" and create it.</li>
          <li>Copy the token now. It starts with <span className="font-mono">hf_</span> and Hugging Face shows it only once.</li>
          <li>For a gated model, open that model's page on Hugging Face while signed in to the same account (the link under each model on this page) and press <strong className="font-medium text-ink">Agree and access repository</strong>. Access is sometimes instant and sometimes needs the publisher's approval.</li>
          <li>Paste the token above and press <strong className="font-medium text-ink">Save and check</strong>. Studio asks Hugging Face to confirm it and shows whose it is.</li>
          <li>Press <strong className="font-medium text-ink">Download</strong> on the model, or <strong className="font-medium text-ink">Try again</strong> if it failed before.</li>
        </ol>
        <div className="mt-3 space-y-1 text-xs text-ink-faint">
          <p>The token is stored only on this computer, in the app's data folder, in a file only your user account can read. It is sent only to the Hugging Face address, never shown again (only its first and last characters), and never written to the log.</p>
          <p>Prefer not to save it? Start the app with the environment variable <span className="font-mono">HF_TOKEN</span> set instead. You can revoke a token any time on the same Hugging Face page.</p>
        </div>
      </details>
    </section>
  );
}
