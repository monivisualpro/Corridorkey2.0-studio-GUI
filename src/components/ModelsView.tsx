import type { AppConfig, ModelInfo, ModelsStatus } from '@shared/types';
import { AlertTriangle, CheckCircle2, ExternalLink, FolderSync, HardDrive, Pause, Play, RotateCw, ShieldCheck, X } from 'lucide-react';
import { useState } from 'react';
import { api } from '../lib/api';
import { formatBytes, formatDuration } from '../lib/format';
import { HfAccessCard } from './HfAccessCard';
import { Badge, Button, Field, Notice, Panel, ProgressBar, TextInput, useToast } from './ui';

const CATEGORY: Record<ModelInfo['category'], string> = {
  core: 'CorridorKey',
  foundation: 'Vision backbone',
  recurrent: 'Temporal model',
  geometry: 'Geometry model',
  optional: 'Optional',
};

function ModelRow({ m, onChanged }: { m: ModelInfo; onChanged: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const pct = m.totalBytes > 0 ? (m.progressBytes / m.totalBytes) * 100 : 0;
  const run = async (label: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(label);
    try {
      await fn();
      if (ok) toast.success(ok);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
      onChanged();
    }
  };
  const live = m.status === 'downloading' || m.status === 'queued';

  return (
    <li className="rounded-lg border border-line bg-surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-72">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold">{m.name}</h3>
            <Badge>{CATEGORY[m.category]}</Badge>
            <span title={m.commercialNote}>
              <Badge tone={m.commercial === 'yes' ? 'ok' : m.commercial === 'terms' ? 'warn' : 'bad'}>
                {m.commercial === 'yes' ? 'Commercial use OK' : m.commercial === 'terms' ? 'Commercial use with terms' : 'Non-commercial'}
              </Badge>
            </span>
            {m.status === 'downloaded' && (
              <Badge tone="ok">
                <CheckCircle2 className="size-3" aria-hidden />
                Installed{m.verified ? ' · checksum verified' : ''}
              </Badge>
            )}
            {m.status === 'paused' && <Badge tone="warn">Paused</Badge>}
            {m.status === 'queued' && <Badge>Waiting</Badge>}
            {m.status === 'error' && <Badge tone="bad">Failed</Badge>}
          </div>
          <p className="mt-1 text-sm text-ink-soft">{m.description}</p>
          <p className={`mt-1 text-xs ${m.commercial === 'no' ? 'text-danger' : 'text-ink-faint'}`}>{m.commercialNote}</p>
          <p className="mt-1 text-xs text-ink-faint">
            {m.publisher} ·{' '}
            <a href={m.licenseUrl} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-ink">
              {m.license}
            </a>{' '}
            · <a href={m.sourceUrl} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-ink">Model page</a>
            · {m.sizeIsEstimate ? 'about ' : ''}
            {formatBytes(m.totalBytes)} · saved in <span className="font-mono">{m.destination}</span>
          </p>
          {m.needsAcceptance && m.status !== 'downloaded' && (
            <label className="mt-2 flex items-start gap-2 rounded-md border border-line p-2 text-xs text-ink-soft">
              <input
                type="checkbox"
                className="mt-0.5 size-4 accent-[var(--color-signal)]"
                checked={m.licenceAccepted}
                aria-label={`I have read the licence of ${m.name}`}
                onChange={(e) => run('ack', async () => { await api.setLicence(m.id, e.target.checked); })}
              />
              <span>
                I have read the <a className="underline underline-offset-2" href={m.licenseUrl} target="_blank" rel="noreferrer">licence</a> ({m.license}) and accept its terms.
                {m.commercial === 'no' ? ' This model is not for commercial or paid work.' : ' Commercial use is allowed only within its restrictions.'}
              </span>
            </label>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {m.status === 'not_downloaded' && (
            <Button size="sm" variant="primary" busy={busy === 'dl'} disabled={m.needsAcceptance && !m.licenceAccepted} icon={<DownloadIcon />} onClick={() => run('dl', () => api.downloadModel(m.id))}>
              Download
            </Button>
          )}
          {m.status === 'error' && (
            <Button size="sm" variant="primary" busy={busy === 'dl'} icon={<RotateCw className="size-3.5" aria-hidden />} onClick={() => run('dl', () => api.modelAction('resume', m.id))}>
              Try again
            </Button>
          )}
          {m.status === 'paused' && (
            <Button size="sm" variant="primary" busy={busy === 'dl'} icon={<Play className="size-3.5" aria-hidden />} onClick={() => run('dl', () => api.modelAction('resume', m.id))}>
              Resume
            </Button>
          )}
          {live && (
            <Button size="sm" icon={<Pause className="size-3.5" aria-hidden />} onClick={() => run('p', () => api.modelAction('pause', m.id))}>
              Pause
            </Button>
          )}
          {(live || m.status === 'paused' || m.status === 'error') && (
            <Button size="sm" variant="ghost" icon={<X className="size-3.5" aria-hidden />} onClick={() => run('c', () => api.modelAction('cancel', m.id), 'Download cancelled and partial files removed.')}>
              Cancel
            </Button>
          )}
          {m.status === 'downloaded' && (
            <Button
              size="sm"
              variant="ghost"
              busy={busy === 'v'}
              icon={<ShieldCheck className="size-3.5" aria-hidden />}
              onClick={() =>
                run('v', async () => {
                  const r = await api.verifyModel(m.id);
                  if (r.ok) toast.success(r.checked > 0 ? `${m.name}: ${r.checked} file${r.checked === 1 ? '' : 's'} match the published checksum.` : `${m.name}: ${r.note ?? 'Sizes match.'}`);
                  else toast.error(`${m.name}: ${r.problems.join(' ')}`);
                })
              }
            >
              Verify
            </Button>
          )}
        </div>
      </div>

      {(m.status !== 'downloaded' && m.status !== 'not_downloaded') && (
        <div className="mt-3 space-y-1.5">
          <ProgressBar value={pct} label={`${m.name} download`} tone={m.status === 'error' ? 'bad' : m.status === 'paused' ? 'warn' : 'ok'} indeterminate={m.status === 'queued'} />
          <p className="flex flex-wrap justify-between gap-2 font-mono text-xs text-ink-faint">
            <span>
              {formatBytes(m.progressBytes)} of {formatBytes(m.totalBytes)}
              {m.status === 'downloading' && m.speedBytesPerSec > 0 && ` · ${formatBytes(m.speedBytesPerSec)}/s`}
              {m.status === 'downloading' && m.etaSeconds > 0 && ` · ${formatDuration(m.etaSeconds)} left`}
            </span>
            {m.detail && <span className="font-sans text-ink-soft">{m.detail}</span>}
          </p>
        </div>
      )}
      {m.status === 'error' && m.error && (
        <p role="alert" className="mt-2 flex items-start gap-2 text-sm text-danger">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          {m.error}
        </p>
      )}
    </li>
  );
}

const DownloadIcon = () => (
  <svg className="size-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M12 3v12m0 0 4-4m-4 4-4-4M5 21h14" />
  </svg>
);

export function ModelsView({ status, config, onChanged, onConfigChanged }: { status: ModelsStatus | null; config: AppConfig | null; onChanged: () => void; onConfigChanged: () => void }) {
  const toast = useToast();
  const [target, setTarget] = useState('');
  const [moving, setMoving] = useState(false);
  const [mirror, setMirror] = useState<string | null>(null);
  const [downloadingAll, setDownloadingAll] = useState(false);

  if (!status) {
    return <div className="p-6 text-sm text-ink-soft">Loading models…</div>;
  }
  const required = status.models.filter((m) => m.category !== 'optional');
  const optional = status.models.filter((m) => m.category === 'optional');
  const missing = required.filter((m) => m.status !== 'downloaded');
  const idle = missing.filter((m) => m.status === 'not_downloaded' || m.status === 'paused' || m.status === 'error');
  const needed = missing.reduce((a, m) => a + Math.max(0, m.totalBytes - m.progressBytes), 0);
  const lowDisk = status.freeDiskBytes !== null && needed > 0 && status.freeDiskBytes < needed + 512 * 1024 ** 2;
  const speed = status.models.reduce((a, m) => a + m.speedBytesPerSec, 0);

  const downloadAll = async () => {
    setDownloadingAll(true);
    try {
      await api.downloadAllModels();
      onChanged();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setDownloadingAll(false);
    }
  };

  const relocate = async () => {
    setMoving(true);
    try {
      const r = await api.relocateModels(target.trim());
      toast.success(r.moved.length ? `Moved ${r.moved.join(' and ')} to ${r.targetRoot}.` : 'The models are already in that folder.');
      setTarget('');
      onChanged();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setMoving(false);
    }
  };

  const saveMirror = async () => {
    if (mirror === null) return;
    try {
      await api.patchConfig({ hfEndpoint: mirror.trim() });
      toast.success('Download host saved.');
      setMirror(null);
      onConfigChanged();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <div className="scroll-thin mx-auto w-full max-w-5xl flex-1 space-y-5 overflow-y-auto p-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Models</h1>
          <p className="text-sm text-ink-soft">
            {status.isComplete
              ? 'Everything the engine needs is installed.'
              : `${missing.length} of ${required.length} downloads still needed (${formatBytes(needed)}).`}
          </p>
        </div>
        {!status.isComplete && (
          <Button variant="primary" busy={downloadingAll} disabled={idle.length === 0} icon={<DownloadIcon />} onClick={downloadAll}>
            Download everything missing
          </Button>
        )}
      </div>

      <Panel>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-sm">
          <span className="font-medium">{status.percentage}% installed</span>
          <span className="font-mono text-xs text-ink-faint">
            {formatBytes(status.downloadedBytes)} of {formatBytes(status.totalBytes)}
            {speed > 0 && ` · ${formatBytes(speed)}/s`}
            {status.freeDiskBytes !== null && ` · ${formatBytes(status.freeDiskBytes)} free on this drive`}
          </span>
        </div>
        <ProgressBar value={status.percentage} label="All models" />
      </Panel>

      {lowDisk && (
        <Notice tone="warn" title="Not enough free disk space">
          The remaining downloads need about <strong>{formatBytes(needed)}</strong> but this drive has {formatBytes(status.freeDiskBytes ?? 0)} free. Move the models to a bigger drive below.
        </Notice>
      )}

      <HfAccessCard />

      <ul className="space-y-3">
        {required.map((m) => (
          <ModelRow key={m.id} m={m} onChanged={onChanged} />
        ))}
      </ul>

      {optional.length > 0 && (
        <section aria-labelledby="optional-models" className="space-y-3">
          <div>
            <h2 id="optional-models" className="text-base font-semibold">Optional models</h2>
            <p className="text-sm text-ink-soft">Not needed to render. Each model shows whether it is free for commercial use. Models with a non-commercial or restricted licence need you to tick that you have read the licence before they download. SAM 2.1 adds click-to-select; the Depth Anything models are alternative depth models; Marigold IID makes the AI flat colour, specular, roughness and metallic passes. Each needs a Python package in the engine environment (see its description).</p>
          </div>
          <ul className="space-y-3">
            {optional.map((m) => (
              <ModelRow key={m.id} m={m} onChanged={onChanged} />
            ))}
          </ul>
        </section>
      )}

      <Panel title={<span className="flex items-center gap-2"><HardDrive className="size-4" aria-hidden />Where the models are stored</span>}>
        <dl className="mb-4 grid gap-x-6 gap-y-1 text-xs sm:grid-cols-[auto_1fr]">
          <dt className="text-ink-faint">Weights</dt>
          <dd className="break-all font-mono text-ink-soft">{status.paths.weightsRealPath}{status.paths.weightsIsLink && ' (linked)'}</dd>
          <dt className="text-ink-faint">Foundation models</dt>
          <dd className="break-all font-mono text-ink-soft">{status.paths.vfmsRealPath}{status.paths.vfmsIsLink && ' (linked)'}</dd>
        </dl>
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-64 flex-1">
            <Field label="Move both folders to" hint="Use a full path such as D:\Models or /mnt/models. The engine keeps working through a link. Downloads must be paused first.">
              {(id) => <TextInput id={id} value={target} onChange={(e) => setTarget(e.target.value)} placeholder={navigator.platform.startsWith('Win') ? 'D:\\CorridorKeyModels' : '/mnt/models/corridorkey'} />}
            </Field>
          </div>
          <Button busy={moving} disabled={!target.trim()} icon={<FolderSync className="size-4" aria-hidden />} onClick={relocate}>
            Move models
          </Button>
        </div>
      </Panel>

      <Panel title="Download host">
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-64 flex-1">
            <Field label="Hugging Face address" hint="Change this only if huggingface.co is blocked where you are. A mirror such as https://hf-mirror.com serves the same files.">
              {(id) => <TextInput id={id} value={mirror ?? config?.hfEndpoint ?? ''} onChange={(e) => setMirror(e.target.value)} inputMode="url" />}
            </Field>
          </div>
          <Button disabled={mirror === null || mirror === config?.hfEndpoint} onClick={saveMirror}>
            Save
          </Button>
        </div>
        <p className="mt-3 flex items-center gap-1.5 text-xs text-ink-faint">
          <ExternalLink className="size-3" aria-hidden />
          Downloads resume from where they stopped, retry on network errors and are checked against the publisher's checksum. Files that were downloaded by hand are picked up automatically.
        </p>
      </Panel>
    </div>
  );
}
