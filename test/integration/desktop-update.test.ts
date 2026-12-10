import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { DesktopService } from '../../src/desktop/service.js';
import { tmpProject } from '../helpers.js';

/**
 * Updates through the desktop service: the update file and the exe on a server that wants a
 * sign-in, the token from CONFLUENCE_TOKEN and the user name from the Jira access, the exe
 * replaced, the window told ("update" changes), and the start of the app looking by itself.
 */

const home = tmpProject({}, { prefix: 'k-desktop-update-home-' });
process.env.KURULTAY_HOME = home;
process.env.CONFLUENCE_TOKEN = 'conf-token';

const EXE = Buffer.from('MZ Kurultay 99.0.0 '.repeat(5000));
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

describe('desktop service: updates', () => {
  const seen: string[] = [];
  let srv: Server;
  let base = '';
  before(async () => {
    // Basic only (user name + token), as a server that does not take the token alone
    const basic = `Basic ${Buffer.from('ozkan.eren:conf-token').toString('base64')}`;
    srv = createServer((req, res) => {
      seen.push(`${req.url} ${req.headers.authorization?.split(' ')[0] ?? '-'}`);
      if (req.headers.authorization !== basic) return void res.writeHead(401).end();
      if (req.url === '/att/Kurultay.json') return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ version: '99.0.0', exe: 'Kurultay.exe', sha256: sha(EXE), size: EXE.length, notes: 'all new' }));
      if (req.url === '/att/Kurultay.exe') return void res.writeHead(200).end(EXE);
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    // the address in settings.json, the Jira user in config.json (the models are not set up)
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ update: { url: `${base}/att/Kurultay.json`, check: true } }));
    writeFileSync(join(home, 'config.json'), JSON.stringify({ jira: { username: 'ozkan.eren' } }));
  });
  after(() => new Promise<void>((r) => srv.close(() => r())));

  it('has no exe to replace outside the portable app, and says a newer version is there', async () => {
    const svc = new DesktopService({ updateExe: null });
    try {
      const st = (await svc.call('update.check')) as { state: string; latest: string; busy: boolean; current: string };
      assert.equal(st.state, 'available');
      assert.equal(st.latest, '99.0.0');
      assert.equal(st.busy, false);
      assert.equal(st.current, ((await svc.call('app.info')) as { version: string }).version);
      // the start of the app does not look by itself where nothing can be replaced
      seen.length = 0;
      await svc.startupChecks();
      assert.equal(seen.length, 0, seen.join(', '));
    } finally {
      await svc.dispose();
    }
  });

  it('looks when the app starts – before the settings are complete – and keeps the new exe for when the app closes', async () => {
    const dir = tmpProject({ 'Kurultay.exe': 'MZ old' }, { prefix: 'k-desktop-update-exe-' });
    const exe = join(dir, 'Kurultay.exe');
    const svc = new DesktopService({ updateExe: exe });
    const topics: string[] = [];
    svc.on('change', (c: { topic: string }) => topics.push(c.topic));
    try {
      assert.equal(((await svc.call('update.status')) as { state: string }).state, 'idle');
      seen.length = 0;
      await svc.startupChecks();
      const st = (await svc.call('update.status')) as { state: string; latest: string; notes: string; exe: string };
      assert.equal(st.state, 'ready');
      assert.equal(st.latest, '99.0.0');
      assert.equal(st.notes, 'all new');
      assert.equal(st.exe, exe);
      // the running exe stays as it is: the app puts the download in place when it closes
      assert.equal(readFileSync(exe, 'utf8'), 'MZ old');
      assert.deepEqual(readFileSync(`${exe}.download`), EXE);
      assert.equal((st as { pending?: string }).pending, `${exe}.download`);
      const done = (await svc.call('update.applied')) as { state: string; pending?: string };
      assert.equal(done.state, 'applied');
      assert.equal(done.pending, undefined);
      assert.ok(topics.includes('update'));
      // the token of CONFLUENCE_TOKEN, then with the Jira user name; the exe right away with that
      assert.deepEqual(seen, ['/att/Kurultay.json -', '/att/Kurultay.json Bearer', '/att/Kurultay.json Basic', '/att/Kurultay.exe Basic']);
    } finally {
      await svc.dispose();
    }
  });

  it('does not look by itself when "update.check" is off; "Check now" still looks', async () => {
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ update: { url: `${base}/att/Kurultay.json`, check: false, token: '${OTHER_TOKEN}', user: 'someone' } }));
    process.env.OTHER_TOKEN = 'other';
    const dir = tmpProject({ 'Kurultay.exe': 'MZ old' }, { prefix: 'k-desktop-update-off-' });
    const svc = new DesktopService({ updateExe: join(dir, 'Kurultay.exe') });
    try {
      seen.length = 0;
      await svc.startupChecks();
      assert.equal(seen.length, 0, seen.join(', '));
      // "update.token" (an environment variable in it) and "update.user" win: this server does not take them
      const st = (await svc.call('update.check')) as { state: string; error: string };
      assert.equal(st.state, 'error');
      assert.match(st.error, /did not take the token \(HTTP 401\)/);
      assert.deepEqual(seen.map((x) => x.split(' ')[1]), ['-', 'Bearer', 'Basic']);
      assert.equal(readFileSync(join(dir, 'Kurultay.exe'), 'utf8'), 'MZ old');
    } finally {
      await svc.dispose();
    }
  });

  it('looks again now and then while the app runs', async () => {
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ update: { url: `${base}/att/nothing.json` } }));
    const dir = tmpProject({ 'Kurultay.exe': 'MZ old' }, { prefix: 'k-desktop-update-timer-' });
    const svc = new DesktopService({ updateExe: join(dir, 'Kurultay.exe'), updateEveryMs: 40 });
    try {
      seen.length = 0;
      await svc.startupChecks();
      const t0 = Date.now();
      while (seen.filter((x) => x.startsWith('/att/nothing.json -')).length < 3 && Date.now() - t0 < 10_000) await new Promise((r) => setTimeout(r, 20));
      assert.ok(seen.filter((x) => x.startsWith('/att/nothing.json -')).length >= 3, seen.join(', '));
      // a look may be under way: its result is the same
      let st = (await svc.call('update.status')) as { state: string; error?: string };
      while (st.state !== 'error' && Date.now() - t0 < 10_000) {
        await new Promise((r) => setTimeout(r, 5));
        st = (await svc.call('update.status')) as { state: string; error?: string };
      }
      assert.match(st.error ?? '', /HTTP 404/);
    } finally {
      await svc.dispose();
    }
    // closed: no more looks (a request sent just before has arrived by now)
    await new Promise((r) => setTimeout(r, 100));
    const n = seen.length;
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(seen.length, n);
  });
});
