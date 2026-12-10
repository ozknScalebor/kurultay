import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { applyUpdate, cleanupUpdate, compareVersions, downloadExe, exeUrl, fetchManifest, fetchWithLogin, parseManifest, Updater, WINDOWS_UPDATE_SCRIPT, type UpdateStatus } from '../../src/desktop/update.js';
import { tmpProject } from '../helpers.js';

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const EXE = Buffer.from('MZ new version of Kurultay '.repeat(4000));
const manifest = (over: Record<string, unknown> = {}) => JSON.stringify({ version: '9.0.0', exe: 'Kurultay.exe', sha256: sha(EXE), size: EXE.length, notes: 'better', ...over });

type Login = 'none' | 'bearer' | 'basic' | 'page';

/**
 * A download server like a Confluence attachment: "none" serves everyone; "bearer" wants the
 * token; "basic" wants user name and token; "page" sends a sign-in web page (HTTP 200, HTML)
 * to a request without the token – what Confluence does for a page that is not public.
 */
function server(state: { login: Login; manifest: string; exe: Buffer; seen: string[] }) {
  const ok = (req: IncomingMessage) => {
    const a = req.headers.authorization ?? '';
    if (state.login === 'none') return true;
    if (state.login === 'bearer' || state.login === 'page') return a === 'Bearer tok';
    return a === `Basic ${Buffer.from('ozkan:tok').toString('base64')}`;
  };
  const s = createServer((req, res) => {
    const auth = req.headers.authorization?.split(' ')[0] ?? 'anonymous';
    state.seen.push(`${req.url} ${auth}`);
    if (req.url === '/login.action') return void res.writeHead(200, { 'content-type': 'text/html;charset=UTF-8' }).end('<html>Log in</html>');
    if (!ok(req)) {
      if (state.login === 'page') return void res.writeHead(302, { location: '/login.action' }).end();
      return void res.writeHead(401, { 'content-type': 'text/plain' }).end('no');
    }
    if (req.url === '/att/Kurultay.json') return void res.writeHead(200, { 'content-type': 'application/json' }).end(state.manifest);
    if (req.url === '/att/Kurultay.exe') return void res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(state.exe);
    if (req.url === '/att/plain.json') return void res.writeHead(200, { 'content-type': 'application/octet-stream' }).end('<!DOCTYPE html><p>sign in</p>');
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

  it('on Windows leaves it to a script that runs after the app has closed', () => {
    const tmp = tmpProject({}, { prefix: 'k-upd-script-' });
    const calls: Array<{ cmd: string; args: readonly string[]; opts: { env: NodeJS.ProcessEnv; detached: boolean; windowsHide: boolean } }> = [];
    const spawnImpl = ((cmd: string, args: readonly string[], opts: never) => {
      calls.push({ cmd, args, opts });
      return { unref: () => undefined };
    }) as unknown as typeof spawn;
    const exe = 'C:\\Users\\b.kurt\\Downloads\\Kurultay.exe';
    applyUpdate({ exe, pending: `${exe}.download`, relaunch: true, platform: 'win32', spawnImpl, tmp });
    assert.equal(calls.length, 1);
    const [script] = readdirSync(tmp);
    assert.equal(readFileSync(join(tmp, script), 'utf8'), WINDOWS_UPDATE_SCRIPT);
    assert.deepEqual(calls[0].args, ['/d', '/c', join(tmp, script)]);
    assert.equal(calls[0].opts.detached, true);
    assert.equal(calls[0].opts.windowsHide, true);
    // the paths go in the environment: the script stays ASCII whatever the user's name
    assert.equal(calls[0].opts.env.KURULTAY_UPD_SRC, `${exe}.download`);
    assert.equal(calls[0].opts.env.KURULTAY_UPD_DST, exe);
    assert.equal(calls[0].opts.env.KURULTAY_UPD_RUN, '1');
    assert.match(WINDOWS_UPDATE_SCRIPT, /^[\x20-\x7e\r\n]*$/);
    applyUpdate({ exe, pending: `${exe}.download`, relaunch: false, platform: 'win32', spawnImpl, tmp });
    assert.equal(calls[1].opts.env.KURULTAY_UPD_RUN, '0');
  });

  // the case of the portable exe: its file is open without sharing while it runs ("EBUSY: resource busy or locked, rename")
  it('on Windows waits until the exe is free, puts the new one in place and starts it', { skip: process.platform !== 'win32' }, async () => {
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
      applyUpdate({ exe, pending: `${exe}.download`, relaunch: true, tmp });
      await new Promise((r) => setTimeout(r, 3000));
      assert.equal(readFileSync(exe, 'utf8'), '@echo old\r\n', 'not while the exe is in use');
      assert.ok(existsSync(`${exe}.download`));
      locker.kill();
      await until(() => existsSync(join(home, 'started.txt')), 30_000, 'the new exe to start');
      assert.match(readFileSync(exe, 'utf8'), /started\.txt/);
      assert.equal(existsSync(`${exe}.download`), false);
      assert.equal(readFileSync(join(home, 'started.txt'), 'utf8').trim(), '--kurultay-updated');
      // the script deletes itself
      await until(() => readdirSync(tmp).length === 0, 10_000, 'the script to delete itself');
    } finally {
      locker.kill();
    }
  });

  it('cleans up what earlier updates left, and nothing else', () => {
    const dir = tmpProject({ 'Kurultay.exe': 'x', 'Kurultay.exe.old': 'o', 'Kurultay.exe.old-17': 'o', 'Kurultay.exe.download.part': 'p', 'Other.exe.old': 'keep', 'notes.txt': 'keep' }, { prefix: 'k-upd-clean-' });
    const gone = cleanupUpdate(join(dir, 'Kurultay.exe'));
    assert.deepEqual(gone.sort(), ['Kurultay.exe.download.part', 'Kurultay.exe.old', 'Kurultay.exe.old-17']);
    assert.deepEqual(readdirSync(dir).sort(), ['Kurultay.exe', 'Other.exe.old', 'notes.txt']);
    assert.deepEqual(cleanupUpdate(join(dir, 'missing', 'Kurultay.exe')), []);
  });
});

describe('updates: the updater', () => {
  const state = { login: 'page' as Login, manifest: manifest(), exe: EXE, seen: [] as string[] };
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
