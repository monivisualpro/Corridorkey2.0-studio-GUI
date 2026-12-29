import { spawn } from 'node:child_process';
import type { Express, NextFunction, Request, Response } from 'express';
import type { AppContext } from './app';
import { UploadError } from './clips';
import { ensureDir, isWindows } from './env';
import { ValidationError } from './errors';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Wrap = (fn: (req: Request, res: Response) => Promise<unknown> | unknown) => (req: Request, res: Response, next: NextFunction) => void;

export function mountPasses(app: Express, ctx: AppContext, wrap: Wrap): void {
  const must = (id: string) => {
    if (!UUID.test(id)) throw new UploadError(404, 'Pass run not found.');
    const run = ctx.passes.get(id);
    if (!run) throw new UploadError(404, 'Pass run not found.');
    return run;
  };

  app.get('/api/passes', (req, res) =>
    res.json({ runs: ctx.passes.list(40, typeof req.query.project === 'string' ? req.query.project : undefined, typeof req.query.clip === 'string' ? req.query.clip : undefined) }),
  );
  app.get('/api/passes/:id', (req, res) => res.json({ run: must(req.params.id) }));
  app.post('/api/passes', wrap(async (req, res) => {
    const body = (req.body ?? {}) as { clipId?: string; params?: unknown; name?: string };
    if (!body.clipId) throw new ValidationError('clipId is required.');
    res.status(201).json({ run: await ctx.passes.enqueue(body.clipId, body.params, body.name) });
  }));
  app.post('/api/passes/:id/cancel', (req, res) => {
    must(req.params.id);
    if (!ctx.passes.cancel(req.params.id)) throw new ValidationError('That pass run is not running or queued.');
    res.json({ ok: true });
  });
  app.delete('/api/passes/:id', (req, res) => {
    must(req.params.id);
    ctx.passes.remove(req.params.id, req.query.deleteFiles === '1');
    res.json({ ok: true });
  });
  app.post('/api/passes/:id/reveal', (req, res) => {
    const run = must(req.params.id);
    const remote = req.socket.remoteAddress ?? '';
    if (!/^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/.test(remote)) throw new ValidationError('Opening folders is only possible on the computer that runs the server.');
    ensureDir(run.outputDir);
    const [cmd, args] = isWindows ? ['explorer', [run.outputDir]] : process.platform === 'darwin' ? ['open', [run.outputDir]] : ['xdg-open', [run.outputDir]];
    try {
      const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
      child.on('error', () => undefined);
      child.unref();
    } catch {
      /* the path is still shown in the UI */
    }
    res.json({ ok: true, path: run.outputDir });
  });

  app.get('/media/passes/:id/preview/:name', (req, res) => {
    const m = /^(depth|normal|ao|flat|specular|roughness|metallic)\.mp4$/.exec(req.params.name);
    if (!UUID.test(req.params.id) || !m) return res.status(404).end();
    const f = ctx.passes.previewFile(req.params.id, m[1]);
    if (!f) return res.status(404).end();
    res.sendFile(f);
  });
  app.get('/media/passes/:id/manifest.json', (req, res) => {
    if (!UUID.test(req.params.id)) return res.status(404).end();
    const f = ctx.passes.manifestFile(req.params.id);
    if (!f) return res.status(404).end();
    if (req.query.download === '1') return res.download(f, 'passes-manifest.json');
    res.type('application/json').sendFile(f);
  });
}
