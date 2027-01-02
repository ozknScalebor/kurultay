// Local reviews (Review › Local): what is not committed, or a branch against another one – reviewed by the agent of the
// run, its findings applied, fixed by the agent, skipped; committed and pushed, the review goes. Each cell has a project
// of its own, in one window.
import { Buffer } from 'node:buffer';
import { execFile, execFileSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { crc32, deflateSync } from 'node:zlib';
import { call, finding, gate, git, NAMES, read, run, say, write } from './kit.mjs';
import { ui } from './ui.mjs';

const GOOD = '  return urunler.reduce((t, u) => t + u.fiyat * u.adet, 0);';
const BAD = '  return urunler.reduce((t, u) => t + u.fiyat - u.adet, 0);';
const SEPET = `// sepet: { ad, fiyat, adet }\nexport function toplam(urunler) {\n${GOOD}\n}\n\nexport function adetler(urunler) {\n  return urunler.reduce((t, u) => t + u.adet, 0);\n}\n`;
const KDV = '// yüzde: 20, %20 demek\nexport const kdvli = (tutar, yuzde) => tutar * (1 + yuzde / 100);\n';
const BASE = {
  'README.md': '# sepet\n\nSepet hesapları.\n',
  '.gitignore': 'gizli/\n',
  'src/sepet.js': SEPET,
  'src/kdv.js': KDV,
  'src/eski.js': '// eski hesap\nexport const eski = 1;\n',
  'src/ad.js': "// ürünün adı\nexport const ad = (u) => u.ad;\nexport const kisa = (u) => u.ad.slice(0, 10);\nexport const buyuk = (u) => u.ad.toUpperCase();\n",
  'test.js': "import assert from 'node:assert';\nimport { toplam } from './src/sepet.js';\nassert.strictEqual(toplam([{ fiyat: 2, adet: 3 }]), 6);\nconsole.log('ok');\n",
  'package.json': '{"name":"sepet","type":"module","scripts":{"test":"node test.js"}}\n',
};
const WRONG = SEPET.replace(GOOD, BAD);
const WRONG2 = WRONG.replace('u.adet, 0);\n}\n\nexport function adetler(urunler) {\n  return urunler.reduce((t, u) => t + u.adet, 0);', 'u.adet, 0);\n}\n\nexport function adetler(urunler) {\n  return urunler.length;');
const WRONG_KDV = KDV.replace('(1 + yuzde / 100)', '(1 + yuzde)');

export const setup = { files: BASE };

/** the reviewer: its steps one after another, then its closing word; the second look finds them all right (the kit says it) */
const reviewer = (steps, word = 'Değişiklik incelendi.') => ({ user, step }) => (/You review a change in a project/.test(user) ? steps[step] ?? say(word) : undefined);
const f1 = finding('src/sepet.js', 3, 'major', 'Adet çıkarılıyor; fiyat ile **çarpılmalı**.', GOOD);

/** a project of the cell's own: cloned from the server, on a branch, its change written into the folder */
let nth = 0;
async function project(k, { branch = `feature/is-${++nth}`, change = {}, name = `sepet-${nth}`, commits = [], add = true } = {}) {
  const dir = join(mkdtempSync(join(tmpdir(), 'loc-')), name);
  const auth = k.host.token && k.host.repoUrl.startsWith('http') ? ['-c', `http.extraHeader=Authorization: Basic ${Buffer.from(`me:${k.host.token}`).toString('base64')}`] : [];
  await promisify(execFile)('git', [...auth, 'clone', '-q', k.host.repoUrl, dir], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  git(dir, 'config', 'user.name', 'Deniz Test');
  git(dir, 'config', 'user.email', 'deniz@corp.local');
  if (branch) git(dir, 'checkout', '-q', '-b', branch);
  for (const [files, message] of commits) {
    put(dir, files);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', message);
  }
  put(dir, change);
  if (add) await k.call('projects.add', { path: dir });
  return { dir, branch, name };
}
function put(dir, files) {
  for (const [p, c] of Object.entries(files)) {
    if (c === null) { rmSync(join(dir, p), { force: true }); continue; }
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), c);
  }
}
/** git of the person's own, in a terminal (not with a call that waits: the server is this process) */
const inTerminal = (k, dir, ...args) => promisify(execFile)('git', [...(k.host.token && k.host.repoUrl.startsWith('http') ? ['-c', `http.extraHeader=Authorization: Basic ${Buffer.from(`me:${k.host.token}`).toString('base64')}`] : []), ...args], { cwd: dir, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
/** programs that work in a folder (whoever started them): none may be left behind a review */
function programs(dir) {
  return readdirSync('/proc').filter((d) => /^\d+$/.test(d)).filter((d) => {
    try { return readlinkSync(`/proc/${d}/cwd`) === dir && /opencode|qwen|claude/i.test(readFileSync(`/proc/${d}/cmdline`, 'utf8').replace(/\S*rm-guard\S*/g, '')); } catch { return false; }
  });
}
const gone = (k, dir) => k.until(() => !programs(dir).length, 'the end of the agent\'s program', 15_000).then(() => true, () => `still there: ${programs(dir).join(', ')}`);

/** Review › Local › this project, on the screen */
async function open(k, dir) {
  await k.go(`#/review/local/${encodeURIComponent(dir)}`);
  await k.w.locator('section.card.lrscope').waitFor({ timeout: 30_000 });
  await k.w.locator('header.issuehead .rvsub .mono', { hasText: dir }).waitFor({ timeout: 10_000 });
}
const pill = (k) => k.w.locator('.issuehead .pill').innerText();
const F = (k, id) => k.w.locator(`.lrf[data-finding="f${id}"]`);
const btn = (at, name) => at.getByRole('button', { name, exact: true });
const notesBox = (k) => k.w.locator('.rvnotes');
const lrPart = (k) => k.w.locator('aside.details [data-local-review]');
const state = async (k, dir) => (await k.call('local.get', { root: dir })).review;
/** Review pressed (with what is chosen first); `end`: waits until it has ended */
async function review(k, { scope, target, agent, model, end = true, ms = 120_000 } = {}) {
  const { w } = k;
  const card = w.locator('section.card.lrscope');
  if (scope) await card.getByLabel(scope === 'branch' ? 'This branch, against' : 'What is not committed').check();
  if (target) await w.getByLabel('Compare with').selectOption(target);
  if (agent) {
    const pick = w.getByLabel('Agent for this review', { exact: true });
    await pick.locator(`option[value="${agent}"]`).waitFor({ state: 'attached', timeout: 20_000 });
    await pick.selectOption(agent);
  }
  if (model) {
    const pick = w.getByLabel('Model for this review', { exact: true });
    await pick.locator(`option[value="${model}"]`).waitFor({ state: 'attached', timeout: 20_000 });
    await pick.selectOption(model);
  }
  await card.getByRole('button', { name: /^Review( again)?$/ }).click();
  await w.locator('.issuehead .pill', { hasText: 'Reviewing' }).waitFor({ timeout: 15_000 }).catch(() => undefined);
  if (end) await ended(k, ms);
}
const ended = (k, ms = 120_000) => k.w.waitForFunction(() => !/Reviewing/.test(document.querySelector('.issuehead .pill')?.textContent ?? 'Reviewing'), null, { timeout: ms });
const inProject = (k) => k.w.waitForFunction(() => location.hash.startsWith('#/s/'), null, { timeout: 20_000 });
const back = async (k) => { await lrPart(k).getByRole('link', { name: 'Back to the review' }).click(); await k.w.locator('section.card.lrscope').waitFor({ timeout: 20_000 }); };
const showBtn = (k, name) => k.w.locator('.rvsection').getByRole('button', { name });
const is = (got, want) => JSON.stringify(got) === JSON.stringify(want) || got;
/** the words (each space as one) say all of it – or what was there instead */
const has = (text, ...res) => { const t = String(text).replace(/\s+/g, ' '); return res.every((re) => re.test(text) || re.test(t)) || t.slice(0, 700); };
/** … true within a few seconds (the window is told a moment after the disk) – or what it was at the end */
const soon = async (fn, ms = 10_000) => { for (const end = Date.now() + ms; ;) { const r = await fn(); if (r === true || Date.now() > end) return r; await new Promise((ok) => setTimeout(ok, 120)); } };
/** a turn of a conversation without the window: begun, and over */
const turnOver = (k, id, n = 1) => k.until(async () => { const x = await k.session(id); return !x.running && x.turns.length >= n && x.turns[n - 1].answer !== undefined; }, 'the turn of the conversation');
/** Commit and Push in the project's Git tab, as of any work */
async function commitPush(k, { branch = 'stay', push = true, paths } = {}) {
  const u = ui(k);
  await k.sideTab('Git');
  await u.stage(paths);
  const c = await u.commit(branch);
  const p = push ? await u.press('git.push') : undefined;
  return { ...c, push: p };
}

/** a black picture that every program can open */
function picture(width, height) {
  const part = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 0, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), part('IHDR', head), part('IDAT', deflateSync(Buffer.alloc((width + 1) * height))), part('IEND', Buffer.alloc(0))]);
}
/** what the bridge saw (k.trace is the first computer's only) */
const heard = [];
function tap() {
  const b = globalThis.__bridge;
  if (b && !b.localTap) { const was = b.log.push; b.log.push = (m) => { heard.push(m); was(m); }; b.localTap = true; }
  return heard.length;
}

export function cells({ agent, host }) {
  const OTHER = { opencode: 'qwen', qwen: 'claude', claude: 'opencode' }[agent];
  return [
    {
      name: 'Uncommitted: staged, edited, new, empty, deleted, renamed, binary, generated and ignored files – reviewed as they are, and nothing of it is touched',
      features: ['local-scope-uncommitted', 'local-start', 'local-new-file', 'local-deleted-file', 'local-renamed-file', 'local-binary', 'local-generated', 'local-gaps', 'local-index-untouched', 'local-summary', 'local-files-view', 'local-finding-line', 'local-agent-pick', 'local-header-pill', 'local-list', 'local-skip', 'local-usage'],
      run: async (k, check) => {
        const { w } = k;
        const { dir, branch, name } = await project(k, { commits: [[{ 'logo.png': Buffer.from([137, 80, 78, 71, 0, 1, 2, 3]), 'package-lock.json': '{"lockfileVersion":3}\n' }, 'logo']], change: { 'src/sepet.js': WRONG } });
        git(dir, 'add', 'src/sepet.js');
        put(dir, { 'src/sepet.js': WRONG2, 'src/yeni/indirim.js': 'export const indirim = 10;\n', 'src/bos.js': '', 'src/eski.js': null, 'logo.png': Buffer.from([137, 80, 78, 71, 0, 9, 9, 9, 9]), 'package-lock.json': '{"lockfileVersion":3,"x":1}\n', 'gizli/parola.txt': 'gizli\n' });
        git(dir, 'mv', 'src/ad.js', 'src/isim.js');
        put(dir, { 'src/isim.js': BASE['src/ad.js'].replace('slice(0, 10)', 'slice(0, 12)') });
        const seen = () => [git(dir, 'status', '--porcelain=v1', '--untracked-files=all'), git(dir, 'diff', '--cached'), git(dir, 'diff'), git(dir, 'rev-parse', '--abbrev-ref', 'HEAD'), git(dir, 'worktree', 'list').split('\n').length];
        const before = seen();
        const index = readFileSync(join(dir, '.git/index')).toString('base64');
        k.script = reviewer([
          read('src/yeni/indirim.js'),
          finding('logo.png', 1, 'minor', 'Logo büyük.'),
          finding('src/eski.js', 1, 'major', 'Silinen dosya kullanılıyor.'),
          f1,
          finding('src/yeni/indirim.js', 1, 'minor', '`indirim` hiçbir yerde kullanılmıyor.'),
          finding('src/isim.js', 3, 'nit', 'Neden 12?'),
          finding('src/sepet.js', 7, 'blocker', 'Adetlerin toplamı değil, satır sayısı dönüyor.', '  return urunler.reduce((t, u) => t + u.adet, 0);'),
        ], 'Sepet toplamı ve adet **yanlış**.');
        const mark = k.asked.length;
        await k.go('#/review');
        await w.locator('.side').getByRole('tablist', { name: 'What to review' }).getByRole('tab', { name: 'Local' }).click();
        const row = w.locator('.side a.item[data-local]', { hasText: name });
        await row.waitFor({ timeout: 20_000 });
        await check('the list says its branch and how many files changed, as git status counts them', async () => has(await row.innerText(), new RegExp(`${branch} · 7 changed files`)));
        await row.click();
        await w.locator('header.issuehead .rvsub .mono', { hasText: dir }).waitFor({ timeout: 10_000 });
        await check('not reviewed yet: it says so', async () => has(`${await pill(k)} ${await w.locator('.rvpage').innerText()}`, /^Not reviewed/, /Not reviewed yet\. Choose what to look at and press Review\./));
        await review(k);
        await check('the review ends with its findings open', async () => (await pill(k)) === 'Findings open' || pill(k));
        await check('every changed file is there with what happened to it, the ignored one is not', async () => {
          const got = await w.locator('details.lrfilebox').evaluateAll((els) => els.map((e) => `${e.dataset.file}${[...e.querySelectorAll('summary small:not(.lrstat)')].map((s) => s.textContent).join('')}`).sort());
          return is(got, ['logo.png', 'package-lock.json', 'src/bos.js · added', 'src/eski.js · deleted', 'src/isim.js · renamed', 'src/sepet.js', 'src/yeni/indirim.js · added']);
        });
        await check('a file with a finding is open, one without is folded', async () => is(await w.locator('details.lrfilebox').evaluateAll((els) => els.filter((e) => e.open).map((e) => e.dataset.file).sort()), ['src/isim.js', 'src/sepet.js', 'src/yeni/indirim.js']));
        await check('each finding stands under its own line', async () => is(await w.locator('.lrdiff .lrnotes').evaluateAll((els) => els.map((e) => [[...e.previousElementSibling.querySelectorAll('.ln')].at(-1).textContent, e.querySelector('.rvloc').textContent, e.querySelector('.chip.sev').textContent].join(' '))), ['3 src/isim.js:3 Nit', '3 src/sepet.js:3 Major', '7 src/sepet.js:7 Blocker', '1 src/yeni/indirim.js:1 Minor']));
        await check('the binary file says so, the deleted one has only red lines', async () => {
          await w.locator('details.lrfilebox[data-file="logo.png"] summary').click();
          await w.locator('details.lrfilebox[data-file="src/eski.js"] summary').click();
          const bin = await w.locator('details.lrfilebox[data-file="logo.png"]').innerText();
          const del = await w.locator('details.lrfilebox[data-file="src/eski.js"] .dl:not(.hunk)').evaluateAll((els) => [...new Set(els.map((e) => e.className))]);
          return (/A binary file\./.test(bin) && is(del, ['dl del']) === true) || `${bin} / ${del}`;
        });
        await check('the agent was told why the binary and the deleted file take no finding', () => {
          const lasts = k.asked.slice(mark).filter((a) => /You review a change/.test(a.user)).map((a) => a.last).join('\n');
          return has(lasts, /logo\.png is a binary file/, /src\/eski\.js is deleted by this change/);
        });
        await check('the generated file is named under Not reviewed', async () => has(await w.locator('details', { hasText: 'Not reviewed' }).last().innerText().catch(() => 'no such part'), /package-lock\.json/));
        await check('the summary is the agent\'s closing word, the chips say which agent and model', async () => has(await w.locator('.rvsection').first().innerText(), /Sepet toplamı ve adet yanlış\./, new RegExp(`${k.name} \\d+\\.\\d+`), /alfa|beta/, /7 files · \+/));
        await check('the folder, its staging and its branch are as before', () => is(seen(), before) === true || seen());
        await check('… byte for byte, the index too', () => readFileSync(join(dir, '.git/index')).toString('base64') === index || 'the index was written');
        await check('no program of the agent is left', () => gone(k, dir));
        await check('nobody was asked anything', async () => (await k.asks().count()) === 0);
        // skipped and taken back
        for (const n of [1, 2, 3, 4]) { await btn(F(k, n), 'Skip').click(); await F(k, n).locator('.pill', { hasText: 'Skipped' }).waitFor({ timeout: 10_000 }); }
        await check('all skipped: Reviewed', async () => (await pill(k)) === 'Reviewed' || pill(k));
        await btn(F(k, 2), 'Take back').click();
        await w.locator('.issuehead .pill', { hasText: 'Findings open' }).waitFor({ timeout: 10_000 });
        await check('one taken back: the badge in the list counts it', async () => has((await row.innerText()).replace(/\s+/g, ' '), /1$/));
        await check('a skip changes nothing on disk', () => is(seen(), before) === true || seen());
      },
    },
    {
      name: 'Branch against another: commits and what is not committed, from where it left the target; another target chosen',
      features: ['local-scope-branch', 'local-target-default', 'local-target-choose', 'local-start'],
      run: async (k, check) => {
        const { w } = k;
        const { dir, branch } = await project(k, { commits: [[{ 'src/sepet.js': WRONG }, 'sepet'], [{ 'src/kdv.js': WRONG_KDV }, 'kdv']], change: { 'src/yeni.js': 'export const yeni = 1;\n' } });
        // the target went on meanwhile (its commit is no part of this change), and another one left later
        git(dir, 'branch', 'develop', `${branch}~1`);
        git(dir, 'update-ref', 'refs/remotes/origin/main', git(dir, 'commit-tree', '-m', 'başkası', '-p', 'origin/main', git(dir, 'rev-parse', `${branch}^{tree}`)));
        k.script = reviewer([f1, finding('src/kdv.js', 2, 'major', 'Yüzde 100\'e bölünmüyor.'), finding('src/yeni.js', 1, 'nit', 'Adı ne anlatıyor?')], 'İki hesap yanlış.');
        await open(k, dir);
        await w.locator('section.card.lrscope').getByLabel('This branch, against').check();
        await check('compared with the remote\'s default branch first', async () => (await w.getByLabel('Compare with').inputValue()) === 'origin/main' || w.getByLabel('Compare with').inputValue());
        await check('its own branch is not offered', async () => { const o = await w.getByLabel('Compare with').locator('option').allTextContents(); return (!o.includes(branch) && o.includes('develop') && o.includes('main')) || o; });
        await review(k);
        await check('the head says what was compared', async () => has(await w.locator('.rvsection .toolbar').first().innerText(), new RegExp(`${branch} against origin/main`)));
        const files = () => w.locator('details.lrfilebox').evaluateAll((els) => els.map((e) => e.dataset.file).sort());
        await check('the commits of the branch and what is not committed, nothing of the target\'s own', async () => is(await files(), ['src/kdv.js', 'src/sepet.js', 'src/yeni.js']));
        await check('three findings', async () => (await w.locator('.lrf[data-finding]').count()) === 3 || w.locator('.lrf[data-finding]').count());
        await check('the agent was told which branches', () => k.asked.some((a) => a.user.includes(`the branch ${branch} against origin/main`)));
        // against the other one: only what came after it
        k.script = reviewer([finding('src/kdv.js', 2, 'major', 'Yüzde 100\'e bölünmüyor.')], 'Yalnız kdv.');
        await check('the scope and the target of the last review are still chosen', async () => is([await w.getByLabel('This branch, against').isChecked(), await w.getByLabel('Compare with').inputValue()], [true, 'origin/main']));
        await review(k, { target: 'develop' });
        await check('against develop: its commit is no part of the change any more', async () => is(await files(), ['src/kdv.js', 'src/yeni.js']));
        // a detached HEAD, back on the remembered choice
        git(dir, 'checkout', '-q', '--detach');
        await k.go('#/home');
        await open(k, dir);
        await check('a detached HEAD is said', () => soon(async () => has(await w.locator('.issuehead .rvsub').innerText(), /^detached HEAD · 1 changed file/)));
        await review(k, { scope: 'branch', target: 'main' });
        await check('reviewed all the same', async () => is([await pill(k), await files()], ['Findings open', ['src/kdv.js', 'src/sepet.js', 'src/yeni.js']]));
      },
    },
    {
      name: 'Apply, Apply all, Discard, a commit and Push: the fixes in the files, the agent is told, the review goes with the push',
      features: ['local-apply', 'local-apply-all', 'local-discard', 'local-back', 'local-made-in', 'local-commit', 'local-push-ends', 'local-copy-review', 'local-copy-finding'],
      run: async (k, check) => {
        const { w } = k;
        const { dir, branch } = await project(k, { change: { 'src/sepet.js': WRONG2, 'src/kdv.js': WRONG_KDV, 'src/yeni.js': 'export const yeni = 1;\n' } });
        const was = { s: k.fileOf('src/sepet.js', dir), v: k.fileOf('src/kdv.js', dir) };
        k.script = (a) => reviewer([
          finding('src/sepet.js', 3, 'major', 'Adet çıkarılıyor.', `  // fiyat x adet\n${GOOD}`),
          finding('src/sepet.js', 7, 'major', 'Satır sayısı dönüyor.', '  return urunler.reduce((t, u) => t + u.adet, 0);'),
          finding('src/kdv.js', 2, 'blocker', 'Yüzde bölünmüyor.', 'export const kdvli = (tutar, yuzde) => tutar * (1 + yuzde / 100);'),
          finding('src/yeni.js', 1, 'minor', '`yeni` kullanılmıyor.'),
        ])(a) ?? (/Testi de güncelle/.test(a.user) ? [read('src/sepet.js')][a.step] ?? say('Dosyayı yeniden okudum.') : undefined);
        await open(k, dir);
        await review(k);
        await btn(F(k, 1), 'Apply').click();
        await check('Apply says where', () => k.toast(/^Applied in src\/sepet\.js\.$/).then(() => true));
        await inProject(k);
        await check('only the finding\'s line changed on disk', () => is(k.fileOf('src/sepet.js', dir), was.s.replace(BAD, `  // fiyat x adet\n${GOOD}`)));
        await check('the project opens on its Git tab, with what was applied in a conversation of its own', async () => { await w.locator('.turn .bubble', { hasText: 'Apply a fix of the local review' }).waitFor({ timeout: 20_000 }); return soon(async () => (await w.locator('aside.details [data-git]').count()) === 1); });
        await check('the way back says what is left', async () => has(await lrPart(k).innerText(), /Back to the review · 3 of 4 findings left/));
        const sid = decodeURIComponent(await k.sid());
        await back(k);
        await check('the finding below moved with it, and says so', async () => has(await F(k, 2).innerText(), /src\/sepet\.js:8 \(line 7 at the review\)/));
        await showBtn(k, 'Apply all (2)').click();
        await check('Apply all takes the other two', () => k.toast(/^Applied 2 fixes\.$/).then(() => true));
        await inProject(k);
        await check('… in the same conversation', async () => decodeURIComponent(await k.sid()) === sid || k.hash());
        await check('… and the files are right now', () => has(`${k.fileOf('src/sepet.js', dir)}${k.fileOf('src/kdv.js', dir)}`, /t \+ u\.fiyat \* u\.adet/, /t \+ u\.adet, 0/, /yuzde \/ 100/));
        // put back: first not, then yes
        await back(k);
        await showBtn(k, 'Discard').click();
        const dlg = w.getByRole('alertdialog', { name: 'Put the applied fixes back?' });
        await check('Discard asks, and says how many files', async () => has(await dlg.innerText(), /2 files go back to how they were before the first fix\./));
        await btn(dlg, 'Cancel').click();
        await check('cancelled: they stay', () => /u\.fiyat \* u\.adet/.test(k.fileOf('src/sepet.js', dir)));
        await showBtn(k, 'Discard').click();
        await btn(dlg, 'Discard').click();
        await check('put back, and it says so', () => k.toast(/^Put back: 2 files\.$/).then(() => true));
        await check('the files are byte for byte as before the first fix', () => is([k.fileOf('src/sepet.js', dir), k.fileOf('src/kdv.js', dir)], [was.s, was.v]));
        await check('the findings are open again, at their first lines', () => soon(async () => is([await showBtn(k, 'Apply all (3)').count(), await F(k, 2).locator('.rvloc').innerText()], [1, 'src/sepet.js:7'])));
        // copied
        await showBtn(k, 'Copy review').click();
        const clip = () => k.app.evaluate(({ clipboard }) => clipboard.readText());
        await check('Copy review: everything, as Markdown', async () => { await k.toast(/on the clipboard/); return has(await clip(), /^# Review: /, /## src\/kdv\.js:2 – Blocker/, /## src\/yeni\.js:1 – Minor/, /Suggested:/); });
        await btn(F(k, 4), 'Skip').click();
        await F(k, 4).locator('.pill', { hasText: 'Skipped' }).waitFor({ timeout: 10_000 });
        await showBtn(k, 'Apply all (3)').click();
        await inProject(k);
        await check('everything handled: the conversation says what comes next', () => lrPart(k).getByText('every finding is handled: once it is pushed, the review is done').waitFor({ timeout: 20_000 }).then(() => true));
        // the agent is told of it with the next message
        const mark = k.asked.length;
        const told = tap();
        await k.sideTab('Session');
        await k.send('Testi de güncelle.');
        await k.until(() => k.asked.slice(mark).some((a) => /Testi de güncelle/.test(a.user) && a.step >= 1), 'the agent\'s turn');
        await k.ended(sid);
        await check('the agent was told that the files changed', () => has(k.asked.slice(mark).map((a) => a.user).join('\n'), /The person applied 3 fixes of a review/, /src\/kdv\.js:2/));
        await check('the agent of the settings works there', () => is([...new Set(heard.slice(told).filter((t) => t.agent).map((t) => t.agent))], [k.agent]));
        const c = await commitPush(k);
        await check('the first Commit asks for the branch', () => c.asked || JSON.stringify(c));
        await check('the push says that the local review is done', () => has(`${c.push.note} ${c.push.error}`, /The local review is done\.$/.test(c.push.note.trim()) ? /./ : /The local review is done\.\s*$/));
        await check('the branch on the server has the fixes', () => has(git(k.host.bare, 'show', `${branch}:src/kdv.js`), /yuzde \/ 100/));
        await check('the way back is gone', () => lrPart(k).waitFor({ state: 'detached', timeout: 15_000 }).then(() => true));
        await k.sideTab('Session');
        await open(k, dir);
        await check('the project can be reviewed anew', () => w.getByText('Not reviewed yet.').waitFor({ timeout: 15_000 }).then(() => true));
      },
    },
    {
      name: 'Fix with AI: the agent weighs a finding and may change nothing, a second one waits; told to do it, it does; one left keeps the review after the push',
      features: ['local-fix-ai', 'local-fix-ai-go-on', 'local-open-session', 'local-stays', 'local-back', 'local-skip', 'local-push-ends'],
      run: async (k, check) => {
        const { w } = k;
        const { dir } = await project(k, { change: { 'src/sepet.js': WRONG, 'src/kdv.js': WRONG_KDV } });
        const hold = gate();
        k.script = (a) => reviewer([finding('src/sepet.js', 3, 'major', 'Adet çıkarılıyor.'), finding('src/kdv.js', 2, 'major', 'Yüzde bölünmüyor.')])(a)
          // (an agent that ends its turn at what it may not do is told to go on without it)
          ?? (/^\[Kurultay\] .*in this turn you only read/.test(a.user) ? say('Haklı: çarpılmalı. Düzelteyim mi?', { after: hold.p }) : /found this:[^]*sepet\.js/.test(a.user) && !/kdv\.js:2/.test(a.user) ? [read('src/sepet.js'), write('src/sepet.js', SEPET)][a.step] ?? say('Haklı: çarpılmalı. Düzelteyim mi?', { after: hold.p })
            : /found this:[^]*kdv\.js/.test(a.user) ? say('Bu da doğru: 100\'e bölünmeli.')
              : /^Birincisini yap/m.test(a.user) ? [write('src/sepet.js', SEPET), run('node test.js')][a.step] ?? say('Yapıldı.') : undefined);
        await open(k, dir);
        await review(k);
        await check('no fix was suggested: Fix with AI, and no Apply', async () => is([await btn(F(k, 1), 'Fix with AI').count(), await btn(F(k, 1), 'Apply').count(), await showBtn(k, /^Apply all/).count()], [1, 0, 0]));
        const mark = k.asked.length;
        await btn(F(k, 1), 'Fix with AI').click();
        await check('it says that the agent weighs it first', () => k.toast(/The agent weighs the finding first\./).then(() => true));
        await inProject(k);
        const sid = decodeURIComponent(await k.sid());
        await k.until(() => k.asked.slice(mark).some((a) => (/found this:/.test(a.user) && a.step >= 2) || /in this turn you only read/.test(a.user)), 'the agent\'s look');
        await check('the edit it tried was refused', () => { const t = k.asked.slice(mark).filter((a) => a.step === 2).at(-1)?.last ?? ''; return (k.fileOf('src/sepet.js', dir) === WRONG && !/^(Wrote|Successfully)/.test(t)) || t.slice(0, 300); });
        await check('and the person is not asked about it', async () => (await k.asks().count()) === 0);
        // the second while it weighs the first
        await back(k);
        await check('the finding says where it is', async () => has(await F(k, 1).innerText(), /Sent to the agent/, /Open the session/));
        await btn(F(k, 2), 'Fix with AI').click();
        await inProject(k);
        await check('the second goes to the same conversation', async () => decodeURIComponent(await k.sid()) === sid || k.hash());
        hold.open();
        await k.until(() => k.asked.slice(mark).some((a) => /found this:[^]*kdv\.js/.test(a.user)), 'the second finding');
        const s = await k.ended(sid);
        await check('both are weighed, one after the other', () => w.getByText('Bu da doğru: 100\'e bölünmeli.').waitFor({ timeout: 20_000 }).then(() => is(s.turns.map((t) => t.answer?.slice(0, 5)), ['Haklı', 'Bu da'])));
        await check('nothing changed yet', () => k.fileOf('src/sepet.js', dir) === WRONG && k.fileOf('src/kdv.js', dir) === WRONG_KDV);
        await check('weighed is not handled', async () => has(await lrPart(k).innerText(), /2 of 2 findings left/));
        // go on with one: the agent edits, and asks for the command as in any work
        await k.send('Birincisini yap ve testi çalıştır.');
        const words = await k.answer('Allow');
        await check('told to do it, it works as in any session: a command is asked', () => has(words, /node test\.js/));
        await k.ended(sid);
        await check('the fix is in the file', () => k.fileOf('src/sepet.js', dir) === SEPET || k.fileOf('src/sepet.js', dir));
        await check('the count goes down', () => w.waitForFunction(() => /1 of 2 findings left/.test(document.querySelector('[data-local-review]')?.textContent ?? ''), null, { timeout: 15_000 }).then(() => true, async () => lrPart(k).innerText()));
        const c = await commitPush(k);
        await check('pushed with one left: the review is not done', () => (!/review is done/.test(c.push.note) && !c.push.error) || JSON.stringify(c.push));
        await k.sideTab('Session');
        await open(k, dir);
        await check('it is still there, with its states', async () => is([await F(k, 1).getAttribute('data-state'), await F(k, 2).getAttribute('data-state')], ['sent', 'sent']));
        await F(k, 2).getByRole('link', { name: 'Open the session' }).click();
        await check('Open the session leads to the conversation', async () => { await inProject(k); return decodeURIComponent(await k.sid()) === sid || k.hash(); });
        await back(k);
        await btn(F(k, 2), 'Skip').click();
        await check('the last one skipped: all of it is on the server, so it goes', () => w.getByText('Not reviewed yet.').waitFor({ timeout: 15_000 }).then(() => true));
      },
    },
    {
      name: 'The change was made by the agent in sessions: Apply goes back to the last one that touched the files, and its agent knows',
      features: ['local-made-in', 'local-apply', 'session-local-review-part'],
      run: async (k, check) => {
        const { w } = k;
        const { dir } = await project(k);
        k.script = (a) => reviewer([finding('src/sepet.js', 3, 'major', 'Adet çıkarılıyor.', GOOD), finding('src/kdv.js', 2, 'minor', 'Yüzde bölünmüyor.')])(a)
          ?? (/^Sepeti yaz/m.test(a.user) ? [write('src/sepet.js', WRONG)][a.step] ?? say('Sepet yazıldı.')
            : /^Kdv yaz/m.test(a.user) ? [write('src/kdv.js', WRONG_KDV)][a.step] ?? say('Kdv yazıldı.')
              : /^Devam et/m.test(a.user) ? [read('src/sepet.js')][a.step] ?? say('Devam ettim.') : undefined);
        await k.call('projects.add', { path: dir });
        const start = async (text) => { const { id } = await k.call('sessions.start', { project: dir, text }); await turnOver(k, id); return id; };
        const a = await start('Sepeti yaz');
        const b = await start('Kdv yaz');
        await open(k, dir);
        await review(k);
        await btn(F(k, 1), 'Apply').click();
        await inProject(k);
        await check('the conversation that changed these files last', async () => decodeURIComponent(await k.sid()) === b || `${await k.hash()} (a ${a}, b ${b})`);
        const mark = k.asked.length;
        await k.sideTab('Session');
        await k.send('Devam et');
        await k.until(() => k.asked.slice(mark).some((x) => x.step >= 1), 'its turn');
        await k.ended(b);
        await check('its agent goes on in the same conversation and is told of the fix', () => has(k.asked.slice(mark).at(-1).all, /Kdv yaz/, /The person applied a fix of a review/));
        // its work put back: the next review's findings go to the other one
        await k.call('sessions.discard', { id: b, turn: (await k.session(b)).turns[0].id }).catch(() => undefined);
        void w;
      },
    },
    {
      name: 'Notes: given before and while it runs – it reviews again with the late one; deleted, it is in no prompt any more',
      features: ['local-note-add', 'local-note-running', 'local-note-delete', 'local-progress', 'local-start'],
      run: async (k, check) => {
        const { w } = k;
        const { dir } = await project(k, { change: { 'src/sepet.js': WRONG, 'src/kdv.js': WRONG_KDV } });
        const hold = gate();
        k.script = (a) => reviewer([read('src/sepet.js'), f1, say('Sepet yanlış.', { after: hold.p })])(a)
          ?? (/Kdv hesabına da bak/.test(a.user) ? [finding('src/kdv.js', 2, 'major', 'Yüzde bölünmüyor.')][a.step] ?? say('İki hesap da yanlış.') : undefined);
        await open(k, dir);
        const box = notesBox(k).getByLabel('Add a note to the review');
        await btn(notesBox(k), 'Add note').click();
        await check('an empty note is none', async () => (await notesBox(k).locator('.rvpnote').count()) === 0);
        await box.fill('Yuvarlamaya dikkat et');
        await box.press('Enter');
        await check('Enter adds it, and it says so', async () => { await k.toast(/The note is added\./); return (await notesBox(k).locator('.rvpnote', { hasText: 'Yuvarlamaya' }).count()) === 1; });
        const mark = k.asked.length;
        await review(k, { end: false });
        await F(k, 1).waitFor({ timeout: 60_000 });
        await check('the note is in the first message', () => has(k.asked[mark].user, /Notes from the person who asked for this review[^\n]*\n- Yuvarlamaya dikkat et/));
        await check('what was found stands there while it runs, with nothing to press yet', async () => has(`${await w.locator('.rvsection h2').first().innerText()} ${await btn(F(k, 1), 'Apply').isDisabled()} ${await btn(F(k, 1), 'Skip').isDisabled()}`, /^Findings so far true true$/));
        const card = w.getByRole('status', { name: 'Review progress' });
        await check('its steps name the file as the project does, no tool names', async () => { const t = await card.innerText(); return (/read src\/sepet\.js/.test(t) && !/kurultay_|mcp__|review_comment|read_file|\/tmp\//.test(t)) || t; });
        await check('and what it waits for, with the time', async () => has((await card.innerText()).replace(/\s+/g, ' '), /\d+ ?s|\d+:\d\d/));
        await box.fill('Kdv hesabına da bak');
        await btn(notesBox(k), 'Add note').click();
        await notesBox(k).locator('.rvpnote', { hasText: 'Kdv' }).waitFor({ timeout: 10_000 });
        hold.open();
        await ended(k);
        await check('reviewed again with it, in the same conversation', () => { const r = k.asked.slice(mark).find((a) => /Kdv hesabına da bak/.test(a.user) && !/^You check the findings/.test(a.user)); return !r ? 'the note reached no conversation' : /You review a change/.test(r.all) || `a new conversation: ${r.all.slice(0, 200)} … ${r.messages.map((m) => m.role)}`; });
        await check('the first finding is kept, the new one is there', async () => is(await w.locator('.lrf[data-finding] .rvloc').allInnerTexts(), ['src/kdv.js:2', 'src/sepet.js:3']));
        await notesBox(k).getByRole('button', { name: /^Delete note Yuvarlamaya/ }).click();
        await notesBox(k).locator('.rvpnote', { hasText: 'Yuvarlamaya' }).waitFor({ state: 'detached', timeout: 10_000 });
        const mark2 = k.asked.length;
        await review(k);
        await check('deleted, it is in no prompt any more; the other one stays', () => { const t = k.asked.slice(mark2).map((a) => a.user).join('\n'); return (!/Yuvarlamaya/.test(t) && /Kdv hesabına/.test(t)) || t.slice(0, 300); });
      },
    },
    {
      name: 'Stop: while the model answers the findings so far stay; an agent that hears nothing is ended; Review again works',
      features: ['local-stop', 'local-header-pill', 'local-index-untouched', 'local-worklist'],
      run: async (k, check) => {
        const { w } = k;
        const { dir } = await project(k, { change: { 'src/sepet.js': WRONG } });
        const hold = gate();
        k.script = reviewer([f1, say('…', { after: hold.p })]);
        await open(k, dir);
        await review(k, { end: false });
        await F(k, 1).waitFor({ timeout: 60_000 });
        await k.go('#/home');
        await check('it is in the work list of Home', async () => has(await w.locator('.side .wkind[data-work="local"]').innerText({ timeout: 10_000 }).catch(() => 'not there'), /not committed/));
        await open(k, dir);
        await F(k, 1).waitFor({ timeout: 10_000 });
        let t0 = Date.now();
        const stop = () => w.getByRole('status', { name: 'Review progress' }).getByRole('button', { name: /^Stop/ }).click();
        await stop();
        await ended(k, 40_000);
        await check('ended in seconds', () => Date.now() - t0 < 12_000 || `${Date.now() - t0} ms`);
        await check('Stopped, and its finding can be applied', async () => is([await pill(k), await btn(F(k, 1), 'Apply').isEnabled()], ['Stopped', true]));
        await check('no program of the agent is left', () => gone(k, dir));
        await k.go('#/home');
        await check('out of the work list', () => w.locator('.side .wkind[data-work="local"]').waitFor({ state: 'detached', timeout: 10_000 }).then(() => true));
        await open(k, dir);
        hold.open();
        // a program that hears nothing any more, in the middle of a step
        k.script = reviewer([call('deaf', {})]);
        const from = tap();
        await review(k, { end: false });
        await k.until(() => heard.slice(from).some((t) => t.deaf), 'the agent that hears nothing', 60_000);
        await check('(the agent really hears nothing)', () => heard.slice(from).some((t) => t.deaf?.length) || JSON.stringify([programs(dir), heard.slice(from).filter((t) => t.deaf || t.agent).map((t) => t.deaf ?? t.reply)]).slice(0, 600));
        t0 = Date.now();
        await stop();
        await ended(k, 60_000);
        await check('ended by force', () => Date.now() - t0 < 30_000 || `${Date.now() - t0} ms`);
        await check('stopped with nothing found: it says so', async () => has(`${await pill(k)} ${await w.locator('.rvsection').innerText()}`, /^Stopped/, /stopped/));
        await check('and its program is gone too', () => gone(k, dir));
        k.script = reviewer([f1], 'Bir bulgu.');
        await review(k);
        await check('Review again works', async () => is([await pill(k), await w.locator('.lrf').count()], ['Findings open', 1]));
      },
    },
    {
      name: 'A model that does not answer: another one goes on, nothing is lost, and the next review starts with it',
      features: ['local-stuck-model', 'local-model-pick', 'local-usage'],
      run: async (k, check) => {
        const { w } = k;
        const { dir } = await project(k, { change: { 'src/sepet.js': WRONG, 'src/kdv.js': WRONG_KDV } });
        let went;
        k.script = (a) => {
          const r = reviewer([f1, finding('src/kdv.js', 2, 'major', 'Yüzde bölünmüyor.')], 'İki bulgu.')(a);
          if (r && a.step === 1 && !went) { went = a.model; k.down.add(a.model); return { status: 503, error: 'the model server is overloaded' }; }
          return r;
        };
        await open(k, dir);
        const mark = k.asked.length;
        await review(k, { model: 'alfa', end: false });
        const bar = w.locator('.result.wait.stuck');
        await bar.waitFor({ timeout: 90_000 });
        await check('the bar says which model does not answer, and offers another', async () => has((await bar.innerText()).replace(/\s+/g, ' '), /alfa/, /Go on with it/));
        await check('what was found is there', async () => (await F(k, 1).count()) === 1);
        await bar.getByLabel('Another model').selectOption('beta').catch(() => undefined);
        await btn(bar, 'Go on with it').click();
        await ended(k);
        await check('the review went on with the other one', async () => is([await pill(k), await w.locator('.lrf').count(), k.asked.at(-1).model], ['Findings open', 2, 'beta']));
        await check('the chosen one was asked first', () => k.asked[mark].model === 'alfa' || k.asked[mark].model);
        await check('the next one starts with it', () => k.until(async () => (await w.getByLabel('Model for this review', { exact: true }).inputValue()) === 'beta', 'the picker', 10_000).then(() => true, async () => w.getByLabel('Model for this review', { exact: true }).inputValue()));
        k.down.clear();
        const mark2 = k.asked.length;
        await review(k);
        await check('… and only it', () => is([...new Set(k.asked.slice(mark2).map((a) => a.model))], ['beta']));
      },
    },
    {
      name: 'The model refuses in the middle, or from the start: what was found is kept, or why it failed is said',
      features: ['local-partial', 'local-failed', 'local-header-pill'],
      run: async (k, check) => {
        const { w } = k;
        const { dir } = await project(k, { change: { 'src/sepet.js': WRONG } });
        const no = () => ({ status: 400, error: 'bu istek kabul edilmedi' });
        k.script = (a) => (/You review a change/.test(a.user) && a.step === 0 && a.messages.length < 4 ? f1 : no());
        await open(k, dir);
        await review(k);
        await check('the finding is kept, and it says that the reviewer did not finish', async () => has(`${await pill(k)} ${await w.locator('.rvsection').innerText()}`, /^Findings open/, /did not finish|Not reviewed/));
        k.script = no;
        await review(k);
        await check('Failed, with the reason', async () => has(`${await pill(k)} ${await w.locator('.rvsection').innerText()}`, /^Failed/, /kabul edilmedi|400/));
        await check('the folder is as it was', () => k.fileOf('src/sepet.js', dir) === WRONG);
        await check('no program of the agent is left', () => gone(k, dir));
        k.script = reviewer([f1]);
        await review(k);
        await check('Review again is possible', async () => (await pill(k)) === 'Findings open' || pill(k));
      },
    },
    {
      name: 'A large change is reviewed in parts: every file is looked at, findings of late parts too, one closing word',
      features: ['local-large-change', 'local-gaps', 'local-progress', 'local-files-view', 'local-scope-uncommitted'],
      run: async (k, check) => {
        const { w } = k;
        const many = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`src/parca-${i + 1}.js`, `${Array.from({ length: 160 }, (__, n) => `export const p${i + 1}_${n} = ${n};`).join('\n')}\n`]));
        const { dir } = await project(k, { change: { ...many, 'src/sepet.js': WRONG } });
        const phases = new Set();
        k.script = ({ user, step }) => {
          if (!/You review a change in a project/.test(user)) return /^You check/.test(user) ? undefined : say('Altı parça ve sepet incelendi.');
          // the files whose lines this conversation was given
          const mine = [...new Set([...user.matchAll(/^### (src\/(?:parca-\d|sepet)\.js)/gm)].map((m) => m[1]))].filter((p) => p.includes('sepet') || new RegExp(`const p${/\d/.exec(p)[0]}_5 =`).test(user));
          return mine[step] ? finding(mine[step], mine[step].includes('sepet') ? 3 : 6, 'minor', `${mine[step]} için bulgu.`) : say(`Bu satırlar: ${mine.join(', ')}.`, { delayMs: 400 });
        };
        await open(k, dir);
        const mark = k.asked.length;
        await review(k, { end: false });
        const end = ended(k, 180_000);
        for (let on = true; on;) {
          phases.add((await w.locator('.rvrun .rvphase b').innerText({ timeout: 500 }).catch(() => '')));
          on = await Promise.race([end.then(() => false), new Promise((r) => setTimeout(() => r(true), 150))]);
        }
        const talks = new Set(k.asked.slice(mark).filter((a) => /You review a change/.test(a.user)).map((a) => a.user));
        await check('more than one conversation reviewed it', () => talks.size > 1 || talks.size);
        await check('the progress counts the parts', () => [...phases].some((p) => /\d+ of \d+ parts? done/i.test(p)) || [...phases]);
        await check('a finding in every file', async () => is(await w.locator('.lrf .rvloc').allInnerTexts(), [...Object.keys(many).map((p) => `${p}:6`), 'src/sepet.js:3']));
        await check('nothing is left unreviewed', async () => (await w.locator('details', { hasText: 'Not reviewed' }).count()) === 0 || w.locator('details', { hasText: 'Not reviewed' }).innerText());
        await check('more than three files: those with findings are open', async () => (await w.locator('details.lrfilebox[open]').count()) === 7 || w.locator('details.lrfilebox[open]').count());
        await check('no program of the agent is left', () => gone(k, dir));
      },
    },
    {
      name: 'Findings written as text: JSON at the end is read, the closing word is without it; a finding with no place is said',
      features: ['local-finding-json'],
      run: async (k, check) => {
        const { w } = k;
        const { dir } = await project(k, { change: { 'src/sepet.js': WRONG, 'src/kdv.js': WRONG_KDV } });
        k.script = reviewer([], `Sepet toplamı yanlış hesaplanıyor.\n\n\`\`\`json\n${JSON.stringify([{ path: 'src/sepet.js', line: 3, severity: 'major', comment: 'Adet çıkarılıyor.', suggestion: GOOD }, { file: 'src/kdv.js', line: 2, severity: 'yüksek', body: 'Yüzde bölünmüyor.' }, { path: 'README.md', line: 1, severity: 'minor', comment: 'README eski kalmış.' }])}\n\`\`\``);
        await open(k, dir);
        await review(k);
        await check('the findings stand on their lines', async () => is(await w.locator('.lrf').evaluateAll((els) => els.map((e) => `${e.querySelector('.rvloc').textContent} ${e.querySelector('.chip.sev')?.textContent}`)), ['src/kdv.js:2 Minor', 'src/sepet.js:3 Major']));
        await check('the one with a fix can be applied', async () => (await btn(F(k, 1), 'Apply').count()) === 1);
        await check('the closing word is there without the JSON, and the one with no place is not lost', async () => { const t = await w.locator('.rvsummary').innerText(); return (/Sepet toplamı yanlış hesaplanıyor\./.test(t) && /README eski kalmış/.test(`${t} ${await w.locator('.rvsection').innerText()}`) && !/[{[]\s*"path"|```/.test(t)) || t; });
      },
    },
    {
      name: 'The second look: one is not certain, one is left out with the reason; only the certain ones are in Apply all',
      features: ['local-finding-unsure', 'local-left-out', 'local-model-pick', 'local-copy-review', 'local-apply'],
      run: async (k, check) => {
        const { w } = k;
        const { dir } = await project(k, { change: { 'src/sepet.js': WRONG, 'src/kdv.js': WRONG_KDV } });
        k.script = (a) => {
          if (/^You check the findings/.test(a.user)) {
            const ids = (/Answer for every finding \(([^)]*)\)/.exec(a.user)?.[1] ?? '').match(/F\d+/g) ?? [];
            const of = (id) => new RegExp(`^${id}, .*`, 'm').exec(a.user)?.[0] ?? '';
            return say(`\`\`\`json\n${JSON.stringify({ findings: ids.map((id) => (/toplamıyor/.test(of(id)) ? { id, verdict: 'wrong', why: 'u.adet burada toplanıyor', proof: { path: 'src/sepet.js', line: 7, code: 'return urunler.reduce((t, u) => t + u.adet, 0);' } } : /Yüzde bölünmüyor/.test(of(id)) ? { id, verdict: 'unsure', question: 'Yüzde 0.2 gibi mi geliyor?' } : { id, verdict: 'right' })) })}\n\`\`\``);
          }
          return reviewer([f1, finding('src/kdv.js', 2, 'major', 'Yüzde bölünmüyor.', KDV.split('\n')[1]), finding('src/sepet.js', 6, 'minor', 'adetler() toplamıyor.')])(a) ?? (/findings were checked once more/.test(a.user) ? say('Bir hata, bir soru.') : undefined);
        };
        await open(k, dir);
        const mark = k.asked.length;
        await review(k, { model: 'beta' });
        await check('all of it on the model that was picked', () => is([...new Set(k.asked.slice(mark).map((a) => a.model))], ['beta']));
        await check('the one that is not certain stands apart, with its question and no severity', async () => (await w.locator('.rvunsure ~ .lrf[data-finding="f2"]').count()) === 1 && (await F(k, 2).locator('.chip.sev').count()) === 0 && has((await F(k, 2).innerText()).replace(/\s+/g, ' '), /^src\/kdv\.js:2/, /Yüzde 0\.2 gibi mi geliyor\?/));
        await check('Apply all does not take it', async () => (await showBtn(k, 'Apply all (1)').count()) === 1 || w.locator('.rvsection .toolbar').first().innerText());
        const left = w.locator('details', { hasText: 'left out by the second look' });
        await left.locator('summary').click();
        await check('the one left out says why', async () => has((await left.innerText()).replace(/\s+/g, ' '), /1 finding left out/, /src\/sepet\.js:6/, /toplamıyor/, /u\.adet burada toplanıyor/));
        const unsure = F(k, 2);
        await btn(unsure, 'Apply').click();
        await inProject(k);
        await check('it can be applied by itself', () => k.fileOf('src/kdv.js', dir) === KDV || k.fileOf('src/kdv.js', dir));
      },
    },
    {
      name: 'Two reviews at once, each with its own agent, and a session in the folder: the findings do not mix, each row leads to its review',
      features: ['local-two-at-once', 'local-usage', 'local-worklist', 'local-leave-return', 'local-agent-pick'],
      run: async (k, check) => {
        const { w } = k;
        const a = await project(k, { change: { 'src/sepet.js': WRONG } });
        const b = await project(k, { change: { 'src/kdv.js': WRONG_KDV } });
        const hold = gate();
        k.script = (x) => (!/You review a change/.test(x.user) ? undefined : /sepet\.js/.test(/```diff[^]*|^diff[^]*/m.exec(x.user)?.[0] ?? x.user) && x.user.includes('u.fiyat - u.adet') ? [f1, say('Sepet.', { after: hold.p })][x.step] : [finding('src/kdv.js', 2, 'major', 'Yüzde bölünmüyor.'), say('Kdv.', { after: hold.p })][x.step]);
        await open(k, a.dir);
        await review(k, { end: false });
        await F(k, 1).waitFor({ timeout: 60_000 });
        await open(k, b.dir);
        await check('the picker says which work a model is busy with', () => soon(async () => has((await w.getByLabel('Model for this review', { exact: true }).locator('option').allTextContents()).join(' | '), new RegExp(`also works for (Review: |the review of )${a.name}`))));
        await review(k, { agent: OTHER, scope: 'branch', target: 'origin/main', end: false });
        await F(k, 1).waitFor({ timeout: 60_000 });
        await check('each found its own', async () => is(await w.locator('.lrf .rvloc').allInnerTexts(), ['src/kdv.js:2']));
        await k.go('#/home');
        const list = w.locator('.side .wkind[data-work="local"]');
        await list.waitFor({ timeout: 15_000 });
        await check('both are in the work list, each with what it compares', async () => has((await list.innerText()).replace(/\s+/g, ' '), new RegExp(`${a.name}.*${a.branch} · not committed`), new RegExp(`${b.name}.*${b.branch} → origin/main`)));
        await list.locator('a', { hasText: a.name }).first().click();
        await w.locator('header.issuehead .rvsub .mono', { hasText: a.dir }).waitFor({ timeout: 15_000 });
        await check('the row leads to its review, still running', async () => is([await pill(k), await w.locator('.lrf .rvloc').allInnerTexts()], ['Reviewing', ['src/sepet.js:3']]));
        await w.goBack();
        await w.goBack();
        await w.locator('header.issuehead .rvsub .mono', { hasText: b.dir }).waitFor({ timeout: 15_000 });
        hold.open();
        await ended(k);
        await check('the picked agent did this one', async () => has(await w.locator('[data-agent]').innerText(), new RegExp(`^${NAMES[OTHER]} `)));
        await k.until(async () => !(await k.call('local.get', { root: a.dir })).project.running, 'the other review');
        await open(k, a.dir);
        await check('the other ended while nobody looked', async () => is([await pill(k), (await w.locator('[data-agent]').innerText()).replace(/ [\d.]+.*/, '')], ['Findings open', k.name]));
        await k.go('#/home');
        await check('the work list is empty again', () => list.waitFor({ state: 'detached', timeout: 15_000 }).then(() => true));
      },
    },
    {
      name: 'Turkish names, Windows-1254, CRLF and BOM: read right, Apply and Discard keep every other byte',
      features: ['local-encodings', 'local-apply', 'local-discard'],
      run: async (k, check) => {
        const { w } = k;
        // (ş = 0xFE, ğ = 0xF0, ı = 0xFD in Windows-1254)
        const tr = (s) => Buffer.from([...s].map((c) => ({ ş: 0xfe, ğ: 0xf0, ı: 0xfd, İ: 0xdd, ö: 0xf6, ü: 0xfc, ç: 0xe7 })[c] ?? c.charCodeAt(0)));
        const old = '// şube ödemesi: ağır iş\r\nexport const oran = 10;\r\nexport const ad = "şube";\r\n';
        const bom = '\ufeff// ölçü\nexport const olcu = 5;\n';
        const { dir } = await project(k, { commits: [[{ 'src/şube/ödeme.js': tr(old), 'src/ölçü.js': bom }, 'eski']], change: { 'src/şube/ödeme.js': tr(old.replace('10', '11')), 'src/ölçü.js': bom.replace('5', '6') } });
        const before = [readFileSync(join(dir, 'src/şube/ödeme.js')), readFileSync(join(dir, 'src/ölçü.js'))];
        k.script = reviewer([read('src/şube/ödeme.js'), finding('src/şube/ödeme.js', 2, 'major', 'Oran 10 olmalı.', 'export const oran = 10; // ağırlık'), finding('src/ölçü.js', 2, 'minor', 'Ölçü 5 olmalı.', 'export const olcu = 5;')]);
        await open(k, dir);
        await review(k);
        await check('the letters are right in the diff', async () => has(await w.locator('details.lrfilebox[data-file="src/şube/ödeme.js"]').innerText(), /şube ödemesi: ağır iş/, /"şube"/));
        await check('both findings found their lines', async () => (await showBtn(k, 'Apply all (2)').count()) === 1 || w.locator('.rvsection').innerText());
        await showBtn(k, 'Apply all (2)').click();
        await inProject(k);
        await check('only the line changed: Windows-1254 and CRLF stay', () => { const now = readFileSync(join(dir, 'src/şube/ödeme.js')); return now.equals(tr(old.replace('10;', '10; // ağırlık'))) || now.toString('latin1'); });
        await check('the BOM stays', () => readFileSync(join(dir, 'src/ölçü.js')).equals(Buffer.from(bom)) || readFileSync(join(dir, 'src/ölçü.js')).toString('latin1'));
        await back(k);
        await showBtn(k, 'Discard').click();
        await btn(w.getByRole('alertdialog'), 'Discard').click();
        await k.toast(/^Put back: 2 files\.$/);
        await check('put back byte for byte', () => readFileSync(join(dir, 'src/şube/ödeme.js')).equals(before[0]) && readFileSync(join(dir, 'src/ölçü.js')).equals(before[1]));
      },
    },
    ...more({ agent, host, OTHER }),
    ...rest({ agent, host }),
  ];
}

/** what a reading of the code let fear, and the smaller states */
function more({ host }) {
  void host;
  return [
    {
      name: 'A project that is a folder inside a repository: its files are named as the folder has them, and Apply finds them',
      features: ['local-project-subfolder'],
      run: async (k, check) => {
        const { w } = k;
        const { dir } = await project(k, { add: false, commits: [[{ 'paket/src/sepet.js': SEPET, 'paket/src/kdv.js': KDV }, 'paket']], change: { 'paket/src/sepet.js': WRONG, 'src/kdv.js': WRONG_KDV } });
        const sub = join(dir, 'paket');
        await k.call('projects.add', { path: sub });
        let path;
        k.script = (a) => {
          if (!/You review a change/.test(a.user)) return undefined;
          path ??= a.user.includes('paket/src/sepet.js') ? 'paket/src/sepet.js' : 'src/sepet.js';
          return [read(path), finding(path, 3, 'major', 'Adet çıkarılıyor.', GOOD)][a.step] ?? say('Sepet yanlış.');
        };
        await open(k, sub);
        const mark = k.asked.length;
        await review(k);
        await check('the agent can open the file by the name it was given', () => has(k.asked.slice(mark).find((a) => /You review/.test(a.user) && a.step === 1)?.last ?? 'no step', /u\.fiyat - u\.adet/));
        await check('the finding is there', async () => (await w.locator('.lrf').count()) === 1 || w.locator('.rvsection').innerText());
        await btn(F(k, 1), 'Apply').click();
        await check('Apply changes the file of this folder', () => k.until(() => k.fileOf('src/sepet.js', sub) === SEPET, 'the fix', 8000).then(() => true, async () => `not changed; the window says: ${(await w.locator('.toast').allInnerTexts()).join(' | ')}`));
      },
    },
    {
      name: 'The person\'s git settings (diff.noprefix, mnemonicPrefix, relative): the files keep their names and Apply works',
      features: ['local-git-config'],
      run: async (k, check) => {
        const { w } = k;
        const { dir } = await project(k, { change: { 'src/sepet.js': WRONG, 'src/yeni.js': 'export const y = 1;\n' } });
        k.script = (a) => (/You review a change/.test(a.user) ? [f1][a.step] ?? say('Bir bulgu.') : undefined);
        const names = () => w.locator('details.lrfilebox').evaluateAll((els) => els.map((e) => e.dataset.file).sort());
        for (const key of ['diff.noprefix', 'diff.mnemonicPrefix', 'diff.relative']) {
          git(dir, 'config', key, 'true');
          await open(k, dir);
          await review(k);
          await check(`${key}: the files have their own names`, async () => is(await names(), ['src/sepet.js', 'src/yeni.js']));
          await check(`${key}: the finding is taken`, async () => (await w.locator('.lrf').count()) === 1 || w.locator('.rvsection').innerText());
          git(dir, 'config', '--unset', key);
        }
      },
    },
    {
      name: 'While the models are tested nothing starts, and the button follows the test',
      features: ['local-start-testing'],
      own: true,
      run: async (k, check) => {
        const { w } = k;
        const { dir } = await project(k, { change: { 'src/sepet.js': WRONG } });
        k.script = reviewer([finding('src/sepet.js', 3, 'major', 'Adet çıkarılıyor.')]);
        await open(k, dir);
        await review(k);
        const start = w.locator('section.card.lrscope').getByRole('button', { name: /^Review( again)?$/ });
        const sessions = async () => (await k.call('projects.list')).find((p) => p.path === dir).sessions.map((x) => `${x.title}: ${x.status}`);
        const before = await sessions();
        // the test of the models hangs as long as the cell wants
        const hold = gate();
        k.other = () => ({ content: 'ok', after: hold.p });
        const test = k.call('test.models', { kind: 'quick' }).catch((e) => e);
        await k.until(async () => (await k.call('test.status')).running, 'the test', 10_000);
        await check('the test began with the screen open: Review is closed', () => k.until(() => start.isDisabled(), 'the closed button', 6000).then(() => true, () => 'still open'));
        await btn(F(k, 1), 'Fix with AI').click();
        await check('Fix with AI says that it has to wait', () => k.toast(/models are being tested/i, 8000).then(() => true, async () => `toasts: ${(await w.locator('.toast').allInnerTexts()).join(' | ')}`));
        await check('and leaves no empty session behind', async () => { return is(await sessions(), before); });
        await check('the finding is open still', async () => (await state(k, dir)).findings[0].state === 'open');
        hold.open();
        await test;
        await k.until(async () => !(await k.call('test.status')).running, 'the end of the test', 60_000);
        await check('the test is over: Review can be pressed again', () => k.until(() => start.isEnabled(), 'the open button', 8000).then(() => true, () => 'still closed'));
        // opened during the test
        const hold2 = gate();
        k.other = () => ({ content: 'ok', after: hold2.p });
        const test2 = k.call('test.models', { kind: 'quick' }).catch((e) => e);
        await k.until(async () => (await k.call('test.status')).running, 'the test', 10_000);
        await k.until(async () => /testing|tested/i.test(await w.locator('body').innerText()) || true, 'the word', 1000);
        await k.go('#/home');
        await open(k, dir);
        await check('opened during the test: closed, and it says why', async () => is([await start.isDisabled(), /being tested/.test(await start.getAttribute('title') ?? '')], [true, true]));
        hold2.open();
        await test2;
        await check('… and open when it ends', () => k.until(() => start.isEnabled(), 'the open button', 8000).then(() => true, () => 'still closed'));
      },
    },
    {
      name: 'Nothing found, or all skipped with nothing to commit: pushed already, the review can be cleared',
      features: ['local-nothing-left-to-push', 'local-empty-change', 'local-stays'],
      run: async (k, check) => {
        const { w } = k;
        const { dir, branch } = await project(k, { commits: [[{ 'src/kdv.js': `${KDV}export const YUZDE = 20;\n` }, 'yüzde']] });
        const mark = k.asked.length;
        await open(k, dir);
        await review(k);
        await check('nothing uncommitted: done at once, said, no model asked', async () => is([await pill(k), /Nothing is changed that is not committed\./.test(await w.locator('.rvsection').innerText()), k.asked.length - mark], ['Reviewed', true, 0]));
        git(dir, 'branch', 'ayni');
        await k.go('#/home');
        await open(k, dir);
        await review(k, { scope: 'branch', target: 'ayni' });
        await check('a branch that changes nothing says so', async () => has(await w.locator('.rvsection').innerText(), /This branch changes nothing against ayni\./));
        k.script = reviewer([finding('src/kdv.js', 3, 'nit', 'Sabit adı uzun olabilir.')], 'Sağlam.');
        await review(k, { scope: 'branch', target: 'origin/main' });
        await btn(F(k, 1), 'Skip').click();
        await F(k, 1).locator('.pill', { hasText: 'Skipped' }).waitFor({ timeout: 10_000 });
        await inTerminal(k, dir, 'push', '-q', '-u', 'origin', branch);
        await k.go('#/home');
        await open(k, dir);
        await check('all skipped and everything on the server: the review goes, or there is a button that clears it', () => k.until(async () => (await w.getByText('Not reviewed yet.').count()) > 0 || (await w.locator('.rvpage').getByRole('button', { name: /^(Clear|Close|Remove|Done|Delete)/ }).count()) > 0, 'the end of the review', 8000).then(() => true, async () => (await w.locator('.rvsection .toolbar').first().innerText()).replace(/\s+/g, ' ')));
      },
    },
    {
      name: 'The project is deleted while its review runs: the review ends with it and leaves nothing behind',
      features: ['local-project-deleted'],
      run: async (k, check) => {
        const { w } = k;
        const { dir, name } = await project(k, { change: { 'src/sepet.js': WRONG } });
        const hold = gate();
        k.script = reviewer([f1, say('…', { after: hold.p })]);
        await open(k, dir);
        await review(k, { end: false });
        await F(k, 1).waitFor({ timeout: 60_000 });
        await k.go('#/projects');
        // (its bin is there while the mouse is on the row)
        await w.locator(`.proj[title="${dir}"]`).first().hover();
        await w.getByRole('button', { name: `Delete project ${name}` }).first().click();
        const dlg = w.getByRole('alertdialog');
        await dlg.waitFor({ timeout: 10_000 });
        await dlg.getByRole('button', { name: /^(Delete|Remove)/ }).click();
        await dlg.waitFor({ state: 'detached', timeout: 20_000 });
        const refused = (await w.locator('.toast').allInnerTexts()).join(' | ');
        await check('deleted (or it says that the review runs)', async () => !(await k.call('projects.list')).some((p) => p.path === dir) || /review/i.test(refused) || refused || 'still in the list');
        if (!/review/i.test(refused)) {
          await k.go('#/home');
          await check('the review is out of the work list', () => w.locator('.side .wkind[data-work="local"]').waitFor({ state: 'detached', timeout: 8000 }).then(() => true, () => 'still reviewing a deleted project'));
          await check('and its agent is gone', () => gone(k, dir));
        }
        hold.open();
        await k.until(async () => !(await k.call('local.get', { root: dir })).project.running, 'the end', 60_000).catch(() => undefined);
        await new Promise((r) => setTimeout(r, 800));
        await check('no record of it is left in Kurultay\'s folder', () => {
          try { return execFileSync('grep', ['-rlF', '--include=local-review.json', dir, k.home], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return true; }
        });
      },
    },
    {
      name: 'Review again while fixes are applied: that Discard goes is said first',
      features: ['local-start', 'local-discard'],
      run: async (k, check) => {
        const { w } = k;
        const { dir } = await project(k, { change: { 'src/sepet.js': WRONG, 'src/kdv.js': WRONG_KDV } });
        k.script = reviewer([f1, finding('src/kdv.js', 2, 'major', 'Yüzde bölünmüyor.')]);
        await open(k, dir);
        await review(k);
        await btn(F(k, 1), 'Apply').click();
        await inProject(k);
        await back(k);
        await check('Discard is there', async () => (await showBtn(k, 'Discard').count()) === 1);
        k.script = reviewer([finding('src/kdv.js', 2, 'major', 'Yüzde bölünmüyor.')]);
        await w.locator('section.card.lrscope').getByRole('button', { name: 'Review again' }).click();
        const asked = await w.getByRole('alertdialog').waitFor({ timeout: 2500 }).then(() => true, () => false);
        const title = await w.locator('section.card.lrscope').getByRole('button', { name: /Review/ }).getAttribute('title').catch(() => '');
        await check('the person is told that the applied fix can no longer be put back', () => asked || /put back|Discard/.test(title ?? '') || 'no word: the review began, Discard is gone');
        if (asked) await w.getByRole('alertdialog').getByRole('button').last().click();
        await k.until(async () => (await state(k, dir)).status !== 'running' && !/"applied":\{"/.test(JSON.stringify(await state(k, dir))), 'the end of the new review', 120_000);
        await ended(k);
        await check('the fixed file is looked at anew: its finding is gone', async () => is(await w.locator('.lrf .rvloc').allInnerTexts(), ['src/kdv.js:2']));
      },
    },
    {
      name: 'The branch it was compared with is deleted: the next review does not silently take another one',
      features: ['local-target-choose', 'local-scope-branch'],
      run: async (k, check) => {
        const { w } = k;
        const { dir } = await project(k, { commits: [[{ 'src/sepet.js': WRONG }, 'sepet']] });
        git(dir, 'branch', 'aa-baska', 'main');
        git(dir, 'branch', 'zz-hedef', 'main');
        k.script = reviewer([f1]);
        await open(k, dir);
        await review(k, { scope: 'branch', target: 'zz-hedef' });
        git(dir, 'branch', '-D', 'zz-hedef');
        await k.go('#/home');
        await open(k, dir);
        await w.waitForFunction(() => ![...document.querySelector('[aria-label="Compare with"]').options].some((o) => o.value === 'zz-hedef'), null, { timeout: 15_000 });
        await check('the usual target is offered again, or it says that the branch is gone', async () => { const v = await w.getByLabel('Compare with').inputValue(); return v === 'origin/main' || /zz-hedef/.test(await w.locator('section.card.lrscope').innerText()) || `offered without a word: ${v}`; });
        const r = await k.w.evaluate(([m, p]) => window.kurultay.call(m, p), ['local.start', { root: dir, scope: 'branch', target: 'zz-hedef' }]);
        await ended(k);
        await check('asked for all the same: it says that the branch is not there', () => soon(async () => has(`${r.error ?? ''} ${await w.locator('.rvsection').innerText()}`, /there is no branch zz-hedef here/)));
      },
    },
    {
      name: 'Keys and folds: the arrows choose the scope and the focus stays; what was folded stays folded while findings change',
      features: ['local-scope-keys', 'local-files-view', 'local-refresh-click'],
      run: async (k, check) => {
        const { w } = k;
        const { dir } = await project(k, { change: { 'src/sepet.js': WRONG, 'src/kdv.js': WRONG_KDV } });
        k.script = reviewer([finding('src/sepet.js', 3, 'major', 'Adet çıkarılıyor.'), finding('src/sepet.js', 2, 'minor', 'Ad kısa.'), finding('src/kdv.js', 2, 'major', 'Yüzde bölünmüyor.')]);
        await open(k, dir);
        await w.getByLabel('What is not committed').focus();
        await w.keyboard.press('ArrowDown');
        await check('the arrow chooses the branch', async () => (await w.getByLabel('This branch, against').isChecked()) || 'not chosen');
        await check('and the focus stays on it', async () => w.evaluate(() => (document.activeElement?.type === 'radio' && document.activeElement.value === 'branch') || `the focus is on ${document.activeElement?.tagName}`));
        await w.getByLabel('What is not committed').focus();
        await w.keyboard.press('Space');
        await w.locator('section.card.lrscope').getByRole('button', { name: /^Review( again)?$/ }).focus();
        await w.keyboard.press('Space');
        await F(k, 3).waitFor({ timeout: 60_000 });
        await ended(k);
        const box = (p) => w.locator(`details.lrfilebox[data-file="${p}"]`);
        await box('src/kdv.js').locator('summary').click();
        await check('folded by hand', async () => !(await box('src/kdv.js').evaluate((e) => e.open)));
        await btn(F(k, 1), 'Skip').click();
        await F(k, 1).locator('.pill', { hasText: 'Skipped' }).waitFor({ timeout: 10_000 });
        await check('a finding of another file changed: it is folded still', async () => !(await box('src/kdv.js').evaluate((e) => e.open)) || 'open again');
        await box('src/sepet.js').locator('summary').click();
        await k.call('local.skip', { root: dir, finding: 'f2' });
        await w.waitForFunction(() => /Skipped/.test(document.querySelector('.lrf[data-finding="f2"]')?.textContent ?? ''), null, { timeout: 15_000 });
        await check('a finding of the file itself changed: it is folded still', async () => !(await box('src/sepet.js').evaluate((e) => e.open)) || 'open again');
      },
    },
    {
      name: 'Apply that cannot be done: the line changed, the file is gone, a session works there – said, nothing is touched',
      features: ['local-apply-refused', 'local-apply-all', 'local-discard'],
      run: async (k, check) => {
        const { w } = k;
        const { dir } = await project(k, { change: { 'src/sepet.js': WRONG2, 'src/kdv.js': WRONG_KDV, 'src/yeni.js': 'export const y = 1;\n' } });
        k.script = (a) => reviewer([f1, finding('src/sepet.js', 7, 'major', 'Satır sayısı.', '  return urunler.reduce((t, u) => t + u.adet, 0);'), finding('src/kdv.js', 2, 'major', 'Yüzde.', KDV.split('\n')[1]), finding('src/yeni.js', 1, 'nit', 'Değer.', 'export const y = 2;')])(a);
        await open(k, dir);
        await review(k);
        const here = await k.hash();
        put(dir, { 'src/sepet.js': WRONG2.replace(BAD, '  return 0;') });
        await btn(F(k, 1), 'Apply').click();
        await check('the line changed since: said', () => k.toast(/line 3 of src\/sepet\.js changed since the review – review again/, 10_000).then(() => true));
        rmSync(join(dir, 'src/yeni.js'));
        await btn(F(k, 4), 'Apply').click();
        await check('the file is gone: said', () => k.toast(/src\/yeni\.js is not there any more/, 10_000).then(() => true));
        await check('no jump, the finding stays open', async () => is([await k.hash(), await F(k, 1).getAttribute('data-state')], [here, 'open']));
        await showBtn(k, 'Apply all (4)').click();
        await check('Apply all does the others and names these', () => k.toast(/^Applied 2; not applied: .*line 3 of src\/sepet\.js.*src\/yeni\.js|^Applied 2; not applied: .*src\/yeni\.js.*line 3 of src\/sepet\.js/, 10_000).then(() => true, async () => (await w.locator('.toast').allInnerTexts()).join(' | ')));
        await inProject(k);
        // one of the two changed by hand since: it stays, the other goes back
        appendFileSync(join(dir, 'src/kdv.js'), '// elle\n');
        await back(k);
        await showBtn(k, 'Discard').click();
        await btn(w.getByRole('alertdialog'), 'Discard').click();
        await check('Discard leaves what was changed by hand, and names it', () => k.toast(/^Put back: 1 file; left as you changed it: src\/kdv\.js\.$/, 10_000).then(() => true, async () => (await w.locator('.toast').allInnerTexts()).join(' | ')));
        await check('… on disk', () => has(k.fileOf('src/kdv.js', dir), /yuzde \/ 100/, /\/\/ elle/));
        // a session that works in the folder
        const hold = gate();
        k.script = ({ user }) => (/Bekle/.test(user) ? say('Bitti.', { after: hold.p }) : undefined);
        const { id } = await k.call('sessions.start', { project: dir, text: 'Bekle' });
        await k.until(() => k.asked.some((a) => a.user === 'Bekle' || /Bekle/.test(a.user)), 'the session');
        await btn(F(k, 2), 'Apply').click();
        await check('a session works there: said', () => k.toast(/a session works in this folder now/, 10_000).then(() => true, async () => (await w.locator('.toast').allInnerTexts()).join(' | ')));
        hold.open();
        await k.ended(id);
      },
    },
    {
      name: 'Push refused, a commit alone, a push in a terminal: the review stays until all of it is on the server',
      features: ['local-push-ends', 'local-push-terminal', 'local-stays', 'local-commit'],
      run: async (k, check) => {
        const { w } = k;
        const { dir, branch } = await project(k, { change: { 'src/sepet.js': WRONG } });
        k.script = reviewer([f1]);
        await open(k, dir);
        await review(k);
        await btn(F(k, 1), 'Apply').click();
        await inProject(k);
        const hook = join(k.host.bare, 'hooks/pre-receive');
        mkdirSync(dirname(hook), { recursive: true });
        // (two fixes of one review: what it changed is a file that is not as the branch has it)
        put(dir, { 'src/ek.js': 'export const ek = 1;\n' });
        writeFileSync(hook, '#!/bin/sh\necho "korumali dal" >&2\nexit 1\n');
        chmodSync(hook, 0o755);
        try {
          const c = await commitPush(k);
          await check('a push the server refuses says why', () => has(c.push.error || c.push.note, /korumali dal|rejected|refused|declined/));
          await check('and the review stays', async () => (await lrPart(k).count()) === 1);
        } finally { rmSync(hook, { force: true }); }
        await open(k, dir);
        await check('committed only: it stays on opening too', async () => (await F(k, 1).getAttribute('data-state')) === 'applied');
        await inTerminal(k, dir, 'push', '-q', '-u', 'origin', branch);
        await k.go('#/home');
        await open(k, dir);
        await check('pushed in a terminal: gone when it is opened', () => w.getByText('Not reviewed yet.').waitFor({ timeout: 10_000 }).then(() => true));
      },
    },
    {
      name: 'Create merge request ends the review as a push does, on a new branch of its own',
      features: ['local-push-ends', 'local-commit', 'local-target-default'],
      run: async (k, check) => {
        const { w } = k;
        const u = ui(k);
        const { dir } = await project(k, { branch: '', change: { 'src/sepet.js': WRONG } });
        k.script = reviewer([f1]);
        await open(k, dir);
        await review(k);
        await btn(F(k, 1), 'Apply').click();
        await inProject(k);
        put(dir, { 'src/ek.js': 'export const ek = 1;\n' });
        await k.sideTab('Git');
        await w.locator('.gfile[data-path="src/ek.js"]').waitFor({ timeout: 20_000 }).catch(() => undefined);
        await u.stage();
        const own = `feature/mr-${Date.now() % 100_000}`;
        await u.commit(own);
        const made = await u.press('git.request');
        await check('the merge request is made, and the review is done', () => has(`${made.note} ${made.error}`, /local review is done/));
        await check('the branch on the server has the fix', () => git(k.host.bare, 'show', `${own}:src/ek.js`).includes('ek = 1'));
        await k.sideTab('Session');
        // the next review of the branch is compared with where its merge request goes
        await open(k, dir);
        await w.getByLabel('This branch, against').check();
        await check('the branch is compared with its request\'s target', () => k.until(async () => /main$/.test(await w.getByLabel('Compare with').inputValue()), 'the target', 8000).then(() => true, () => w.getByLabel('Compare with').inputValue()));
      },
    },
  ];
}

/** the screens around a review, what stands in its way, and what the agent is given beside the change */
function rest({ agent, host }) {
  const MINE = { opencode: 8192, qwen: 10_240, claude: 8192 }[agent];
  // git that says nothing while a file is there (a network drive that is gone)
  const slow = mkdtempSync(join(tmpdir(), 'slow-git-'));
  writeFileSync(join(slow, 'git'), `#!/bin/sh\n[ -e "${join(slow, 'hang')}" ] && exec sleep 300\nPATH="$(echo "$PATH" | sed 's#${slow}:##')" exec git "$@"\n`);
  chmodSync(join(slow, 'git'), 0o755);
  return [
    {
      name: 'Screens: no project, a folder without git, a detached one, odd names; Git and Local; the tab is kept after a restart',
      features: ['local-tab', 'local-list', 'local-list-empty', 'local-intro', 'local-open', 'local-not-git', 'local-restart-keeps'],
      own: true,
      run: async (k, check) => {
        const { w } = k;
        const side = w.locator('.side');
        const tabs = () => w.locator('.side').getByRole('tablist', { name: 'What to review' });
        await k.call('projects.remove', { path: k.project });
        await k.go('#/review');
        await check('the Git tab names the requests of this server', async () => has(await tabs().getByRole('tab', { name: 'Git' }).getAttribute('title'), host === 'azure' ? /pull requests of your Azure DevOps/ : /merge requests of your GitLab/));
        await tabs().getByRole('tab', { name: 'Local' }).click();
        await check('no project: it says so', () => side.getByText('No project is open – open one in Projects.').waitFor({ timeout: 10_000 }).then(() => true));
        await check('the start says what a local review is', async () => { await w.getByRole('heading', { name: 'Review – local' }).waitFor({ timeout: 10_000 }); return has(await w.locator('main').innerText(), /Apply/, /Discard/, /Fix with AI/); });
        // a folder without git, with a name that an address has to write in another way
        const plain = join(mkdtempSync(join(tmpdir(), 'loc-')), 'şube %20 a&b');
        put(plain, { 'a.js': 'export const a = 1;\n' });
        await k.call('projects.add', { path: plain });
        const { dir } = await project(k, { change: { 'src/kdv.js': WRONG_KDV } });
        git(dir, 'checkout', '-q', '--detach');
        const row = (name) => w.locator('.side a.item[data-local]', { hasText: name });
        await row('şube %20').waitFor({ timeout: 15_000 });
        await check('a folder without git says so', async () => has(await row('şube %20').innerText(), /not a git repository/));
        await check('one changed file, detached', () => soon(async () => has(await row(dir.split('/').at(-1)).innerText(), /detached · 1 changed file$/)));
        await row('şube %20').click();
        await w.locator('header.issuehead h1', { hasText: 'şube %20 a&b' }).waitFor({ timeout: 10_000 });
        await check('it cannot be reviewed, and says why', async () => is([await w.locator('section.card.lrscope').getByRole('button', { name: 'Review' }).isDisabled(), await w.getByLabel('What is not committed').isDisabled(), await w.getByLabel('Agent for this review').count(), /this folder is not a git repository/.test(await w.locator('section.card.lrscope').innerText())], [true, true, 0, true]));
        git(plain, 'init', '-q');
        await tabs().getByRole('tab', { name: 'Git' }).click();
        await check('Git: its list with the filters, its start in the middle', async () => { await w.locator('.side .rvfilter').waitFor({ timeout: 10_000 }); return (await w.getByRole('heading', { name: 'Review – local' }).count()) === 0; });
        await tabs().getByRole('tab', { name: 'Local' }).click();
        await open(k, plain);
        k.script = reviewer([finding('a.js', 1, 'nit', 'Adı kısa.')]);
        await check('git init meanwhile: it can be reviewed – with no commit everything is new', async () => { await review(k); return is([await pill(k), await w.locator('details.lrfilebox').evaluateAll((e) => e.map((x) => x.dataset.file))], ['Findings open', ['a.js']]); });
        await k.again();
        await k.go('#/review');
        await check('Local is still chosen after a restart', async () => (await k.w.locator('.side').getByRole('tablist', { name: 'What to review' }).getByRole('tab', { name: 'Local' }).getAttribute('aria-selected')) === 'true');
        await open(k, plain);
        await check('and the review is there', async () => is([await pill(k), await F(k, 1).count()], ['Findings open', 1]));
        // the folder goes from the disk
        renameSync(plain, `${plain}-2`);
        await k.go('#/home');
        await k.go(`#/review/local/${encodeURIComponent(plain)}`);
        await check('the folder is gone: it says so', () => soon(async () => has(await k.w.locator('main').innerText(), /not there|no longer|not a folder|gone|does not exist|no such/i)));
      },
    },
    {
      name: 'The app is killed while a review runs: what was found is kept, nothing says "Reviewing" for ever, no agent is left; an applied fix can still be put back',
      features: ['local-app-closed', 'local-restart-keeps', 'local-discard'],
      own: true,
      run: async (k, check) => {
        const { dir } = await project(k, { change: { 'src/sepet.js': WRONG, 'src/kdv.js': WRONG_KDV } });
        const hold = gate();
        k.script = reviewer([f1, say('…', { after: hold.p })]);
        await open(k, dir);
        await review(k, { end: false });
        await F(k, 1).waitFor({ timeout: 60_000 });
        await check('(a program of the agent works in the folder)', () => programs(dir).length > 0);
        k.app.process().kill('SIGKILL');
        await check('no agent outlives the app', () => gone(k, dir));
        await k.again();
        await open(k, dir);
        await check('Stopped, with its finding and the reason', async () => has(`${await pill(k)} ${await k.w.locator('.rvsection').innerText()}`, /^Stopped/, /Kurultay was closed while the review ran/, /src\/sepet\.js:3/));
        hold.open();
        // closed as a person does, with nothing found yet
        const hold2 = gate();
        k.script = reviewer([say('…', { after: hold2.p })]);
        await review(k, { end: false });
        await k.until(() => programs(dir).length > 0, 'the agent', 30_000);
        await new Promise((r) => setTimeout(r, 1500));
        await k.again();
        hold2.open();
        await open(k, dir);
        await check('with nothing found: Failed or Stopped, and the reason', async () => has(`${await pill(k)} ${await k.w.locator('.rvsection').innerText()}`, /^(Failed|Stopped)/, /Kurultay was closed/));
        await check('no agent is left', () => gone(k, dir));
        k.script = reviewer([f1, finding('src/kdv.js', 2, 'major', 'Yüzde bölünmüyor.')]);
        await review(k);
        await btn(F(k, 1), 'Apply').click();
        await inProject(k);
        await k.call('local.skip', { root: dir, finding: 'f2' });
        await k.again();
        await open(k, dir);
        await check('a finished one is as it was: applied and skipped', async () => is([await F(k, 1).getAttribute('data-state'), await F(k, 2).getAttribute('data-state')], ['applied', 'skipped']));
        await showBtn(k, 'Discard').click();
        await btn(k.w.getByRole('alertdialog'), 'Discard').click();
        await check('the fix of before the restart can be put back', () => soon(() => k.fileOf('src/sepet.js', dir) === WRONG || 'not put back'));
      },
    },
    {
      name: 'A model whose window is too small for this agent: the line says it and who works instead; the review is done by that one',
      features: ['local-window-line', 'local-model-pick', 'local-failed'],
      own: { models: [{ id: 'alfa', images: true }, { id: 'minik', ctx: 4096 }, { id: 'sinirda', ctx: MINE + 1024 }] },
      run: async (k, check) => {
        const { w } = k;
        const { dir } = await project(k, { change: { 'src/sepet.js': WRONG } });
        k.script = reviewer([f1]);
        await open(k, dir);
        await review(k, { model: 'alfa' });
        const line = w.locator('section.card.lrscope [data-window]');
        await check('a large window: no line', async () => (await line.innerText()) === '' || line.innerText());
        const pick = w.getByLabel('Model for this review', { exact: true });
        await pick.selectOption('minik');
        await check('too small: said at once', () => soon(async () => has(await line.innerText(), /minik/, /window|context/i)));
        await check('… and who works on it until then', async () => has(await line.innerText(), /Until then (alfa|sinirda) works on it/));
        const mark = k.asked.length;
        await review(k);
        await check('reviewed by the other one, and the chip says which', async () => is([[...new Set(k.asked.slice(mark).map((a) => a.model))].includes('minik'), await pill(k), /alfa|sinirda/.test(await w.locator('.rvsection .rvfacts').innerText())], [false, 'Findings open', true]));
        await pick.selectOption('sinirda');
        await check('just enough: another line, or none', () => soon(async () => { const t = await line.innerText(); return !/minik/.test(t) || t; }));
        await pick.selectOption('alfa');
        await check('the large one again: the line is gone', () => soon(async () => (await line.innerText()) === '' || line.innerText()));
      },
    },
    {
      name: 'A picture and a text with a note: the model that sees gets them; one that does not is said before the review',
      features: ['local-note-file', 'local-note-add'],
      run: async (k, check) => {
        const { w } = k;
        const { dir } = await project(k, { change: { 'src/sepet.js': WRONG } });
        const files = mkdtempSync(join(tmpdir(), 'loc-files-'));
        const png = join(files, 'ekran.png');
        writeFileSync(png, picture(240, 160));
        writeFileSync(join(files, 'kurallar.txt'), 'Tutarlar kuruş olmalı.\n');
        let saw = 0;
        k.script = (a) => { if (/You review a change/.test(a.user)) saw = Math.max(saw, a.images.length); return reviewer([f1])(a); };
        await open(k, dir);
        const box = notesBox(k);
        const chooser = w.waitForEvent('filechooser');
        await box.getByRole('button', { name: 'Add a file' }).click();
        await (await chooser).setFiles([png, join(files, 'kurallar.txt')]);
        await k.until(async () => (await box.locator('.attached .fchip, .files .fchip').count()) === 2, 'two files', 15_000);
        await w.getByLabel('Model for this review', { exact: true }).selectOption('beta');
        await check('the chosen model sees no pictures: said beside the note', () => soon(async () => has(await w.locator('main').innerText(), /(sees?|takes?) no pictures|cannot see|does not see/i)));
        await w.getByLabel('Model for this review', { exact: true }).selectOption('alfa');
        await box.getByLabel('Add a note to the review').fill('Ekrandaki gibi olmalı');
        await btn(box, 'Add note').click();
        await box.locator('.rvpnote', { hasText: 'Ekrandaki' }).waitFor({ timeout: 15_000 });
        const mark = k.asked.length;
        await review(k, { model: 'alfa' });
        await check('the model got the picture', () => saw > 0 || 'no picture in its requests');
        await check('and the text, or where it is', () => has(k.asked.slice(mark).map((a) => a.user).join('\n'), /kurallar\.txt|kuruş olmalı/));
        k.script = reviewer([f1]);
        await review(k, { model: 'beta' });
        await check('with the one that sees none the review says so', async () => has(await w.locator('.rvsection').innerText(), /picture|ekran\.png/i));
        await box.getByRole('button', { name: /^Delete note/ }).click();
        await box.locator('.rvpnote').waitFor({ state: 'detached', timeout: 10_000 });
      },
    },
    {
      name: 'English comments, a review skill of the project and its rules file: the agent is given them, the chips name the skill',
      features: ['local-language', 'local-skills', 'local-project-rules', 'local-summary'],
      own: { settings: { review: { language: 'English' } } },
      run: async (k, check) => {
        const { w } = k;
        const { dir } = await project(k, { commits: [[{ '.agents/skills/para/SKILL.md': '---\nname: para\ndescription: Money rules of this shop\ntags: [review]\nlanguages: [javascript]\n---\nAmounts are in kurus, never floats.\n', '.agents/skills/cpp-kural/SKILL.md': '---\nname: cpp-kural\ndescription: C++ rules\ntags: [review]\nlanguages: [cpp]\n---\nNo raw new.\n', 'AGENTS.md': 'Kural: fonksiyon adları TÜRKÇE-KURAL-77.\n', 'CLAUDE.md': 'Kural: fonksiyon adları TÜRKÇE-KURAL-77.\n' }, 'kurallar']], change: { 'src/sepet.js': WRONG } });
        k.script = (a) => (/found this:/.test(a.user) ? say('It is right.') : reviewer([finding('src/sepet.js', 3, 'major', 'The quantity is subtracted.')], 'The total is wrong.')(a));
        await open(k, dir);
        const [mark, log] = [k.asked.length, k.mock.log.length];
        await review(k);
        const first = k.asked.slice(mark).find((a) => /You review a change/.test(a.user))?.user ?? '';
        await check('it is told to write in English', () => has(first, /closing word in English/));
        await check('the project\'s skill for this language is in, the other is not', () => (/Amounts are in kurus/.test(first) && !/No raw new/.test(first)) || first.slice(-500));
        await check('the chips name it', async () => { const t = await w.locator('.rvfacts').innerText(); return (/para/.test(t) && !/cpp-kural/.test(t)) || t; });
        await check('the rules file of the project is known to the agent', () => k.mock.log.slice(log).some((r) => JSON.stringify(r.body).includes('TÜRKÇE-KURAL-77')) || 'in no request');
        await check('… once', () => { const t = JSON.stringify(k.mock.log.slice(log)[0]?.body ?? {}); return t.split('TÜRKÇE-KURAL-77').length - 1 <= 1 || `${t.split('TÜRKÇE-KURAL-77').length - 1} times in one request`; });
        const mark2 = k.asked.length;
        await btn(F(k, 1), 'Fix with AI').click();
        await inProject(k);
        await k.until(() => k.asked.slice(mark2).some((a) => /found this:/.test(a.user)), 'the weighing');
        await check('Fix with AI asks for English too', () => has(k.asked.slice(mark2).find((a) => /found this:/.test(a.user)).user, /Write your answer in English/));
        await k.ended(decodeURIComponent(await k.sid()));
      },
    },
    {
      name: 'A reviewer that looks things up without end: it is told to answer with what it has, and the review ends',
      features: ['local-lookups-limit', 'local-progress'],
      run: async (k, check) => {
        const { w } = k;
        const { dir } = await project(k, { change: { 'src/sepet.js': WRONG } });
        let most = 0;
        let told = false;
        k.script = (a) => {
          // (Qwen Code has a guard of its own: it ends a turn that goes in circles, and Kurultay goes on in the same conversation)
          if (!/You review a change/.test(a.all)) return undefined;
          if (!/You review a change/.test(a.user)) told = true;
          most = Math.max(most, a.step);
          if (told || /You have looked things up \d+ times/.test(a.all)) { told = true; return /Adet çıkarılıyor/.test(a.messages.map((m) => JSON.stringify(m.tool_calls ?? '')).join('')) ? say('Baktığım kadarıyla bir hata var.') : finding('src/sepet.js', 3, 'major', 'Adet çıkarılıyor.'); }
          return a.step > 90 ? say('Hâlâ bakıyorum.') : read(['src/sepet.js', 'src/kdv.js', 'src/eski.js', 'src/ad.js', 'test.js'][a.step % 5]);
        };
        await open(k, dir);
        await review(k, { ms: 180_000 });
        await check('it was told to stop looking', () => told || `${most} steps, never told`);
        await check('the review ends with what it has', async () => is([await pill(k), await w.locator('.lrf').count()], ['Findings open', 1]));
      },
    },
    {
      name: 'The agent tries to change a file and to run a command in a review: neither happens, nobody is asked',
      features: ['local-index-untouched', 'local-scope-uncommitted'],
      run: async (k, check) => {
        const { dir } = await project(k, { change: { 'src/sepet.js': WRONG } });
        const before = git(dir, 'status', '--porcelain');
        k.script = reviewer([write('src/sepet.js', SEPET)], 'Yazdım.');
        await open(k, dir);
        await review(k);
        await check('the file is as it was', () => k.fileOf('src/sepet.js', dir) === WRONG && git(dir, 'status', '--porcelain') === before);
        k.script = reviewer([run('touch iz.txt')], 'Çalıştırdım.');
        await review(k);
        await check('the command did not run', () => !existsSync(join(dir, 'iz.txt')));
        await check('nobody was asked', async () => (await k.asks().count()) === 0);
        await check('the review ended all the same', async () => /Reviewed|Findings open|Failed/.test(await pill(k)));
      },
    },
    {
      name: 'A Jira issue\'s work In project, reviewed locally: Apply goes to the issue\'s conversation, Commit asks its branch, the push ends the review',
      features: ['local-jira', 'local-made-in', 'local-push-ends', 'local-back'],
      own: true,
      run: async (k, check) => {
        const { w } = k;
        const u = ui(k);
        const dir = k.project;
        const key = 'APP-801';
        k.jira.add(key, 'Toplam yanlış', 'Sepet toplamını düzelt.');
        k.script = (a) => reviewer([f1, finding('src/ek.js', 1, 'nit', 'Kullanılmıyor.')])(a) ?? (/found this:/.test(a.user) ? say('Doğru, çıkarayım mı?') : a.user.includes(key) ? [write('src/sepet.js', WRONG), write('src/ek.js', 'export const ek = 1;\n')][a.step] ?? say('Yazdım.') : undefined);
        await u.runIssue(key, { where: 'local', place: 'project', mode: 'manual' });
        await k.issueIn(key, ['yours'], 90_000);
        const conv = (await k.issue(key)).session;
        await k.until(async () => !(await k.session(conv)).running, 'the turn');
        await k.again();
        await open(k, dir);
        await review(k);
        await btn(F(k, 1), 'Apply').click();
        await inProject(k);
        await check('the issue\'s conversation, also after a restart', async () => decodeURIComponent(await k.sid()) === conv || k.hash());
        await back(k);
        await btn(F(k, 2), 'Fix with AI').click();
        await inProject(k);
        await k.w.getByText('Doğru, çıkarayım mı?').waitFor({ timeout: 60_000 });
        await k.ended(conv);
        await check('the weighing is there too, by the issue\'s agent', async () => has(await k.w.locator('.turns').innerText(), new RegExp(key), /Doğru, çıkarayım mı\?/));
        await back(k);
        await btn(F(k, 2), 'Skip').click();
        await F(k, 2).locator('.pill', { hasText: 'Skipped' }).waitFor({ timeout: 10_000 });
        await F(k, 2);
        await k.go(`#/s/${encodeURIComponent(conv)}`);
        await k.sideTab('Git');
        const v = ui(k);
        await v.stage();
        const c = await v.commit('new');
        await check('Commit asks, the issue\'s branch is ready', () => (c.asked && c.name.includes(key)) || JSON.stringify(c));
        const p = await v.press('git.push');
        await check('the push ends the review', () => has(`${p.note} ${p.error}`, /The local review is done\./));
        await check('the branch on the server has the fix', () => git(k.host.bare, 'show', `${c.name}:src/sepet.js`) === SEPET.trim());
        void w;
      },
    },
    {
      name: 'git that does not answer: the screen says so, Stop works, and it goes on when git is back',
      features: ['local-slow-git', 'local-stop'],
      own: { env: { PATH: `${slow}:${process.env.PATH}` } },
      run: async (k, check) => {
        const { w } = k;
        const { dir } = await project(k, { change: { 'src/sepet.js': WRONG } });
        k.script = reviewer([f1]);
        writeFileSync(join(slow, 'hang'), '');
        try {
          await k.go(`#/review/local/${encodeURIComponent(dir)}`);
          await check('the screen opens in seconds and says that it reads the folder', () => soon(async () => has(await w.locator('.issuehead .rvsub').innerText({ timeout: 2000 }).catch(() => 'nothing yet'), /reading the folder …/), 15_000));
          const start = w.locator('section.card.lrscope').getByRole('button', { name: 'Review' });
          if (await start.isEnabled()) {
            await start.click();
            await w.locator('.issuehead .pill', { hasText: 'Reviewing' }).waitFor({ timeout: 15_000 });
            const t0 = Date.now();
            await w.getByRole('status', { name: 'Review progress' }).getByRole('button', { name: /^Stop/ }).click();
            await ended(k, 30_000);
            await check('Stop works while git hangs', () => Date.now() - t0 < 12_000 || `${Date.now() - t0} ms`);
          }
          if (agent === 'opencode') await check('after half a minute it says that git did not answer', () => soon(async () => has(await w.locator('.issuehead .rvsub').innerText(), /git did not answer in 30 s/), 45_000));
        } finally { rmSync(join(slow, 'hang'), { force: true }); }
        await k.go('#/home');
        await new Promise((r) => setTimeout(r, 500));
        await open(k, dir);
        await check('git is back: the branch and the files', () => soon(async () => has(await w.locator('.issuehead .rvsub').innerText(), /feature\/is-\d+ · 1 changed file/), 45_000));
        await review(k);
        await check('and it can be reviewed', async () => (await pill(k)) === 'Findings open' || pill(k));
      },
    },
    ...(agent === 'opencode' ? [{
      name: 'A file of more than 6000 changed lines: the cut is said, a finding behind it is not lost',
      features: ['local-long-file', 'local-large-change'],
      run: async (k, check) => {
        const { w } = k;
        const { dir } = await project(k, { change: { 'src/uzun.js': `${Array.from({ length: 6100 }, (_, i) => `export const u${i + 1} = ${i + 1};`).join('\n')}\n` } });
        k.script = ({ user, step }) => (/You review a change/.test(user) ? (/export const u6050 = /.test(user) && step === 0 ? finding('src/uzun.js', 6050, 'minor', 'Uzun dosyanın sonu.') : say('Bakıldı.')) : undefined);
        await open(k, dir);
        await review(k, { ms: 240_000 });
        const box = w.locator('details.lrfilebox[data-file="src/uzun.js"]');
        // (the line @@ is one of the 6000 that are shown)
        await check('it says how many lines are not shown', async () => has(await box.innerText(), /101 more lines of this file are not shown\./));
        await check('the finding behind the cut stands under the file', async () => (await box.locator('.lrf', { hasText: 'src/uzun.js:6050' }).count()) === 1);
        const t0 = Date.now();
        await btn(F(k, 1), 'Skip').click();
        await F(k, 1).locator('.pill', { hasText: 'Skipped' }).waitFor({ timeout: 10_000 });
        await check('the window stays quick', () => Date.now() - t0 < 2500 || `${Date.now() - t0} ms for a Skip`);
      },
    }] : []),
  ];
}
