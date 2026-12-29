import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { AppConfig } from '../shared/types';
import { waitFor } from './helpers';

const BIG = Buffer.alloc(3 * 1024 * 1024, 7);
BIG[1000] = 42;
const SMALL = Buffer.from('small file content');
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

let server: http.Server;
let base = '';
let tmp = '';
const hits: { url: string; range?: string }[] = [];
const mode = { ignoreRange: false, fail500: 0, corrupt: false, slow: false };

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ck-models-'));
  process.env.CK_DATA_DIR = path.join(tmp, 'data');
  server = http.createServer((req, res) => {
    const url = req.url ?? '';
    hits.push({ url, range: req.headers.range });
    if (url.startsWith('/api/models/test/repo/tree/')) {
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify([
        { type: 'file', path: 'big.bin', size: BIG.length, lfs: { oid: mode.corrupt ? 'f'.repeat(64) : sha(BIG), size: BIG.length } },
        { type: 'file', path: 'sub/small.txt', size: SMALL.length },
        { type: 'file', path: 'skip.pth.tar', size: 5 },
        { type: 'directory', path: 'sub' },
      ]));
    }
    if (url.includes('/missing')) {
      res.statusCode = 404;
      return res.end('nope');
    }
    const body = url.endsWith('big.bin') ? BIG : url.endsWith('small.txt') ? SMALL : null;
    if (!body) {
      res.statusCode = 404;
      return res.end();
    }
    if (mode.fail500 > 0) {
      mode.fail500--;
      res.statusCode = 500;
      return res.end('boom');
    }
    const m = /bytes=(\d+)-/.exec(req.headers.range ?? '');
    let start = 0;
    if (m && !mode.ignoreRange) {
      start = Number(m[1]);
      if (start >= body.length) {
        res.statusCode = 416;
        return res.end();
      }
      res.statusCode = 206;
      res.setHeader('Content-Range', `bytes ${start}-${body.length - 1}/${body.length}`);
    }
    res.setHeader('Content-Length', body.length - start);
    const slice = body.subarray(start);
    if (!mode.slow) return res.end(slice);
    // trickle the body so tests can pause mid-transfer
    let off = 0;
    const t = setInterval(() => {
      if (res.destroyed) return clearInterval(t);
      res.write(slice.subarray(off, off + 64 * 1024));
      off += 64 * 1024;
      if (off >= slice.length) {
        clearInterval(t);
        res.end();
      }
    }, 20);
    res.on('close', () => clearInterval(t));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server.closeAllConnections();
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function setup(name: string) {
  const { ModelManager } = await import('../server/models');
  const engineDir = path.join(tmp, name);
  fs.mkdirSync(engineDir, { recursive: true });
  const cfg = { engineDir, hfEndpoint: base } as AppConfig;
  const catalog = [
    {
      id: 'multi', name: 'Multi', category: 'foundation' as const, description: '', publisher: '', license: '', commercial: 'yes' as const, commercialNote: '', licenseUrl: '', sourceUrl: '',
      destDir: 'vfms/multi', approxBytes: 1, hf: { repo: 'test/repo', revision: 'abc', ignore: /\.pth\.tar$/ }, markers: ['big.bin', 'sub/small.txt'],
    },
    {
      id: 'gone', name: 'Gone', category: 'core' as const, description: '', publisher: '', license: '', commercial: 'yes' as const, commercialNote: '', licenseUrl: '', sourceUrl: '',
      destDir: 'weights', approxBytes: 1, files: [{ rel: 'x.bin', url: `${base}/missing/x.bin` }], markers: ['x.bin'],
    },
  ];
  const mgr = new ModelManager(() => cfg, { retryBaseMs: 10, maxRetries: 3 }, catalog);
  const get = async (id: string) => (await mgr.status()).models.find((m) => m.id === id)!;
  return { mgr, cfg, engineDir, get };
}

describe('model downloader', () => {
  it('downloads a multi-file repo, skips ignored files and verifies SHA-256', async () => {
    mode.ignoreRange = mode.corrupt = mode.slow = false;
    const { mgr, engineDir, get } = await setup('e1');
    mgr.start(['multi']);
    await waitFor(async () => (await get('multi')).status === 'downloaded', 15000);
    const dir = path.join(engineDir, 'vfms/multi');
    assert.deepEqual(fs.readFileSync(path.join(dir, 'big.bin')), BIG);
    assert.equal(fs.readFileSync(path.join(dir, 'sub/small.txt'), 'utf-8'), SMALL.toString());
    assert.ok(!fs.existsSync(path.join(dir, 'skip.pth.tar')));
    assert.ok(!fs.readdirSync(dir).some((f) => f.endsWith('.part')));
    const m = await get('multi');
    assert.equal(m.verified, true);
    assert.equal(m.totalBytes, BIG.length + SMALL.length);
    assert.equal(m.sizeIsEstimate, false);
    await mgr.shutdown();
  });

  it('pauses, then resumes with an HTTP Range request instead of starting over', async () => {
    mode.slow = true;
    hits.length = 0;
    const { mgr, engineDir, get } = await setup('e2');
    mgr.start(['multi']);
    await waitFor(async () => (await get('multi')).progressBytes > 200_000, 10000);
    assert.ok(mgr.pause('multi'));
    await waitFor(async () => (await get('multi')).status === 'paused', 5000);
    const part = path.join(engineDir, 'vfms/multi/big.bin.part');
    const partial = fs.statSync(part).size;
    assert.ok(partial > 0 && partial < BIG.length);
    mode.slow = false;
    hits.length = 0;
    assert.ok(mgr.resume('multi'));
    await waitFor(async () => (await get('multi')).status === 'downloaded', 15000);
    const ranged = hits.find((h) => h.url.endsWith('big.bin'));
    assert.match(ranged?.range ?? '', /^bytes=\d+-$/);
    assert.ok(Number(/\d+/.exec(ranged!.range!)![0]) >= partial, 'resumed past the bytes already on disk');
    assert.deepEqual(fs.readFileSync(path.join(engineDir, 'vfms/multi/big.bin')), BIG);
    await mgr.shutdown();
  });

  it('restarts cleanly when the server ignores Range', async () => {
    mode.slow = true;
    const { mgr, engineDir, get } = await setup('e3');
    mgr.start(['multi']);
    await waitFor(async () => (await get('multi')).progressBytes > 150_000, 10000);
    mgr.pause('multi');
    await waitFor(async () => (await get('multi')).status === 'paused', 5000);
    mode.slow = false;
    mode.ignoreRange = true;
    mgr.resume('multi');
    await waitFor(async () => (await get('multi')).status === 'downloaded', 15000);
    assert.deepEqual(fs.readFileSync(path.join(engineDir, 'vfms/multi/big.bin')), BIG);
    mode.ignoreRange = false;
    await mgr.shutdown();
  });

  it('retries transient server errors', async () => {
    mode.fail500 = 2;
    const { mgr, get } = await setup('e4');
    mgr.start(['multi']);
    await waitFor(async () => (await get('multi')).status === 'downloaded', 15000);
    await mgr.shutdown();
  });

  it('deletes a corrupt file and reports a checksum error', async () => {
    mode.corrupt = true;
    const { mgr, engineDir, get } = await setup('e5');
    mgr.start(['multi']);
    const m = await waitFor(async () => {
      const x = await get('multi');
      return x.status === 'error' ? x : false;
    }, 15000);
    assert.match(m.error ?? '', /Checksum mismatch/);
    assert.ok(!fs.existsSync(path.join(engineDir, 'vfms/multi/big.bin')));
    mode.corrupt = false;
    await mgr.shutdown();
  });

  it('fails fast with a clear message on HTTP 404', async () => {
    hits.length = 0;
    const { mgr, get } = await setup('e6');
    mgr.start(['gone']);
    const m = await waitFor(async () => {
      const x = await get('gone');
      return x.status === 'error' ? x : false;
    }, 10000);
    assert.match(m.error ?? '', /not found/i);
    assert.equal(hits.filter((h) => h.url.includes('/missing')).length, 1, 'no pointless retries');
    await mgr.shutdown();
  });

  it('cancel removes partial files', async () => {
    mode.slow = true;
    const { mgr, engineDir, get } = await setup('e7');
    mgr.start(['multi']);
    await waitFor(async () => (await get('multi')).progressBytes > 100_000, 10000);
    mgr.cancel('multi');
    await waitFor(async () => (await get('multi')).status === 'not_downloaded', 5000);
    assert.ok(!fs.existsSync(path.join(engineDir, 'vfms/multi/big.bin.part')));
    mode.slow = false;
    await mgr.shutdown();
  });

  it('verify detects later corruption; relocate moves files and leaves a working link', async () => {
    const { mgr, engineDir, get } = await setup('e8');
    mgr.start(['multi']);
    await waitFor(async () => (await get('multi')).status === 'downloaded', 15000);
    assert.equal((await mgr.verify('multi')).ok, true);

    const target = path.join(tmp, 'bigdrive');
    const r = await mgr.relocate(target);
    assert.ok(r.moved.includes('vfms'));
    assert.ok(fs.lstatSync(path.join(engineDir, 'vfms')).isSymbolicLink());
    assert.ok(fs.existsSync(path.join(target, 'vfms/multi/big.bin')));
    assert.equal((await get('multi')).status, 'downloaded', 'engine path still resolves through the link');
    const st = await mgr.status();
    assert.equal(st.paths.vfmsIsLink, true);

    // corrupt one byte at the same size -> sha mismatch
    const f = path.join(target, 'vfms/multi/big.bin');
    const b = fs.readFileSync(f);
    b[5] ^= 0xff;
    fs.writeFileSync(f, b);
    const v = await mgr.verify('multi');
    assert.equal(v.ok, false);
    assert.match(v.problems[0], /SHA-256/);

    // and back home again
    await mgr.relocate(engineDir);
    assert.ok(!fs.lstatSync(path.join(engineDir, 'vfms')).isSymbolicLink());
    assert.ok(fs.existsSync(path.join(engineDir, 'vfms/multi/big.bin')));
    await mgr.shutdown();
  });

  it('refuses unsafe relocation targets', async () => {
    const { mgr, engineDir } = await setup('e9');
    await assert.rejects(() => mgr.relocate('relative/path'), /full path/);
    fs.mkdirSync(path.join(engineDir, 'weights'), { recursive: true });
    await assert.rejects(() => mgr.relocate(path.join(engineDir, 'weights', 'inner')), /inside/);
    await mgr.shutdown();
  });
});

describe('verify files that were not downloaded by the app', () => {
  it('fetches published checksums for a hand-placed install and promotes it', async () => {
    mode.corrupt = false;
    const { mgr, engineDir, get } = await setup('v1');
    const dir = path.join(engineDir, 'vfms/multi');
    fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'big.bin'), BIG);
    fs.writeFileSync(path.join(dir, 'sub/small.txt'), SMALL);
    assert.equal((await get('multi')).verified, null);
    const r = await mgr.verify('multi');
    assert.equal(r.ok, true);
    assert.equal(r.checked, 1);
    assert.equal((await get('multi')).verified, true, 'badge is remembered');
    await mgr.shutdown();
  });

  it('detects a corrupt hand-placed file', async () => {
    const { mgr, engineDir } = await setup('v2');
    const dir = path.join(engineDir, 'vfms/multi');
    fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });
    const bad = Buffer.from(BIG);
    bad[10] ^= 1;
    fs.writeFileSync(path.join(dir, 'big.bin'), bad);
    fs.writeFileSync(path.join(dir, 'sub/small.txt'), SMALL);
    const r = await mgr.verify('multi');
    assert.equal(r.ok, false);
    assert.match(r.problems[0], /SHA-256/);
    await mgr.shutdown();
  });

  it('explains clearly when the host cannot be reached, instead of "no checksum on record"', async () => {
    const { ModelManager } = await import('../server/models');
    const engineDir = path.join(tmp, 'v3');
    fs.mkdirSync(path.join(engineDir, 'vfms/multi'), { recursive: true });
    fs.writeFileSync(path.join(engineDir, 'vfms/multi/big.bin'), BIG);
    const cfg = { engineDir, hfEndpoint: 'http://127.0.0.1:9' } as AppConfig;
    const entry = { id: 'solo', name: 'Solo', category: 'core' as const, description: '', publisher: '', license: '', commercial: 'yes' as const, commercialNote: '', licenseUrl: '', sourceUrl: '', destDir: 'vfms/multi', approxBytes: 1, hf: { repo: 'test/repo', revision: 'abc', only: ['big.bin'] }, markers: ['big.bin'] };
    const mgr = new ModelManager(() => cfg, {}, [entry]);
    await assert.rejects(() => mgr.verify('solo'), /Could not fetch the published checksums/);
    await mgr.shutdown();
  });

  it('reports size-only verification honestly for files without a published checksum', async () => {
    const { ModelManager } = await import('../server/models');
    const engineDir = path.join(tmp, 'v4');
    fs.mkdirSync(path.join(engineDir, 'weights'), { recursive: true });
    fs.writeFileSync(path.join(engineDir, 'weights/small.txt'), SMALL);
    const cfg = { engineDir, hfEndpoint: base } as AppConfig;
    const entry = { id: 'tiny', name: 'Tiny', category: 'core' as const, description: '', publisher: '', license: '', commercial: 'yes' as const, commercialNote: '', licenseUrl: '', sourceUrl: '', destDir: 'weights', approxBytes: 1, hf: { repo: 'test/repo', revision: 'abc', only: ['sub/small.txt'] }, markers: ['small.txt'] };
    fs.mkdirSync(path.join(engineDir, 'weights/sub'), { recursive: true });
    fs.writeFileSync(path.join(engineDir, 'weights/sub/small.txt'), SMALL);
    const mgr = new ModelManager(() => cfg, {}, [entry]);
    const r = await mgr.verify('tiny');
    assert.equal(r.ok, true);
    assert.equal(r.checked, 0);
    assert.match(r.note ?? '', /does not publish a checksum/);
    await mgr.shutdown();
  });
});

