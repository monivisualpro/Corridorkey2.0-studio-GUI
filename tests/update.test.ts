import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkForUpdate, compareVersions, isSafeHttps, parseManifest, selectAsset, Updater, SOURCES } from '../server/update';

const sha = (c: string) => c.repeat(64);
const asset = (c = 'a', arch = 'x64') => ({ url: 'https://github.com/o/r/a.exe', sha256: sha(c), arch });
const man = (version: string, c = 'a', extra = {}) => JSON.stringify({ schemaVersion: 1, softwareId: 'corridorkey-studio', version, platforms: { windows: asset(c) }, ...extra });
const check = (primary: string | null, live: string | null, current = '0.0.0') =>
  checkForUpdate(current, { platform: 'win32', arch: 'x64', fetchFn: (async (u: string) => {
    const body = u === SOURCES[0] ? primary : live;
    if (body === null) throw new TypeError('fetch failed');
    return new Response(body);
  }) as typeof fetch });

test('version order', () => {
  const order = ['0.0.0', '0.0.1-alpha', '0.0.1-alpha.2', '0.0.1-alpha.10', '0.0.1', '0.1.0'];
  order.slice(1).forEach((v, i) => assert.equal(compareVersions(v, order[i]), 1, v));
});
test('manifest validation, HTML stripping and unsafe URLs', () => {
  assert.throws(() => parseManifest(man('1.0.0', 'a', { softwareId: 'other' }), 'win32', 'x64'));
  assert.throws(() => parseManifest('<html>', 'win32', 'x64'));
  assert.equal(parseManifest(man('1.0.0', 'a', { notes: ['<b>Hi</b>'] }), 'win32', 'x64').notes, 'Hi');
  for (const u of ['http://a.com', 'https://u:p@a.com', 'https://127.0.0.1/x']) assert.equal(isSafeHttps(u), false, u);
});
test('asset choice', () => {
  const entry = { variants: { arm64: asset('b', 'arm64'), universal: asset('c') } };
  assert.equal(selectAsset(entry, 'arm64')?.sha256, sha('b'));
  assert.equal(selectAsset(entry, 'x64')?.sha256, sha('c'));
  assert.equal(selectAsset(asset('a', 'arm64'), 'x64'), null);
});
test('highest wins, tie keeps primary, one failure ignored', async () => {
  assert.equal((await check(man('0.0.1'), man('0.0.2'))).latest, '0.0.2');
  assert.equal((await check(man('0.0.1'), man('0.0.1'))).source, 'primary');
  assert.equal((await check(null, man('0.0.1'))).status, 'available');
  assert.equal((await check(null, null)).status, 'error');
});
test('conflict, withdrawn and no downgrade', async () => {
  const c = await check(man('0.0.1', 'a'), man('0.0.1', 'b'));
  assert.deepEqual([c.status, c.asset], ['conflict', null]);
  assert.equal((await check('{"version":"0.0.0"}', '{"version":"0.0.0"}', '0.0.3')).status, 'current');
  assert.equal((await check(man('0.0.1'), null, '0.0.5')).status, 'current');
});
test('only one check runs at a time', async () => {
  let n = 0;
  const u = new Updater('0.0.0', async (current) => { n++; return { status: 'current', current }; });
  await Promise.all([u.check(), u.check()]);
  assert.equal(n, 1);
});
