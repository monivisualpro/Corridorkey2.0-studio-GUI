import { Maximize, Pause, Play, Repeat, SkipBack, SkipForward, ZoomIn, ZoomOut } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { clamp, timecode } from '../lib/format';
import { channelMatrix, displayTransfer, type ChannelView } from '../lib/scopes';
import { IconButton } from './ui';

export interface DisplaySettings {
  /** Exposure in stops, applied before the gamma. */
  exposure: number;
  gamma: number;
  channel: ChannelView;
}
export const DEFAULT_DISPLAY: DisplaySettings = { exposure: 0, gamma: 1, channel: 'rgb' };
const isDefaultDisplay = (d: DisplaySettings) => d.exposure === 0 && d.gamma === 1 && d.channel === 'rgb';

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 32;

export interface Layer {
  id: string;
  label: string;
  url: string;
  /** Source frame this layer's first frame belongs to (a rendered range starts later than frame 0). */
  offset?: number;
  /** Number of frames in the layer, to show when the playhead is outside it. */
  frames?: number;
  /** Show a checkerboard behind it (cutouts with real transparency). */
  transparent?: boolean;
  /** Paint a grey layer through a colour ramp so depth is easier to read. */
  colormap?: 'turbo';
}

/** a = layer A only, b = layer B only, slider = drag to compare, side = next to each other, overlay = red matte on A. */
export type CompareMode = 'a' | 'slider' | 'side' | 'b' | 'overlay';
export type SliderDirection = 'vertical' | 'horizontal';

interface Props {
  proxyState: 'pending' | 'ready' | 'failed';
  a: Layer | null;
  b: Layer | null;
  mode: CompareMode;
  direction: SliderDirection;
  /** Red overlay: which part of the matte is tinted. */
  overlayShow: 'subject' | 'background';
  overlayOpacity: number;
  fps: number;
  frames: number;
  /** Frame size in pixels, used to fit the picture to the window. */
  width: number;
  height: number;
  /** Drawing layer (garbage matte editor). Rendered in frame coordinates 0..1. */
  editor?: ReactNode;
  /** Exposure, gamma and channel view of what is shown (the files are not changed). */
  display?: DisplaySettings;
  onFrame?: (frame: number) => void;
  /** Jump the playhead (used by the timeline). `token` must change for every request. */
  seek?: { frame: number; token: number };
  /** Request to jump to a frame (used when the playhead is set from elsewhere). */
  emptyMessage?: string;
}

export function Viewer({ proxyState, a, b, mode, direction, overlayShow, overlayOpacity, fps, frames, width, height, editor, display = DEFAULT_DISPLAY, onFrame, seek, emptyMessage }: Props) {
  const viewFilter = isDefaultDisplay(display) ? undefined : 'url(#ck-view)';
  const transfer = displayTransfer(display.exposure, display.gamma);
  const aRef = useRef<HTMLVideoElement>(null);
  const bRef = useRef<HTMLVideoElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(true);
  const [frame, setFrameState] = useState(0);
  const [split, setSplit] = useState(50);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ x: number; y: number; px: number; py: number } | null>(null);
  const [fitBox, setFitBox] = useState<{ w: number; h: number } | null>(null);
  const layersRef = useRef({ a, b });
  layersRef.current = { a, b };
  const side = mode === 'side' && !!a && !!b;

  // Fit the picture to the stage at any window size, so small clips fill it and large ones never overflow.
  useEffect(() => {
    const el = stageRef.current;
    if (!el || !width || !height) return;
    const calc = () => {
      const r = el.getBoundingClientRect();
      const cols = side ? 2 : 1;
      const s = Math.min((r.width - (cols - 1) * 4) / (cols * width), r.height / height);
      setFitBox({ w: Math.max(1, Math.floor(width * s)), h: Math.max(1, Math.floor(height * s)) });
    };
    calc();
    const ro = new ResizeObserver(calc);
    ro.observe(el);
    return () => ro.disconnect();
  }, [width, height, side]);

  const setFrame = useCallback(
    (f: number) => {
      setFrameState(f);
      onFrame?.(f);
    },
    [onFrame],
  );

  const showA = mode === 'a' || mode === 'slider' || mode === 'side' || mode === 'overlay' || !b;
  const showB = (mode === 'b' || mode === 'slider' || mode === 'side' || mode === 'overlay') && !!b;
  const aVisible = showA && !!a;
  const total = Math.max(1, frames);
  const master = aVisible ? aRef : bRef;
  const horizontal = direction === 'horizontal';

  // New media: go back to the first frame.
  const sig = `${a?.url ?? ''}|${b?.url ?? ''}`;
  useEffect(() => {
    setPlaying(false);
    setFrame(0);
    for (const v of [aRef.current, bRef.current]) if (v) v.currentTime = 0;
  }, [sig, setFrame]);

  const timeFor = useCallback((l: Layer | null | undefined, f: number) => Math.max(0, (f - (l?.offset ?? 0) + 0.5) / Math.max(1, fps)), [fps]);

  const seekFrame = useCallback(
    (f: number) => {
      const n = clamp(Math.round(f), 0, total - 1);
      const { a: la, b: lb } = layersRef.current;
      const va = aRef.current;
      const vb = bRef.current;
      if (va && va.readyState > 0) va.currentTime = timeFor(la, n);
      if (vb && vb.readyState > 0) vb.currentTime = timeFor(lb, n);
      setFrame(n);
    },
    [timeFor, total, setFrame],
  );

  // The timeline asks for a frame.
  const lastSeek = useRef(-1);
  useEffect(() => {
    if (seek && seek.token !== lastSeek.current) {
      lastSeek.current = seek.token;
      seekFrame(seek.frame);
    }
  }, [seek, seekFrame]);

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => {
      const m = master.current;
      const { a: la, b: lb } = layersRef.current;
      const ml = master === aRef ? la : lb;
      if (m) {
        const f = clamp(Math.floor(m.currentTime * fps) + (ml?.offset ?? 0), 0, total - 1);
        setFrame(f);
        const other = master === aRef ? bRef.current : aRef.current;
        const ol = master === aRef ? lb : la;
        if (other) {
          const want = timeFor(ol, f);
          if (Math.abs(other.currentTime - want) > 0.08) other.currentTime = want;
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, master, fps, total, setFrame, timeFor]);

  useEffect(() => {
    for (const v of [aRef.current, bRef.current]) {
      if (!v) continue;
      if (playing) void v.play().catch(() => setPlaying(false));
      else v.pause();
    }
  }, [playing, aVisible, showB, mode]);

  const onEnded = () => {
    if (loop) {
      seekFrame(0);
      for (const v of [aRef.current, bRef.current]) void v?.play().catch(() => undefined);
    } else setPlaying(false);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const target = e.target as HTMLElement;
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName) && target.getAttribute('type') !== 'range') return;
    const step = e.shiftKey ? 10 : 1;
    const onSlider = target.getAttribute('role') === 'slider';
    if (e.key === ' ' && target.tagName !== 'BUTTON') {
      e.preventDefault();
      setPlaying((p) => !p);
    } else if (e.key === 'ArrowRight' && !onSlider) {
      e.preventDefault();
      setPlaying(false);
      seekFrame(frame + step);
    } else if (e.key === 'ArrowLeft' && !onSlider) {
      e.preventDefault();
      setPlaying(false);
      seekFrame(frame - step);
    } else if (e.key === 'Home') seekFrame(0);
    else if (e.key === 'End') seekFrame(total - 1);
  };

  const zoomBy = (f: number) => setZoom((z) => clamp(Math.round(z * f * 100) / 100, MIN_ZOOM, MAX_ZOOM));
  // Latest zoom and pan for the wheel listener, which is attached once.
  const view = useRef({ zoom: 1, pan: { x: 0, y: 0 } });
  view.current = { zoom, pan };
  const [panning, setPanning] = useState(false);

  /** Zoom by `factor` keeping the picture point under the cursor where it is. */
  const zoomAt = (factor: number, clientX: number, clientY: number) => {
    const stage = stageRef.current;
    if (!stage) return;
    const r = stage.getBoundingClientRect();
    const cx = clientX - (r.left + r.width / 2);
    const cy = clientY - (r.top + r.height / 2);
    const { zoom: z, pan: p } = view.current;
    const z2 = clamp(z * factor, MIN_ZOOM, MAX_ZOOM);
    if (z2 === z) return;
    const k = z2 / z;
    setZoom(z2);
    setPan({ x: cx - k * (cx - p.x), y: cy - k * (cy - p.y) });
  };
  const fit = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const moveSplit = (clientX: number, clientY: number) => {
    const r = mediaRef.current?.getBoundingClientRect();
    if (!r) return;
    setSplit(clamp(horizontal ? ((clientY - r.top) / r.height) * 100 : ((clientX - r.left) / r.width) * 100, 0, 100));
  };
  const mediaRef = useRef<HTMLDivElement>(null);

  // The wheel zooms (no key needed). A native listener, because React attaches wheel handlers as passive and
  // a passive handler cannot stop the page from scrolling.
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const lines = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1;
      const dy = e.deltaY * lines;
      zoomAt(Math.exp(clamp(-dy, -300, 300) * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX, e.clientY);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button === 1) {
      // Middle button: pan at any zoom level, whatever tool is active.
      e.preventDefault();
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      dragRef.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y };
      setPanning(true);
      return;
    }
    if (e.button !== 0) return;
    if (zoom > 1) {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      dragRef.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y };
    } else if (mode === 'slider' && !editor) {
      // Standard compare-slider behaviour: press anywhere and drag.
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      moveSplit(e.clientX, e.clientY);
      dragRef.current = { x: -1, y: -1, px: 0, py: 0 };
    }
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    if (d.x === -1) moveSplit(e.clientX, e.clientY);
    else setPan({ x: d.px + e.clientX - d.x, y: d.py + e.clientY - d.y });
  };
  const onPointerUp = () => {
    dragRef.current = null;
    setPanning(false);
  };

  const noMedia = (!a && !b) || proxyState === 'failed';
  const clipB = horizontal ? `inset(${split}% 0 0 0)` : `inset(0 0 0 ${split}%)`;
  const outside = (l: Layer | null) => !!l && l.frames !== undefined && (frame < (l.offset ?? 0) || frame > (l.offset ?? 0) + l.frames - 1);
  const outsideA = aVisible && outside(a);
  const outsideB = showB && outside(b);

  return (
    <div className="flex min-h-0 flex-1 flex-col" onKeyDown={onKeyDown}>
      {/* Matte-to-red colour matrices for the overlay view. */}
      <svg width="0" height="0" className="absolute" aria-hidden focusable="false">
        <filter id="ck-red-subject" colorInterpolationFilters="sRGB">
          <feColorMatrix type="matrix" values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0" />
        </filter>
        <filter id="ck-view" colorInterpolationFilters="sRGB">
          <feColorMatrix type="matrix" values={channelMatrix(display.channel)} />
          <feComponentTransfer>
            <feFuncR type="gamma" amplitude={transfer.slope ** transfer.exponent} exponent={transfer.exponent} offset="0" />
            <feFuncG type="gamma" amplitude={transfer.slope ** transfer.exponent} exponent={transfer.exponent} offset="0" />
            <feFuncB type="gamma" amplitude={transfer.slope ** transfer.exponent} exponent={transfer.exponent} offset="0" />
          </feComponentTransfer>
        </filter>
        <filter id="ck-cmap-turbo" colorInterpolationFilters="sRGB">
          <feComponentTransfer>
            <feFuncR type="table" tableValues="0.136 0.288 0.269 0.197 0.148 0.162 0.250 0.401 0.589 0.777 0.932 1.000 1.000 0.935 0.786 0.632 0.566" />
            <feFuncG type="table" tableValues="0.091 0.244 0.415 0.586 0.740 0.866 0.953 0.993 0.982 0.921 0.814 0.670 0.502 0.329 0.175 0.070 0.050" />
            <feFuncB type="table" tableValues="0.107 0.686 0.935 0.970 0.881 0.733 0.573 0.428 0.313 0.231 0.177 0.142 0.114 0.084 0.047 0.006 0.000" />
          </feComponentTransfer>
        </filter>
        <filter id="ck-red-background" colorInterpolationFilters="sRGB">
          <feColorMatrix type="matrix" values="-1 0 0 0 1  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0" />
        </filter>
      </svg>

      <div
        ref={stageRef}
        tabIndex={0}
        aria-label="Viewer. Mouse wheel zooms, middle button drag pans. Space plays and pauses, arrow keys step one frame, Shift plus arrows step ten. In slider mode drag anywhere to compare."
        onMouseDown={(e) => e.button === 1 && e.preventDefault()}
        onAuxClick={(e) => e.button === 1 && e.preventDefault()}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        className={`relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-black ${
          panning ? 'cursor-grabbing' : zoom > 1 ? 'cursor-grab active:cursor-grabbing' : mode === 'slider' && !editor ? (horizontal ? 'cursor-row-resize' : 'cursor-col-resize') : ''
        }`}
      >
        {noMedia ? (
          <p className="px-6 text-center text-sm text-ink-soft">
            {proxyState === 'failed'
              ? 'A preview could not be made for this clip, but it can still be rendered. Check that ffmpeg is installed.'
              : (emptyMessage ?? 'Select or import a clip to begin.')}
          </p>
        ) : proxyState === 'pending' ? (
          <p className="px-6 text-center text-sm text-ink-soft">Preparing a preview of this clip…</p>
        ) : (
          <div ref={mediaRef} data-testid="viewer-media" className={`relative shrink-0 ${side ? 'flex gap-1' : ''}`} style={{ width: fitBox ? (side ? fitBox.w * 2 + 4 : fitBox.w) : undefined, height: fitBox?.h, transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`, transformOrigin: 'center' }}>
            {aVisible && (
              <video
                ref={aRef}
                src={a!.url}
                muted
                playsInline
                preload="auto"
                onEnded={master === aRef ? onEnded : undefined}
                className={`block select-none ${side ? 'shrink-0' : 'h-full w-full'} ${a!.transparent ? 'checker' : ''} ${outsideA ? 'opacity-25' : ''}`}
                style={{ ...(side ? { width: fitBox?.w, height: fitBox?.h } : {}), filter: a!.colormap ? `url(#ck-cmap-${a!.colormap})` : viewFilter }}
                aria-label={`A: ${a!.label}`}
              />
            )}
            {showB && mode !== 'overlay' && (
              <div
                className={side ? 'relative shrink-0' : aVisible ? 'absolute inset-0' : `h-full w-full ${b!.transparent ? 'checker' : ''}`}
                style={side ? { width: fitBox?.w, height: fitBox?.h } : aVisible && mode === 'slider' ? { clipPath: clipB } : undefined}
              >
                <video
                  ref={bRef}
                  src={b!.url}
                  muted
                  playsInline
                  preload="auto"
                  onEnded={master === bRef ? onEnded : undefined}
                  className={`block h-full w-full select-none ${b!.transparent ? 'checker' : ''} ${outsideB ? 'opacity-25' : ''}`}
                  style={{ filter: b!.colormap ? `url(#ck-cmap-${b!.colormap})` : viewFilter }}
                  aria-label={`B: ${b!.label}`}
                />
              </div>
            )}
            {mode === 'overlay' && b && (
              <video
                ref={bRef}
                src={b.url}
                muted
                playsInline
                preload="auto"
                className="pointer-events-none absolute inset-0 h-full w-full select-none"
                style={{ filter: `url(#ck-red-${overlayShow})`, mixBlendMode: 'screen', opacity: overlayOpacity }}
                aria-label={`Matte overlay: ${b.label}`}
              />
            )}

            {mode === 'slider' && aVisible && showB && (
              <div
                role="slider"
                tabIndex={0}
                aria-label="Comparison position"
                aria-orientation={horizontal ? 'vertical' : 'horizontal'}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(split)}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                  dragRef.current = { x: -1, y: -1, px: 0, py: 0 };
                }}
                onPointerMove={(e) => {
                  if (e.buttons === 1) moveSplit(e.clientX, e.clientY);
                }}
                onPointerUp={onPointerUp}
                onDoubleClick={() => setSplit(50)}
                onKeyDown={(e) => {
                  const dec = horizontal ? 'ArrowUp' : 'ArrowLeft';
                  const inc = horizontal ? 'ArrowDown' : 'ArrowRight';
                  if (e.key === dec) {
                    e.preventDefault();
                    e.stopPropagation();
                    setSplit((s) => clamp(s - (e.shiftKey ? 10 : 2), 0, 100));
                  }
                  if (e.key === inc) {
                    e.preventDefault();
                    e.stopPropagation();
                    setSplit((s) => clamp(s + (e.shiftKey ? 10 : 2), 0, 100));
                  }
                }}
                className={`absolute z-10 touch-none ${horizontal ? 'inset-x-0 h-8 -translate-y-1/2 cursor-row-resize' : 'inset-y-0 w-8 -translate-x-1/2 cursor-col-resize'}`}
                style={horizontal ? { top: `${split}%` } : { left: `${split}%` }}
              >
                <div className={`absolute bg-signal shadow-[0_0_0_1px_rgba(0,0,0,0.6)] ${horizontal ? 'inset-x-0 top-1/2 h-0.5 -translate-y-1/2' : 'inset-y-0 left-1/2 w-0.5 -translate-x-1/2'}`} />
                <div className="absolute left-1/2 top-1/2 flex size-8 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-signal bg-bg text-xs font-bold text-signal shadow-lg" aria-hidden>
                  {horizontal ? '↕' : '↔'}
                </div>
              </div>
            )}
            {mode === 'slider' && aVisible && showB && (
              <>
                <span className="pointer-events-none absolute left-2 top-2 max-w-[45%] truncate rounded bg-black/70 px-1.5 py-0.5 text-xs text-ink-soft">A · {a!.label}</span>
                <span className={`pointer-events-none absolute max-w-[45%] truncate rounded bg-black/70 px-1.5 py-0.5 text-xs text-signal ${horizontal ? 'bottom-2 left-2' : 'right-2 top-2'}`}>B · {b!.label}</span>
              </>
            )}
            {mode === 'overlay' && b && (
              <span className="pointer-events-none absolute left-2 top-2 rounded bg-black/70 px-1.5 py-0.5 text-xs text-danger">
                Red = {overlayShow === 'subject' ? 'kept (subject)' : 'removed (background)'} · {b.label}
              </span>
            )}
            {side && a && b && (
              <>
                <span className="pointer-events-none absolute left-2 top-2 max-w-[40%] truncate rounded bg-black/70 px-1.5 py-0.5 text-xs text-ink-soft">A · {a.label}</span>
                <span className="pointer-events-none absolute top-2 max-w-[40%] truncate rounded bg-black/70 px-1.5 py-0.5 text-xs text-signal" style={{ left: (fitBox?.w ?? 0) + 12 }}>B · {b.label}</span>
              </>
            )}
            {(outsideA || outsideB) && (
              <span role="status" className="pointer-events-none absolute bottom-2 left-1/2 -translate-x-1/2 rounded bg-black/80 px-2 py-1 text-xs text-amber">
                {outsideB && b ? `${b.label} covers source frames ${(b.offset ?? 0) + 1} to ${(b.offset ?? 0) + (b.frames ?? 0)}` : a ? `${a.label} covers source frames ${(a.offset ?? 0) + 1} to ${(a.offset ?? 0) + (a.frames ?? 0)}` : ''}
              </span>
            )}
            {editor && !side && <div className="absolute inset-0">{editor}</div>}
          </div>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1 border-t border-line bg-surface px-3 py-2">
        <IconButton label="Previous frame" onClick={() => { setPlaying(false); seekFrame(frame - 1); }} disabled={noMedia}>
          <SkipBack className="size-4" />
        </IconButton>
        <IconButton label={playing ? 'Pause' : 'Play'} onClick={() => setPlaying((p) => !p)} disabled={noMedia}>
          {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
        </IconButton>
        <IconButton label="Next frame" onClick={() => { setPlaying(false); seekFrame(frame + 1); }} disabled={noMedia}>
          <SkipForward className="size-4" />
        </IconButton>
        <input
          type="range"
          min={0}
          max={total - 1}
          value={frame}
          disabled={noMedia}
          aria-label="Playhead"
          onChange={(e) => {
            setPlaying(false);
            seekFrame(Number(e.target.value));
          }}
          className="mx-2 h-6 min-w-24 flex-1"
        />
        <span className="w-28 shrink-0 text-right font-mono text-xs text-ink-soft">{timecode(frame, fps)}</span>
        <span className="hidden w-20 shrink-0 text-right font-mono text-xs text-ink-faint md:block">
          {frame + 1}/{total}
        </span>
        <IconButton label={loop ? 'Loop on' : 'Loop off'} aria-pressed={loop} onClick={() => setLoop((l) => !l)} className={loop ? 'text-signal' : ''}>
          <Repeat className="size-4" />
        </IconButton>
        <div className="mx-1 h-5 w-px bg-line" aria-hidden />
        <IconButton label="Zoom out" onClick={() => zoomBy(1 / 1.25)} disabled={noMedia}>
          <ZoomOut className="size-4" />
        </IconButton>
        <button onClick={fit} disabled={noMedia} className="h-9 min-w-14 rounded-md px-2 font-mono text-xs text-ink-soft hover:bg-raised hover:text-ink" title="Fit to window (mouse wheel zooms, middle button pans)">
          {Math.round(zoom * 100)}%
        </button>
        <IconButton label="Zoom in" onClick={() => zoomBy(1.25)} disabled={noMedia}>
          <ZoomIn className="size-4" />
        </IconButton>
        <button onClick={() => { setPan({ x: 0, y: 0 }); setZoom(clamp(width / (fitBox?.w || width), MIN_ZOOM, MAX_ZOOM)); }} disabled={noMedia} className="h-9 rounded-md px-2 font-mono text-xs text-ink-soft hover:bg-raised hover:text-ink" title="Actual size: one image pixel per screen pixel">
          1:1
        </button>
        <IconButton label="Fit to window" onClick={fit} disabled={noMedia}>
          <Maximize className="size-4" />
        </IconButton>
      </div>
    </div>
  );
}
