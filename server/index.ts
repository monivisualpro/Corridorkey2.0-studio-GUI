import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createApp, createContext, errorHandler } from './app';
import { APP_ROOT, HOST, PORT } from './env';

async function main(): Promise<void> {
  const ctx = createContext();
  const app = createApp(ctx);
  ctx.updates.updater.start();
  const isProd = process.env.NODE_ENV === 'production' || process.env.ELECTRON_RUN === '1';

  if (isProd) {
    const distDir = [path.join(APP_ROOT, 'dist'), path.join(APP_ROOT, 'app', 'dist')].find((d) => fs.existsSync(d)) ?? path.join(APP_ROOT, 'dist');
    app.use(
      '/api',
      (_req, res) => res.status(404).json({ error: 'Unknown API route.' }),
    );
    app.use(express.static(distDir, { index: false, maxAge: '1h' }));
    app.get('*', (_req, res) => {
      const index = path.join(distDir, 'index.html');
      if (fs.existsSync(index)) {
        res.setHeader(
          'Content-Security-Policy',
          "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'",
        );
        res.sendFile(index);
      } else {
        res.status(404).send('The interface has not been built yet. Run "npm run build".');
      }
    });
  } else {
    const { createServer } = await import('vite');
    const vite = await createServer({ server: { middlewareMode: true }, appType: 'spa' });
    app.use('/api', (_req, res) => res.status(404).json({ error: 'Unknown API route.' }));
    app.use(vite.middlewares);
  }
  app.use(errorHandler);

  const server = app.listen(PORT, HOST, () => {
    console.log(`Corridorkey2.0 studio-GUI is running at http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
    if (HOST !== '127.0.0.1' && HOST !== 'localhost' && HOST !== '::1') {
      console.warn('WARNING: the server is reachable from other computers. It can start renders and write files, so only do this on a trusted network.');
    }
  });
  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`Port ${PORT} is already in use. Close the other program or start with PORT=<another number>.`);
    } else {
      console.error(err);
    }
    process.exit(1);
  });
  // Uploads of large clips can take a long time.
  server.requestTimeout = 0;
  server.headersTimeout = 60_000;

  const stop = async () => {
    await Promise.allSettled([ctx.jobs.shutdown(), ctx.passes.shutdown(), ctx.models.shutdown()]);
    ctx.setup.cancel();
    server.close();
    setTimeout(() => process.exit(0), 300).unref();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

void main();
