import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { boot, json, uploadClip, waitFor, type Booted } from './helpers';

const LEGACY_CLIP = '11111111-2222-4333-8444-555555555555';
const LEGACY_JOB = '66666666-7777-4888-8999-aaaaaaaaaaaa';
let s: Booted;
let defaultId = '';

const call = (method: string, url: string, body?: unknown) =>
  fetch(s.base + url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
const projects = async () => (await json(await call('GET', '/api/projects'))).projects as { id: string; name: string; clipCount: number; jobCount: number; settings?: unknown; selectedClipId?: string }[];
const clipsOf = async (pid: string) => (await json(await call('GET', `/api/clips?project=${pid}`))).clips as { id: string; name: string; projectId: string }[];
const upload = (name: string, project: string, file = s.clipPath) =>
  fetch(`${s.base}/api/clips?name=${name}&project=${project}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: fs.readFileSync(file) });
async function render(clipId: string, params: Record<string, unknown> = {}) {
  const r = await call('POST', '/api/jobs', { clipId, params });
  const b = await json(r);
  assert.equal(r.status, 201, JSON.stringify(b));
  return waitFor(async () => {
    const j = (await json(await call('GET', `/api/jobs/${b.job.id}`))).job;
    return j.status === 'completed' || j.status === 'failed' ? j : false;
  }, 60000);
}

before(async () => {
  s = await boot({
    // A data folder as an older version of the app left it: no project ids anywhere.
    seed: ({ dataDir, clipPath }) => {
      const dir = path.join(dataDir, 'uploads', LEGACY_CLIP);
      fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(clipPath, path.join(dir, 'old.mp4'));
      fs.writeFileSync(path.join(dataDir, 'clips.json'), JSON.stringify([{
        id: LEGACY_CLIP, name: 'old', fileName: 'old.mp4', originalFile: 'old.mp4', sizeBytes: 10, width: 320, height: 180, fps: 25,
        frames: 50, durationSec: 2, codec: 'h264', pixFmt: 'yuv420p', createdAt: new Date().toISOString(), proxy: 'failed', hints: [],
      }]));
      fs.writeFileSync(path.join(dataDir, 'jobs.json'), JSON.stringify([{
        id: LEGACY_JOB, name: 'old', clipId: LEGACY_CLIP, clipName: 'old', status: 'completed', stage: 'Done', progress: 100, currentFrame: 50,
        totalFrames: 50, fps: 10, params: {}, logs: [], outputDir: path.join(dataDir, 'renders', 'old'), outputs: [], createdAt: new Date().toISOString(),
      }]));
    },
  });
  defaultId = (await json(await call('GET', '/api/projects'))).defaultId;
});
after(async () => s.close());

describe('projects', () => {
  it('starts with one project and moves pre-project clips and renders into it', async () => {
    const list = await projects();
    assert.equal(list.length, 1);
    assert.equal(list[0].name, 'My project');
    assert.equal(list[0].id, defaultId);
    const clips = await clipsOf(defaultId);
    assert.deepEqual(clips.map((c) => c.id), [LEGACY_CLIP]);
    assert.equal(clips[0].projectId, defaultId);
    const jobs = (await json(await call('GET', `/api/jobs?project=${defaultId}`))).jobs;
    assert.deepEqual(jobs.map((j: { id: string }) => j.id), [LEGACY_JOB]);
    assert.equal(list[0].clipCount, 1);
    assert.equal(list[0].jobCount, 1);
  });

  it('creates, renames and validates names', async () => {
    const r = await call('POST', '/api/projects', { name: '  Shoot   day\t2 ' });
    const p = (await json(r)).project;
    assert.equal(r.status, 201);
    assert.equal(p.name, 'Shoot day 2', 'whitespace is tidied');
    assert.equal((await call('POST', '/api/projects', { name: '   ' })).status, 400);
    assert.equal((await call('POST', '/api/projects', { name: 'x'.repeat(81) })).status, 400);
    assert.equal((await call('POST', '/api/projects', { name: 42 })).status, 400);
    const ren = await call('PATCH', `/api/projects/${p.id}`, { name: 'Renamed' });
    assert.equal((await json(ren)).project.name, 'Renamed');
    assert.equal((await call('PATCH', '/api/projects/nope', { name: 'x' })).status, 404);
  });

  it('keeps clips and renders inside their project', async () => {
    const p2 = (await json(await call('POST', '/api/projects', { name: 'Second' }))).project;
    const clip = (await json(await upload('two.mp4', p2.id))).clip;
    assert.equal(clip.projectId, p2.id);
    assert.deepEqual((await clipsOf(p2.id)).map((c) => c.name), ['two']);
    assert.ok(!(await clipsOf(defaultId)).some((c) => c.name === 'two'), 'not visible in the other project');
    const job = await render(clip.id, { outputs: ['alpha'] });
    assert.equal(job.projectId, p2.id);
    assert.ok(!(await json(await call('GET', `/api/jobs?project=${defaultId}`))).jobs.some((j: { id: string }) => j.id === job.id));
    assert.equal((await json(await call('GET', `/api/jobs?project=${p2.id}`))).jobs.length, 1);

    // an unknown project id falls back to the first project instead of losing the upload
    const odd = await uploadClip(s.base, s.clipPath, 'fallback.mp4');
    assert.equal((await json(odd)).clip.projectId, defaultId);
    const seq = await json(await call('POST', '/api/clips/sequence', { name: 'sq', fps: 25, project: p2.id }));
    assert.equal(seq.clip.projectId, p2.id);
    await call('DELETE', `/api/clips/${seq.clip.id}`);
  });

  it('saves and restores settings, ranges and the selected clip, and cleans untrusted input', async () => {
    const p = (await projects()).find((x) => x.name === 'Second')!;
    const clip = (await clipsOf(p.id))[0];
    const body = JSON.parse(JSON.stringify({
      selectedClipId: clip.id,
      settings: { draft: { despillStrength: 0.8, outputs: ['alpha'] }, refine: { shrink: 3 }, autoRefine: true, ranges: { [clip.id]: { start: 4, end: 20 }, 'not-a-clip-id': { start: 0, end: 1 } }, evil: 'dropped' },
    }));
    assert.equal((await call('PATCH', `/api/projects/${p.id}`, body)).status, 200);
    // a hand-written payload carrying __proto__ must not pollute anything
    const raw = `{"settings":{"draft":{"a":1},"__proto__":{"polluted":true}}}`;
    const poll = await fetch(`${s.base}/api/projects/${p.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: raw });
    assert.equal(poll.status, 200);
    assert.equal(({} as Record<string, unknown>).polluted, undefined, 'no prototype pollution');
    await call('PATCH', `/api/projects/${p.id}`, body);
    const saved = (await projects()).find((x) => x.id === p.id)!;
    assert.equal(saved.selectedClipId, clip.id);
    const st = saved.settings as { draft: { despillStrength: number }; ranges: Record<string, unknown>; autoRefine: boolean };
    assert.equal(st.draft.despillStrength, 0.8);
    assert.equal(st.autoRefine, true);
    assert.deepEqual(Object.keys(st.ranges), [clip.id], 'non-clip keys are dropped');
    assert.ok(!('evil' in st), 'unknown keys are dropped');

    for (const bad of [
      { settings: { ranges: { [clip.id]: { start: 9, end: 2 } } } },
      { settings: { ranges: { [clip.id]: { start: 1.5, end: 2 } } } },
      { settings: { autoRefine: 'yes' } },
      { settings: { draft: [1, 2] } },
      { settings: 'text' },
      { settings: { draft: { blob: 'x'.repeat(250_000) } } },
      { selectedClipId: 'not-a-uuid' },
    ]) {
      assert.equal((await call('PATCH', `/api/projects/${p.id}`, bad)).status, 400, JSON.stringify(bad).slice(0, 60));
    }
    assert.equal((await call('PATCH', `/api/projects/${p.id}`, { selectedClipId: null })).status, 200);
  });

  it('a new project can start from another project\'s settings', async () => {
    const src = (await projects()).find((x) => x.name === 'Second')!;
    const copy = (await json(await call('POST', '/api/projects', { name: 'Copy', copySettingsFrom: src.id }))).project;
    assert.equal(copy.settings.draft.despillStrength, 0.8);
    assert.equal(copy.settings.ranges, undefined, 'ranges belong to clips and are not copied');
    assert.equal(copy.clipCount, 0);
  });

  it('deletes a project with its clips and renders, but never the last one or one that is rendering', async () => {
    const p = (await projects()).find((x) => x.name === 'Second')!;
    const clip = (await clipsOf(p.id))[0];
    const job = (await json(await call('GET', `/api/jobs?project=${p.id}`))).jobs[0];
    assert.ok(fs.existsSync(job.outputDir));
    const del = await call('DELETE', `/api/projects/${p.id}?deleteFiles=1`);
    assert.equal(del.status, 200);
    assert.equal((await json(del)).removedClips, 1);
    assert.ok(!fs.existsSync(job.outputDir), 'render files removed on request');
    assert.ok(!fs.existsSync(path.join(s.dataDir, 'uploads', clip.id)), 'clip files removed');
    assert.ok(!(await projects()).some((x) => x.id === p.id));

    const slowFile = path.join(path.dirname(s.clipPath), 'slow_one.mp4');
    fs.copyFileSync(s.clipPath, slowFile);
    const p3 = (await json(await call('POST', '/api/projects', { name: 'Busy' }))).project;
    const c = (await json(await upload('slow_one.mp4', p3.id, slowFile))).clip;
    const j = (await json(await call('POST', '/api/jobs', { clipId: c.id }))).job;
    await waitFor(async () => (await json(await call('GET', `/api/jobs/${j.id}`))).job.currentFrame > 0);
    const busy = await call('DELETE', `/api/projects/${p3.id}`);
    assert.equal(busy.status, 400);
    assert.match((await json(busy)).error, /still rendering/);
    await call('POST', `/api/jobs/${j.id}/cancel`, {});
    await waitFor(async () => (await json(await call('GET', `/api/jobs/${j.id}`))).job.status === 'cancelled', 15000);

    for (const x of await projects()) if (x.id !== defaultId) await call('DELETE', `/api/projects/${x.id}`);
    const last = await call('DELETE', `/api/projects/${defaultId}`);
    assert.equal(last.status, 400);
    assert.match((await json(last)).error, /at least one project/);
    assert.equal((await projects()).length, 1);
  });
});

describe('presets', () => {
  it('lists built-in presets that cannot be deleted', async () => {
    const list = (await json(await call('GET', '/api/presets'))).presets as { id: string; builtIn?: boolean; name: string }[];
    assert.ok(list.filter((p) => p.builtIn).length >= 4);
    assert.equal((await call('DELETE', '/api/presets/builtin-quick')).status, 400);
  });

  it('saves a preset without hints, ranges, frame limits or clip-specific garbage mattes', async () => {
    const r = await call('POST', '/api/presets', {
      name: 'My look',
      draft: { outputs: ['alpha', 'cutout'], despillStrength: 0.7, crf: 15, hintMode: 'video', numFrames: 24, rangeStart: 3, rangeEnd: 9 },
      refine: { shrink: 4, closeHoles: 6, garbage: [{ mode: 'keep', points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }] }] },
      autoRefine: true,
    });
    const p = (await json(r)).preset;
    assert.equal(r.status, 201, JSON.stringify(p));
    assert.deepEqual(p.draft.outputs, ['alpha', 'cutout']);
    assert.equal(p.draft.despillStrength, 0.7);
    assert.equal(p.draft.crf, 15);
    for (const k of ['hintMode', 'numFrames', 'rangeStart', 'rangeEnd', 'hintAssetId', 'autoRefine']) assert.ok(!(k in p.draft), `${k} is not stored`);
    assert.equal(p.refine.shrink, 4);
    assert.ok(!('garbage' in p.refine));
    assert.equal(p.autoRefine, true);
  });

  it('saving under the same name replaces the preset; invalid presets are refused', async () => {
    const before = (await json(await call('GET', '/api/presets'))).presets.length;
    const again = (await json(await call('POST', '/api/presets', { name: 'MY LOOK', draft: { outputs: ['fg'] } }))).preset;
    const list = (await json(await call('GET', '/api/presets'))).presets as { id: string; draft: { outputs: string[] } }[];
    assert.equal(list.length, before, 'replaced, not added');
    assert.deepEqual(list.find((p) => p.id === again.id)!.draft.outputs, ['fg']);
    assert.equal(again.autoRefine, false, 'no refine settings means no automatic refine');
    for (const bad of [
      { name: '', draft: {} },
      { name: 'x', draft: { outputs: ['bogus'] } },
      { name: 'x', draft: { crf: 99 } },
      { name: 'x', draft: { screenColor: 'blue', outputFormat: 'exr' } },
      { name: 'x', draft: {}, refine: { shrink: 500 } },
    ]) {
      assert.equal((await call('POST', '/api/presets', bad)).status, 400, JSON.stringify(bad));
    }
    assert.equal((await call('DELETE', `/api/presets/${again.id}`)).status, 200);
    assert.equal((await call('DELETE', `/api/presets/${again.id}`)).status, 404);
  });

  it('limits how many presets one person can keep', async () => {
    for (let i = 0; i < 50; i++) assert.equal((await call('POST', '/api/presets', { name: `p${i}`, draft: {} })).status, 201);
    const over = await call('POST', '/api/presets', { name: 'one too many', draft: {} });
    assert.equal(over.status, 400);
    assert.match((await json(over)).error, /50 presets/);
  });
});
