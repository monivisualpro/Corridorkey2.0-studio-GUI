#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Moni Visual Pro
// Builds the combined licence text (GUI MIT licence + engine licence) shown by the Windows installers
// (electron-builder NSIS reads build/, Inno Setup reads installer/).
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf-8');
const bar = '='.repeat(78);

const text = [
  'Corridorkey2.0 studio-GUI installs two kinds of software under different licences.',
  'Please read both. Installing means you accept both.',
  '',
  bar,
  'PART 1 of 2: the interface (GUI), MIT License',
  bar,
  read('LICENSE').trim(),
  '',
  bar,
  'PART 2 of 2: the CorridorKey engine and weights, Corridor Key Licence 2.0',
  'Not MIT. Key points: outputs are yours to use commercially; the engine may not be resold or',
  'offered as a paid service; public derivatives must be free and keep the name "CorridorKey";',
  'organisations above US$20M annual revenue need a seat per user (https://corridorkey.com).',
  bar,
  read('engine', 'CorridorKey2.0', 'LICENSE').trim(),
  '',
  bar,
  'Other components (NVIDIA C-RADIO, Microsoft MoGe, Google DeepMind RVM, npm libraries) are listed',
  'in the installed licenses folder: NOTICE.md and THIRD_PARTY_LICENSES.md.',
  bar,
  '',
].join('\r\n');

for (const dir of ['installer', 'build']) {
  fs.mkdirSync(path.join(root, dir), { recursive: true });
  fs.writeFileSync(path.join(root, dir, 'LICENSES_COMBINED.txt'), text.replace(/\r?\n/g, '\r\n'));
}
console.log('Wrote installer/LICENSES_COMBINED.txt and build/LICENSES_COMBINED.txt');
