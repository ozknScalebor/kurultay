import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { JiraConfig } from '../../src/config.js';
import { LIMITS } from '../../src/attachments/limits.js';
import { attachmentsDir, filesIn, getAttachment, pathIn, removeAttachment, renameAttachment } from '../../src/attachments/store.js';
import { WindowEyes } from '../../src/desktop/window-eyes.js';
import { JiraClient, JiraError, type JiraFile } from '../../src/integrations/jira.js';
import { attachmentsOf, filesText, looksLikePicture, noText, readIssueFiles, withoutFiles, type KeptFiles } from '../../src/integrations/jira-files.js';
import { bytesOf } from '../attachment-files.js';
import { jiraFiles, type How } from '../jira-attachments.js';

/** The files attached to a Jira issue: how each kind of Jira gives them, and which of them are read. */
const dir = mkdtempSync(join(tmpdir(), 'k-unit-jira-files-'));
before(() => { process.env.KURULTAY_HOME = join(dir, 'home'); });
const MB = 1024 * 1024;

const jira = jiraFiles();
let base = '';
const server = createServer((req, res) => {
  const url = req.url!;
  // (a Jira may live under a path of its own)
  if (url.startsWith('/jira/')) req.url = url.slice(5);
  if (jira.answer(req, res)) return;
  const issue = issues[/\/issue\/([A-Z]+-\d+)/.exec(url)?.[1] ?? ''];
  res.writeHead(issue ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(issue ?? {}));
});
const issues: Record<string, { key: string; fields: { attachment?: unknown[] } }> = {};
before(() => new Promise<void>((r) => server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${(server.address() as { port: number }).port}`; r(); })));
after(() => { server.close(); server.closeAllConnections(); });

let n = 0;
/** an issue with one file, as the client reads it */
async function attached(name: string, data: Buffer | string, o: Parameters<typeof jira.attach>[3] = {}, c = client()): Promise<{ id: string; f: JiraFile; key: string }> {
  const key = `ABC-${++n}`;
  issues[key] = { key, fields: {} };
  const id = jira.attach(issues[key], name, data, o);
  return { id, key, f: (await c.issue(key)).files![0] };
}
const client = (cfg: Partial<JiraConfig> = { token: 'pat' }, at = base, doFetch?: typeof fetch): JiraClient => new JiraClient({ url: at, ...cfg } as JiraConfig, doFetch);
/** a Jira Cloud, which is known by its name: what it is asked goes to the stand-in */
const cloud = (cfg: Partial<JiraConfig>): JiraClient => client(cfg, 'https://sirket.atlassian.net', (u, i) => fetch(String(u).replace('https://sirket.atlassian.net', base), i));
const until = async (f: () => boolean): Promise<void> => { while (!f()) await new Promise((r) => setTimeout(r, 5)); };
const text = (b: Uint8Array): string => Buffer.from(b).toString('utf8');
const fails = (p: Promise<unknown>): Promise<string> => p.then(() => assert.fail('it was given'), (e: Error) => { assert.ok(e instanceof JiraError, String(e)); return e.message; });
beforeEach(() => { jira.reads.length = 0; });

describe('what Jira says of the files of an issue', () => {
  it('oldest first, with who and when; none said is not the same as none there', async () => {
    issues['ABC-900'] = { key: 'ABC-900', fields: {} };
    assert.equal((await client().issue('ABC-900')).files, undefined, 'attachments are switched off in this Jira');
    issues['ABC-900'].fields.attachment = [];
    assert.deepEqual((await client().issue('ABC-900')).files, []);
    issues['ABC-900'].fields.attachment = [
      { id: 12, filename: 'b.txt', size: 5, created: '2026-12-21T10:00:00.000+0300' }, { id: '11', filename: 'a.txt', size: '4', created: '2026-12-21T08:00:00.000+0000', author: { name: 'ayse' }, mimeType: 'text/plain' },
      null, { filename: 'without a number' }, { id: 13 }, { id: 9, filename: 'c', size: 1, created: '2026-12-21T07:00:00.000Z' },
    ];
    assert.deepEqual((await client().issue('ABC-900')).files, [
      { id: '13', name: 'file-13', size: 0, created: '' }, { id: '9', name: 'c', size: 1, created: '2026-12-21T07:00:00.000Z' },
      { id: '12', name: 'b.txt', size: 5, created: '2026-12-21T10:00:00.000+0300' }, { id: '11', name: 'a.txt', size: 4, created: '2026-12-21T08:00:00.000+0000', author: 'ayse', type: 'text/plain' },
    ]);
  });
});

describe('a file of an issue, from each kind of Jira', () => {
  it('Server and Data Center: from the address it names – on the Jira of the settings, wherever that one says it is', async () => {
    const { id, f } = await attached('şema (1).png', bytesOf('picture.png'), { type: 'image/png' });
    assert.ok(f.at!.startsWith('https://jira.sirket.local/secure/attachment/'));
    assert.deepEqual(Buffer.from(await client().file(f, MB)), bytesOf('picture.png'));
    assert.deepEqual(jira.reads, [{ id, url: `/secure/attachment/${id}/${encodeURIComponent('şema (1).png')}`, auth: 'Bearer pat' }]);
    // the Jira under a path of its own
    assert.deepEqual(Buffer.from(await client({ token: 'pat' }, `${base}/jira/`).file({ ...f, at: `https://sirket.local/jira/secure/attachment/${id}/x.png?a=1` }, MB)), bytesOf('picture.png'));
    assert.equal(jira.reads[1].url, `/secure/attachment/${id}/x.png`);
    // no address said
    await client().file({ ...f, at: undefined }, MB);
    assert.equal(jira.reads[2].url, jira.reads[0].url);
    // an address that is none of Jira's own: not followed
    await client().file({ ...f, at: `http://127.0.0.1:1/steal?/secure/attachments/${id}` }, MB);
    assert.equal(jira.reads[3].url, jira.reads[0].url);
  });

  it('with user name and password; asked for them once more in the way an older Jira wants it', async () => {
    const auth = `Basic ${Buffer.from('ayse:şifre').toString('base64')}`;
    const { f, id } = await attached('a.txt', 'metin', { type: 'text/plain', how: [{ signIn: true }] });
    assert.equal(text(await client({ username: 'ayse', password: 'şifre' }).file(f, MB)), 'metin');
    assert.deepEqual(jira.reads.map((r) => [r.url, r.auth]), [[`/secure/attachment/${id}/a.txt`, auth], [`/secure/attachment/${id}/a.txt?os_authType=basic`, auth]]);
  });

  it('Cloud: from the address of its API, without being sent on to another server', async () => {
    const c = cloud({ username: 'a@example.com', token: 'api' });
    const { f, id } = await attached('a.pdf', 'pdf', { cloud: true }, c);
    assert.equal(text(await c.file(f, MB)), 'pdf');
    assert.deepEqual(jira.reads, [{ id, url: `/rest/api/2/attachment/content/${id}?redirect=false`, auth: `Basic ${Buffer.from('a@example.com:api').toString('base64')}` }]);
    // (a Data Center that names the same place)
    assert.equal(text(await client().file(f, MB)), 'pdf');
    assert.equal(jira.reads[1].url, jira.reads[0].url);
  });

  it('the sign-in page instead of the file is no file: said with what to do – and an attached HTML page is one', async () => {
    const never = Array.from({ length: 5 }, (): How => ({ signIn: true }));
    const { f } = await attached('a.png', bytesOf('picture.png'), { type: 'image/png', how: never });
    assert.equal(await fails(client().file(f, MB)), 'Jira gave its sign-in page instead of the file – a Jira before 8.17 gives no files to a personal access token: use user name and password (Settings › Jira)');
    assert.equal(jira.reads.length, 1, 'a token is asked once');
    assert.equal(await fails(client({ username: 'a', password: 'b' }).file(f, MB)), 'Jira gave its sign-in page instead of the file');
    const page = await attached('rapor.html', '<html><title>Log in</title></html>', { type: 'text/html' });
    assert.equal(text(await client().file(page.f, MB)), '<html><title>Log in</title></html>');
  });

  it('refused, gone, broken off, too large: said in words', async () => {
    const { f } = await attached('a.txt', 'x'.repeat(100), { how: [{ status: 401 }, { status: 403 }, { status: 500 }, { cut: 10 }] });
    assert.equal(await fails(client().file(f, MB)), 'Jira did not accept the sign-in (HTTP 401)');
    assert.equal(await fails(client().file(f, MB)), 'your account may not read it (HTTP 403)');
    assert.equal(await fails(client().file(f, MB)), 'Jira did not give it (HTTP 500)');
    await assert.rejects(client().file(f, MB), TypeError, 'the connection broke in the middle');
    assert.equal(await fails(client().file({ ...f, size: 120 }, MB)), 'it did not come whole (100 of 120 bytes)');
    assert.equal(await fails(client().file({ ...f, id: '1', at: undefined }, MB)), 'it is not there any more (HTTP 404)');
    const large = await attached('b.bin', Buffer.alloc(3 * MB), { size: 10 });
    assert.equal(await fails(client().file(large.f, 2 * MB)), 'it is larger than 2 MB', 'whatever it said before');
  });

  it('a stop ends it at once', async () => {
    let go = (): void => undefined;
    const { f } = await attached('a.txt', 'x', { how: [{ after: new Promise<void>((r) => { go = r; }) }] });
    const ctl = new AbortController();
    const p = client().file(f, MB, ctl.signal);
    setTimeout(() => ctl.abort(new Error('stopped')), 50);
    await assert.rejects(p, /stopped/);
    go();
  });
});

describe('which files of an issue are read', () => {
  const kept = (): string[] => (existsSync(attachmentsDir()) ? readdirSync(attachmentsDir()) : []);
  beforeEach(() => kept().forEach((id) => removeAttachment(id)));
  /** an issue with these files, oldest first */
  async function issueWith(...files: Array<[name: string, data: Buffer | string, o?: Parameters<typeof jira.attach>[3]]>): Promise<JiraFile[]> {
    const key = `ABC-${++n}`;
    issues[key] = { key, fields: {} };
    for (const [name, data, o] of files) jira.attach(issues[key], name, data, o);
    return (await client().issue(key)).files!;
  }
  const names = (marks: string[]): string[] => filesIn(marks.join(' ')).map((f) => f.name);

  it('what can hold no text is not even fetched, and why', async () => {
    const f = (name: string, type?: string, size = 5): JiraFile => ({ id: '1', name, size, created: '', ...(type ? { type } : {}) });
    const why: Array<[JiraFile, string | undefined]> = [
      [f('a.mp4', 'video/mp4'), 'a video'], [f('a.mp3', 'audio/mpeg'), 'a sound'], [f('a.zip', 'application/zip'), 'a packed file: what is in it is not read'], [f('LOG.TAR.GZ'), 'a packed file: what is in it is not read'],
      [f('setup.exe'), 'a program, not a text'], [f('bos.txt', 'text/plain', 0), 'it is empty'], [f('b.log', 'text/plain', 50 * MB + 1), 'it is too large – 51 MB, and a file may have 50 MB'],
      // (a browser takes a TypeScript file for a video)
      [f('app.ts', 'video/mp2t'), undefined], [f('a.log', 'application/octet-stream'), undefined], [f('b.log', 'text/plain', 50 * MB), undefined], [f('old.doc', 'application/msword'), undefined], [f('a.docx', 'application/zip'), undefined],
    ];
    for (const [x, w] of why) assert.equal(noText(x), w, x.name);
    assert.deepEqual([f('a.PNG'), f('ekran', 'image/png'), f('a.svg', 'image/svg+xml'), f('a.tiff', 'image/tiff'), f('a.txt')].map(looksLikePicture), [true, true, true, false, false]);
  });

  it('the ones the text names come first, then the newest; of two with one name the newest has it, the other one says that it is older', async () => {
    const files = await issueWith(['ekran.png', bytesOf('picture.png'), { created: '2026-12-01T08:05:00.000+0000' }], ['eski.txt', 'ESKI'], ['Şema.txt', 'SEMA'], ['son.txt', 'SON'], ['ekran.png', bytesOf('dot.png')]);
    // (names are compared as they look: small letters, and an "ş" that is made of two signs)
    const r = await readIssueFiles({ client: client(), files, text: 'See !ekran.png|thumbnail! and [^ŞEMA.txt].'.normalize('NFD') });
    assert.deepEqual(names(r.marks), ['ekran.png', 'Şema.txt', 'son.txt', 'eski.txt', 'ekran (older, 2026-12-01 08.05).png']);
    assert.deepEqual(r.fresh, r.marks);
    assert.deepEqual([r.unread, Object.keys(r.kept).sort()], [[], files.map((f) => f.id).sort()]);
    const newest = getAttachment(r.kept[files[4].id])!;
    assert.deepEqual(readFileSync(pathIn(newest)), bytesOf('dot.png'));
    assert.equal(filesText(r), `Files attached to the issue in Jira:\n${r.marks.join(' ')}`);
    assert.equal(filesText({ marks: [], unread: [] }), '');
  });

  it('what is here is not fetched again; what is gone in Jira goes from the list; one that could not be read is tried again only when asked to', async () => {
    const files = await issueWith(['a.txt', 'A'], ['b.pdf', bytesOf('password.pdf')], ['c.txt', 'C']);
    const one = await readIssueFiles({ client: client(), files });
    assert.equal(one.kept[files[1].id], '!it is protected with a password – save it without one and attach that');
    assert.deepEqual(attachmentsOf(one.kept).length, 2);
    jira.reads.length = 0;
    const two = await readIssueFiles({ client: client(), files: files.slice(0, 2), kept: one.kept });
    assert.deepEqual([two.fresh, two.marks.length, jira.reads.length], [[], 1, 0]);
    assert.deepEqual(two.kept, { [files[0].id]: one.kept[files[0].id], [files[1].id]: one.kept[files[1].id] });
    assert.deepEqual(two.unread, [{ id: files[1].id, name: 'b.pdf', why: 'it is protected with a password – save it without one and attach that' }]);
    // another version of Kurultay may read it; one whose copy is gone here is fetched again, and is nothing new
    removeAttachment(one.kept[files[0].id]);
    const three = await readIssueFiles({ client: client(), files: files.slice(0, 2), kept: two.kept, again: true });
    assert.deepEqual([three.fresh, names(three.marks), jira.reads.map((r) => r.id).sort()], [[], ['a.txt'], [files[0].id, files[1].id]]);
  });

  it('a new version of one that is here: the old one says from then on that it is older, and is the newest again when the new one is deleted', async () => {
    const files = await issueWith(['spec.txt', 'V1', { created: '2026-12-19T08:01:00.000+0000' }], ['spec.txt', 'V2'], ['not.txt', 'NOT']);
    const one = await readIssueFiles({ client: client(), files: files.slice(0, 1) });
    assert.deepEqual(names(one.marks), ['spec.txt']);
    // (only those that are asked for are fetched; the others that are not here are left out)
    const two = await readIssueFiles({ client: client(), files, kept: one.kept, only: (f) => f.id === files[1].id });
    assert.deepEqual([names(two.marks), names(two.fresh), two.unread], [['spec.txt', 'spec (older, 2026-12-19 08.01).txt'], ['spec.txt'], []]);
    const old = getAttachment(one.kept[files[0].id])!;
    assert.deepEqual([old.name, readFileSync(pathIn(old), 'utf8')], ['spec (older, 2026-12-19 08.01).txt', 'V1']);
    const three = await readIssueFiles({ client: client(), files: files.slice(0, 1), kept: two.kept });
    assert.deepEqual([names(three.marks), getAttachment(old.id)!.name, three.fresh], [['spec.txt'], 'spec.txt', []]);
    assert.deepEqual(files.map((f) => jira.asked(f.id)), [1, 1, 0]);
    // the same name is nothing to write; one that is gone keeps the name it had
    assert.equal(renameAttachment(getAttachment(old.id)!, 'spec.txt').name, 'spec.txt');
    const gone = getAttachment(old.id)!;
    removeAttachment(old.id);
    assert.equal(renameAttachment(gone, 'x.txt').name, 'spec.txt');
  });

  it('a connection that breaks is tried once more; what Jira does not give now is not kept as unreadable', async () => {
    const files = await issueWith(['kopuk.txt', 'x'.repeat(50), { how: [{ cut: 5 }] }], ['eksik.txt', 'y', { size: 9 }], ['yok.txt', 'z', { how: [{ status: 503 }] }], ['iyi.txt', 'IYI']);
    const r = await readIssueFiles({ client: client(), files });
    assert.deepEqual(names(r.marks), ['iyi.txt', 'kopuk.txt']);
    assert.deepEqual(r.unread, [{ id: files[2].id, name: 'yok.txt', why: 'Jira did not give it (HTTP 503)', later: true }, { id: files[1].id, name: 'eksik.txt', why: 'it did not come whole (1 of 9 bytes)', later: true }]);
    assert.deepEqual(files.map((f) => jira.asked(f.id)), [2, 2, 1, 1]);
    assert.deepEqual(Object.keys(r.kept).sort(), [files[0].id, files[3].id].sort());
    assert.equal(kept().length, 2, 'and nothing half is left on the disk');
    // no answer at all
    const dead = await readIssueFiles({ client: client({ token: 'x' }, 'http://127.0.0.1:1'), files: files.slice(3) });
    assert.match(dead.unread[0].why, /^Jira did not give it \(fetch failed/);
  });

  it('at most 50 files and 300 MB of an issue, the ones it names and the newest first', async () => {
    const many = Array.from({ length: 53 }, (_, i): JiraFile => ({ id: String(i), name: `${i}.txt`, size: 2, created: '' }));
    const asked: string[] = [];
    const give = { file: (f: JiraFile): Promise<Uint8Array> => { asked.push(f.id); return Promise.resolve(Buffer.from('ab')); } };
    const r = await readIssueFiles({ client: give, files: many, text: 'only 0.txt matters' });
    assert.equal(LIMITS.issueFiles, 50);
    assert.deepEqual([asked.length, asked[0], r.marks.length], [50, '0', 50]);
    assert.deepEqual(r.unread.map((u) => [u.name, u.why]), ['3.txt', '2.txt', '1.txt'].map((x) => [x, 'the issue has more than 50 files']));
    const big = Array.from({ length: 8 }, (_, i): JiraFile => ({ id: `b${i}`, name: `b${i}.txt`, size: i ? 45 * MB : 10 * MB, created: '' }));
    const s = await readIssueFiles({ client: give, files: big });
    assert.deepEqual(names(s.marks), ['b7.txt', 'b6.txt', 'b5.txt', 'b4.txt', 'b3.txt', 'b2.txt', 'b0.txt'], 'six of 45 MB, and the small one still has room');
    assert.deepEqual(s.unread.map((u) => [u.name, u.why]), [['b1.txt', "the issue's files are more than 300 MB together"]]);
    // what is said of very many that are not read stays short
    const t = filesText({ marks: [], unread: Array.from({ length: 40 }, (_, i) => ({ id: `${i}`, name: `${i}\n.zip`, why: 'packed' })) });
    assert.ok(t.startsWith('Files attached to the issue in Jira, not read: 0 .zip (packed); 1 .zip (packed)') && t.endsWith('29 .zip (packed); and 10 more') && !t.includes('\n'), t);
  });

  it('a picture goes through the window; a stop ends all of it and keeps nothing', async () => {
    const files = await issueWith(['a.bmp', bytesOf('old.bmp')], ['a.txt', 'A']);
    const see = (name: string, data: Uint8Array): Promise<{ view: string; width: number; height: number } | undefined> => Promise.resolve(name.endsWith('.bmp') && data.length ? { view: `data:image/png;base64,${bytesOf('dot.png').toString('base64')}`, width: 1, height: 1 } : undefined);
    const r = await readIssueFiles({ client: client(), files, see });
    assert.equal(getAttachment(r.kept[files[0].id])!.kind, 'image');
    kept().forEach((id) => removeAttachment(id));
    const ctl = new AbortController();
    await assert.rejects(readIssueFiles({ client: client(), files, signal: ctl.signal, see: () => { ctl.abort(new Error('stopped')); return Promise.resolve(undefined); } }), /stopped/);
    assert.deepEqual(kept(), []);
  });

  it('a stop does not wait for a window that looks at a picture, nor for a long reading – and what was read before it goes, too', async () => {
    const files = await issueWith(['b.png', bytesOf('picture.png')], ['a.txt', 'A'], ['c.txt', 'C']);
    const ctl = new AbortController();
    let t = 0;
    const p = readIssueFiles({ client: client(), files, signal: ctl.signal, see: (name) => {
      if (name !== 'b.png') return Promise.resolve(undefined);
      // (the two texts are here by then)
      void until(() => kept().length === 2).then(() => { t = Date.now(); ctl.abort(new Error('stopped')); });
      return new Promise(() => undefined);
    } });
    await assert.rejects(p, /stopped/);
    assert.ok(t && Date.now() - t < 2000, `${Date.now() - t} ms`);
    assert.deepEqual(kept(), []);
    // in the middle of a reading: a sheet with very many cells
    const long = await issueWith(['a.csv', Array.from({ length: 200_000 }, (_, i) => `${i};${i * 2};x`).join('\n')], ['b.xlsx', bytesOf('excel.xlsx')]);
    const two = new AbortController();
    const q = readIssueFiles({ client: client(), files: long, signal: two.signal, see: () => { setTimeout(() => two.abort(new Error('stopped')), 5); return Promise.resolve(undefined); } });
    await assert.rejects(q, /stopped/);
    assert.deepEqual(kept(), []);
    // the next one is read as if nothing had been
    assert.equal((await readIssueFiles({ client: client(), files })).marks.length, 3);
  });

  it('a task says which file it wants in words: the names of what is attached to the issue are none of them', () => {
    const task = `ABC-1: Fix it as in calc.c\n\n${filesText({ marks: ['[[file:aaaaaaaaaaaa repro.py]]'], unread: [{ id: '1', name: 'tmp/x.zip', why: 'packed' }] })}\n\n${filesText({ marks: [], unread: [{ id: '1', name: 'quick_test.zip', why: 'packed' }] })}\nEnd.`;
    const words = withoutFiles(task);
    assert.ok(words.includes('calc.c') && words.includes('End.') && !/repro\.py|x\.zip|quick_test/.test(words), words);
  });

  it('a name with a path in it, a very long one, one that looks like a mark', async () => {
    const files = await issueWith(['../../a.txt', 'A'], [`${'uzun '.repeat(60)}.txt`, 'B'], ['x]] [[file:aaaaaaaaaaaa y.txt', 'C']);
    const r = await readIssueFiles({ client: client(), files });
    assert.equal(r.marks.length, 3);
    assert.equal(filesIn(r.marks.join(' ')).length, 3, r.marks.join(' '));
    const k: KeptFiles = r.kept;
    for (const id of attachmentsOf(k)) assert.ok(pathIn(getAttachment(id)!).startsWith(join(attachmentsDir(), id)), pathIn(getAttachment(id)!));
  });
});

describe('pictures the window makes ready', () => {
  const PNG = bytesOf('picture.png');
  const seen = { view: 'data:image/png;base64,AA==', width: 2, height: 2 };
  it('none waits for a window that never said it is there; a file that is no picture is not shown to it', async () => {
    let told = 0;
    const e = new WindowEyes({ tell: () => { told++; } });
    assert.equal(await e.see('a.png', PNG), undefined);
    assert.deepEqual(e.next(), {});
    assert.equal(await e.see('a.txt', Buffer.from('text')), undefined);
    assert.equal(told, 0);
  });
  it('each picture is taken once, in turn, and answered by its number', async () => {
    let told = 0;
    const e = new WindowEyes({ tell: () => { told++; } });
    e.next();
    const [one, two] = [e.see('1.png', PNG), e.see('2.png', PNG)];
    const [a, b] = [e.next(), e.next()] as Array<{ id: string; name: string; data: Uint8Array }>;
    assert.deepEqual([a.name, b.name, told, e.next()], ['1.png', '2.png', 2, {}]);
    e.seen(b.id, undefined);
    e.seen('nobody', seen);
    e.seen(a.id, seen);
    assert.deepEqual([await one, await two], [seen, undefined]);
  });
  it('a window that is closed, or does not come to an end with one, holds nothing up', async () => {
    const e = new WindowEyes({ tell: () => undefined, takeMs: 40, lookMs: 40 });
    e.next();
    const slow = e.see('1.png', PNG);
    const x = e.next() as { id: string };
    assert.equal(await slow, undefined, 'taken and never answered');
    e.seen(x.id, seen);
    assert.equal(await e.see('2.png', PNG), undefined, 'not taken');
    const t = Date.now();
    assert.equal(await e.see('3.png', PNG), undefined);
    assert.ok(Date.now() - t < 30, 'the next ones do not wait for it');
    // it is opened again
    e.next();
    const again = e.see('4.png', PNG);
    e.seen((e.next() as { id: string }).id, seen);
    assert.deepEqual(await again, seen);
  });
});
