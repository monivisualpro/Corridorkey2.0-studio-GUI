import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { AppConfig } from '../shared/types';

const realEngine = path.resolve('engine/CorridorKey2.0');
const MOGE_UTILS = 'third_party/MoGe/moge/utils';
let tmp = '';
let server: http.Server;
let rawBase = '';
const served: string[] = [];

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ck-integrity-'));
  // Mock of raw.githubusercontent.com/microsoft/MoGe/main serving the real vendored files.
  server = http.createServer((req, res) => {
    const rel = (req.url ?? '').replace(/^\//, '');
    served.push(rel);
    const f = path.join(realEngine, 'third_party/MoGe', rel);
    if (rel.includes('..') || !fs.existsSync(f)) {
      res.statusCode = 404;
      return res.end('not found');
    }
    res.end(fs.readFileSync(f));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  rawBase = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.CK_MOGE_RAW_BASE = rawBase;
});
after(() => {
  server.closeAllConnections();
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const cfgFor = (engineDir: string) => ({ engineDir, pythonPath: '' }) as AppConfig;

function brokenCopy(name: string): string {
  const dir = path.join(tmp, name);
  fs.cpSync(realEngine, dir, { recursive: true });
  for (const f of ['geometry_torch', 'geometry_numpy', 'tools']) fs.rmSync(path.join(dir, MOGE_UTILS, `${f}.py`));
  return dir;
}

describe('engine file integrity', () => {
  it('the bundled engine is complete (regression: moge.utils.geometry_torch was missing)', async () => {
    const { checkEngineFiles } = await import('../server/engineCheck');
    const r = await checkEngineFiles(cfgFor(realEngine), true);
    assert.equal(r.checked, true);
    assert.deepEqual(r.problems, []);
    assert.equal(r.ok, true);
    for (const f of ['geometry_torch', 'geometry_numpy', 'tools']) {
      assert.ok(fs.existsSync(path.join(realEngine, MOGE_UTILS, `${f}.py`)), `${f}.py is shipped`);
    }
  });

  it('detects exactly the module that crashed the render', async () => {
    const { checkEngineFiles } = await import('../server/engineCheck');
    const r = await checkEngineFiles(cfgFor(brokenCopy('b1')), true);
    assert.equal(r.ok, false);
    assert.ok(r.missingFiles.includes(`${MOGE_UTILS}/geometry_torch.py`));
    assert.ok(r.problems.some((p) => p.module === 'moge.utils.geometry_torch'));
  });

  it('repairs in rounds, including a file that is only revealed after the first is restored', async () => {
    const { checkEngineFiles, repairEngineFiles } = await import('../server/engineCheck');
    const dir = brokenCopy('b2');
    const r = await repairEngineFiles(cfgFor(dir));
    assert.deepEqual(r.remaining, []);
    for (const f of ['geometry_torch', 'geometry_numpy', 'tools']) {
      assert.ok(r.restored.includes(`${MOGE_UTILS}/${f}.py`), `restored ${f}`);
    }
    assert.equal((await checkEngineFiles(cfgFor(dir), true)).ok, true);
    assert.deepEqual(fs.readFileSync(path.join(dir, MOGE_UTILS, 'tools.py')), fs.readFileSync(path.join(realEngine, MOGE_UTILS, 'tools.py')));
  });

  it('only ever fetches files inside third_party/MoGe and reports download failures clearly', async () => {
    const { repairEngineFiles } = await import('../server/engineCheck');
    const dir = path.join(tmp, 'b3');
    fs.cpSync(realEngine, dir, { recursive: true });
    fs.rmSync(path.join(dir, 'corridorkey/model.py')); // not repairable: not a MoGe file
    served.length = 0;
    const r = await repairEngineFiles(cfgFor(dir));
    assert.ok(r.remaining.includes('corridorkey/model.py'));
    assert.equal(served.length, 0, 'no network request for non-MoGe files');

    const dir2 = brokenCopy('b4');
    process.env.CK_MOGE_RAW_BASE = 'http://127.0.0.1:9';
    await assert.rejects(() => repairEngineFiles(cfgFor(dir2)), /Could not download/);
    process.env.CK_MOGE_RAW_BASE = rawBase;
  });

  it('ignores guarded optional imports and third-party packages (no false alarms)', async () => {
    const { checkEngineFiles } = await import('../server/engineCheck');
    const dir = path.join(tmp, 'b5');
    fs.mkdirSync(path.join(dir, 'corridorkey'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'corridorkey/__init__.py'), '');
    fs.writeFileSync(
      path.join(dir, 'corridorkey/a.py'),
      'import torch, numpy\nfrom scipy import signal\ntry:\n    from corridorkey import optional_thing\nexcept ImportError:\n    optional_thing = None\nfrom .b import helper\n',
    );
    fs.writeFileSync(path.join(dir, 'corridorkey/b.py'), 'def helper():\n    return 1\n');
    assert.equal((await checkEngineFiles(cfgFor(dir), true)).ok, true);
    fs.writeFileSync(path.join(dir, 'corridorkey/b.py'), 'def other():\n    return 1\n');
    const r = await checkEngineFiles(cfgFor(dir), true);
    assert.equal(r.ok, false);
    assert.equal(r.problems[0].kind, 'missing_name');
    assert.equal(r.problems[0].name, 'helper');
  });
});
