import type { Job } from '@shared/types';
import { CheckCircle2, Clock, Download, FolderOpen, Film, Loader2, RotateCcw, Terminal, Trash2, XCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { formatBytes, formatDuration, formatTime } from '../lib/format';
import { usePoll } from '../lib/hooks';
import { Badge, Button, EmptyState, Notice, ProgressBar, useToast } from './ui';

function StatusBadge({ job }: { job: Job }) {
  switch (job.status) {
    case 'completed':
      return <Badge tone="ok"><CheckCircle2 className="size-3" aria-hidden />Done</Badge>;
    case 'processing':
      return <Badge tone="info"><Loader2 className="size-3 animate-spin" aria-hidden />Rendering</Badge>;
    case 'queued':
      return <Badge><Clock className="size-3" aria-hidden />Waiting</Badge>;
    case 'cancelled':
      return <Badge tone="warn">Cancelled</Badge>;
    default:
      return <Badge tone="bad"><XCircle className="size-3" aria-hidden />Failed</Badge>;
  }
}

function LogView({ jobId, running, initial }: { jobId: string; running: boolean; initial: string[] }) {
  const { data } = usePoll(() => api.job(jobId), 1500, true);
  const lines = data?.job.logs ?? initial;
  const box = useRef<HTMLPreElement>(null);
  const stick = useRef(true);
  useEffect(() => {
    const el = box.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [lines.length]);
  return (
    <pre
      ref={box}
      tabIndex={0}
      aria-label="Engine log"
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      }}
      className="scroll-thin max-h-72 overflow-auto rounded-md border border-line bg-bg p-3 font-mono text-xs leading-relaxed text-ink-soft"
    >
      {lines.map((l, i) => (
        <span key={i} className={`block whitespace-pre-wrap break-all ${/error|traceback|exception/i.test(l) ? 'text-danger' : /warning/i.test(l) ? 'text-amber' : l.startsWith('$') ? 'text-info' : ''}`}>
          {l}
        </span>
      ))}
      {running && <span className="block text-ink-faint">…</span>}
    </pre>
  );
}

export function QueueView({
  jobs,
  onChanged,
  openInStudio,
  goToSetup,
  projectNames,
}: {
  jobs: Job[];
  onChanged: () => void;
  openInStudio: (clipId: string, jobId: string) => void;
  goToSetup?: () => void;
  /** Project names by id. Shown on each job when there is more than one project. */
  projectNames?: Record<string, string>;
}) {
  const toast = useToast();
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (open === null && jobs[0]) setOpen(jobs[0].id);
  }, [jobs, open]);

  const act = async (id: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(id);
    try {
      await fn();
      if (ok) toast.success(ok);
      onChanged();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="scroll-thin mx-auto w-full max-w-5xl flex-1 space-y-4 overflow-y-auto p-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Render queue</h1>
        <p className="text-sm text-ink-soft">Jobs run one at a time because they share the GPU. Closing the app stops a running job.</p>
      </div>

      {jobs.length === 0 ? (
        <div className="rounded-lg border border-line bg-surface">
          <EmptyState icon={<Film className="size-10" />} title="No renders yet">
            Start a render from the Studio and it will appear here with live progress and the engine log.
          </EmptyState>
        </div>
      ) : (
        <ul className="space-y-3">
          {jobs.map((job) => {
            const expanded = open === job.id;
            const active = job.status === 'processing' || job.status === 'queued';
            const elapsed = job.startedAt ? ((job.finishedAt ? Date.parse(job.finishedAt) : Date.now()) - Date.parse(job.startedAt)) / 1000 : 0;
            const eta = job.status === 'processing' && job.fps > 0 ? (job.totalFrames - job.currentFrame) / job.fps : 0;
            return (
              <li key={job.id} className="rounded-lg border border-line bg-surface">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-3 p-4">
                  <div className="min-w-0 flex-1 basis-60">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="truncate text-sm font-semibold">{job.name}</h2>
                      <StatusBadge job={job} />
                      {projectNames && Object.keys(projectNames).length > 1 && job.projectId && projectNames[job.projectId] && <Badge>{projectNames[job.projectId]}</Badge>}
                    </div>
                    <p className="mt-0.5 truncate text-xs text-ink-faint">
                      {formatTime(job.createdAt)} · {job.params.outputs.join(', ')} · {job.params.outputFormat === 'exr' ? 'EXR' : 'video'}{job.params.screenColor === 'blue' && ' · blue screen (experimental)'}{job.refine?.status === 'completed' && ' · matte tools applied'}
                      {job.params.numFrames > 0 && ` · first ${job.params.numFrames} frames`}
                    </p>
                  </div>

                  <div className="w-full basis-56 sm:w-64 sm:flex-none">
                    <div className="mb-1 flex justify-between text-xs">
                      <span className="truncate text-ink-soft">{job.stage}</span>
                      <span className="font-mono text-ink">{job.progress}%</span>
                    </div>
                    <ProgressBar value={job.progress} label={`${job.name} progress`} tone={job.status === 'failed' ? 'bad' : job.status === 'cancelled' ? 'warn' : 'ok'} indeterminate={job.status === 'queued'} />
                    <p className="mt-1 font-mono text-xs text-ink-faint">
                      {job.currentFrame}/{job.totalFrames} frames
                      {job.fps > 0 && ` · ${job.fps} fps`}
                      {eta > 0 && ` · ${formatDuration(eta)} left`}
                      {!active && elapsed > 0 && ` · took ${formatDuration(elapsed)}`}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {job.status === 'completed' && (
                      <Button size="sm" variant="primary" onClick={() => openInStudio(job.clipId, job.id)}>
                        View
                      </Button>
                    )}
                    {active && (
                      <Button size="sm" variant="danger" busy={busy === job.id} onClick={() => act(job.id, () => api.cancelJob(job.id), 'Cancelling')}>
                        Cancel
                      </Button>
                    )}
                    {!active && (
                      <>
                        <Button size="sm" icon={<RotateCcw className="size-3.5" aria-hidden />} busy={busy === job.id} onClick={() => act(job.id, () => api.rerunJob(job.id), 'Queued again')}>
                          Run again
                        </Button>
                        <Button size="sm" variant="ghost" icon={<Trash2 className="size-3.5" aria-hidden />} aria-label={`Remove ${job.name}`} onClick={() => {
                          const files = job.status === 'completed' && window.confirm('Also delete the rendered files from disk?\n\nOK = delete files, Cancel = keep them.');
                          void act(job.id, () => api.deleteJob(job.id, files), 'Removed');
                        }}>
                          Remove
                        </Button>
                      </>
                    )}
                    <Button size="sm" variant="ghost" icon={<Terminal className="size-3.5" aria-hidden />} aria-expanded={expanded} onClick={() => setOpen(expanded ? null : job.id)}>
                      Log
                    </Button>
                  </div>
                </div>

                {job.status === 'failed' && job.error && (
                  <div className="px-4 pb-4">
                    <Notice
                      tone="bad"
                      title="Why it failed"
                      action={goToSetup && /Setup/.test(job.error) ? <Button size="sm" onClick={goToSetup}>Open Setup</Button> : undefined}
                    >
                      {job.error}
                    </Notice>
                  </div>
                )}

                {job.status === 'completed' && (job.outputs.length > 0 || (job.refine?.outputs.length ?? 0) > 0) && (
                  <div className="border-t border-line px-4 py-3">
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-faint">Results</h3>
                      <Button size="sm" variant="ghost" icon={<FolderOpen className="size-3.5" aria-hidden />} onClick={() => act(job.id, async () => { const r = await api.revealJob(job.id); toast.success(`Opened ${r.path}`); })}>
                        Open folder
                      </Button>
                    </div>
                    <ul className="grid gap-1.5 sm:grid-cols-2">
                      {[...job.outputs, ...(job.refine?.outputs ?? [])].map((o) => (
                        <li key={`${o.refined ? 'r:' : ''}${o.fileName}`} className="flex items-center justify-between gap-2 rounded-md bg-bg px-3 py-2">
                          <span className="min-w-0">
                            <span className="block truncate text-xs text-ink">{o.refined && <Badge tone="ok">Refined</Badge>} {o.fileName}</span>
                            <span className="text-xs text-ink-faint">{o.isDirectory ? 'Folder' : formatBytes(o.sizeBytes)}{o.isDirectory && ` · ${formatBytes(o.sizeBytes)}`}</span>
                          </span>
                          {o.downloadUrl ? (
                            <a href={o.downloadUrl} download className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-line-strong px-2.5 text-xs text-ink hover:border-ink-faint">
                              <Download className="size-3.5" aria-hidden />
                              Save
                            </a>
                          ) : (
                            <span className="text-xs text-ink-faint">in output folder</span>
                          )}
                        </li>
                      ))}
                    </ul>
                    <p className="mt-2 break-all text-xs text-ink-faint">Saved in {job.outputDir}</p>
                  </div>
                )}

                {expanded && (
                  <div className="border-t border-line p-4">
                    <LogView jobId={job.id} running={active} initial={job.logs} />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
