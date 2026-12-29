import { unloadVram } from './vram';

/**
 * One thing at a time on the graphics card. Renders and pass runs both take the gate,
 * so they wait for each other instead of running out of memory side by side.
 */
export class GpuGate {
  busy = 0;

  private tail: Promise<void> = Promise.resolve();

  /** Resolves with a release function when it is this caller's turn. */
  acquire(): Promise<() => void> {
    let release!: () => void;
    const mine = new Promise<void>((r) => (release = r));
    this.busy++;
    const turn = this.tail.then(async () => {
      await unloadVram(); // a job gets the whole card
      return () => { this.busy--; release(); };
    });
    this.tail = this.tail.then(() => mine);
    return turn;
  }
}
