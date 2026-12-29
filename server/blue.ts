import fs from 'node:fs';
import path from 'node:path';
import type { Job } from '../shared/types';
import { run } from './system';

/**
 * Experimental blue-screen support. The engine is built for green screens, so the blue and
 * green channels are swapped before it runs (blue screen becomes green screen) and swapped
 * back on every colour output afterwards. The matte (alpha) never needs swapping back.
 */
const MIX = 'colorchannelmixer=rr=1:rg=0:rb=0:gr=0:gg=0:gb=1:br=0:bg=1:bb=0';
const TAGS = ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'iec61966-2-1'];

export interface PrepOptions {
  /** Swap blue and green (blue-screen mode). */
  swap: boolean;
  /** First source frame and number of frames to keep (render range). */
  start?: number;
  count?: number;
  /** Stop after this many frames (test renders), 0 or less = no limit. */
  maxFrames: number;
}

/**
 * Write a near-lossless copy of the clip for the engine to read, trimmed to the render range
 * and/or with the blue and green channels swapped. Returns an error message, or null on success.
 */
export async function prepareVideo(ffmpeg: string, src: string, dest: string, o: PrepOptions): Promise<string | null> {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const filters: string[] = [];
  if (o.start !== undefined && o.count !== undefined) {
    filters.push(`trim=start_frame=${o.start}:end_frame=${o.start + o.count}`, 'setpts=PTS-STARTPTS');
  }
  filters.push(o.swap ? `format=gbrp16le,${MIX},format=yuv444p10le` : 'format=yuv444p10le');
  const limit = Math.min(o.count ?? Infinity, o.maxFrames > 0 ? o.maxFrames : Infinity);
  const frames = Number.isFinite(limit) ? ['-frames:v', String(limit)] : [];
  const r = await run(
    ffmpeg,
    ['-y', '-v', 'error', '-i', src, '-vf', filters.join(','), ...frames, '-c:v', 'prores_ks', '-profile:v', '4', '-pix_fmt', 'yuv444p10le', ...TAGS, '-an', dest],
    { timeoutMs: 60 * 60_000 },
  );
  return r.error || r.code !== 0 || !fs.existsSync(dest) ? ((r.stderr || r.error || 'unknown error').trim().split('\n').slice(-1)[0]) : null;
}

/** Image sequences: a folder holding just the wanted frames, renumbered from 0 (hard links, copies as a fallback). */
export function prepareSequence(srcDir: string, destDir: string, start: number, count: number): string | null {
  fs.mkdirSync(destDir, { recursive: true });
  const frames = fs.readdirSync(srcDir).filter((f) => /^frame_\d{6}\./.test(f)).sort();
  if (frames.length < start + count) return `The sequence has ${frames.length} frames, so frames ${start + 1} to ${start + count} do not exist.`;
  for (let i = 0; i < count; i++) {
    const from = path.join(srcDir, frames[start + i]);
    const to = path.join(destDir, `frame_${String(i).padStart(6, '0')}${path.extname(frames[start + i])}`);
    try {
      fs.linkSync(from, to);
    } catch {
      fs.copyFileSync(from, to);
    }
  }
  return null;
}

/** Swap channels back on foreground, checker and cutout files, replacing them in place. */
export async function restoreBlueOutputs(ffmpeg: string, job: Job): Promise<string | null> {
  const files = fs.readdirSync(job.outputDir, { withFileTypes: true }).filter((e) => e.isFile());
  for (const e of files) {
    const n = e.name.toLowerCase();
    const isCutout = /_cutout\.mov$/.test(n);
    const isColourVideo = /_(fg|checker_comp_despill\d+)\.mp4$/.test(n);
    if (!isCutout && !isColourVideo) continue;
    const src = path.join(job.outputDir, e.name);
    const tmp = path.join(job.outputDir, `.swap_${e.name}`);
    const args = isCutout
      ? ['-y', '-v', 'error', '-i', src, '-vf', `format=gbrap16le,${MIX},format=yuva444p10le`, '-c:v', 'prores_ks', '-profile:v', '4', '-pix_fmt', 'yuva444p10le', ...TAGS, tmp]
      : ['-y', '-v', 'error', '-i', src, '-vf', `format=gbrp16le,${MIX},format=${job.params.pixFmt}`, '-c:v', 'libx264', '-preset', 'medium', '-crf', String(job.params.crf), '-pix_fmt', job.params.pixFmt, ...TAGS, tmp];
    const r = await run(ffmpeg, args, { timeoutMs: 60 * 60_000 });
    if (r.error || r.code !== 0 || !fs.existsSync(tmp)) {
      fs.rmSync(tmp, { force: true });
      return `Could not restore the colours of ${e.name}: ${(r.stderr || r.error || '').trim().split('\n').slice(-1)[0]}`;
    }
    fs.renameSync(tmp, src);
  }
  return null;
}
