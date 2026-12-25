import { strict as assert } from 'node:assert';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { applyUpdate, cleanupUpdate, compareVersions, encodedCommand, notApplied, updateLog, downloadExe, exeUrl, fetchManifest, fetchWithLogin, parseManifest, Updater, WINDOWS_UPDATE_CMD, WINDOWS_UPDATE_LAUNCHER, WINDOWS_UPDATE_SCRIPT, type UpdateStatus } from '../../src/desktop/update.js';
import { extractEntry, pickEntry, zipEntries } from '../../src/desktop/unzip.js';
import { deflateRawSync } from 'node:zlib';
import { EventEmitter } from 'node:events';
import { tmpProject } from '../helpers.js';

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const EXE = Buffer.from('MZ new version of Kurultay '.repeat(4000));
/** an exe that does not pack small (as a real one): the same bytes every run */
const NOISE = Buffer.concat(Array.from({ length: 2000 }, (_, i) => createHash('sha256').update(`kurultay ${i}`).digest()));
const manifest = (over: Record<string, unknown> = {}) => JSON.stringify({ version: '9.0.0', exe: 'Kurultay.exe', sha256: sha(EXE), size: EXE.length, notes: 'better', ...over });

type Login = 'none' | 'bearer' | 'basic' | 'page';

/**
 * A download server like a Confluence attachment: "none" serves everyone; "bearer" wants the
 * token; "basic" wants user name and token; "page" sends a sign-in web page (HTTP 200, HTML)
 * to a request without the token – what Confluence does for a page that is not public.
 */
function server(state: { login: Login; manifest: string; exe: Buffer; seen: string[]; parts?: Record<string, Buffer>; missingAs401?: boolean }) {
  const ok = (req: IncomingMessage) => {
    const a = req.headers.authorization ?? '';
    if (state.login === 'none') return true;
    if (state.login === 'bearer' || state.login === 'page') return a === 'Bearer tok';
    return a === `Basic ${Buffer.from('ozkan:tok').toString('base64')}`;
  };
  const s = createServer((req, res) => {
    const auth = req.headers.authorization?.split(' ')[0] ?? 'anonymous';
    state.seen.push(`${req.url} ${auth}`);
    // Confluence: an attachment that is not there is answered as a refused sign-in, whatever the token
    const asked = /^\/att\/(Kurultay\.zip[^?]*)/.exec(req.url ?? '')?.[1];
    if (state.missingAs401 && asked && !state.parts?.[asked]) return void res.writeHead(401, { 'content-type': 'text/plain' }).end('no');
    if (req.url === '/login.action') return void res.writeHead(200, { 'content-type': 'text/html;charset=UTF-8' }).end('<html>Log in</html>');
    if (!ok(req)) {
      if (state.login === 'page') return void res.writeHead(302, { location: '/login.action' }).end();
      return void res.writeHead(401, { 'content-type': 'text/plain' }).end('no');
    }
    if (req.url === '/att/Kurultay.json') return void res.writeHead(200, { 'content-type': 'application/json' }).end(state.manifest);
    if (req.url === '/att/Kurultay.exe') return void res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(state.exe);
    if (req.url === '/att/plain.json') return void res.writeHead(200, { 'content-type': 'application/octet-stream' }).end('<!DOCTYPE html><p>sign in</p>');
    // the parts of a zipped update, by their file names next to the update file (a query as Confluence adds it)
    const part = /^\/att\/([^?]+)/.exec(req.url ?? '')?.[1];
    if (part && state.parts?.[part]) return void res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(state.parts[part]);
    res.writeHead(404).end();
  });
  return s;
}

describe('updates: versions and the update file', () => {
  it('compares versions like releases', () => {
    assert.equal(compareVersions('0.3.10', '0.3.9'), 1);
    assert.equal(compareVersions('0.3.9', '0.3.10'), -1);
    assert.equal(compareVersions('v0.3.11', '0.3.11'), 0);
    assert.equal(compareVersions('0.4', '0.4.0'), 0);
    assert.equal(compareVersions('1.0.0', '0.99.99'), 1);
    // a pre-release is older than its release, and ordered among its kind
    assert.equal(compareVersions('0.4.0-rc.1', '0.4.0'), -1);
    assert.equal(compareVersions('0.4.0', '0.4.0-rc.1'), 1);
    assert.equal(compareVersions('0.4.0-rc.2', '0.4.0-rc.10'), -1);
    assert.equal(compareVersions('0.4.0-rc.10', '0.4.0-rc.2'), 1);
    assert.equal(compareVersions('0.4.0-rc.1', '0.3.99'), 1);
  });

  it('reads the update file and names what is wrong in it', () => {
    const m = parseManifest(`\uFEFF${manifest({ version: 'v9.0.0', exe: '', sha256: sha(EXE).toUpperCase(), size: String(EXE.length), published: '2026-12-10' })}`);
    assert.deepEqual(m, { version: '9.0.0', exe: 'Kurultay.exe', sha256: sha(EXE), size: EXE.length, notes: 'better', published: '2026-12-10' });
    assert.equal(parseManifest(manifest({ notes: '  ' })).notes, undefined);
    assert.throws(() => parseManifest('<html>'), /not JSON: <html>/);
    assert.throws(() => parseManifest('[1]'), /not a JSON object/);
    assert.throws(() => parseManifest('null'), /not a JSON object/);
    assert.throws(() => parseManifest(manifest({ version: 'latest' })), /"version"/);
    assert.throws(() => parseManifest(manifest({ version: 3 })), /"version"/);
    assert.throws(() => parseManifest(manifest({ sha256: 'abc' })), /"sha256"/);
    assert.throws(() => parseManifest(manifest({ sha256: undefined })), /"sha256"/);
    assert.throws(() => parseManifest(manifest({ size: 0 })), /"size"/);
    assert.throws(() => parseManifest(manifest({ size: 'big' })), /"size"/);
  });

  it('finds the exe next to the update file, or where the file says', () => {
    const u = 'https://jira.example/download/attachments/144161681/Kurultay.json';
    assert.equal(exeUrl(u, { exe: 'Kurultay.exe' }), 'https://jira.example/download/attachments/144161681/Kurultay.exe');
    assert.equal(exeUrl(`${u}?api=v2`, { exe: 'Kurultay.exe' }), 'https://jira.example/download/attachments/144161681/Kurultay.exe');
    assert.equal(exeUrl(u, { exe: 'https://files.example/k/Kurultay-0.4.0.exe' }), 'https://files.example/k/Kurultay-0.4.0.exe');
  });
});

describe('updates: the download server', () => {
  const state = { login: 'none' as Login, manifest: manifest(), exe: EXE, seen: [] as string[] };
  let srv: Server;
  let base = '';
  before(async () => {
    srv = server(state);
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  });
  after(() => new Promise<void>((r) => srv.close(() => r())));
  const reset = (login: Login) => {
    state.login = login;
    state.manifest = manifest();
    state.exe = EXE;
    state.seen = [];
  };

  it('reads without a sign-in first: a public file needs no token', async () => {
    reset('none');
    const r = await fetchManifest(`${base}/att/Kurultay.json`, { token: 'tok', user: 'ozkan' });
    assert.equal(r.via, 'anonymous');
    assert.equal(r.manifest.version, '9.0.0');
    assert.deepEqual(state.seen, ['/att/Kurultay.json anonymous']);
  });

  it('sends the token (Bearer) when the server wants a sign-in', async () => {
    reset('bearer');
    const r = await fetchManifest(`${base}/att/Kurultay.json`, { token: 'tok' });
    assert.equal(r.via, 'bearer');
    assert.deepEqual(state.seen, ['/att/Kurultay.json anonymous', '/att/Kurultay.json Bearer']);
  });

  it('takes a sign-in web page (redirect, HTML) for a request for a sign-in', async () => {
    reset('page');
    const r = await fetchManifest(`${base}/att/Kurultay.json`, { token: 'tok' });
    assert.equal(r.via, 'bearer');
    assert.deepEqual(state.seen, ['/att/Kurultay.json anonymous', '/login.action anonymous', '/att/Kurultay.json Bearer']);
  });

  it('sends user name and token (Basic) when the token alone is not taken', async () => {
    reset('basic');
    const r = await fetchManifest(`${base}/att/Kurultay.json`, { token: 'tok', user: 'ozkan' });
    assert.equal(r.via, 'basic');
    assert.deepEqual(state.seen.map((x) => x.split(' ')[1]), ['anonymous', 'Bearer', 'Basic']);
  });

  it('says what to set when there is no token or it is not taken', async () => {
    reset('bearer');
    await assert.rejects(fetchManifest(`${base}/att/Kurultay.json`, {}), /wants a sign-in \(HTTP 401\): set the CONFLUENCE_TOKEN/);
    reset('page');
    await assert.rejects(fetchManifest(`${base}/att/Kurultay.json`, {}), /wants a sign-in \(a sign-in page\)/);
    reset('basic');
    await assert.rejects(fetchManifest(`${base}/att/Kurultay.json`, { token: 'wrong' }), /did not take the token \(HTTP 401\): check CONFLUENCE_TOKEN – or the Jira user name/);
    await assert.rejects(fetchManifest(`${base}/att/Kurultay.json`, { token: 'wrong', user: 'ozkan' }), (e: Error) => /did not take the token/.test(e.message) && !/Jira user name/.test(e.message));
  });

  it('names a missing file and a web page that is not marked as one', async () => {
    reset('none');
    await assert.rejects(fetchManifest(`${base}/att/nothing.json`, {}), /HTTP 404 – no such file/);
    await assert.rejects(fetchManifest(`${base}/att/plain.json`, {}), /answered with a web page/);
    // another error than 404 has no hint
    const f = (async () => new Response('x', { status: 500 })) as typeof fetch;
    await assert.rejects(fetchWithLogin(`${base}/x`, {}, { fetchImpl: f }), (e: Error) => /HTTP 500$/.test(e.message));
  });

  it('starts with the sign-in that worked before', async () => {
    reset('bearer');
    const r = await fetchWithLogin(`${base}/att/Kurultay.exe`, { token: 'tok', user: 'ozkan' }, { first: 'bearer' });
    await r.res.body?.cancel();
    assert.deepEqual(state.seen, ['/att/Kurultay.exe Bearer']);
    // a way that is not possible (no user name for Basic) is not tried first
    reset('bearer');
    const r2 = await fetchWithLogin(`${base}/att/Kurultay.exe`, { token: 'tok' }, { first: 'basic' });
    await r2.res.body?.cancel();
    assert.deepEqual(state.seen.map((x) => x.split(' ')[1]), ['anonymous', 'Bearer']);
  });

  it('downloads the exe, checks size and SHA-256 and keeps no wrong file', async () => {
    reset('bearer');
    const dir = tmpProject({}, { prefix: 'k-upd-dl-' });
    const dest = join(dir, 'Kurultay.exe.download');
    const seen: number[] = [];
    await downloadExe(`${base}/att/Kurultay.exe`, dest, { size: EXE.length, sha256: sha(EXE) }, { token: 'tok' }, { onProgress: (d) => seen.push(d) });
    assert.deepEqual(readFileSync(dest), EXE);
    assert.equal(seen.at(-1), EXE.length);
    // a wrong SHA-256, a wrong size (larger, smaller): the download is deleted, nothing takes the name
    for (const [m, re] of [
      [{ size: EXE.length, sha256: sha('other') }, /SHA-256/],
      [{ size: EXE.length - 10, sha256: sha(EXE) }, /larger than the update file says/],
      [{ size: EXE.length + 10, sha256: sha(EXE) }, /has \d+ bytes, the update file says/],
    ] as const) {
      const d2 = join(dir, `x${seen.length}-${re.source.length}`);
      await assert.rejects(downloadExe(`${base}/att/Kurultay.exe`, d2, m, { token: 'tok' }), re);
      assert.equal(existsSync(d2), false);
      assert.equal(existsSync(`${d2}.part`), false);
    }
    // an answer without a body
    const empty = (async () => new Response(null, { status: 200 })) as typeof fetch;
    await assert.rejects(downloadExe('http://x/Kurultay.exe', join(dir, 'e'), { size: 1, sha256: sha('x') }, {}, { fetchImpl: empty }), /the answer is empty/);
    assert.equal(existsSync(join(dir, 'e.part')), false);
  });
});

describe('updates: putting the new exe in place', () => {
  const until = async (ok: () => boolean, ms: number, what: string) => {
    const t0 = Date.now();
    while (!ok()) {
      if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
      await new Promise((r) => setTimeout(r, 100));
    }
  };

  it('replaces the exe at once where a running file can be replaced, and starts it when asked', () => {
    const dir = tmpProject({ 'Kurultay.exe': 'old', 'Kurultay.exe.download': 'new' }, { prefix: 'k-upd-swap-' });
    const exe = join(dir, 'Kurultay.exe');
    const started: Array<[string, readonly string[]]> = [];
    const spawnImpl = ((cmd: string, args: readonly string[]) => {
      started.push([cmd, args]);
      return { unref: () => undefined };
    }) as unknown as typeof spawn;
    applyUpdate({ exe, pending: `${exe}.download`, relaunch: false, platform: 'linux', spawnImpl });
    assert.equal(readFileSync(exe, 'utf8'), 'new');
    assert.equal(existsSync(`${exe}.download`), false);
    assert.deepEqual(started, []);
    writeFileSync(`${exe}.download`, 'newer');
    applyUpdate({ exe, pending: `${exe}.download`, relaunch: true, platform: 'linux', spawnImpl });
    assert.equal(readFileSync(exe, 'utf8'), 'newer');
    assert.deepEqual(started, [[exe, ['--kurultay-updated']]]);
  });

  it('on Windows leaves it to a hidden PowerShell that runs after the app has closed – no console window, no file, the paths in its environment', () => {
    const tmp = tmpProject({}, { prefix: 'k-upd-script-' });
    const calls: Array<{ cmd: string; args: readonly string[]; opts: { env: NodeJS.ProcessEnv; detached: boolean; windowsHide: boolean } }> = [];
    const spawnImpl = ((cmd: string, args: readonly string[], opts: never) => {
      calls.push({ cmd, args, opts });
      return { unref: () => undefined, once: () => undefined };
    }) as unknown as typeof spawn;
    const exe = 'C:\\Users\\b.kurt\\Downloads\\Kurultay.exe';
    applyUpdate({ exe, pending: `${exe}.download`, relaunch: true, platform: 'win32', spawnImpl, tmp, waitMs: 1 });
    assert.equal(calls.length, 1);
    assert.match(calls[0].cmd, /[\\/]WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe$/);
    const at = calls[0].args.indexOf('-EncodedCommand');
    assert.deepEqual(calls[0].args.slice(0, at), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden']);
    assert.equal(Buffer.from(calls[0].args[at + 1], 'base64').toString('utf16le'), WINDOWS_UPDATE_LAUNCHER);
    // the launcher starts the script in a PowerShell of its own (out of the app's job), hidden, and nothing else
    const inner = /-EncodedCommand', '([A-Za-z0-9+/=]+)'/.exec(WINDOWS_UPDATE_LAUNCHER);
    assert.ok(inner, 'the script in the launcher');
    assert.equal(Buffer.from(inner[1], 'base64').toString('utf16le'), WINDOWS_UPDATE_SCRIPT);
    assert.match(WINDOWS_UPDATE_LAUNCHER, /Start-Process -FilePath \(Join-Path \$PSHOME 'powershell\.exe'\) -WindowStyle Hidden /);
    assert.doesNotMatch(WINDOWS_UPDATE_LAUNCHER, /-NoNewWindow|-Wait/);
    assert.match(WINDOWS_UPDATE_LAUNCHER, /^[\x20-\x7e\r\n]*$/);
    assert.ok(Buffer.from(WINDOWS_UPDATE_LAUNCHER, 'utf16le').toString('base64').length < 30_000, 'within the command line of Windows');
    // the cmd script starts itself again, out of the job, and that one does the work
    assert.match(WINDOWS_UPDATE_CMD, /^@echo off\r\nif not "%KURULTAY_UPD_OUT%"=="1" \(set KURULTAY_UPD_OUT=1& start "" \/b cmd \/d \/c "%~f0"& exit \/b 0\)\r\n/);
    assert.deepEqual(readdirSync(tmp), [], 'no script file');
    assert.equal(calls[0].opts.detached, false, 'a detached PowerShell has no console and ends without running the script');
    assert.equal(calls[0].opts.windowsHide, true);
    assert.equal(calls[0].opts.env.KURULTAY_UPD_SRC, `${exe}.download`);
    assert.equal(calls[0].opts.env.KURULTAY_UPD_DST, exe);
    assert.equal(calls[0].opts.env.KURULTAY_UPD_RUN, '1');
    // it waits within itself: no program of its own (each one opened a console window – the ping of before)
    assert.doesNotMatch(WINDOWS_UPDATE_SCRIPT, /\b(ping|timeout|cmd|choice)\b/i);
    assert.match(WINDOWS_UPDATE_SCRIPT, /Start-Sleep -Seconds 1/);
    assert.match(WINDOWS_UPDATE_SCRIPT, /AddMinutes\(15\)/, 'up to 15 minutes: the portable exe deletes what it unpacked first');
    assert.match(WINDOWS_UPDATE_SCRIPT, /^[\x20-\x7e\r\n]*$/);
    // once replaced – not before, and before the new exe starts – Windows draws its icons again: Explorer keeps an
    // exe's icon by its path, and the new one in the same place showed the old version's icon
    const ps = WINDOWS_UPDATE_SCRIPT.split('\r\n');
    const lineOf = (re: RegExp, lines: string[]) => lines.findIndex((l) => re.test(l));
    assert.ok(lineOf(/replaced after/, ps) < lineOf(/ie4uinit/, ps) && lineOf(/ie4uinit/, ps) < lineOf(/Start-Process -FilePath \$dst/, ps), 'after the move, before the start');
    assert.match(WINDOWS_UPDATE_SCRIPT, /Join-Path \$env:SystemRoot 'System32\\ie4uinit\.exe'/);
    assert.match(WINDOWS_UPDATE_SCRIPT, /Start-Process -FilePath \$ie -ArgumentList '-show' -WindowStyle Hidden;/, 'not waited for, no window');
    assert.match(WINDOWS_UPDATE_SCRIPT, /else \{ Say 'icons: no ie4uinit here' \}[^\n]*catch \{ Say/, 'a Windows without it, or one that refuses it: said, the update goes on');
    const cmd = WINDOWS_UPDATE_CMD.split('\r\n');
    assert.ok(lineOf(/^:moved$/, cmd) < lineOf(/ie4uinit/, cmd) && lineOf(/ie4uinit/, cmd) < lineOf(/KURULTAY_UPD_RUN/, cmd), 'the cmd script the same');
    assert.match(WINDOWS_UPDATE_CMD, /if exist "%SystemRoot%\\System32\\ie4uinit\.exe" start "" \/b "%SystemRoot%\\System32\\ie4uinit\.exe" -show/);
    applyUpdate({ exe, pending: `${exe}.download`, relaunch: false, platform: 'win32', spawnImpl, tmp, waitMs: 1 });
    assert.equal(calls[1].opts.env.KURULTAY_UPD_RUN, '0');
  });

  it('on Windows the app may end once the launcher has ended – not before; a launcher that failed leaves it to the cmd script', async () => {
    const tmp = tmpProject({}, { prefix: 'k-upd-wait-' });
    const kids: Array<{ cmd: string; c: EventEmitter & { unref: () => void } }> = [];
    const spawnImpl = ((cmd: string) => {
      const c = Object.assign(new EventEmitter(), { unref: () => undefined });
      kids.push({ cmd, c });
      return c;
    }) as unknown as typeof spawn;
    const state = (p: Promise<void>) => Promise.race([p.then(() => 'done'), new Promise((r) => setTimeout(() => r('waiting'), 50))]);
    const o = { exe: 'C:\\K\\Kurultay.exe', pending: 'C:\\K\\Kurultay.exe.download', relaunch: true, platform: 'win32' as const, spawnImpl, tmp };
    // the launcher ended well: done, and nothing else started
    let p = applyUpdate(o);
    assert.equal(await state(p), 'waiting', 'not before the launcher has ended');
    kids[0].c.emit('exit', 0);
    assert.equal(await state(p), 'done');
    assert.equal(kids.length, 1);
    // the launcher could not start the script (a policy): the cmd script, and done once it has ended
    p = applyUpdate(o);
    kids[1].c.emit('exit', 1);
    assert.equal(kids.length, 3);
    assert.match(kids[2].cmd, /cmd/i);
    assert.equal(await state(p), 'waiting');
    kids[2].c.emit('exit', 0);
    assert.equal(await state(p), 'done');
    // a launcher that does not end: the app ends all the same, after a while
    p = applyUpdate({ ...o, waitMs: 100 });
    assert.equal(await state(p), 'waiting');
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(await state(p), 'done');
    // elsewhere at once
    const dir = tmpProject({ 'k.bin': 'old', 'k.bin.download': 'new' }, { prefix: 'k-upd-now-' });
    assert.equal(await state(applyUpdate({ exe: join(dir, 'k.bin'), pending: join(dir, 'k.bin.download'), relaunch: false, platform: 'linux' })), 'done');
  });

  it('on Windows the app waits up to 3 minutes for the launcher – a PowerShell slow to start (an antivirus looks at it) is not ended with the app at 30 s', async (t) => {
    const tmp = tmpProject({}, { prefix: 'k-upd-slow-' });
    const dir = tmpProject({ 'Kurultay.exe': 'old', 'Kurultay.exe.download': 'new' }, { prefix: 'k-upd-slowlog-' });
    const exe = join(dir, 'Kurultay.exe');
    const kids: EventEmitter[] = [];
    const spawnImpl = (() => {
      const c = Object.assign(new EventEmitter(), { unref: () => undefined });
      kids.push(c);
      return c;
    }) as unknown as typeof spawn;
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let done = false;
    const p = applyUpdate({ exe, pending: `${exe}.download`, relaunch: false, platform: 'win32', spawnImpl, tmp }).then(() => (done = true));
    t.mock.timers.tick(60_000);
    await Promise.resolve();
    assert.equal(done, false, 'still waiting after a minute');
    // the launcher ends after 90 s: the app goes on then, nothing else started
    t.mock.timers.tick(30_000);
    kids[0].emit('exit', 0);
    await p;
    assert.equal(kids.length, 1);
    // one that never ends: the app closes after 3 minutes
    done = false;
    const q = applyUpdate({ exe, pending: `${exe}.download`, relaunch: false, platform: 'win32', spawnImpl, tmp }).then(() => (done = true));
    t.mock.timers.tick(179_000);
    await Promise.resolve();
    assert.equal(done, false);
    t.mock.timers.tick(1_000);
    await q;
    assert.match(readFileSync(`${exe}.update.log`, 'utf8'), /the launcher did not end in time – the app closes anyway\r\n$/);
  });

  it('on Windows every step of putting the update in place is written to its log: the launcher\'s end, a blocked one, the cmd script, one that does not end', async () => {
    const tmp = tmpProject({}, { prefix: 'k-upd-steps-' });
    const dir = tmpProject({ 'Kurultay.exe': 'old', 'Kurultay.exe.download': 'new' }, { prefix: 'k-upd-steplog-' });
    const exe = join(dir, 'Kurultay.exe');
    const kids: Array<EventEmitter & { unref: () => void }> = [];
    const spawnImpl = (() => {
      const c = Object.assign(new EventEmitter(), { unref: () => undefined });
      kids.push(c);
      return c;
    }) as unknown as typeof spawn;
    const log = () => readFileSync(`${exe}.update.log`, 'utf8').trim().split(/\r?\n/).map((l) => l.replace(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d /, ''));
    const o = { exe, pending: `${exe}.download`, relaunch: true, platform: 'win32' as const, spawnImpl, tmp };
    let p = applyUpdate(o);
    kids[0].emit('exit', 0);
    await p;
    assert.deepEqual(log(), ['the app puts Kurultay.exe.download in place of Kurultay.exe and starts it: starting PowerShell', 'the PowerShell launcher ended (0) – the script runs now and waits for the exe']);
    assert.match(readFileSync(`${exe}.update.log`, 'utf8'), /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d the app puts/, 'each line with its time, as the script writes');
    // blocked: PowerShell ends with an error code, then cmd cannot be started either
    p = applyUpdate({ ...o, relaunch: false });
    kids[1].emit('exit', 1);
    kids[2].emit('error', new Error('spawn cmd.exe ENOENT'));
    await p;
    const l = log().slice(2);
    assert.equal(l[0], 'the app puts Kurultay.exe.download in place of Kurultay.exe: starting PowerShell');
    assert.equal(l[1], 'the PowerShell launcher ended (1) – it could not start the script (blocked?)');
    assert.match(l[2], /^trying the cmd script instead \(.*kurultay-update-\d+-\d+\.cmd\)$/);
    assert.equal(l[3], 'cmd could not be started: spawn cmd.exe ENOENT');
    // PowerShell not there at all; a launcher that never ends
    p = applyUpdate(o);
    kids[3].emit('error', new Error('spawn powershell.exe ENOENT'));
    kids[4].emit('exit', 0);
    await p;
    assert.deepEqual(log().slice(7, 10).map((x) => x.replace(/\(.*\.cmd\)/, '(…)')), ['PowerShell could not be started: spawn powershell.exe ENOENT', 'trying the cmd script instead (…)', 'the cmd launcher ended (0)']);
    await applyUpdate({ ...o, waitMs: 30 });
    assert.equal(log().at(-1), 'the launcher did not end in time – the app closes anyway');
  });

  it('at the next start: an update not put in place is said – where it stopped, or that it never started – and its log kept; a done one leaves nothing', () => {
    const dir = tmpProject({ 'Kurultay.exe': 'old' }, { prefix: 'k-upd-notapplied-' });
    const exe = join(dir, 'Kurultay.exe');
    assert.equal(notApplied(exe), undefined, 'no download left: nothing to say');
    writeFileSync(`${exe}.download`, 'new');
    assert.equal(notApplied(exe), 'the app did not start putting it in place (it was ended before it closed) – nothing was written');
    updateLog(exe, 'the app puts it in place: starting PowerShell');
    updateLog(exe, 'gave up: the exe stayed in use for 15 minutes - start Kurultay again');
    assert.equal(notApplied(exe), 'gave up: the exe stayed in use for 15 minutes - start Kurultay again (Kurultay.exe.update.log)');
    // the updater of the next start: says it, notes it in the log, clears the download – the log stays to be read
    const u = new Updater({ current: '0.5.15', exe, settings: () => ({ url: '', auth: {} }) });
    assert.equal(u.status().notApplied, 'gave up: the exe stayed in use for 15 minutes - start Kurultay again (Kurultay.exe.update.log)');
    assert.equal(existsSync(`${exe}.download`), false);
    assert.match(readFileSync(`${exe}.update.log`, 'utf8'), /started again with the update not in place – the next one tries anew\r\n$/);
    // a later start (nothing left to put in place): nothing said
    assert.equal(new Updater({ current: '0.5.15', exe, settings: () => ({ url: '', auth: {} }) }).status().notApplied, undefined);
    // an update that went well: its log ends with the start of the new exe – cleared, nothing said
    writeFileSync(`${exe}.update.log`, '2026-12-17 10:00:00 replaced after 3 tries\r\n2026-12-17 10:00:01 started\r\n');
    assert.equal(new Updater({ current: '0.5.16', exe, settings: () => ({ url: '', auth: {} }) }).status().notApplied, undefined);
    assert.equal(existsSync(`${exe}.update.log`), false);
  });

  it('on Windows without PowerShell (blocked): the cmd script does it', () => {
    const tmp = tmpProject({}, { prefix: 'k-upd-cmd-' });
    const calls: Array<{ cmd: string; args: readonly string[] }> = [];
    const spawnImpl = ((cmd: string, args: readonly string[]) => {
      calls.push({ cmd, args });
      return { unref: () => undefined, once: (ev: string, f: () => void) => (ev === 'error' && /powershell/i.test(cmd) ? f() : undefined) };
    }) as unknown as typeof spawn;
    applyUpdate({ exe: 'C:\\K\\Kurultay.exe', pending: 'C:\\K\\Kurultay.exe.download', relaunch: true, platform: 'win32', spawnImpl, tmp, waitMs: 1 });
    assert.equal(calls.length, 2);
    const [script] = readdirSync(tmp);
    assert.equal(readFileSync(join(tmp, script), 'utf8'), WINDOWS_UPDATE_CMD);
    assert.deepEqual(calls[1].args, ['/d', '/c', join(tmp, script)]);
  });

  // the case of the portable exe: its file is open without sharing while it runs ("EBUSY: resource busy or locked, rename");
  // the update is started by a process that ends at once, as the app does: Node ends what it started with it (a job object)
  const realUpdate = async (viaCmd: boolean) => {
    const dir = tmpProject({ 'folder with ö/x': '' }, { prefix: 'k-upd-win-' });
    const home = join(dir, 'folder with ö');
    // a ".cmd" stands for the exe: when started it writes what it was started with
    const exe = join(home, 'Kurultay.cmd');
    writeFileSync(exe, '@echo old\r\n');
    writeFileSync(`${exe}.download`, '@echo %1> "%~dp0started.txt"\r\n');
    const locker = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$f = [System.IO.File]::Open('${exe.replace(/'/g, "''")}', 'Open', 'Read', 'Read'); Write-Output locked; Start-Sleep -Seconds 120`], { stdio: ['ignore', 'pipe', 'inherit'] });
    try {
      await new Promise<void>((resolve, reject) => {
        locker.stdout.on('data', (d: Buffer) => (/locked/.test(String(d)) ? resolve() : undefined));
        locker.once('exit', (c) => reject(new Error(`the locker ended (${c})`)));
      });
      // what the app ran into before
      assert.throws(() => renameSync(exe, `${exe}.old`), /EBUSY|EPERM/);
      const tmp = join(dir, 'tmp');
      mkdirSync(tmp);
      // the app: starts the update and ends (without PowerShell – blocked – the cmd script)
      const app = join(dir, 'app.mjs');
      writeFileSync(
        app,
        [
          `import { spawn } from 'node:child_process';`,
          `import { EventEmitter } from 'node:events';`,
          `const { applyUpdate } = await import(${JSON.stringify(new URL('../../src/desktop/update.js', import.meta.url).href)});`,
          `const [exe, tmp, viaCmd] = process.argv.slice(2);`,
          `const spawnImpl = (cmd, args, opts) => {`,
          `  if (viaCmd === '1' && /powershell/i.test(cmd)) { const e = new EventEmitter(); e.unref = () => undefined; setImmediate(() => e.emit('error', new Error('blocked'))); return e; }`,
          `  return spawn(cmd, args, opts);`,
          `};`,
          `await applyUpdate({ exe, pending: exe + '.download', relaunch: true, tmp, spawnImpl });`,
          `process.exit(0);`,
        ].join('\n'),
      );
      const ran = spawnSync(process.execPath, [app, exe, tmp, viaCmd ? '1' : '0'], { encoding: 'utf8', timeout: 30_000 });
      assert.equal(ran.status, 0, `the app: ${ran.stderr}`);
      // the exe is let go only once the update tried it while it was in use (PowerShell may take seconds to start on a busy machine)
      // (the log is read when the script is not writing it: open for writing, it is not to be read on Windows)
      const logSays = (re: RegExp) => {
        try {
          return re.test(readFileSync(`${exe}.update.log`, 'utf8'));
        } catch {
          return false;
        }
      };
      if (viaCmd) await new Promise((r) => setTimeout(r, 4000));
      else await until(() => logSays(/still in use \(1\)/), 60_000, 'a try while the exe is in use, after the app ended');
      assert.equal(readFileSync(exe, 'utf8'), '@echo old\r\n', 'not while the exe is in use');
      assert.ok(existsSync(`${exe}.download`));
      locker.kill();
      await until(() => existsSync(join(home, 'started.txt')), 30_000, 'the new exe to start').catch((e: Error) => {
        const log = existsSync(`${exe}.update.log`) ? readFileSync(`${exe}.update.log`, 'utf8') : '(no log)';
        throw new Error(`${e.message}\nlog: ${log}\ndir: ${readdirSync(home).join(', ')}\ntmp: ${readdirSync(tmp).join(', ')}`);
      });
      assert.match(readFileSync(exe, 'utf8'), /started\.txt/);
      assert.equal(existsSync(`${exe}.download`), false);
      assert.equal(readFileSync(join(home, 'started.txt'), 'utf8').trim(), '--kurultay-updated');
      if (viaCmd) {
        // the script deletes itself
        await until(() => readdirSync(tmp).length === 0, 10_000, 'the cmd script to go');
        return;
      }
      // what it did is written next to the exe: waited, replaced, started – and the next start clears it
      await until(() => logSays(/started\s*$/), 10_000, 'the log');
      assert.match(readFileSync(`${exe}.update.log`, 'utf8'), /waiting for the exe to be free[\s\S]*still in use \(1\)[\s\S]*replaced after \d+ tries[\s\S]*icons: (asked Windows to draw them again|no ie4uinit here)[\s\S]*started/);
      assert.deepEqual(readdirSync(tmp), [], 'no script file');
      cleanupUpdate(exe);
      assert.equal(existsSync(`${exe}.update.log`), false);
    } finally {
      locker.kill();
    }
  };

  // why the launcher: what the app starts ends with the app; what that starts in turn does not
  it('on Windows a PowerShell started by the app ends with it, one it starts does not', { skip: process.platform !== 'win32' }, async () => {
    const dir = tmpProject({ x: '' }, { prefix: 'k-upd-job-' });
    const mark = (n: string) => join(dir, n).replace(/'/g, "''");
    // each waits for the test's word (written once the app has ended) – not for a time: a slow machine may take longer
    // to start the launcher than any wait would be
    const later = (n: string) => `while (-not (Test-Path -LiteralPath '${mark('go.txt')}')) { Start-Sleep -Milliseconds 100 }; Set-Content -LiteralPath '${mark(n)}' -Value done`;
    const app = join(dir, 'app.mjs');
    writeFileSync(
      app,
      [
        `import { spawn } from 'node:child_process';`,
        `const enc = (s) => Buffer.from(s, 'utf16le').toString('base64');`,
        `const ps = (s) => spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', enc(s)], { stdio: 'ignore', windowsHide: true }).unref();`,
        `ps(${JSON.stringify(later('direct.txt'))});`,
        `const inner = enc(${JSON.stringify(later('launched.txt'))});`,
        "const launcher = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', enc(`Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -WindowStyle Hidden -ArgumentList @('-NoProfile', '-EncodedCommand', '${inner}')`)], { stdio: 'ignore', windowsHide: true });",
        // the app ends once the launcher has ended – the direct one is still waiting then
        `launcher.once('exit', () => setTimeout(() => process.exit(0), 500));`,
      ].join('\n'),
    );
    const ran = spawnSync(process.execPath, [app], { encoding: 'utf8', timeout: 30_000 });
    assert.equal(ran.status, 0, ran.stderr);
    writeFileSync(join(dir, 'go.txt'), 'go');
    await until(() => existsSync(join(dir, 'launched.txt')), 30_000, 'the launched PowerShell to finish');
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(existsSync(join(dir, 'direct.txt')), false, 'the PowerShell the app started ended with the app');
  });

  it('on Windows a line of the log is not lost while something reads the log (a virus scanner, the app)', { skip: process.platform !== 'win32' }, async () => {
    const exe = join(tmpProject({ 'Kurultay.exe.update.log': 'before\r\n' }, { prefix: 'k-upd-log-' }), 'Kurultay.exe');
    const log = `${exe}.update.log`;
    // the script as far as the function that writes a line; between its tries it says so and waits until nothing reads the log
    const head = WINDOWS_UPDATE_SCRIPT.split('\r\n').slice(0, 5);
    assert.match(head[4]!, /^function Say/);
    const pause = "function Start-Sleep { [Console]::Out.WriteLine('again'); while (-not [IO.File]::Exists(\"$log.free\")) { [Threading.Thread]::Sleep(20) } }";
    const read = openSync(log, 'r');
    const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodedCommand([...head, pause, "Say 'one'"].join('\r\n'))], { env: { ...process.env, KURULTAY_UPD_DST: exe }, stdio: ['ignore', 'pipe', 'ignore'] });
    const ended = new Promise((r) => ps.once('exit', r));
    await Promise.race([ended, new Promise((r) => ps.stdout.once('data', r))]);
    closeSync(read);
    writeFileSync(`${log}.free`, '');
    assert.equal(await ended, 0);
    assert.match(readFileSync(log, 'utf8'), /^before\r\n[\d-]+ [\d:]+ one\r\n$/);
  });

  it('on Windows waits until the exe is free, puts the new one in place and starts it – after the app that started it ended', { skip: process.platform !== 'win32' }, () => realUpdate(false));

  it('on Windows without PowerShell the cmd script does the same – after the app ended', { skip: process.platform !== 'win32' }, () => realUpdate(true));

  it('cleans up what earlier updates left, and nothing else', () => {
    const dir = tmpProject({ 'Kurultay.exe': 'x', 'Kurultay.exe.old': 'o', 'Kurultay.exe.old-17': 'o', 'Kurultay.exe.download.part': 'p', 'Other.exe.old': 'keep', 'notes.txt': 'keep' }, { prefix: 'k-upd-clean-' });
    const gone = cleanupUpdate(join(dir, 'Kurultay.exe'));
    assert.deepEqual(gone.sort(), ['Kurultay.exe.download.part', 'Kurultay.exe.old', 'Kurultay.exe.old-17']);
    assert.deepEqual(readdirSync(dir).sort(), ['Kurultay.exe', 'Other.exe.old', 'notes.txt']);
    assert.deepEqual(cleanupUpdate(join(dir, 'missing', 'Kurultay.exe')), []);
    // the update's log: cleared once the new exe started; kept when it gave up (it says why the app did not come back)
    writeFileSync(join(dir, 'Kurultay.exe.update.log'), '2026-12-15 10:00:00 waiting for the exe to be free\r\n2026-12-15 10:00:09 replaced after 9 tries\r\n2026-12-15 10:00:09 started\r\n');
    assert.deepEqual(cleanupUpdate(join(dir, 'Kurultay.exe')), ['Kurultay.exe.update.log']);
    writeFileSync(join(dir, 'Kurultay.exe.update.log'), '2026-12-15 10:00:00 waiting for the exe to be free\r\n2026-12-15 10:15:00 gave up: the exe stayed in use for 15 minutes - start Kurultay again\r\n');
    assert.deepEqual(cleanupUpdate(join(dir, 'Kurultay.exe')), []);
    assert.ok(existsSync(join(dir, 'Kurultay.exe.update.log')));
  });
});

const script = async () => (await import(new URL('../../../scripts/update-manifest.mjs', import.meta.url).href)) as {
  zipOne: (name: string, data: Buffer) => Buffer;
  cutParts: (zip: Buffer, bytes: number, stem?: string) => Array<{ file: string; data: Buffer; size: number; sha256: string }>;
  crc32: (b: Buffer) => number;
  writeParts: (exe: string, out: string, mb: number) => Array<{ file: string; size: number; sha256: string }>;
  manifestFor: (exe: string, o: { version: string; notes?: string; published?: string; parts?: Array<{ file: string; size: number; sha256: string }> }) => Record<string, unknown>;
};

describe('updates: the update file names its parts', () => {
  it('reads the parts (a file or a full URL, size, SHA-256) and names what is wrong in them', () => {
    const h = sha('x');
    const m = parseManifest(manifest({ parts: [{ file: 'Kurultay.zip.001', size: 10, sha256: h.toUpperCase() }, { url: 'https://other/att/Kurultay.zip.002', size: '5', sha256: h }] }));
    assert.deepEqual(m.parts, [{ file: 'Kurultay.zip.001', size: 10, sha256: h }, { file: 'https://other/att/Kurultay.zip.002', size: 5, sha256: h }]);
    assert.equal(parseManifest(manifest()).parts, undefined, 'without parts: the exe itself');
    assert.throws(() => parseManifest(manifest({ parts: [] })), /"parts" is not a list of parts/);
    assert.throws(() => parseManifest(manifest({ parts: 'Kurultay.zip.001' })), /"parts" is not a list of parts/);
    assert.throws(() => parseManifest(manifest({ parts: [{ size: 1, sha256: h }] })), /part 1 of the update file has no "file"/);
    assert.throws(() => parseManifest(manifest({ parts: [{ file: 'a', size: 1, sha256: h }, { file: 'b', size: 0, sha256: h }] })), /part 2 \(b\) has no "size"/);
    assert.throws(() => parseManifest(manifest({ parts: [{ file: 'a', size: 1, sha256: 'nope' }] })), /part 1 \(a\) has no "sha256"/);
  });
});

describe('updates: the zip of an update', () => {
  /** a zip by hand: stored or deflated entries, a folder, ZIP64 records – what 7-Zip and others write */
  function handZip(entries: Array<{ name: string; data: Buffer; method?: 0 | 8 }>, zip64 = false): Buffer {
    const chunks: Buffer[] = [];
    const cen: Buffer[] = [];
    let at = 0;
    for (const e of entries) {
      const body = e.method === 8 ? deflateRawSync(e.data) : e.data;
      const name = Buffer.from(e.name, 'utf8');
      const loc = Buffer.alloc(30);
      loc.writeUInt32LE(0x04034b50, 0);
      loc.writeUInt16LE(e.method ?? 0, 8);
      loc.writeUInt32LE(zip64 ? 0xffffffff : body.length, 18);
      loc.writeUInt32LE(zip64 ? 0xffffffff : e.data.length, 22);
      loc.writeUInt16LE(name.length, 26);
      chunks.push(loc, name, body);
      const extra = zip64 ? Buffer.alloc(4 + 24) : Buffer.alloc(0);
      if (zip64) {
        extra.writeUInt16LE(1, 0);
        extra.writeUInt16LE(24, 2);
        extra.writeBigUInt64LE(BigInt(e.data.length), 4);
        extra.writeBigUInt64LE(BigInt(body.length), 12);
        extra.writeBigUInt64LE(BigInt(at), 20);
      }
      const c = Buffer.alloc(46);
      c.writeUInt32LE(0x02014b50, 0);
      c.writeUInt16LE(0x800, 8);
      c.writeUInt16LE(e.method ?? 0, 10);
      c.writeUInt32LE(zip64 ? 0xffffffff : body.length, 20);
      c.writeUInt32LE(zip64 ? 0xffffffff : e.data.length, 24);
      c.writeUInt16LE(name.length, 28);
      c.writeUInt16LE(extra.length, 30);
      c.writeUInt32LE(zip64 ? 0xffffffff : at, 42);
      cen.push(c, name, extra);
      at += loc.length + name.length + body.length;
    }
    const cd = Buffer.concat(cen);
    const tail: Buffer[] = [];
    if (zip64) {
      const e64 = Buffer.alloc(56);
      e64.writeUInt32LE(0x06064b50, 0);
      e64.writeBigUInt64LE(44n, 4);
      e64.writeBigUInt64LE(BigInt(entries.length), 24);
      e64.writeBigUInt64LE(BigInt(entries.length), 32);
      e64.writeBigUInt64LE(BigInt(cd.length), 40);
      e64.writeBigUInt64LE(BigInt(at), 48);
      const locator = Buffer.alloc(20);
      locator.writeUInt32LE(0x07064b50, 0);
      locator.writeBigUInt64LE(BigInt(at + cd.length), 8);
      locator.writeUInt32LE(1, 16);
      tail.push(e64, locator);
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(zip64 ? 0xffff : entries.length, 8);
    end.writeUInt16LE(zip64 ? 0xffff : entries.length, 10);
    end.writeUInt32LE(zip64 ? 0xffffffff : cd.length, 12);
    end.writeUInt32LE(zip64 ? 0xffffffff : at, 16);
    return Buffer.concat([...chunks, cd, ...tail, end]);
  }
  const dir = tmpProject({}, { prefix: 'k-upd-zip-' });
  const put = (name: string, b: Buffer) => { writeFileSync(join(dir, name), b); return join(dir, name); };

  it('the release\'s zip: one deflated entry, its CRC – read back as written', async () => {
    const { zipOne, crc32 } = await script();
    assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926, 'the CRC-32 check value');
    const z = put('rel.zip', zipOne('Kurultay.exe', EXE));
    const entries = await zipEntries(z);
    assert.deepEqual(entries.map((e) => [e.name, e.method, e.size]), [['Kurultay.exe', 8, EXE.length]]);
    assert.ok(entries[0].compressedSize < EXE.length, 'deflated');
    await extractEntry(z, entries[0], join(dir, 'out.exe'));
    assert.deepEqual(readFileSync(join(dir, 'out.exe')), EXE);
  });

  it('stored and deflated entries, a folder in the zip, ZIP64 records, an empty file', async () => {
    const z = put('many.zip', handZip([{ name: 'Kurultay/', data: Buffer.alloc(0) }, { name: 'Kurultay/readme.txt', data: Buffer.from('hi') }, { name: 'Kurultay/Kurultay.exe', data: EXE, method: 8 }, { name: 'empty.txt', data: Buffer.alloc(0) }]));
    const entries = await zipEntries(z);
    assert.deepEqual(entries.map((e) => e.name), ['Kurultay/', 'Kurultay/readme.txt', 'Kurultay/Kurultay.exe', 'empty.txt']);
    const exe = pickEntry(entries, 'Kurultay.exe')!;
    assert.equal(exe.name, 'Kurultay/Kurultay.exe', 'the same name in a folder');
    await extractEntry(z, exe, join(dir, 'a.exe'));
    assert.deepEqual(readFileSync(join(dir, 'a.exe')), EXE);
    await extractEntry(z, pickEntry(entries, 'kurultay/README.TXT')!, join(dir, 'r.txt'));
    assert.equal(readFileSync(join(dir, 'r.txt'), 'utf8'), 'hi', 'stored, the path in any case');
    await extractEntry(z, pickEntry(entries, 'empty.txt')!, join(dir, 'e.txt'));
    assert.equal(readFileSync(join(dir, 'e.txt'), 'utf8'), '');
    const z64 = put('z64.zip', handZip([{ name: 'Kurultay.exe', data: EXE, method: 8 }, { name: 'b.txt', data: Buffer.from('bee') }], true));
    const e64 = await zipEntries(z64);
    assert.deepEqual(e64.map((e) => [e.name, e.size]), [['Kurultay.exe', EXE.length], ['b.txt', 3]]);
    await extractEntry(z64, e64[1], join(dir, 'b.txt'));
    assert.equal(readFileSync(join(dir, 'b.txt'), 'utf8'), 'bee', 'the offset from the ZIP64 field');
    await extractEntry(z64, e64[0], join(dir, 'b.exe'));
    assert.deepEqual(readFileSync(join(dir, 'b.exe')), EXE);
  });

  it('which entry is the exe: the name, the name in a folder, else the only .exe – two .exe of other names: none', async () => {
    const e = (name: string) => ({ name, method: 0, compressedSize: 1, size: 1, offset: 0 });
    assert.equal(pickEntry([e('setup/Other.exe')], 'Kurultay.exe')?.name, 'setup/Other.exe', 'the only exe');
    assert.equal(pickEntry([e('a.exe'), e('b.exe')], 'Kurultay.exe'), undefined);
    assert.equal(pickEntry([e('x/'), e('notes.txt')], 'Kurultay.exe'), undefined);
  });

  it('not a zip, a part missing at the end (no end record), a way of packing it cannot unpack: says so', async () => {
    await assert.rejects(() => zipEntries(put('no.zip', Buffer.from('MZ not a zip at all'))), /not a zip file \(no end record\) – a part may be missing or broken/);
    const { zipOne, cutParts } = await script();
    const parts = cutParts(zipOne('Kurultay.exe', NOISE), 20_000);
    await assert.rejects(() => zipEntries(put('cut.zip', Buffer.concat(parts.slice(0, -1).map((p) => p.data)))), /no end record/);
    const odd = handZip([{ name: 'Kurultay.exe', data: EXE }]);
    // method 14 (LZMA) in the central directory
    const cdAt = odd.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    odd.writeUInt16LE(14, cdAt + 10);
    const z = put('lzma.zip', odd);
    await assert.rejects(async () => extractEntry(z, (await zipEntries(z))[0], join(dir, 'x.exe')), /packed in a way Kurultay cannot unpack \(method 14\)/);
  });
});

describe('updates: the updater', () => {
  const state = { login: 'page' as Login, manifest: manifest(), exe: EXE, seen: [] as string[], parts: {} as Record<string, Buffer>, missingAs401: false };
  let srv: Server;
  let base = '';
  before(async () => {
    srv = server(state);
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  });
  after(() => new Promise<void>((r) => srv.close(() => r())));

  const make = (over: { exe?: string; url?: string; current?: string; token?: string } = {}) => {
    const changes: UpdateStatus[] = [];
    const u: Updater = new Updater({
      current: over.current ?? '0.3.11',
      exe: over.exe,
      settings: () => ({ url: over.url ?? `${base}/att/Kurultay.json`, auth: { token: over.token ?? 'tok', user: 'ozkan' } }),
      onChange: () => changes.push(u.status()),
    });
    return { u, changes };
  };

  it('downloads a newer version and keeps it for the restart: the running exe is not touched', async () => {
    state.login = 'page';
    state.seen = [];
    const dir = tmpProject({ 'Kurultay.exe': 'old', 'Kurultay.exe.old': 'left from before' }, { prefix: 'k-upd-run-' });
    const exe = join(dir, 'Kurultay.exe');
    const { u, changes } = make({ exe });
    // what an earlier update left is cleaned up when the app starts
    assert.equal(existsSync(`${exe}.old`), false);
    assert.equal(u.status().state, 'idle');
    const [a, b] = await Promise.all([u.check(), u.check()]);
    assert.equal(a.state, 'ready');
    assert.deepEqual(a, b);
    assert.equal(a.latest, '9.0.0');
    assert.equal(a.notes, 'better');
    assert.equal(a.exe, exe);
    assert.equal(a.pending, `${exe}.download`);
    assert.deepEqual(readFileSync(`${exe}.download`), EXE);
    assert.equal(readFileSync(exe, 'utf8'), 'old');
    assert.deepEqual(changes.map((c) => c.state).filter((s, i, all) => s !== all[i - 1]), ['checking', 'downloading', 'ready']);
    assert.ok(changes.some((c) => c.state === 'downloading' && c.progress === 1));
    // the exe came with the sign-in the update file needed: no second try without one
    assert.deepEqual(state.seen.filter((x) => x.startsWith('/att/Kurultay.exe')), ['/att/Kurultay.exe Bearer']);
    // one check at a time, one download: a ready version is not checked again
    state.seen = [];
    assert.equal((await u.check()).state, 'ready');
    assert.deepEqual(state.seen, []);
  });

  it('says the version is current, or newer than the server one', async () => {
    state.login = 'none';
    const dir = tmpProject({ 'Kurultay.exe': 'old' }, { prefix: 'k-upd-cur-' });
    for (const current of ['9.0.0', '9.1.0']) {
      const { u } = make({ exe: join(dir, 'Kurultay.exe'), current });
      const st = await u.check();
      assert.equal(st.state, 'current');
      assert.equal(st.latest, '9.0.0');
      assert.ok(st.checkedAt);
    }
    assert.equal(readFileSync(join(dir, 'Kurultay.exe'), 'utf8'), 'old');
  });

  it('tells of a newer version where it cannot replace itself (no portable exe)', async () => {
    state.login = 'none';
    const { u } = make();
    const st = await u.check();
    assert.equal(st.state, 'available');
    assert.equal(st.latest, '9.0.0');
    assert.equal(st.exe, undefined);
  });

  it('keeps the running exe when the download fails, and says why', async () => {
    state.login = 'none';
    const dir = tmpProject({ 'Kurultay.exe': 'old' }, { prefix: 'k-upd-fail-' });
    const exe = join(dir, 'Kurultay.exe');
    state.manifest = manifest({ sha256: sha('something else') });
    let st = await make({ exe }).u.check();
    assert.equal(st.state, 'error');
    assert.match(st.error ?? '', /SHA-256/);
    assert.equal(st.latest, '9.0.0');
    assert.equal(readFileSync(exe, 'utf8'), 'old');
    assert.deepEqual(readdirSync(dir), ['Kurultay.exe']);
    // the folder of the exe cannot be written: the download cannot even start there
    state.manifest = manifest();
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      chmodSync(dir, 0o500);
      try {
        st = await make({ exe }).u.check();
        assert.equal(st.state, 'error');
        assert.match(st.error ?? '', /EACCES/);
      } finally {
        chmodSync(dir, 0o700);
      }
      assert.equal(readFileSync(exe, 'utf8'), 'old');
    }
  });

  it('an update zipped in parts: each part downloaded by its name next to the update file and checked, joined, the exe unpacked and checked – nothing else left', async () => {
    const { zipOne, cutParts } = await script();
    const parts = cutParts(zipOne('Kurultay.exe', NOISE), 20_000) as Array<{ file: string; data: Buffer; size: number; sha256: string }>;
    assert.ok(parts.length >= 2, `${parts.length} parts`);
    state.parts = Object.fromEntries(parts.map((p) => [p.file, p.data]));
    state.manifest = manifest({ sha256: sha(NOISE), size: NOISE.length, parts: parts.map((p) => ({ file: p.file, size: p.size, sha256: p.sha256 })) });
    state.login = 'bearer';
    state.seen = [];
    const dir = tmpProject({ 'Kurultay.exe': 'old' }, { prefix: 'k-upd-parts-' });
    const exe = join(dir, 'Kurultay.exe');
    const { u, changes } = make({ exe });
    const st = await u.check();
    assert.equal(st.state, 'ready', st.error);
    assert.deepEqual(readFileSync(`${exe}.download`), NOISE, 'the exe out of the zip');
    assert.deepEqual(readdirSync(dir).sort(), ['Kurultay.exe', 'Kurultay.exe.download'], 'no zip, no part left');
    assert.equal(readFileSync(exe, 'utf8'), 'old');
    // one after the other, with the sign-in that worked for the update file
    assert.deepEqual(state.seen.filter((x) => /Kurultay\.zip/.test(x)), parts.map((p) => `/att/${p.file} Bearer`));
    assert.ok(changes.some((c) => c.state === 'downloading' && c.progress === 1), 'progress over all the parts');
    assert.ok(changes.filter((c) => c.state === 'downloading').length >= 3, 'progress as it goes');
  });

  it('a part that is not the one of the update file (another version uploaded), a part too large or missing: named, and nothing replaced or left', async () => {
    const { zipOne, cutParts } = await script();
    const parts = cutParts(zipOne('Kurultay.exe', NOISE), 20_000) as Array<{ file: string; data: Buffer; size: number; sha256: string }>;
    const listed = parts.map((p) => ({ file: p.file, size: p.size, sha256: p.sha256 }));
    state.login = 'none';
    const dir = tmpProject({ 'Kurultay.exe': 'old' }, { prefix: 'k-upd-badpart-' });
    const exe = join(dir, 'Kurultay.exe');
    const run = async (files: Record<string, Buffer>, list = listed) => {
      state.parts = files;
      state.manifest = manifest({ sha256: sha(NOISE), size: NOISE.length, parts: list });
      return make({ exe }).u.check();
    };
    const good = Object.fromEntries(parts.map((p) => [p.file, p.data]));
    const second = parts[1].file;
    let st = await run({ ...good, [second]: Buffer.from(parts[1].data).fill(7, 0, 10) });
    assert.equal(st.state, 'error');
    assert.match(st.error ?? '', new RegExp(`part 2 of ${parts.length} \\(${second.replace('.', '\\.')}\\): its SHA-256 .* upload the parts of one version together`));
    st = await run({ ...good, [second]: Buffer.concat([parts[1].data, Buffer.from('x')]) });
    assert.match(st.error ?? '', /part 2 of \d+ \(Kurultay\.zip\.002\) is larger than the update file says/);
    st = await run({ ...good, [second]: parts[1].data.subarray(1) });
    assert.match(st.error ?? '', /part 2 of \d+ \(Kurultay\.zip\.002\) has \d+ bytes, the update file says/);
    const { [second]: _gone, ...without } = good;
    st = await run(without);
    assert.match(st.error ?? '', /Kurultay\.zip\.002: HTTP 404 – no such file/);
    // the last part not uploaded, on a server that answers a missing attachment with 401 (Confluence): not "check the token"
    state.login = 'bearer';
    state.missingAs401 = true;
    const last = parts[parts.length - 1].file;
    const { [last]: _end, ...noLast } = good;
    try {
      st = await run(noLast);
      assert.equal(st.error, `part ${parts.length} of ${parts.length} (${last}) is not on the server: it answered HTTP 401 to the sign-in it took for the parts before it – upload all ${parts.length} parts next to the update file (${parts.map((p) => p.file).join(', ')})`);
    } finally {
      state.login = 'none';
      state.missingAs401 = false;
    }
    // the parts are right but the exe in them is not the one the update file names
    state.parts = good;
    state.manifest = manifest({ sha256: sha('other'), size: NOISE.length, parts: listed });
    st = await make({ exe }).u.check();
    assert.match(st.error ?? '', /the SHA-256 of the exe in the zip/);
    assert.equal(readFileSync(exe, 'utf8'), 'old');
    assert.deepEqual(readdirSync(dir), ['Kurultay.exe'], 'nothing left behind');
    state.parts = {};
    state.manifest = manifest();
  });

  it('needs an address, and says what the server wants', async () => {
    let st = await make({ url: '' }).u.check();
    assert.equal(st.state, 'error');
    assert.match(st.error ?? '', /no address for updates/);
    state.login = 'bearer';
    st = await make({ token: '' }).u.check();
    assert.equal(st.state, 'error');
    assert.match(st.error ?? '', /CONFLUENCE_TOKEN/);
  });
});

describe('updates: the update file of a release', () => {
  type Script = { notesOf: (c: string, v: string, max?: number) => string; manifestFor: (exe: string, o: { version: string; notes?: string; published?: string }) => Record<string, unknown> };
  const load = async () => (await import(new URL('../../../scripts/update-manifest.mjs', import.meta.url).href)) as Script;

  it('with --parts: the exe zipped and cut into parts next to the update file, listed in it; joined they are the zip', async () => {
    const { writeParts, manifestFor } = await script();
    const dir = tmpProject({}, { prefix: 'k-upd-wparts-' });
    const exe = join(dir, 'Kurultay.exe');
    writeFileSync(exe, NOISE);
    const parts = writeParts(exe, join(dir, 'Kurultay.json'), 0.01);
    assert.deepEqual(parts.map((p) => p.file), parts.map((_, i) => `Kurultay.zip.${String(i + 1).padStart(3, '0')}`));
    assert.ok(parts.every((p, i) => p.size === (i < parts.length - 1 ? Math.round(0.01 * 1024 * 1024) : p.size)), 'every part but the last of the size asked');
    const joined = Buffer.concat(parts.map((p) => readFileSync(join(dir, p.file))));
    assert.ok(parts.every((p) => sha(readFileSync(join(dir, p.file))) === p.sha256));
    writeFileSync(join(dir, 'joined.zip'), joined);
    const entries = await zipEntries(join(dir, 'joined.zip'));
    await extractEntry(join(dir, 'joined.zip'), entries[0], join(dir, 'back.exe'));
    assert.deepEqual(readFileSync(join(dir, 'back.exe')), NOISE);
    const m = parseManifest(JSON.stringify(manifestFor(exe, { version: '9.0.0', parts })));
    assert.deepEqual(m.parts, parts.map((p) => ({ file: p.file, size: p.size, sha256: p.sha256 })));
    assert.deepEqual([m.exe, m.size, m.sha256], ['Kurultay.exe', NOISE.length, sha(NOISE)]);
    // the command line writes them next to Kurultay.json
    const out = join(dir, 'cli', 'Kurultay.json');
    mkdirSync(join(dir, 'cli'));
    const { execFileSync } = await import('node:child_process');
    execFileSync(process.execPath, [new URL('../../../scripts/update-manifest.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'), exe, '--version', '9.0.0', '--out', out, '--parts', '0.02'], { stdio: 'pipe' });
    const written = parseManifest(readFileSync(out, 'utf8'));
    assert.ok(written.parts!.length >= 2);
    assert.ok(written.parts!.every((p) => existsSync(join(dir, 'cli', p.file))));
  });

  it('writes what the app reads: version, exe, SHA-256, size and notes', async () => {
    const { manifestFor, notesOf } = await load();
    const dir = tmpProject({}, { prefix: 'k-upd-man-' });
    const exe = join(dir, 'Kurultay-9.0.0-desktop-portable.exe');
    writeFileSync(exe, EXE);
    const changelog = '# Changelog\n\n## v9.0.0\n\n- **Updates**: the app updates itself\n- `Kurultay.json` next to the exe\n\n## v0.3.11\n\n- older\n';
    const notes = notesOf(changelog, '9.0.0');
    assert.equal(notes, '- Updates: the app updates itself\n- Kurultay.json next to the exe');
    assert.equal(notesOf(changelog, '1.2.3'), '');
    assert.equal(notesOf('## 2.0.0\n- a\n- b\n- c\n', '2.0.0', 2), '- a\n- b\n…');
    const m = manifestFor(exe, { version: '9.0.0', notes, published: '2026-12-10T00:00:00.000Z' });
    // the app reads it as written
    assert.deepEqual(parseManifest(JSON.stringify(m)), { version: '9.0.0', exe: 'Kurultay.exe', sha256: sha(EXE), size: EXE.length, notes, published: '2026-12-10T00:00:00.000Z' });
    assert.equal('notes' in manifestFor(exe, { version: '9.0.0' }), false);
  });
});
