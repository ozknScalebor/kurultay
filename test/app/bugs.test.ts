import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { desktopAgentKit, type DesktopAgentKit } from '../desktop-agent.js';
import { UPDATE_URL } from '../../src/settings-catalog.js';
import { BUG_PAGE_TITLE, bugPageBody, confluencePlace, reportBug, withBugRow, type BugReport } from '../../src/desktop/bugs.js';

/**
 * Bug reports from the app: a row each, on the page "Kurultay – Bug reports" under the download page in Confluence –
 * made the first time; a save another person made meanwhile read again; the sign-in of the updates; every refusal
 * said in words. Confluence here is a stand-in that keeps pages and their versions as the real one does.
 */

const BUG: BugReport = { title: 'Run window freezes', description: 'I pressed Run.\nNothing happened.', version: '0.5.28', system: 'Windows 10.0.22631 x64', at: '2026-12-19 14:05' };
const BASE = 'https://wiki.local/confluence';
const DOWNLOAD = `${BASE}/download/attachments/144161681/Kurultay.json`;

interface Page { id: string; title: string; space: string; parent?: string; version: number; body: string }

/** a Confluence that keeps pages: the download page (144161681, space KUR); what it was asked; ways to fail */
function confluence(o: { bearer?: boolean | 'page'; basic?: boolean; me?: string | null; parentSpace?: boolean } = {}) {
  const pages = new Map<string, Page>([['144161681', { id: '144161681', title: 'Kurultay downloads', space: 'KUR', version: 3, body: '<p>Download</p>' }]]);
  const asked: Array<{ method: string; path: string; auth: string; body?: Record<string, unknown> }> = [];
  let next = 9000;
  const fail = { put: 0 as number, putStatus: 409, create: 0 as number, createStatus: 403, beforePut: undefined as undefined | (() => void) };
  const view = (p: Page, body: boolean) => ({ id: p.id, title: p.title, ...(o.parentSpace === false && p.id === '144161681' ? {} : { space: { key: p.space } }), version: { number: p.version }, ...(body ? { body: { storage: { value: p.body, representation: 'storage' } } } : {}), _links: { webui: `/pages/viewpage.action?pageId=${p.id}` } });
  const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
  const f = (async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const auth = String((init.headers as Record<string, string>).Authorization ?? '');
    const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    const method = init.method ?? 'GET';
    const path = `${url.pathname.slice('/confluence'.length)}${url.search}`;
    asked.push({ method, path, auth, ...(body ? { body } : {}) });
    const bearerOk = o.bearer === undefined && auth === 'Bearer pat';
    const basicOk = o.basic === true && auth === `Basic ${Buffer.from('oz:pat').toString('base64')}`;
    if (!bearerOk && !basicOk) return o.bearer === 'page' && auth.startsWith('Bearer') ? new Response('<html>log in</html>', { status: 200, headers: { 'content-type': 'text/html' } }) : json({ message: 'not signed in' }, 401);
    const p = url.pathname.slice('/confluence'.length);
    if (p === '/rest/api/user/current') return o.me === null ? json({ message: 'no' }, 500) : json({ displayName: o.me ?? 'Özkan E', username: 'oz' });
    const one = /^\/rest\/api\/content\/(\d+)$/.exec(p);
    if (one && method === 'GET') {
      const pg = pages.get(one[1]);
      return pg ? json(view(pg, url.searchParams.get('expand')?.includes('body.storage') ?? false)) : json({ message: 'No content found' }, 404);
    }
    if (p === '/rest/api/content' && method === 'GET') {
      const list = [...pages.values()].filter((x) => x.space === url.searchParams.get('spaceKey') && x.title === url.searchParams.get('title'));
      return json({ results: list.map((x) => view(x, url.searchParams.get('expand')?.includes('body.storage') ?? false)) });
    }
    if (p === '/rest/api/content' && method === 'POST') {
      if (fail.create) {
        fail.create--;
        return json({ message: 'You may not create here' }, fail.createStatus);
      }
      const space = (body!.space as { key: string }).key;
      if ([...pages.values()].some((x) => x.space === space && x.title === body!.title)) return json({ message: 'A page with this title already exists' }, 400);
      const pg: Page = { id: String(next++), title: String(body!.title), space, parent: (body!.ancestors as Array<{ id: string }>)[0].id, version: 1, body: (body!.body as { storage: { value: string } }).storage.value };
      pages.set(pg.id, pg);
      return json(view(pg, false));
    }
    if (one && method === 'PUT') {
      fail.beforePut?.();
      fail.beforePut = undefined;
      const pg = pages.get(one[1])!;
      if (fail.put) {
        fail.put--;
        return json({ message: fail.putStatus === 409 ? 'Version must be incremented on update' : 'Not permitted' }, fail.putStatus);
      }
      if ((body!.version as { number: number }).number !== pg.version + 1) return json({ message: 'Version must be incremented on update. Current version is: ' + pg.version }, 409);
      pg.version++;
      pg.body = (body!.body as { storage: { value: string } }).storage.value;
      return json(view(pg, false));
    }
    return json({ message: `no route ${method} ${p}` }, 404);
  }) as typeof fetch;
  const bugPage = () => [...pages.values()].find((x) => x.title === BUG_PAGE_TITLE);
  return { f, pages, asked, fail, bugPage };
}

const rowsOf = (body: string) => [...body.matchAll(/<tr>(.*?)<\/tr>/g)].map((m) => [...m[1].matchAll(/<t[hd]>(.*?)<\/t[hd]>/g)].map((c) => c[1]));
const AUTH = { token: 'pat' };

describe('Bug reports: the page an address names', () => {
  it('a file attached to a page (the update file), viewpage.action, spaces/…/pages, display/SPACE/Title – with the context path or none', () => {
    assert.deepEqual(confluencePlace(DOWNLOAD), { base: BASE, id: '144161681' });
    assert.deepEqual(confluencePlace('https://wiki.local/download/attachments/7/x.exe?version=2'), { base: 'https://wiki.local', id: '7' });
    assert.deepEqual(confluencePlace('https://wiki.local/pages/viewpage.action?pageId=42'), { base: 'https://wiki.local', id: '42' });
    assert.deepEqual(confluencePlace(`${BASE}/spaces/KUR/pages/43/Some+Title`), { base: BASE, id: '43' });
    assert.deepEqual(confluencePlace('http://wiki.local:8090/display/KUR/Kurultay+Downloads'), { base: 'http://wiki.local:8090', space: 'KUR', title: 'Kurultay Downloads' });
    assert.deepEqual(confluencePlace('https://wiki.local/c/display/T%C3%9CR/%C3%87ok+Ajan/'), { base: 'https://wiki.local/c', space: 'TÜR', title: 'Çok Ajan' });
  });

  it('not a page: said – no address, another scheme, a short link, viewpage without a number, a space\'s home', () => {
    for (const bad of ['', 'not an address', 'ftp://wiki.local/download/attachments/1/x', 'https://wiki.local/x/AbCd', 'https://wiki.local/pages/viewpage.action?pageId=abc', 'https://wiki.local/display/KUR']) assert.throws(() => confluencePlace(bad), /^Error: not an address of a Confluence page: /, bad);
  });
});

describe('Bug reports: the row', () => {
  it('escaped as text (markup, &, quotes), its lines kept, an empty description a dash; numbered after the rows there', () => {
    const one = withBugRow(bugPageBody(), { ...BUG, title: '<script>alert("x")</script> & co', description: '' }, 'Ali <a>');
    assert.equal(one.n, 1);
    assert.deepEqual(rowsOf(one.body), [['#', 'Date', 'Reported by', 'Title', 'Description', 'Version', 'System'], ['1', '2026-12-19 14:05', 'Ali &lt;a&gt;', '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; co', '–', '0.5.28', 'Windows 10.0.22631 x64']]);
    const two = withBugRow(one.body, { ...BUG, description: 'line 1\r\nline 2\n' }, 'Oz');
    assert.equal(two.n, 2);
    assert.equal(rowsOf(two.body)[2][4], 'line 1<br/>line 2');
    assert.ok(two.body.startsWith('<p>Bugs reported from the Kurultay app'), 'the line on top stays');
  });

  it('a page as people edited it: a head in thead (no th in the body), the last of two tables, the table taken away – a new one at the end', () => {
    const thead = '<table><thead><tr><th>#</th></tr></thead><tbody><tr><td>1</td></tr><tr><td>2</td></tr></tbody></table>';
    assert.equal(withBugRow(thead, BUG, 'x').n, 3);
    const two = '<table><tbody><tr><th>a</th></tr><tr><td>1</td></tr></tbody></table><p>mid</p><table><tbody><tr><th>#</th></tr><tr><td>1</td></tr><tr><td>2</td></tr><tr><td>3</td></tr></tbody></table>';
    const r = withBugRow(two, BUG, 'x');
    assert.equal(r.n, 4);
    assert.ok(r.body.startsWith('<table><tbody><tr><th>a</th></tr><tr><td>1</td></tr></tbody></table><p>mid</p>'), 'the first table is not touched');
    const none = withBugRow('<p>someone cleaned the page</p>', BUG, 'x');
    assert.equal(none.n, 1);
    assert.match(none.body, /^<p>someone cleaned the page<\/p><table><tbody><tr><th>#<\/th>.*<\/tr><tr><td>1<\/td>/);
  });
});

describe('Bug reports: written to Confluence', () => {
  it('the first: the page is made under the download page, in its space, with the table – row 1, the token as Bearer; the next ones: rows 2 and 3 on the same page, each a new version', async () => {
    const c = confluence();
    const r1 = await reportBug(DOWNLOAD, AUTH, BUG, { fetchImpl: c.f });
    const page = c.bugPage()!;
    assert.deepEqual(r1, { n: 1, url: `${BASE}/pages/viewpage.action?pageId=${page.id}`, page: BUG_PAGE_TITLE });
    assert.deepEqual([page.parent, page.space], ['144161681', 'KUR']);
    assert.deepEqual(rowsOf(page.body)[1], ['1', '2026-12-19 14:05', 'Özkan E', 'Run window freezes', 'I pressed Run.<br/>Nothing happened.', '0.5.28', 'Windows 10.0.22631 x64']);
    assert.ok(c.asked.every((a) => a.auth === 'Bearer pat'));
    const put = c.asked.find((a) => a.method === 'PUT')!;
    assert.deepEqual((put.body as { version: { message: string } }).version.message, 'Kurultay: bug 1 – Run window freezes');
    assert.equal((await reportBug(DOWNLOAD, AUTH, { ...BUG, title: 'Second' }, { fetchImpl: c.f })).n, 2);
    assert.equal((await reportBug(DOWNLOAD, AUTH, { ...BUG, title: '  Third  ' }, { fetchImpl: c.f, by: 'Ali' })).n, 3);
    assert.deepEqual(rowsOf(c.bugPage()!.body).map((x) => [x[0], x[2], x[3]]).slice(1), [['1', 'Özkan E', 'Run window freezes'], ['2', 'Özkan E', 'Second'], ['3', 'Ali', 'Third']]);
    assert.equal(c.bugPage()!.version, 4);
    assert.equal(c.asked.filter((a) => a.method === 'POST').length, 1, 'made once');
    assert.equal(c.pages.get('144161681')!.body, '<p>Download</p>', 'the download page is not touched');
  });

  it('someone else saved meanwhile (409): read again and added after theirs; still changing after five tries: said', async () => {
    const c = confluence();
    await reportBug(DOWNLOAD, AUTH, BUG, { fetchImpl: c.f });
    // a colleague's bug lands between the read and the save
    c.fail.beforePut = () => {
      const p = c.bugPage()!;
      const theirs = withBugRow(p.body, { ...BUG, title: 'Theirs' }, 'Ali');
      p.body = theirs.body;
      p.version++;
    };
    const r = await reportBug(DOWNLOAD, AUTH, { ...BUG, title: 'Mine' }, { fetchImpl: c.f });
    assert.equal(r.n, 3);
    assert.deepEqual(rowsOf(c.bugPage()!.body).slice(1).map((x) => [x[0], x[3]]), [['1', 'Run window freezes'], ['2', 'Theirs'], ['3', 'Mine']]);
    c.fail.put = 9;
    await assert.rejects(() => reportBug(DOWNLOAD, AUTH, { ...BUG, title: 'Busy' }, { fetchImpl: c.f }), /^Error: Confluence: HTTP 409 for \/rest\/api\/content\/\d+ – Version must be incremented on update$/);
    assert.equal(c.asked.filter((a) => a.method === 'PUT').length, 3 + 5, 'five tries');
  });

  it('the page made by another person at the same moment: theirs is used; not allowed to make it or to edit it: said in words', async () => {
    const c = confluence();
    // the first look finds no page; the other person's page is there when it is made
    const real = c.f;
    let raced = false;
    const racing = (async (input: string | URL, init?: RequestInit) => {
      if (!raced && (init?.method ?? 'GET') === 'POST') {
        raced = true;
        c.pages.set('8000', { id: '8000', title: BUG_PAGE_TITLE, space: 'KUR', parent: '144161681', version: 1, body: bugPageBody() });
      }
      return real(input, init);
    }) as typeof fetch;
    assert.equal((await reportBug(DOWNLOAD, AUTH, BUG, { fetchImpl: racing })).n, 1);
    assert.equal(c.pages.get('8000')!.version, 2, 'written on theirs');
    const no = confluence();
    no.fail.create = 1;
    // what to do is said: make the page by hand there, or get the right to add pages
    await assert.rejects(() => reportBug(DOWNLOAD, AUTH, BUG, { fetchImpl: no.f }), (e: Error) => e.message === 'Confluence: your token may not make the page "Kurultay – Bug reports" under "Kurultay downloads" (space KUR) – make that page there yourself (empty is fine; Kurultay then only adds its rows), or ask the space\'s admin for the right to add pages');
    no.fail.put = 1;
    no.fail.putStatus = 403;
    await assert.rejects(() => reportBug(DOWNLOAD, AUTH, BUG, { fetchImpl: no.f }), (e: Error) => e.message === 'Confluence: your token may not edit the page "Kurultay – Bug reports" – ask for the right to edit it (its page restrictions, or the space\'s permissions)');
  });

  it('the page made by hand where Kurultay may not make it: found by its title – also with a plain "-" –, empty is fine: the table is put on it, then the rows', async () => {
    for (const title of [BUG_PAGE_TITLE, 'Kurultay - Bug reports']) {
      const c = confluence();
      c.pages.set('7000', { id: '7000', title, space: 'KUR', parent: '144161681', version: 1, body: '' });
      // Kurultay may not make pages here: it does not try
      c.fail.create = 5;
      const one = await reportBug(DOWNLOAD, AUTH, BUG, { fetchImpl: c.f });
      assert.deepEqual([one.n, one.page], [1, title]);
      assert.equal((await reportBug(DOWNLOAD, AUTH, { ...BUG, title: 'Second' }, { fetchImpl: c.f })).n, 2);
      const rows = rowsOf(c.pages.get('7000')!.body);
      assert.deepEqual(rows.map((r) => r[0]), ['#', '1', '2']);
      assert.deepEqual(rows.slice(1).map((r) => r[3]), ['Run window freezes', 'Second']);
      assert.equal(c.asked.filter((a) => a.method === 'POST').length, 0, 'no page made');
      assert.equal(c.pages.size, 2);
    }
  });

  it('the sign-in: Bearer refused – user name and token (Basic); a sign-in page instead of an answer – the same; neither taken, or no token: said', async () => {
    const basic = confluence({ bearer: false, basic: true });
    assert.equal((await reportBug(DOWNLOAD, { token: 'pat', user: 'oz' }, BUG, { fetchImpl: basic.f })).n, 1);
    assert.deepEqual([...new Set(basic.asked.map((a) => a.auth.split(' ')[0]))], ['Bearer', 'Basic']);
    assert.equal(basic.asked.filter((a) => a.auth.startsWith('Bearer')).length, 1, 'Bearer tried once – then the way that worked');
    const page = confluence({ bearer: 'page', basic: true });
    assert.equal((await reportBug(DOWNLOAD, { token: 'pat', user: 'oz' }, BUG, { fetchImpl: page.f })).n, 1);
    await assert.rejects(() => reportBug(DOWNLOAD, { token: 'pat' }, BUG, { fetchImpl: confluence({ bearer: false }).f }), /^Error: Confluence did not take the token \(HTTP 401\): check CONFLUENCE_TOKEN – or the Jira user name for a sign-in with user name and token$/);
    await assert.rejects(() => reportBug(DOWNLOAD, { token: 'pat', user: 'oz' }, BUG, { fetchImpl: confluence({ bearer: false }).f }), /^Error: Confluence did not take the token \(HTTP 401\): check CONFLUENCE_TOKEN$/);
    await assert.rejects(() => reportBug(DOWNLOAD, {}, BUG, { fetchImpl: confluence().f }), /^Error: no token for Confluence: set the CONFLUENCE_TOKEN environment variable/);
  });

  it('the page given by space and title: looked up – there, or not (said); its space not said: said; who wrote it: Confluence\'s name for the token, else "someone"', async () => {
    const c = confluence({ me: null });
    assert.equal((await reportBug(`${BASE}/display/KUR/Kurultay+downloads`, AUTH, BUG, { fetchImpl: c.f })).n, 1);
    assert.equal(rowsOf(c.bugPage()!.body)[1][2], 'someone');
    await assert.rejects(() => reportBug(`${BASE}/display/KUR/Nope`, AUTH, BUG, { fetchImpl: c.f }), /^Error: no such page in Confluence: Nope in the space KUR$/);
    await assert.rejects(() => reportBug(`${BASE}/pages/viewpage.action?pageId=1`, AUTH, BUG, { fetchImpl: c.f }), /^Error: Confluence: HTTP 404 for \/rest\/api\/content\/1 – No content found$/);
    await assert.rejects(() => reportBug(DOWNLOAD, AUTH, BUG, { fetchImpl: confluence({ parentSpace: false }).f }), /^Error: Confluence did not say the space of the page Kurultay downloads$/);
  });

  it('what is written: a title (not empty, at most 200 characters), a description of at most 20000 – refused before anything is asked', async () => {
    const c = confluence();
    await assert.rejects(() => reportBug(DOWNLOAD, AUTH, { ...BUG, title: '   ' }, { fetchImpl: c.f }), /^Error: write what the bug is \(its title\)$/);
    await assert.rejects(() => reportBug(DOWNLOAD, AUTH, { ...BUG, title: 'x'.repeat(201) }, { fetchImpl: c.f }), /^Error: the title is too long \(201 characters, at most 200\) – put the rest in the description$/);
    await assert.rejects(() => reportBug(DOWNLOAD, AUTH, { ...BUG, description: 'x'.repeat(20_001) }, { fetchImpl: c.f }), /^Error: the description is too long \(20001 characters, at most 20000\)$/);
    assert.equal(c.asked.length, 0);
    assert.equal((await reportBug(DOWNLOAD, AUTH, { ...BUG, title: 'x'.repeat(200), description: 'y'.repeat(20_000) }, { fetchImpl: c.f })).n, 1);
  });
});

describe('Bug reports: the app\'s calls', () => {
  let kit: DesktopAgentKit;
  before(async () => {
    kit = await desktopAgentKit('k-app-bugs');
  });
  after(async () => kit?.close());
  const settings = (s: Record<string, unknown>) => {
    const file = join(kit.home, 'settings.json');
    const now = (() => {
      try {
        return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      } catch {
        return {};
      }
    })();
    writeFileSync(file, JSON.stringify({ ...now, ...s }));
  };

  it('where it goes: under the page of the update file, or the one of Settings; no token, no page or not a page: said – and Send is refused with it', async () => {
    const c = confluence();
    const svc = kit.service({ fetch: c.f });
    const env = process.env.CONFLUENCE_TOKEN;
    delete process.env.CONFLUENCE_TOKEN;
    try {
      settings({ update: { url: DOWNLOAD, token: '' }, bugs: { page: '' } });
      assert.deepEqual(await svc.call('bugs.where'), { page: DOWNLOAD, title: BUG_PAGE_TITLE, token: false, error: 'no token for Confluence: set the CONFLUENCE_TOKEN environment variable (or "update.token" in Settings › General)' });
      await assert.rejects(() => svc.call('bugs.report', { title: 'x' }), /^Error: no token for Confluence/);
      process.env.CONFLUENCE_TOKEN = 'pat';
      assert.deepEqual(await svc.call('bugs.where'), { page: DOWNLOAD, title: BUG_PAGE_TITLE, token: true });
      settings({ bugs: { page: `${BASE}/pages/viewpage.action?pageId=144161681` } });
      assert.equal(((await svc.call('bugs.where')) as { page: string }).page, `${BASE}/pages/viewpage.action?pageId=144161681`, 'the page of Settings first');
      settings({ bugs: { page: 'https://wiki.local/x/AbC' } });
      assert.match(((await svc.call('bugs.where')) as { error: string }).error, /^not an address of a Confluence page: https:\/\/wiki\.local\/x\/AbC/);
      await assert.rejects(() => svc.call('bugs.report', { title: 'x' }), /^Error: not an address of a Confluence page/);
      // both left empty: the download page of Kurultay
      settings({ update: { url: '' }, bugs: { page: '' } });
      assert.deepEqual(await svc.call('bugs.where'), { page: UPDATE_URL, title: BUG_PAGE_TITLE, token: true });
      await assert.rejects(() => svc.call('bugs.report', { title: '  ' }), /^Error: write what the bug is \(its title\)$/);
      assert.equal(c.asked.length, 0, 'nothing was asked');
    } finally {
      if (env === undefined) delete process.env.CONFLUENCE_TOKEN;
      else process.env.CONFLUENCE_TOKEN = env;
    }
  });

  it('sent: a row with what was written, Kurultay\'s version, the system and the time of this computer; the token of the updates (update.token before CONFLUENCE_TOKEN)', async () => {
    const c = confluence();
    const svc = kit.service({ fetch: c.f });
    settings({ update: { url: DOWNLOAD, token: 'pat' }, bugs: { page: '' } });
    const env = process.env.CONFLUENCE_TOKEN;
    process.env.CONFLUENCE_TOKEN = 'not-this-one';
    try {
      const r = (await svc.call('bugs.report', { title: 'The bar is empty', description: 'Opened Git.' })) as { n: number; url: string; page: string };
      assert.equal(r.n, 1);
      const row = rowsOf(c.bugPage()!.body)[1];
      const version = (JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as { version: string }).version;
      assert.deepEqual([row[0], row[2], row[3], row[4], row[5]], ['1', 'Özkan E', 'The bar is empty', 'Opened Git.', version]);
      assert.match(row[1], /^\d{4}-\d\d-\d\d \d\d:\d\d$/);
      const d = new Date();
      assert.ok(row[1].startsWith(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`), 'the date of this computer');
      assert.match(row[6], new RegExp(`^(Windows|macOS|Linux) \\S+ ${process.arch}$`));
      assert.ok(c.asked.every((a) => a.auth === 'Bearer pat'), 'update.token first');
    } finally {
      if (env === undefined) delete process.env.CONFLUENCE_TOKEN;
      else process.env.CONFLUENCE_TOKEN = env;
    }
  });
});
