import type { Preset } from '@shared/types';
import { BookmarkPlus, ChevronDown, Trash2 } from 'lucide-react';
import { useCallback, useRef, useState } from 'react';
import { api } from '../lib/api';
import { useDismiss, usePoll } from '../lib/hooks';
import { NameDialog } from './NameDialog';
import { useToast } from './ui';

/** Apply, save and delete render-setting presets. */
export function PresetMenu({ onApply, onSaveCurrent }: { onApply: (p: Preset) => void; onSaveCurrent: (name: string) => Promise<Preset> }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState({ top: 0, left: 0 });
  const [saving, setSaving] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(box, open, close);
  const { data, refresh } = usePoll(() => api.presets(), 60_000, true);
  const presets = data?.presets ?? [];
  const builtIn = presets.filter((p) => p.builtIn);
  const mine = presets.filter((p) => !p.builtIn);

  return (
    <div ref={box} className="relative">
      <button aria-haspopup="menu" aria-expanded={open} onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setAt({ top: r.bottom + 4, left: Math.max(8, r.right - 288) }); setOpen((o) => !o); }} className="flex h-8 items-center gap-1.5 rounded-md border border-line px-2.5 text-xs text-ink-soft hover:border-line-strong hover:text-ink">
        Presets <ChevronDown className="size-3" aria-hidden />
      </button>
      {open && (
        <div role="menu" aria-label="Presets" style={at} className="scroll-thin fixed z-50 max-h-[70vh] w-72 overflow-y-auto rounded-lg border border-line-strong bg-surface p-1.5 shadow-2xl">
          <p className="px-2.5 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-ink-faint">Built in</p>
          {builtIn.map((p) => (
            <button key={p.id} role="menuitem" onClick={() => { onApply(p); setOpen(false); }} className="block w-full truncate rounded-md px-2.5 py-1.5 text-left text-sm text-ink-soft hover:bg-raised/60 hover:text-ink">
              {p.name}
            </button>
          ))}
          <p className="px-2.5 pb-1 pt-2.5 text-[11px] font-semibold uppercase tracking-wide text-ink-faint">My presets</p>
          {mine.length === 0 && <p className="px-2.5 pb-1 text-xs text-ink-faint">None yet. Save your current settings below.</p>}
          {mine.map((p) => (
            <div key={p.id} className="flex items-center gap-1">
              <button role="menuitem" onClick={() => { onApply(p); setOpen(false); }} className="min-w-0 flex-1 truncate rounded-md px-2.5 py-1.5 text-left text-sm text-ink-soft hover:bg-raised/60 hover:text-ink">
                {p.name}
              </button>
              <button
                aria-label={`Delete preset ${p.name}`}
                className="rounded p-1.5 text-ink-faint hover:bg-danger-dim hover:text-danger"
                onClick={async () => {
                  try {
                    await api.deletePreset(p.id);
                    await refresh();
                  } catch (e) {
                    toast.error((e as Error).message);
                  }
                }}
              >
                <Trash2 className="size-3.5" />
              </button>
            </div>
          ))}
          <div className="mt-1 border-t border-line pt-1">
            <button role="menuitem" onClick={() => { setOpen(false); setSaving(true); }} className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm text-signal hover:bg-raised/60">
              <BookmarkPlus className="size-3.5" aria-hidden /> Save current settings as…
            </button>
          </div>
        </div>
      )}
      {saving && (
        <NameDialog
          title="Save preset"
          label="Preset name"
          confirm="Save preset"
          hint="Stores outputs, quality, despill and matte-tool settings. Hints, render ranges and garbage mattes belong to one clip and are not saved. Using an existing name replaces that preset."
          onCancel={() => setSaving(false)}
          onSubmit={async (name) => {
            try {
              const p = await onSaveCurrent(name);
              setSaving(false);
              await refresh();
              toast.success(`Saved preset "${p.name}".`);
            } catch (e) {
              toast.error((e as Error).message);
            }
          }}
        />
      )}
    </div>
  );
}
