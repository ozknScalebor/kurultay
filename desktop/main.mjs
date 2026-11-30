// Kurultay desktop: the Electron main process. It runs Kurultay itself (core/, a copy of the built
// package) and shows the window (renderer/). The window asks through the preload bridge; nothing
// in the window can reach Node, the file system or the network on its own.
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, net, Notification, shell } from 'electron';
import { existsSync, readFileSync } from 'node:fs';
import tls from 'node:tls';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const test = process.env.KURULTAY_DESKTOP_TEST === '1';

if (!test && !app.requestSingleInstanceLock()) app.quit();

/** For the UI tests: what the app would have opened in the browser, and the folder a "pick" returns. */
const opened = [];
if (test) globalThis.__kurultayOpened = opened;

let win;
let service;

/**
 * The network as the browser has it. Kurultay's requests (models, Jira, GitLab API) go through
 * Chromium's network stack: the Windows proxy settings (also PAC and the proxy's sign-in) and the
 * certificates of the Windows store – the company certificate – apply as in the browser. Node's own
 * fetch knows neither. KURULTAY_NODE_FETCH=1 keeps Node's fetch; a port Chromium refuses to open
 * (ERR_UNSAFE_PORT) goes through Node's fetch too, which then trusts the system store as well.
 */
function browserNetwork() {
  try {
    tls.setDefaultCACertificates([...new Set([...tls.getCACertificates('default'), ...tls.getCACertificates('system')])]);
  } catch {
    /* older runtime: NODE_EXTRA_CA_CERTS still works */
  }
  if (process.env.KURULTAY_NODE_FETCH === '1') return;
  const nodeFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    try {
      return await net.fetch(input instanceof URL ? input.href : input, init);
    } catch (e) {
      if (/ERR_UNSAFE_PORT/.test(e instanceof Error ? e.message : String(e))) return nodeFetch(input, init);
      throw e;
    }
  };
}

async function start() {
  browserNetwork();
  const core = await import(pathToFileURL(join(here, 'core', 'dist', 'src', 'desktop', 'service.js')).href);
  service = new core.DesktopService();
  service.on('change', (c) => {
    if (win && !win.isDestroyed()) win.webContents.send('change', c);
  });
  service.on('notify', (n) => {
    if (!test && Notification.isSupported() && win && !win.isFocused()) new Notification({ title: n.title, body: n.body }).show();
  });

  ipcMain.handle('call', async (_e, method, params) => {
    try {
      return { ok: true, value: await service.call(String(method), params && typeof params === 'object' ? params : {}) };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });
  ipcMain.handle('pickFolder', async () => {
    // the UI tests choose the folder from the main process (globalThis.__kurultayPick)
    if (test) return globalThis.__kurultayPick ?? process.env.KURULTAY_PICK_FOLDER;
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
    return r.canceled ? undefined : r.filePaths[0];
  });
  ipcMain.handle('openExternal', async (_e, url) => {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return false;
    if (test) opened.push(url);
    else await shell.openExternal(url);
    return true;
  });
  ipcMain.handle('copy', (_e, text) => {
    clipboard.writeText(String(text ?? ''));
    return true;
  });
  ipcMain.handle('confirm', async (_e, message) => {
    if (test) return true;
    const r = await dialog.showMessageBox(win, { type: 'question', buttons: ['Cancel', 'OK'], defaultId: 1, cancelId: 0, message: String(message) });
    return r.response === 1;
  });

  const info = await service.call('app.info');
  Menu.setApplicationMenu(null);
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1000,
    minHeight: 640,
    title: 'Kurultay',
    backgroundColor: info.theme === 'light' ? '#F7F8FA' : '#0F1115',
    icon: existsSync(join(here, 'build', 'icon.png')) ? join(here, 'build', 'icon.png') : undefined,
    show: false,
    webPreferences: { preload: join(here, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false },
  });
  // the window only ever shows the app; links go to the browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(pathToFileURL(join(here, 'renderer')).href)) e.preventDefault();
  });
  win.once('ready-to-show', () => win.show());
  await win.loadFile(join(here, 'renderer', 'index.html'));
  service.resumeWatch();
}

app.on('second-instance', () => {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

let quitting = false;
app.on('before-quit', (e) => {
  if (quitting || !service) return;
  e.preventDefault();
  quitting = true;
  // a running task stops cleanly: its session can be continued later
  void service.dispose().finally(() => app.quit());
});
app.on('window-all-closed', () => app.quit());

app.whenReady().then(start).catch((e) => {
  dialog.showErrorBox('Kurultay could not start', `${e instanceof Error ? e.stack ?? e.message : String(e)}\n\n${readVersion()}`);
  app.exit(1);
});

function readVersion() {
  try {
    return `Kurultay ${JSON.parse(readFileSync(join(here, 'core', 'package.json'), 'utf8')).version}`;
  } catch {
    return 'Kurultay';
  }
}
