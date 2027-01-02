// Files in the real window: + (Skills, File), Ctrl+V, a drop and × on every screen one writes in – a session's chat, a
// Jira issue's (Manual), Fix with AI's, Ask, the first note of Run's window, the note under an issue, the window of Add
// note, and the notes on a review (Git and Local) – what the model gets of each picture, and what is left of a file when
// what it was with is deleted. Run after ui.test.mjs, not beside it (they share the display and the clipboard).
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';
import { _electron } from 'playwright-core';
import { agentsInPlace } from './agents-in-place.mjs';
import { forged } from './atlassian.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..');
const { startMockServer } = await import(pathToFileURL(join(repo, 'dist', 'src', 'mock', 'server.js')).href);
const { jiraFiles } = await import(pathToFileURL(join(repo, 'dist', 'test', 'jira-attachments.js')).href);
const { fakeHost } = await import(pathToFileURL(join(repo, 'dist', 'test', 'fake-git-host.js')).href);
const FX = join(repo, 'test', 'fixtures', 'attachments');
const shots = process.env.KURULTAY_UI_SHOTS ? join(here, '..', 'test-output') : undefined;
if (shots) mkdirSync(shots, { recursive: true });

const tmp = (p) => mkdtempSync(join(tmpdir(), p));
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const home = tmp('k-uif-home-');
const drops = tmp('k-uif-files-');
const project = tmp('k-uif-proj-');
const errors = [];
let app;
let w;
let mock;
/** its models: changed here, they are other models from the next request on */
let served;
let host;
let jira;
/** every request of an agent's turn and of Ask: the last message and the pictures of the request */
const seen = [];
/** the turn "HOLD ON" works until this lets go */
let held = Promise.resolve();

/** a PNG of this size in one colour (or with a stripe down its middle) */
function png(width, height, { stripe = false } = {}) {
  const line = Buffer.alloc(1 + width * 3, 0xee);
  line[0] = 0;
  if (stripe) for (let x = Math.floor(width / 2); x < width; x++) line.fill(0x22, 1 + x * 3, 4 + x * 3);
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = table[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.concat(Array(height).fill(line)))), chunk('IEND', Buffer.alloc(0))]);
}
/** a white PNG of many points in few bytes */
function wide(side) {
  const p = png(8, 8);
  const head = Buffer.from(p.subarray(0, 33));
  head.writeUInt32BE(side, 16);
  head.writeUInt32BE(side, 20);
  head.set([1, 0], 24);
  // (the sum of its head: worked out anew)
  let c = 0xffffffff;
  for (const x of head.subarray(12, 29)) { c ^= x; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; }
  head.writeUInt32BE((c ^ 0xffffffff) >>> 0, 29);
  const data = deflateSync(Buffer.alloc((1 + Math.ceil(side / 8)) * side, 0xff).map((x, i) => (i % (1 + Math.ceil(side / 8)) ? x : 0)));
  const idat = Buffer.alloc(data.length + 12);
  idat.writeUInt32BE(data.length, 0);
  idat.write('IDAT', 4, 'latin1');
  data.copy(idat, 8);
  c = 0xffffffff;
  for (const x of idat.subarray(4, data.length + 8)) { c ^= x; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; }
  idat.writeUInt32BE((c ^ 0xffffffff) >>> 0, data.length + 8);
  return Buffer.concat([head, idat, p.subarray(-12)]);
}
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100">';
/** a drawing of a few lines that draws ten of what draws ten … : as often as 10 to the power of `levels` */
const bomb = (levels, to = '#a') => `${SVG}<defs><g id="a0"><rect width="9" height="9"/></g>${Array.from({ length: levels }, (_, i) => `<g id="a${i + 1}">${`<use href="${to}${i}"/>`.repeat(10)}</g>`).join('')}</defs><use href="${to}${levels}"/></svg>`;
const made = (name, data) => { const p = join(drops, name); writeFileSync(p, data); return p; };
const fx = (name) => join(FX, name);

/** a Jira with these issues: enough of it for the list, an issue and its comments */
async function fakeJira() {
  const files = jiraFiles();
  const issues = ['ABC-1', 'ABC-2', 'ABC-3', 'ABC-4', 'ABC-5', 'ABC-6', 'ABC-7', 'ABC-8'].map((key) => ({ key, fields: { summary: `Issue ${key}`, description: 'Do it as the files say.', status: { name: 'To Do' }, updated: '2026-12-15', project: { key: 'ABC' }, comment: { comments: [] } } }));
  const comments = [];
  /** down: every read of the list finds its connection broken; drop: so many of the next ones */
  const say = { down: false, drop: 0 };
  const server = createServer((req, res) => {
    if (files.answer(req, res) || forged(req, res)) return;
    if (req.url?.startsWith('/rest/api/2/search') && (say.down || (say.drop > 0 && say.drop--))) return req.socket.destroy();
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      const json = (code, v) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(v));
      const url = req.url ?? '';
      if (url.startsWith('/rest/api/2/search')) return json(200, { issues });
      if (url === '/rest/api/2/serverInfo') return json(200, { version: '8.20.4', deploymentType: 'Server' });
      if (url === '/rest/api/2/myself') return json(200, { name: 'oz', displayName: 'Test User' });
      if (url.startsWith('/rest/api/2/mypermissions')) return json(200, { permissions: { ADD_COMMENTS: { havePermission: true } } });
      const m = /^\/rest\/api\/2\/issue\/([A-Z]+-\d+)(\/comment)?/.exec(url);
      const it = m && issues.find((i) => i.key === m[1]);
      if (!it) return json(404, {});
      if (!m[2]) return json(200, it);
      comments.push(JSON.parse(raw).body);
      return json(201, { id: String(100 + comments.length) });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, comments, files, say, issue: (key) => issues.find((i) => i.key === key), close: () => { server.closeAllConnections?.(); server.close(); } };
}

const access = () => ({ baseUrl: mock.url, apiKey: '', models: ['seer', 'reader'], helper: { baseUrl: '', models: [] }, jira: { url: jira.url, token: 'pat', username: '', mention: '' }, ...host.access() });
const FILES = { 'src/math.js': 'export const add = (a, b) => a + b;\n', 'README.md': '# app\n' };

before(async () => {
  for (const [p, c] of Object.entries(FILES)) {
    mkdirSync(dirname(join(project, p)), { recursive: true });
    writeFileSync(join(project, p), c);
  }
  git(project, 'init', '-q', '-b', 'main');
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', 'init');
  writeFileSync(join(project, 'src/math.js'), `${FILES['src/math.js']}export const one = 1;\n`);
  const answer = (r) => {
    const last = String(r.messages.at(-1)?.content ?? '');
    const agent = r.messages[0]?.content === 'You are the test agent.';
    if (!agent && !/^Answer the question clearly/.test(String(r.messages[0]?.content ?? ''))) return undefined;
    seen.push({ model: r.model, text: String(r.messages.filter((m) => m.role === 'user').at(-1)?.content ?? ''), images: r.images, all: JSON.stringify(r.messages) });
    if (/HOLD ON/.test(last)) return { content: 'Held.', after: held };
    if (/ASK ME$/.test(last)) return { toolCall: { name: 'ask_user_question', args: { questions: [{ question: 'Which colour?', header: 'Colour', options: [{ label: 'Blue', description: '' }, { label: 'Red', description: '' }], multiSelect: false }] } } };
    if (/# Review comments on the merge request/.test(last)) return { content: 'Comment 1: do – as it says' };
    return { content: `I see ${r.images.length} picture${r.images.length === 1 ? '' : 's'}.` };
  };
  served = [{ id: 'seer', images: true }, { id: 'reader' }].map((m) => ({ ...m, quality: 'good', tools: true, ctx: 65_536, handler: answer }));
  mock = await startMockServer(served);
  host = await fakeHost('gitlab', { files: FILES, me: 'ozkan' });
  host.commit('feat/twice', { 'src/math.js': `${FILES['src/math.js']}export var twice = (a) => a * 2;\n` }, 'Add twice');
  host.open({ iid: 1, title: 'Add twice', description: 'Doubles.', author: 'ali', branch: 'feat/twice' });
  host.say(1, 'ayse', 'var → const', { path: 'src/math.js', line: 2 });
  jira = await fakeJira();
  // two groups of skills, so that Skills opens a panel of groups
  for (const [name, tag] of [['zz-plan', 'planning'], ['zz-test', 'testing']]) {
    mkdirSync(join(home, 'skills', name), { recursive: true });
    writeFileSync(join(home, 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name}\ntag: ${tag}\n---\n# ${name}\n`);
  }
  agentsInPlace(home);
  const packaged = process.env.KURULTAY_APP_EXE;
  app = await _electron.launch({
    executablePath: packaged ?? (await import('electron')).default,
    args: [...(packaged ? [] : [join(here, '..')]), `--user-data-dir=${join(home, 'browser-data')}`, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    // (a file's name with other letters is not found by Chromium where no language is set: a bare Linux machine)
    env: { ...process.env, ...(process.platform === 'linux' ? { LC_ALL: 'C.UTF-8' } : {}), KURULTAY_HOME: home, KURULTAY_DESKTOP_TEST: '1', KURULTAY_TEST_AGENT: join(repo, 'dist', 'test', 'scripted-acp-agent.js') },
  });
  w = await app.firstWindow();
  w.on('pageerror', (e) => errors.push(e.message));
  w.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  // (with one listener there all the time no chooser of the system ever opens: set on and off for each, a key was faster)
  w.on('filechooser', () => undefined);
  await w.setViewportSize({ width: 1280, height: 820 });
  await call('settings.save', { access: access() });
  await call('projects.add', { path: project });
  await call('test.models', { kind: 'quick' });
});
after(async () => {
  await app?.close().catch(() => undefined);
  await mock?.close();
  await host?.close();
  jira?.close();
});

async function call(method, params = {}) {
  const r = await w.evaluate(([m, p]) => window.kurultay.call(m, p), [method, params]);
  if (r.error !== undefined) throw new Error(`${method}: ${r.error}`);
  return r.value;
}
const go = (hash) => w.evaluate((h) => (location.hash = h), hash);
const shot = async (name) => shots && w.screenshot({ path: join(shots, `${name}.png`) });
/** the files the app keeps, by their folder */
const kept = () => { const d = join(home, 'attachments'); return existsSync(d) ? readdirSync(d) : []; };
async function until(fn, what, ms = 30_000) {
  for (const end = Date.now() + ms; ; ) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}; the window says: ${await says()}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}
/** what stands in the window (its left panel aside), for a failure on a machine nobody looks at */
const says = () => w.locator('main.screen').innerText({ timeout: 2000 }).then((t) => t.replace(/\s*\n\s*/g, ' | ').slice(0, 1500), (e) => `nothing (${e.message.split('\n')[0]})`);
/** the chips in a box, read (none is still being read) */
const chips = async (area, n) => {
  let c;
  const read = async () => {
    c = await area.locator('.attached .fchip').evaluateAll((els) => els.map((e) => ({ id: e.dataset.file, busy: e.getAttribute('aria-busy') === 'true', bad: e.classList.contains('bad'), pic: e.classList.contains('pic'), name: e.querySelector('img')?.alt ?? e.querySelector('b')?.textContent, small: e.querySelector('small')?.textContent })));
    return c.length === n && c.every((x) => !x.busy) ? c : undefined;
  };
  return until(read, `${n} files in the box`).catch((e) => { throw new Error(`${e.message}: ${JSON.stringify(c)}`, { cause: e }); });
};
/** the + of a box, and File in it: these files chosen */
async function choose(area, skills, ...paths) {
  const chooser = w.waitForEvent('filechooser');
  if (skills) {
    await area.getByRole('button', { name: 'Add', exact: true }).click();
    await w.getByRole('menu', { name: 'Add' }).getByRole('menuitem', { name: /^File/ }).click();
  } else await area.getByRole('button', { name: 'Add a file' }).click();
  await (await chooser).setFiles(paths);
}
/** a picture (and a text) on the computer's clipboard, as a screenshot tool puts it there */
const copy = (o) => app.evaluate(async ({ clipboard, ClipboardItem }, { text, picture }) => clipboard.write([new ClipboardItem({ ...(picture ? { 'image/png': new Blob([Buffer.from(picture, 'base64')], { type: 'image/png' }) } : {}), ...(text ? { 'text/plain': text } : {}) })]), { ...o, picture: o.picture && readFileSync(o.picture).toString('base64') });
/** files dropped from outside on an element, as the file manager gives them (with their places on the disk) */
async function dropOn(el, ...paths) {
  const b = await el.boundingBox();
  const at = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  const cdp = await w.context().newCDPSession(w);
  const data = { items: [], files: paths, dragOperationsMask: 1 };
  for (const type of ['dragEnter', 'dragOver', 'drop']) {
    await cdp.send('Input.dispatchDragEvent', { type, ...at, data });
    if (type === 'dragOver') await until(() => w.locator('.dropping').count(), 'the box lit while the files are over it');
  }
  await cdp.detach();
  assert.equal(await w.locator('.dropping').count(), 0);
}

/**
 * A request of the window that takes long, or fails: held until the returned function is called (`why`: with this error,
 * and `count` says how many came). Files are read on in the meantime, as with a long document or a slow disk.
 */
async function hold(method, why) {
  await app.evaluate(({ ipcMain }, [m, error]) => {
    const all = ipcMain._invokeHandlers;
    globalThis.kReal ??= all.get('call');
    globalThis.kHeld = { count: 0 };
    globalThis.kHeld.open = new Promise((r) => (globalThis.kHeld.go = r));
    all.set('call', async (e, name, params) => {
      if (name !== m) return globalThis.kReal(e, name, params);
      globalThis.kHeld.count++;
      if (error) return { error };
      await globalThis.kHeld.open;
      return globalThis.kReal(e, name, params);
    });
  }, [method, why]);
  return () => app.evaluate(({ ipcMain }) => { ipcMain._invokeHandlers.set('call', globalThis.kReal); globalThis.kHeld.go(); return globalThis.kHeld.count; });
}
const busy = (area) => until(() => area.locator('.fchip[aria-busy="true"]').count(), 'the file being read');
/** a moment for what must not happen */
const moment = (ms = 700) => new Promise((r) => setTimeout(r, ms));

/** the size of a picture the model got */
const sizeOf = (url) => w.evaluate(async (u) => {
  const i = new Image();
  i.src = u;
  await i.decode();
  const c = new OffscreenCanvas(i.naturalWidth, i.naturalHeight);
  const x = c.getContext('2d');
  x.drawImage(i, 0, 0);
  const px = (a, b) => [...x.getImageData(Math.floor(a * (i.naturalWidth - 1)), Math.floor(b * (i.naturalHeight - 1)), 1, 1).data];
  return { w: i.naturalWidth, h: i.naturalHeight, corner: px(0, 0), middle: px(0.5, 0.5), topRight: px(1, 0), bottomLeft: px(0, 1), type: /^data:([^;]+)/.exec(u)[1] };
}, url);

/**
 * One screen: the menu of its +, a file from it, a picture pasted, a file dropped, one taken out again (gone from the
 * disk), and all of it sent: the box is empty, what was sent shows its files.
 */
async function screen(name, o) {
  const { area, input, skills, send, sent, drop = input } = o;
  await input.waitFor();
  const before = kept();
  await input.fill('');
  if (skills) {
    await area.getByRole('button', { name: 'Add', exact: true }).click();
    const menu = w.getByRole('menu', { name: 'Add' });
    await menu.waitFor();
    assert.deepEqual(await menu.locator('.gname').allTextContents(), ['Skills', 'File'], `${name}: what + has`);
    assert.doesNotMatch(await menu.textContent(), /image|picture|resim/i, name);
    await menu.getByRole('menuitem', { name: /^Skills/ }).hover();
    const groups = w.getByRole('menu', { name: 'Skills' });
    await groups.waitFor();
    assert.ok((await groups.locator('.gname').allTextContents()).includes('Testing'), `${name}: the groups of skills beside it`);
    await shot(`files-${name}-menu`);
    await groups.getByRole('menuitem', { name: /^Testing/ }).hover();
    await w.getByRole('menuitem', { name: /^\$zz-test/ }).click();
    assert.match(await input.inputValue(), /^\$zz-test $/, `${name}: a skill in the text`);
  } else assert.equal(await area.getByRole('button', { name: 'Add', exact: true }).count(), 0, `${name}: no skills there, + is the file chooser`);
  await input.fill(`From ${name}`);
  await choose(area, skills, fx('excel.xlsx'));
  await chips(area, 1);
  await copy({ picture: fx('picture.png') });
  await input.focus();
  await w.keyboard.press('Control+V');
  await chips(area, 2);
  assert.equal(await input.inputValue(), `From ${name}`, 'the picture is not pasted into the text');
  await dropOn(drop, fx('word.docx'), fx('three-pages.pdf'));
  const c = await chips(area, 4);
  assert.deepEqual(c.map((x) => [x.name, x.small, x.pic, x.bad]), [['excel.xlsx', 'Excel workbook, 4 sheets', false, false], ['Pasted picture 1.png', undefined, true, false], ['word.docx', 'Word document', false, false], ['three-pages.pdf', 'PDF, 3 pages', false, false]], name);
  // × takes one out: from the box and from the disk
  await area.getByRole('button', { name: 'Remove three-pages.pdf' }).click();
  await chips(area, 3);
  await until(() => !kept().includes(c[3].id), `${name}: the file taken out is gone from the disk`);
  await shot(`files-${name}`);
  const flat = await w.evaluate(() => ({ wide: document.documentElement.scrollWidth <= window.innerWidth, out: [...document.querySelectorAll('.attached .fchip')].filter((e) => { const r = e.getBoundingClientRect(); return r.right > window.innerWidth || r.left < 0; }).length }));
  assert.deepEqual(flat, { wide: true, out: 0 }, `${name}: nothing sticks out`);
  await send();
  const row = sent();
  await until(async () => (await row.locator('.files.sent .fchip[data-file]').count()) === 3, `${name}: the files under what was sent`);
  assert.deepEqual(await row.locator('.files.sent .fchip').evaluateAll((els) => els.map((e) => e.querySelector('img')?.alt ?? e.querySelector('b')?.textContent)), ['excel.xlsx', 'Pasted picture 1.png', 'word.docx'], name);
  assert.doesNotMatch(await w.locator('body').innerText(), /\[\[file:/, `${name}: no mark is seen`);
  if (!o.closes) {
    await chips(area, 0);
    assert.equal(await input.inputValue(), '', `${name}: the box is empty`);
  }
  await shot(`files-${name}-sent`);
  const ids = kept().filter((x) => !before.includes(x));
  assert.equal(ids.length, 3, `${name}: three files are kept`);
  return ids;
}
const gone = (ids, what) => until(() => ids.every((x) => !kept().includes(x)), what);
/** the agent's (or the model's) request with these words in its last message */
const asked = (re) => until(() => seen.findLast((x) => re.test(x.text)), `the request ${re}`, 60_000);
const composer = () => ({ area: w.locator('.composer'), input: w.locator('.composer textarea') });

let sid = '';
/** what is said where `reader` was picked for pictures, with what its test found */
const saysBlind = (there) => new RegExp(`^reader.* does not see pictures: it is told that ${there}\\. Pick another model, or Auto\\. Why: it did not read the number in the test's picture – it answered “mock\\(reader\\) reply”\\.$`);
test('Review with nothing chosen: its counts say "…" until the list is read, then what the list has – without Refresh', async () => {
  // (the first look at Review in this window: later the list is there already)
  const chips = w.locator('main .chip[data-count]');
  const release = await hold('reviews.list');
  await go('#/review');
  await until(() => app.evaluate(() => globalThis.kHeld.count), 'the list asked for');
  await until(async () => (await chips.count()) > 1, 'the counts');
  assert.ok((await chips.allTextContents()).every((t) => /: …$/.test(t)), 'not read yet is not "0"');
  await release();
  await w.locator('.side a.item', { hasText: 'Add twice' }).waitFor();
  await until(async () => (await chips.allTextContents()).some((t) => /: 1$/.test(t)), `the counts of the list: ${await chips.allTextContents()}`);
  assert.ok((await chips.allTextContents()).every((t) => /: \d+$/.test(t)));
});

test('a session: the first message and the next; the model gets the picture, the texts and no mark; the title is the words; the session deleted, the files are gone', async () => {
  await go(`#/new/${encodeURIComponent(project)}`);
  const first = await screen('new-session', {
    ...composer(), skills: true,
    send: async () => { await w.getByLabel('Send').click(); await w.waitForFunction(() => location.hash.startsWith('#/s/')); },
    sent: () => w.locator('.turn .bubble').first(),
  });
  const r = await asked(/From new-session/);
  assert.equal(r.images.length, 1);
  assert.match(r.text, /<file name="excel\.xlsx" kind="Excel workbook, 4 sheets"/);
  assert.match(r.text, /<file name="word\.docx" kind="Word document"/);
  assert.doesNotMatch(r.all, /\[\[file:/);
  sid = decodeURIComponent((await w.evaluate(() => location.hash)).split('/').at(-1));
  await until(async () => !(await call('sessions.get', { id: sid })).running, 'the first turn');
  assert.equal(await w.locator('.sessionhead h1, .sessionhead .titles').first().innerText().then((t) => t.split('\n')[0]), 'From new-session');
  const second = await screen('session', { ...composer(), skills: true, send: () => w.getByLabel('Send').click(), sent: () => w.locator('.turn .bubble').nth(1) });
  assert.equal((await asked(/From session/)).images.length, 2, 'the picture of the first message is still in the conversation');
  await until(async () => !(await call('sessions.get', { id: sid })).running, 'the second turn');
  assert.equal(git(project, 'status', '--porcelain').trim(), 'M src/math.js', 'nothing in the project');
  // a click on a file shows it: the picture, the text as the model reads it; Esc closes
  await w.locator('.turn .bubble').first().getByRole('button', { name: 'Show Pasted picture 1.png' }).click();
  const view = w.getByRole('dialog', { name: 'Pasted picture 1.png' });
  await view.locator('img').waitFor();
  await shot('files-view-picture');
  await w.keyboard.press('Escape');
  await view.waitFor({ state: 'detached' });
  await w.locator('.turn .bubble').first().getByRole('button', { name: 'Show excel.xlsx' }).click();
  await w.getByRole('dialog', { name: 'excel.xlsx' }).locator('pre', { hasText: 'Toplam' }).waitFor();
  await shot('files-view-document');
  await w.keyboard.press('Escape');
  await call('sessions.remove', { id: sid });
  await gone([...first, ...second], 'the files of a deleted session gone');
});

test('Ask: + opens the file chooser at once; the files go to the model; the question deleted in its screen, they are gone', async () => {
  await go('#/ask');
  const ids = await screen('ask', {
    ...composer(), skills: false,
    send: async () => { await w.getByLabel('Send').click(); await w.waitForFunction(() => /^#\/ask\/./.test(location.hash)); },
    sent: () => w.locator('main .conv').first(),
  });
  const r = await asked(/From ask/);
  assert.equal(r.images.length, 1);
  assert.match(r.text, /Toplam/);
  await w.locator('main').getByText('I see 1 picture.').waitFor();
  await w.getByRole('button', { name: 'Delete', exact: true }).click();
  await w.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await gone(ids, 'the files of a deleted question gone');
});

test('Jira: the note under an issue, the window of Add note, the first note of Run\'s window and the chat of Manual; a note deleted takes its files, Clean the work\'s', async () => {
  await go('#/jira');
  await w.getByText('Issue ABC-1').first().waitFor();
  // the note under an issue
  await go('#/jira/ABC-1');
  const line = w.locator('.goalbox');
  const one = await screen('issue-note', { area: line, input: w.getByLabel('Add a note'), skills: true, drop: line, send: () => w.getByRole('button', { name: 'Add note', exact: true }).click(), sent: () => w.locator('aside .goal', { hasText: 'From issue-note' }) });
  await w.locator('aside .goal', { hasText: 'From issue-note' }).getByRole('button', { name: /Delete note/ }).click();
  await gone(one, 'the files of a deleted note gone');
  // + Add note on a row
  await go('#/jira');
  await w.getByRole('button', { name: 'Add a note to ABC-2' }).click();
  const dlg = w.getByRole('alertdialog', { name: 'Add a note' });
  const two = await screen('note-window', {
    area: dlg, input: dlg.getByLabel('Note'), skills: true, closes: true,
    send: async () => { await dlg.getByRole('button', { name: 'Add note' }).click(); await dlg.waitFor({ state: 'detached' }); await go('#/jira/ABC-2'); },
    sent: () => w.locator('aside .goal', { hasText: 'From note-window' }),
  });
  await call('goals.remove', { id: (await call('goals.list', { key: 'ABC-2' })).goals[0].id });
  await gone(two, 'the files of the note of the window gone');
  // Run's window: Local, Manual
  await go('#/jira/ABC-3');
  await w.getByRole('button', { name: 'Run', exact: true }).first().click();
  const run = w.locator('.rundlg');
  await run.waitFor();
  await run.locator('[data-where="local"]').click();
  await run.locator('[data-mode="manual"]').click();
  const three = await screen('run-window', {
    area: run, input: run.getByLabel('First note'), skills: true, closes: true,
    send: async () => { await run.locator('[data-run]').click(); await run.waitFor({ state: 'detached' }); },
    sent: () => w.locator('.issuemid .turn .bubble').first(),
  });
  const r = await asked(/From run-window/);
  assert.equal(r.images.length, 1);
  assert.match(r.text, /Toplam/);
  const issue = () => call('jira.issue', { key: 'ABC-3' });
  await until(async () => { const s = (await issue()).session; return s && !(await call('sessions.get', { id: s })).running; }, 'the first turn of the issue');
  const four = await screen('jira-chat', { ...composer(), skills: true, send: () => w.locator('.composer').getByLabel('Send').click(), sent: () => w.locator('.issuemid .turn .bubble').nth(1) });
  assert.equal((await asked(/From jira-chat/)).images.length, 2);
  await until(async () => !(await call('sessions.get', { id: (await issue()).session })).running, 'the second turn of the issue');
  assert.equal(git(project, 'status', '--porcelain').trim(), 'M src/math.js', 'nothing in the person\'s folder');
  await call('jira.clean', { key: 'ABC-3' });
  await gone([...three, ...four], 'the files of a cleaned work gone');
  assert.doesNotMatch(JSON.stringify(jira.comments), /\[\[file:/);
});

test('Jira: Run, and Jira does not answer it – the issue says that it failed and why, in the list and on its page; the note with its file waits for the next Run', async () => {
  await go('#/jira/ABC-1');
  await w.getByRole('button', { name: 'Run', exact: true }).first().click();
  const run = w.locator('.rundlg');
  await run.waitFor();
  await run.locator('[data-where="local"]').click();
  await run.locator('[data-mode="manual"]').click();
  jira.say.down = true;
  const ids = await screen('run-broken', {
    area: run, input: run.getByLabel('First note'), skills: true, closes: true,
    send: async () => { await run.locator('[data-run]').click(); await run.waitFor({ state: 'detached' }); },
    // (the note of the issue: no work has taken it)
    sent: () => w.locator('aside .goal', { hasText: 'From run-broken' }),
  });
  await w.locator('[data-issue-failed]', { hasText: 'Run ended before the work began: Not connected – the connection was closed' }).waitFor();
  await shot('run-not-begun');
  jira.say.down = false;
  await go('#/jira');
  await w.locator('.tr', { hasText: 'Issue ABC-1' }).getByText('Failed').first().waitFor();
  // pressed again, with Jira there: the work begins, and has the note – also when the connection breaks once more just then:
  // it is asked again. (Chromium asks again by itself where it used a connection
  // a second time: two of them. Its errors are others than Node's: nothing was asked again in the app, v0.6.7)
  await go('#/jira/ABC-1');
  await w.getByRole('button', { name: 'Retry', exact: true }).first().click();
  await run.waitFor();
  jira.say.drop = 2;
  await run.locator('[data-run]').click();
  await run.waitFor({ state: 'detached' });
  assert.match((await asked(/From run-broken/)).text, /Toplam/);
  assert.equal(jira.say.drop, 0);
  assert.equal(await w.locator('[data-issue-failed]').count(), 0);
  await until(async () => { const s = (await call('jira.issue', { key: 'ABC-1' })).session; return s && !(await call('sessions.get', { id: s })).running; }, 'the first turn of the issue');
  await call('jira.clean', { key: 'ABC-1' });
  await gone(ids, 'the files of a cleaned work gone');
});

test('Jira: what is attached to an issue stands under its description – pictures small, other files by their name; a click shows them, what the agent does not get says why; the agent gets the pictures as a model reads them', async () => {
  const it = jira.issue('ABC-5');
  const attach = (name, data, type) => jira.files.attach(it, name, data, { type });
  const big = made('ekran 4K.png', png(3840, 2160, { stripe: true }));
  const pics = { 'ekran 4K.png': attach('ekran 4K.png', readFileSync(big), 'image/png'), 'old.bmp': attach('old.bmp', readFileSync(fx('old.bmp')), 'image/bmp'), 'picture.avif': attach('picture.avif', readFileSync(fx('picture.avif')), 'image/avif'), 'çizim.svg': attach('çizim.svg', `${SVG}<rect width="200" height="100" fill="#1f6feb"/></svg>`, 'image/svg+xml') };
  attach('word.docx', readFileSync(fx('word.docx')), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  attach('eski.doc', readFileSync(fx('old.doc')), 'application/msword');
  attach('kayıt.mp4', Buffer.alloc(3000), 'video/mp4');
  attach('gizli.pdf', readFileSync(fx('password.pdf')), 'application/pdf');
  const broken = attach('yarım.png', Buffer.concat([readFileSync(fx('picture.png')).subarray(0, 60), Buffer.alloc(900, 7)]), 'image/png');
  await call('jira.list', { refresh: true });
  await go('#/jira/ABC-5');
  const box = w.locator('[data-issue-part="files"]');
  await box.getByText('ATTACHMENTS · 9').waitFor();
  const thumbs = () => box.locator('.fchip.pic img').evaluateAll((l) => l.map((i) => ({ name: i.alt, w: i.naturalWidth, h: i.getBoundingClientRect().height })));
  const l = await until(async () => { const t = await thumbs(); return t.length === 4 && t; }, 'the small pictures').catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify(await thumbs())} ${await box.innerText()}`, { cause: e }); });
  assert.deepEqual(l.map((t) => t.name), Object.keys(pics));
  assert.ok(l.every((t) => t.w > 0 && t.h > 40 && t.h <= 60), JSON.stringify(l));
  // the order on the screen: under the description, over the notes
  const parts = await w.locator('aside [data-issue-part]').evaluateAll((x) => x.map((e) => e.dataset.issuePart));
  assert.equal(parts.indexOf('files'), parts.indexOf('description') + 1, parts.join(', '));
  // others by their name; one that cannot be read says why, and is no button
  const others = await box.locator('.others .fchip').evaluateAll((x) => x.map((e) => [e.querySelector('b').textContent, !!e.querySelector('button'), e.querySelector('small').textContent]));
  assert.deepEqual(others.map((x) => x.slice(0, 2)), [['word.docx', true], ['eski.doc', true], ['kayıt.mp4', false], ['gizli.pdf', true]]);
  assert.match(others[0][2], /^\d+ KB$/);
  assert.equal(others[2][2], 'a video');
  await until(async () => /could not be opened/.test(await box.locator(`[data-issue-file="${broken}"] small`).textContent()), 'the damaged one says so');
  await shot('jira-attachments');
  // a click: the picture as it is, a document's text
  const view = w.locator('.fileview');
  await box.getByRole('button', { name: 'Show ekran 4K.png' }).click();
  await view.locator('img').waitFor();
  assert.match(await view.locator('header').textContent(), /ekran 4K\.png3840 × 2160/);
  assert.equal(await view.locator('img').evaluate((i) => i.naturalWidth), 3840);
  await w.keyboard.press('Escape');
  await view.waitFor({ state: 'detached' });
  await box.getByRole('button', { name: 'Show çizim.svg' }).click();
  await view.locator('img').waitFor();
  assert.match(await view.locator('header').textContent(), /çizim\.svg1000 × 500/);
  await w.keyboard.press('Escape');
  await view.waitFor({ state: 'detached' });
  await box.getByRole('button', { name: 'Show word.docx' }).click();
  await view.locator('pre').waitFor();
  assert.match(await view.locator('pre').textContent(), /# Ödeme Servisi Şartnamesi/);
  await shot('jira-attachment-open');
  await w.keyboard.press('Escape');
  await view.waitFor({ state: 'detached' });
  await box.getByRole('button', { name: 'Show eski.doc' }).click();
  await view.locator('pre').waitFor();
  assert.match(await view.locator('pre').textContent(), /# Ödeme Servisi Şartnamesi/);
  await w.keyboard.press('Escape');
  await view.waitFor({ state: 'detached' });
  await box.getByRole('button', { name: 'Show gizli.pdf' }).click();
  await w.getByText(/gizli\.pdf: it is protected with a password/).first().waitFor();
  assert.equal(await view.count(), 0);
  assert.deepEqual(kept(), [], 'looking at them keeps nothing');
  // the screen drawn again: nothing is asked for again, and the pictures are the same ones
  const first = await box.locator('.fchip.pic').first().elementHandle();
  await call('goals.add', { key: 'ABC-5', text: 'bir not' });
  await w.locator('aside .goal', { hasText: 'bir not' }).waitFor();
  assert.ok(await first.evaluate((e) => e.isConnected));
  await go('#/jira');
  await w.getByText('Issue ABC-5').first().waitFor();
  await go('#/jira/ABC-5');
  await until(async () => (await thumbs()).length === 4, 'the small pictures again');
  assert.equal(jira.files.asked(pics['old.bmp']), 1);
  // the work: each picture as a model reads it, made here in the window
  await call('jira.run', { key: 'ABC-5', source: { kind: 'local', dir: project }, mode: 'manual' });
  const r = await asked(/ABC-5: Issue ABC-5/);
  assert.equal(r.images.length, 4, r.text.slice(-1500));
  const sizes = Object.fromEntries((await Promise.all(r.images.map(sizeOf))).map((s) => [`${s.w}x${s.h}`, s.type]));
  assert.ok(sizes['2024x1138'], `the large one made smaller: ${JSON.stringify(sizes)}`);
  assert.match(r.text, /Not read: [^\n]*yarım\.png \(the picture could not be opened/);
  assert.match(r.text, /kayıt\.mp4 \(a video\)/);
  assert.match(r.text, /# Ödeme Servisi Şartnamesi/);
  // now the window shows what the agent got, and why it did not get the rest
  await until(async () => /could not be opened/.test((await call('jira.issue', { key: 'ABC-5' })).files.find((f) => f.id === broken).why ?? ''), 'why it is not read');
  await until(async () => (await w.locator('.issuemid .turn .bubble .fchip').count()) === 6, 'the files in the first message');
  await until(async () => !(await call('sessions.get', { id: (await call('jira.issue', { key: 'ABC-5' })).session })).running, 'the turn');
  await shot('jira-attachments-running');
  assert.equal(kept().length, 6);
  await call('jira.clean', { key: 'ABC-5' });
  assert.deepEqual(kept(), []);
  await call('goals.remove', { id: (await call('goals.list', { key: 'ABC-5' })).goals[0].id });
});

test('Jira: a drawing that never ends, one that only looks like much, a very large picture, a page with a drawing in it: the window stays awake, what cannot be drawn is a text – for the person and for the agent', async () => {
  const it = jira.issue('ABC-7');
  const attach = (name, data, type) => jira.files.attach(it, name, data, { type });
  const ids = {
    bomb: attach('bomba.svg', bomb(9), 'image/svg+xml'),
    // (what it is stands in it, not in its name; the same in a picture in a page in the drawing, its places written otherwise)
    hidden: attach('gizli bomba.png', `${SVG}<foreignObject width="200" height="100"><img xmlns="http://www.w3.org/1999/xhtml" src="data:image/svg+xml;base64,${Buffer.from(bomb(9, '#%61')).toString('base64')}"/></foreignObject><!-- GIZLI --></svg>`, 'image/png'),
    // 400 boxes with a shadow, a line of 400 points with an arrow, a chart of 50,000 points
    much: attach('şema.svg', `${SVG}<defs><marker id="m" markerWidth="4" markerHeight="4"><rect width="2" height="2"/></marker><filter id="f"><feGaussianBlur stdDeviation="2"/><feOffset dx="2"/></filter></defs>${Array.from({ length: 400 }, (_, i) => `<rect x="${(i % 20) * 10}" y="${Math.floor(i / 20) * 5}" width="8" height="4" filter="url(#f)"/>`).join('')}<path d="M${Array.from({ length: 400 }, (_, i) => `${i / 2},${50 + (i % 9)}`).join(' L')}" stroke="#c00" fill="none" marker-end="url(#m)" filter="url(#f)"/><path d="M${Array.from({ length: 50_000 }, (_, i) => `${i / 250},${20 + (i % 7)}`).join(' L')}" stroke="#00c" fill="none"/></svg>`, 'image/svg+xml'),
    wide: attach('uydu.png', wide(9000), 'image/png'),
    page: attach('sayfa.html', `<!doctype html><html><head><title>Sayfa</title></head><body>${SVG}</svg>metin</body></html>`, 'text/html'),
    odd: attach('bozuk.svg', '<svg width="20" height="10"><rect width="20" height="10"/></svg>', 'image/svg+xml'),
    fine: attach('küçük.png', readFileSync(fx('picture.png')), 'image/png'),
  };
  await call('jira.list', { refresh: true });
  await go('#/jira/ABC-7');
  const box = w.locator('[data-issue-part="files"]');
  await box.getByText('ATTACHMENTS · 7').waitFor();
  const awake = async (what) => { const t = Date.now(); await w.evaluate(() => new Promise((r) => setTimeout(r, 0))); assert.ok(Date.now() - t < 3000, `${what}: ${Date.now() - t} ms`); };
  await until(async () => (await box.locator('.fchip.pic img').count()) === 2, 'the small pictures of what can be drawn', 60_000);
  // (the others are read – the one in a picture's name – and shown by their name)
  await until(() => jira.files.asked(ids.hidden) === 1 && jira.files.asked(ids.wide) === 1, 'the others looked at');
  await until(async () => { await awake('the drawings'); return (await box.locator('.fchip small', { hasText: 'Reading' }).count()) === 0; }, 'nothing is being read', 60_000);
  assert.deepEqual(await box.locator('.fchip:not(.pic)').evaluateAll((x) => x.map((e) => [e.querySelector('b').textContent, !!e.querySelector('button'), /^\d+ (B|KB)$/.test(e.querySelector('small').textContent)]).sort()), ['bomba.svg', 'bozuk.svg', 'gizli bomba.png', 'sayfa.html', 'uydu.png'].map((n) => [n, true, true]));
  assert.deepEqual([ids.bomb, ids.odd, ids.page].map((x) => jira.files.asked(x)), [1, 1, 0]);
  const view = w.locator('.fileview');
  for (const [name, says] of [['bomba.svg', /<use href="#a8"/], ['gizli bomba.png', /GIZLI/], ['bozuk.svg', /<rect width="20"/], ['sayfa.html', /<title>Sayfa<\/title>/]]) {
    await box.getByRole('button', { name: `Show ${name}` }).click();
    await view.locator('pre', { hasText: says }).waitFor({ timeout: 10_000 });
    await awake(name);
    await w.keyboard.press('Escape');
    await view.waitFor({ state: 'detached' });
  }
  // the work: the agent has the picture, and the drawings as they are written
  await call('jira.run', { key: 'ABC-7', source: { kind: 'local', dir: project }, mode: 'manual' });
  const r = await asked(/ABC-7: Issue ABC-7/);
  assert.equal(r.images.length, 3);
  for (const x of ['name="bomba.svg"', 'name="bozuk.svg"', 'name="sayfa.html"', '<use href="#a8"/>']) assert.ok(r.text.includes(x), `${x}\n${r.text.slice(-3000)}`);
  await awake('the run');
  const sid7 = (await call('jira.issue', { key: 'ABC-7' })).session;
  await until(async () => !(await call('sessions.get', { id: sid7 })).running, 'the turn');
  // one that is kept as a text is no picture on the screen
  assert.deepEqual((await call('jira.issue', { key: 'ABC-7' })).files.filter((f) => f.picture).map((f) => f.name), ['şema.svg', 'uydu.png', 'küçük.png']);
  await call('jira.clean', { key: 'ABC-7' });
  assert.deepEqual(kept(), []);
});

test('Jira: a file that takes long – its window says so and can be closed, another one is not held up, and it does not open later over something else; back on the screen, the pictures come', async () => {
  const it = jira.issue('ABC-8');
  let open;
  const slow = new Promise((r) => (open = r));
  const attach = (name, data, type, how) => jira.files.attach(it, name, data, { type, how });
  const doc = attach('uzun.txt', 'UZUN', 'text/plain', [{ after: slow }, {}]);
  attach('kısa.txt', 'KISA', 'text/plain');
  let soon;
  const later = new Promise((r) => (soon = r));
  attach('biraz.txt', 'BIRAZ', 'text/plain', [{ after: later }]);
  // (two at a time: the third waits for them)
  const pics = ['1.png', '2.png', '3.png'].map((n, i) => attach(n, readFileSync(fx('picture.png')), 'image/png', i < 2 ? [{ after: slow }] : []));
  await call('jira.list', { refresh: true });
  await go('#/jira/ABC-8');
  const box = w.locator('[data-issue-part="files"]');
  const view = w.locator('.fileview');
  await box.getByText('ATTACHMENTS · 6').waitFor();
  await until(() => pics.slice(0, 2).every((x) => jira.files.asked(x) === 1), 'two pictures asked for');
  await box.getByRole('button', { name: 'Show uzun.txt' }).dblclick();
  await view.getByText('Reading …').waitFor();
  await shot('jira-attachment-slow');
  assert.equal(await view.getByRole('button', { name: 'Close' }).evaluate((e) => e === document.activeElement), true);
  await w.keyboard.press('Escape');
  await view.waitFor({ state: 'detached' });
  await box.getByRole('button', { name: 'Show kısa.txt' }).click();
  await view.locator('pre', { hasText: 'KISA' }).waitFor();
  assert.equal(await view.count(), 1);
  await view.getByRole('button', { name: 'Close' }).click();
  // one that comes after a while: the keys stay where they were, Enter closes it
  await box.getByRole('button', { name: 'Show biraz.txt' }).click();
  await view.getByText('Reading …').waitFor();
  soon();
  await view.locator('pre', { hasText: 'BIRAZ' }).waitFor();
  assert.equal(await view.getByRole('button', { name: 'Close' }).evaluate((e) => e === document.activeElement), true);
  await w.keyboard.press('Enter');
  await view.waitFor({ state: 'detached' });
  // away and back while the pictures are still coming
  await go('#/jira');
  await w.getByText('Issue ABC-8').first().waitFor();
  await go('#/jira/ABC-8');
  await box.getByText('ATTACHMENTS · 6').waitFor();
  assert.equal(jira.files.asked(doc), 1);
  open();
  await until(async () => (await box.locator('.fchip.pic img').count()) === 3, 'the pictures').catch(async (e) => { throw new Error(`${e.message}: ${await box.innerText()}`, { cause: e }); });
  await moment();
  assert.equal(await view.count(), 0, 'the one that was closed does not open');
  // another Jira may be set: what was fetched from the one before is not shown for its files
  assert.deepEqual(pics.map((x) => jira.files.asked(x)), [1, 1, 1]);
  await call('settings.save', { access: access() });
  await go('#/jira');
  await w.getByText('Issue ABC-8').first().waitFor();
  await go('#/jira/ABC-8');
  await until(() => pics.every((x) => jira.files.asked(x) === 2), 'the pictures asked for again');
});

test('Jira: pictures are attached to the issue and its model sees none: said under them and in Run\'s window; a picture Jira does not give says why, and a click asks again', async () => {
  const it = jira.issue('ABC-6');
  const no = jira.files.attach(it, 'yasak.png', readFileSync(fx('picture.png')), { type: 'image/png', how: [{ status: 403 }] });
  await call('jira.list', { refresh: true });
  const blind = (await call('models.list')).models.map((m) => m.name).find((m) => /reader/.test(m));
  await call('jira.setModel', { key: 'ABC-6', model: blind });
  await go('#/jira/ABC-6');
  const box = w.locator('[data-issue-part="files"]');
  await box.getByText('ATTACHMENTS · 1').waitFor();
  await until(async () => /your account may not read it/.test(await box.locator('.fchip small').textContent().catch(() => '')), 'why there is no picture');
  const SAYS = saysBlind('the issue has one');
  assert.match(await box.locator('.fwarn').textContent(), SAYS);
  await w.getByRole('button', { name: 'Run', exact: true }).first().click();
  const run = w.locator('.rundlg');
  await run.waitFor();
  assert.match(await run.locator('.fwarn').textContent(), SAYS);
  assert.ok(await run.locator('.fwarn').isVisible());
  await shot('jira-run-blind');
  await run.getByRole('button', { name: 'Cancel' }).click();
  await run.waitFor({ state: 'detached' });
  // it came right meanwhile
  await box.getByRole('button', { name: 'Show yasak.png' }).click();
  await w.locator('.fileview img').waitFor();
  await w.keyboard.press('Escape');
  assert.equal(jira.files.asked(no), 2);
  await call('jira.setModel', { key: 'ABC-6', model: 'auto' });
  await until(async () => (await box.locator('.fwarn').textContent()) === '', 'the word about the model gone');
});

test('Review: the notes of a merge request and of the project\'s own changes, and the chat of Fix with AI', async () => {
  await go('#/review');
  await w.getByText('Add twice').first().waitFor();
  await go(`#/review/${encodeURIComponent(host.id(1))}`);
  const box = w.locator('.rvnotes');
  const note = (name) => ({ area: box, input: w.getByLabel('Add a note to the review'), skills: false, drop: box.locator('.goalbox'), send: () => box.getByRole('button', { name: 'Add note' }).click(), sent: () => w.locator('.rvpnote', { hasText: `From ${name}` }) });
  const one = await screen('review-note', note('review-note'));
  await w.locator('.rvpnote', { hasText: 'From review-note' }).getByRole('button', { name: /Delete note/ }).click();
  await gone(one, 'the files of a review\'s note gone');
  // Fix with AI: the chat under the comments
  await call('reviews.fix', { id: host.id(1) });
  await w.locator('.composer textarea').waitFor();
  const fix = async () => (await call('reviews.get', { id: host.id(1) })).fix.work.session;
  await until(async () => !(await call('sessions.get', { id: await fix() })).running, 'the comments weighed');
  const two = await screen('fix-chat', { ...composer(), skills: true, send: () => w.locator('.composer').getByLabel('Send').click(), sent: () => w.locator('.turn .bubble', { hasText: 'From fix-chat' }) });
  assert.equal((await asked(/From fix-chat/)).images.length, 1);
  await until(async () => !(await call('sessions.get', { id: await fix() })).running, 'the turn of the chat');
  await call('sessions.remove', { id: await fix() });
  await gone(two, 'the files of the chat gone');
  // the project's own changes
  await go(`#/review/local/${encodeURIComponent(project)}`);
  const three = await screen('local-note', note('local-note'));
  for (const n of await call('reviews.notes', { root: project })) await call('reviews.removeNote', { root: project, note: n.id });
  await gone(three, 'the files of a local review\'s note gone');
});

test('every kind of picture as the model gets it: a camera\'s turn, see-through, 16 bits, print colours, a moving one; AVIF, BMP and SVG; the sizes', async () => {
  await go(`#/new/${encodeURIComponent(project)}`);
  const { area, input } = composer();
  await input.waitFor();
  const svg = made('logo.svg', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><rect width="20" height="20" fill="#c00"/></svg>');
  const cases = [
    // name, what the model gets
    [fx('picture.png'), (p, same) => assert.ok(same, 'as it is')],
    [fx('photo.jpg'), (p, same) => assert.ok(same, 'as it is')],
    [fx('turned.jpg'), (p, same) => assert.ok(!same && p.type === 'image/jpeg')],
    [fx('cmyk.jpg'), (p, same) => assert.ok(!same && p.type === 'image/jpeg')],
    [fx('photo.webp'), (p) => assert.match(p.type, /^image\/(png|jpeg)$/)],
    [fx('picture.avif'), (p) => assert.match(p.type, /^image\/(png|jpeg)$/)],
    [fx('old.bmp'), (p) => assert.equal(p.type, 'image/png')],
    [fx('moving.gif'), (p) => assert.equal(p.type, 'image/png')],
    [svg, (p) => { assert.deepEqual([p.type, p.w, p.h], ['image/png', 1000, 500]); assert.deepEqual(p.corner.slice(0, 3), [204, 0, 0]); assert.deepEqual(p.topRight.slice(0, 3), [255, 255, 255], 'white where it was see-through'); }],
    [made('screen.png', png(1920, 1080)), (p, same) => assert.ok(same, 'a full screen as it is')],
    [made('large.png', png(8000, 6000, { stripe: true })), (p) => { assert.ok(p.w * p.h <= 1920 * 1200 * 1.001 && Math.abs(p.w / p.h - 4 / 3) < 0.01 && p.w > 1700, `${p.w} x ${p.h}`); assert.ok(p.corner[0] > 200 && p.topRight[0] < 60); }],
    [made('dot.png', png(1, 1)), (p) => assert.deepEqual([p.w, p.h], [32, 32])],
    [made('tall.png', png(40, 12_000)), (p) => assert.ok((p.w * 2000) / p.h >= 32, `${p.w} x ${p.h}: an agent that brings the long side to 2000 leaves too little of the short one for a model`)],
  ];
  for (let i = 0; i < cases.length; i += 7) {
    const part = cases.slice(i, i + 7);
    await choose(area, true, ...part.map(([p]) => p));
    const c = await chips(area, part.length);
    assert.ok(c.every((x) => x.pic && !x.bad), JSON.stringify(c));
    if (!i) await shot('files-pictures');
    await input.fill(`pictures ${i}`);
    await w.getByLabel('Send').click();
    await w.waitForFunction(() => location.hash.startsWith('#/s/'));
    const r = await asked(new RegExp(`pictures ${i}`));
    assert.equal(r.images.length, part.length);
    for (const [k, [path, check]] of part.entries()) {
      const size = await sizeOf(r.images[k]);
      try {
        check(size, r.images[k].endsWith(readFileSync(path).toString('base64')));
      } catch (e) {
        throw new Error(`${path}: ${e.message} (${JSON.stringify(size)})`, { cause: e });
      }
    }
    const id = decodeURIComponent((await w.evaluate(() => location.hash)).split('/').at(-1));
    await until(async () => !(await call('sessions.get', { id })).running, 'the turn');
    await call('sessions.remove', { id });
    await go(`#/new/${encodeURIComponent(project)}`);
    await input.waitFor();
    await chips(area, 0);
  }
});

test('Word and Excel files of before 2007 (.doc, .xls): taken like the new ones, shown as the model reads them', async () => {
  await go(`#/new/${encodeURIComponent(project)}`);
  const { area, input } = composer();
  await input.waitFor();
  await dropOn(input, fx('old.doc'), fx('old.xls'));
  const c = await chips(area, 2);
  assert.deepEqual(c.map((x) => [x.name, x.small, x.bad]), [['old.doc', 'Word document', false], ['old.xls', 'Excel workbook, 4 sheets', false]]);
  await area.getByRole('button', { name: 'Show old.doc' }).click();
  await w.getByRole('dialog', { name: 'old.doc' }).locator('pre', { hasText: '# Ödeme Servisi Şartnamesi' }).waitFor();
  await w.keyboard.press('Escape');
  await input.fill('the old ones');
  await w.getByLabel('Send').click();
  const r = await asked(/the old ones/);
  assert.match(r.text, /<file name="old\.doc" kind="Word document"/);
  assert.match(r.text, /<file name="old\.xls" kind="Excel workbook, 4 sheets"/);
  assert.ok(r.text.includes('1.250,00 TL') && r.text.includes('| 5 | Toplam |'), r.text.slice(-3000));
  await w.waitForFunction(() => location.hash.startsWith('#/s/'));
  const id = decodeURIComponent((await w.evaluate(() => location.hash)).split('/').at(-1));
  await until(async () => !(await call('sessions.get', { id })).running, 'the turn');
  await call('sessions.remove', { id });
  await gone(c.map((x) => x.id), 'the files of the deleted session gone');
});

test('what cannot be taken says why on its chip and is not sent: a folder, an old PowerPoint file, a scan, an empty file, one that is too large; the eleventh is left out', async () => {
  await go(`#/new/${encodeURIComponent(project)}`);
  const { area, input } = composer();
  await input.waitFor();
  const folder = join(drops, 'a folder');
  mkdirSync(folder, { recursive: true });
  const large = join(drops, 'large.bin');
  writeFileSync(large, Buffer.alloc(50 * 1024 * 1024 + 1, 65));
  await dropOn(input, folder, fx('old.ppt'), fx('scan.pdf'), made('empty.txt', ''), large, made('ok.txt', 'OK CONTENT'));
  const c = await chips(area, 6);
  assert.deepEqual(c.map((x) => x.bad), [true, true, true, true, true, false], JSON.stringify(c));
  assert.match(c[0].small, /a folder cannot be attached – attach the files in it/);
  assert.match(c[1].small, /the old \.ppt format cannot be read – save it as a PowerPoint presentation/);
  assert.match(c[2].small, /scan|picture/i);
  assert.match(c[3].small, /it is empty/);
  assert.match(c[4].small, /50 MB/);
  await shot('files-refused');
  // ten may go: the ones that could not be read do not count
  await choose(area, true, ...Array.from({ length: 10 }, (_, i) => made(`more-${i}.txt`, `more ${i}`)));
  await w.locator('.toast', { hasText: 'A message takes 10 files at most – 1 file left out.' }).waitFor();
  await chips(area, 15);
  await input.fill('ten of them');
  await w.getByLabel('Send').click();
  const r = await asked(/ten of them/);
  assert.equal(r.text.match(/<file /g).length, 10);
  assert.ok(r.text.includes('OK CONTENT') && r.text.includes('more 8') && !r.text.includes('more 9'));
  await w.waitForFunction(() => location.hash.startsWith('#/s/'));
});

test('a model picked by hand that sees no pictures: said before it is sent, gone with Auto; files alone, with no word, can be sent', async () => {
  await go(`#/new/${encodeURIComponent(project)}`);
  const { area, input } = composer();
  await input.waitFor();
  await choose(area, true, fx('picture.png'));
  await chips(area, 1);
  const warn = area.locator('.fwarn');
  assert.equal(await warn.textContent(), '');
  const model = async (name) => {
    await area.getByRole('button', { name: /Model/ }).click();
    const cells = (m) => w.locator(`.pickrow[data-model^="${m}"] > span`).allTextContents();
    await w.locator('.pickrow[data-model^="reader"]').waitFor();
    assert.deepEqual([(await cells('seer'))[6], (await cells('reader'))[6]], ['yes', 'no'], 'which one sees is in the list of the models');
    // one under the other, and what is under Pictures is of Pictures
    const at = await w.locator('.modelgrid.pick .tr').evaluateAll((rows) => rows.map((r) => ({ y: r.getBoundingClientRect().y, x: r.children[6]?.getBoundingClientRect().x })));
    assert.ok(at.length === 4 && at.every((r, i) => !i || r.y > at[i - 1].y) && at[0].x === at[2].x && at[2].x === at[3].x, JSON.stringify(at));
    await w.locator(`.pickrow[data-model="${name}"]`).click();
    await w.locator('.modal[aria-label="Choose the model"]').waitFor({ state: 'detached' });
  };
  const blind = (await call('models.list')).models.find((m) => /reader/.test(m.name)).name;
  await model(blind);
  assert.match(await warn.textContent(), saysBlind('there is one'));
  await shot('files-blind-model');
  await model('auto');
  assert.equal(await warn.textContent(), '');
  await w.getByLabel('Send').click();
  const r = await asked(/sent this without a word/);
  assert.deepEqual([r.model, r.images.length], ['seer', 1], 'Auto takes the one that sees');
  await w.waitForFunction(() => location.hash.startsWith('#/s/'));
  await w.locator('.side').getByText('picture.png').first().waitFor();
});

test('written while the agent works: the waiting message has its files, Stop brings it back into the box with them, sent again they arrive', async () => {
  let open;
  held = new Promise((r) => (open = r));
  await go(`#/new/${encodeURIComponent(project)}`);
  const { area, input } = composer();
  await input.fill('HOLD ON');
  await w.getByLabel('Send').click();
  await w.waitForFunction(() => location.hash.startsWith('#/s/'));
  await asked(/HOLD ON/);
  await choose(area, true, fx('picture.png'), made('waits.txt', 'WAITING CONTENT'));
  await chips(area, 2);
  await input.fill('and this');
  await area.getByLabel('Send').click();
  await until(async () => (await w.locator('.conv .files.sent .fchip[data-file]').count()) === 2, 'the waiting message with its files');
  await chips(area, 0);
  await shot('files-waiting');
  await w.getByRole('button', { name: 'Stop', exact: true }).first().click();
  open();
  const back = await chips(area, 2);
  assert.deepEqual(back.map((x) => x.name), ['picture.png', 'waits.txt']);
  assert.equal(await input.inputValue(), 'and this');
  // it stays there with its files, on another screen too – one taken out goes, one attached to it stays with it
  const here = await w.evaluate(() => location.hash);
  const awayAndBack = async (n) => {
    await go('#/ask');
    await w.getByLabel('Question', { exact: true }).waitFor();
    await moment(300);
    await go(here);
    const c = await chips(area, n);
    assert.equal(await input.inputValue(), 'and this');
    assert.ok(c.every((x) => kept().includes(x.id)));
    return c;
  };
  await awayAndBack(2);
  await area.getByRole('button', { name: 'Remove picture.png' }).click();
  await gone([back[0].id], 'the file taken out of it');
  await awayAndBack(1);
  await choose(area, true, fx('picture.png'));
  await chips(area, 2);
  assert.deepEqual((await awayAndBack(2)).map((x) => x.name), ['waits.txt', 'picture.png']);
  await area.getByLabel('Send').click();
  const r = await asked(/and this/);
  assert.ok(r.images.length === 1 && r.text.includes('WAITING CONTENT'));
  await chips(area, 0);
});

test('a message that could not be sent comes back into the box with its files and is kept; while the agent asks something it is put aside: its files do not go with the answer', async () => {
  const { id } = await call('sessions.start', { project, text: 'hello there' });
  await go(`#/s/${id}`);
  const { area, input } = composer();
  await w.locator('.turn .meta').first().waitFor();
  await until(async () => !(await call('sessions.get', { id })).running, 'its answer');
  await choose(area, true, fx('picture.png'), made('later.txt', 'FOR LATER'));
  const files = await chips(area, 2);
  await input.fill('do it like this');
  const release = await hold('sessions.send', 'the disk is full');
  await area.getByLabel('Send').click();
  await w.locator('.toast', { hasText: 'the disk is full' }).waitFor();
  await release();
  await chips(area, 2);
  assert.equal(await input.inputValue(), 'do it like this');
  await go('#/ask');
  await w.getByLabel('Question', { exact: true }).waitFor();
  await moment(300);
  assert.ok(files.every((x) => kept().includes(x.id)), 'kept with the message');
  await go(`#/s/${id}`);
  await chips(area, 2);
  // the agent works again (a note, another window …) and asks: the box is for the answer
  const text = (await call('sessions.takeUnsent', { id, all: true })).text;
  await call('sessions.send', { id, text: 'ASK ME' });
  await call('sessions.box', { id, text });
  await w.locator('.composer.answering').waitFor();
  await chips(area, 0);
  assert.equal(await input.inputValue(), '');
  await shot('files-aside');
  await input.fill('Green');
  await input.press('Enter');
  const got = await until(() => seen.findLast((x) => x.all.includes('Which colour?') && x.all.includes('Green')), 'the answer');
  assert.ok(!got.images.length && !got.all.includes('FOR LATER') && !got.all.includes('later.txt'), got.all.slice(-800));
  await until(async () => !(await call('sessions.get', { id })).running, 'the end of the turn');
  assert.deepEqual((await chips(area, 2)).map((x) => x.name), ['picture.png', 'later.txt']);
  assert.equal(await input.inputValue(), 'do it like this');
  await area.getByLabel('Send').click();
  const r = await asked(/do it like this/);
  assert.ok(r.images.length === 1 && r.text.includes('FOR LATER'), `${r.images.length} ${r.model} ${r.text}`);
  await until(async () => !(await call('sessions.get', { id })).running, 'the end of it');
  await call('sessions.remove', { id });
  await gone(files.map((x) => x.id), 'the files of the deleted session');
});

test('the agent is answered: the message that was put aside goes with the next Send, also before the window has read that the question is over', async () => {
  const { id } = await call('sessions.start', { project, text: 'hello there' });
  await until(async () => !(await call('sessions.get', { id })).running, 'its answer');
  await call('sessions.send', { id, text: 'ASK ME' });
  await call('sessions.box', { id, text: 'then the second part' });
  await go(`#/s/${id}`);
  const { area, input } = composer();
  await w.locator('.composer.answering').waitFor();
  assert.equal(await input.inputValue(), '');
  const release = await hold('sessions.get');
  await input.fill('Green');
  await input.press('Enter');
  await until(async () => (await input.inputValue()) === 'then the second part', 'the message in the box again');
  await area.getByLabel('Send').click();
  const r = await asked(/then the second part/);
  assert.ok(r.all.includes('Green'), r.all.slice(-800));
  assert.equal(await input.inputValue(), '');
  await release();
  await until(async () => !(await call('sessions.get', { id })).running, 'the end of it');
  await call('sessions.remove', { id });
});

test('attached and never sent: gone from the disk when one goes on to another screen; one of a closed window too', async () => {
  await go(`#/new/${encodeURIComponent(project)}`);
  const { area, input } = composer();
  await input.waitFor();
  await choose(area, true, fx('picture.png'));
  const [c] = await chips(area, 1);
  assert.ok(kept().includes(c.id));
  await go('#/ask');
  await w.getByLabel('Question', { exact: true }).waitFor();
  await gone([c.id], 'the picture that was not sent gone');
  await go('#/jira');
  await w.getByRole('button', { name: 'Add a note to ABC-4' }).click();
  const dlg = w.getByRole('alertdialog', { name: 'Add a note' });
  await choose(dlg, true, fx('word.docx'));
  const [d] = await chips(dlg, 1);
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await gone([d.id], 'the file of a cancelled note gone');
  // Run's window, cancelled with Esc
  await go('#/jira/ABC-4');
  await w.getByRole('button', { name: 'Run', exact: true }).first().click();
  const run = w.locator('.rundlg');
  await run.waitFor();
  await choose(run, true, fx('excel.xlsx'));
  const [e] = await chips(run, 1);
  await w.keyboard.press('Escape');
  await run.waitFor({ state: 'detached' });
  await gone([e.id], 'the file of a cancelled run gone');
});

test('Add note pressed while its file is still being read: the window closes when it was, the note has the file', async () => {
  await go('#/jira');
  await w.getByRole('button', { name: 'Add a note to ABC-4' }).click();
  const dlg = w.getByRole('alertdialog', { name: 'Add a note' });
  await dlg.getByLabel('Note').fill('Look at the plan');
  await choose(dlg, true, made('plan.png', png(8000, 6000, { stripe: true })));
  assert.equal(await dlg.locator('.fchip[aria-busy="true"]').count(), 1, 'it is being read');
  await dlg.getByRole('button', { name: 'Add note' }).click();
  await dlg.waitFor({ state: 'detached' });
  const note = await until(async () => (await call('goals.list', { key: 'ABC-4' })).goals[0], 'the note');
  const id = /\[\[file:(\S+) plan\.png\]\]/.exec(note.text)?.[1];
  assert.ok(id && kept().includes(id), note.text);
  await call('goals.remove', { id: note.id });
  await gone([id], 'the file of the deleted note gone');
});

/** every box one writes in where a file may still be read: where it is, how it is sent and what it made */
const boxes = () => [
  { name: 'new session', open: async () => { await go('#/ask'); await go(`#/new/${encodeURIComponent(project)}`); }, ...composer(), skills: true, enter: 'Enter', count: (t) => (existsSync(join(home, 'sessions')) ? readdirSync(join(home, 'sessions')) : []).filter((f) => f.endsWith('.json') && JSON.parse(readFileSync(join(home, 'sessions', f), 'utf8')).title === t).length },
  { name: 'Ask', open: () => go('#/ask'), ...composer(), enter: 'Enter', count: async (t) => (await call('ask.list')).threads.filter((x) => x.title === t).length },
  { name: 'issue-note', open: () => go('#/jira/ABC-4'), area: w.locator('.goalbox'), input: w.getByLabel('Add a note'), skills: true, enter: 'Enter', count: async (t) => (await call('goals.list', { key: 'ABC-4' })).goals.filter((g) => g.text.startsWith(t)).length },
  { name: 'review-note', open: () => go(`#/review/${encodeURIComponent(host.id(1))}`), area: w.locator('.rvnotes'), input: w.getByLabel('Add a note to the review'), enter: 'Enter', count: async (t) => (await call('reviews.notes', { id: host.id(1) })).filter((n) => n.text.startsWith(t)).length },
  { name: 'note-window', open: async () => { await go('#/jira'); await w.getByRole('button', { name: 'Add a note to ABC-4' }).click(); }, area: w.getByRole('alertdialog', { name: 'Add a note' }), input: w.getByRole('alertdialog', { name: 'Add a note' }).getByLabel('Note'), skills: true, button: 'Add note', count: async (t) => (await call('goals.list', { key: 'ABC-4' })).goals.filter((g) => g.text.startsWith(t)).length },
];

test('sent twice while a file is still being read (Enter, Enter): it goes once – in every box', async () => {
  for (const b of boxes()) {
    await b.open();
    await b.input.waitFor();
    const text = `Once please, ${b.name}`;
    await b.input.fill(text);
    const release = await hold('files.add');
    await choose(b.area, b.skills, fx('word.docx'));
    await busy(b.area);
    const send = () => (b.enter ? b.input.press(b.enter) : b.area.getByRole('button', { name: b.button }).click({ force: true }));
    await send();
    await send();
    await moment(200);
    await send();
    assert.equal(await b.count(text), 0, `${b.name}: nothing went before the file was read`);
    await release();
    await until(async () => (await b.count(text)) > 0, `${b.name}: it went`);
    await moment();
    assert.equal(await b.count(text), 1, `${b.name}: once`);
  }
  // in an open session: one message more
  await go('#/ask');
  const { id } = await call('sessions.start', { project, text: 'begin here' });
  await until(async () => !(await call('sessions.get', { id })).running, 'the first turn');
  await go(`#/s/${encodeURIComponent(id)}`);
  const { area, input } = composer();
  await input.waitFor();
  await input.fill('and once more');
  const release = await hold('files.add');
  await choose(area, true, fx('word.docx'));
  await busy(area);
  await input.press('Enter');
  await input.press('Enter');
  await release();
  await asked(/and once more/);
  await moment();
  const { turns, waiting } = await call('sessions.get', { id });
  assert.deepEqual([turns.length, waiting?.length ?? 0], [2, 0], JSON.stringify(turns.map((t) => t.text)));
  await call('sessions.remove', { id });
});

test('a file that turns out unreadable after Send was pressed: nothing goes, it is said, and words and files are still there – in every box', async () => {
  for (const b of boxes()) {
    await b.open();
    await b.input.waitFor();
    const text = `As the contract says, ${b.name}`;
    await b.input.fill(text);
    const release = await hold('files.add');
    await choose(b.area, b.skills, fx('scan.pdf'), fx('word.docx'));
    await busy(b.area);
    if (b.enter) await b.input.press(b.enter); else await b.area.getByRole('button', { name: b.button }).click();
    await release();
    await w.locator('.toast', { hasText: /^Nothing was sent\. scan\.pdf: / }).first().waitFor();
    const c = await chips(b.area, 2);
    assert.deepEqual(c.map((x) => [x.name, x.bad]), [['scan.pdf', true], ['word.docx', false]], b.name);
    assert.equal(await b.input.inputValue(), text, b.name);
    await moment(300);
    assert.equal(await b.count(text), 0, b.name);
    // seen now: sent again it goes without that one
    await w.evaluate(() => document.querySelector('.toast')?.remove());
    if (b.enter) await b.input.press(b.enter); else await b.area.getByRole('button', { name: b.button }).click();
    await until(async () => (await b.count(text)) === 1, `${b.name}: it went without the scan`);
  }
});

test('Cancel while a file is still being read: no note is added, no issue is run, and the file goes', async () => {
  const before = kept();
  await go('#/jira');
  await w.getByRole('button', { name: 'Add a note to ABC-2' }).click();
  const dlg = w.getByRole('alertdialog', { name: 'Add a note' });
  await dlg.getByLabel('Note').fill('Never mind');
  let release = await hold('files.add');
  await choose(dlg, true, fx('word.docx'));
  await busy(dlg);
  await dlg.getByRole('button', { name: 'Add note' }).click();
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await dlg.waitFor({ state: 'detached' });
  await release();
  await moment(1500);
  assert.deepEqual((await call('goals.list', { key: 'ABC-2' })).goals.map((g) => g.text), []);
  assert.deepEqual(kept().filter((x) => !before.includes(x)), []);
  await go('#/jira/ABC-2');
  await w.getByRole('button', { name: 'Run', exact: true }).first().click();
  const run = w.locator('.rundlg');
  await run.waitFor();
  await run.locator('[data-where="local"]').click();
  await run.locator('[data-mode="manual"]').click();
  release = await hold('files.add');
  await choose(run, true, fx('word.docx'));
  await busy(run);
  await run.locator('[data-run]').click();
  await run.getByRole('button', { name: 'Cancel' }).click();
  await run.waitFor({ state: 'detached' });
  await release();
  await moment(1500);
  const { row, session } = await call('jira.issue', { key: 'ABC-2' });
  assert.deepEqual([session, /yours|running/.test(row.state)], [undefined, false], JSON.stringify(row));
  assert.deepEqual(kept().filter((x) => !before.includes(x)), []);
});

test('on another screen when the file is read: the person stays there with what they wrote; the session and the question are in their lists', async () => {
  for (const [from, to] of [[boxes()[0], boxes()[1]], [boxes()[1], boxes()[0]]]) {
    await from.open();
    await from.input.waitFor();
    const text = `Left alone, ${from.name}`;
    await from.input.fill(text);
    const release = await hold('files.add');
    await choose(from.area, from.skills, fx('word.docx'));
    await busy(from.area);
    await from.input.press('Enter');
    await go(to.name === 'Ask' ? '#/ask' : `#/new/${encodeURIComponent(project)}`);
    await (to.name === 'Ask' ? w.getByLabel('Question', { exact: true }) : w.locator('.composer textarea')).waitFor();
    await until(async () => !(await to.area.locator('.fchip').count()), 'the other screen');
    await to.input.fill('half written');
    await release();
    await until(async () => (await from.count(text)) === 1, `${from.name}: it went`);
    await moment();
    assert.equal(await to.input.inputValue(), 'half written', to.name);
    assert.match(await w.evaluate(() => location.hash), to.name === 'Ask' ? /^#\/ask$/ : /^#\/new\//);
    await to.input.fill('');
    await from.open();
    await w.locator('.side').getByText(text).first().waitFor();
  }
});

test('another screen chosen in the moment the sent session, or the question, has begun: the person gets that screen and is not taken back', async () => {
  for (const [from, to, method] of [[boxes()[0], '#/ask', 'sessions.start'], [boxes()[1], `#/new/${encodeURIComponent(project)}`, 'ask.send']]) {
    await from.open();
    const text = `Gone at once, ${from.name}`;
    await from.input.fill(text);
    const release = await hold(method);
    await from.input.press('Enter');
    await until(() => app.evaluate(() => globalThis.kHeld.count), 'the message on its way');
    // the address is the new one, and its screen comes a moment later: the answer is there first
    await w.evaluate((h) => window.history.pushState(null, '', h), to);
    await release();
    await until(async () => (await from.count(text)) === 1, `${from.name}: it went`);
    await moment();
    assert.equal(await w.evaluate(() => location.hash), to, from.name);
    await w.evaluate(() => window.dispatchEvent(new window.Event('hashchange')));
  }
  // … and in the moment a question goes: the empty Ask does not come over what was chosen
  const asked = async () => (await call('ask.list')).threads.filter((q) => q.title.startsWith('Gone at once'));
  const [q] = await asked();
  await go(`#/ask/${q.id}`);
  await w.getByRole('button', { name: 'Delete', exact: true }).click();
  const release = await hold('ask.remove');
  await w.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await until(() => app.evaluate(() => globalThis.kHeld.count), 'the question on its way out');
  await go('#/jira');
  await release();
  await until(async () => !(await asked()).length, 'the question is gone');
  await moment();
  assert.equal(await w.evaluate(() => location.hash), '#/jira');
});

const configFile = () => JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));
const connected = (kind) => w.locator(`.connstate[data-connection="${kind}"]`);
const note = (text) => w.locator('.savenote', { hasText: new RegExp(`^${text}$`) });

test('Settings: until the fields hold what is stored nothing can be typed – their emptiness is not taken for the person\'s; settings that could not be read are asked for again', async () => {
  const stored = configFile();
  const address = w.locator('.panes .inp').first();
  const release = await hold('settings.get');
  await go('#/settings/jira');
  await until(() => app.evaluate(() => globalThis.kHeld.count), 'the settings asked for');
  await address.click({ force: true });
  await w.keyboard.type('typed too early');
  await w.keyboard.press('Tab');
  assert.equal(await address.inputValue(), '');
  await moment();
  assert.deepEqual(configFile(), stored, 'nothing was saved');
  await release();
  await until(async () => (await address.inputValue()) === jira.url, 'the stored address');
  // it could not be read: said, and asked for again by the person
  const good = await hold('settings.get', 'the file is locked');
  await go('#/ask');
  await go('#/settings/jira');
  const banner = w.locator('.banner.fail', { hasText: 'The settings could not be read: the file is locked' });
  await banner.waitFor();
  await address.click({ force: true });
  await w.keyboard.type('typed too early');
  assert.equal(await address.inputValue(), '');
  await good();
  await banner.getByRole('button', { name: 'Try again' }).click();
  await until(async () => (await address.inputValue()) === jira.url, 'the stored address after the second try');
  assert.equal(await banner.count(), 0);
  assert.deepEqual(configFile(), stored);
});

test('Settings: a field is saved when it is left – an address and a token like every other – and the state of its connection stands under the address', async () => {
  const stored = configFile();
  await go('#/ask');
  await go('#/settings/jira');
  // the state is there when the tab opens
  await connected('jira').getByText(/^Connected$/).waitFor();
  const address = w.getByPlaceholder('https://jira.company.local');
  const user = w.getByPlaceholder('only for Jira Cloud (your e-mail) or a password login');
  // a wrong address: saved like a right one, and why it does not connect is said where it was typed
  await address.fill('http://127.0.0.1:9');
  assert.equal(configFile().jira.url, jira.url, 'nothing is saved while the field is written in');
  await w.keyboard.press('Tab');
  await until(() => configFile().jira.url !== jira.url, 'the address in the file');
  assert.deepEqual(configFile(), { ...stored, jira: { ...stored.jira, url: 'http://127.0.0.1:9' } }, 'only this field is written');
  await connected('jira').getByText(/^Not connected – ./).waitFor();
  // that it is saved is a matter of course: no word of it
  assert.deepEqual([await w.locator('.savenote').textContent(), await w.getByText('Saved', { exact: true }).count()], ['', 0]);
  assert.equal(await connected('jira').getAttribute('data-state'), 'fail');
  await shot('settings-not-connected');
  // put right: connected, with nothing pressed
  await address.fill(jira.url);
  await w.keyboard.press('Enter');
  await connected('jira').getByText(/^Connected$/).waitFor();
  assert.deepEqual(configFile(), stored);
  await shot('settings-connected');
  // left by a key that opens another screen, the field itself never left
  await user.fill('ozkan');
  await go('#/ask');
  await until(() => configFile().jira.username === 'ozkan', 'the field of the screen that was left');
  await go('#/settings/jira');
  await until(async () => (await user.inputValue()) === 'ozkan', 'the stored name');
  await user.fill('');
  // … and by the link of another tab
  await w.locator('.side a.q', { hasText: /^Git$/ }).click();
  await until(() => configFile().jira.username === undefined, 'the emptied field');
  // a switch and a choice: at once
  const file = () => JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8'));
  const before = file().gitlab.followPipeline;
  await w.locator('.setrow[data-path="gitlab.followPipeline"] input').click();
  await until(() => file().gitlab.followPipeline === !before, 'the switch');
  await w.locator('.setrow[data-path="gitlab.followPipeline"] input').click();
  await until(() => file().gitlab.followPipeline === before, 'the switch back');
  // a number that is none: why under its field, what was typed stays, the file keeps its value
  const rounds = w.locator('.setrow[data-path="gitlab.pipelineFixRounds"]');
  const kept = file().gitlab.pipelineFixRounds;
  await rounds.locator('input').fill('-4');
  await w.keyboard.press('Tab');
  await rounds.locator('.wrong', { hasText: /at least 0$/ }).waitFor();
  assert.deepEqual([await rounds.locator('input').inputValue(), file().gitlab.pipelineFixRounds, await w.locator('.savenote').textContent()], ['-4', kept, '']);
  await rounds.locator('input').fill(String(kept));
  await w.keyboard.press('Tab');
  await until(async () => !(await rounds.locator('.wrong').count()), 'the reason gone');
  assert.deepEqual(configFile(), stored);
});

test('Settings: what could not be saved is said and goes with the next field; a button pressed right after a field gets its click', async () => {
  const stored = configFile();
  await go('#/settings/jira');
  const word = w.getByPlaceholder('@kurultay');
  await word.waitFor();
  const release = await hold('settings.save', 'the disk is full');
  await word.fill('@robot');
  await w.keyboard.press('Tab');
  await w.locator('.toast', { hasText: 'Not saved: the disk is full' }).waitFor();
  await note('Not saved').waitFor();
  assert.deepEqual(configFile(), stored);
  await release();
  // (something else that is saved meanwhile does not say that all is)
  await go('#/settings/editor');
  const sizes = w.getByRole('radiogroup', { name: 'Text size' });
  await sizes.getByRole('radio', { name: '110 %' }).click();
  await sizes.getByRole('radio', { name: '100 % (default)' }).click();
  await until(async () => (await call('settings.get')).textSize === 100, 'the text size');
  await note('Not saved').waitFor();
  await go('#/settings/jira');
  await w.getByPlaceholder('only for Jira Cloud (your e-mail) or a password login').fill('ozkan');
  await w.keyboard.press('Tab');
  await until(() => configFile().jira.username === 'ozkan', 'the next field in the file');
  assert.equal(configFile().jira.mention, '@robot');
  await note('').waitFor({ state: 'attached' });
  await call('settings.save', { access: { jira: { mention: '', username: '' } } });
  assert.deepEqual(configFile(), stored);
  // the server's address taken away: the welcome asks for it above the fields. Typed again, "+ Add model" pressed: the
  // welcome goes and all below it moves up – not before the button has its click
  await go('#/ask');
  await go('#/settings/models');
  const server = w.getByPlaceholder('http://10.0.0.5:8000/v1');
  await connected('server').getByText(/^Connected$/).waitFor();
  await server.fill('');
  await w.keyboard.press('Tab');
  const welcome = w.getByText('Welcome. Enter the address of your model server');
  await welcome.waitFor();
  assert.deepEqual(configFile(), { ...stored, baseUrl: '' }, 'the models stay, for the next address');
  const rows = w.getByLabel('Model name', { exact: true });
  const n = await rows.count();
  await server.fill(mock.url);
  const at = await w.getByRole('button', { name: '+ Add model' }).boundingBox();
  await w.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await w.mouse.down();
  await until(() => configFile().baseUrl === mock.url, 'saved with the press');
  await moment(300);
  await w.mouse.up();
  await until(async () => (await rows.count()) === n + 1, 'the row the button adds');
  await welcome.waitFor({ state: 'detached' });
  await connected('server').getByText(/^Connected$/).waitFor();
  assert.deepEqual(configFile(), stored);
  // the models of the server that has an address again get their quick test
  await until(async () => !(await call('test.status')).running, 'the test of its models');
});

test('Settings › Git: a token typed letter by letter is saved whole, once its field is left; without its address it is not "Connected"', async () => {
  const stored = configFile();
  await go('#/ask');
  await go('#/settings/git');
  const token = w.getByPlaceholder('access token with scope api');
  await token.waitFor();
  await until(async () => !(await w.locator('.panes').evaluate((p) => p.inert)), 'the stored values');
  await token.click();
  await w.keyboard.press('ControlOrMeta+a');
  await w.keyboard.type('glpat-NEW', { delay: 20 });
  assert.deepEqual([await token.inputValue(), await token.evaluate((x) => x === document.activeElement)], ['glpat-NEW', true], 'the field is still written in');
  assert.deepEqual(configFile(), stored, 'nothing is saved with its first letters');
  await w.keyboard.press('Tab');
  await until(() => configFile().gitlab?.token !== stored.gitlab?.token, 'the token in the file');
  assert.equal(configFile().gitlab?.token, 'glpat-NEW');
  if (!stored.gitlab?.url) await connected('gitlab').getByText(/^Not connected – not set – enter the GitLab address/).waitFor();
  await token.fill('');
  await w.keyboard.press('Tab');
  await until(() => !configFile().gitlab?.token, 'the token taken away');
  await call('settings.save', { access: { gitlab: { url: stored.gitlab?.url ?? '', token: stored.gitlab?.token ?? '' } } });
  assert.deepEqual(configFile(), stored);
});

test('Settings: the state of a connection is as new as its tab – asked again when what was in its way is gone; what is wrong with config.json is said as long as it is', async () => {
  const stored = configFile();
  await call('settings.save', { access: { baseUrl: '' } });
  await go('#/ask');
  await go('#/settings/jira');
  await connected('jira').getByText(/^Not connected – not set yet – enter it first/).waitFor();
  const tab = (name) => w.locator('.side a.q', { hasText: new RegExp(`^${name}$`) }).click();
  await tab('Models');
  const server = w.getByPlaceholder('http://10.0.0.5:8000/v1');
  await server.fill(mock.url);
  await w.keyboard.press('Tab');
  await connected('server').getByText(/^Connected$/).waitFor();
  await tab('Jira');
  await connected('jira').getByText(/^Connected$/).waitFor();
  // a helper's address that is none: no server can be asked, and nothing works – said on every tab, also after something else was saved
  await tab('Models');
  const helper = w.getByPlaceholder('optional – e.g. http://127.0.0.1:8080/v1');
  await helper.fill('127.0.0.1:8080');
  await w.keyboard.press('Tab');
  const wrong = w.locator('.banner.warn', { hasText: 'Invalid baseUrl' });
  await wrong.waitFor();
  await connected('server').getByText(/^Not connected – Invalid baseUrl/).waitFor();
  await tab('Git');
  const follow = w.locator('.setrow[data-path="gitlab.followPipeline"] input');
  const follows = () => JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8')).gitlab.followPipeline;
  for (const times of [1, 2]) {
    const before = follows();
    await follow.click();
    await until(() => follows() === !before, 'the switch');
    await moment();
    assert.equal(await wrong.count(), 1, `still said after a switch (${times})`);
  }
  await tab('Models');
  await helper.fill('');
  await w.keyboard.press('Tab');
  await wrong.waitFor({ state: 'detached' });
  await connected('server').getByText(/^Connected$/).waitFor();
  assert.deepEqual(configFile(), stored);
  await until(async () => !(await call('test.status')).running, 'the test of its models');
  // a settings.json that cannot be read: whatever is changed first says where the old one is, and it stays there to be read
  const file = join(home, 'settings.json');
  const text = readFileSync(file, 'utf8');
  writeFileSync(file, `${text} }`);
  await go('#/ask');
  await go('#/settings/editor');
  await w.getByRole('radiogroup', { name: 'Text size' }).getByRole('radio', { name: '110 %' }).click();
  const anew = w.locator('.banner.warn', { hasText: 'settings.json could not be read, so it starts anew: what it held is kept in' });
  await anew.waitFor();
  await tab('Jira');
  assert.equal(await anew.count(), 1);
  const [kept] = readdirSync(home).filter((f) => f.startsWith('settings.json.unreadable-'));
  assert.equal(readFileSync(join(home, kept), 'utf8'), `${text} }`);
  writeFileSync(file, text);
  rmSync(join(home, kept));
  await go('#/ask');
  await go('#/settings/editor');
  await w.getByRole('radiogroup', { name: 'Text size' }).getByRole('radio', { name: '100 % (default)' }).click();
});

test('a send that failed: its files stay in the box, and go from the disk when the box is left', async () => {
  await go(`#/new/${encodeURIComponent(project)}`);
  const { area, input } = composer();
  await input.waitFor();
  await choose(area, true, fx('picture.png'));
  const [c] = await chips(area, 1);
  const release = await hold('sessions.start', 'the folder is not there');
  await input.press('Enter');
  await w.locator('.toast', { hasText: 'the folder is not there' }).waitFor();
  await release();
  await chips(area, 1);
  assert.ok(kept().includes(c.id));
  await go('#/ask');
  await w.getByLabel('Question', { exact: true }).waitFor();
  await gone([c.id], 'the file of the failed send gone');
});

test('a look at a file: Esc closes it and not the window under it, a double click opens it and does not close it again', async () => {
  const view = w.locator('.modal.fileview');
  const look = async (area, input, name) => {
    const chip = area.getByRole('button', { name: `Show ${name}` });
    await chip.dblclick();
    await view.waitFor();
    await moment(400);
    assert.equal(await view.count(), 1, 'open once, and still');
    await w.keyboard.press('Escape');
    await view.waitFor({ state: 'detached' });
    assert.equal(await input.inputValue(), 'as in the file');
    await chips(area, 1);
  };
  await go('#/jira');
  await w.getByRole('button', { name: 'Add a note to ABC-4' }).click();
  const dlg = w.getByRole('alertdialog', { name: 'Add a note' });
  await dlg.getByLabel('Note').fill('as in the file');
  await choose(dlg, true, fx('word.docx'));
  const [d] = await chips(dlg, 1);
  await look(dlg, dlg.getByLabel('Note'), 'word.docx');
  assert.ok(kept().includes(d.id));
  await w.keyboard.press('Escape');
  await dlg.waitFor({ state: 'detached' });
  await go('#/jira/ABC-4');
  await w.getByRole('button', { name: 'Run', exact: true }).first().click();
  const run = w.locator('.rundlg');
  await run.waitFor();
  await run.getByLabel('First note').fill('as in the file');
  await choose(run, true, fx('picture.png'));
  await chips(run, 1);
  await look(run, run.getByLabel('First note'), 'picture.png');
  await w.keyboard.press('Escape');
  await run.waitFor({ state: 'detached' });
  await go(`#/new/${encodeURIComponent(project)}`);
  const { area, input } = composer();
  await input.fill('as in the file');
  await choose(area, true, fx('picture.png'));
  await chips(area, 1);
  await look(area, input, 'picture.png');
  // another program holds its file: said, and the next click tries again
  const [held] = await chips(area, 1);
  const at = join(home, 'attachments', held.id);
  const file = join(at, JSON.parse(readFileSync(join(at, 'meta.json'), 'utf8')).view.file);
  renameSync(file, `${file}.x`);
  await area.getByRole('button', { name: 'Show picture.png' }).click();
  await w.locator('.toast', { hasText: 'The file could not be read now' }).waitFor();
  assert.equal(await view.count(), 0);
  renameSync(`${file}.x`, file);
  // a click beside it closes it
  await area.getByRole('button', { name: 'Show picture.png' }).click();
  await view.waitFor();
  await w.mouse.click(5, 5);
  await view.waitFor({ state: 'detached' });
});

test('the model that was chosen sees no pictures: said in Run\'s window, in Add a note, and beside the notes of a review – as soon as it is chosen', async () => {
  const models = (await call('models.list')).models.map((m) => m.name);
  const blind = models.find((m) => /reader/.test(m));
  const SAYS = saysBlind('there is one');
  const warned = (area) => until(async () => SAYS.test(await area.locator('.fwarn').textContent()), 'the word about the model');
  await call('jira.setModel', { key: 'ABC-4', model: blind });
  await go('#/jira');
  await w.getByRole('button', { name: 'Add a note to ABC-4' }).click();
  const dlg = w.getByRole('alertdialog', { name: 'Add a note' });
  await choose(dlg, true, fx('picture.png'));
  await chips(dlg, 1);
  await warned(dlg);
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await go('#/jira/ABC-4');
  await w.getByRole('button', { name: 'Run', exact: true }).first().click();
  const run = w.locator('.rundlg');
  await run.waitFor();
  await choose(run, true, fx('picture.png'));
  await chips(run, 1);
  await warned(run);
  await run.getByRole('button', { name: 'Cancel' }).click();
  await call('jira.setModel', { key: 'ABC-4', model: 'auto' });
  for (const at of [`#/review/local/${encodeURIComponent(project)}`, `#/review/${encodeURIComponent(host.id(1))}`]) {
    await go(at);
    const box = w.locator('.rvnotes');
    await box.waitFor();
    const pick = w.getByLabel('Model for this review');
    await pick.locator(`option[value="${blind}"]`).waitFor({ state: 'attached' });
    await choose(box, false, fx('picture.png'));
    await chips(box, 1);
    assert.equal(await box.locator('.fwarn').textContent(), '', 'Auto takes one that sees');
    await pick.selectOption(blind);
    await warned(box);
    await pick.selectOption('');
    await until(async () => (await box.locator('.fwarn').textContent()) === '', 'gone with Auto');
  }
});

test('a server that takes no pictures: why, in Settings and under the message that has one; started anew with what the model needs, the next message of the conversation is seen, with no test', async () => {
  const row = w.locator('.modelgrid [data-model^="reader"]');
  const cell = () => row.locator('> span').nth(6).textContent();
  const why = w.locator('[data-unseeing^="reader"]');
  const WHY = 'its server refused one: “image input is not supported - hint: if this is unexpected, you may need to provide the mmproj”';
  await go('#/settings/models');
  assert.equal(await cell(), '! no');
  assert.equal(await why.textContent(), 'Pictures: it did not read the number in the test\'s picture – it answered “mock(reader) reply”.');
  const reader = served.find((m) => m.id === 'reader');
  reader.images = 'mmproj';
  try {
    await call('test.models', { kind: 'quick' });
    await go('#/skills');
    await go('#/settings/models');
    await until(async () => (await why.textContent()) === `Pictures: ${WHY}. If the model can see, its server runs without its vision part (llama.cpp: start it with the model's mmproj file, and without --no-mmproj).`, 'why, in Settings');
    assert.equal(await cell(), '! no');
    // (the whole table is seen: no column is behind its edge)
    assert.ok(await w.locator('.modelgrid').evaluate((g) => { for (let e = g; e; e = e.parentElement) if (e.scrollWidth > e.clientWidth + 1 && globalThis.getComputedStyle(e).overflowX !== 'visible') return false; return true; }));
    await shot('models-unseeing');
    // (in the smallest window the table scrolls, the line is read whole)
    await w.setViewportSize({ width: 1100, height: 680 });
    const cut = await why.evaluate((el) => { const [a, b] = [el.getBoundingClientRect(), el.closest('.modelgrid').getBoundingClientRect()]; return [el.closest('.modelgrid').scrollWidth > el.closest('.modelgrid').clientWidth, a.left >= b.left && a.right <= b.right]; });
    assert.deepEqual(cut, [true, true]);
    await shot('models-unseeing-narrow');
    await w.setViewportSize({ width: 1280, height: 820 });
    await go(`#/new/${encodeURIComponent(project)}`);
    const { area, input } = composer();
    await choose(area, true, fx('picture.png'));
    await chips(area, 1);
    await area.getByRole('button', { name: /Model/ }).click();
    await w.locator('.pickrow[data-model^="reader"]').click();
    await until(async () => (await area.locator('.fwarn').textContent()).endsWith(` did not see pictures so far: ${WHY}. This one is tried all the same; refused again, the model is only told that there is one.`), 'said before it is sent');
    await input.fill('what is REFUSED here');
    await w.getByLabel('Send').click();
    assert.equal((await asked(/what is REFUSED here/)).images.length, 0);
    const under = w.locator('.conv .fwarn.unseen');
    await until(async () => (await under.allTextContents()).join('|').endsWith(` did not get the picture: it does not see pictures (${WHY}).`), 'said under the message');
    await shot('files-unseen');
    reader.images = true;
    await input.fill('and what is SEEN now');
    await area.getByLabel('Send').click();
    assert.deepEqual([(await asked(/and what is SEEN now/)).model, (await asked(/and what is SEEN now/)).images.length], ['reader', 1]);
    await until(async () => !(await call('sessions.get', { id: (await w.evaluate(() => location.hash)).split('/')[2] })).running, 'the end of the turn');
    assert.equal(await under.count(), 1, 'under the first message only');
    // the person's note on a review: said on the review's screen
    reader.images = 'mmproj';
    const { mark } = await call('files.add', { name: 'picture.png', path: fx('picture.png') });
    const [note] = await call('reviews.addNote', { root: project, text: `as in ${mark}` });
    await go(`#/review/local/${encodeURIComponent(project)}`);
    await w.locator('.rvnotes').waitFor();
    await call('local.start', { root: project, model: 'reader' });
    await until(async () => /^reader does not see pictures \(its server refused one: .*mmproj”\): it is told that they are there, not what is on them$/.test(await w.locator('.rvsection[aria-label="Local review"] .fwarn').textContent().catch(() => '')), 'said on the review');
    await until(async () => !(await call('local.get', { root: project })).project.running, 'the end of the review');
    await shot('review-unseen');
    await call('reviews.removeNote', { root: project, note: note.id });
    // none of the models: Auto says that they may be told only
    const seer = served.find((m) => m.id === 'seer');
    seer.images = 'mmproj';
    try {
      await call('test.models', { kind: 'quick' });
      await go(`#/new/${encodeURIComponent(project)}`);
      await choose(composer().area, true, fx('picture.png'));
      await until(async () => (await composer().area.locator('.fwarn').textContent()) === 'None of your models saw pictures so far (Settings › Models says why): it may be that the model is only told that there is one.', 'said of Auto');
      await composer().area.getByRole('button', { name: 'Remove picture.png' }).click();
    } finally {
      seer.images = true;
    }
    reader.images = true;
    await call('test.models', { kind: 'quick' });
    await go('#/settings/models');
    await until(async () => (await cell()) === '✓ yes', 'in Settings, too');
    assert.equal(await why.count(), 0);
  } finally {
    delete reader.images;
    await call('test.models', { kind: 'quick' });
  }
});

test('a file dragged over a conversation that is drawn anew, and away again: nothing stays lit', async () => {
  const { id } = await call('ask.send', { text: 'a question to drag over' });
  await until(async () => !(await call('ask.get', { id })).running, 'the answer');
  await go(`#/ask/${encodeURIComponent(id)}`);
  const turn = w.locator('.conv .turn').first();
  await turn.waitFor();
  const cdp = await w.context().newCDPSession(w);
  const data = { items: [], files: [fx('word.docx')], dragOperationsMask: 1 };
  const b = await turn.boundingBox();
  const over = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  await cdp.send('Input.dispatchDragEvent', { type: 'dragEnter', ...over, data });
  await cdp.send('Input.dispatchDragEvent', { type: 'dragOver', ...over, data });
  await until(() => w.locator('.dropping').count(), 'the box lit');
  // an answer that comes: every node under the pointer is another one
  await w.evaluate(() => { const t = document.querySelector('.conv .turns'); t.replaceChildren(...[...t.childNodes].map((n) => n.cloneNode(true))); });
  await cdp.send('Input.dispatchDragEvent', { type: 'dragOver', x: over.x + 2, y: over.y + 2, data });
  assert.equal(await w.locator('.dropping').count(), 1, 'still over it');
  const s = await w.locator('.side').boundingBox();
  await cdp.send('Input.dispatchDragEvent', { type: 'dragOver', x: s.x + 20, y: s.y + s.height / 2, data });
  await until(async () => !(await w.locator('.dropping').count()), 'not lit any more');
  await cdp.send('Input.dispatchDragEvent', { type: 'dragCancel', x: s.x + 20, y: s.y + s.height / 2, data });
  await cdp.detach();
});

test('the chooser closed without a file: one writes on in the box', async () => {
  await go(`#/new/${encodeURIComponent(project)}`);
  const { area, input } = composer();
  await input.fill('');
  await area.getByRole('button', { name: 'Add', exact: true }).focus();
  await w.keyboard.press('Enter');
  await w.getByRole('menu', { name: 'Add' }).waitFor();
  await w.keyboard.press('ArrowDown');
  const chooser = w.waitForEvent('filechooser');
  await w.keyboard.press('Enter');
  await chooser;
  await w.locator('input[data-pick-files]').evaluate((e) => e.dispatchEvent(new window.Event('cancel')));
  await w.keyboard.type('hello');
  assert.equal(await input.inputValue(), 'hello');
  await input.fill('');
  assert.equal(await w.locator('input[data-pick-files]').count(), 0);
});

test('the keys: + with Enter, ↓ to File, Enter opens the chooser; → opens the skills, Esc closes one after another; text copied from Word is pasted as text', async () => {
  await go(`#/new/${encodeURIComponent(project)}`);
  const { area, input } = composer();
  await input.waitFor();
  await area.getByRole('button', { name: 'Add', exact: true }).focus();
  await w.keyboard.press('Enter');
  const menu = w.getByRole('menu', { name: 'Add' });
  await menu.waitFor();
  assert.match(await w.evaluate(() => document.activeElement.textContent), /^Skills/);
  await w.keyboard.press('ArrowRight');
  await w.getByRole('menu', { name: 'Skills' }).waitFor();
  await w.keyboard.press('Escape');
  await w.getByRole('menu', { name: 'Skills' }).waitFor({ state: 'detached' });
  await w.keyboard.press('ArrowDown');
  assert.match(await w.evaluate(() => document.activeElement.textContent), /^File/);
  const chooser = w.waitForEvent('filechooser');
  await w.keyboard.press('Enter');
  await (await chooser).setFiles([fx('three-pages.pdf')]);
  await chips(area, 1);
  assert.equal(await w.evaluate(() => document.activeElement.tagName), 'TEXTAREA', 'the caret is in the box again');
  // Word and Excel put a picture of the text beside it
  await copy({ text: 'words of Word', picture: fx('picture.png') });
  await w.keyboard.press('Control+V');
  await until(async () => (await input.inputValue()) === 'words of Word', 'the text pasted');
  await chips(area, 1);
  await area.getByRole('button', { name: 'Remove three-pages.pdf' }).focus();
  await w.keyboard.press('Enter');
  await chips(area, 0);
});

test('a narrow window: the menus and the files stay inside it', async () => {
  await w.setViewportSize({ width: 820, height: 620 });
  try {
    await go(`#/new/${encodeURIComponent(project)}`);
    const { area, input } = composer();
    await input.waitFor();
    const long = made('Bir çok uzun adı olan ödeme servisi gereksinimleri belgesi (son hali, düzeltilmiş) 😀.txt', 'x');
    await choose(area, true, long, fx('picture.png'), fx('word.docx'), fx('excel.xlsx'), fx('slides.pptx'));
    const c = await chips(area, 5);
    assert.ok(c.every((x) => !x.bad), JSON.stringify(c));
    await area.getByRole('button', { name: 'Add', exact: true }).click();
    await w.getByRole('menu', { name: 'Add' }).getByRole('menuitem', { name: /^Skills/ }).click();
    await w.getByRole('menu', { name: 'Skills' }).getByRole('menuitem', { name: /^Testing/ }).click();
    await w.getByRole('menu', { name: 'Testing' }).waitFor();
    await shot('files-narrow');
    const out = await w.evaluate(() => [...document.querySelectorAll('.popmenu, .attached .fchip, .composer')].filter((e) => { const r = e.getBoundingClientRect(); return r.left < 0 || r.top < 0 || r.right > window.innerWidth + 0.5 || r.bottom > window.innerHeight + 0.5; }).map((e) => `${e.className} ${JSON.stringify(e.getBoundingClientRect())}`));
    assert.deepEqual(out, []);
    await w.keyboard.press('Escape');
    await w.keyboard.press('Escape');
    await w.keyboard.press('Escape');
    assert.equal(await w.locator('.popmenu').count(), 0);
  } finally {
    await w.setViewportSize({ width: 1280, height: 820 });
  }
});

test('one group of skills: Skills has them at once, no groups; a file renamed after it was attached stays as it was', async () => {
  for (const n of ['zz-plan']) await call('skills.save', { target: 'global', name: n, previous: n, body: `---\nname: ${n}\ndescription: ${n}\n---\n# ${n}\n`, enabled: true, always: false, keywords: [], tag: 'testing' });
  await go('#/ask');
  await go(`#/new/${encodeURIComponent(project)}`);
  const { area, input } = composer();
  await input.waitFor();
  await area.getByRole('button', { name: 'Add', exact: true }).click();
  await w.getByRole('menu', { name: 'Add' }).getByRole('menuitem', { name: /^Skills/ }).hover();
  const skills = w.getByRole('menu', { name: 'Skills' });
  await skills.waitFor();
  assert.equal(await skills.locator('.grp').count(), 0);
  assert.deepEqual((await skills.getByRole('menuitem').allTextContents()).filter((t) => /zz-/.test(t)).sort(), ['$zz-plan', '$zz-test']);
  await w.keyboard.press('Escape');
  await w.keyboard.press('Escape');
  const p = made('plan.txt', 'FIRST VERSION');
  await choose(area, true, p);
  await chips(area, 1);
  writeFileSync(p, 'SECOND VERSION');
  await input.fill('which version');
  await w.getByLabel('Send').click();
  assert.ok((await asked(/which version/)).text.includes('FIRST VERSION'));
  copyFileSync(p, join(drops, 'plan-2.txt'));
});

test('the core started anew by itself: pictures attached to an issue are made ready in the window as before', async () => {
  const it = jira.issue('ABC-8');
  it.fields.attachment = [];
  jira.files.attach(it, 'old.bmp', readFileSync(fx('old.bmp')), { type: 'image/bmp' });
  const was = (await call('host.info')).pid;
  await app.evaluate((_e, pid) => process.kill(pid, 'SIGKILL'), was);
  await until(async () => (await call('host.info').catch(() => ({ pid: was }))).pid !== was, 'the new core');
  await go('#/jira');
  await call('jira.list', { refresh: true });
  await call('jira.run', { key: 'ABC-8', source: { kind: 'local', dir: project }, mode: 'manual' });
  const r = await asked(/ABC-8: Issue ABC-8/);
  assert.equal(r.images.length, 1, r.text.slice(-1500));
  assert.equal((await sizeOf(r.images[0])).type, 'image/png');
  const s = (await call('jira.issue', { key: 'ABC-8' })).session;
  await until(async () => !(await call('sessions.get', { id: s })).running, 'the turn');
  await call('jira.clean', { key: 'ABC-8' });
});

test('nothing went wrong in the window', () => assert.deepEqual(errors, []));

test('the window closed while a field of the settings is written in: what is in it is saved', async () => {
  await go('#/settings/jira');
  const word = w.getByPlaceholder('@kurultay');
  await word.waitFor();
  await until(() => word.isEditable(), 'the settings read');
  await word.fill('@closing');
  const ended = new Promise((r) => app.process().once('exit', r));
  await app.evaluate(({ BrowserWindow }) => { setTimeout(() => BrowserWindow.getAllWindows()[0].close(), 50); });
  await ended;
  assert.equal(configFile().jira.mention, '@closing');
});
