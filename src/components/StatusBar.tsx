import type { Job } from '@shared/types';
import { api } from '../lib/api';
import { formatBytes } from '../lib/format';
import { usePoll } from '../lib/hooks';

/** Always-visible machine status: GPU memory, free disk for renders, memory, queue. */
export function StatusBar({ jobs, notify, onNotify }: { jobs: Job[]; notify: boolean; onNotify: (v: boolean) => void }) {
  const { data: live } = usePoll(() => api.live(), 3000);
  const gpu = live?.gpus[0];
  const running = jobs.find((j) => j.status === 'processing');
  const waiting = jobs.filter((j) => j.status === 'queued').length;
  const usedPct = gpu ? Math.round((gpu.usedMb / gpu.totalMb) * 100) : 0;
  const lowDisk = live?.outputFreeBytes != null && live.outputFreeBytes < 20 * 1024 ** 3;

  const toggleNotify = async () => {
    if (!notify && 'Notification' in window && Notification.permission === 'default') await Notification.requestPermission();
    onNotify(!notify);
  };

  return (
    <footer role="contentinfo" aria-label="System status" className="flex h-8 shrink-0 items-center gap-5 overflow-x-auto whitespace-nowrap border-t border-line bg-surface px-4 text-xs text-ink-soft">
      <span className="flex items-center gap-1.5">
        <span className={`size-2 rounded-full ${running ? 'bg-signal' : 'bg-ink-faint'}`} aria-hidden />
        {running ? `Rendering ${running.progress}%${waiting ? ` · ${waiting} waiting` : ''}` : waiting ? `${waiting} waiting` : 'Ready · not rendering'}
      </span>
      {!live ? (
        <span className="text-ink-faint">Reading system status…</span>
      ) : gpu ? (
        <span className="flex items-center gap-2" title={`${gpu.name}: ${gpu.utilPct}% busy`}>
          GPU {(gpu.usedMb / 1024).toFixed(1)} / {(gpu.totalMb / 1024).toFixed(1)} GB
          <span className="relative inline-block h-1.5 w-16 overflow-hidden rounded-full bg-raised" role="img" aria-label={`GPU memory ${usedPct}% used`}>
            <span className={`absolute inset-y-0 left-0 rounded-full ${usedPct > 90 ? 'bg-danger' : usedPct > 75 ? 'bg-amber' : 'bg-signal'}`} style={{ width: `${usedPct}%` }} />
          </span>
          <span className="text-ink-faint">{gpu.utilPct}% busy</span>
        </span>
      ) : (
        <span className="text-amber">No NVIDIA GPU detected</span>
      )}
      {live && (
        <>
          <span className={lowDisk ? 'text-amber' : ''} title="Free space where renders are saved">
            Disk {live.outputFreeBytes != null ? `${formatBytes(live.outputFreeBytes)} free` : 'unknown'}
          </span>
          <span className="hidden sm:inline">RAM {formatBytes(live.ramFreeBytes)} free of {formatBytes(live.ramTotalBytes)}</span>
        </>
      )}
      <button type="button" role="switch" aria-checked={notify} onClick={() => void toggleNotify()} className="ml-auto flex items-center gap-1.5 hover:text-ink" title="A chime and a desktop notice when a render finishes while this window is in the background">
        <span className={`size-2 rounded-full ${notify ? 'bg-signal' : 'bg-ink-faint'}`} aria-hidden />
        Notify when done
      </button>
    </footer>
  );
}
