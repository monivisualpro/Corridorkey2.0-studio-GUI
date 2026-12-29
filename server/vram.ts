import { spawn, type ChildProcess } from 'node:child_process';

/** One warm model at most. Killing the process returns its VRAM to the driver. */
let held: { child: ChildProcess; id: string; bytes: number } | null = null;

export const vramState = () => ({ loaded: held?.id ?? null, bytes: held?.bytes ?? 0 });

export async function unloadVram(): Promise<void> {
  const h = held;
  held = null;
  if (!h || h.child.exitCode !== null) return;
  await new Promise<void>((done) => {
    h.child.once('close', () => done());
    h.child.kill();
  });
}

export async function loadVram(id: string, python: string, args: string[], weights: string): Promise<void> {
  await unloadVram();
  const child = spawn(python, [...args, weights], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  const mine = { child, id, bytes: 0 };
  held = mine;
  child.once('close', () => { if (held === mine) held = null; });
  await new Promise<void>((ok, fail) => {
    child.once('error', fail);
    child.once('close', () => fail(new Error('The model process stopped before it finished loading.')));
    child.stdout!.on('data', (d) => {
      const m = /^(READY|ERROR) (.*)/m.exec(String(d));
      if (m?.[1] === 'READY') { mine.bytes = Number(m[2]); ok(); }
      else if (m) fail(new Error(m[2]));
    });
  });
}
