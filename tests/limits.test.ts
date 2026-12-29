import assert from 'node:assert/strict';
import { after, before, it } from 'node:test';
import { boot, uploadClip, json, type Booted } from './helpers';

let s: Booted;
before(async () => {
  process.env.CK_MAX_UPLOAD_GB = '0.000001'; // ~1 KB
  s = await boot();
});
after(async () => s.close());

it('rejects uploads over the size limit and leaves no files behind', async () => {
  const r = await uploadClip(s.base, s.clipPath);
  assert.equal(r.status, 413);
  assert.match((await json(r)).error, /upload limit/);
  assert.equal((await json(await fetch(s.base + '/api/clips'))).clips.length, 0);
});
