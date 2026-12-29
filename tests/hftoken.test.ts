import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { AppConfig } from '../shared/types';
import { boot, json, waitFor, type Booted } from './helpers';

// Server modules read the data folder when they are first loaded, so they are loaded after it is set (see before()).
type HfMod = typeof import('../server/hfToken');
let HfTokenStore: HfMod['HfTokenStore'];
let checkToken: HfMod['checkToken'];
let maskToken: HfMod['maskToken'];
let CATALOG: (typeof import('../server/models'))['CATALOG'];
let needsAcceptance: (typeof import('../server/models'))['needsAcceptance'];

const GOOD = 'hf_AbCdEfGhIjKlMnOpQrStUvWxYz012345';
const OTHER = 'hf_ZzYyXxWwVvUuTtSsRrQqPpOoNn987654';
const FILE = Buffer.from('gated weights');

let tmp = '';
let host: http.Server;
let base = '';
const seen: { url: string; auth?: string }[] = [];

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ck-hf-'));
  process.env.CK_DATA_DIR = path.join(tmp, 'data');
  ({ HfTokenStore, checkToken, maskToken } = await import('../server/hfToken'));
  ({ CATALOG, needsAcceptance } = await import('../server/models'));
  host = http.createServer((req, res) => {
    const url = req.url ?? '';
    seen.push({ url, auth: req.headers.authorization });
    if (url === '/api/whoami-v2') {
      if (req.headers.authorization === `Bearer ${GOOD}`) return void res.setHeader('Content-Type', 'application/json').end(JSON.stringify({ name: 'someone' }));
      res.statusCode = 401;
      return void res.end('{}');
    }
    // a gated repository: every request needs the right token
    if (url.includes('gated/model')) {
      if (req.headers.authorization !== `Bearer ${GOOD}`) {
        res.statusCode = req.headers.authorization ? 403 : 401;
        return void res.end('gated');
      }
      if (url.startsWith('/api/models/gated/model/tree/')) return void res.setHeader('Content-Type', 'application/json').end(JSON.stringify([{ type: 'file', path: 'weights.bin', size: FILE.length }]));
      return void res.end(FILE);
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((r) => host.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(host.address() as AddressInfo).port}`;
});
after(async () => {
  await new Promise((r) => host.close(r));
});

describe('hugging face token store', () => {
  it('saves, masks and clears the token, and keeps the file private', () => {
    const file = path.join(tmp, 'tok', 'hf-token');
    const store = new HfTokenStore(file);
    delete process.env.HF_TOKEN;
    assert.deepEqual(store.status(), { set: false });
    store.save(`  ${GOOD}\n`);
    assert.equal(store.get()?.token, GOOD);
    assert.deepEqual(store.status(), { set: true, source: 'saved', masked: maskToken(GOOD) });
    assert.ok(!JSON.stringify(store.status()).includes(GOOD.slice(6, -6)), 'only the ends are shown');
    if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600, 'only the owner can read it');
    store.clear();
    assert.equal(store.get(), null);
  });

  it('rejects things that are not tokens, with a plain message', () => {
    const store = new HfTokenStore(path.join(tmp, 'tok2', 'hf-token'));
    assert.throws(() => store.save(''), /Paste your Hugging Face token/);
    assert.throws(() => store.save('password123'), /start with "hf_"/);
    assert.throws(() => store.save('hf_short'), /start with "hf_"/);
    assert.throws(() => store.save('hf_has spaces in it 12345678901234'), /start with "hf_"/);
    assert.equal(store.get(), null);
  });

  it('falls back to HF_TOKEN from the environment, and a saved token wins', () => {
    const store = new HfTokenStore(path.join(tmp, 'tok3', 'hf-token'));
    process.env.HF_TOKEN = OTHER;
    try {
      assert.deepEqual(store.get(), { token: OTHER, source: 'environment' });
      store.save(GOOD);
      assert.deepEqual(store.get(), { token: GOOD, source: 'saved' });
    } finally {
      delete process.env.HF_TOKEN;
    }
  });

  it('asks Hugging Face who the token belongs to', async () => {
    assert.deepEqual(await checkToken(base, GOOD), { ok: true, user: 'someone' });
    const bad = await checkToken(base, OTHER);
    assert.equal(bad.ok, false);
    if (!bad.ok) { assert.equal(bad.reason, 'invalid'); assert.match(bad.message, /did not accept/); }
    const down = await checkToken('http://127.0.0.1:9', GOOD, 2000);
    assert.equal(down.ok, false);
    if (!down.ok) assert.equal(down.reason, 'unreachable');
  });
});

describe('downloads of gated models', () => {
  const entry = (extra: object = {}) => ({ id: 'gated', name: 'Gated', category: 'optional' as const, description: '', publisher: '', license: 'Apache-2.0', commercial: 'yes' as const, commercialNote: '', licenseUrl: '', sourceUrl: '', destDir: 'vfms/gated', approxBytes: FILE.length, hf: { repo: 'gated/model', revision: 'main' }, markers: ['weights.bin'], ...extra });
  const run = async (token: string | null, engine: string, cfgExtra: Partial<AppConfig> = {}) => {
    const { ModelManager } = await import('../server/models');
    const cfg = { engineDir: engine, hfEndpoint: base, ...cfgExtra } as AppConfig;
    const mgr = new ModelManager(() => cfg, {}, [entry()], () => token);
    mgr.start(['gated']);
    const task = await waitFor(async () => {
      const st = (await mgr.status()).models[0];
      return st.status === 'downloaded' || st.status === 'error' ? st : false;
    }, 20000);
    await mgr.shutdown();
    return task;
  };

  it('without a token, says what to do', async () => {
    const t = await run(null, path.join(tmp, 'e1'));
    assert.equal(t.status, 'error');
    assert.match(t.error ?? '', /asks for a login/);
    assert.match(t.error ?? '', /Hugging Face access/);
    assert.match(t.error ?? '', /accept the model's licence/);
  });

  it('with a token the host refuses, explains licence acceptance and read access', async () => {
    const t = await run(OTHER, path.join(tmp, 'e2'));
    assert.equal(t.status, 'error');
    assert.match(t.error ?? '', /even with your token/);
    assert.match(t.error ?? '', /accept its licence or request access/);
  });

  it('with the right token the gated model downloads', async () => {
    const eng = path.join(tmp, 'e3');
    const t = await run(GOOD, eng);
    assert.equal(t.status, 'downloaded', t.error);
    assert.equal(fs.readFileSync(path.join(eng, 'vfms/gated/weights.bin')).toString(), 'gated weights');
  });

  it('sends the token only to the Hugging Face address, never to another host', async () => {
    // the app is pointed at a different address than the one a model file lives at: no header must go to it
    const { ModelManager } = await import('../server/models');
    const other = http.createServer((req, res) => { seen.push({ url: `other${req.url}`, auth: req.headers.authorization }); res.end(FILE); });
    await new Promise<void>((r) => other.listen(0, '127.0.0.1', r));
    const otherBase = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
    const eng = path.join(tmp, 'e4');
    const e = { ...entry({ id: 'plain', destDir: 'vfms/plain', hf: undefined, files: [{ rel: 'weights.bin', url: `${otherBase}/weights.bin` }] }) };
    const mgr = new ModelManager(() => ({ engineDir: eng, hfEndpoint: base }) as AppConfig, {}, [e as never], () => GOOD);
    mgr.start(['plain']);
    await waitFor(async () => (await mgr.status()).models[0].status === 'downloaded', 20000);
    await mgr.shutdown();
    await new Promise((r) => other.close(r));
    const toOther = seen.filter((h) => h.url.startsWith('other'));
    assert.ok(toOther.length > 0 && toOther.every((h) => h.auth === undefined), 'no token went to the other host');
  });
});

describe('hugging face token API', () => {
  let s: Booted;
  before(async () => { s = await boot(); });
  after(async () => {
    await fetch(`${s.base}/api/hf-token`, { method: 'DELETE' });
    await s.close();
  });
  const put = (token: unknown) => fetch(`${s.base}/api/hf-token`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });

  it('status is masked, a wrong shape is refused, and nothing leaks', async () => {
    delete process.env.HF_TOKEN;
    assert.deepEqual(await json(await fetch(`${s.base}/api/hf-token`)), { set: false });
    const bad = await put('not-a-token');
    assert.equal(bad.status, 400);
    assert.match((await json(bad)).error, /start with "hf_"/);
  });

  it('an unreachable host saves the token and says it could not be checked; removing works', async () => {
    // the test server's Hugging Face address is not reachable, so the check cannot finish
    s.ctx.config.update({ hfEndpoint: 'http://127.0.0.1:9' } as never);
    const r = await put(GOOD);
    const body = await json(r);
    assert.equal(r.status, 200, JSON.stringify(body));
    assert.equal(body.set, true);
    assert.equal(body.verified, false);
    assert.match(body.note, /could not be checked/);
    assert.ok(!JSON.stringify(body).includes(GOOD), 'the token is never sent back');
    const st = await json(await fetch(`${s.base}/api/hf-token`));
    assert.equal(st.masked, maskToken(GOOD));
    const del = await json(await fetch(`${s.base}/api/hf-token`, { method: 'DELETE' }));
    assert.deepEqual(del, { set: false });
  });

  it('a token Hugging Face refuses is not kept', async () => {
    s.ctx.config.update({ hfEndpoint: base } as never);
    const r = await put(OTHER);
    assert.equal(r.status, 400);
    assert.match((await json(r)).error, /did not accept/);
    assert.deepEqual(await json(await fetch(`${s.base}/api/hf-token`)), { set: false });
    const ok = await json(await put(GOOD));
    assert.equal(ok.verified, true);
    assert.equal(ok.user, 'someone');
  });
});

describe('model licences and acknowledgement', () => {
  it('every model states its commercial status truthfully', () => {
    for (const e of CATALOG) { assert.ok(['yes', 'terms', 'no'].includes(e.commercial), e.id); assert.ok(e.commercialNote.length > 10, e.id); }
    const byId = (id: string) => CATALOG.find((e) => e.id === id)!;
    for (const id of ['sam2_small', 'da3_metric_large', 'da2_small', 'moge']) assert.equal(byId(id).commercial, 'yes', id);
    for (const id of ['sam2_small', 'da3_metric_large', 'da2_small']) assert.match(byId(id).license, /^Apache-2\.0/, id);
    for (const id of ['da2_base', 'da2_large']) { assert.equal(byId(id).commercial, 'no', id); assert.match(byId(id).license, /CC BY-NC/, id); }
    for (const id of ['marigold_iid_lighting', 'marigold_iid_appearance']) { assert.equal(byId(id).commercial, 'terms', id); assert.match(byId(id).license, /RAIL/, id); }
    const keying = CATALOG.filter((e) => e.category === 'core' || e.id === 'foundation_stats');
    assert.ok(keying.every((e) => e.commercial === 'terms'), "CorridorKey allows commercial projects under its own terms");
  });

  it('licences that are not plain permissive need confirmation; permissive ones do not', () => {
    const optional = CATALOG.filter((e) => e.category === 'optional');
    assert.equal(optional.length, 7);
    for (const e of optional) assert.equal(needsAcceptance(e), e.commercial !== 'yes', e.id);
    assert.equal(needsAcceptance(CATALOG.find((e) => e.id === 'sam2_small')!), false);
    assert.equal(needsAcceptance(CATALOG.find((e) => e.id === 'da2_large')!), true);
    assert.equal(needsAcceptance(CATALOG.find((e) => e.id === 'marigold_iid_lighting')!), true);
    assert.equal(needsAcceptance(CATALOG.find((e) => e.id === 'corridorkey_v2')!), false, 'required models are not gated by this (they are the app itself)');
  });

  describe('API', () => {
    let s: Booted;
    before(async () => { s = await boot(); });
    after(async () => s.close());
    const send = (url: string, method: string, body?: unknown) => fetch(s.base + url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });

    it('the models list says what needs confirming and what was confirmed', async () => {
      const list = (await json(await send('/api/models', 'GET'))).models as { id: string; needsAcceptance: boolean; licenceAccepted: boolean }[];
      const get = (id: string) => list.find((m) => m.id === id)!;
      assert.equal(get('da2_base').needsAcceptance, true); assert.equal(get('da2_base').licenceAccepted, false);
      assert.equal(get('sam2_small').needsAcceptance, false); assert.equal(get('sam2_small').licenceAccepted, true);
    });

    it('a non-commercial or restricted model will not download until the licence is confirmed', async () => {
      const refused = await send('/api/models/download', 'POST', { modelId: 'da2_base' });
      assert.equal(refused.status, 400);
      assert.match((await json(refused)).error, /non-commercial licence.*tick "I have read the licence"/);
      assert.equal((await send('/api/models/download', 'POST', { modelId: 'marigold_iid_lighting' })).status, 400);
      assert.equal((await send('/api/models/nope/licence', 'PUT', { accepted: true })).status, 400);
      const ok = await json(await send('/api/models/da2_base/licence', 'PUT', { accepted: true }));
      assert.equal(ok.licenceAccepted, true);
      const list = (await json(await send('/api/models', 'GET'))).models as { id: string; licenceAccepted: boolean }[];
      assert.equal(list.find((m) => m.id === 'da2_base')!.licenceAccepted, true);
      const started = await send('/api/models/download', 'POST', { modelId: 'da2_base' });
      assert.equal(started.status, 200, JSON.stringify(await started.json().catch(() => ({}))));
      await send('/api/models/cancel', 'POST', { modelId: 'da2_base' });
      // withdrawing the confirmation closes the door again
      await send('/api/models/da2_base/licence', 'PUT', { accepted: false });
      assert.equal((await send('/api/models/download', 'POST', { modelId: 'da2_base' })).status, 400);
    });

    it('a permissive optional model downloads without any confirmation', async () => {
      const r = await send('/api/models/download', 'POST', { modelId: 'sam2_small' });
      assert.equal(r.status, 200);
      await send('/api/models/cancel', 'POST', { modelId: 'sam2_small' });
    });
  });
});
