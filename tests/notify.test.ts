import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { finishedSince, notificationText } from '../src/lib/notify';

const job = (id: string, status: string, name = id) => ({ id, name, status }) as never;

describe('finish notifications', () => {
  it('announces only jobs that were seen waiting or running', () => {
    const first = finishedSince({}, [job('a', 'completed')]);
    assert.deepEqual(first.finished, [], 'opening the app does not announce old results');
    const running = finishedSince(first.next, [job('a', 'completed'), job('b', 'processing')]);
    assert.deepEqual(running.finished, []);
    const done = finishedSince(running.next, [job('a', 'completed'), job('b', 'completed')]);
    assert.deepEqual(done.finished.map((j) => j.id), ['b']);
    const again = finishedSince(done.next, [job('a', 'completed'), job('b', 'completed')]);
    assert.deepEqual(again.finished, [], 'only once');
  });
  it('treats failure as finished and ignores cancellation', () => {
    const seen = { a: 'processing', b: 'queued', c: 'processing' };
    const r = finishedSince(seen, [job('a', 'failed'), job('b', 'cancelled'), job('c', 'completed')]);
    assert.deepEqual(r.finished.map((j) => j.id), ['a', 'c']);
  });
  it('words the message for one, many and mixed results', () => {
    assert.deepEqual(notificationText([job('a', 'completed', 'Shot 1')]), { title: 'Render finished', body: 'Shot 1' });
    assert.equal(notificationText([job('a', 'completed'), job('b', 'completed')]).title, '2 renders finished');
    assert.equal(notificationText([job('a', 'failed')]).title, 'Render failed');
    assert.equal(notificationText([job('a', 'completed'), job('b', 'failed')]).title, '1 finished, 1 failed');
    assert.match(notificationText(['a', 'b', 'c', 'd', 'e'].map((x) => job(x, 'completed'))).body, /and 2 more/);
  });
});
