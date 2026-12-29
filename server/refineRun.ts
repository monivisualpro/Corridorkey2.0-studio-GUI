import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { JobOutput, OutputKind, RefineParams } from '../shared/types';
import { ensureDir } from './env';
import { DECODE_ALPHA, encodeGrayPng, matteChain, rasterizeGarbage } from './refine';
import { probeVideo, run } from './system';

export interface RefineInputs {
  alpha: string;
  cutout?: string;
  fg?: string;
  /** Names to give the refined files (usually the engine's own names). */
  names: { alpha: string; cutout: string; checker: string };
  outDir: string;
  params: RefineParams;
  w: number;
  h: number;
  fps: number;
  crf: number;
  pixFmt: string;
}

const COLOR_TAGS = ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'iec61966-2-1'];

function matteGraph(params: RefineParams, hasMask: boolean, maskIdx: number, src = '0:v'): { filters: string[]; out: string } {
  const filters: string[] = [`[${src}]${DECODE_ALPHA}[a0]`];
  const chain = matteChain(params);
  filters.push(`[a0]${chain || 'null'}[a1]`);
  if (hasMask) {
    const soft = params.garbageFeather > 0 ? `,gblur=sigma=${params.garbageFeather.toFixed(2)}:steps=2` : '';
    filters.push(`[${maskIdx}:v]format=gray16le${soft}[m]`);
    filters.push('[a1][m]blend=all_mode=multiply:shortest=1[a2]');
    return { filters, out: 'a2' };
  }
  return { filters, out: 'a1' };
}

/** Build the single ffmpeg command that writes every refined output. Pure, so it can be unit tested. */
export function buildRefineArgs(o: RefineInputs & { maskPng?: string }): { args: string[]; produces: OutputKind[] } {
  const inputs: string[] = ['-i', o.alpha];
  let idx = 1;
  const cutIdx = o.cutout ? idx++ : -1;
  if (o.cutout) inputs.push('-i', o.cutout);
  const fgIdx = !o.cutout && o.fg ? idx++ : -1;
  if (!o.cutout && o.fg) inputs.push('-i', o.fg);
  const maskIdx = o.maskPng ? idx++ : -1;
  if (o.maskPng) inputs.push('-loop', '1', '-framerate', String(o.fps), '-i', o.maskPng);

  const { filters, out } = matteGraph(o.params, !!o.maskPng, maskIdx);
  const wantCut = !!o.cutout;
  const wantChecker = !!(o.cutout || o.fg);
  const branches = 1 + (wantCut || wantChecker ? 1 : 0);
  const labels = Array.from({ length: branches }, (_, i) => `s${i}`);
  filters.push(`[${out}]split=${branches}${labels.map((l) => `[${l}]`).join('')}`);

  const maps: string[][] = [];
  const produces: OutputKind[] = ['alpha'];
  const enc = ['-c:v', 'libx264', '-preset', 'medium', '-crf', String(o.crf), '-pix_fmt', o.pixFmt, ...COLOR_TAGS];

  filters.push(`[s0]format=gbrp16le,format=${o.pixFmt}[oa]`);
  maps.push(['-map', '[oa]', ...enc, path.join(o.outDir, o.names.alpha)]);

  if (wantCut || wantChecker) {
    const colorSrc = wantCut ? cutIdx : fgIdx;
    filters.push(`[${colorSrc}:v]format=yuva444p10le[c]`);
    filters.push('[s1]format=gray10le[g1]');
    filters.push('[c][g1]alphamerge[cm]');
    const parts = (wantCut ? 1 : 0) + (wantChecker ? 1 : 0);
    const names = ['cm1', 'cm2'].slice(0, parts);
    filters.push(`[cm]split=${parts}${names.map((n) => `[${n}]`).join('')}`);
    let next = 0;
    if (wantCut) {
      filters.push(`[${names[next++]}]format=yuva444p10le[oc]`);
      maps.push(['-map', '[oc]', '-c:v', 'prores_ks', '-profile:v', '4', '-pix_fmt', 'yuva444p10le', ...COLOR_TAGS, path.join(o.outDir, o.names.cutout)]);
      produces.push('cutout');
    }
    if (wantChecker) {
      const bg = `nullsrc=s=${o.w}x${o.h}:r=${o.fps},format=gray,geq=lum='if(gt(mod(floor(X/32)+floor(Y/32),2),0),200,120)',format=yuv444p10le[bg]`;
      filters.push(bg);
      filters.push(`[bg][${names[next]}]overlay=shortest=1:format=yuv444p10[ok]`);
      filters.push(`[ok]format=${o.pixFmt}[ok2]`);
      maps.push(['-map', '[ok2]', ...enc, path.join(o.outDir, o.names.checker)]);
      produces.push('checker');
    }
  }
  return {
    args: ['-y', '-v', 'error', ...inputs, '-filter_complex', filters.join(';'), ...maps.flat()],
    produces,
  };
}

export interface RefineResult {
  outputs: JobOutput[];
  note?: string;
}

/** Create refined/<files> from the engine's untouched outputs. */
export async function runRefine(
  ffmpeg: string,
  jobDir: string,
  rawOutputs: JobOutput[],
  params: RefineParams,
  quality: { crf: number; pixFmt: string },
  previewFn: (src: string, dest: string, backdrop: boolean) => Promise<boolean>,
  jobId: string,
): Promise<RefineResult> {
  const pick = (k: OutputKind) => rawOutputs.find((o) => o.kind === k && !o.isDirectory && /\.(mp4|mov)$/i.test(o.fileName));
  const alpha = pick('alpha');
  if (!alpha) throw new Error('Matte tools need the Alpha matte video. Render again with "Alpha matte" ticked (and the video file type).');
  const cutout = pick('cutout');
  const fg = pick('fg');
  const rawChecker = pick('checker');

  const probe = await probeVideo(path.join(jobDir, alpha.fileName), { ffmpegBin: ffmpeg });
  if (!probe) throw new Error('The alpha video could not be read.');

  const outDir = path.join(jobDir, 'refined');
  fs.rmSync(outDir, { recursive: true, force: true });
  ensureDir(outDir);
  const stem = alpha.fileName.replace(/_alpha\.[^.]+$/i, '') || 'clip';
  const names = {
    alpha: alpha.fileName.replace(/\.[^.]+$/, '.mp4'),
    cutout: cutout ? cutout.fileName : `${stem}_cutout.mov`,
    checker: rawChecker ? rawChecker.fileName : `${stem}_checker_comp.mp4`,
  };

  let maskPng: string | undefined;
  if (params.garbage.length) {
    maskPng = path.join(outDir, '.garbage_mask.png');
    fs.writeFileSync(maskPng, encodeGrayPng(rasterizeGarbage(params.garbage, probe.width, probe.height), probe.width, probe.height));
  }

  const { args, produces } = buildRefineArgs({
    alpha: path.join(jobDir, alpha.fileName),
    cutout: cutout ? path.join(jobDir, cutout.fileName) : undefined,
    fg: fg ? path.join(jobDir, fg.fileName) : undefined,
    names,
    outDir,
    params,
    w: probe.width,
    h: probe.height,
    fps: probe.fps,
    crf: quality.crf,
    pixFmt: quality.pixFmt,
    maskPng,
  });
  const r = await run(ffmpeg, args, { timeoutMs: 60 * 60_000 });
  if (r.error || r.code !== 0) throw new Error(`ffmpeg could not build the refined matte: ${(r.stderr || r.error || '').trim().split('\n').slice(-2).join(' ')}`);

  const previewDir = ensureDir(path.join(jobDir, '.previews'));
  const outputs: JobOutput[] = [];
  const nameFor: Record<string, string> = { alpha: names.alpha, cutout: names.cutout, checker: names.checker };
  for (const kind of produces) {
    const file = path.join(outDir, nameFor[kind]);
    if (!fs.existsSync(file)) continue;
    const out: JobOutput = {
      kind,
      refined: true,
      fileName: nameFor[kind],
      sizeBytes: fs.statSync(file).size,
      isDirectory: false,
      downloadUrl: `/media/jobs/${jobId}/refined/${encodeURIComponent(nameFor[kind])}?download=1`,
    };
    if (await previewFn(file, path.join(previewDir, `refined_${kind}.mp4`), kind === 'cutout')) {
      out.previewUrl = `/media/jobs/${jobId}/preview/refined_${kind}.mp4`;
    }
    outputs.push(out);
  }
  if (maskPng) fs.rmSync(maskPng, { force: true });
  const note = !cutout && fg ? 'No cutout was rendered, so the refined checker preview uses the raw foreground (not despilled). Tick "Cutout" to get a despilled result.' : undefined;
  return { outputs, note };
}

/** Render the raw and the refined matte of one frame as PNG images for the live comparison. */
export async function renderRefinePreview(opts: {
  ffmpeg: string;
  alpha: string;
  params: RefineParams;
  frame: number;
  fps: number;
  w: number;
  h: number;
  dir: string;
}): Promise<{ before: string; after: string }> {
  ensureDir(opts.dir);
  const key = crypto.createHash('sha1').update(JSON.stringify(opts.params) + `|${opts.frame}`).digest('hex').slice(0, 16);
  const before = path.join(opts.dir, `matte_raw_${opts.frame}.png`);
  const after = path.join(opts.dir, `matte_refined_${key}.png`);
  const t = Math.max(0, (opts.frame + 0.5) / Math.max(1, opts.fps));
  if (fs.existsSync(before) && fs.existsSync(after)) return { before, after };

  let maskPng: string | undefined;
  if (opts.params.garbage.length) {
    maskPng = path.join(opts.dir, `mask_${key}.png`);
    if (!fs.existsSync(maskPng)) fs.writeFileSync(maskPng, encodeGrayPng(rasterizeGarbage(opts.params.garbage, opts.w, opts.h), opts.w, opts.h));
  }
  const m = matteGraph(opts.params, !!maskPng, 1, 'i1');
  const graph = [
    '[0:v]split=2[i0][i1]',
    `[i0]${DECODE_ALPHA},format=gray[ob]`,
    ...m.filters,
    `[${m.out}]format=gray[oa]`,
  ];
  const args = ['-y', '-v', 'error', '-ss', String(t), '-i', opts.alpha];
  if (maskPng) args.push('-loop', '1', '-framerate', String(opts.fps), '-i', maskPng);
  args.push('-filter_complex', graph.join(';'), '-map', '[ob]', '-frames:v', '1', before, '-map', '[oa]', '-frames:v', '1', after);
  const r = await run(opts.ffmpeg, args, { timeoutMs: 60_000 });
  if (r.error || r.code !== 0 || !fs.existsSync(after)) throw new Error(`Preview failed: ${(r.stderr || r.error || '').trim().split('\n').slice(-1)[0]}`);
  return { before, after };
}
