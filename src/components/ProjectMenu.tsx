import type { Project } from '@shared/types';
import { Check, ChevronDown, FolderKanban, Pencil, Plus, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { api } from '../lib/api';
import { useDismiss } from '../lib/hooks';
import { NameDialog } from './NameDialog';
import { useToast } from './ui';

/** Project switcher in the top bar: switch, create, rename and delete. */
export function ProjectMenu({ projects, currentId, onSwitch, onChanged }: { projects: Project[]; currentId: string; onSwitch: (id: string) => void; onChanged: () => void }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [dialog, setDialog] = useState<'new' | 'rename' | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useDismiss(box, open, () => setOpen(false));
  const current = projects.find((p) => p.id === currentId) ?? projects[0];
  if (!current) return null;

  const remove = async () => {
    setOpen(false);
    const what = `${current.clipCount} clip${current.clipCount === 1 ? '' : 's'} and ${current.jobCount} render${current.jobCount === 1 ? '' : 's'}`;
    if (!window.confirm(`Delete the project "${current.name}"?\n\nThis removes ${what} from the app.`)) return;
    const files = current.jobCount > 0 && window.confirm('Also delete the rendered files from disk?\n\nOK = delete the files, Cancel = keep them.');
    try {
      await api.deleteProject(current.id, files);
      const next = projects.find((p) => p.id !== current.id);
      if (next) onSwitch(next.id);
      toast.success(`Deleted "${current.name}".`);
      onChanged();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <div ref={box} className="relative">
      <button
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="flex h-9 max-w-52 items-center gap-2 rounded-md border border-line px-2.5 text-sm text-ink hover:border-line-strong"
        title="Switch project"
      >
        <FolderKanban className="size-4 shrink-0 text-ink-faint" aria-hidden />
        <span className="truncate">{current.name}</span>
        <ChevronDown className="size-3.5 shrink-0 text-ink-faint" aria-hidden />
      </button>
      {open && (
        <div role="menu" aria-label="Projects" className="absolute left-0 top-11 z-40 w-72 rounded-lg border border-line-strong bg-surface p-1.5 shadow-2xl">
          <ul className="max-h-64 overflow-y-auto">
            {projects.map((p) => (
              <li key={p.id}>
                <button
                  role="menuitemradio"
                  aria-checked={p.id === currentId}
                  onClick={() => {
                    onSwitch(p.id);
                    setOpen(false);
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-sm ${p.id === currentId ? 'bg-raised text-ink' : 'text-ink-soft hover:bg-raised/60 hover:text-ink'}`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Check className={`size-3.5 shrink-0 ${p.id === currentId ? 'text-signal' : 'opacity-0'}`} aria-hidden />
                    <span className="truncate">{p.name}</span>
                  </span>
                  <span className="shrink-0 text-xs text-ink-faint">{p.clipCount} clip{p.clipCount === 1 ? '' : 's'}</span>
                </button>
              </li>
            ))}
          </ul>
          <div className="mt-1 border-t border-line pt-1">
            <MenuAction icon={<Plus className="size-3.5" />} label="New project…" onClick={() => { setOpen(false); setDialog('new'); }} />
            <MenuAction icon={<Pencil className="size-3.5" />} label="Rename…" onClick={() => { setOpen(false); setDialog('rename'); }} />
            <MenuAction icon={<Trash2 className="size-3.5" />} label="Delete project…" danger disabled={projects.length < 2} onClick={() => void remove()} />
          </div>
        </div>
      )}
      {dialog === 'new' && (
        <NameDialog
          title="New project"
          label="Project name"
          confirm="Create project"
          initial={`Project ${projects.length + 1}`}
          hint="Starts with the render settings of the project you are in."
          onCancel={() => setDialog(null)}
          onSubmit={async (name) => {
            try {
              const r = await api.createProject(name, current.id);
              setDialog(null);
              onChanged();
              onSwitch(r.project.id);
            } catch (e) {
              toast.error((e as Error).message);
            }
          }}
        />
      )}
      {dialog === 'rename' && (
        <NameDialog
          title="Rename project"
          label="Project name"
          confirm="Rename"
          initial={current.name}
          onCancel={() => setDialog(null)}
          onSubmit={async (name) => {
            try {
              await api.patchProject(current.id, { name });
              setDialog(null);
              onChanged();
            } catch (e) {
              toast.error((e as Error).message);
            }
          }}
        />
      )}
    </div>
  );
}

function MenuAction({ icon, label, onClick, danger, disabled }: { icon: React.ReactNode; label: string; onClick: () => void; danger?: boolean; disabled?: boolean }) {
  return (
    <button role="menuitem" disabled={disabled} onClick={onClick} className={`flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm disabled:opacity-40 ${danger ? 'text-danger hover:bg-danger-dim' : 'text-ink-soft hover:bg-raised/60 hover:text-ink'}`}>
      <span aria-hidden>{icon}</span>
      {label}
    </button>
  );
}
