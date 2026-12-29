import { useEffect, useRef, useState } from 'react';
import { Button, Field, TextInput } from './ui';

/** Small modal that asks for one line of text (project name, preset name). */
export function NameDialog({
  title,
  label,
  initial = '',
  confirm,
  hint,
  onCancel,
  onSubmit,
}: {
  title: string;
  label: string;
  initial?: string;
  confirm: string;
  hint?: string;
  onCancel: () => void;
  onSubmit: (name: string) => void | Promise<void>;
}) {
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  const trimmed = value.trim();

  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onCancel();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  const submit = async () => {
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      await onSubmit(trimmed);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div role="dialog" aria-modal="true" aria-labelledby="name-title" className="w-full max-w-sm space-y-4 rounded-xl border border-line-strong bg-surface p-5 shadow-2xl">
        <h2 id="name-title" className="text-base font-semibold">{title}</h2>
        <Field label={label} hint={hint}>
          {(id) => (
            <TextInput id={id} ref={ref} value={value} maxLength={80} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void submit()} />
          )}
        </Field>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onCancel}>Cancel</Button>
          <Button variant="primary" busy={busy} disabled={!trimmed} onClick={() => void submit()}>{confirm}</Button>
        </div>
      </div>
    </div>
  );
}
