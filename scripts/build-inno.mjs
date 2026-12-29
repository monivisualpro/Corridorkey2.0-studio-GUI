#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Moni Visual Pro
// Finds ISCC.exe (Inno Setup 6) and compiles installer/CorridorKeyStudio.iss.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf-8'));

if (process.platform !== 'win32') {
  console.error('Inno Setup only runs on Windows. Build the installer on a Windows machine or via the GitHub release workflow.');
  process.exit(1);
}
if (!fs.existsSync(path.join(root, 'dist_electron', 'win-unpacked'))) {
  console.error('dist_electron/win-unpacked was not found. Run "npm run pack:win" first.');
  process.exit(1);
}
const candidates = [
  process.env.ISCC,
  'C:\\Program Files (x86)\\Inno Setup 6\\ISCC.exe',
  'C:\\Program Files\\Inno Setup 6\\ISCC.exe',
  path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Inno Setup 6', 'ISCC.exe'),
].filter(Boolean);
const iscc = candidates.find((c) => fs.existsSync(c));
if (!iscc) {
  console.error('ISCC.exe not found. Install Inno Setup 6.3+ (winget install JRSoftware.InnoSetup) or set the ISCC variable.');
  process.exit(1);
}
const r = spawnSync(iscc, [`/DAppVersion=${version}`, path.join('installer', 'CorridorKeyStudio.iss')], { stdio: 'inherit' });
process.exit(r.status ?? 1);
