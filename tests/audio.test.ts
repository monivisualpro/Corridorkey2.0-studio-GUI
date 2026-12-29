import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { boot, json, uploadClip, waitFor, type Booted } from './helpers';

let s: Booted;
let withSound = '';
let silent = '';
const dir = () => path.dirname(s.clipPath);
const streams = (file: string, type: 'a' | 'v') =>
  spawnSync('ffprobe', ['-v', 'error', '-select_streams', type, '-show_entries', 'stream=codec_name,duration', '-of', 'csv=p=0', file]).stdout.toString().trim();

const render = async (clipId: string, params: Record<string, unknown>) => {
  const created = await json(await fetch(`${s.base}/api/jobs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clipId, params: { outputs: ['alpha', 'fg'], ...params } }) }));
  assert.ok(created.job, JSON.stringify(created));
  return waitFor(async () => {
    const j = (await json(await fetch(`${s.base}/api/jobs/${created.job.id}`))).job;
    return j.status === 'completed' || j.status === 'failed' ? j : false;
  }, 60000);
};
const fileOf = (job: any, kind: string) => path.join(job.outputDir, job.outputs.find((o: any) => o.kind === kind && !o.isDirectory).fileName);

before(async () => {
  s = await boot();
  withSound = path.join(dir(), 'sound.mp4');
  let r = spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=25:duration=2', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', withSound]);
  assert.equal(r.status, 0, String(r.stderr));
  silent = s.clipPath;
});
after(async () => s.close());

describe('audio passthrough', () => {
  it('puts the original sound back into the picture results but not the matte', async () => {
    const clip = (await json(await uploadClip(s.base, withSound))).clip;
    await s.ctx.clips.idle();
    const job = await render(clip.id, {});
    assert.equal(job.status, 'completed', job.error);
    assert.match(streams(fileOf(job, 'fg'), 'a'), /aac/, 'the fg result has sound');
    assert.equal(streams(fileOf(job, 'fg'), 'v').split(',')[0], 'h264', 'the picture is untouched');
    assert.equal(streams(fileOf(job, 'alpha'), 'a'), '', 'the matte stays silent');
    assert.ok(job.logs.some((l: string) => /Added the original sound to 1 result file/.test(l)));
  });

  it('can be switched off', async () => {
    const clip = (await json(await uploadClip(s.base, withSound, 'sound2.mp4'))).clip;
    await s.ctx.clips.idle();
    const job = await render(clip.id, { keepAudio: false });
    assert.equal(job.status, 'completed', job.error);
    assert.equal(streams(fileOf(job, 'fg'), 'a'), '');
  });

  it('takes the part of the sound that belongs to the rendered range', async () => {
    const clip = (await json(await uploadClip(s.base, withSound, 'sound3.mp4'))).clip;
    await s.ctx.clips.idle();
    const job = await render(clip.id, { rangeStart: 10, rangeEnd: 19 }); // 10 frames = 0.4 s
    assert.equal(job.status, 'completed', job.error);
    const dur = Number(streams(fileOf(job, 'fg'), 'a').split(',')[1]);
    assert.ok(dur > 0.3 && dur < 0.55, `audio is about 0.4 s long, got ${dur}`);
  });

  it('leaves a silent clip alone', async () => {
    const clip = (await json(await uploadClip(s.base, silent, 'quiet.mp4'))).clip;
    await s.ctx.clips.idle();
    const job = await render(clip.id, {});
    assert.equal(job.status, 'completed', job.error);
    assert.equal(streams(fileOf(job, 'fg'), 'a'), '');
    assert.ok(!job.logs.some((l: string) => /original sound/.test(l)));
  });
});
