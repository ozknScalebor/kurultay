import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createWriteStream, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { errorMessage } from '../util/async.js';

/**
 * Updates of the desktop app (the portable Kurultay.exe). A small JSON file next to the exe on
 * the download server says which version is there:
 *
 *   {"version": "0.3.12", "exe": "Kurultay.exe", "sha256": "…", "size": 97508046, "notes": "…"}
 *
 * The app reads it when it opens (and every few hours). A newer version is downloaded next to the
 * running exe ("Kurultay.exe.download") and checked (size, SHA-256). The running portable exe keeps
 * its own file open, so the new one takes its place when the app closes: "Restart now" closes it
 * and starts the new one, otherwise the new one is there at the next start.
 *
 * The server may want a sign-in (a Confluence or Jira attachment): every request is tried without
 * one first, then with the token as "Authorization: Bearer" (a personal access token), then as
 * user name and token (Basic).
 */

export interface UpdateManifest {
  version: string;
  /** the exe's address, relative to the manifest's address or a full URL */
  exe: string;
  sha256: string;
  size: number;
  notes?: string;
  published?: string;
}

export interface UpdateAuth {
  token?: string;
  user?: string;
}

type Fetch = typeof fetch;
type Via = 'anonymous' | 'bearer' | 'basic';

/** -1, 0, 1 like a sort: "0.3.10" > "0.3.9"; a pre-release ("0.4.0-rc.1") is older than its release. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const [core = '', pre] = v.trim().replace(/^v/i, '').split(/-(.*)/s);
    return { nums: core.split('.').map((x) => Number.parseInt(x, 10) || 0), pre };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d) return Math.sign(d);
  }
  if (x.pre === y.pre) return 0;
  if (x.pre === undefined) return 1;
  if (y.pre === undefined) return -1;
  return x.pre.localeCompare(y.pre, 'en', { numeric: true }) < 0 ? -1 : 1;
}

/** The manifest, checked: a missing or wrong field is named in the error. */
export function parseManifest(text: string): UpdateManifest {
  let v: unknown;
  try {
    v = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error(`the update file is not JSON: ${text.trim().slice(0, 80)}`);
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('the update file is not a JSON object');
  const o = v as Record<string, unknown>;
  const version = typeof o.version === 'string' ? o.version.trim().replace(/^v/i, '') : '';
  if (!/^\d+(\.\d+)*(-[\w.]+)?$/.test(version)) throw new Error('the update file has no "version" such as "0.3.12"');
  const exe = typeof o.exe === 'string' && o.exe.trim() ? o.exe.trim() : 'Kurultay.exe';
  const sha256 = typeof o.sha256 === 'string' ? o.sha256.trim().toLowerCase() : '';
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error('the update file has no "sha256" of the exe');
  const size = typeof o.size === 'number' ? o.size : Number(o.size);
  if (!Number.isSafeInteger(size) || size <= 0) throw new Error('the update file has no "size" of the exe');
  return {
    version,
    exe,
    sha256,
    size,
    ...(typeof o.notes === 'string' && o.notes.trim() ? { notes: o.notes.trim() } : {}),
    ...(typeof o.published === 'string' ? { published: o.published } : {}),
  };
}

/** The exe's address: relative to the manifest's (same folder), or as written. */
export function exeUrl(manifestUrl: string, m: Pick<UpdateManifest, 'exe'>): string {
  return new URL(m.exe, manifestUrl).href;
}

/** What a server answers when it wants a sign-in: 401/403, or a (login) web page instead of the file. */
function wantsLogin(res: Response): boolean {
  if (res.status === 401 || res.status === 403) return true;
  return res.ok && /text\/html/i.test(res.headers.get('content-type') ?? '');
}

const authHeader = (via: Via, auth: UpdateAuth): Record<string, string> =>
  via === 'bearer' ? { Authorization: `Bearer ${auth.token}` } : via === 'basic' ? { Authorization: `Basic ${Buffer.from(`${auth.user}:${auth.token}`).toString('base64')}` } : {};

/**
 * GET with the sign-in the server wants: without one, then the token (Bearer), then user name and
 * token (Basic). `first` starts with the way that worked before (the exe after the manifest).
 */
export async function fetchWithLogin(url: string, auth: UpdateAuth, opts: { fetchImpl?: Fetch; signal?: AbortSignal; first?: Via } = {}): Promise<{ res: Response; via: Via }> {
  const f = opts.fetchImpl ?? fetch;
  const ways: Via[] = ['anonymous'];
  if (auth.token) ways.push('bearer');
  if (auth.token && auth.user) ways.push('basic');
  if (opts.first && ways.includes(opts.first)) ways.sort((a, b) => Number(b === opts.first) - Number(a === opts.first));
  let last: Response | undefined;
  for (const via of ways) {
    const res = await f(url, { headers: authHeader(via, auth), redirect: 'follow', signal: opts.signal });
    if (!wantsLogin(res)) {
      if (!res.ok) throw new Error(`${url}: HTTP ${res.status}${res.status === 404 ? ' – no such file' : ''}`);
      return { res, via };
    }
    await res.body?.cancel().catch(() => undefined);
    last = res;
  }
  const code = last && last.status >= 400 ? `HTTP ${last.status}` : 'a sign-in page';
  if (!auth.token) throw new Error(`${url} wants a sign-in (${code}): set the CONFLUENCE_TOKEN environment variable to a personal access token (or "update.token" in settings.json)`);
  throw new Error(`${url} did not take the token (${code}): check CONFLUENCE_TOKEN${auth.user ? '' : ' – or the Jira user name for a sign-in with user name and token'}`);
}

/** Read the manifest. */
export async function fetchManifest(url: string, auth: UpdateAuth, opts: { fetchImpl?: Fetch; signal?: AbortSignal } = {}): Promise<{ manifest: UpdateManifest; via: Via }> {
  const { res, via } = await fetchWithLogin(url, auth, opts);
  const text = await res.text();
  // a page of HTML with another content type: a sign-in the server did not mark as one
  if (/^\s*</.test(text)) throw new Error(`${url} answered with a web page, not the update file – a sign-in may be needed: set CONFLUENCE_TOKEN`);
  return { manifest: parseManifest(text), via };
}

/**
 * Download the exe to `dest`: to "<dest>.part" first, checked against the manifest's size and
 * SHA-256, then renamed. A wrong file never takes the name.
 */
export async function downloadExe(url: string, dest: string, m: Pick<UpdateManifest, 'size' | 'sha256'>, auth: UpdateAuth, opts: { fetchImpl?: Fetch; signal?: AbortSignal; first?: Via; onProgress?: (done: number, total: number) => void } = {}): Promise<void> {
  const { res } = await fetchWithLogin(url, auth, opts);
  const part = `${dest}.part`;
  const hash = createHash('sha256');
  let done = 0;
  const out = createWriteStream(part);
  let failed: unknown;
  const closed = new Promise<void>((resolve, reject) => {
    out.on('close', resolve);
    out.on('error', (e) => {
      failed = e;
      reject(e);
    });
  });
  // an error of the file (a folder that cannot be written) is thrown where it is awaited
  closed.catch(() => undefined);
  try {
    // the file is opened before the download is read: a folder that cannot be written fails here
    await new Promise<void>((resolve, reject) => {
      out.once('open', () => resolve());
      out.once('error', reject);
    });
    if (!res.body) throw new Error(`${url}: the answer is empty`);
    const reader = res.body.getReader();
    for (;;) {
      const { done: end, value } = await reader.read();
      if (end) break;
      if (failed) throw failed;
      hash.update(value);
      done += value.length;
      if (done > m.size) throw new Error(`the download is larger than the update file says (${m.size} bytes)`);
      if (!out.write(value)) await new Promise<void>((r) => out.once('drain', () => r()));
      opts.onProgress?.(done, m.size);
    }
    out.end();
    await closed;
    if (done !== m.size) throw new Error(`the download has ${done} bytes, the update file says ${m.size}`);
    const sum = hash.digest('hex');
    if (sum !== m.sha256) throw new Error(`the download's SHA-256 (${sum.slice(0, 12)}…) is not the one of the update file (${m.sha256.slice(0, 12)}…)`);
    renameSync(part, dest);
  } catch (e) {
    await res.body?.cancel().catch(() => undefined);
    out.destroy();
    await closed.catch(() => undefined);
    rmSync(part, { force: true });
    throw e;
  }
}

/**
 * The script that puts the new exe in place on Windows once the app has closed. The portable exe
 * keeps its own file open while it runs (the stub that unpacks the app reads from it), so it can be
 * neither renamed nor overwritten until it ends: the script tries again every second, for up to 5
 * minutes, then starts the new exe when asked. The paths come in environment variables – the
 * script itself is ASCII, so a user name with "ö" or a space in it changes nothing.
 */
export const WINDOWS_UPDATE_SCRIPT = [
  '@echo off',
  'set /a n=0',
  ':again',
  'move /y "%KURULTAY_UPD_SRC%" "%KURULTAY_UPD_DST%" >nul 2>&1',
  'if not errorlevel 1 goto moved',
  'set /a n+=1',
  'if %n% geq 300 goto end',
  'ping -n 2 127.0.0.1 >nul',
  'goto again',
  ':moved',
  'if "%KURULTAY_UPD_RUN%"=="1" start "" "%KURULTAY_UPD_DST%" --kurultay-updated',
  ':end',
  'del "%~f0"',
  '',
].join('\r\n');

/**
 * Put the downloaded exe (`pending`) in the place of `exe`, and start it when `relaunch`. On
 * Windows a detached script does it after the app has closed (see WINDOWS_UPDATE_SCRIPT); called
 * from the app's main process, which no job object of a utility process ends with the app. Elsewhere
 * a running file can be replaced at once.
 */
export function applyUpdate(o: { exe: string; pending: string; relaunch: boolean; platform?: NodeJS.Platform; spawnImpl?: typeof spawn; tmp?: string }): void {
  const sp = o.spawnImpl ?? spawn;
  if ((o.platform ?? process.platform) !== 'win32') {
    renameSync(o.pending, o.exe);
    if (o.relaunch) sp(o.exe, ['--kurultay-updated'], { detached: true, stdio: 'ignore' }).unref();
    return;
  }
  const script = join(o.tmp ?? tmpdir(), `kurultay-update-${process.pid}-${Date.now()}.cmd`);
  writeFileSync(script, WINDOWS_UPDATE_SCRIPT);
  sp(process.env.ComSpec || 'cmd.exe', ['/d', '/c', script], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: { ...process.env, KURULTAY_UPD_SRC: o.pending, KURULTAY_UPD_DST: o.exe, KURULTAY_UPD_RUN: o.relaunch ? '1' : '0', KURULTAY_UPDATED: '1' },
  }).unref();
}

/** Delete what earlier updates left next to the exe (".old", a broken ".part"); a locked file stays. */
export function cleanupUpdate(current: string): string[] {
  const dir = dirname(current);
  const name = basename(current);
  const gone: string[] = [];
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return gone;
  }
  for (const e of entries) {
    if (!e.startsWith(`${name}.old`) && !e.startsWith(`${name}.download`)) continue;
    try {
      rmSync(join(dir, e), { force: true });
      gone.push(e);
    } catch {
      /* still in use: next time */
    }
  }
  return gone;
}

export type UpdateState = 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'ready' | 'applied' | 'error';

export interface UpdateStatus {
  state: UpdateState;
  /** the running version */
  current: string;
  /** the version on the server */
  latest?: string;
  notes?: string;
  /** 0–1 while downloading */
  progress?: number;
  error?: string;
  checkedAt?: string;
  /** the exe that is replaced (the portable Kurultay.exe); without one the app is told, not updated */
  exe?: string;
  /** the checked download that takes the exe's place when the app closes ("ready") */
  pending?: string;
  url: string;
}

export interface UpdaterOptions {
  current: string;
  /** the running exe, when this build can replace itself */
  exe?: string;
  settings: () => { url: string; auth: UpdateAuth };
  fetchImpl?: Fetch;
  onChange?: () => void;
}

/** One updater per app: one check at a time, a downloaded version is not downloaded again. */
export class Updater {
  private st: UpdateStatus;
  private running?: Promise<UpdateStatus>;
  private lastProgress = 0;

  constructor(private readonly o: UpdaterOptions) {
    this.st = { state: 'idle', current: o.current, url: '', ...(o.exe ? { exe: o.exe } : {}) };
    if (o.exe) cleanupUpdate(o.exe);
  }

  status(): UpdateStatus {
    return { ...this.st };
  }

  check(signal?: AbortSignal): Promise<UpdateStatus> {
    this.running ??= this.run(signal).finally(() => (this.running = undefined));
    return this.running;
  }

  /** the app put the download in place (or will, when it has closed): nothing more to do this time */
  applied(): UpdateStatus {
    if (this.st.state === 'ready') this.set({ state: 'applied', pending: undefined });
    return this.status();
  }

  private set(s: Partial<UpdateStatus>, replace = false): void {
    this.st = replace ? ({ current: this.o.current, url: this.st.url, ...(this.o.exe ? { exe: this.o.exe } : {}), ...s } as UpdateStatus) : { ...this.st, ...s };
    this.o.onChange?.();
  }

  private async run(signal?: AbortSignal): Promise<UpdateStatus> {
    // a version waiting for the restart (or put in place) is not checked again
    if (this.st.state === 'ready' || this.st.state === 'applied') return this.status();
    const { url, auth } = this.o.settings();
    this.st.url = url;
    if (!url) {
      this.set({ state: 'error', error: 'no address for updates: set "update.url" in Settings › General' }, true);
      return this.status();
    }
    this.set({ state: 'checking', latest: this.st.latest, checkedAt: this.st.checkedAt }, true);
    try {
      const { manifest: m, via } = await fetchManifest(url, auth, { fetchImpl: this.o.fetchImpl, signal });
      const at = new Date().toISOString();
      const notes = m.notes ? { notes: m.notes } : {};
      if (compareVersions(m.version, this.o.current) <= 0) {
        this.set({ state: 'current', latest: m.version, checkedAt: at, ...notes }, true);
        return this.status();
      }
      if (!this.o.exe) {
        this.set({ state: 'available', latest: m.version, checkedAt: at, ...notes }, true);
        return this.status();
      }
      this.lastProgress = 0;
      this.set({ state: 'downloading', latest: m.version, checkedAt: at, progress: 0, ...notes }, true);
      const exe = this.o.exe;
      const dest = `${exe}.download`;
      await downloadExe(exeUrl(url, m), dest, m, auth, {
        fetchImpl: this.o.fetchImpl,
        signal,
        first: via,
        onProgress: (done, total) => {
          const p = Math.floor((done / total) * 100) / 100;
          if (p - this.lastProgress < 0.05 && done < total) return;
          this.lastProgress = p;
          this.set({ progress: p });
        },
      });
      // the running exe cannot be replaced while it runs: it is, when the app closes or restarts
      this.set({ state: 'ready', latest: m.version, checkedAt: at, pending: dest, ...notes }, true);
    } catch (e) {
      this.set({ state: 'error', latest: this.st.latest, checkedAt: new Date().toISOString(), error: errorMessage(e) }, true);
    }
    return this.status();
  }
}

