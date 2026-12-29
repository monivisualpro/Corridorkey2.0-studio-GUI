import type { Job } from '@shared/types';

type Brief = Pick<Job, 'id' | 'name' | 'status'>;

const ACTIVE = new Set(['queued', 'processing']);
const DONE = new Set(['completed', 'failed']);

/**
 * Which jobs finished since the last look. Only a job that was seen waiting or running counts, so
 * opening the app never announces old results.
 */
export function finishedSince(prev: Record<string, string>, jobs: Brief[]): { finished: Brief[]; next: Record<string, string> } {
  const next: Record<string, string> = {};
  const finished: Brief[] = [];
  for (const j of jobs) {
    next[j.id] = j.status;
    if (ACTIVE.has(prev[j.id]) && DONE.has(j.status)) finished.push(j);
  }
  return { finished, next };
}

export function notificationText(finished: Brief[]): { title: string; body: string } {
  const failed = finished.filter((j) => j.status === 'failed');
  const ok = finished.length - failed.length;
  const names = finished.slice(0, 3).map((j) => j.name).join(', ') + (finished.length > 3 ? ` and ${finished.length - 3} more` : '');
  if (failed.length === 0) return { title: ok === 1 ? 'Render finished' : `${ok} renders finished`, body: names };
  if (ok === 0) return { title: failed.length === 1 ? 'Render failed' : `${failed.length} renders failed`, body: names };
  return { title: `${ok} finished, ${failed.length} failed`, body: names };
}

/** A short soft two-note chime. Silent where the browser does not allow audio. */
export function chime(): void {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    [660, 880].forEach((f, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, ctx.currentTime + i * 0.16);
      g.gain.exponentialRampToValueAtTime(0.15, ctx.currentTime + i * 0.16 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + i * 0.16 + 0.3);
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + i * 0.16);
      o.stop(ctx.currentTime + i * 0.16 + 0.32);
    });
    setTimeout(() => void ctx.close(), 900);
  } catch {
    /* no sound is fine */
  }
}
