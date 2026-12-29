import { UpdateCard } from './components/Updates';
import { useCallback, useEffect, useRef, useState } from 'react';
import { IntegrationsView } from './components/IntegrationsView';
import { LicensesView } from './components/LicensesView';
import { ModelsView } from './components/ModelsView';
import { QueueView } from './components/QueueView';
import { SetupView } from './components/SetupView';
import { StatusBar } from './components/StatusBar';
import { StudioView } from './components/StudioView';
import { TopBar, type Tab } from './components/TopBar';
import { ToastProvider } from './components/ui';
import { api } from './lib/api';
import { useLocalState, usePoll } from './lib/hooks';
import { chime, finishedSince, notificationText } from './lib/notify';

const TABS: Tab[] = ['studio', 'queue', 'models', 'setup', 'integrations', 'licenses'];

function tabFromHash(): Tab {
  const h = window.location.hash.replace(/^#\/?/, '') as Tab;
  return TABS.includes(h) ? h : 'studio';
}

export default function App() {
  const [tab, setTabState] = useState<Tab>(tabFromHash);
  const [focus, setFocus] = useState<{ clipId?: string; jobId?: string } | null>(null);

  const setTab = useCallback((t: Tab) => {
    window.location.hash = `/${t}`;
    setTabState(t);
  }, []);
  useEffect(() => {
    const onHash = () => setTabState(tabFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const flushStudio = useRef<(() => Promise<void>) | null>(null);
  const registerFlush = useCallback((fn: (() => Promise<void>) | null) => {
    flushStudio.current = fn;
  }, []);
  const projectsPoll = usePoll(() => api.projects(), 4000);
  const [storedProject, setStoredProject] = useLocalState<string | null>('ck.project', null);
  const projectList = projectsPoll.data?.projects ?? [];
  const projectId = projectList.find((p) => p.id === storedProject)?.id ?? projectsPoll.data?.defaultId ?? null;
  const project = projectList.find((p) => p.id === projectId) ?? null;

  const clips = usePoll(() => api.clips(projectId), 2000, projectId !== null);
  const jobs = usePoll(() => api.jobs(), 1000);
  // A different project means a different clip list: drop the old one at once instead of showing it for a moment.
  useEffect(() => {
    if (projectId === null) return;
    clips.setData(null);
    void clips.refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);
  const models = usePoll(() => api.models(), 1500, tab === 'models' || tab === 'studio');
  const preflight = usePoll(() => api.preflight(), 15000);
  const config = usePoll(() => api.config(), 60000);

  // Show a clear banner if the local server stops answering.
  const offline = clips.error && !clips.data;

  const jobList = jobs.data?.jobs ?? [];
  const [notify, setNotify] = useLocalState<boolean>('ck.notify', false);
  const seenStatus = useRef<Record<string, string>>({});
  useEffect(() => {
    if (!jobs.data) return;
    const { finished, next } = finishedSince(seenStatus.current, jobs.data.jobs);
    seenStatus.current = next;
    if (!notify || finished.length === 0 || document.hasFocus()) return;
    const text = notificationText(finished);
    chime();
    if ('Notification' in window && Notification.permission === 'granted') new Notification(text.title, { body: text.body });
  }, [jobs.data, notify]);
  const projectJobs = jobList.filter((j) => j.projectId === projectId);
  const activeJobs = jobList.filter((j) => j.status === 'processing' || j.status === 'queued').length;
  const modelsMissing = models.data ? models.data.models.filter((m) => m.category !== 'optional' && m.status !== 'downloaded').length : 0;

  const refreshEngineState = useCallback(() => {
    void preflight.refresh();
    void models.refresh();
  }, [preflight, models]);

  // Keep preflight fresh when downloads finish.
  const missingNow = modelsMissing;
  useEffect(() => {
    void preflight.refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [missingNow]);

  return (
    <ToastProvider>
      <div className="flex h-full flex-col">
        <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-signal focus:px-3 focus:py-1.5 focus:text-bg">
          Skip to content
        </a>
        <TopBar
          active={tab}
          onChange={setTab}
          activeJobs={activeJobs}
          modelsMissing={modelsMissing}
          ready={preflight.data ? preflight.data.ready : null}
          projects={projectList}
          projectId={projectId ?? ''}
          onProject={async (id) => {
            // Save pending edits, then read fresh project data, so the next project never opens with stale settings.
            await flushStudio.current?.();
            await projectsPoll.refresh();
            setStoredProject(id);
            setFocus(null);
          }}
          onProjectsChanged={() => void projectsPoll.refresh()}
        />
        {offline && (
          <div role="alert" className="border-b border-danger/40 bg-danger-dim px-4 py-2 text-sm text-danger">
            Cannot reach the CorridorKey server. Start it again with <code className="font-mono">npm start</code> or reopen the app.
          </div>
        )}
        <main id="main" className="flex min-h-0 flex-1 flex-col">
          {project && (
            <div className={tab === 'studio' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
            <StudioView
              key={project.id}
              project={project}
              active={tab === 'studio'}
              registerFlush={registerFlush}
              clips={clips.data?.clips ?? []}
              jobs={projectJobs}
              preflight={preflight.data}
              config={config.data?.config ?? null}
              focus={focus}
              onClipsChanged={() => void clips.refresh()}
              onJobsChanged={() => void jobs.refresh()}
              goTo={setTab}
            />
            </div>
          )}
          {tab === 'queue' && (
            <QueueView
              jobs={jobList}
              onChanged={() => void jobs.refresh()}
              goToSetup={() => setTab('setup')}
              projectNames={Object.fromEntries(projectList.map((p) => [p.id, p.name]))}
              openInStudio={(clipId, jobId) => {
                setFocus({ clipId, jobId });
                setTab('studio');
              }}
            />
          )}
          {tab === 'models' && <ModelsView status={models.data} config={config.data?.config ?? null} onChanged={refreshEngineState} onConfigChanged={() => void config.refresh()} />}
          {tab === 'setup' && <SetupView config={config.data?.config ?? null} onConfigChanged={() => void config.refresh()} onChanged={refreshEngineState} />}
          {tab === 'integrations' && <IntegrationsView />}
          {tab === 'licenses' && <LicensesView />}
        </main>
        <UpdateCard />
        <StatusBar jobs={jobList} notify={notify} onNotify={setNotify} />
      </div>
    </ToastProvider>
  );
}
