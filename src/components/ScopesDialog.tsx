import { X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { grabFrame } from '../lib/frames';
import { computeScopes, matteStats, normalizeCounts, type MatteStats, type ScopeData } from '../lib/scopes';
import type { Layer } from './Viewer';
import { IconButton, Segmented, Select } from './ui';

interface Props {
  layers: Layer[];
  initialId: string | null;
  /** Playhead, as a source frame. */
  frame: number;
  fps: number;
  /** Shape of the clip, so the scopes keep its proportions. */
  width: number;
  height: number;
  onClose: () => void;
}

type View = 'waveform' | 'parade' | 'histogram' | 'vector';
const W = 480;
const isMatte = (l: Layer) => /alpha|matte|hint/i.test(l.label);
const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

/** Waveform, RGB parade, histogram and vectorscope of the frame under the playhead, plus how decisive a matte is. */
export function ScopesDialog({ layers, initialId, frame, fps, width, height, onClose }: Props) {
  const [id, setId] = useState(initialId && layers.some((l) => l.id === initialId) ? initialId : layers[0]?.id ?? '');
  const [view, setView] = useState<View>('waveform');
  const [data, setData] = useState<{ scope: ScopeData; matte: MatteStats } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const layer = layers.find((l) => l.id === id);
  const h = Math.max(2, Math.round((W * height) / Math.max(1, width)));
  const rel = layer ? frame - (layer.offset ?? 0) : 0;
  const inRange = !!layer && rel >= 0 && (layer.frames === undefined || rel < layer.frames);

  useEffect(() => {
    if (!layer || !inRange) {
      setData(null);
      return;
    }
    let cancelled = false;
    setError(null);
    grabFrame(layer.url, (rel + 0.5) / fps, W, h)
      .then((px) => {
        if (!cancelled) setData({ scope: computeScopes(px, W, h), matte: matteStats(px, W, h) });
      })
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [layer?.url, rel, fps, h, inRange]);

  // draw
  useEffect(() => {
    const c = canvas.current;
    if (!c || !data) return;
    const g = c.getContext('2d')!;
    const s = data.scope;
    g.fillStyle = '#05070a';
    g.fillRect(0, 0, c.width, c.height);
    const put = (counts: Uint32Array, cols: number, x0: number, colour: [number, number, number], width: number) => {
      const norm = normalizeCounts(counts, 1.2);
      const img = g.getImageData(x0, 0, width, 256);
      for (let x = 0; x < width; x++) {
        const col = Math.min(cols - 1, Math.floor((x / width) * cols));
        for (let level = 0; level < 256; level++) {
          const v = norm[col * 256 + level];
          if (!v) continue;
          const i = ((255 - level) * width + x) * 4;
          img.data[i] = Math.min(255, img.data[i] + (colour[0] * v) / 255);
          img.data[i + 1] = Math.min(255, img.data[i + 1] + (colour[1] * v) / 255);
          img.data[i + 2] = Math.min(255, img.data[i + 2] + (colour[2] * v) / 255);
          img.data[i + 3] = 255;
        }
      }
      g.putImageData(img, x0, 0);
    };
    if (view === 'waveform') put(s.waveform, s.w, 0, [120, 255, 150], 512);
    else if (view === 'parade') {
      put(s.parade.r, s.w, 0, [255, 80, 80], 170);
      put(s.parade.g, s.w, 171, [90, 255, 110], 170);
      put(s.parade.b, s.w, 342, [90, 140, 255], 170);
    } else if (view === 'histogram') {
      const peak = Math.max(1, ...s.hist.l, ...s.hist.r, ...s.hist.g, ...s.hist.b);
      g.globalCompositeOperation = 'lighter';
      for (const [arr, col] of [[s.hist.r, '#ff4d4d'], [s.hist.g, '#4dff7a'], [s.hist.b, '#4d8dff'], [s.hist.l, '#bbbbbb']] as const) {
        g.strokeStyle = col;
        g.globalAlpha = col === '#bbbbbb' ? 0.55 : 0.8;
        g.beginPath();
        for (let i = 0; i < 256; i++) {
          const x = i * 2;
          const y = 255 - Math.sqrt(arr[i] / peak) * 250;
          i ? g.lineTo(x, y) : g.moveTo(x, y);
        }
        g.stroke();
      }
      g.globalAlpha = 1;
      g.globalCompositeOperation = 'source-over';
    } else {
      const norm = normalizeCounts(s.vector, 1.4);
      const img = g.createImageData(256, 256);
      for (let cr = 0; cr < 256; cr++) for (let cb = 0; cb < 256; cb++) {
        const v = norm[cr * 256 + cb];
        if (!v) continue;
        const i = ((255 - cr) * 256 + cb) * 4;
        img.data[i] = v * 0.6; img.data[i + 1] = v; img.data[i + 2] = v * 0.7; img.data[i + 3] = 255;
      }
      g.putImageData(img, 128, 0);
      g.strokeStyle = 'rgba(255,255,255,0.25)';
      g.beginPath(); g.arc(256, 128, 100, 0, Math.PI * 2); g.moveTo(128, 128); g.lineTo(384, 128); g.moveTo(256, 0); g.lineTo(256, 256); g.stroke();
    }
    // graticule at 0, 25, 50, 75 and 100 per cent for the level scopes
    if (view !== 'vector') {
      g.strokeStyle = 'rgba(255,255,255,0.12)';
      g.fillStyle = 'rgba(255,255,255,0.45)';
      g.font = '10px sans-serif';
      for (const p of [0, 25, 50, 75, 100]) {
        const y = 255 - (p / 100) * 255;
        g.beginPath(); g.moveTo(0, y); g.lineTo(512, y); g.stroke();
        g.fillText(String(p), 3, Math.min(250, y + 11));
      }
    }
  }, [data, view]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const stats = data?.scope.stats;
  const matte = useMemo(() => (layer && isMatte(layer) ? data?.matte : null), [layer, data]);
  const f = (n: number) => n.toFixed(1);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-labelledby="scopes-title" className="flex max-h-full w-full max-w-3xl flex-col gap-3 overflow-auto rounded-xl border border-line-strong bg-surface p-4 shadow-2xl">
        <div className="flex items-center justify-between">
          <h2 id="scopes-title" className="text-base font-semibold">Scopes (frame {frame + 1})</h2>
          <IconButton label="Close the scopes" onClick={onClose} className="!size-8"><X className="size-4" /></IconButton>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-ink-soft">Layer
            <Select aria-label="Scope layer" value={id} onChange={(e) => setId(e.target.value)} className="!h-8 !w-56 text-xs">
              {layers.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
            </Select>
          </label>
          <Segmented label="Scope" value={view} onChange={setView} options={[{ value: 'waveform', label: 'Waveform' }, { value: 'parade', label: 'RGB parade' }, { value: 'histogram', label: 'Histogram' }, { value: 'vector', label: 'Vectorscope' }]} />
        </div>
        {!inRange && layer && <p role="alert" className="rounded-md border border-amber/40 bg-amber/10 p-3 text-sm">This layer covers frames {(layer.offset ?? 0) + 1} to {(layer.offset ?? 0) + (layer.frames ?? 1)}. Move the playhead into that range.</p>}
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        <canvas ref={canvas} width={512} height={256} className="w-full rounded-md border border-line bg-black" data-testid="scope-canvas" aria-label={`${view} of the chosen layer`} />
        {stats && (
          <dl data-testid="scope-stats" className="grid grid-cols-2 gap-x-6 gap-y-1 text-xs sm:grid-cols-4">
            <div><dt className="text-ink-faint">Mean R / G / B</dt><dd className="font-mono">{f(stats.mean[0])} / {f(stats.mean[1])} / {f(stats.mean[2])}</dd></div>
            <div><dt className="text-ink-faint">Min R / G / B</dt><dd className="font-mono">{stats.min.join(' / ')}</dd></div>
            <div><dt className="text-ink-faint">Max R / G / B</dt><dd className="font-mono">{stats.max.join(' / ')}</dd></div>
            <div><dt className="text-ink-faint">Mean luma</dt><dd className="font-mono">{f(stats.luma)}</dd></div>
          </dl>
        )}
        {matte && (
          <div data-testid="matte-stats" className="rounded-md border border-line p-3 text-xs">
            <p className="font-medium text-ink">Matte coverage</p>
            <p className="mt-1 text-ink-soft">Opaque <span className="font-mono text-ink">{pct(matte.opaque)}</span>, transparent <span className="font-mono text-ink">{pct(matte.transparent)}</span>, partly transparent <span className="font-mono text-ink">{pct(matte.semi)}</span>.</p>
            <p className="mt-1 text-ink-faint">A clean key is mostly opaque or transparent. Partly transparent should be only edges, hair and motion blur; a lot of it away from edges often means grey patches in the matte.</p>
          </div>
        )}
        <p className="text-xs text-ink-faint">Made in the browser from the preview video (8-bit, up to 1280 px wide), so it shows what you see, not the master files.</p>
      </div>
    </div>
  );
}
