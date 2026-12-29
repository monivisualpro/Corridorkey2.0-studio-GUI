import type { LicenseComponent } from '@shared/types';
import { ExternalLink, Scale } from 'lucide-react';
import { useState } from 'react';
import { api } from '../lib/api';
import { usePoll } from '../lib/hooks';
import { Badge, CopyButton, Notice } from './ui';

const SCOPE: Record<LicenseComponent['scope'], { label: string; tone: 'ok' | 'warn' | 'info' | 'neutral' }> = {
  'this-gui': { label: 'This interface', tone: 'ok' },
  engine: { label: 'Engine (not MIT)', tone: 'warn' },
  model: { label: 'Third-party model', tone: 'info' },
  npm: { label: 'Libraries', tone: 'neutral' },
};

export function LicensesView() {
  const { data, error } = usePoll(() => api.licenses(), 600000);
  const [open, setOpen] = useState<string | null>('studio');

  return (
    <div className="scroll-thin mx-auto w-full max-w-4xl flex-1 space-y-5 overflow-y-auto p-6">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight"><Scale className="size-5" aria-hidden />Licenses</h1>
        <p className="text-sm text-ink-soft">What you may do with this software, and who made each part of it.</p>
      </div>

      <Notice tone="info" title="Two different licences apply">
        The interface and server in this app (everything outside the <code className="font-mono">engine/</code> folder) are released under the <strong>MIT License</strong> by Moni Visual Pro. The <strong>CorridorKey engine and weights</strong> are not MIT: they stay under the Corridor Key Licence 2.0 from Corridor Digital, and the other models keep their publishers' licences.
      </Notice>

      {error && <Notice tone="bad">{error}</Notice>}

      {data && (
        <>
          <section aria-labelledby="terms" className="rounded-lg border border-amber/30 bg-amber-dim/40 p-4">
            <h2 id="terms" className="mb-2 text-sm font-semibold text-amber">CorridorKey engine: the short version</h2>
            <ul className="list-disc space-y-1.5 pl-5 text-sm text-ink-soft">
              {data.engineTerms.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
            <p className="mt-3 text-xs text-ink-faint">This is a plain-language summary, not legal advice. The full text below is what applies.</p>
          </section>

          <ul className="space-y-2">
            {data.components.map((c) => {
              const expanded = open === c.id;
              return (
                <li key={c.id} className="rounded-lg border border-line bg-surface">
                  <button aria-expanded={expanded} onClick={() => setOpen(expanded ? null : c.id)} className="flex w-full flex-wrap items-center justify-between gap-2 p-4 text-left">
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold">{c.name}</span>
                      <span className="block text-xs text-ink-faint">{c.role}</span>
                    </span>
                    <span className="flex items-center gap-2">
                      <Badge tone={SCOPE[c.scope].tone}>{SCOPE[c.scope].label}</Badge>
                      <Badge>{c.licenseName}</Badge>
                    </span>
                  </button>
                  {expanded && (
                    <div className="space-y-3 border-t border-line p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-soft">
                        <span>Copyright holder: {c.holder}</span>
                        <span className="flex items-center gap-2">
                          <a href={c.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline underline-offset-2 hover:text-ink">
                            Source <ExternalLink className="size-3" aria-hidden />
                          </a>
                          <CopyButton text={c.text} label="Copy text" />
                        </span>
                      </div>
                      <pre tabIndex={0} aria-label={`${c.name} licence text`} className="scroll-thin max-h-96 overflow-auto whitespace-pre-wrap rounded-md border border-line bg-bg p-3 font-mono text-xs leading-relaxed text-ink-soft">{c.text || 'Licence text not found on disk.'}</pre>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}
