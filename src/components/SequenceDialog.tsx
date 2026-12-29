import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Field, Select, TextInput, Toggle } from './ui';

export const SEQUENCE_EXT = ['.exr', '.png', '.jpg', '.jpeg'];
const FPS = ['23.976', '24', '25', '29.97', '30', '48', '50', '59.94', '60'];

export const extOf = (n: string) => (n.lastIndexOf('.') >= 0 ? n.slice(n.lastIndexOf('.')).toLowerCase() : '');

/** Natural sort so shot_2.png comes before shot_10.png. */
export const naturalSort = (a: File, b: File) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });

export interface SequenceChoice {
  name: string;
  fps: number;
  linear: boolean;
  files: File[];
}

export function SequenceDialog({ files, suggestedName, onCancel, onImport }: { files: File[]; suggestedName: string; onCancel: () => void; onImport: (c: SequenceChoice) => void }) {
  const sorted = useMemo(() => [...files].sort(naturalSort), [files]);
  const exts = useMemo(() => [...new Set(sorted.map((f) => extOf(f.name)))], [sorted]);
  const ext = exts[0] ?? '';
  const [name, setName] = useState(suggestedName);
  const [fps, setFps] = useState('24');
  const [linear, setLinear] = useState(ext === '.exr');
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    nameRef.current?.focus();
    nameRef.current?.select();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onCancel();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  const problem =
    exts.length > 1
      ? `The frames mix ${exts.join(', ')}. A sequence must use one file type.`
      : !SEQUENCE_EXT.includes(ext)
        ? `The engine reads ${SEQUENCE_EXT.join(', ')} sequences only.`
        : sorted.length < 2
          ? 'Choose at least two frames.'
          : !name.trim()
            ? 'Give the sequence a name.'
            : null;
  const totalMb = sorted.reduce((a, f) => a + f.size, 0) / 1024 / 1024;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div role="dialog" aria-modal="true" aria-labelledby="seq-title" className="w-full max-w-md space-y-4 rounded-xl border border-line-strong bg-surface p-5 shadow-2xl">
        <div>
          <h2 id="seq-title" className="text-base font-semibold">Import image sequence</h2>
          <p className="text-sm text-ink-soft">
            {sorted.length} {ext || 'image'} frames · {totalMb.toFixed(0)} MB. First: <span className="font-mono text-xs">{sorted[0]?.name}</span>, last: <span className="font-mono text-xs">{sorted[sorted.length - 1]?.name}</span>
          </p>
        </div>
        <Field label="Name" hint="Results are named after this.">
          {(id) => <TextInput id={id} ref={nameRef} value={name} onChange={(e) => setName(e.target.value)} />}
        </Field>
        <Field label="Frame rate" hint="Image files carry no frame rate. Pick the rate of your footage.">
          {(id) => (
            <Select id={id} value={fps} onChange={(e) => setFps(e.target.value)}>
              {FPS.map((f) => (
                <option key={f} value={f}>{f} fps</option>
              ))}
            </Select>
          )}
        </Field>
        <Toggle label="Frames are scene-linear" hint="Tick for linear EXR from a VFX pipeline. Leave off for sRGB PNG/JPEG." checked={linear} onChange={setLinear} />
        <p className="text-xs text-ink-faint">Frames are renumbered in name order (natural sort), so gaps in your numbering are fine.</p>
        {problem && <p role="alert" className="text-sm text-danger">{problem}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onCancel}>Cancel</Button>
          <Button variant="primary" disabled={!!problem} onClick={() => onImport({ name: name.trim(), fps: Number(fps), linear, files: sorted })}>
            Import {sorted.length} frames
          </Button>
        </div>
      </div>
    </div>
  );
}
