/** Read single frames out of the preview videos, for the dialogs that work on pixels. */

/** Wait until a video shows the frame at time `t` (seconds). */
export const whenSeeked = (v: HTMLVideoElement, t: number) =>
  new Promise<void>((resolve, reject) => {
    const done = () => {
      v.removeEventListener('seeked', done);
      resolve();
    };
    v.addEventListener('error', () => reject(new Error('A preview video could not be read.')), { once: true });
    const go = () => {
      if (Math.abs(v.currentTime - t) < 0.001 && v.readyState >= 2) return resolve();
      v.addEventListener('seeked', done);
      v.currentTime = t;
    };
    if (v.readyState >= 1) go();
    else v.addEventListener('loadedmetadata', go, { once: true });
  });

/** The pixels of one preview video at one moment, resized to w x h. */
export async function grabFrame(url: string, t: number, w: number, h: number): Promise<Uint8ClampedArray> {
  const v = document.createElement('video');
  v.muted = true;
  v.preload = 'auto';
  v.playsInline = true;
  v.src = url;
  try {
    await whenSeeked(v, t);
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(v, 0, 0, w, h);
    return g.getImageData(0, 0, w, h).data;
  } finally {
    v.removeAttribute('src');
    v.load();
  }
}
