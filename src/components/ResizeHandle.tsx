import { useEffect, useState } from 'react';

/** Width of a side panel, remembered in this browser. */
export function usePanelWidth(key: string, initial: number, min: number, max: number) {
  const clamp = (n: number) => Math.min(max, Math.max(min, n));
  const [width, set] = useState(() => {
    try { return clamp(Number(localStorage.getItem(key)) || initial); } catch { return initial; }
  });
  useEffect(() => { try { localStorage.setItem(key, String(width)); } catch { /* storage off */ } }, [key, width]);
  return { width, min, max, initial, setWidth: (n: number) => set(clamp(n)) };
}

export function ResizeHandle({ panel, side, label }: { panel: ReturnType<typeof usePanelWidth>; side: 'left' | 'right'; label: string }) {
  const dir = side === 'left' ? 1 : -1;
  return (
    <div
      role="separator" aria-orientation="vertical" aria-label={label} tabIndex={0}
      aria-valuenow={panel.width} aria-valuemin={panel.min} aria-valuemax={panel.max}
      title="Drag to resize. Double-click to reset."
      className="hidden w-1.5 shrink-0 cursor-col-resize touch-none bg-line hover:bg-line-strong focus-visible:bg-line-strong lg:block"
      onDoubleClick={() => panel.setWidth(panel.initial)}
      onKeyDown={(e) => {
        const step = e.key === 'ArrowRight' ? 16 : e.key === 'ArrowLeft' ? -16 : 0;
        if (step) { e.preventDefault(); e.stopPropagation(); panel.setWidth(panel.width + step * dir); }
      }}
      onPointerDown={(e) => {
        e.preventDefault();
        const el = e.currentTarget, x = e.clientX, w = panel.width;
        el.setPointerCapture(e.pointerId);
        el.onpointermove = (m) => panel.setWidth(w + (m.clientX - x) * dir);
        el.onlostpointercapture = () => { el.onpointermove = null; };
      }}
    />
  );
}
