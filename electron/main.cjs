// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Moni Visual Pro
// Desktop shell: starts the bundled local server on a free port and shows it in a window.
const { app, BrowserWindow, dialog, shell } = require('electron');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');

// Fixed, space-free data folder so installers and docs can refer to it reliably.
app.setPath('userData', path.join(app.getPath('appData'), 'CorridorKey2Studio'));

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

function waitForServer(port, tries = 60) {
  return new Promise((resolve, reject) => {
    const attempt = (n) => {
      http
        .get({ host: '127.0.0.1', port, path: '/api/health', timeout: 1000 }, (res) => {
          res.resume();
          resolve();
        })
        .on('error', () => (n <= 0 ? reject(new Error('The local server did not start.')) : setTimeout(() => attempt(n - 1), 500)));
    };
    attempt(tries);
  });
}

/**
 * The engine needs a writable folder (virtual environment, downloaded weights), so the
 * bundled copy is placed in the user data folder. When a new app version ships a different
 * engine revision the code files are refreshed; weights, models and the venv are kept.
 */
function prepareEngine() {
  if (!app.isPackaged) return process.env.CK_ENGINE_DIR;
  const bundled = path.join(process.resourcesPath, 'engine', 'CorridorKey2.0');
  const target = path.join(app.getPath('userData'), 'engine', 'CorridorKey2.0');
  if (!fs.existsSync(bundled)) return target;
  const marker = path.join(target, '.ck-engine-rev');
  const wanted = String(require('../package.json').engineRevision || '1');
  const have = fs.existsSync(marker) ? fs.readFileSync(marker, 'utf-8').trim() : '';
  if (!fs.existsSync(path.join(target, 'infer.py')) || have !== wanted) {
    const keep = new Set(['venv', 'vfms', '__pycache__']);
    fs.cpSync(bundled, target, {
      recursive: true,
      force: true,
      filter: (src) => {
        const rel = path.relative(bundled, src).split(path.sep);
        if (keep.has(rel[0]) || rel.includes('__pycache__')) return false;
        // never overwrite downloaded weights, but do add small bundled ones
        return !(rel[0] === 'weights' && rel[1] && fs.existsSync(path.join(target, ...rel)));
      },
    });
    fs.writeFileSync(marker, wanted);
  }
  return target;
}

let win = null;

async function start() {
  const port = await freePort();
  process.env.PORT = String(port);
  process.env.HOST = '127.0.0.1';
  process.env.ELECTRON_RUN = '1';
  process.env.CK_APP_ROOT = app.isPackaged ? app.getAppPath() : path.join(__dirname, '..');
  process.env.CK_DATA_DIR = path.join(app.getPath('userData'), 'data');
  // Renders are the user's work, so they go to Documents, not into hidden app data.
  if (!process.env.CK_OUTPUT_DIR) process.env.CK_OUTPUT_DIR = path.join(app.getPath('documents'), 'CorridorKey Studio Renders');
  const engine = prepareEngine();
  if (engine) process.env.CK_ENGINE_DIR = engine;

  globalThis.ckDesktop = {
    open: (file) => shell.openPath(file),
    show: (file) => shell.showItemInFolder(file),
    relaunch: (file) => app.relaunch({ execPath: file, args: [] }),
    quit: () => setTimeout(() => app.quit(), 500),
  };
  require('./embedded_server.cjs');
  await waitForServer(port);

  win = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#0a0e15',
    title: 'Corridorkey2.0 studio-GUI',
    icon: path.join(__dirname, '..', 'public', 'icon.png'),
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.setMenuBarVisibility(false);
  // Anything that is not our own local page opens in the normal browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(`http://127.0.0.1:${port}`)) {
      e.preventDefault();
      if (/^https?:/i.test(url)) void shell.openExternal(url);
    }
  });
  await win.loadURL(`http://127.0.0.1:${port}/`);
}

app.on('second-instance', () => {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

app.whenReady().then(() =>
  start().catch((e) => {
    dialog.showErrorBox('Corridorkey2.0 studio-GUI could not start', String(e && e.message ? e.message : e));
    app.quit();
  }),
);

// Stop any running render (and its child processes) before exiting.
app.on('before-quit', () => process.emit('SIGTERM'));
app.on('window-all-closed', () => app.quit());
