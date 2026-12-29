import type { Express, NextFunction, Request, Response } from 'express';
import type { AppContext } from './app';
import { ValidationError } from './errors';
import { checkToken } from './hfToken';

type Wrap = (fn: (req: Request, res: Response) => Promise<unknown> | unknown) => (req: Request, res: Response, next: NextFunction) => void;

const LOCAL = /^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/;

/** Hugging Face access token: status (masked), save (checked with Hugging Face first), remove. */
export function mountHfToken(app: Express, ctx: AppContext, wrap: Wrap): void {
  const localOnly = (req: Request) => {
    if (!LOCAL.test(req.socket.remoteAddress ?? '')) throw new ValidationError('The Hugging Face token can only be changed on the computer that runs the server.');
  };

  app.get('/api/hf-token', (_req, res) => res.json(ctx.hfToken.status()));

  app.put('/api/hf-token', wrap(async (req, res) => {
    localOnly(req);
    const token = (req.body as { token?: unknown } | undefined)?.token;
    ctx.hfToken.save(token); // shape check first; throws a plain message
    const check = await checkToken(ctx.config.get().hfEndpoint, String(token).trim());
    if (!check.ok && check.reason === 'invalid') {
      ctx.hfToken.clear();
      throw new ValidationError(check.message);
    }
    res.json({ ...ctx.hfToken.status(), verified: check.ok, user: check.ok ? check.user : undefined, note: check.ok ? undefined : check.message });
  }));

  app.delete('/api/hf-token', (req, res) => {
    localOnly(req);
    ctx.hfToken.clear();
    res.json(ctx.hfToken.status());
  });
}
