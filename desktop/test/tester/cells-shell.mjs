// The frame of the app: starts and ends, the side bar with real works of each agent, notices, addresses, many projects and
// sessions, the update – what the window tests cannot have (they leave out the system's own parts) or do not cover.
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { beat, clean, closeWindow, patient, programsOf } from './cells-states.mjs';
import { appDir, askPerson, finding, FIXED, gate, git, NAMES, read, run, say, write } from './kit.mjs';
import { ui } from './ui.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const json = (x) => JSON.stringify(x);
const win = (k) => new Proxy({}, { get: (_t, p) => { const v = k.w[p]; return typeof v === 'function' ? v.bind(k.w) : v; } });
const one = (s) => s.replace(/\s+/g, ' ').trim();
const row = (k, id) => k.w.locator(`[data-row="${id}"]`);
const rowSays = async (k, id) => one(await row(k, id).first().innerText({ timeout: 8000 }).catch(() => 'no row'));
const waitRow = (k, id, re, ms = 8000) => k.until(async () => re.test(await rowSays(k, id)), `the row ${re}`, ms).then(() => true, () => rowSays(k, id));
/** the app as a person starts it: nothing of the system left out */
const REAL = { KURULTAY_DESKTOP_TEST: '' };
const electronExe = async () => (await import('electron')).default;
const screenShot = (k, out, name) => { try { execFileSync('import', ['-window', 'root', join(out, `${name}.png`)], { stdio: 'ignore', timeout: 10_000 }); } catch { /* no picture */ } };
/** a second start of the same app, by hand; ends with its exit code */
const startByHand = async (k, home = k.home, data = join(k.home, 'browser-data'), ms = 20_000, more = {}) => {
  const c = spawn(await electronExe(), [appDir, `--user-data-dir=${data}`, '--no-sandbox'], { env: { ...process.env, KURULTAY_HOME: home, KURULTAY_DESKTOP_TEST: '', ...more }, stdio: 'ignore' });
  const code = await Promise.race([new Promise((r) => c.once('exit', (x, s) => r(x ?? s))), sleep(ms).then(() => 'still running')]);
  return { c, code };
};
/** sessions of before, as the app keeps them */
const oldSession = (k, id, more = {}) => writeFileSync(join(k.home, 'sessions', `${id}.json`), json({ id, project: k.project, title: id, createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z', status: 'done', turns: [{ id: `${id}-t1`, text: id, mode: 'task', at: '2026-12-01T10:00:00.000Z', answer: 'Tamam.', log: { stages: [] }, result: { status: 'done', files: [] } }], ...more }));

export function cells({ agent, host }) {
  const list = [];
  const cell = (name, features, run, own) => list.push({ name, features, run: async (k, check) => { patient(k); if (!own) await clean(k); return run(k, check); }, ...(own ? { own } : {}) });
  const azure = host === 'azure';
  const plain = host === 'plain';

  cell('the row of a session says what the open session says: works, your turn, done with lines, answer, discarded, failed, stopped', ['side-row-session', 'project-new-session', 'session-title', 'side-home-groups', 'side-home-kinds'], async (k, check) => {
    const w = win(k);
    const g = gate();
    k.script = ({ user, step }) => {
      if (/değiştir/.test(user)) return [write('src/math.js', FIXED), run('node test.js')][step] ?? { ...say('Oldu.'), after: g.p };
      if (/sor bakalım/.test(user)) return [askPerson('Hangisi?', ['Bir', 'İki'])][step] ?? say('Seçtin.');
      if (/hata ver/.test(user)) return { status: 400, error: 'this request is wrong: api key sk-gizli-123456789012345678' };
      return say('Cevap bu.');
    };
    git(k.project, 'checkout', '-q', '-f', 'main');
    // the + of the project, by its name
    await k.go('#/projects');
    await w.getByRole('button', { name: 'New session in app' }).first().click();
    await w.getByLabel('Message').fill('Toplamayı değiştir\nikinci satır');
    await w.keyboard.press('Enter');
    await w.waitForFunction(() => location.hash.startsWith('#/s/'));
    const id = decodeURIComponent(await k.sid());
    await k.go('#/new');
    await check('asks for a permission: "your turn"', async () => { const r = await waitRow(k, id, /your turn/, 60_000); return r; });
    await check('named by its first line, with project and branch', async () => { const t = await rowSays(k, id); return (/Toplamayı değiştir/.test(t) && !/ikinci/.test(t) && /app · main/.test(t)) || t; });
    await check('In work, Project sessions: 1', async () => { const t = one(await w.locator('[data-group="work"] [data-work="session"] .foldhead').innerText()); return t === 'Project sessions 1' || t; });
    await row(k, id).locator('a').click();
    await k.answer('Allow');
    await k.go('#/new');
    await check('after the answer: "working"', () => waitRow(k, id, /working/, 15_000));
    g.open();
    await check('done: the lines it changed', () => waitRow(k, id, /\+1 −1/, 30_000));
    await check('it stands under Done', async () => (await w.locator(`[data-group="done"] [data-row="${id}"]`).count()) === 1);
    await k.go(`#/s/${id}`);
    await w.locator('.turn .result').getByRole('button', { name: 'Discard' }).first().click();
    await w.getByRole('alertdialog').getByRole('button', { name: 'Discard' }).click();
    await k.toast(/Discarded/);
    await k.go('#/new');
    await check('discarded: says so', () => waitRow(k, id, /discarded/));
    const b = await k.start('Bana sor bakalım');
    await k.asks().waitFor({ timeout: 60_000 });
    await k.go('#/new');
    await check('asks a question: "your turn"', () => waitRow(k, b, /your turn/));
    await k.go(`#/s/${b}`);
    await w.locator('.activity [data-stop]').click();
    await k.ended(b);
    await k.go('#/new');
    await check('stopped: under Done, a hollow dot, not "your turn"', async () => { await waitRow(k, b, /now|1m/); const t = await rowSays(k, b); return (!/your turn|working/.test(t) && (await w.locator(`[data-group="done"] [data-row="${b}"]`).count()) === 1) || t; });
    await k.start('Sadece cevap');
    const c = decodeURIComponent(await k.sid());
    await k.ended(c);
    await k.go('#/new');
    await check('an answer with no change: "answer"', () => waitRow(k, c, /answer/));
    const d = await k.start('hata ver');
    await k.ended(d, 120_000);
    const t = one(await w.locator('.turn').last().innerText());
    await check('a request the server refuses: failed, in the server\'s words', () => /this request is wrong/.test(t) || t);
    await check('a key in the server\'s error is not shown', () => !/sk-gizli-123456789012345678/.test(t) || t);
    await k.go('#/new');
    await check('failed: a red dot', async () => { await row(k, d).waitFor(); const x = await row(k, d).locator('.smark').first().getAttribute('class'); return /failed/.test(x) || x; });
    await check('each work stands once', async () => { const n = await w.locator('.wk').evaluateAll((e) => e.map((x) => x.dataset.row)); return new Set(n).size === n.length || n.join(); });
  }, true);

  if (!plain) cell('all kinds of work at once: each under its line with the word of the server, a click opens its place', ['side-row-review', 'side-row-jira', 'side-home-kinds', 'side-row-open', 'shell-progress-card', 'queue-page-rows', 'side-queue-panel', 'side-review-panel', 'side-live-redraw'], async (k, check) => {
    const w = win(k);
    const u = ui(k);
    const g = gate();
    const word = azure ? 'Pull request' : 'Merge request';
    k.script = ({ user, step }) => {
      if (/RV-1/.test(user)) return [read('src/math.js')][step] ?? { ...say('Jira bitti.'), after: g.p };
      if (/oturum işi/.test(user)) return [read('src/math.js')][step] ?? { ...say('Oturum bitti.'), after: g.p };
      if (/\[Kurultay\]|review|inceleme/i.test(user) || step >= 0) return [read('src/math.js'), finding('src/math.js', 2, 'major', 'Toplama yanlış.', 'export const add = (a, b) => a + b;')][step] ?? { ...say('Bir bulgu.'), after: g.p };
      return undefined;
    };
    k.host.commit('feat/iki', { 'src/math.js': '// math\nexport const add = (a, b) => a - b - 1;\n' }, 'feat: iki');
    k.host.open({ iid: 5, title: 'İki sayı', description: 'd', author: 'ali', branch: 'feat/iki', target: 'main', reviewers: ['deniz'] });
    k.host.commit('feat/uc', { 'src/uc.js': 'export const uc = 3;\n' }, 'feat: uc');
    k.host.open({ iid: 6, title: 'Üç sayı', description: 'd', author: 'ali', branch: 'feat/uc', target: 'main', reviewers: ['deniz'] });
    k.jira.add('RV-1', 'Bir iş', 'Oku.');
    k.jira.add('RV-2', 'İkinci iş', 'Oku.');
    const s = await k.start('oturum işi');
    await u.runIssue('RV-1', { where: 'local', place: 'tree', mode: 'auto' });
    await k.go('#/review');
    const item = (re) => w.locator('.side .scroll a', { hasText: re }).first();
    await check(`the Review panel lists the open ones, with the word ${word.toLowerCase()} nowhere wrong`, async () => { await item(/İki sayı/).waitFor({ timeout: 20_000 }); const t = one(await w.locator('.side').innerText()); const attrs = await w.locator('.side [aria-label], .side [title], .side [placeholder]').evaluateAll((e) => e.flatMap((x) => [x.getAttribute('aria-label'), x.getAttribute('title'), x.getAttribute('placeholder')]).filter(Boolean).join(' | ')); const bad = azure ? /merge request/i : /pull request/i; return !bad.test(t + attrs) || `${bad} in: ${(t + ' | ' + attrs).split(' | ').filter((x) => bad.test(x)).slice(0, 6).join(' ; ')}`; });
    await item(/İki sayı/).click();
    await w.getByRole('button', { name: 'Review', exact: true }).click();
    await check('while it is reviewed: its progress with Stop', async () => { const c = w.locator('main [data-stop], main button', { hasText: /^Stop$/ }).first(); await c.waitFor({ timeout: 30_000 }); return true; });
    await check('the finding is counted in its progress', () => w.locator('main', { hasText: /1 finding so far/ }).waitFor({ timeout: 60_000 }).then(() => true, () => k.says()));
    writeFileSync(join(k.project, 'README.md'), '# app\n\nyerel\n');
    await k.call('local.start', { root: k.project, scope: 'uncommitted' }).catch((e) => k.trace.push(`local: ${e.message}`));
    await k.go('#/jira/RV-2');
    await k.call('jira.queue.add', { key: 'RV-2', title: 'İkinci iş', source: { kind: 'local', dir: k.project, place: 'tree' }, mode: 'auto' }).catch((e) => k.trace.push(`queue: ${e.message}`));
    await k.go('#/new');
    const kinds = () => w.locator('[data-group="work"] .wkhead').evaluateAll((e) => e.map((x) => x.textContent));
    await check('the kinds stand in their order, with the right words and counts', async () => { const want = ['Jira issues2', `${word} reviews1`, 'Local reviews1', 'Project sessions1']; await k.until(async () => (await kinds()).length >= want.length, 'the kinds', 15_000).catch(() => undefined); const now = await kinds(); return json(now) === json(want) || `${json(now)} ${json(k.trace.filter((x) => typeof x === 'string'))}`; });
    await check('the review\'s row: reviewing, with its number', async () => { const t = one(await w.locator('.wk[data-kind="review"]').first().innerText()); return /reviewing/.test(t) && /!5/.test(t) || t; });
    await check('the queued issue says its place', () => waitRow(k, 'RV-2', /queued #1/));
    await w.locator('.wk[data-kind="review"] a').first().click();
    await check('a click on the review opens it in Review', async () => { await w.waitForFunction(() => location.hash.startsWith('#/review/')); return (await w.locator('.side .item.on, .side .scroll .on').count()) === 1 || `${await w.locator('.side .scroll .on').count()} rows marked`; });
    await k.go('#/queue');
    await check('the Queue screen shows what runs and what waits', async () => { const m = w.locator('main'); await m.waitFor(); await beat(500); const t = one(await m.innerText()); return (/RV-1/.test(t) && /RV-2/.test(t)) || t.slice(0, 600); });
    // the side bar while three agents work: what is typed in the search stays, one hit, the click opens it
    await k.go('#/new');
    await w.getByRole('button', { name: 'Search the work' }).click();
    const box = w.getByLabel('Search the work').last();
    await box.pressSequentially('OTURUM', { delay: 60 });
    await beat(1500);
    await check('the search finds it whatever the case, and keeps the focus while works go on', async () => { const r = await w.evaluate(() => ({ at: document.activeElement?.className, v: document.activeElement?.value, rows: [...document.querySelectorAll('.wk')].map((x) => x.dataset.row) })); return (r.at === 'sfind' && r.v === 'OTURUM' && r.rows.length === 1 && r.rows[0] === s) || json(r); });
    await row(k, s).locator('a').click();
    await check('a click on the hit opens it', async () => (await k.hash()) === `#/s/${s}` || k.hash());
    g.open();
    await k.issueIn('RV-1', ['mr', 'done', 'failed', 'yours', 'paused']);
    await k.ended(s);
    await k.go('#/new');
    await check('when they end, their lines go', () => k.until(async () => !(await kinds()).some((x) => /reviews|sessions/.test(x)), 'no line', 60_000).then(() => true, async () => json(await kinds())));
    k.errors.splice(0, k.errors.length, ...k.errors.filter((e) => !/404/.test(e)));
  }, { reviews: true });

  cell('a session and a project are deleted: nothing of them is left on the disk, the project\'s files stay', ['session-delete', 'project-delete', 'side-row-buttons'], async (k, check) => {
    const w = win(k);
    const secret = `GIZLIKELIME${Date.now()}`;
    k.script = ({ user, step }) => (/yaz/.test(user) ? [write('src/yeni.js', `export const s = '${secret}';\n`), run(`node -e "console.log('${secret}'.repeat(3))"`)][step] ?? say(`Yazdım ${secret}.`) : say(`Cevap ${secret}.`));
    const id = await k.start(`Şunu yaz: ${secret}`);
    await k.answer('Allow');
    await k.ended(id);
    const b = await k.start(`İkinci oturum ${secret}`);
    await k.ended(b);
    /** the files of Kurultay's folder that hold the word (also in a database) */
    const holds = () => { try { return execFileSync('grep', ['-rlaF', '--exclude-dir=bundled-agents', '--exclude-dir=browser-data', secret, k.home], { encoding: 'utf8' }).split('\n').filter(Boolean).map((f) => f.slice(k.home.length)); } catch { return []; } };
    await check('before: Kurultay\'s folder knows it', () => holds().length > 0);
    await k.go(`#/s/${id}`);
    const bin = row(k, id).getByRole('button', { name: /^Delete session/ });
    await bin.focus();
    await w.keyboard.press('Enter');
    const dlg = w.getByRole('alertdialog', { name: 'Delete the session?' });
    await dlg.waitFor();
    await w.keyboard.press('Escape');
    await check('Esc deletes nothing', async () => { await dlg.waitFor({ state: 'detached' }); return (await row(k, id).count()) === 1; });
    await bin.click();
    await dlg.getByRole('button', { name: 'Delete' }).click();
    await check('the open session is gone: a new one is there', () => w.waitForFunction(() => location.hash === '#/new', null, { timeout: 15_000 }).then(() => true, () => k.hash()));
    await k.until(() => !holds().some((f) => f.includes(id)), 'the files of the session', 15_000).catch(() => undefined);
    await check('what it changed in the project stays', () => (k.fileOf('src/yeni.js') ?? '').includes(secret));
    await k.go(`#/s/${b}`);
    await w.locator('.turn').first().waitFor();
    await check('the other session is whole', async () => (await w.locator('.turn').count()) === 1);
    await k.go('#/projects');
    const before = git(k.project, 'status', '--porcelain');
    await w.getByRole('button', { name: 'Delete project app' }).focus();
    await w.keyboard.press('Enter');
    const pd = w.getByRole('alertdialog', { name: 'Delete the project?' });
    await check('the question says how many sessions go, and that the folder is not touched', async () => { await pd.waitFor(); const t = one(await pd.innerText()); return (/its session/.test(t) && /not touched/.test(t)) || t; });
    await pd.getByRole('button', { name: 'Delete' }).click();
    await check('the project is gone from the list', () => w.getByText('No project yet – + opens a folder.').waitFor({ timeout: 15_000 }).then(() => true, () => k.says()));
    await check('no file of Kurultay holds a word of it any more, not one of the agent either', async () => { for (let i = 0; i < 75; i++) { if (!holds().length) return true; await sleep(200); } return holds().join(', '); });
    await check('no agent of it is left running', async () => { for (let i = 0; i < 50; i++) { if (!programsOf(k).some((p) => /acp|opencode|claude\.exe/i.test(p.cmd) && !/electron/i.test(p.cmd))) return true; await sleep(200); } return programsOf(k).map((p) => p.cmd).join(' ; '); });
    await check('the project\'s own files are as they were', () => git(k.project, 'status', '--porcelain') === before && (k.fileOf('src/yeni.js') ?? '').includes(secret));
    await k.call('projects.add', { path: k.project });
    await check('opened again it is empty', async () => { await k.go('#/projects'); await beat(500); const p = (await k.call('projects.list')).find((x) => x.path === k.project); return p?.sessions.length === 0 || json(p); });
  }, true);

  cell('notices of the system: a question, a permission, done, a model that does not answer, an issue – none while the window is in front', ['shell-notifications', 'shell-links'], async (k, check) => {
    const w = win(k);
    const u = ui(k);
    await k.app.evaluate(({ Notification, BrowserWindow, shell }) => {
      globalThis.__notes = [];
      globalThis.__front = false;
      globalThis.__urls = [];
      Notification.isSupported = () => true;
      Notification.prototype.show = function show() { globalThis.__notes.push({ title: this.title, body: this.body, clicks: this.listenerCount('click') }); };
      BrowserWindow.getAllWindows()[0].isFocused = () => globalThis.__front;
      shell.openExternal = async (x) => void globalThis.__urls.push(x);
    });
    const notes = () => k.app.evaluate(() => globalThis.__notes);
    const note = async (re, n = 1, ms = 20_000) => { let got; for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) { got = (await notes()).filter((x) => re.test(`${x.title} | ${x.body}`)); if (got.length >= n) break; } await beat(300); got = (await notes()).filter((x) => re.test(`${x.title} | ${x.body}`)); return got.length === n || `${got.length} of: ${json(await notes())}`; };
    k.script = ({ user, step }) => (/bildirim/.test(user) ? [askPerson('Hangi yol?', ['Kısa', 'Uzun']), run('node test.js'), write('src/math.js', FIXED)][step] ?? say('Bitti: https://example.com/a?b=1 ve [bağ](http://example.org/x).') : say('Tamam.'));
    const id = await k.start('bildirim denemesi');
    await k.asks().waitFor({ timeout: 60_000 });
    await check('the agent\'s question is told, with the project', () => note(/the agent asks \| app – Hangi yol/));
    await k.answer('Kısa');
    await k.asks().getByRole('button', { name: 'Allow', exact: true }).waitFor({ timeout: 60_000 });
    await check('the permission is told', () => note(/a question \| app – bildirim denemesi/));
    await k.app.evaluate(() => { globalThis.__front = true; });
    const n0 = (await notes()).length;
    await k.answer('Allow');
    await k.ended(id);
    await beat(500);
    await check('the window is in front: nothing is told', async () => (await notes()).length === n0 || json((await notes()).slice(n0)));
    // a link the agent wrote: the system's browser gets it, the window stays
    await w.locator('.answer a', { hasText: 'bağ' }).click();
    await w.locator('.answer a', { hasText: 'example.com' }).first().click();
    await check('links of an answer open outside, the window stays', async () => { const x = await k.app.evaluate(() => globalThis.__urls); return (x.includes('http://example.org/x') && x.some((y) => /example\.com\/a\?b=1/.test(y)) && (await k.hash()) === `#/s/${id}`) || json(x); });
    const refused = await w.evaluate(() => Promise.all(['file:///etc/passwd', 'javascript:alert(1)'].map((x) => window.kurultay.openExternal(x))));
    await check('other addresses are refused', () => refused.every((x) => x === false) || json(refused));
    await k.app.evaluate(() => { globalThis.__front = false; });
    k.script = ({ user, step }) => (/ikinci/.test(user) ? [write('src/iki.js', 'export const i = 2;\n')][step] ?? say('ok') : /NT-1/.test(user) ? [write('src/uc.js', 'export const u = 3;\n')][step] ?? say('ok') : undefined);
    await k.send('ikinci iş');
    await k.ended(id);
    await check('a work that changed files: done', () => note(/the work is done \| app – .*1 file changed/));
    await check('a click on a notice brings its work (somebody hears it)', async () => { const x = await notes(); return x.every((y) => y.clicks > 0) || `listeners of a click: ${x.map((y) => y.clicks).join(', ')}`; });
    k.jira.add('NT-1', 'Bildirim', 'uc.js yaz');
    await u.runIssue('NT-1', { where: 'local', place: 'tree', mode: 'auto' });
    await k.issueIn('NT-1', ['mr', 'done', 'failed', 'yours']);
    if (!plain) await check('the request of an issue is told, with its address', () => note(azure ? /NT-1 \| .*pullrequest\/\d+/i : /NT-1 \| .*merge_requests\/\d+/));
    if (azure) await check('… in the word of Azure DevOps', async () => { const x = (await notes()).find((y) => /NT-1/.test(y.title)); return !/merge request/i.test(x?.body ?? '') || x.body; });
  }, { env: REAL });

  cell('a second real start: one app, its window in front; one without a window starts anew', ['shell-second-start', 'shell-no-window'], async (k, check) => {
    const mains = () => programsOf(k).filter((p) => /electron/.test(p.cmd) && !/--type=/.test(p.cmd) && /user-data-dir|desktop/.test(p.cmd)).map((p) => p.pid);
    await k.app.evaluate(({ BrowserWindow }) => { const x = BrowserWindow.getAllWindows()[0]; globalThis.__calls = []; for (const f of ['focus', 'restore']) { const was = x[f].bind(x); x[f] = () => { globalThis.__calls.push(f); was(); }; } x.minimize(); x.isMinimized = () => !globalThis.__calls.includes('restore'); });
    const r = await startByHand(k);
    await check('the second one ends at once', () => r.code === 0 || String(r.code));
    await check('the window there comes back to the front', async () => { const c = await k.app.evaluate(() => globalThis.__calls); return json(c) === '["restore","focus"]' || json(c); });
    await check('one app runs', () => mains().length === 1 || String(mains().length));
    const was = mains()[0];
    const over = new Promise((x) => k.app.process().once('exit', x));
    await k.app.evaluate(({ app, BrowserWindow }) => { app.removeAllListeners('window-all-closed'); BrowserWindow.getAllWindows()[0].destroy(); });
    await beat(400);
    await startByHand(k);
    await over;
    const now = await k.until(() => mains().find((p) => p !== was), 'the app started anew', 30_000).catch(() => undefined);
    await check('an app without its window: it ends and a new one is there', () => !!now || 'none');
    await beat(3000);
    await check('… and stays', () => mains().length === 1 || String(mains().length));
    for (const p of mains()) process.kill(p, 'SIGTERM');
    for (let i = 0; i < 100 && mains().length; i++) await sleep(150);
    for (const p of programsOf(k)) { try { process.kill(p.pid, 'SIGKILL'); } catch { /* gone */ } }
    k.errors.length = 0;
  }, { env: REAL });

  cell('the core ends again and again: the app says so and ends', ['shell-core-dead'], async (k, check) => {
    const told = join(k.home, 'told.txt');
    await k.app.evaluate(({ dialog }, f) => { const fs = process.getBuiltinModule('node:fs'); dialog.showErrorBox = (a, b) => fs.appendFileSync(f, `${a}\n${b}\n`); }, told);
    const over = new Promise((x) => k.app.process().once('exit', (c) => x(c)));
    let n = 0;
    for (; n < 6; n++) {
      const pid = await k.call('host.info').then((x) => x.pid, () => undefined);
      if (!pid) break;
      await k.app.evaluate((_e, p) => process.kill(p, 'SIGKILL'), pid).catch(() => undefined);
      const again = await Promise.race([over.then(() => false), k.until(async () => { const x = await k.call('host.info').catch(() => undefined); return x && x.pid !== pid; }, 'the core', 20_000).then(() => true, () => false)]);
      if (!again) break;
    }
    const code = await Promise.race([over, sleep(15_000).then(() => 'still running')]);
    await check('three times it is started anew, the fourth ends the app (code 1)', () => (n === 3 && code === 1) || `${n} restarts, ${code}`);
    await check('a box says it, with the version', () => { const t = existsSync(told) ? readFileSync(told, 'utf8') : ''; return (/Kurultay stopped/.test(t) && /three times within a minute/.test(t) && /Kurultay \d/.test(t)) || t || 'nothing said'; });
    await check('nothing is left running', async () => { for (let i = 0; i < 40; i++) { if (!programsOf(k).length) return true; await sleep(200); } return programsOf(k).map((p) => p.cmd).join(' ; '); });
    k.errors.length = 0;
  }, true);

  cell('the start fails (no folder for the data): said in a box, the app ends after it', ['shell-start-error', 'shell-env-switches'], async (k, check) => {
    const file = join(k.home, 'bir-dosya');
    writeFileSync(file, 'x');
    const data = mkdtempSync(join(tmpdir(), 'kit-data-'));
    const r = await startByHand(k, join(file, 'ev'), data, 8000);
    const out = process.env.TESTER_OUT ?? tmpdir();
    screenShot(k, out, `start-fails-${agent}`);
    const windows = programsOf(k).filter((p) => p.cmd.includes(data)).length;
    k.trace.push({ start: r.code, windows });
    // (the box is the system's own: seen on the picture start-fails-<agent>.png)
    await check('it does not end without a word: the app or its box is there', () => r.code === 'still running' || `ended: ${r.code}`);
    try { process.kill(r.c.pid, 'SIGKILL'); } catch { /* gone */ }
  }, true);

  cell('an address of something that is not there any more: said in words, never an empty window', ['shell-bad-address', 'project-missing', 'session-fix-redirect'], async (k, check) => {
    const w = win(k);
    k.script = () => say('Tamam.');
    const id = await k.start('Silinecek oturum');
    await k.ended(id);
    await k.go('#/s/yok-boyle-bir-sey');
    await check('an unknown session: said', () => w.locator('main', { hasText: /no such session/i }).waitFor({ timeout: 8000 }).then(() => true, () => k.says()));
    await k.go(`#/projects/${encodeURIComponent('/yok/burada')}`);
    await check('an unknown project: a screen one can use', async () => { await beat(400); return (await w.getByLabel('Message').count()) === 1 || k.says(); });
    await k.go('#/review/999%21999');
    await check('an unknown request: said', async () => { await beat(2500); const t = one(await w.locator('main').innerText()); return /not (found|there|open)|no such|404|cannot|could not|No .*merge|not set up|unknown/i.test(t) || t.slice(0, 500) || 'empty'; });
    await k.go('#/jira/YOK-1');
    await check('an unknown issue: said', async () => { await beat(2000); const t = one(await w.locator('main').innerText()); return /not|no such|does not exist|404/i.test(t) || t.slice(0, 500) || 'empty'; });
    await k.go('#/boyle/bir/yer');
    await check('an unknown place: a new session', async () => { await beat(300); return (await w.getByLabel('Message').count()) === 1 || k.says(); });
    await k.go(`#/s/${id}`);
    await w.locator('.turn').first().waitFor();
    await k.call('sessions.remove', { id });
    await check('deleted while it is open: said, or another screen', async () => { await beat(1500); const t = one(await w.locator('main').innerText()); return /no such session|deleted|New session/i.test(t) || t.slice(0, 400); });
    // the folder of the project is away for a while (a stick, a share)
    const s = await k.start('Klasör gidince');
    await k.ended(s);
    const away = `${k.project}-gitti`;
    execFileSync('mv', [k.project, away]);
    await w.getByLabel('Message').fill('Orada mısın?');
    await w.keyboard.press('Enter');
    await check('the folder is gone: a message says so in words', async () => { await sleep(4000); const t = `${one(await w.locator('.turns').innerText().catch(() => ''))} ${await w.locator('.toast').innerText().catch(() => '')}`; return /(folder|directory|not there|no longer|gone|not a folder|does not exist)/i.test(t.replace('Klasör gidince', '')) || t.slice(-600); });
    await k.until(async () => !(await k.session(s)).running, 'the end', 30_000).catch(() => undefined);
    await k.go('#/projects');
    await beat(800);
    await check('its project is still listed, or the window says why it is not', async () => { const t = one(await w.locator('.side').innerText()); return /\bapp\b/.test(t) || t.slice(0, 300); });
    execFileSync('mv', [away, k.project]);
    await k.go('#/new');
    await k.call('projects.list');
    await w.reload();
    await w.locator('.side').waitFor();
    await check('back again: listed with its session', () => row(k, s).first().waitFor({ timeout: 10_000 }).then(() => true, () => k.says()));
    k.errors.splice(0, k.errors.length, ...k.errors.filter((e) => !/404/.test(e)));
  }, true);

  cell('sixteen projects and thirty works: none is out of reach without a word', ['project-more-than-fifteen', 'side-done-more', 'side-search', 'project-open', 'side-projects-tree'], async (k, check) => {
    const w = win(k);
    k.script = ({ user }) => say(`Cevap: ${user.slice(-12)}`);
    const first = await k.start('En eski projedeki iş');
    await k.ended(first);
    const dirs = [];
    const root = mkdtempSync(join(tmpdir(), 'kit-many-'));
    for (let i = 1; i <= 15; i++) { const d = join(root, `${i}`, i === 15 ? 'app' : `proje-${i}`); mkdirSync(d, { recursive: true }); writeFileSync(join(d, 'a.txt'), `${i}\n`); dirs.push(d); }
    for (const d of dirs.slice(0, 14)) await k.call('projects.add', { path: d });
    await k.app.evaluate((_e, d) => { globalThis.__kurultayPick = d; }, dirs[14]);
    await k.go('#/projects');
    await w.getByRole('button', { name: 'Open a folder' }).click();
    await w.waitForFunction(() => location.hash.startsWith('#/new/'));
    await beat(800);
    await k.go('#/projects');
    const listed = await w.locator('.proj').evaluateAll((e) => e.map((x) => x.title));
    await check('the 16th project is opened: the oldest stays listed, or the window says that it went', async () => listed.includes(k.project) || /15|oldest|no longer/i.test(await w.locator('.toast').innerText().catch(() => '')) || `${listed.length} listed, the first one is gone without a word`);
    await k.go('#/new');
    await check('… and its work is still found (Home)', async () => (await row(k, first).count()) === 1 || `no row: ${one(await w.locator('.side').innerText()).slice(0, 300)}`);
    // two folders with the same name: each its own sessions
    const b = await k.call('sessions.start', { project: dirs[14], text: 'İkinci app klasörü', model: '', agent });
    await k.until(async () => !(await k.session(b.id)).running, 'the turn');
    await k.call('projects.add', { path: k.project });
    await k.go('#/projects');
    await beat(800);
    await check('opened again, its sessions are back; the other folder of the same name has its own', async () => { const p = await k.call('projects.list'); const a = p.find((x) => x.path === k.project)?.sessions.map((x) => x.id); const c = p.find((x) => x.path === dirs[14])?.sessions.map((x) => x.id); return (json(a) === json([first]) && json(c) === json([b.id])) || json([a, c]); });
    await k.go(`#/s/${first}`);
    await k.send('Hâlâ orada mısın?');
    await k.ended(first);
    await check('the conversation of the first goes on', () => { const a = k.asked.at(-1); return /En eski projedeki/.test(a.all) && !/İkinci app/.test(a.all) || a.all.slice(0, 300); });
    // many works: Done shows 20, and the rest on a press
    await k.app.close();
    for (let i = 0; i < 30; i++) oldSession(k, `eski-${i}`, { title: `Eski iş ${i}${i === 29 ? ' ÇİĞDEM Işık' : ''}`, updatedAt: `2026-11-${String(1 + (i % 28)).padStart(2, '0')}T10:00:00.000Z` });
    await k.open();
    const more = w.locator('[data-group="done"] .wmore');
    await check('Done: 20 and a button for the rest', async () => { await more.waitFor({ timeout: 10_000 }); const n = await w.locator('[data-group="done"] .wk').count(); const all = Number(await w.locator('[data-group="done"] .wcount').first().innerText()); return (n === 20 && (await more.innerText()) === `${all - 20} more`) || `${n} shown, ${await more.innerText()}, ${all} in all`; });
    await more.click();
    await check('all after the press', async () => { const n = await w.locator('[data-group="done"] .wk').count(); return n >= 31 || String(n); });
    await w.getByRole('button', { name: 'Search the work' }).click();
    const box = w.getByLabel('Search the work').last();
    for (const q of ['çiğdem ışık', 'ÇİĞDEM IŞIK', 'çiğdem', 'eski iş 29 app']) {
      await box.fill(q);
      await check(`the search finds it by "${q}"`, async () => { const t = await w.locator('.wk').evaluateAll((e) => e.map((x) => x.dataset.row)); return json(t) === '["eski-29"]' || `${t.length}: ${t.slice(0, 3)}`; });
    }
    await box.fill('böyle bir şey yok');
    await check('nothing found is said', async () => (await w.getByText('Nothing matches.').count()) === 1);
    await w.keyboard.press('Escape');
    await check('Esc closes it', async () => (await w.locator('.sfind').count()) === 0);
  }, true);

  cell('the update is put in place while a work runs: asked, then the new one starts, the work can go on', ['update-restart', 'update-bar', 'update-later', 'side-strip'], async (k, check) => {
    const w = win(k);
    const exeDir = mkdtempSync(join(tmpdir(), 'kit-exe-'));
    const exe = join(exeDir, 'Kurultay.exe');
    const started = join(exeDir, 'started.txt');
    const fresh = Buffer.from(`#!/bin/sh\necho "$@" >> '${started}'\n`);
    const s = createServer((req, res) => (req.url.endsWith('.json') ? res.writeHead(200, { 'content-type': 'application/json' }).end(json({ version: '99.0.0', exe: 'Kurultay.exe', sha256: createHash('sha256').update(fresh).digest('hex'), size: fresh.length, notes: '- **Yeni** sürüm\n- ikinci satır' })) : res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(fresh)));
    await new Promise((r) => s.listen(0, '127.0.0.1', r));
    try {
      await k.app.close();
      writeFileSync(exe, 'MZ old');
      const cfg = JSON.parse(readFileSync(join(k.home, 'settings.json'), 'utf8'));
      cfg.update = { ...cfg.update, url: `http://127.0.0.1:${s.address().port}/download/attachments/1/Kurultay.json` };
      writeFileSync(join(k.home, 'settings.json'), json(cfg));
      process.env.PORTABLE_EXECUTABLE_FILE = exe;
      await k.open();
      delete process.env.PORTABLE_EXECUTABLE_FILE;
      const bar = w.locator('.updatebar');
      await check('the bar says that it is ready, with the first line of its notes', async () => { await bar.waitFor({ timeout: 20_000 }); const t = one(await bar.innerText()); return /Kurultay 99\.0\.0 is ready Yeni sürüm/.test(t) || t; });
      await w.getByRole('button', { name: 'Hide the sidebar' }).click();
      await beat(400);
      const over = (how) => check(`the bar covers nothing one wants to press (${how})`, async () => { const r = await w.evaluate(() => { const b = document.querySelector('.updatebar').getBoundingClientRect(); return [...document.querySelectorAll('main button, main textarea, main select, .side button, .side a')].filter((e) => { const x = e.getBoundingClientRect(); return x.width && x.left < b.right && x.right > b.left && x.top < b.bottom && x.bottom > b.top; }).map((e) => e.getAttribute('aria-label') || e.textContent.slice(0, 30)); }); return !r.length || r.join(', '); });
      await over('side bar folded');
      await w.getByRole('button', { name: 'Show the sidebar' }).click();
      await beat(400);
      await over('side bar open');
      const g = gate();
      k.script = ({ user, step }) => (/uzun/.test(user) ? [read('src/math.js')][step] ?? { ...say('bitti'), after: g.p } : say('Kaldığım yerden.'));
      const id = await k.start('uzun iş');
      await k.until(() => k.asked.some((a) => /uzun/.test(a.user) && a.step === 1), 'the work');
      await k.app.evaluate(({ dialog }) => { globalThis.__asked = []; dialog.showMessageBox = async (_w, o) => { globalThis.__asked.push(o); return { response: globalThis.__asked.length === 1 ? 0 : 1 }; }; });
      await bar.getByRole('button', { name: 'Restart now' }).click();
      await check('a work runs: it is asked first, Cancel restarts nothing and is said', async () => { await k.toast(/The restart was cancelled/, 8000); const a = await k.app.evaluate(() => globalThis.__asked); return (a.length === 1 && /A task is running/.test(a[0].message) && (await k.session(id)).running) || json(a); });
      const end = new Promise((r) => k.app.process().once('exit', r));
      await w.locator('.updatebar').getByRole('button', { name: 'Restart now' }).click();
      const code = await Promise.race([end, sleep(30_000).then(() => 'still running')]);
      await check('Restart: the app ends', () => code === 0 || String(code));
      await check('the new one is in its place and was started, told that it follows an update', async () => { for (let i = 0; i < 30 && !existsSync(started); i++) await sleep(100); return (readFileSync(exe).equals(fresh) && existsSync(started) && /--kurultay-updated/.test(readFileSync(started, 'utf8'))) || `${readFileSync(exe, 'utf8').slice(0, 20)} ${existsSync(started)}`; });
      await check('nothing of the old one is left', async () => { for (let i = 0; i < 40; i++) { if (!programsOf(k).length) return true; await sleep(200); } return programsOf(k).map((p) => p.cmd).join(' ; '); });
      g.open();
      await k.open();
      await k.go(`#/s/${id}`);
      await w.locator('.turn').first().waitFor();
      await k.send('Devam et.');
      await k.ended(id);
      await check('the work can go on in the same conversation', () => { const a = k.asked.at(-1); return (/uzun iş/.test(a.all) && /Devam et/.test(a.user)) || a.all.slice(0, 300); });
    } finally { s.close(); }
  }, { env: REAL });

  cell('the switches of the environment: the core in this process, Node\'s network, no checks at the start – and the tokens from the environment', ['shell-env-switches', 'git-token-from-environment', 'shell-first-agent-start', 'shell-network', 'shell-start-again'], async (k, check) => {
    const w = win(k);
    // (no token typed in: the one of the environment)
    const a = k.access();
    await k.call('settings.save', { access: { ...a, gitlab: { url: azure ? '' : 'http://127.0.0.1:9', token: '' }, azure: { url: azure ? 'http://127.0.0.1:9/tfs/Ekip' : '', token: '' } } });
    await check('the core is in the main process, over Node\'s network', async () => { const i = await k.call('host.info'); return (i.process === 'main' && /node/i.test(i.network)) || json(i); });
    await check('nothing was tested at the start: no light is lit', async () => { const s = await k.call('status.get'); return s.models.every((m) => m.ok === undefined) || json(s.models.map((m) => [m.name, m.ok])); });
    k.script = ({ user, step }) => (/ilk/.test(user) ? [write('src/math.js', FIXED)][step] ?? say('Düzelttim.') : undefined);
    const id = await k.start('ilk iş');
    await k.ended(id);
    await check('the first message works although the models were never tested', async () => { const s = await k.session(id); return (s.status === 'done' && k.fileOf('src/math.js') === FIXED) || json(s.turns.at(-1).result); });
    await k.go('#/settings/git');
    const other = azure ? 'GitLab' : 'Azure DevOps';
    await check('Settings › Git says that the token comes from the environment, and the other server is closed', async () => { await beat(800); const t = one(await w.locator('main').innerText()); return new RegExp(`its token comes from ${azure ? 'AZURE_TOKEN' : 'GITLAB_TOKEN'}`).test(t) && t.includes(`${other} cannot be set up`) || t.slice(0, 700); });
    await check('the token is in no file and not on the screen', () => { let f = ''; try { f = execFileSync('grep', ['-rlaF', '--exclude-dir=bundled-agents', '--exclude-dir=browser-data', k.envToken ?? 'env-token-1234', k.home], { encoding: 'utf8' }).trim(); } catch { /* none */ } return !f || f; });
    await k.again();
    await check('started again: Home with the work of before', () => row(k, id).first().waitFor({ timeout: 15_000 }).then(async () => (await k.hash()) === '#/new' || k.hash(), () => k.says()));
  }, { env: { KURULTAY_IN_PROCESS: '1', KURULTAY_NODE_FETCH: '1', KURULTAY_NO_STARTUP_CHECKS: '1', ...(azure ? { AZURE_TOKEN: 'env-token-1234' } : { GITLAB_TOKEN: 'env-token-1234' }) } });

  cell('an agent taken off the disk (an antivirus): unpacked again, or said why – the next message works', ['shell-first-agent-start'], async (k, check) => {
    const w = win(k);
    k.script = () => say('Tamam.');
    const a = await k.start('Birinci');
    await k.ended(a);
    await k.app.close();
    rmSync(join(k.home, 'bundled-agents'), { recursive: true, force: true });
    await k.open();
    await k.go(`#/s/${a}`);
    await w.locator('.turn').first().waitFor();
    await k.send('İkinci');
    await k.ended(a);
    await check('the next message is answered', async () => { const s = await k.session(a); return (s.turns.length === 2 && s.turns[1].answer === 'Tamam.') || json(s.turns.at(-1).result); });
    await check('no folder half unpacked is left', () => { const d = join(k.home, 'bundled-agents'); const x = existsSync(d) ? readdirSync(d).filter((n) => /part|tmp|\.new/i.test(n)) : []; return !x.length || x.join(', '); });
  }, true);

  if (!plain) cell('a finished issue: its number on Home, and everywhere the word of the server in use', ['side-row-jira', 'side-jira-panel', 'log-step-link', 'queue-page-rows', 'side-service-marks'], async (k, check) => {
    const w = win(k);
    k.script = ({ user, step }) => (/WD-1/.test(user) ? [write('src/wd.js', 'export const w = 1;\n'), run('echo bak: https://example.com/derleme/17?x=1')][step] ?? say('Oldu.') : undefined);
    k.jira.add('WD-1', 'Kelimeler', 'wd.js yaz');
    await k.call('jira.list', { refresh: true });
    await k.call('jira.queue.add', { key: 'WD-1', title: 'Kelimeler', source: { kind: 'local', dir: k.project, place: 'tree' }, mode: 'auto' });
    const r = await k.issueIn('WD-1', ['mr', 'failed', 'yours', 'paused', 'done']);
    await check('the issue is at its request', () => (r.state === 'mr' && !!r.mr) || `${r.state}: ${r.detail}`);
    const wrong = azure ? /merge request|\bMR\b/i : /pull request|\bPR\b/i;
    const words = async (sel) => (await w.locator(sel).first().innerText()).split('\n').map((x) => x.trim()).filter((x) => wrong.test(x)).join(' ; ');
    await k.go('#/new');
    const n = /(\d+)\/?$/.exec(r.mr ?? '')?.[1];
    await check('its row on Home has the number of the request', async () => { await row(k, 'WD-1').waitFor({ timeout: 10_000 }); const t = one(await row(k, 'WD-1').locator('.wtag').innerText()); return t === `!${n}` || `"${t}", not !${n}`; });
    await k.go('#/jira');
    await beat(600);
    await check('the Jira list and its panel use the word of the server', async () => { const x = await words('body'); return !x || x; });
    await k.go('#/jira/WD-1');
    await w.locator('main aside.details [data-issue-part="actions"]').waitFor();
    await beat(800);
    await check('the page of the issue uses the word of the server', async () => { const x = await words('main'); return !x || x; });
    const links = w.locator('main .open-link');
    if (!(await links.count())) for (const b of await w.locator('main .wlhead, main [aria-label="The steps"], main .flowhead').all()) await b.click().catch(() => undefined);
    await w.locator('main').getByRole('button', { name: 'Open', exact: true }).last().click().catch(() => undefined);
    await w.locator('.open-link').first().waitFor({ timeout: 5000 }).catch(() => undefined);
    await check('a step that opened the request has a button with its address, in the right word', async () => { const b = await w.locator('.open-link').evaluateAll((e) => e.map((x) => [x.textContent, x.title])); const m = b.find((x) => x[1] === r.mr); return m?.[0] === (azure ? 'Open pull request' : 'Open merge request') || json(b); });
    await w.keyboard.press('Escape');
    await k.go('#/queue');
    await beat(500);
    await check('the Queue screen: a done row with its button, in the right word', async () => { const b = w.locator('main .qact button').first(); await b.waitFor({ timeout: 5000 }); const t = await b.innerText(); if (t !== (azure ? 'Open pull request' : 'Open merge request')) return t; await b.click(); const o = await k.app.evaluate(() => globalThis.__kurultayOpened); return o.includes(r.mr) || json(o); });
    await check('the lead of the Queue screen uses the word of the server', async () => { const x = await words('main .lead'); return !x || x.slice(0, 200); });
    await check('the mark at the foot is the server\'s logo, green', async () => { await k.call(azure ? 'test.azure' : 'test.gitlab'); return w.waitForFunction((x) => document.querySelector(`[data-service="${x}"]`)?.dataset.state === 'on', azure ? 'azure' : 'gitlab', { timeout: 8000 }).then(() => true, () => w.locator('.foot').innerHTML().then((x) => x.slice(0, 400))); });
    await check('the mark of Jira is green', async () => { await k.call('test.jira'); return w.waitForFunction(() => document.querySelector('[data-service="jira"]')?.dataset.state === 'on', null, { timeout: 8000 }).then(() => true, () => 'not on'); });
  });

  cell('the keys: one Esc closes one thing, what is typed stays; no key reloads or closes the window', ['shell-esc-order', 'shell-clipboard-keys', 'shell-keyboard-only', 'session-diff-comments-clear', 'bug-draft'], async (k, check) => {
    const w = win(k);
    const g = gate();
    k.script = ({ user, step }) => (/yaz/.test(user) ? [write('src/math.js', FIXED)][step] ?? say('Yazdım. Bu cevabın **ilk** satırı.') : /yavaş/.test(user) ? { ...say('kelime '.repeat(400)), chunkMs: 25 } : say('Tamam.'));
    void g;
    git(k.project, 'checkout', '-q', '-f', 'main');
    const id = await k.start('Bir şey yaz');
    await k.ended(id);
    const at = () => w.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName);
    const model = w.getByRole('button', { name: 'Model', exact: true });
    await model.focus();
    await w.keyboard.press('Enter');
    const pick = w.getByRole('dialog', { name: 'Choose the model' });
    await pick.waitFor();
    await check('Esc closes the window "Choose the model"', async () => { await w.keyboard.press('Escape'); await sleep(200); const x = await pick.count(); if (x) await pick.getByRole('button', { name: 'Close' }).click(); return x === 0 || 'it stays open'; });
    await w.getByLabel('Message').fill('yarım yazı');
    await w.locator('.turn').last().getByRole('button', { name: 'View diff' }).focus();
    await w.keyboard.press('Enter');
    const diff = w.getByRole('dialog', { name: 'Changes' });
    await diff.waitFor();
    for (const n of [1, 2]) { await diff.locator(`[data-line="src/math.js:new:${n}"]`).hover(); await diff.getByRole('button', { name: `Comment on line ${n} of src/math.js` }).click(); await w.keyboard.type(`not ${n}`); await w.keyboard.press('Enter'); await diff.locator(`[data-comment="src/math.js:new:${n}"]`).waitFor({ timeout: 5000 }); }
    await diff.locator('[data-line="src/math.js:old:2"]').hover();
    await diff.getByRole('button', { name: 'Comment on removed line 2 of src/math.js' }).click();
    await w.keyboard.type('yazılıyor');
    await w.keyboard.press('Escape');
    await check('the first Esc closes the comment that is written, not the window', async () => (await diff.count()) === 1 && (await diff.locator('textarea').count()) === 0);
    await check('the comments are counted at Send', async () => /Send 2 comments to the agent/.test(await diff.locator('footer').innerText()) || diff.locator('footer').innerText());
    await diff.getByRole('button', { name: 'Clear comments' }).click();
    await check('"Clear comments" takes all of them, without a question', async () => { await diff.locator('[data-comment]').first().waitFor({ state: 'detached', timeout: 5000 }).catch(() => undefined); return (await diff.locator('[data-comment]').count()) === 0 && !((await k.session(id)).diffComments ?? []).length || diff.locator('footer').innerText(); });
    await w.keyboard.press('Escape');
    await check('the second Esc closes the window, the focus is on its button again', async () => { await diff.waitFor({ state: 'detached', timeout: 3000 }); const x = await w.evaluate(() => document.activeElement?.textContent); return x === 'View diff' || x; });
    await check('what was typed in the message box stayed', async () => (await w.getByLabel('Message').inputValue()) === 'yarım yazı');
    // the bug window: Esc keeps what was written
    await w.getByRole('button', { name: 'Report a bug' }).click();
    await w.getByLabel('Bug title').fill('Başlık duruyor');
    await w.keyboard.press('Escape');
    await w.getByRole('button', { name: 'Report a bug' }).click();
    await check('Esc on the bug window loses nothing', async () => { const v = await w.getByLabel('Bug title').inputValue(); await w.keyboard.press('Escape'); return v === 'Başlık duruyor' || v; });
    // the keys of a browser
    await w.evaluate(() => { window.__same = true; });
    for (const key of ['F5', 'Control+r', 'Control+w', 'Control+Shift+r', 'Alt+ArrowLeft', 'Control+p', 'F11']) await w.keyboard.press(key);
    await beat(600);
    await check('F5, Ctrl+R, Ctrl+W, Alt+Left: the window stays as it is', async () => { const x = await w.evaluate(() => [window.__same, location.hash]).catch((e) => e.message); return json(x) === json([true, `#/s/${id}`]) || json(x); });
    const box = w.getByLabel('Message');
    await box.focus();
    await w.keyboard.press('Control+a');
    await check('Ctrl+A in the box takes only the box', async () => (await w.evaluate(() => window.getSelection().toString())).trim() === 'yarım yazı' || w.evaluate(() => window.getSelection().toString().slice(0, 200)));
    await w.keyboard.press('Control+x');
    await w.keyboard.press('Control+z');
    await check('cut and undone', async () => (await box.inputValue()) === 'yarım yazı' || box.inputValue());
    await box.fill('');
    await w.locator('.turn .answer').first().click({ button: 'right' });
    await check('the right button opens no menu of its own', async () => (await w.locator('.popmenu, [role=menu]').count()) === 0);
    // what is selected in an answer stays while the next one is written
    await k.send('yavaş anlat');
    await w.locator('.turn').nth(1).getByText(/kelime kelime/).first().waitFor({ timeout: 30_000 });
    await w.evaluate(() => { const r = document.createRange(); r.selectNodeContents(document.querySelector('.turn .answer')); const s = window.getSelection(); s.removeAllRanges(); s.addRange(r); });
    await beat(1500);
    await check('text selected in an answer stays selected while the agent writes', async () => { const t = await w.evaluate(() => window.getSelection().toString()); return /Bu cevabın ilk satırı/.test(t) || `"${t}"`; });
    await w.keyboard.press('Control+c');
    await check('… and is copied as it is seen', async () => { const t = await k.app.evaluate(({ clipboard }) => clipboard.readText()); return /Bu cevabın ilk satırı/.test(t) || `"${t}"`; });
    await w.locator('.activity [data-stop]').focus();
    await beat(1200);
    await check('the focus stays on Stop while the screen is drawn again', async () => (await w.evaluate(() => document.activeElement?.hasAttribute('data-stop'))) || at());
    await w.keyboard.press('Enter');
    await k.ended(id);
    // a permission answered by the keyboard alone
    k.script = ({ user, step }) => (/izin/.test(user) ? [run('node test.js')][step] ?? say('ok') : undefined);
    await box.focus();
    await w.keyboard.type('izin iste');
    await w.keyboard.press('Enter');
    await k.asks().waitFor({ timeout: 60_000 });
    let found = false;
    for (let i = 0; i < 60 && !found; i++) { await w.keyboard.press('Shift+Tab'); found = await w.evaluate(() => document.activeElement?.closest('[aria-label="The agent asks"]') && /^Allow$/.test(document.activeElement.textContent.trim())); }
    await check('Tab reaches the answers of the agent\'s question', () => !!found || at());
    await check('… and it can be seen that it has the focus', () => w.evaluate(() => { const c = getComputedStyle(document.activeElement); return c.outlineStyle !== 'none' || c.boxShadow !== 'none' || `${c.outlineStyle} ${c.boxShadow}`; }));
    await w.keyboard.press('Enter');
    await k.ended(id);
    await check('Enter on it allows the command', () => /ok/.test(k.asked.at(-1).last ?? '') || k.asked.at(-1).last);
  }, true);


  cell('the look is kept over a real restart; the app\'s own lists and questions by every key and way out', ['look-theme', 'look-text-size', 'side-fold', 'side-details-bar', 'side-terminal', 'side-brand', 'side-places', 'shell-select-list', 'shell-ask-dialog', 'shell-window-frame', 'shell-toast', 'diff-text-size', 'diff-window-size', 'diff-list-width', 'project-page', 'side-new-session', 'side-times', 'shell-box-height', 'side-models'], async (k, check) => {
    const w = win(k);
    k.script = ({ user, step }) => (/yaz/.test(user) ? [write('src/math.js', FIXED)][step] ?? say('Yazdım.') : undefined);
    const id = await k.start('Bir şey yaz');
    await k.ended(id);
    // the look
    await k.go('#/settings/editor');
    await w.getByRole('radiogroup', { name: 'Theme' }).getByRole('radio', { name: /Light/ }).click();
    await w.getByRole('radiogroup', { name: 'Text size' }).getByRole('radio', { name: '125 %' }).click();
    await w.getByRole('radiogroup', { name: 'Send with' }).getByRole('radio', { name: 'Ctrl+Enter' }).click();
    await beat(600);
    await k.go(`#/s/${id}`);
    await w.locator('.turn').first().waitFor();
    await w.locator('.turn').last().getByRole('button', { name: 'View diff' }).click();
    const diff = w.getByRole('dialog', { name: 'Changes' });
    await diff.waitFor();
    const bigger = diff.getByRole('group', { name: 'Text size' }).getByRole('button').last();
    await bigger.click();
    const size = () => diff.locator('[data-line]').first().evaluate((e) => getComputedStyle(e).fontSize);
    const textAt = await size();
    const b = await diff.boundingBox();
    await w.mouse.move(b.x + b.width - 1, b.y + b.height - 1);
    await w.mouse.down();
    await w.mouse.move(b.x + b.width - 120, b.y + b.height - 90, { steps: 5 });
    await w.mouse.up();
    const box = await diff.boundingBox();
    await beat(500);
    await w.keyboard.press('Escape');
    await w.getByRole('button', { name: 'Hide the sidebar' }).click();
    await k.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setMinimumSize(300, 300)).catch(() => undefined);
    await beat(500);
    await k.again();
    const ground = () => w.evaluate(() => getComputedStyle(document.body).backgroundColor.match(/\d+/g).slice(0, 3).map(Number));
    await check('the light theme is there after a restart', async () => { const c = await ground(); return Math.min(...c) > 200 || json(c); });
    await check('the folded side bar too', async () => (await w.getByRole('button', { name: 'Show the sidebar' }).count()) === 1);
    await w.getByRole('button', { name: 'Show the sidebar' }).click();
    await k.go(`#/s/${id}`);
    await w.locator('.turn').first().waitFor();
    await check('the larger text too', () => w.evaluate(() => { const v = getComputedStyle(document.documentElement).getPropertyValue('--work-scale') || document.documentElement.getAttribute('style') || ''; return /1\.25|125/.test(v) || v || 'nothing says 125 %'; }));
    await w.getByLabel('Message').fill('bir');
    await w.keyboard.press('Enter');
    await check('Enter makes a new line as it was set', async () => (await w.getByLabel('Message').inputValue()) === 'bir\n' || w.getByLabel('Message').inputValue());
    const high = async () => (await w.getByLabel('Message').boundingBox()).height;
    const one1 = await high();
    await w.getByLabel('Message').fill('a\n'.repeat(8));
    const eight = await high();
    await w.getByLabel('Message').fill('a\n'.repeat(200));
    await check('the box is as tall as its text, and no taller than the window leaves', async () => { const many = await high(); return (eight > one1 + 60 && many < 700 && (await w.getByRole('button', { name: 'Send' }).isVisible())) || json([one1, eight, many]); });
    await w.getByLabel('Message').fill('');
    await w.locator('.turn').last().getByRole('button', { name: 'View diff' }).click();
    await diff.waitFor();
    await check('the window of changes has the size it was given, and its text too', async () => { const n = await diff.boundingBox(); return (Math.abs(n.width - box.width) < 3 && Math.abs(n.height - box.height) < 3 && (await size()) === textAt) || json([n, box, await size(), textAt]); });
    await w.keyboard.press('Escape');
    // groups fold, and stay folded over a restart
    await k.go('#/new');
    const fold = w.locator('.side [data-fold]').first();
    const key = await fold.getAttribute('data-fold');
    await fold.click();
    await beat(500);
    await k.again();
    await k.go('#/new');
    await check('a folded group stays folded over a restart', () => w.waitForFunction((x) => [...document.querySelectorAll('.side [data-fold]')].find((e) => e.dataset.fold === x)?.getAttribute('aria-expanded') === 'false', key, { timeout: 8000 }).then(() => true, () => `${key} is open`));
    await w.locator('.side [data-fold]').first().click();
    // the seven places and the name on top
    for (const [hash, re] of [['#/new', /./], ['#/projects', /./], ['#/jira', /./], ['#/queue', /./], ['#/review', /./], ['#/skills', /./], ['#/ask', /./]]) {
      const a = w.locator(`.side a[href="${hash}"], .rail a[href="${hash}"]`).first();
      if (!(await a.count())) { await check(`the side bar leads to ${hash}`, () => 'no link'); continue; }
      await a.click();
      await check(`the side bar leads to ${hash}`, async () => { await w.waitForFunction((x) => location.hash.startsWith(x), hash, { timeout: 4000 }); return re.test(await w.locator('main').innerText()); });
    }
    // the command window: of the open project
    await k.go(`#/p/${encodeURIComponent(k.project)}`);
    await beat(500);
    await check('the page of the project lists its session', async () => { const t = await w.locator('main').innerText(); return /Bir şey yaz/.test(t) || t.slice(0, 400); });
    await w.getByRole('button', { name: 'Open a command window' }).click();
    await check('a command window opens in the folder of the open project, and it is said', async () => { await k.toast(/A command window opened in/, 8000); const o = await k.app.evaluate(() => globalThis.__kurultayOpened); return o.includes(`terminal:${k.project}`) || json(o); });
    // the app's own list: F4, a letter, Home/End, near the bottom of the window it opens upwards
    await k.go(`#/new/${encodeURIComponent(k.project)}`);
    const sel = w.getByLabel('Agent', { exact: true });
    await sel.waitFor();
    const was = await sel.inputValue();
    await sel.focus();
    await w.keyboard.press('F4');
    const pop = w.getByRole('listbox', { name: 'Agent' });
    await pop.waitFor({ timeout: 4000 });
    await check('the list lies whole inside the window', async () => { const r = await pop.boundingBox(); return (r.y >= 0 && r.y + r.height <= 900 && r.x + r.width <= 1440) || json(r); });
    await w.keyboard.press('q');
    await check('a letter goes to the name that begins with it', async () => /Qwen/.test(await pop.locator('.selopt.act').innerText()) || pop.locator('.selopt.act').innerText());
    await w.keyboard.press('End');
    await w.keyboard.press('Home');
    await w.keyboard.press('Escape');
    await check('Esc leaves what was chosen', async () => (await sel.inputValue()) === was);
    await w.setViewportSize({ width: 1440, height: 420 });
    await sel.click();
    await check('in a low window it opens where there is room', async () => { const r = await pop.boundingBox(); const at = await sel.boundingBox(); return (r.y >= 0 && r.y + r.height <= 420 && (r.y + r.height <= at.y + 1 || r.y >= at.y + at.height - 1)) || json([r, at]); });
    await w.keyboard.press('Escape');
    await w.setViewportSize({ width: 1440, height: 900 });
    // a question in the app's own look: Cancel, Esc, a click beside it – nothing is deleted
    const r = row(k, id);
    const ask = async () => { await r.hover(); await r.locator('xpath=..').getByRole('button', { name: /^Delete/ }).first().click(); const d = w.getByRole('alertdialog'); await d.waitFor({ timeout: 4000 }); return d; };
    for (const [name, out] of [['Cancel', (d) => d.getByRole('button', { name: 'Cancel' }).click()], ['Esc', () => w.keyboard.press('Escape')], ['a click beside it', () => w.mouse.click(1400, 20)]]) {
      const d = await ask();
      await out(d);
      await check(`${name} closes the question and deletes nothing`, async () => { await d.waitFor({ state: 'detached', timeout: 3000 }); return !!(await k.session(id)) && existsSync(join(k.home, 'sessions', `${id}.json`)); });
    }
    // the window made larger and smaller by the system
    await k.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(940, 620));
    await beat(600);
    await k.go(`#/s/${id}`);
    await w.locator('.turn').first().waitFor();
    await check('in a small window nothing is cut off at the side', async () => { const x = await w.evaluate(() => [document.documentElement.scrollWidth, innerWidth]); return x[0] <= x[1] || json(x); });
    await k.shot(`small-window-${agent}`);
  }, true);


  return list;
}
