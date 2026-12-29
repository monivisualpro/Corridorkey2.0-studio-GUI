import { Clapperboard, Cpu, HardDriveDownload, ListChecks, Plug, Scale, Wrench } from 'lucide-react';
import type { Project } from '@shared/types';
import type { ReactNode } from 'react';
import { ProjectMenu } from './ProjectMenu';

export type Tab = 'studio' | 'queue' | 'models' | 'setup' | 'integrations' | 'licenses';

const TABS: { id: Tab; label: string; icon: ReactNode }[] = [
  { id: 'studio', label: 'Studio', icon: <Clapperboard className="size-4" aria-hidden /> },
  { id: 'queue', label: 'Queue', icon: <ListChecks className="size-4" aria-hidden /> },
  { id: 'models', label: 'Models', icon: <HardDriveDownload className="size-4" aria-hidden /> },
  { id: 'setup', label: 'Setup', icon: <Wrench className="size-4" aria-hidden /> },
  { id: 'integrations', label: 'Integrations', icon: <Plug className="size-4" aria-hidden /> },
  { id: 'licenses', label: 'Licenses', icon: <Scale className="size-4" aria-hidden /> },
];

export function TopBar({
  active,
  onChange,
  activeJobs,
  modelsMissing,
  ready,
  projects,
  projectId,
  onProject,
  onProjectsChanged,
}: {
  active: Tab;
  onChange: (t: Tab) => void;
  activeJobs: number;
  modelsMissing: number;
  ready: boolean | null;
  projects: Project[];
  projectId: string;
  onProject: (id: string) => void;
  onProjectsChanged: () => void;
}) {
  return (
    <header className="flex h-14 shrink-0 items-center gap-4 border-b border-line bg-surface px-4">
      <div className="flex items-center gap-2.5">
        <img src="./favicon.svg" alt="" className="size-7 rounded" />
        <div className="leading-tight">
          <p className="text-sm font-semibold tracking-tight">Corridorkey2.0 studio-GUI</p>
          <p className="text-xs text-ink-faint">GUI by Moni Visual Pro</p>
        </div>
      </div>

      <ProjectMenu projects={projects} currentId={projectId} onSwitch={onProject} onChanged={onProjectsChanged} />

      <nav aria-label="Main" className="scroll-thin flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
        {TABS.map((t) => {
          const badge =
            t.id === 'queue' && activeJobs > 0 ? String(activeJobs) : t.id === 'models' && modelsMissing > 0 ? String(modelsMissing) : null;
          return (
            <button
              key={t.id}
              aria-current={active === t.id ? 'page' : undefined}
              onClick={() => onChange(t.id)}
              className={`flex h-9 shrink-0 items-center gap-2 rounded-md px-3 text-sm transition-colors ${
                active === t.id ? 'bg-raised text-ink' : 'text-ink-soft hover:bg-raised/60 hover:text-ink'
              }`}
            >
              {t.icon}
              {t.label}
              {badge && (
                <span
                  className={`rounded-full px-1.5 text-xs font-semibold ${t.id === 'queue' ? 'bg-signal text-bg' : 'bg-amber text-bg'}`}
                  aria-label={t.id === 'queue' ? `${badge} jobs running or queued` : `${badge} models missing`}
                >
                  {badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <button
        onClick={() => onChange('setup')}
        className="hidden items-center gap-2 rounded-md border border-line px-2.5 py-1.5 text-xs text-ink-soft hover:border-line-strong sm:flex"
        title="Open Setup"
      >
        <Cpu className="size-3.5" aria-hidden />
        <span className={`size-2 rounded-full ${ready === null ? 'bg-ink-faint' : ready ? 'bg-signal' : 'bg-amber'}`} aria-hidden />
        {ready === null ? 'Checking engine' : ready ? 'Engine ready' : 'Engine needs setup'}
      </button>
    </header>
  );
}
