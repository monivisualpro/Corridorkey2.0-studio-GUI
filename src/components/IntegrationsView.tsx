import type { IntegrationDoc } from '@shared/types';
import { Download } from 'lucide-react';
import { useState } from 'react';
import { api } from '../lib/api';
import { usePoll } from '../lib/hooks';
import { Button, CopyButton, EmptyState, Notice } from './ui';

export function IntegrationsView() {
  const { data, error } = usePoll(() => api.integrations(), 600000);
  const [docId, setDocId] = useState<string>('rest-api');
  const docs: IntegrationDoc[] = data?.integrations ?? [];
  const doc = docs.find((d) => d.id === docId) ?? docs[0];
  const [fileName, setFileName] = useState<string | null>(null);
  const file = doc?.files.find((f) => f.name === fileName) ?? doc?.files[0];

  const download = () => {
    if (!file) return;
    const url = URL.createObjectURL(new Blob([file.content], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = file.name;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="scroll-thin mx-auto w-full max-w-5xl flex-1 space-y-5 overflow-y-auto p-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Integrations</h1>
        <p className="text-sm text-ink-soft">
          The Studio has an HTTP API, so any host application or pipeline script can send clips to it. These are the same tools the Studio itself uses.
        </p>
      </div>

      <Notice tone="info" title="Using DaVinci Resolve, After Effects, Premiere or Nuke?">
        Render or export your clip to a watch folder and let the watch-folder script below key it. The results come back as files you can import. There is no host plug-in to install, so there is nothing that can fall out of date.
      </Notice>

      {error && <Notice tone="bad">{error}</Notice>}
      {!doc ? (
        <EmptyState icon={<span />} title="Loading">Reading the integration files…</EmptyState>
      ) : (
        <div className="grid gap-5 md:grid-cols-[14rem_1fr]">
          <nav aria-label="Integrations" className="space-y-1">
            {docs.map((d) => (
              <button
                key={d.id}
                aria-current={d.id === doc.id}
                onClick={() => { setDocId(d.id); setFileName(null); }}
                className={`w-full rounded-md px-3 py-2 text-left text-sm ${d.id === doc.id ? 'bg-raised text-ink' : 'text-ink-soft hover:bg-raised/60'}`}
              >
                {d.name}
              </button>
            ))}
          </nav>
          <section className="min-w-0 space-y-3">
            <p className="text-sm text-ink-soft">{doc.description}</p>
            {file && (
              <div className="overflow-hidden rounded-lg border border-line bg-surface">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2">
                  <div className="min-w-0">
                    <p className="truncate font-mono text-sm">{file.name}</p>
                    <p className="truncate text-xs text-ink-faint">{file.description}</p>
                  </div>
                  <div className="flex gap-2">
                    <CopyButton text={file.content} />
                    <Button size="sm" icon={<Download className="size-3.5" aria-hidden />} onClick={download}>Save file</Button>
                  </div>
                </div>
                <pre tabIndex={0} aria-label={file.name} className="scroll-thin max-h-[32rem] overflow-auto p-4 font-mono text-xs leading-relaxed text-ink-soft">{file.content}</pre>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
