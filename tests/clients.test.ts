import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { boot, json, waitFor, type Booted } from './helpers';

let s: Booted;
before(async () => {
  process.env.CK_SETUP_DRY_RUN = '1';
  s = await boot();
});
after(async () => s.close());

const py = (args: string[]) =>
  new Promise<{ status: number | null; out: string; err: string }>((resolve) => {
    import('node:child_process').then(({ spawn }) => {
      const c = spawn('python3', args, { cwd: path.resolve('scripts') });
      let out = '';
      let err = '';
      c.stdout.on('data', (d) => (out += d));
      c.stderr.on('data', (d) => (err += d));
      c.on('close', (status) => resolve({ status, out, err }));
    });
  });

describe('python client', () => {
  it('uploads, keys and downloads results', async () => {
    const out = path.join(path.dirname(s.clipPath), 'keyed');
    const r = await py(['ck_client.py', s.clipPath, '--server', s.base, '--out', out, '--outputs', 'alpha', 'cutout', '--despill', '0.6']);
    assert.equal(r.status, 0, r.err);
    const files = fs.readdirSync(out);
    assert.ok(files.includes('shot_alpha.mp4'), files.join());
    assert.ok(files.includes('shot_cutout.mov'));
    assert.ok(fs.statSync(path.join(out, 'shot_alpha.mp4')).size > 500);
  });

  it('shows the server error when the engine is not ready', async () => {
    const f = path.join(s.engineDir, 'weights/corridorkey_v2.safetensors');
    const keep = fs.readFileSync(f);
    fs.rmSync(f);
    const r = await py(['ck_client.py', s.clipPath, '--server', s.base, '--out', '/tmp/ck-x']);
    fs.writeFileSync(f, keep);
    assert.equal(r.status, 1);
    assert.match(r.err, /Model files are missing/);
  });

  it('reports an unreachable server clearly', async () => {
    const r = await py(['ck_client.py', s.clipPath, '--server', 'http://127.0.0.1:9']);
    assert.equal(r.status, 1);
    assert.match(r.err, /Cannot reach the server/);
  });
});

describe('python client: sequences and matte tools', () => {
  it('imports a folder of frames, renders it and downloads refined-ready outputs', async () => {
    const dir = path.join(path.dirname(s.clipPath), 'plate');
    fs.mkdirSync(dir, { recursive: true });
    spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=320x180:r=25:d=0.2', path.join(dir, 'plate.%d.png')]);
    const out = path.join(path.dirname(s.clipPath), 'keyed-seq');
    const r = await py(['ck_client.py', dir, '--server', s.base, '--out', out, '--fps', '25', '--outputs', 'alpha', 'cutout', '--auto-refine', '{"shrink":4}']);
    assert.equal(r.status, 0, r.err);
    const files = fs.readdirSync(out);
    assert.ok(files.includes('plate_alpha.mp4'), files.join());
    const clips = (await json(await fetch(s.base + '/api/clips'))).clips;
    const seq = clips.find((c: { name: string }) => c.name === 'plate');
    assert.equal(seq.kind, 'sequence');
    assert.equal(seq.frames, 5, 'natural sort: plate.1 ... plate.5 stay in order');
    const jobs = (await json(await fetch(s.base + '/api/jobs'))).jobs;
    assert.equal(jobs.find((j: { clipName: string }) => j.clipName === 'plate').refine.status, 'completed');
  });
  it('--start and --end render only those frames (1-based like the interface)', async () => {
    const out = path.join(path.dirname(s.clipPath), 'keyed-range');
    const r = await py(['ck_client.py', s.clipPath, '--server', s.base, '--out', out, '--start', '11', '--end', '30', '--outputs', 'alpha']);
    assert.equal(r.status, 0, r.err);
    const jobs = (await json(await fetch(s.base + '/api/jobs'))).jobs;
    const job = jobs.find((j: { params: { rangeStart?: number } }) => j.params.rangeStart === 10);
    assert.ok(job, 'a job with range 10..29 exists');
    assert.equal(job.params.rangeEnd, 29);
    assert.equal(job.totalFrames, 20);
    assert.equal(job.startFrame, 10);
  });
  it('--project puts the clip into that project', async () => {
    const proj = (await json(await fetch(s.base + '/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'From script' }) }))).project;
    const out = path.join(path.dirname(s.clipPath), 'keyed-proj');
    const r = await py(['ck_client.py', s.clipPath, '--server', s.base, '--out', out, '--outputs', 'alpha', '--project', proj.id]);
    assert.equal(r.status, 0, r.err);
    const clips = (await json(await fetch(`${s.base}/api/clips?project=${proj.id}`))).clips;
    assert.equal(clips.length, 1);
    assert.equal(clips[0].projectId, proj.id);
  });
  it('rejects a folder with mixed frame types', async () => {
    const dir = path.join(path.dirname(s.clipPath), 'mixed');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'a.png'), 'x');
    fs.writeFileSync(path.join(dir, 'b.jpg'), 'x');
    const r = await py(['ck_client.py', dir, '--server', s.base]);
    assert.equal(r.status, 1);
    assert.match(r.err, /mixes/);
  });
});

describe('watch folder', () => {
  it('processes a dropped clip then moves it to processed/', async () => {
    const dir = path.join(path.dirname(s.clipPath), 'incoming');
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(s.clipPath, path.join(dir, 'drop.mp4'));
    const out = path.join(path.dirname(s.clipPath), 'keyed2');
    const r = await py(['ck_watch_folder.py', dir, '--server', s.base, '--out', out, '--interval', '0.3', '--once']);
    assert.equal(r.status, 0, r.err);
    assert.ok(fs.existsSync(path.join(dir, 'processed', 'drop.mp4')));
    assert.ok(fs.existsSync(path.join(out, 'drop_alpha.mp4')));
  });
});

describe('engine setup (dry run)', () => {
  it('walks every install step and finishes without touching the system', async () => {
    const r = await fetch(s.base + '/api/environment/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ engine: 'cuda128' }) });
    assert.equal(r.status, 202, JSON.stringify(await r.clone().json()));
    const task = await waitFor(async () => {
      const t = (await json(await fetch(s.base + '/api/environment/setup'))).task;
      return t.status !== 'running' ? t : false;
    });
    assert.equal(task.status, 'completed');
    const log = task.logs.join('\n');
    assert.match(log, /download\.pytorch\.org\/whl\/cu128/);
    assert.match(log, /torch==2\.9\.1/);
    assert.match(log, /requirements\.txt/);
  });
  it('rejects an unknown build', async () => {
    const r = await fetch(s.base + '/api/environment/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ engine: 'rocm' }) });
    assert.equal(r.status, 400);
  });
});
