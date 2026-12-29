import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { meter } from '../server/netmeter';

test('reports bytes added to the folder', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meter-'));
  let total = 0;
  const stop = meter(dir, (b) => { total = b; }, 20);
  await new Promise((r) => setTimeout(r, 60));
  fs.writeFileSync(path.join(dir, 'wheel'), Buffer.alloc(4096));
  await new Promise((r) => setTimeout(r, 120));
  stop();
  assert.equal(total, 4096);
});
