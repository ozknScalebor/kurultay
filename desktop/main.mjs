// Kurultay desktop: the Electron main process. It runs Kurultay itself (core/, a copy of the built
// package) and shows the window (renderer/). The window asks through the preload bridge; nothing
// in the window can reach Node, the file system or the network on its own.
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, net, Notification, screen, shell, utilityProcess } from 'electron';
import { Buffer } from 'node:buffer';
import { EventEmitter } from 'node:events';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { drawSvg } from './drawing.mjs';
import { browserNetwork } from './network.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const test = process.env.KURULTAY_DESKTOP_TEST === '1';

// After an update the new exe starts while the old one is still closing: it waits for the old one
// to let go of the window (a few seconds at most) instead of handing over to it.
const afterUpdate = process.argv.includes('--kurultay-updated') || process.env.KURULTAY_UPDATED === '1';
delete process.env.KURULTAY_UPDATED;
let single = test || app.requestSingleInstanceLock();
if (!single && !afterUpdate) app.quit();

/** For the UI tests: what the app would have opened in the browser, and the folder a "pick" returns. */
const opened = [];
if (test) globalThis.__kurultayOpened = opened;

// (Chromium asks the internet for a dictionary for every session, also where nothing is checked)
app.on('session-created', (s) => s.setSpellCheckerLanguages([]));

let win;
let service;
/**
 * The window while it is there. Closed by its ×, it is destroyed before the app quits – and what comes after (the
 * quit's own steps, a change or a notice of the core) must not touch it: "Object has been destroyed".
 */
const live = () => {
  try {
    return win && !win.isDestroyed() && !win.webContents.isDestroyed() ? win : undefined;
  } catch {
    return undefined;
  }
};

// the UI tests: an error of this process is written down (the test that closes the window reads it), not shown in a
// dialog that nobody closes
if (test) {
  process.on('uncaughtException', (e) => {
    try {
      appendFileSync(join(process.env.KURULTAY_HOME ?? '.', 'main-errors.log'), `${e?.stack ?? e}\n`);
    } catch {
      /* nowhere to write it */
    }
  });
}

/**
 * Kurultay's core runs in a utility process of its own (core-host.mjs): indexing, file reads and
 * writes, analysis and git never hold up the window ("Not responding"). It is started again when
 * it stops unexpectedly. KURULTAY_IN_PROCESS=1 runs it in this process, as before 0.2.4.
 */
class CoreProcess extends EventEmitter {
  constructor() {
    super();
    this.pending = new Map();
    this.seq = 0;
    this.restarts = [];
    this.stopping = false;
  }

  start(again = false) {
    this.child = utilityProcess.fork(join(here, 'core-host.mjs'), again ? ['--again'] : [], { serviceName: 'Kurultay core', stdio: 'inherit' });
    this.ready = new Promise((resolve, reject) => {
      this.child.on('message', (m) => {
        if (m?.type === 'ready') resolve();
        else if (m?.type === 'reply') {
          const p = this.pending.get(m.id);
          if (!p) return;
          this.pending.delete(m.id);
          if (m.ok) p.resolve(m.value);
          else p.reject(new Error(m.error));
        } else if (m?.type === 'change') this.emit('change', m.c);
        else if (m?.type === 'notify') this.emit('notify', m.n);
        else if (m?.type === 'disposed') this.emit('disposed');
      });
      this.child.once('exit', (code) => {
        reject(new Error(`Kurultay's core could not start (exit code ${code})`));
        this.exited(code);
      });
    });
    return this.ready;
  }

  exited(code) {
    for (const p of this.pending.values()) p.reject(new Error(`Kurultay's core stopped (exit code ${code}) – it is started again; try once more`));
    this.pending.clear();
    if (this.stopping) return this.emit('disposed');
    const now = Date.now();
    this.restarts = this.restarts.filter((t) => now - t < 60_000);
    if (this.restarts.length >= 3) {
      this.emit('dead', code);
      return;
    }
    this.restarts.push(now);
    this.start(true)
      .then(() => {
        this.child.postMessage({ type: 'resumeWatch' });
        this.emit('change', { topic: 'status' });
        this.emit('change', { topic: 'jira' });
        this.emit('change', { topic: 'projects' });
        // (the window says to the new core, too, that it is there to look at pictures)
        this.emit('change', { topic: 'picture' });
      })
      .catch(() => undefined);
  }

  async call(method, params) {
    await this.ready;
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.child.postMessage({ type: 'call', id, method, params });
    });
  }

  resumeWatch() {
    this.child?.postMessage({ type: 'resumeWatch' });
  }

  /** a running task stops cleanly: its session can be continued later */
  dispose() {
    this.stopping = true;
    return new Promise((resolve) => {
      const done = () => {
        globalThis.clearTimeout(timer);
        resolve();
      };
      const timer = globalThis.setTimeout(() => {
        this.child?.kill();
        resolve();
      }, 15_000);
      this.once('disposed', done);
      this.child?.postMessage({ type: 'dispose' });
    });
  }
}

/** The core in this process (KURULTAY_IN_PROCESS=1): the window may freeze during long steps. */
async function inProcessCore() {
  const network = browserNetwork(net);
  const core = await import(pathToFileURL(join(here, 'core', 'dist', 'src', 'desktop', 'service.js')).href);
  const s = new core.DesktopService({ gitLookMs: 5 * 60_000 });
  return {
    on: (ev, fn) => s.on(ev, fn),
    call: (method, params) => (method === 'host.info' ? Promise.resolve({ network, process: 'main', pid: process.pid }) : s.call(method, params)),
    resumeWatch: () => {
      // the checks first: the models' test starts at once, and the Jira queue and watch wait for it
      if (process.env.KURULTAY_NO_STARTUP_CHECKS !== '1') void s.startupChecks();
      s.resumeWatch();
    },
    dispose: () => s.dispose(),
  };
}

async function start() {
  if (process.env.KURULTAY_IN_PROCESS === '1') service = await inProcessCore();
  else {
    service = new CoreProcess();
    service.on('dead', (code) => {
      dialog.showErrorBox('Kurultay stopped', `Kurultay's core stopped three times within a minute (exit code ${code}). Start the app again; the sessions and issues go on from where they stopped.\n\n${readVersion()}`);
      app.exit(1);
    });
    await service.start();
  }
  service.on('change', (c) => {
    live()?.webContents.send('change', c);
  });
  service.on('notify', (n) => {
    const w = live();
    if (!test && Notification.isSupported() && w && !w.isFocused()) new Notification({ title: n.title, body: n.body }).show();
  });

  ipcMain.handle('call', async (_e, method, params) => {
    try {
      // the UI tests hold a request back here (a slow git) until they let it go
      if (test) await globalThis.__kurultayHold?.(String(method));
      return { ok: true, value: await service.call(String(method), params && typeof params === 'object' ? params : {}) };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });
  ipcMain.handle('drawSvg', (_e, bytes) => drawSvg(Buffer.from(bytes)));
  ipcMain.handle('pickFolder', async () => {
    // the UI tests choose the folder from the main process (globalThis.__kurultayPick)
    if (test) return globalThis.__kurultayPick ?? process.env.KURULTAY_PICK_FOLDER;
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
    return r.canceled ? undefined : r.filePaths[0];
  });
  // Settings › General: settings.json in the editor the system opens .json files with
  ipcMain.handle('openSettingsFile', async () => {
    const info = await service.call('app.info');
    const file = join(info.home, 'settings.json');
    if (test) opened.push(file);
    else {
      const err = await shell.openPath(file);
      if (err) throw new Error(err);
    }
    return true;
  });
  ipcMain.handle('openExternal', async (_e, url) => {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return false;
    if (test) opened.push(url);
    else await shell.openExternal(url);
    return true;
  });
  // the button beside Search: a command window in the open project's folder (else the home folder),
  // started from this process – what a utility process starts may end with it
  ipcMain.handle('openTerminal', async (_e, path) => {
    const t = await import(pathToFileURL(join(here, 'core', 'dist', 'src', 'desktop', 'terminal.js')).href);
    const dir = t.terminalFolder(typeof path === 'string' && path ? path : undefined);
    try {
      if (test) opened.push(`terminal:${dir}`);
      else t.openTerminal(t.terminalCommand(dir));
      return { ok: true, cwd: dir };
    } catch (e) {
      return { ok: false, cwd: dir, error: e instanceof Error ? e.message : String(e) };
    }
  });
  // an issue's work tree (or its project folder) in the system's file manager – to open it in an IDE from there
  ipcMain.handle('openFolder', async (_e, path) => {
    if (typeof path !== 'string' || !path || !existsSync(path)) return { ok: false, error: 'the folder is not there' };
    if (test) {
      opened.push(`folder:${path}`);
      return { ok: true };
    }
    const err = await shell.openPath(path);
    return err ? { ok: false, error: err } : { ok: true };
  });
  ipcMain.handle('copy', (_e, text) => {
    clipboard.writeText(String(text ?? ''));
    return true;
  });
  // the new version is downloaded and checked (src/desktop/update.ts): this app closes, the new exe
  // takes the place of the running one – which Windows allows only once it has ended – and starts
  ipcMain.handle('restartForUpdate', async () => {
    const st = await service.call('update.status');
    if (st?.state !== 'ready' || !st.exe || !st.pending) return false;
    if (st.busy && !test) {
      const r = await dialog.showMessageBox(win, { type: 'question', buttons: ['Cancel', 'Restart'], defaultId: 1, cancelId: 0, message: 'A task is running.', detail: 'It stops now and can be continued after the restart.' });
      if (r.response !== 1) return false;
    }
    // the UI tests: the exe is replaced, nothing is closed or started
    if (!test) live()?.hide();
    await applyUpdate(!test);
    if (test) {
      opened.push(`restart:${st.exe}`);
      return true;
    }
    app.releaseSingleInstanceLock();
    app.quit();
    return true;
  });
  ipcMain.handle('confirm', async (_e, message) => {
    if (test) return true;
    const r = await dialog.showMessageBox(win, { type: 'question', buttons: ['Cancel', 'OK'], defaultId: 1, cancelId: 0, message: String(message) });
    return r.response === 1;
  });

  const info = await service.call('app.info');
  Menu.setApplicationMenu(null);
  // no title bar of its own: the window is the app (frameless), with the system's minimise /
  // maximise / close buttons over its top right corner in the colours of the theme (--bg, --text)
  const BG = { dark: '#120F0E', light: '#FDFCFA' };
  const FG = { dark: '#EBE7DC', light: '#262521' };
  const theme = (t) => (t === 'light' ? 'light' : 'dark');
  const overlay = (t) => ({ color: BG[theme(t)], symbolColor: FG[theme(t)], height: 40 });
  nativeTheme.themeSource = theme(info.theme);
  ipcMain.handle('theme', (_e, t) => {
    nativeTheme.themeSource = theme(t);
    live()?.setBackgroundColor(BG[theme(t)]);
    live()?.setTitleBarOverlay?.(overlay(t));
    return true;
  });
  // the smallest window the layout holds (the rail, the middle, the right bar side by side) – never more than the screen
  const area = screen.getPrimaryDisplay().workAreaSize;
  const MIN = { w: Math.min(1100, area.width), h: Math.min(680, area.height) };
  win = new BrowserWindow({
    width: Math.max(MIN.w, Math.min(1440, area.width)),
    height: Math.max(MIN.h, Math.min(900, area.height)),
    minWidth: MIN.w,
    minHeight: MIN.h,
    title: 'Kurultay',
    backgroundColor: BG[theme(info.theme)],
    titleBarStyle: 'hidden',
    titleBarOverlay: overlay(info.theme),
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
  // the window keeps its smallest size also where the system lets a window without a frame be dragged smaller
  win.setMinimumSize(MIN.w, MIN.h);
  win.on('will-resize', (e, b) => { if (b.width < MIN.w || b.height < MIN.h) e.preventDefault(); });
  globalThis.__kurultayMinSize = MIN;
  win.once('ready-to-show', () => win.show());
  await win.loadFile(join(here, 'renderer', 'index.html'));
  service.resumeWatch();
}

app.on('second-instance', () => {
  if (quitting) return;
  const w = live();
  if (w) {
    if (w.isMinimized()) w.restore();
    w.focus();
    return;
  }
  // no window – an app whose window is gone but which did not end: it ends and starts again, so that a start opens
  // the app (and not nothing)
  if (!test) app.relaunch();
  app.quit();
});

/**
 * A downloaded update takes the place of the exe once this app has closed: from this process (a
 * utility process's children may end with it), by a script that waits for the exe to be free.
 */
async function applyUpdate(relaunch) {
  const st = await service.call('update.status').catch(() => undefined);
  if (st?.state !== 'ready' || !st.exe || !st.pending) return false;
  const update = await import(pathToFileURL(join(here, 'core', 'dist', 'src', 'desktop', 'update.js')).href);
  // the app ends only once the script runs outside it: what the app started ends with it
  await update.applyUpdate({ exe: st.exe, pending: st.pending, relaunch });
  await service.call('update.applied');
  return true;
}

let quitting = false;
app.on('before-quit', (e) => {
  if (quitting || !service) return;
  e.preventDefault();
  quitting = true;
  // "Later": the new version is put in place when the app closes, and opens the next time
  // a running task stops cleanly: its session can be continued later
  // the window goes at once: putting the update in place may wait for a slow PowerShell, out of sight
  live()?.hide();
  // whatever happens on the way out, the app ends: one left without its window keeps the next start from opening
  setTimeout(() => app.exit(0), 90_000).unref?.();
  void (test ? Promise.resolve() : applyUpdate(false).catch(() => undefined))
    .then(() => service.dispose())
    .finally(() => app.quit());
});
app.on('window-all-closed', () => app.quit());

/** the new exe of an update: the lock of the old one, once it has closed */
async function waitForLock() {
  for (let i = 0; !single && afterUpdate && i < 60; i++) {
    await new Promise((r) => setTimeout(r, 250));
    single = app.requestSingleInstanceLock();
  }
  return single;
}

app.whenReady().then(async () => {
  if (!(await waitForLock())) return app.quit();
  await start();
}).catch((e) => {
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
