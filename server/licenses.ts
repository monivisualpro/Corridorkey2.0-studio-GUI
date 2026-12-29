import fs from 'node:fs';
import path from 'node:path';
import type { LicenseComponent, LicenseData } from '../shared/types';
import { APP_ROOT, resolveEngineDir } from './env';

function read(...p: string[]): string {
  try {
    return fs.readFileSync(path.join(...p), 'utf-8');
  } catch {
    return '';
  }
}

export function licenseData(): LicenseData {
  const engine = resolveEngineDir();
  const mit = read(APP_ROOT, 'LICENSE');
  const engineLicense = read(engine, 'LICENSE');
  const mogeLicense = read(engine, 'third_party', 'MoGe', 'LICENSE');
  const npm = read(APP_ROOT, 'THIRD_PARTY_LICENSES.md');

  const components: LicenseComponent[] = [
    {
      id: 'studio',
      name: 'Corridorkey2.0 studio-GUI (this GUI)',
      role: 'Interface, local server and tooling',
      holder: 'Moni Visual Pro',
      licenseName: 'MIT License',
      spdx: 'MIT',
      url: 'https://opensource.org/license/mit',
      scope: 'this-gui',
      text: mit,
    },
    {
      id: 'corridorkey',
      name: 'CorridorKey 2.0 engine and weights',
      role: 'Keying model and Python runtime in the engine/ folder',
      holder: 'Corridor Digital LLC',
      licenseName: 'Corridor Key Licence 2.0 (CC BY-NC-SA 4.0 with additional terms)',
      spdx: 'CC-BY-NC-SA-4.0',
      url: 'https://corridorkey.com',
      scope: 'engine',
      text: engineLicense,
    },
    {
      id: 'moge',
      name: 'MoGe-2 (code vendored in the engine, weights downloaded)',
      role: 'Geometry feature extractor. Includes Meta DINOv2 under Apache-2.0.',
      holder: 'Microsoft Corporation, Meta Platforms, Inc.',
      licenseName: 'MIT License and Apache License 2.0',
      spdx: 'MIT AND Apache-2.0',
      url: 'https://github.com/microsoft/MoGe',
      scope: 'model',
      text: mogeLicense,
    },
    {
      id: 'cradio',
      name: 'C-RADIOv4-SO400M (downloaded on demand)',
      role: 'Frozen vision backbone',
      holder: 'NVIDIA Corporation',
      licenseName: 'NVIDIA Open Model License',
      spdx: 'LicenseRef-NVIDIA-Open-Model-License',
      url: 'https://developer.download.nvidia.com/licenses/nvidia-open-model-license-agreement-june-2024.pdf',
      scope: 'model',
      text: 'Licensed by NVIDIA Corporation under the NVIDIA Open Model License. The weights are not redistributed with this app; they are downloaded from their original publisher. Read the licence at the link above before use.',
    },
    {
      id: 'rvm',
      name: 'RVM small (downloaded on demand)',
      role: 'Recurrent video feature extractor',
      holder: 'Google DeepMind',
      licenseName: 'Apache License 2.0 (code), CC BY 4.0 (weights)',
      spdx: 'Apache-2.0 AND CC-BY-4.0',
      url: 'https://github.com/google-deepmind/representations4d',
      scope: 'model',
      text: 'The weights are not redistributed with this app; they are downloaded from the original publisher (Google Cloud Storage). The PyTorch port in engine/corridorkey/rvm.py follows the reference architecture. See the repository for the full licence text.',
    },
    {
      id: 'npm',
      name: 'Open-source libraries used by the interface and server',
      role: 'React, Express, Tailwind CSS, Lucide and their dependencies',
      holder: 'Their respective authors',
      licenseName: 'MIT, ISC, Apache-2.0, BSD (see text)',
      spdx: 'MIT AND ISC AND Apache-2.0 AND BSD-3-Clause',
      url: 'https://www.npmjs.com',
      scope: 'npm',
      text: npm || 'Run "npm run licenses" to generate THIRD_PARTY_LICENSES.md.',
    },
  ];

  return {
    components,
    engineTerms: [
      'Images and video you make with the engine belong to you and may be used commercially.',
      'You may not repackage, resell or sublicense the engine or its weights, and you may not offer it as a paid API or inference service.',
      'Anything you publish that builds on the engine must be free of charge. Donations and pay-what-you-want are allowed as long as paying nothing is always possible.',
      'Public derivatives must stay under the same licence (or one with substantially equivalent terms) and keep the name "CorridorKey" in a prominent place.',
      'Commercial software or services that want to include the engine need a separate written agreement: contact@corridordigital.com.',
      'Organisations with more than US$20 million gross annual revenue need a CorridorKey plugin seat for every person who uses the tool (corridorkey.com).',
    ],
  };
}
