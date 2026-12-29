import { ensureScript } from './passes';
import { createUpdates } from './updateService';
import { APP_VERSION } from './env';
import { loadVram, unloadVram, vramState } from './vram';
import { resolvePython } from './system';
import express, { type NextFunction, type Request, type Response } from 'express';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { ApiError, ClipInfo } from '../shared/types';
import { ClipStore, UploadError } from './clips';
import { ConfigStore } from './config';
import { diagnose } from './diagnose';
import { checkEngineFiles, repairEngineFiles } from './engineCheck';
import { APP_ROOT, HOST, MAX_UPLOAD_BYTES, ensureDir, isWindows } from './env';
import { mountHfToken } from './hfRoutes';
import { HfTokenStore } from './hfToken';
import { LicenceAcks } from './licenceAcks';
import { mountHintMate } from './hintRoutes';
import { GpuGate } from './gpuGate';
import { PassManager } from './passes';
import { mountPasses } from './passRoutes';
import { integrationDocs } from './integrations';
import { JobManager, PreflightError } from './jobs';
import { licenseData } from './licenses';
import { PresetStore } from './presets';
import { ProjectStore } from './projects';
import { getLiveStatus } from './live';
import { CATALOG, entryDir, LicenceNotAccepted, ModelManager } from './models';
import { ValidationError } from './params';
import { runPreflight } from './preflight';
import { ENGINE_BUILDS, SetupManager } from './setup';
import { getSystemStatus, invalidateSystemCaches } from './system';

export interface AppContext {
  config: ConfigStore;
  projects: ProjectStore;
  presets: PresetStore;
  models: ModelManager;
  hfToken: HfTokenStore;
  acks: LicenceAcks;
  clips: ClipStore;
  jobs: JobManager;
  passes: PassManager;
  setup: SetupManager;
  gate: GpuGate;
  updates: ReturnType<typeof createUpdates>;
}

export function createContext(): AppContext {
  const config = new ConfigStore();
  const get = () => config.get();
  const projects = new ProjectStore();
  const presets = new PresetStore();
  const clips = new ClipStore(get, () => projects.defaultId());
  const hfToken = new HfTokenStore();
  const acks = new LicenceAcks();
  const models = new ModelManager(get, undefined, undefined, () => hfToken.get()?.token ?? null, acks);
  const gate = new GpuGate();
  const jobs = new JobManager(get, clips, () => runPreflight(get()), gate);
  const passes = new PassManager(get, clips, gate);
  const setup = new SetupManager(get);
  return { config, projects, presets, models, hfToken, acks, clips, jobs, passes, setup, gate, updates: createUpdates() };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

const isLoopbackHost = (h: string) => LOOPBACK.has(h);

function hostName(hostHeader: string | undefined): string {
  if (!hostHeader) return '';
  if (hostHeader.startsWith('[')) return hostHeader.slice(0, hostHeader.indexOf(']') + 1);
  return hostHeader.split(':')[0].toLowerCase();
}

function wrap(fn: (req: Request, res: Response) => Promise<unknown> | unknown) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res)).catch(next);
  };
}

export function createApp(ctx: AppContext): express.Express {
  const app = express();
  app.disable('x-powered-by');

  // ---- security: this server can run programs and read/write disk, so keep it local.
  const extraHosts = (process.env.CK_ALLOWED_HOSTS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const enforceHost = isLoopbackHost(HOST) || HOST === '::1';
  app.use((req, res, next) => {
    if (enforceHost) {
      const h = hostName(req.headers.host);
      if (!isLoopbackHost(h) && !extraHosts.includes(h)) {
        return res.status(403).json({ error: 'This address is not allowed. Open the app at http://localhost.' } satisfies ApiError);
      }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers.origin) {
      try {
        if (new URL(req.headers.origin).host !== req.headers.host) {
          return res.status(403).json({ error: 'Cross-site requests are not allowed.' } satisfies ApiError);
        }
      } catch {
        return res.status(403).json({ error: 'Invalid Origin header.' } satisfies ApiError);
      }
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    next();
  });
  app.use(express.json({ limit: '1mb' }));

  const baseUrl = (req: Request) => `${req.protocol}://${req.headers.host ?? 'localhost:3000'}`;

  // ------------------------------------------------------------- health
  app.get('/api/health', (_req, res) => res.json({ ok: true }));

  // ------------------------------------------------------------- system
  const u = ctx.updates;
  app.get('/api/update', (_req, res) => res.json(u.view()));
  app.post('/api/update/check', wrap(async (_req, res) => { await u.updater.check(); res.json(u.view()); }));
  app.post('/api/update/download', (_req, res) => { u.download(); res.json(u.view()); });
  app.post('/api/update/cancel', (_req, res) => { u.installer.cancel(); res.json(u.view()); });
  app.post('/api/update/later', (_req, res) => { u.installer.later(); res.json(u.view()); });
  app.post('/api/update/auto', (req, res) => { u.setAuto(req.body?.auto === true); res.json(u.view()); });
  app.post('/api/update/install', wrap(async (_req, res) => {
    try { await u.installer.install(ctx.gate.busy > 0); } catch (e) { return res.status(409).json({ error: (e as Error).message }); }
    res.json(u.view());
  }));
  app.get('/api/vram', (_req, res) => res.json(vramState()));
  app.post('/api/vram/unload', wrap(async (_req, res) => { await unloadVram(); res.json(vramState()); }));
  app.post('/api/vram/load/:id', wrap(async (req, res) => {
    const entry = CATALOG.find((e) => e.id === req.params.id);
    if (!entry) return res.status(404).json({ error: 'Unknown model' });
    if (ctx.gate.busy) return res.status(409).json({ error: 'A job is using the graphics card. Try again when it finishes.' });
    const cfg = ctx.config.get();
    const py = await resolvePython(cfg);
    try {
      await loadVram(entry.id, py.command, [...py.preArgs, ensureScript('vram_hold.py')], entryDir(cfg, entry));
    } catch (e) {
      return res.status(400).json({ error: (e as Error).message });
    }
    res.json(vramState());
  }));
  app.get('/api/system/status', wrap(async (_req, res) => res.json(await getSystemStatus(ctx.config.get()))));
  app.get('/api/system/live', wrap(async (_req, res) => res.json(await getLiveStatus(ctx.config.get()))));
  app.get('/api/preflight', wrap(async (_req, res) => res.json(await runPreflight(ctx.config.get()))));
  app.post('/api/environment/diagnose', wrap(async (_req, res) => res.json(await diagnose(ctx.config.get()))));

  app.get('/api/environment/engine-files', wrap(async (_req, res) => res.json(await checkEngineFiles(ctx.config.get(), true))));
  app.post('/api/environment/repair', wrap(async (_req, res) => {
    try {
      const r = await repairEngineFiles(ctx.config.get());
      invalidateSystemCaches();
      res.json(r);
    } catch (e) {
      throw new ValidationError((e as Error).message);
    }
  }));

  app.get('/api/config', (_req, res) => res.json({ config: ctx.config.get(), engines: ENGINE_BUILDS }));
  app.patch('/api/config', (req, res) => {
    try {
      const config = ctx.config.update(req.body);
      invalidateSystemCaches();
      res.json({ config });
    } catch (e) {
      throw new ValidationError((e as Error).message);
    }
  });

  // -------------------------------------------------------------- setup
  app.get('/api/environment/setup', (_req, res) => res.json({ task: ctx.setup.current() }));
  app.post('/api/environment/setup', wrap(async (req, res) => {
    const engine = String(req.body?.engine ?? ctx.config.get().engine);
    try {
      const task = await ctx.setup.start(engine as never);
      res.status(202).json({ task });
    } catch (e) {
      throw new ValidationError((e as Error).message);
    }
  }));
  app.post('/api/environment/setup/cancel', (_req, res) => res.json({ ok: ctx.setup.cancel() }));

  // ------------------------------------------------------------- models
  app.get('/api/models', wrap(async (_req, res) => res.json(await ctx.models.status())));
  app.post('/api/models/download', (req, res) => {
    const { modelId, all } = (req.body ?? {}) as { modelId?: string; all?: boolean };
    const ids = all ? ctx.models.allIds() : modelId ? [modelId] : [];
    if (ids.length === 0) throw new ValidationError('Choose a model to download.');
    let r: ReturnType<typeof ctx.models.start>;
    try {
      r = ctx.models.start(ids);
    } catch (e) {
      if (e instanceof LicenceNotAccepted) throw new ValidationError(e.message);
      throw e;
    }
    if (r.unknown.length) throw new ValidationError(`Unknown model: ${r.unknown[0]}`);
    res.json({ started: r.started });
  });
  for (const action of ['pause', 'resume', 'cancel'] as const) {
    app.post(`/api/models/${action}`, (req, res) => {
      const id = String(req.body?.modelId ?? '');
      const ok = ctx.models[action](id);
      if (!ok && action !== 'cancel') throw new ValidationError('Nothing to ' + action + ' for that model.');
      res.json({ ok });
    });
  }
  app.put('/api/models/:id/licence', (req, res) => {
    // SAM 3 is downloaded by its own Python package, so it has no catalogue card but the same confirmation
    const id = req.params.id === 'sam3' ? 'sam3' : CATALOG.find((e) => e.id === req.params.id)?.id;
    if (!id) throw new ValidationError('Unknown model.');
    ctx.acks.set(id, (req.body as { accepted?: unknown } | undefined)?.accepted === true);
    res.json({ id, licenceAccepted: ctx.acks.has(id) });
  });
  app.get('/api/licences', (_req, res) => res.json({ sam3: ctx.acks.has('sam3') }));
  app.post('/api/models/verify', wrap(async (req, res) => {
    try {
      res.json(await ctx.models.verify(String(req.body?.modelId ?? '')));
    } catch (e) {
      throw new ValidationError((e as Error).message);
    }
  }));
  app.post('/api/models/relocate', wrap(async (req, res) => {
    try {
      res.json(await ctx.models.relocate(String(req.body?.targetPath ?? '')));
    } catch (e) {
      throw new ValidationError((e as Error).message);
    }
  }));

  // ----------------------------------------------------------- projects
  const projectView = () =>
    ctx.projects.list((id) => ({ clipCount: ctx.clips.list(id).length, jobCount: ctx.jobs.list(0, id).length }));
  app.get('/api/projects', (_req, res) => res.json({ projects: projectView(), defaultId: ctx.projects.defaultId() }));
  app.post('/api/projects', (req, res) => {
    const body = (req.body ?? {}) as { name?: unknown; copySettingsFrom?: unknown };
    const from = typeof body.copySettingsFrom === 'string' ? ctx.projects.get(body.copySettingsFrom) : undefined;
    const settings = from?.settings ? { draft: from.settings.draft, refine: from.settings.refine, autoRefine: from.settings.autoRefine } : undefined;
    const p = ctx.projects.create(body.name, settings);
    res.status(201).json({ project: projectView().find((x) => x.id === p.id) });
  });
  app.patch('/api/projects/:id', (req, res) => {
    const p = ctx.projects.update(req.params.id, (req.body ?? {}) as Record<string, unknown>);
    if (!p) throw new UploadError(404, 'Project not found.');
    res.json({ project: projectView().find((x) => x.id === p.id) });
  });
  app.delete('/api/projects/:id', (req, res) => {
    if (!ctx.projects.get(req.params.id)) throw new UploadError(404, 'Project not found.');
    const clips = ctx.clips.list(req.params.id);
    if (clips.some((c) => ctx.jobs.isClipInUse(c.id))) throw new ValidationError('Something in this project is still rendering. Cancel it first.');
    if (ctx.projects.list(() => ({ clipCount: 0, jobCount: 0 })).length <= 1) throw new ValidationError('You need at least one project. Rename this one instead.');
    const deleteFiles = req.query.deleteFiles === '1';
    for (const j of ctx.jobs.list(0, req.params.id)) ctx.jobs.remove(j.id, deleteFiles);
    for (const c of clips) ctx.clips.remove(c.id);
    ctx.projects.remove(req.params.id);
    res.json({ ok: true, removedClips: clips.length });
  });

  // ------------------------------------------------------------ presets
  app.get('/api/presets', (_req, res) => res.json({ presets: ctx.presets.list() }));
  app.post('/api/presets', (req, res) => res.status(201).json({ preset: ctx.presets.save(req.body, ctx.config.get()) }));
  app.delete('/api/presets/:id', (req, res) => {
    if (!ctx.presets.remove(req.params.id)) throw new UploadError(404, 'Preset not found.');
    res.json({ ok: true });
  });

  // -------------------------------------------------------------- clips
  const readName = (req: Request) => String(req.query.name ?? '');
  const checkLength = (req: Request) => {
    const len = Number(req.headers['content-length']);
    if (Number.isFinite(len) && len > MAX_UPLOAD_BYTES) {
      throw new UploadError(413, `The file is larger than the ${(MAX_UPLOAD_BYTES / 1024 ** 3).toFixed(0)} GB upload limit.`);
    }
  };

  app.get('/api/clips', (req, res) => res.json({ clips: ctx.clips.list(typeof req.query.project === 'string' ? req.query.project : undefined) }));
  app.post('/api/clips', wrap(async (req, res) => {
    checkLength(req);
    const clip = await ctx.clips.addClip(req, readName(req), MAX_UPLOAD_BYTES, ctx.projects.resolve(req.query.project));
    res.status(201).json({ clip });
  }));
  app.post('/api/clips/sample', wrap(async (req, res) => {
    const projectId = ctx.projects.resolve(req.body?.project);
    const candidates = [path.join(APP_ROOT, 'dist', 'assets', 'greenscreen_sample.mp4'), path.join(APP_ROOT, 'public', 'assets', 'greenscreen_sample.mp4')];
    const src = candidates.find((c) => fs.existsSync(c));
    if (!src) throw new UploadError(404, 'The sample clip is not included in this build.');
    const existing = ctx.clips.list(projectId).find((c: ClipInfo) => c.fileName === 'greenscreen_sample.mp4');
    if (existing) return res.json({ clip: existing });
    const clip = await ctx.clips.addClip(fs.createReadStream(src), 'greenscreen_sample.mp4', MAX_UPLOAD_BYTES, projectId);
    res.status(201).json({ clip });
  }));
  // ---- image sequences: begin, upload frames one by one, finalize
  app.post('/api/clips/sequence', (req, res) => {
    const { name, fps, linear, project } = (req.body ?? {}) as { name?: string; fps?: number; linear?: boolean; project?: string };
    const clip = ctx.clips.beginSequence(String(name ?? 'sequence'), Number(fps), linear === true, ctx.projects.resolve(project));
    res.status(201).json({ clip });
  });
  app.post('/api/clips/:id/frames', wrap(async (req, res) => {
    if (!UUID.test(req.params.id)) throw new UploadError(404, 'Clip not found.');
    checkLength(req);
    const bytes = await ctx.clips.addFrame(req.params.id, Number(req.query.index), readName(req), req, MAX_UPLOAD_BYTES);
    res.status(201).json({ ok: true, bytes });
  }));
  app.post('/api/clips/:id/finalize', wrap(async (req, res) => {
    if (!UUID.test(req.params.id)) throw new UploadError(404, 'Clip not found.');
    res.json({ clip: await ctx.clips.finalizeSequence(req.params.id) });
  }));

  app.delete('/api/clips/:id', (req, res) => {
    if (!UUID.test(req.params.id)) throw new UploadError(404, 'Clip not found.');
    if (ctx.jobs.isClipInUse(req.params.id)) throw new ValidationError('This clip is being rendered. Cancel the job first.');
    if (!ctx.clips.remove(req.params.id)) throw new UploadError(404, 'Clip not found.');
    res.json({ ok: true });
  });
  app.post('/api/clips/:id/hints', wrap(async (req, res) => {
    if (!UUID.test(req.params.id)) throw new UploadError(404, 'Clip not found.');
    checkLength(req);
    const kind = req.query.kind === 'video' ? 'video' : req.query.kind === 'first_frame' ? 'first_frame' : null;
    if (!kind) throw new ValidationError('kind must be "first_frame" or "video".');
    const before = (ctx.clips.get(req.params.id)?.hints ?? []).filter((h) => h.kind === kind).map((h) => h.id);
    const hint = await ctx.clips.addHint(req.params.id, kind, req, readName(req), MAX_UPLOAD_BYTES);
    // replace=1: the new hint takes the place of the earlier one of the same kind (used by the painter)
    if (req.query.replace === '1') for (const id of before) await ctx.clips.removeHint(req.params.id, id);
    res.status(201).json({ hint, clip: ctx.clips.get(req.params.id) });
  }));
  app.delete('/api/clips/:id/hints/:hintId', wrap(async (req, res) => {
    if (!UUID.test(req.params.id)) throw new UploadError(404, 'Clip not found.');
    if (!(await ctx.clips.removeHint(req.params.id, req.params.hintId))) throw new UploadError(404, 'Hint not found.');
    res.json({ ok: true, clip: ctx.clips.get(req.params.id) });
  }));

  // --------------------------------------------------------------- jobs
  app.get('/api/jobs', (req, res) => res.json({ jobs: ctx.jobs.list(40, typeof req.query.project === 'string' ? req.query.project : undefined) }));
  app.get('/api/jobs/:id', (req, res) => {
    const job = ctx.jobs.get(req.params.id);
    if (!job) throw new UploadError(404, 'Job not found.');
    res.json({ job });
  });
  app.post('/api/jobs', wrap(async (req, res) => {
    const { clipId, name, params } = (req.body ?? {}) as { clipId?: string; name?: string; params?: unknown };
    if (typeof clipId !== 'string') throw new ValidationError('clipId is required.');
    const job = await ctx.jobs.enqueue(clipId, params, name);
    res.status(201).json({ job });
  }));
  app.post('/api/jobs/:id/rerun', wrap(async (req, res) => {
    const old = ctx.jobs.get(req.params.id);
    if (!old) throw new UploadError(404, 'Job not found.');
    const job = await ctx.jobs.enqueue(old.clipId, old.params, `${old.name} (again)`);
    res.status(201).json({ job });
  }));
  // ---- matte tools (non-destructive refine of a finished render)
  app.post('/api/jobs/:id/refine', wrap(async (req, res) => {
    if (!ctx.jobs.get(req.params.id)) throw new UploadError(404, 'Job not found.');
    res.json({ job: await ctx.jobs.refine(req.params.id, req.body) });
  }));
  app.delete('/api/jobs/:id/refine', (req, res) => {
    if (!ctx.jobs.removeRefine(req.params.id)) throw new UploadError(404, 'There is nothing to remove.');
    res.json({ ok: true, job: ctx.jobs.get(req.params.id) });
  });
  app.post('/api/jobs/:id/refine/preview', wrap(async (req, res) => {
    if (!ctx.jobs.get(req.params.id)) throw new UploadError(404, 'Job not found.');
    const { params, frame } = (req.body ?? {}) as { params?: unknown; frame?: number };
    res.json(await ctx.jobs.refinePreview(req.params.id, params, Number(frame ?? 0)));
  }));
  app.post('/api/jobs/:id/cancel', (req, res) => {
    if (!ctx.jobs.cancel(req.params.id)) throw new ValidationError('That job is not running or queued.');
    res.json({ ok: true });
  });
  app.delete('/api/jobs/:id', (req, res) => {
    if (!ctx.jobs.remove(req.params.id, req.query.deleteFiles === '1')) throw new UploadError(404, 'Job not found.');
    res.json({ ok: true });
  });
  app.post('/api/jobs/:id/reveal', (req, res) => {
    const job = ctx.jobs.get(req.params.id);
    if (!job) throw new UploadError(404, 'Job not found.');
    const remote = req.socket.remoteAddress ?? '';
    if (!/^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/.test(remote)) {
      throw new ValidationError('Opening folders is only possible on the computer that runs the server.');
    }
    ensureDir(job.outputDir);
    const [cmd, args] = isWindows ? ['explorer', [job.outputDir]] : process.platform === 'darwin' ? ['open', [job.outputDir]] : ['xdg-open', [job.outputDir]];
    try {
      const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
      child.on('error', () => undefined);
      child.unref();
    } catch {
      /* the folder path is still shown in the UI */
    }
    res.json({ ok: true, path: job.outputDir });
  });

  // -------------------------------------------------------------- media
  app.get('/media/clips/:id/proxy.mp4', (req, res) => {
    if (!UUID.test(req.params.id)) return res.status(404).end();
    const p = ctx.clips.proxyPath(req.params.id);
    if (!fs.existsSync(p)) return res.status(404).end();
    res.type('video/mp4').sendFile(p);
  });
  app.get('/media/clips/:id/filmstrip.jpg', (req, res) => {
    if (!UUID.test(req.params.id)) return res.status(404).end();
    const p = ctx.clips.filmstripPath(req.params.id);
    if (!fs.existsSync(p)) return res.status(404).end();
    res.type('image/jpeg').sendFile(p);
  });
  app.get('/media/jobs/:id/:kind(files|preview|refined)/:name', (req, res) => {
    if (!UUID.test(req.params.id)) return res.status(404).end();
    const file = ctx.jobs.jobFile(req.params.id, req.params.kind as 'files' | 'preview' | 'refined', req.params.name);
    if (!file) return res.status(404).end();
    if (req.query.download === '1') return res.download(file);
    res.sendFile(file);
  });

  // ---------------------------------------------------------- hint mate
  mountHfToken(app, ctx, wrap);
  mountHintMate(app, ctx, wrap);
  mountPasses(app, ctx, wrap);

  // ------------------------------------------------------ docs & licences
  app.get('/api/integrations', (req, res) => res.json({ integrations: integrationDocs(baseUrl(req)) }));
  app.get('/api/licenses', (_req, res) => res.json(licenseData()));

  return app;
}

/** Final error handler: turns thrown errors into JSON the UI can display. */
export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  if (err instanceof PreflightError) {
    res.status(422).json({ error: err.message, issues: err.preflight.issues } satisfies ApiError);
  } else if (err instanceof ValidationError) {
    res.status(400).json({ error: err.message } satisfies ApiError);
  } else if (err instanceof UploadError) {
    res.status(err.status).json({ error: err.message } satisfies ApiError);
  } else if ((err as { type?: string }).type === 'entity.parse.failed') {
    res.status(400).json({ error: 'The request body is not valid JSON.' } satisfies ApiError);
  } else {
    console.error(err);
    res.status(500).json({ error: 'Something went wrong on the server. Check the terminal for details.' } satisfies ApiError);
  }
}
