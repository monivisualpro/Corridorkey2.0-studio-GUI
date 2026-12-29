// Import this first in a test file that imports server modules directly: they read the data folder when they are
// loaded, so the folder must be set before that happens or the tests would write into the real one.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

if (!process.env.CK_DATA_DIR) process.env.CK_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ck-test-data-'));
