import { formatBytes } from '../lib/format';
import { UpdatePanel } from './Updates';
import type { AppConfig, DiagnosticReport, EngineFilesReport, EngineFlavor, SetupTask, SystemStatus } from '@shared/types';
import { AlertTriangle, CheckCircle2, Cpu, Loader2, ShieldCheck, Wrench, XCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { usePoll } from '../lib/hooks';
import { Badge, Button, Field, Notice, Panel, ProgressBar, Select, Slider, TextInput, Toggle, useToast } from './ui';

const ENGINES: { id: EngineFlavor; name: string; note: string; recommended: boolean }[] = [
  { id: 'cuda128', name: 'PyTorch 2.9.1 + CUDA 12.8', note: 'The build CorridorKey 2.0 was tested with. RTX 30, 40 and 50 series.', recommended: true },
  { id: 'cuda126', name: 'PyTorch 2.9.1 + CUDA 12.6', note: 'Experimental. Only if your driver is too old for CUDA 12.8.', recommended: false },
];

function Check({ ok, warn, label, detail }: { ok: boolean; warn?: boolean; label: string; detail: string }) {
  const Icon = ok ? CheckCircle2 : warn ? AlertTriangle : XCircle;
  return (
    <li className="flex items-start gap-3 py-2.5">
      <Icon className={`mt-0.5 size-4 shrink-0 ${ok ? 'text-signal' : warn ? 'text-amber' : 'text-danger'}`} aria-label={ok ? 'Passed' : warn ? 'Warning' : 'Failed'} />
      <div className="min-w-0">
        <p className="text-sm font-medium text-ink">{label}</p>
        <p className="break-words text-xs text-ink-soft">{detail}</p>
      </div>
    </li>
  );
}

export function SetupView({ config, onConfigChanged, onChanged }: { config: AppConfig | null; onConfigChanged: () => void; onChanged: () => void }) {
  const toast = useToast();
  const { data: system, refresh: refreshSystem } = usePoll<SystemStatus>(() => api.systemStatus(), 10000);
  const { data: setup, refresh: refreshSetup } = usePoll<{ task: SetupTask | null }>(() => api.setupCurrent(), 1200);
  const { data: files, refresh: refreshFiles } = usePoll<EngineFilesReport>(() => api.engineFiles(), 15000);
  const [repairing, setRepairing] = useState(false);
  const [report, setReport] = useState<DiagnosticReport | null>(null);
  const [diagBusy, setDiagBusy] = useState(false);
  const [engine, setEngine] = useState<EngineFlavor>(config?.engine ?? 'cuda128');
  const [form, setForm] = useState<Partial<AppConfig>>({});
  const [saving, setSaving] = useState(false);
  const [starting, setStarting] = useState(false);

  const task = setup?.task ?? null;
  const running = task?.status === 'running';
  const logRef = useScrollToEnd(task?.logs.length ?? 0);

  useEffect(() => {
    if (task?.status === 'completed' || task?.status === 'failed') onChanged();
  }, [task?.status, onChanged]);

  const merged = { ...config, ...form } as AppConfig | undefined;
  const dirty = Object.keys(form).length > 0;
  const set = <K extends keyof AppConfig>(k: K, v: AppConfig[K]) => setForm((f) => ({ ...f, [k]: v }));

  const runDiagnose = async () => {
    setDiagBusy(true);
    try {
      setReport(await api.diagnose());
      void refreshSystem();
      onChanged();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setDiagBusy(false);
    }
  };

  const install = async () => {
    setStarting(true);
    try {
      await api.patchConfig({ engine });
      await api.setupStart(engine);
      void refreshSetup();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setStarting(false);
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      await api.patchConfig(form);
      setForm({});
      toast.success('Settings saved.');
      onConfigChanged();
      void refreshSystem();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const repair = async () => {
    setRepairing(true);
    try {
      const r = await api.repairEngine();
      if (r.remaining.length === 0) toast.success(r.restored.length ? `Restored ${r.restored.length} engine file${r.restored.length === 1 ? '' : 's'}.` : 'Nothing needed repairing.');
      else toast.error(`Still missing: ${r.remaining.join(', ')}. Reinstall the app or add the files by hand.`);
      await refreshFiles();
      onChanged();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setRepairing(false);
    }
  };

  const gpu = system?.gpus[0];
  const torch = system?.torch;

  return (
    <div className="scroll-thin mx-auto w-full max-w-5xl flex-1 space-y-5 overflow-y-auto p-6">
      <UpdatePanel />
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Setup</h1>
        <p className="text-sm text-ink-soft">CorridorKey 2.0 needs an NVIDIA RTX 30-series or newer GPU (4 GB VRAM for up to 1440p, 6 GB for 4K), Python 3.10+, ffmpeg and PyTorch.</p>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <Panel
          title={<span className="flex items-center gap-2"><Cpu className="size-4" aria-hidden />This computer</span>}
          action={
            <Button size="sm" busy={diagBusy} icon={<ShieldCheck className="size-3.5" aria-hidden />} onClick={runDiagnose}>
              Run full check
            </Button>
          }
        >
          {!system ? (
            <p className="text-sm text-ink-soft">Looking at your system…</p>
          ) : (
            <ul className="divide-y divide-line">
              <Check ok={system.engineFound} label="CorridorKey engine" detail={system.engineFound ? system.config.engineDir : `Not found in ${system.config.engineDir}`} />
              <Check ok={system.python.found} label="Python" detail={system.python.found ? `${system.python.version}${system.python.inEngineVenv ? ' · engine environment' : ' · system'}` : 'Not found. Install Python 3.10 or newer and tick “Add to PATH”.'} />
              <Check ok={!!gpu} label="NVIDIA GPU" detail={gpu ? `${gpu.name} · ${(gpu.memoryMb / 1024).toFixed(0)} GB · driver ${gpu.driver}` : 'nvidia-smi found no GPU.'} />
              <Check ok={!!torch?.ok && !!torch.cudaAvailable} warn={!torch} label="PyTorch with CUDA" detail={!torch ? 'Not checked yet. Run the full check.' : torch.ok ? `PyTorch ${torch.torch} · CUDA ${torch.cuda ?? 'none'}${torch.cudaAvailable ? ' · GPU visible' : ' · no GPU visible'}` : 'Not installed in the engine environment.'} />
              <Check ok={system.ffmpeg.found && system.ffprobe.found} label="ffmpeg and ffprobe" detail={system.ffmpeg.found ? `ffmpeg ${system.ffmpeg.version}${system.ffprobe.found ? '' : ' · ffprobe missing'}` : 'Not found on PATH. Windows: winget install Gyan.FFmpeg'} />
              <Check ok={system.git.found} warn label="Git (install time only)" detail={system.git.found ? 'Available' : 'Needed once, because one engine dependency installs from GitHub.'} />
              <Check ok warn={system.freeMemoryGb < 8} label="Memory" detail={`${system.freeMemoryGb} GB free of ${system.totalMemoryGb} GB · ${system.cpus} CPU threads`} />
            </ul>
          )}
        </Panel>

        <Panel title="Install the engine">
          <div className="space-y-4">
            <p className="text-sm text-ink-soft">Creates a private Python environment inside the engine folder, installs PyTorch and the requirements, then checks that the GPU is usable. It downloads a few GB.</p>
            <fieldset className="space-y-2">
              <legend className="sr-only">PyTorch build</legend>
              {ENGINES.map((e) => (
                <label key={e.id} className={`flex cursor-pointer items-start gap-3 rounded-md border p-3 ${engine === e.id ? 'border-signal/60 bg-raised' : 'border-line hover:border-line-strong'}`}>
                  <input type="radio" name="engine" className="mt-1 accent-[var(--color-signal)]" checked={engine === e.id} onChange={() => setEngine(e.id)} disabled={running} />
                  <span>
                    <span className="flex items-center gap-2 text-sm font-medium">{e.name}{e.recommended && <Badge tone="ok">Recommended</Badge>}</span>
                    <span className="block text-xs text-ink-soft">{e.note}</span>
                  </span>
                </label>
              ))}
            </fieldset>
            {system && !system.python.found && (
              <Notice tone="warn">Python was not found, so the install cannot start. Install it from python.org first.</Notice>
            )}
            <div className="flex gap-2">
              <Button variant="primary" busy={starting} disabled={running || (system ? !system.python.found : true)} onClick={install}>
                {system?.torch?.ok ? 'Reinstall engine' : 'Install engine'}
              </Button>
              {running && <Button variant="danger" onClick={async () => { await api.setupCancel(); void refreshSetup(); }}>Cancel</Button>}
            </div>

            {task && (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="flex items-center gap-1.5 text-ink">
                    {running && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
                    {task.status === 'completed' ? 'Finished' : task.status === 'failed' ? 'Failed' : task.status === 'cancelled' ? 'Cancelled' : `Step ${task.stepIndex} of ${task.stepCount}: ${task.step}`}
                  </span>
                  <span className="font-mono text-ink-faint">{Math.round(((task.status === 'completed' ? task.stepCount : Math.max(0, task.stepIndex - 1)) / task.stepCount) * 100)}%</span>
                </div>
                <ProgressBar value={((task.status === 'completed' ? task.stepCount : Math.max(0, task.stepIndex - 1)) / task.stepCount) * 100} label="Engine installation" tone={task.status === 'failed' ? 'bad' : 'ok'} indeterminate={running && task.stepIndex === 3} />
                {task.status === 'running' && (
                  <p role="status" className="font-mono text-xs">
                    {((task.bytesPerSec ?? 0) / 1024).toFixed(0)} KB/s · {formatBytes(task.downloadedBytes ?? 0)} downloaded (estimate)
                    {!task.bytesPerSec && ' · waiting or unpacking'}
                  </p>
                )}
                <pre ref={logRef} tabIndex={0} aria-label="Installation log" className="scroll-thin max-h-60 overflow-auto rounded-md border border-line bg-bg p-3 font-mono text-xs text-ink-soft">
                  {task.logs.join('\n')}
                </pre>
              </div>
            )}
          </div>
        </Panel>
      </div>

      <Panel
        title={<span className="flex items-center gap-2"><Wrench className="size-4" aria-hidden />Engine files</span>}
        action={
          <Button size="sm" variant={files && !files.ok ? 'primary' : 'secondary'} busy={repairing} onClick={repair}>
            Repair engine files
          </Button>
        }
      >
        {!files ? (
          <p className="text-sm text-ink-soft">Checking…</p>
        ) : !files.checked ? (
          <p className="text-sm text-ink-soft">Could not be checked: {files.error}</p>
        ) : files.ok ? (
          <p className="flex items-center gap-2 text-sm text-ink-soft"><CheckCircle2 className="size-4 text-signal" aria-hidden />Every file the engine imports is present.</p>
        ) : (
          <div className="space-y-2">
            <Notice tone="bad" title="The engine folder is incomplete">
              A render would stop with “No module named …”. Press <strong>Repair engine files</strong> to download the missing files from the publisher (needs internet).
            </Notice>
            <ul className="space-y-1 font-mono text-xs text-ink-soft">
              {files.missingFiles.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          </div>
        )}
      </Panel>

      {report && (
        <Panel title={`Full check · ${new Date(report.timestamp).toLocaleTimeString()}`}>
          <ul className="divide-y divide-line">
            {report.tests.map((t) => (
              <Check key={t.name} ok={t.status === 'pass'} warn={t.status === 'warn'} label={t.name} detail={t.detail} />
            ))}
          </ul>
        </Panel>
      )}

      {merged && (
        <Panel
          title="Preferences"
          action={
            <div className="flex gap-2">
              {dirty && <Button size="sm" variant="ghost" onClick={() => setForm({})}>Discard</Button>}
              <Button size="sm" variant="primary" disabled={!dirty} busy={saving} onClick={save}>Save changes</Button>
            </div>
          }
        >
          <div className="grid gap-5 md:grid-cols-2">
            <Field label="Output folder" hint="Where rendered files are written.">{(id) => <TextInput id={id} value={merged.outputPath} onChange={(e) => set('outputPath', e.target.value)} />}</Field>
            <Field label="Temp folder" hint="Scratch space for the engine. 4K clips can need tens of GB, so use a fast drive with room.">{(id) => <TextInput id={id} value={merged.tempPath} onChange={(e) => set('tempPath', e.target.value)} />}</Field>
            <Field label="Python interpreter" hint="Leave empty to use the engine environment, then system Python.">{(id) => <TextInput id={id} value={merged.pythonPath} placeholder="Automatic" onChange={(e) => set('pythonPath', e.target.value)} />}</Field>
            <Field label="ffmpeg program" hint="Leave as “ffmpeg” if it is on your PATH.">{(id) => <TextInput id={id} value={merged.ffmpegBin} onChange={(e) => set('ffmpegBin', e.target.value)} />}</Field>
            <Field label="GPU to use" hint="Index from nvidia-smi. 0 is the first card.">{(id) => <TextInput id={id} value={merged.cudaDevice} inputMode="numeric" onChange={(e) => set('cudaDevice', e.target.value)} />}</Field>
            <Field label="Default for new renders">
              {() => (
                <div className="space-y-3">
                  <Toggle label="Low VRAM mode" hint="Slower, but fits 4 to 6 GB cards." checked={merged.lowVramMode} onChange={(v) => set('lowVramMode', v)} />
                  <Toggle label="Pick the Hann window automatically" checked={merged.autoHann} onChange={(v) => set('autoHann', v)} />
                  {!merged.autoHann && (
                    <Slider label="Default Hann window" value={merged.defaultHannChunk} min={1} max={96} step={1} onChange={(v) => { set('defaultHannChunk', v); set('defaultHannStride', Math.max(1, Math.floor(v / 2))); }} />
                  )}
                </div>
              )}
            </Field>
          </div>
        </Panel>
      )}
    </div>
  );
}

function useScrollToEnd(dep: number) {
  const [el, setEl] = useState<HTMLPreElement | null>(null);
  useEffect(() => {
    if (el) el.scrollTop = el.scrollHeight;
  }, [el, dep]);
  return setEl;
}
