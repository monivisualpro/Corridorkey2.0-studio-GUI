import fs from 'node:fs';
import { run } from './system';

/** True when the file has an audio stream (read from ffmpeg's own stream listing, so no ffprobe is needed). */
export async function hasAudio(ffmpeg: string, file: string): Promise<boolean> {
  const r = await run(ffmpeg, ['-hide_banner', '-i', file], { timeoutMs: 30_000 });
  return /Stream #\d+:\d+.*: Audio:/.test(`${r.stderr}${r.stdout}`);
}

/**
 * Put the sound of `source` into a silent video the engine wrote, without touching the picture.
 * `startSec` and `durSec` pick the part of the sound that belongs to the rendered frames.
 */
export async function muxAudio(ffmpeg: string, video: string, source: string, startSec: number, durSec: number): Promise<boolean> {
  const ext = /\.mov$/i.test(video) ? 'mov' : 'mp4';
  const tmp = `${video}.audio-tmp.${ext}`;
  const r = await run(
    ffmpeg,
    ['-y', '-v', 'error', '-i', video, '-ss', startSec.toFixed(4), '-t', durSec.toFixed(4), '-i', source, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-shortest', tmp],
    { timeoutMs: 30 * 60_000 },
  );
  if (r.error || r.code !== 0 || !fs.existsSync(tmp)) {
    fs.rmSync(tmp, { force: true });
    return false;
  }
  fs.renameSync(tmp, video);
  return true;
}
