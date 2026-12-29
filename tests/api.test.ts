import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { boot, json, uploadClip, waitFor, type Booted } from './helpers';

let s: Booted;
let clipId = '';

before(async () => {
  s = await boot();
});
after(async () => {
  await s.close();
});

const post = (url: string, body: unknown) =>
  fetch(s.base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

describe('security', () => {
  it('rejects foreign Host headers (DNS rebinding)', async () => {
    const status = await new Promise<number>((resolve) => {
      const req = http.request(s.base + '/api/health', { headers: { Host: 'evil.example.com' } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.end();
    });
    assert.equal(status, 403);
  });
  it('rejects cross-site writes', async () => {
    const r = await fetch(s.base + '/api/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example.com' },
      body: '{}',
    });
    assert.equal(r.status, 403);
  });
  it('does not mass-assign unknown settings', async () => {
    const r = await fetch(s.base + '/api/config', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ engineDir: '/etc', autoHann: false }),
    });
    const j = await json(r);
    assert.equal(r.status, 200);
    assert.notEqual(j.config.engineDir, '/etc');
    assert.equal(j.config.autoHann, false);
    await fetch(s.base + '/api/config', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ autoHann: true }) });
  });
  it('returns 400 for invalid settings', async () => {
    const r = await fetch(s.base + '/api/config', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cudaDevice: 'x' }) });
    assert.equal(r.status, 400);
  });
});

describe('clips', () => {
  it('imports a clip and reads real metadata', async () => {
    const r = await uploadClip(s.base, s.clipPath);
    assert.equal(r.status, 201);
    const { clip } = await json(r);
    clipId = clip.id;
    assert.equal(clip.width, 320);
    assert.equal(clip.height, 180);
    assert.equal(clip.fps, 25);
    assert.equal(clip.frames, 50);
  });
  it('builds a browser proxy that supports range requests', async () => {
    await s.ctx.clips.idle();
    const { clips } = await json(await fetch(s.base + '/api/clips'));
    assert.equal(clips[0].proxy, 'ready');
    const r = await fetch(`${s.base}/media/clips/${clipId}/proxy.mp4`, { headers: { Range: 'bytes=0-99' } });
    assert.equal(r.status, 206);
    assert.equal((await r.arrayBuffer()).byteLength, 100);
  });
  it('rejects wrong extensions and non-video content', async () => {
    const txt = path.join(path.dirname(s.clipPath), 'notes.txt');
    fs.writeFileSync(txt, 'hello');
    assert.equal((await uploadClip(s.base, txt)).status, 415);
    const fake = path.join(path.dirname(s.clipPath), 'fake.mp4');
    fs.writeFileSync(fake, 'this is not a video');
    const r = await uploadClip(s.base, fake);
    assert.equal(r.status, 415);
    assert.match((await json(r)).error, /could not be read as video/);
    const { clips } = await json(await fetch(s.base + '/api/clips'));
    assert.equal(clips.length, 1, 'failed uploads leave nothing behind');
  });
  it('sanitises path traversal in upload names', async () => {
    const r = await uploadClip(s.base, s.clipPath, '../../evil.mp4');
    assert.equal(r.status, 201);
    const { clip } = await json(r);
    assert.equal(clip.fileName, 'evil.mp4');
    assert.ok(fs.existsSync(path.join(s.dataDir, 'uploads', clip.id, 'evil.mp4')));
    await fetch(`${s.base}/api/clips/${clip.id}`, { method: 'DELETE' });
  });
  it('stores hints and validates their type', async () => {
    const png = path.join(path.dirname(s.clipPath), 'm.png');
    fs.writeFileSync(png, Buffer.from('89504e470d0a1a0a', 'hex'));
    const ok = await fetch(`${s.base}/api/clips/${clipId}/hints?kind=first_frame&name=m.png`, { method: 'POST', body: fs.readFileSync(png), headers: { 'Content-Type': 'application/octet-stream' } });
    assert.equal(ok.status, 201);
    const bad = await fetch(`${s.base}/api/clips/${clipId}/hints?kind=video&name=m.png`, { method: 'POST', body: fs.readFileSync(png), headers: { 'Content-Type': 'application/octet-stream' } });
    assert.equal(bad.status, 415);
    const { hint } = await json(ok);
    const del = await fetch(`${s.base}/api/clips/${clipId}/hints/${hint.id}`, { method: 'DELETE' });
    assert.equal(del.status, 200);
  });
});

describe('jobs', () => {
  it('validates job input', async () => {
    assert.equal((await post('/api/jobs', {})).status, 400);
    assert.equal((await post('/api/jobs', { clipId: 'nope' })).status, 400);
    const r = await post('/api/jobs', { clipId, params: { outputs: ['bogus'] } });
    assert.equal(r.status, 400);
    assert.match((await json(r)).error, /Unknown output/);
  });

  it('renders end to end with real progress, outputs and previews', async () => {
    const r = await post('/api/jobs', { clipId, name: 'Test shot', params: { outputs: ['alpha', 'fg', 'checker', 'cutout'], despillStrength: 0.7, autoHann: false, hannChunk: 8, hannStride: 4 } });
    assert.equal(r.status, 201);
    const { job } = await json(r);
    const done = await waitFor(async () => {
      const j = (await json(await fetch(`${s.base}/api/jobs/${job.id}`))).job;
      return j.status === 'completed' || j.status === 'failed' ? j : false;
    });
    assert.equal(done.status, 'completed', done.error);
    assert.equal(done.progress, 100);
    assert.equal(done.totalFrames, 50);
    assert.ok(done.logs.some((l: string) => l.includes('window 5/5')));
    const kinds = done.outputs.map((o: { kind: string }) => o.kind);
    assert.deepEqual(kinds.slice(0, 4), ['alpha', 'fg', 'checker', 'cutout']);
    for (const o of done.outputs.filter((x: { kind: string }) => x.kind !== 'other')) {
      assert.ok(o.previewUrl, `${o.kind} has a preview`);
      const pr = await fetch(s.base + o.previewUrl);
      assert.equal(pr.status, 200);
      assert.ok((await pr.arrayBuffer()).byteLength > 500);
    }
    const dl = await fetch(s.base + done.outputs[0].downloadUrl);
    assert.match(dl.headers.get('content-disposition') ?? '', /attachment/);
    // engine received exactly what we asked for
    const args = JSON.parse(fs.readFileSync(path.join(done.outputDir, 'args.json'), 'utf-8')) as string[];
    assert.equal(args[args.indexOf('--hann_chunk') + 1], '8');
    assert.equal(args[args.indexOf('--despill_strength') + 1], '0.7');
    assert.deepEqual(args.slice(args.indexOf('--outputs') + 1, args.indexOf('--outputs') + 5), ['alpha', 'fg', 'checker', 'cutout']);
  });

  it('blocks path traversal on job media', async () => {
    const { jobs } = await json(await fetch(s.base + '/api/jobs'));
    const id = jobs[0].id;
    for (const bad of ['..%2F..%2Fconfig.json', '%2e%2e%2fjobs.json', 'args.json/../../x']) {
      const r = await fetch(`${s.base}/media/jobs/${id}/files/${bad}`);
      assert.equal(r.status, 404, bad);
    }
    assert.equal((await fetch(`${s.base}/media/jobs/${id}/files/args.json`)).status, 200);
    assert.equal((await fetch(`${s.base}/media/jobs/not-a-uuid/files/x`)).status, 404);
  });

  it('turns an engine crash into a readable error', async () => {
    const oom = path.join(path.dirname(s.clipPath), 'oom_shot.mp4');
    fs.copyFileSync(s.clipPath, oom);
    const { clip } = await json(await uploadClip(s.base, oom));
    const { job } = await json(await post('/api/jobs', { clipId: clip.id }));
    const done = await waitFor(async () => {
      const j = (await json(await fetch(`${s.base}/api/jobs/${job.id}`))).job;
      return j.status === 'failed' || j.status === 'completed' ? j : false;
    });
    assert.equal(done.status, 'failed');
    assert.match(done.error, /out of memory/i);
    assert.match(done.error, /Low VRAM/);
  });

  it('cancels a running job and stops the process', async () => {
    const slow = path.join(path.dirname(s.clipPath), 'slow_shot.mp4');
    fs.copyFileSync(s.clipPath, slow);
    const { clip } = await json(await uploadClip(s.base, slow));
    const { job } = await json(await post('/api/jobs', { clipId: clip.id }));
    await waitFor(async () => (await json(await fetch(`${s.base}/api/jobs/${job.id}`))).job.currentFrame > 0);
    const busy = await fetch(`${s.base}/api/clips/${clip.id}`, { method: 'DELETE' });
    assert.equal(busy.status, 400, 'cannot delete a clip that is rendering');
    assert.equal((await post(`/api/jobs/${job.id}/cancel`, {})).status, 200);
    const done = await waitFor(async () => {
      const j = (await json(await fetch(`${s.base}/api/jobs/${job.id}`))).job;
      return j.status !== 'processing' && j.status !== 'queued' ? j : false;
    }, 15000);
    assert.equal(done.status, 'cancelled');
  });

  it('queues jobs one at a time', async () => {
    const a = (await json(await post('/api/jobs', { clipId, name: 'A' }))).job;
    const b = (await json(await post('/api/jobs', { clipId, name: 'B' }))).job;
    const snap = (await json(await fetch(s.base + '/api/jobs'))).jobs as { id: string; status: string }[];
    const active = snap.filter((j) => j.status === 'processing').length;
    assert.ok(active <= 1);
    for (const id of [a.id, b.id]) {
      await waitFor(async () => (await json(await fetch(`${s.base}/api/jobs/${id}`))).job.status === 'completed');
    }
  });

  it('removes jobs and their files', async () => {
    const { jobs } = await json(await fetch(s.base + '/api/jobs'));
    const j = jobs.find((x: { status: string }) => x.status === 'completed');
    const del = await fetch(`${s.base}/api/jobs/${j.id}?deleteFiles=1`, { method: 'DELETE' });
    assert.equal(del.status, 200);
    assert.ok(!fs.existsSync(j.outputDir));
  });
});

describe('preflight', () => {
  it('is ready with the fake engine, and reports precise issues when weights vanish', async () => {
    assert.equal((await json(await fetch(s.base + '/api/preflight'))).ready, true);
    const f = path.join(s.engineDir, 'vfms/moge/model.pt');
    const keep = fs.readFileSync(f);
    fs.rmSync(f);
    const pre = await json(await fetch(s.base + '/api/preflight'));
    assert.equal(pre.ready, false);
    assert.equal(pre.issues[0].code, 'weights_missing');
    assert.equal(pre.issues[0].fix, 'models');
    const r = await post('/api/jobs', { clipId });
    assert.equal(r.status, 422);
    assert.equal((await json(r)).issues[0].code, 'weights_missing');
    fs.writeFileSync(f, keep);
  });
});

describe('engine integrity in preflight', () => {
  it('blocks a render before it starts when the engine has a missing module, and recovers', async () => {
    const { invalidateEngineCheck } = await import('../server/engineCheck');
    const pkg = path.join(s.engineDir, 'corridorkey');
    fs.mkdirSync(pkg, { recursive: true });
    fs.writeFileSync(path.join(pkg, '__init__.py'), '');
    fs.writeFileSync(path.join(pkg, 'uses.py'), 'from .geometry_torch import normalized_view_plane_uv\n');
    invalidateEngineCheck();
    const pre = await json(await fetch(s.base + '/api/preflight'));
    assert.equal(pre.ready, false);
    const issue = pre.issues.find((i: { code: string }) => i.code === 'engine_incomplete');
    assert.ok(issue, JSON.stringify(pre.issues));
    assert.equal(issue.fix, 'repair');
    const r = await post('/api/jobs', { clipId });
    assert.equal(r.status, 422);
    const files = await json(await fetch(s.base + '/api/environment/engine-files'));
    assert.deepEqual(files.missingFiles, ['corridorkey/geometry_torch.py']);
    fs.rmSync(path.join(pkg, 'uses.py'));
    invalidateEngineCheck();
    assert.equal((await json(await fetch(s.base + '/api/preflight'))).ready, true);
  });
});

describe('filmstrip and live status', () => {
  it('builds a thumbnail strip for the timeline', async () => {
    await s.ctx.clips.idle();
    const clips = (await json(await fetch(s.base + '/api/clips'))).clips;
    assert.equal(clips[0].filmstrip, true);
    const r = await fetch(`${s.base}/media/clips/${clipId}/filmstrip.jpg`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'image/jpeg');
    const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', path.join(s.dataDir, 'uploads', clipId, 'filmstrip.jpg')], { encoding: 'utf-8' });
    const [w, h] = probe.stdout.trim().split(',').map(Number);
    assert.equal(w, 96 * 25, 'a 50-frame clip gets one thumbnail per 2 frames');
    assert.ok(h > 20, `strip is ${w}x${h}`);
  });
  it('reports GPU, disk and memory for the status bar', async () => {
    const live = await json(await fetch(s.base + '/api/system/live'));
    assert.ok(Array.isArray(live.gpus));
    assert.ok(live.outputFreeBytes > 0);
    assert.ok(live.ramTotalBytes > 0);
  });
});

describe('docs endpoints', () => {
  it('serves integrations with real script contents and licences with MIT + engine terms', async () => {
    const i = await json(await fetch(s.base + '/api/integrations'));
    assert.ok(i.integrations.some((x: { id: string }) => x.id === 'rest-api'));
    const l = await json(await fetch(s.base + '/api/licenses'));
    assert.ok(l.components.find((c: { spdx: string }) => c.spdx === 'MIT'));
    assert.ok(l.engineTerms.length >= 5);
  });
});
