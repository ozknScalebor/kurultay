import { createHash } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, createReadStream, createWriteStream, existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { errorMessage } from '../util/async.js';
import { extractEntry, pickEntry, zipEntries } from '../util/unzip.js';

/**
 * Updates of the desktop app (the portable Kurultay.exe). A small JSON file next to the exe on
 * the download server says which version is there:
 *
 *   {"version": "0.3.12", "exe": "Kurultay.exe", "sha256": "…", "size": 97508046, "notes": "…",
 *    "parts": [{"file": "Kurultay.zip.001", "size": 41943040, "sha256": "…"}, …]}
 *
 * The app reads it when it opens (and every few hours). A newer version is downloaded next to the
 * running exe ("Kurultay.exe.download") and checked (size, SHA-256). With "parts" the exe comes
 * zipped and cut into parts (an attachment may not be that large): each part is downloaded by its
 * name next to the JSON file and checked, they are joined into the zip, and the exe is taken out. The running portable exe keeps
 * its own file open, so the new one takes its place when the app closes: "Restart now" closes it
 * and starts the new one, otherwise the new one is there at the next start.
 *
 * The server may want a sign-in (a Confluence or Jira attachment): every request is tried without
 * one first, then with the token as "Authorization: Bearer" (a personal access token), then as
 * user name and token (Basic).
 */

/** one part of a zipped update: its file (next to the manifest, or a full URL), size and SHA-256 */
export interface UpdatePart {
  file: string;
  size: number;
  sha256: string;
}

export interface UpdateManifest {
  version: string;
  /** the exe's address, relative to the manifest's address or a full URL – with `parts`: its name in the zip */
  exe: string;
  /** of the exe itself (also when it comes zipped in parts) */
  sha256: string;
  size: number;
  /**
   * the exe zipped and cut into parts (an attachment may not be that large): downloaded one after
   * the other – each checked –, joined into the zip, and the exe taken out of it
   */
  parts?: UpdatePart[];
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
  let parts: UpdatePart[] | undefined;
  if (o.parts !== undefined) {
    if (!Array.isArray(o.parts) || !o.parts.length) throw new Error('the update file\'s "parts" is not a list of parts');
    parts = o.parts.map((x, i) => {
      const q = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
      const file = typeof q.file === 'string' ? q.file.trim() : typeof q.url === 'string' ? q.url.trim() : '';
      const psize = typeof q.size === 'number' ? q.size : Number(q.size);
      const psha = typeof q.sha256 === 'string' ? q.sha256.trim().toLowerCase() : '';
      if (!file) throw new Error(`part ${i + 1} of the update file has no "file"`);
      if (!Number.isSafeInteger(psize) || psize <= 0) throw new Error(`part ${i + 1} (${file}) has no "size"`);
      if (!/^[0-9a-f]{64}$/.test(psha)) throw new Error(`part ${i + 1} (${file}) has no "sha256"`);
      return { file, size: psize, sha256: psha };
    });
  }
  return {
    version,
    exe,
    sha256,
    size,
    ...(parts ? { parts } : {}),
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
  if (!auth.token) throw new SignInRefused(code, `${url} wants a sign-in (${code}): set the CONFLUENCE_TOKEN environment variable to a personal access token (or "update.token" in settings.json)`);
  throw new SignInRefused(code, `${url} did not take the token (${code}): check CONFLUENCE_TOKEN${auth.user ? '' : ' – or the Jira user name for a sign-in with user name and token'}`);
}

/** The server wanted a sign-in and took none of the ways tried; code: "HTTP 401", "a sign-in page" */
export class SignInRefused extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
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
 * Download the parts of a zipped update one after the other into one file `<dest>.zip` – each part
 * checked against its size and SHA-256 (a wrong one is named) –, take the exe out of the zip, and
 * check it like a whole exe (size, SHA-256) before it takes the name `dest`. Nothing but `dest` is
 * left: the zip and a broken try are deleted.
 */
export async function downloadParts(manifestUrl: string, dest: string, m: Pick<UpdateManifest, 'exe' | 'size' | 'sha256'> & { parts: UpdatePart[] }, auth: UpdateAuth, opts: { fetchImpl?: Fetch; signal?: AbortSignal; first?: Via; onProgress?: (done: number, total: number) => void } = {}): Promise<void> {
  const zip = `${dest}.zip`;
  const out = createWriteStream(zip);
  const total = m.parts.reduce((n, p) => n + p.size, 0);
  let done = 0;
  let first = opts.first;
  const closed = new Promise<void>((resolve, reject) => {
    out.on('close', resolve);
    out.on('error', reject);
  });
  closed.catch(() => undefined);
  try {
    await new Promise<void>((resolve, reject) => {
      out.once('open', () => resolve());
      out.once('error', reject);
    });
    for (const [i, part] of m.parts.entries()) {
      const url = new URL(part.file, manifestUrl).href;
      const name = `part ${i + 1} of ${m.parts.length} (${part.file})`;
      const { res, via } = await fetchWithLogin(url, auth, { fetchImpl: opts.fetchImpl, signal: opts.signal, first }).catch((e: unknown) => {
        // the same sign-in was taken for the update file (and the parts before): a refusal now is a part that is
        // not there – Confluence answers an attachment that does not exist with 401, not 404
        if (e instanceof SignInRefused && first) throw new Error(`${name} is not on the server: it answered ${e.code} to the sign-in it took for ${i ? 'the parts before it' : 'the update file'} – upload all ${m.parts.length} parts next to the update file (${m.parts.map((p) => p.file).join(', ')})`);
        throw e;
      });
      first = via;
      if (!res.body) throw new Error(`${name}: the answer is empty`);
      const hash = createHash('sha256');
      let got = 0;
      const reader = res.body.getReader();
      try {
        for (;;) {
          const { done: end, value } = await reader.read();
          if (end) break;
          got += value.length;
          if (got > part.size) throw new Error(`${name} is larger than the update file says (${part.size} bytes)`);
          hash.update(value);
          if (!out.write(value)) await new Promise<void>((r) => out.once('drain', () => r()));
          done += value.length;
          opts.onProgress?.(done, total);
        }
      } catch (e) {
        await res.body.cancel().catch(() => undefined);
        throw e;
      }
      if (got !== part.size) throw new Error(`${name} has ${got} bytes, the update file says ${part.size}`);
      const sum = hash.digest('hex');
      if (sum !== part.sha256) throw new Error(`${name}: its SHA-256 (${sum.slice(0, 12)}…) is not the one of the update file (${part.sha256.slice(0, 12)}…) – upload the parts of one version together`);
    }
    out.end();
    await closed;
    // the exe out of the zip, checked like a whole one
    const entry = pickEntry(await zipEntries(zip), m.exe);
    if (!entry) throw new Error(`the zip of the update has no ${m.exe}`);
    const part = `${dest}.part`;
    try {
      await extractEntry(zip, entry, part);
      const bytes = statSync(part).size;
      if (bytes !== m.size) throw new Error(`the exe in the zip has ${bytes} bytes, the update file says ${m.size}`);
      const sum = createHash('sha256');
      await pipeline(createReadStream(part), sum);
      const hex = sum.digest('hex');
      if (hex !== m.sha256) throw new Error(`the SHA-256 of the exe in the zip (${hex.slice(0, 12)}…) is not the one of the update file (${m.sha256.slice(0, 12)}…)`);
      renameSync(part, dest);
    } finally {
      rmSync(part, { force: true });
    }
  } catch (e) {
    out.destroy();
    await closed.catch(() => undefined);
    throw e;
  } finally {
    rmSync(zip, { force: true });
  }
}

/**
 * The script that puts the new exe in place on Windows once the app has closed (PowerShell). The
 * portable exe keeps its own file open while it runs – and after the app has closed, while it
 * deletes what it unpacked into %TEMP%, which an antivirus can make take minutes – so it can be
 * neither renamed nor overwritten until then: the script tries again every second, for up to 15
 * minutes, then starts the new exe when asked. It waits within itself (Start-Sleep): a waiting
 * program of its own – the ping of the cmd script before – opened a console window each second,
 * as a process started apart from the app has no console to share. What it did is written next to
 * the exe (Kurultay.exe.update.log). The paths come in environment variables, so a user name with
 * "ö" or a space in it changes nothing. Once replaced, Windows is told to draw its icons again
 * (ie4uinit -show): Explorer keeps an exe's icon by its path, and the new exe in the same place kept
 * showing the old version's icon until that cache was cleared by hand.
 */
export const WINDOWS_UPDATE_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '$src = $env:KURULTAY_UPD_SRC',
  '$dst = $env:KURULTAY_UPD_DST',
  '$log = "$dst.update.log"',
  // (tried again for a second: while something reads the log – a virus scanner, the app – it cannot be written, and the line was lost)
  "function Say([string]$m) { for ($i = 0; $i -lt 20; $i++) { try { Add-Content -LiteralPath $log -Value ((Get-Date).ToString('yyyy-MM-dd HH:mm:ss') + ' ' + $m) -Encoding UTF8; return } catch { Start-Sleep -Milliseconds 50 } } }",
  "Say 'waiting for the exe to be free'",
  '$until = (Get-Date).AddMinutes(15)',
  '$n = 0',
  '$moved = $false',
  'while ((Get-Date) -lt $until) {',
  '  try { Move-Item -LiteralPath $src -Destination $dst -Force; $moved = $true; break }',
  "  catch { $n++; if ($n -eq 1 -or $n % 60 -eq 0) { Say (\"still in use (\" + $n + \"): \" + $_.Exception.Message) } }",
  '  Start-Sleep -Seconds 1',
  '}',
  "if (-not $moved) { Say 'gave up: the exe stayed in use for 15 minutes - start Kurultay again'; exit 1 }",
  "Say ('replaced after ' + $n + ' tries')",
  "$ie = Join-Path $env:SystemRoot 'System32\\ie4uinit.exe'",
  "try { if (Test-Path -LiteralPath $ie) { Start-Process -FilePath $ie -ArgumentList '-show' -WindowStyle Hidden; Say 'icons: asked Windows to draw them again' } else { Say 'icons: no ie4uinit here' } } catch { Say ('icons: ' + $_.Exception.Message) }",
  "if ($env:KURULTAY_UPD_RUN -eq '1') { Start-Process -FilePath $dst -ArgumentList '--kurultay-updated'; Say 'started' }",
  '',
].join('\r\n');

/** the same in cmd, when PowerShell cannot be started (it is blocked): it waits with ping, whose window shows */
export const WINDOWS_UPDATE_CMD = [
  '@echo off',
  // started by the app it is in the app's job and ends with it: it starts itself again, out of the job (see applyUpdate)
  'if not "%KURULTAY_UPD_OUT%"=="1" (set KURULTAY_UPD_OUT=1& start "" /b cmd /d /c "%~f0"& exit /b 0)',
  'set /a n=0',
  ':again',
  'move /y "%KURULTAY_UPD_SRC%" "%KURULTAY_UPD_DST%" >nul 2>&1',
  'if not errorlevel 1 goto moved',
  'set /a n+=1',
  'if %n% geq 900 goto end',
  'ping -n 2 127.0.0.1 >nul',
  'goto again',
  ':moved',
  // the icon Explorer keeps for this path is the old version's: drawn again (see WINDOWS_UPDATE_SCRIPT)
  'if exist "%SystemRoot%\\System32\\ie4uinit.exe" start "" /b "%SystemRoot%\\System32\\ie4uinit.exe" -show',
  'if "%KURULTAY_UPD_RUN%"=="1" start "" "%KURULTAY_UPD_DST%" --kurultay-updated',
  ':end',
  'del "%~f0"',
  '',
].join('\r\n');

/**
 * A line in the update's log next to the exe (Kurultay.exe.update.log), as the script writes it: what the app did
 * to put the new exe in place, so a failed update says where it stopped – also when the script never ran.
 */
export function updateLog(exe: string, message: string): void {
  try {
    const t = new Date();
    const p = (n: number) => String(n).padStart(2, '0');
    appendFileSync(`${exe}.update.log`, `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())} ${p(t.getHours())}:${p(t.getMinutes())}:${p(t.getSeconds())} ${message}\r\n`);
  } catch {
    /* a folder that cannot be written: the update goes on */
  }
}

/**
 * Why the last update was not put in place, at the next start: its download is still next to the exe. The last
 * lines of its log say where it stopped; no log: the app did not start it (it was ended before it closed).
 */
export function notApplied(exe: string): string | undefined {
  if (!existsSync(`${exe}.download`)) return undefined;
  let lines: string[] = [];
  try {
    lines = readFileSync(`${exe}.update.log`, 'utf8').trim().split(/\r?\n/).filter(Boolean);
  } catch {
    return 'the app did not start putting it in place (it was ended before it closed) – nothing was written';
  }
  const last = lines.at(-1)?.replace(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d /, '') ?? '';
  return last ? `${last} (${basename(exe)}.update.log)` : 'its log is empty';
}

/** PowerShell's -EncodedCommand: the script as UTF-16LE in base64 (no file, nothing to quote) */
export const encodedCommand = (script: string) => Buffer.from(script, 'utf16le').toString('base64');

/**
 * What the app starts: a PowerShell that starts the update script in a PowerShell of its own and ends.
 * Node (libuv) puts every process it starts, but a detached one, in a job object that ends them all
 * when the app ends – the update script with it, before the exe was free. The job lets the processes
 * in it start others outside it ("silent breakaway"): the script runs in such a one, hidden.
 */
export const WINDOWS_UPDATE_LAUNCHER = [
  "$ErrorActionPreference = 'Stop'",
  'try {',
  "  Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -WindowStyle Hidden -ArgumentList @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-EncodedCommand', '" +
    encodedCommand(WINDOWS_UPDATE_SCRIPT) +
    "')",
  '} catch {',
  "  try { Add-Content -LiteralPath \"$env:KURULTAY_UPD_DST.update.log\" -Value ((Get-Date).ToString('yyyy-MM-dd HH:mm:ss') + ' could not start the update: ' + $_.Exception.Message) -Encoding UTF8 } catch {}",
  '  exit 1',
  '}',
  '',
].join('\r\n');

/**
 * Put the downloaded exe (`pending`) in the place of `exe`, and start it when `relaunch`. On
 * Windows a hidden PowerShell does it after the app has closed (see WINDOWS_UPDATE_SCRIPT); called from
 * the app's main process, which no job object of a utility process ends with the app. Not "detached":
 * on Windows that starts it without a console, and a PowerShell without one ends at once (exit 0) without
 * running the script; a cmd without one opens a window for every console program it runs (ping). It gets
 * a console of its own, hidden; it outlives the app only out of the job Node puts it in, so a
 * launcher starts it outside the job (WINDOWS_UPDATE_LAUNCHER; the cmd script starts itself again). It
 * resolves once the launcher has ended (or after `waitMs`, 3 minutes): the app may end only then.
 * Elsewhere a running file can be replaced at once.
 */
export function applyUpdate(o: { exe: string; pending: string; relaunch: boolean; platform?: NodeJS.Platform; spawnImpl?: typeof spawn; tmp?: string; waitMs?: number }): Promise<void> {
  const sp = o.spawnImpl ?? spawn;
  if ((o.platform ?? process.platform) !== 'win32') {
    renameSync(o.pending, o.exe);
    if (o.relaunch) sp(o.exe, ['--kurultay-updated'], { detached: true, stdio: 'ignore' }).unref();
    return Promise.resolve();
  }
  const env = { ...process.env, KURULTAY_UPD_SRC: o.pending, KURULTAY_UPD_DST: o.exe, KURULTAY_UPD_RUN: o.relaunch ? '1' : '0', KURULTAY_UPDATED: '1' };
  const say = (m: string) => updateLog(o.exe, m);
  say(`the app puts ${basename(o.pending)} in place of ${basename(o.exe)}${o.relaunch ? ' and starts it' : ''}: starting PowerShell`);
  const opts = { detached: false, stdio: 'ignore' as const, windowsHide: true, env };
  // the app may end once the launcher has ended: the script runs outside the app's job by then
  return new Promise<void>((resolve) => {
    // not unref'd: the app waits for the launcher (a Node app with nothing else to do would end before it)
    // PowerShell may take long to start on a machine whose antivirus looks at it first: the app (its window gone)
    // waits for it up to 3 minutes – ended before, the launcher ends with the app and nothing is put in place
    const timer = setTimeout(() => (say('the launcher did not end in time – the app closes anyway'), resolve()), o.waitMs ?? 180_000);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    const ended = (c: ChildProcess) => {
      c.once?.('exit', done);
      c.once?.('error', done);
    };
    let fellBack = false;
    const cmdScript = () => {
      if (fellBack) return;
      fellBack = true;
      try {
        const script = join(o.tmp ?? tmpdir(), `kurultay-update-${process.pid}-${Date.now()}.cmd`);
        writeFileSync(script, WINDOWS_UPDATE_CMD);
        say(`trying the cmd script instead (${script})`);
        const c = sp(process.env.ComSpec || 'cmd.exe', ['/d', '/c', script], opts);
        c.once?.('error', (e: unknown) => say(`cmd could not be started: ${e instanceof Error ? e.message : String(e)}`));
        c.once?.('exit', (code: number | null) => say(`the cmd launcher ended (${code})`));
        ended(c);
      } catch (e) {
        say(`the cmd script could not be written or started: ${e instanceof Error ? e.message : String(e)}`);
        done();
      }
    };
    const ps = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = sp(ps, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-EncodedCommand', encodedCommand(WINDOWS_UPDATE_LAUNCHER)], opts);
    // PowerShell could not be started (removed), or could not start the script (blocked by policy): the cmd script does it
    child.once?.('error', (e: unknown) => (say(`PowerShell could not be started: ${e instanceof Error ? e.message : String(e)}`), cmdScript()));
    child.once?.('exit', (code) => (say(`the PowerShell launcher ended (${code})${code === 0 ? ' – the script runs now and waits for the exe' : ' – it could not start the script (blocked?)'}`), code === 0 ? done() : cmdScript()));
  });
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
    // the update script's log: gone once it says the new exe was put in place; kept when it gave up (why it did not start)
    if (e === `${name}.update.log`) {
      let last = '';
      try {
        last = readFileSync(join(dir, e), 'utf8').trim().split(/\r?\n/).pop() ?? '';
      } catch {
        continue;
      }
      if (!/ (started|replaced after \d+ tries)$/.test(last)) continue;
    } else if (!e.startsWith(`${name}.old`) && !e.startsWith(`${name}.download`)) continue;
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
  /** the last update was downloaded but not put in place: where it stopped (from its log) */
  notApplied?: string;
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

  /** why the last update was not put in place (read once, at the start) */
  private readonly failed?: string;

  constructor(private readonly o: UpdaterOptions) {
    this.st = { state: 'idle', current: o.current, url: '', ...(o.exe ? { exe: o.exe } : {}) };
    if (o.exe) {
      this.failed = notApplied(o.exe);
      if (this.failed) updateLog(o.exe, `started again with the update not in place – the next one tries anew`);
      cleanupUpdate(o.exe);
    }
  }

  status(): UpdateStatus {
    return { ...this.st, ...(this.failed ? { notApplied: this.failed } : {}) };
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
      const dl = {
        fetchImpl: this.o.fetchImpl,
        signal,
        first: via,
        onProgress: (done: number, total: number) => {
          const p = Math.floor((done / total) * 100) / 100;
          if (p - this.lastProgress < 0.05 && done < total) return;
          this.lastProgress = p;
          this.set({ progress: p });
        },
      };
      // zipped in parts (next to the update file): joined and unpacked; else the exe itself
      if (m.parts) await downloadParts(url, dest, { ...m, parts: m.parts }, auth, dl);
      else await downloadExe(exeUrl(url, m), dest, m, auth, dl);
      // the running exe cannot be replaced while it runs: it is, when the app closes or restarts
      this.set({ state: 'ready', latest: m.version, checkedAt: at, pending: dest, ...notes }, true);
    } catch (e) {
      this.set({ state: 'error', latest: this.st.latest, checkedAt: new Date().toISOString(), error: errorMessage(e) }, true);
    }
    return this.status();
  }
}

