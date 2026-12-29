import fs from 'node:fs';
import path from 'node:path';
import { APP_VERSION, DATA_DIR } from './env';
import { Installer } from './installer';
import { Updater } from './update';

/** Joins the check and the installer, and keeps the auto-download setting. */
export function createUpdates() {
  const file = path.join(DATA_DIR, 'update.json');
  let auto = true;
  try { auto = JSON.parse(fs.readFileSync(file, 'utf-8')).auto !== false; } catch { /* first run */ }
  const updater = new Updater(APP_VERSION);
  const installer = new Installer();
  const download = (automatic: boolean) => {
    const s = updater.state;
    if (s.status === 'available') void installer.download(s.asset, s.latest!, automatic);
  };
  updater.onResult = () => { if (auto) download(true); };
  return {
    updater,
    installer,
    view: () => ({ ...updater.state, auto, platform: process.platform, portable: installer.portable, appImage: !!process.env.APPIMAGE, download: installer.state }),
    download: () => download(false),
    setAuto(value: boolean) {
      auto = value;
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ auto }));
      if (auto) download(true);
    },
  };
}
