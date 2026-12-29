import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { AppConfig, ClipInfo, HintAsset } from '../shared/types';
import { DATA_DIR, ensureDir, safeFileName } from './env';
import { probeVideo, run } from './system';

export const VIDEO_EXT = new Set(['.mp4', '.mov', '.mkv', '.webm', '.avi', '.m4v', '.mxf', '.mpg', '.mpeg', '.mts', '.m2ts', '.wmv']);
export const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.tif', '.tiff', '.webp', '.bmp', '.exr']);
/** The engine reads these (and only these) from a frame folder. */
export const SEQUENCE_EXT = new Set(['.exr', '.png', '.jpg', '.jpeg']);
const FRAME_RE = /^frame_(\d{6})(\.[a-z0-9]+)$/i;

export class UploadError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const uploadsRoot = () => ensureDir(path.join(DATA_DIR, 'uploads'));
const indexFile = () => path.join(DATA_DIR, 'clips.json');

interface StoredClip extends ClipInfo {
  originalFile: string;
}

export class ClipStore {
  private clips: StoredClip[] = [];
  private proxyQueue: Promise<void> = Promise.resolve();

  constructor(private getConfig: () => AppConfig, private defaultProject: () => string = () => '') {
    try {
      this.clips = JSON.parse(fs.readFileSync(indexFile(), 'utf-8')) as StoredClip[];
    } catch {
      this.clips = [];
    }
    // Clips from before projects existed join the first project.
    for (const c of this.clips) if (!c.projectId) c.projectId = this.defaultProject() || undefined;
    // Unfinished sequence uploads cannot be resumed; drop them with their frames.
    for (const c of this.clips.filter((x) => x.pending)) fs.rmSync(this.dir(c.id), { recursive: true, force: true });
    this.clips = this.clips.filter((c) => !c.pending);
    // Drop records whose files vanished; re-queue proxies that were interrupted.
    this.clips = this.clips.filter((c) => fs.existsSync(this.originalPath(c)));
    for (const c of this.clips) {
      if (c.proxy === 'pending') this.queueProxy(c);
      else if (c.proxy === 'ready' && !c.filmstrip) this.proxyQueue = this.proxyQueue.then(() => this.makeFilmstrip(c)).catch(() => undefined);
    }
    this.save();
  }

  private save(): void {
    try {
      ensureDir(DATA_DIR);
      const tmp = `${indexFile()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.clips, null, 2));
      fs.renameSync(tmp, indexFile());
    } catch (e) {
      console.error('Could not save clip index:', e);
    }
  }

  dir(id: string): string {
    return path.join(uploadsRoot(), id);
  }

  private originalPath(c: StoredClip): string {
    return path.join(this.dir(c.id), c.originalFile);
  }

  list(projectId?: string): ClipInfo[] {
    return this.clips.filter((c) => !c.pending && (!projectId || c.projectId === projectId)).map(({ originalFile: _o, ...rest }) => rest).reverse();
  }

  get(id: string): ClipInfo | undefined {
    const c = this.clips.find((x) => x.id === id);
    if (!c) return undefined;
    const { originalFile: _o, ...rest } = c;
    return rest;
  }

  inputPath(id: string): string | undefined {
    const c = this.clips.find((x) => x.id === id);
    return c ? this.originalPath(c) : undefined;
  }

  hintPath(clipId: string, assetId: string): string | undefined {
    const c = this.clips.find((x) => x.id === clipId);
    const h = c?.hints.find((x) => x.id === assetId);
    return c && h ? path.join(this.dir(c.id), `hint-${h.id}-${h.fileName}`) : undefined;
  }

  proxyPath(id: string): string {
    return path.join(this.dir(id), 'proxy.mp4');
  }

  // --------------------------------------------------------------- uploads
  private async writeStream(src: Readable, dest: string, maxBytes: number): Promise<number> {
    let bytes = 0;
    const limiter = new Transform({
      transform(chunk, _enc, cb) {
        bytes += (chunk as Buffer).length;
        if (bytes > maxBytes) {
          cb(new UploadError(413, `The file is larger than the ${(maxBytes / 1024 ** 3).toFixed(0)} GB upload limit.`));
        } else cb(null, chunk);
      },
    });
    try {
      await pipeline(src, limiter, fs.createWriteStream(dest));
    } catch (e) {
      fs.rmSync(dest, { force: true });
      throw e;
    }
    if (bytes === 0) {
      fs.rmSync(dest, { force: true });
      throw new UploadError(400, 'The uploaded file is empty.');
    }
    return bytes;
  }

  async addClip(src: Readable, rawName: string, maxBytes: number, projectId?: string): Promise<ClipInfo> {
    const fileName = safeFileName(rawName, 'clip.mp4');
    const ext = path.extname(fileName).toLowerCase();
    if (!VIDEO_EXT.has(ext)) {
      throw new UploadError(415, `"${ext || fileName}" is not a supported video type. Use ${[...VIDEO_EXT].join(', ')}.`);
    }
    const id = randomUUID();
    const dir = ensureDir(this.dir(id));
    const dest = path.join(dir, fileName);
    try {
      const size = await this.writeStream(src, dest, maxBytes);
      const probe = await probeVideo(dest, this.getConfig());
      if (!probe || !probe.width || !probe.height) {
        throw new UploadError(415, 'This file could not be read as video. Check that it is not corrupt and that ffprobe is installed.');
      }
      const clip: StoredClip = {
        id,
        name: path.basename(fileName, ext),
        fileName,
        originalFile: fileName,
        sizeBytes: size,
        ...probe,
        createdAt: new Date().toISOString(),
        proxy: 'pending',
        hints: [],
        projectId,
      };
      this.clips.push(clip);
      this.save();
      this.queueProxy(clip);
      return this.get(id)!;
    } catch (e) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw e;
    }
  }

  async addHint(clipId: string, kind: HintAsset['kind'], src: Readable, rawName: string, maxBytes: number): Promise<HintAsset> {
    const clip = this.clips.find((c) => c.id === clipId);
    if (!clip) throw new UploadError(404, 'Clip not found.');
    const fileName = safeFileName(rawName, kind === 'video' ? 'hint.mp4' : 'hint.png');
    const ext = path.extname(fileName).toLowerCase();
    const allowed = kind === 'video' ? VIDEO_EXT : IMAGE_EXT;
    if (!allowed.has(ext)) {
      throw new UploadError(415, kind === 'video' ? 'The hint must be a video file.' : 'The hint must be an image (PNG, JPG, TIFF, WebP, EXR).');
    }
    const assetId = randomUUID().slice(0, 8);
    const dest = path.join(this.dir(clipId), `hint-${assetId}-${fileName}`);
    const size = await this.writeStream(src, dest, maxBytes);
    const asset: HintAsset = { id: assetId, fileName, sizeBytes: size, kind };
    clip.hints.push(asset);
    this.save();
    return asset;
  }

  async removeHint(clipId: string, assetId: string): Promise<boolean> {
    const clip = this.clips.find((c) => c.id === clipId);
    const asset = clip?.hints.find((h) => h.id === assetId);
    if (!clip || !asset) return false;
    fs.rmSync(path.join(this.dir(clipId), `hint-${asset.id}-${asset.fileName}`), { force: true });
    fs.rmSync(this.hintViewPath(clipId, assetId, 'png'), { force: true });
    fs.rmSync(this.hintViewPath(clipId, assetId, 'mp4'), { force: true });
    clip.hints = clip.hints.filter((h) => h.id !== assetId);
    this.save();
    return true;
  }

  /** Where the browser-friendly copy of a hint lives (png for a first-frame matte, mp4 for a hint video). */
  hintViewPath(clipId: string, assetId: string, ext: 'png' | 'mp4'): string {
    return path.join(this.dir(clipId), `hintview-${assetId}.${ext}`);
  }

  /**
   * Add a hint from a file that Studio made itself (screen-colour key, take to hint, painted matte).
   * Any earlier hint of the same kind is removed first, so there is always one current hint per kind.
   */
  async replaceHintFromFile(clipId: string, kind: HintAsset['kind'], file: string, name: string): Promise<HintAsset> {
    const clip = this.clips.find((c) => c.id === clipId);
    if (!clip) throw new UploadError(404, 'Clip not found.');
    for (const old of clip.hints.filter((h) => h.kind === kind)) await this.removeHint(clipId, old.id);
    const fileName = safeFileName(name, kind === 'video' ? 'hint.mp4' : 'hint.png');
    const assetId = randomUUID().slice(0, 8);
    const dest = path.join(this.dir(clipId), `hint-${assetId}-${fileName}`);
    fs.copyFileSync(file, dest);
    const asset: HintAsset = { id: assetId, fileName, sizeBytes: fs.statSync(dest).size, kind };
    clip.hints.push(asset);
    this.save();
    return asset;
  }

  /**
   * A copy of a hint that a browser can show: a PNG for an image hint (any input format),
   * an H.264 video for a hint video. Made on first use and cached beside the hint.
   */
  async hintView(clipId: string, assetId: string): Promise<{ file: string; type: 'image/png' | 'video/mp4' } | null> {
    const clip = this.clips.find((c) => c.id === clipId);
    const asset = clip?.hints.find((h) => h.id === assetId);
    const src = this.hintPath(clipId, assetId);
    if (!clip || !asset || !src || !fs.existsSync(src)) return null;
    const cfg = this.getConfig();
    if (asset.kind === 'first_frame') {
      const out = this.hintViewPath(clipId, assetId, 'png');
      if (!fs.existsSync(out)) {
        const r = await run(cfg.ffmpegBin, ['-y', '-v', 'error', '-i', src, '-frames:v', '1', '-vf', "scale='min(1920,iw)':-2:flags=bicubic,format=gray", out], { timeoutMs: 60_000 });
        if (r.error || r.code !== 0 || !fs.existsSync(out)) return null;
      }
      return { file: out, type: 'image/png' };
    }
    const out = this.hintViewPath(clipId, assetId, 'mp4');
    if (!fs.existsSync(out)) {
      const r = await run(cfg.ffmpegBin, ['-y', '-v', 'error', '-i', src, '-vf', "scale='min(1280,iw)':-2:flags=bicubic,format=yuv420p", '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-g', '12', '-movflags', '+faststart', out], { timeoutMs: 30 * 60_000 });
      if (r.error || r.code !== 0 || !fs.existsSync(out)) return null;
    }
    return { file: out, type: 'video/mp4' };
  }

  remove(id: string): boolean {
    const i = this.clips.findIndex((c) => c.id === id);
    if (i < 0) return false;
    this.clips.splice(i, 1);
    fs.rmSync(this.dir(id), { recursive: true, force: true });
    this.save();
    return true;
  }


  // ------------------------------------------------------------- sequences
  /** Start an image-sequence import. Frames follow via addFrame(), then finalizeSequence(). */
  beginSequence(rawName: string, fps: number, linear: boolean, projectId?: string): ClipInfo {
    if (!Number.isFinite(fps) || fps < 1 || fps > 240) throw new UploadError(400, 'Frames per second must be between 1 and 240.');
    const name = safeFileName(rawName, 'sequence').replace(/\.+/g, '_');
    const id = randomUUID();
    ensureDir(path.join(this.dir(id), name));
    const clip: StoredClip = {
      id,
      name,
      kind: 'sequence',
      sequence: { fps, linear, ext: '' },
      pending: true,
      fileName: name,
      originalFile: name,
      sizeBytes: 0,
      width: 0,
      height: 0,
      fps,
      frames: 0,
      durationSec: 0,
      codec: 'unknown',
      pixFmt: 'unknown',
      createdAt: new Date().toISOString(),
      proxy: 'pending',
      hints: [],
      projectId,
    };
    this.clips.push(clip);
    this.save();
    const { originalFile: _o, ...rest } = clip;
    return rest;
  }

  async addFrame(clipId: string, index: number, rawName: string, src: Readable, maxBytes: number): Promise<number> {
    const clip = this.clips.find((c) => c.id === clipId);
    if (!clip || clip.kind !== 'sequence' || !clip.pending || !clip.sequence) throw new UploadError(404, 'This sequence is not accepting frames.');
    if (!Number.isInteger(index) || index < 0 || index > 999_999) throw new UploadError(400, 'The frame index must be between 0 and 999999.');
    const ext = path.extname(safeFileName(rawName, 'frame.png')).toLowerCase();
    if (!SEQUENCE_EXT.has(ext)) throw new UploadError(415, `Image sequences must be ${[...SEQUENCE_EXT].join(', ')} files, not "${ext || rawName}".`);
    if (clip.sequence.ext && clip.sequence.ext !== ext) {
      throw new UploadError(415, `All frames must have the same file type (this sequence is ${clip.sequence.ext}, got ${ext}).`);
    }
    const dest = path.join(this.dir(clipId), clip.originalFile, `frame_${String(index).padStart(6, '0')}${ext}`);
    if (fs.existsSync(dest)) throw new UploadError(409, `Frame ${index} was already uploaded.`);
    if (clip.sizeBytes >= maxBytes) throw new UploadError(413, 'The sequence is larger than the upload limit.');
    clip.sequence.ext = ext;
    const size = await this.writeStream(src, dest, Math.max(1, maxBytes - clip.sizeBytes));
    clip.sizeBytes += size;
    return size;
  }

  async finalizeSequence(clipId: string): Promise<ClipInfo> {
    const clip = this.clips.find((c) => c.id === clipId);
    if (!clip || clip.kind !== 'sequence' || !clip.pending || !clip.sequence) throw new UploadError(404, 'This sequence is not waiting to be finished.');
    const dir = path.join(this.dir(clipId), clip.originalFile);
    const frames = fs.readdirSync(dir).map((f) => FRAME_RE.exec(f)).filter(Boolean).map((m) => Number(m![1])).sort((a, b) => a - b);
    const fail = (status: number, msg: string): never => {
      this.remove(clipId);
      throw new UploadError(status, msg);
    };
    if (frames.length === 0) fail(400, 'No frames were uploaded.');
    for (let i = 0; i < frames.length; i++) {
      if (frames[i] !== i) fail(400, `Frame ${i} is missing (found ${frames[i]} instead). Upload every frame of the sequence.`);
    }
    const first = path.join(dir, `frame_000000${clip.sequence.ext}`);
    const probe = await probeVideo(first, this.getConfig());
    if (!probe || !probe.width || !probe.height) {
      fail(415, `The first frame could not be read. Check that ffmpeg can open ${clip.sequence.ext} files.`);
    }
    clip.width = probe!.width;
    clip.height = probe!.height;
    clip.codec = probe!.codec;
    clip.pixFmt = probe!.pixFmt;
    clip.frames = frames.length;
    clip.fps = clip.sequence.fps;
    clip.durationSec = frames.length / clip.sequence.fps;
    clip.pending = false;
    this.save();
    this.queueProxy(clip);
    return this.get(clipId)!;
  }

  // ----------------------------------------------------------------- proxy
  private queueProxy(clip: StoredClip): void {
    this.proxyQueue = this.proxyQueue.then(() => this.makeProxy(clip)).catch(() => undefined);
  }

  private makeProxy(clip: StoredClip): Promise<void> {
    return new Promise((resolve) => {
      const cfg = this.getConfig();
      const out = this.proxyPath(clip.id);
      if (!fs.existsSync(this.originalPath(clip))) return resolve();
      const seq = clip.kind === 'sequence' && clip.sequence;
      const scale = "scale='min(1280,iw)':-2:flags=bicubic";
      // Scene-linear frames (EXR) need a display transform or the preview looks black.
      const vf = seq && seq.linear
        ? `format=gbrp16le,lutrgb=r='pow(val/maxval,1/2.2)*maxval':g='pow(val/maxval,1/2.2)*maxval':b='pow(val/maxval,1/2.2)*maxval',${scale},format=yuv420p`
        : `${scale},format=yuv420p`;
      const input = seq
        ? ['-framerate', String(seq.fps), '-i', path.join(this.originalPath(clip), `frame_%06d${seq.ext}`)]
        : ['-i', this.originalPath(clip)];
      const args = [
        '-y', '-v', 'error', ...input,
        '-vf', vf,
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-g', '12',
        '-an', '-movflags', '+faststart', out,
      ];
      let child;
      try {
        child = spawn(cfg.ffmpegBin, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
      } catch {
        clip.proxy = 'failed';
        this.save();
        return resolve();
      }
      child.on('error', () => {
        clip.proxy = 'failed';
        this.save();
        resolve();
      });
      child.on('close', (code) => {
        clip.proxy = code === 0 && fs.existsSync(out) ? 'ready' : 'failed';
        this.save();
        if (clip.proxy === 'ready') void this.makeFilmstrip(clip).then(resolve);
        else resolve();
      });
    });
  }

  filmstripPath(id: string): string {
    return path.join(this.dir(id), 'filmstrip.jpg');
  }

  /** One JPEG of up to 48 evenly spaced thumbnails, used as the background of the timeline. */
  private async makeFilmstrip(clip: StoredClip): Promise<void> {
    const proxy = this.proxyPath(clip.id);
    const out = this.filmstripPath(clip.id);
    const total = Math.max(1, clip.frames);
    const step = Math.ceil(total / Math.min(total, 48));
    const tiles = Math.ceil(total / step);
    const r = await run(this.getConfig().ffmpegBin, ['-y', '-v', 'error', '-i', proxy, '-vf', `select='not(mod(n\\,${step}))',scale=96:-2,tile=${tiles}x1`, '-frames:v', '1', '-fps_mode', 'vfr', '-q:v', '5', out], { timeoutMs: 120_000 });
    clip.filmstrip = !r.error && r.code === 0 && fs.existsSync(out);
    this.save();
  }

  /** Resolves when all queued proxy transcodes finished (used by tests). */
  async idle(): Promise<void> {
    await this.proxyQueue;
  }
}
