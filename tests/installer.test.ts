import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { allowedUrl, Installer } from '../server/installer';

const body = 'installer';
const asset = { url: 'https://github.com/o/r/Setup.exe', fileName: 'Setup.exe', sizeBytes: 9, sha256: createHash('sha256').update(body).digest('hex') };
const make = (fetchFn: () => Promise<Response>, extra = {}) => new Installer({ platform: 'win32', env: {}, dir: fs.mkdtempSync(path.join(os.tmpdir(), 'upd-')), fetchFn: fetchFn as typeof fetch, sleep: async () => {}, ...extra });
const ok = async () => new Response(body);

test('host allow-list, also after a redirect', async () => {
  for (const u of ['https://evil.com/a', 'http://github.com/a', 'https://github.com.evil.com/a']) assert.equal(allowedUrl(u), false, u);
  const i = make(async () => new Response(null, { status: 302, headers: { location: 'https://evil.com/x.exe' } }));
  await i.download(asset, '0.0.1');
  assert.match(i.state.error!, /redirected/);
});
test('SHA-256 mismatch', async () => {
  const i = make(async () => new Response('tampered'));
  await i.download(asset, '0.0.1');
  assert.match(i.state.error!, /SHA-256/);
});
test('retries with backoff, then succeeds', async () => {
  const waits: number[] = [];
  let n = 0;
  const i = make(async () => { if (n++ < 2) throw new TypeError('down'); return ok(); }, { sleep: async (ms: number) => { waits.push(ms); } });
  await i.download(asset, '0.0.1');
  assert.deepEqual([i.state.state, waits], ['ready', [5000, 20000]]);
});
test('one download at a time; cancel is remembered', async () => {
  let n = 0;
  const i = make(async () => { n++; await new Promise((r) => setTimeout(r, 30)); return ok(); });
  const first = i.download(asset, '0.0.1');
  await i.download(asset, '0.0.1');
  i.cancel();
  await first;
  await i.download(asset, '0.0.1', true);
  assert.ok(n <= 1);
  assert.equal(i.state.state, 'idle');
});
test('Later, busy refusal, install and re-hash', async () => {
  const calls: string[] = [];
  const desktop = () => ({ open: async () => { calls.push('open'); return ''; }, quit: () => calls.push('quit'), show() {}, relaunch() {} });
  const i = make(ok, { desktop });
  await i.download(asset, '0.0.1');
  i.later();
  assert.equal(i.state.later, true);
  assert.deepEqual(calls, []);
  await assert.rejects(i.install(true), /render/);
  await i.install(false);
  assert.deepEqual(calls, ['open', 'quit']);
  const j = make(ok, { desktop });
  await j.download(asset, '0.0.1');
  fs.writeFileSync((j as any).file, 'changed');
  await assert.rejects(j.install(false), /changed/);
});
