// The Git panel beside a project session, with what each agent leaves in the folder – stage, commit, the branch's question,
// Push, Update project, Create merge / pull request – on GitLab, Azure DevOps and a server Kurultay has no token for.
// Every cell has a folder of its own (a fresh clone) in the same window. A cell says for which agents and servers it is:
// what the agent does is tried with all three, what only git or the server decides with one.
import { Buffer } from 'node:buffer';
import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { call, FIXED, git, NAMES, read, repo, run, say, write } from './kit.mjs';
import { ui } from './ui.mjs';

const ALL = ['opencode', 'qwen', 'claude'];
const ONE = ['opencode'];
const SERVERS = ['gitlab', 'azure'];
const EVERY = ['gitlab', 'azure', 'plain'];
const list = [];
const cell = (name, { agents = ALL, hosts = ['plain'], ...o }, runIt) => list.push({ name, agents, hosts, ...o, run: runIt });

export const cells = ({ agent, host = 'gitlab' }) => list.filter((c) => c.agents.includes(agent) && c.hosts.includes(host));

// ---------- what the cells are made of

let n = 0;
const tmp = (p) => mkdtempSync(join(tmpdir(), p));
const word = (k) => (k.host.kind === 'azure' ? 'pull request' : 'merge request');
const other = (k) => (k.host.kind === 'azure' ? /merge request|gitlab/i : /pull request|azure/i);
const same = (got, want) => JSON.stringify(got) === JSON.stringify(want) || `${JSON.stringify(got)} – not ${JSON.stringify(want)}`;
/** once it is so (a tick is seen at once, git is done a moment later) – else what it is */
const soon = async (fn, want, ms = 6000) => {
  let got;
  for (const end = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 100))) {
    got = same(await fn(), want);
    if (got === true || Date.now() > end) return got;
  }
};
const has = (text, re) => re.test(text ?? '') || `"${text}"`;
const put = (dir, files) => {
  for (const [p, c] of Object.entries(files)) {
    if (c === null) rmSync(join(dir, p), { force: true });
    else {
      mkdirSync(dirname(join(dir, p)), { recursive: true });
      writeFileSync(join(dir, p), c);
    }
  }
};
const me = (dir) => {
  git(dir, 'config', 'user.name', 'Deniz Test');
  git(dir, 'config', 'user.email', 'deniz@corp.local');
  return dir;
};
const commit = (dir, files, message) => {
  put(dir, files);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', message);
  return git(dir, 'rev-parse', 'HEAD');
};
/** the project is opened in the window (a folder of its own for a cell) */
const opened = async (k, dir) => {
  await k.call('projects.add', { path: dir });
  return dir;
};
/** a fresh clone of the server's repository, by the address the settings know */
async function folder(k, name = 'app') {
  const dir = join(tmp('kit-git-'), name);
  const auth = k.host.token && k.host.repoUrl.startsWith('http') ? ['-c', `http.extraHeader=Authorization: Basic ${Buffer.from(`me:${k.host.token}`).toString('base64')}`] : [];
  // (not with a call that waits: the server is this process)
  await promisify(execFile)('git', [...auth, 'clone', '-q', k.host.repoUrl, dir], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  return opened(k, me(dir));
}
/** a repository of the cell's own behind a file address – to do with its server what one likes */
async function ownServer(k, files = { 'README.md': '# app\n', 'src/math.js': '// math\nexport const add = (a, b) => a - b;\n' }, name = 'app') {
  const root = tmp('kit-srv-');
  const bare = join(root, 'srv.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', bare);
  git(bare, 'config', 'http.receivepack', 'true');
  return { root, bare, dir: await opened(k, seeded(join(tmp('kit-git-'), name), bare, files)) };
}
function seeded(dir, bare, files) {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  me(dir);
  commit(dir, files, 'init: app');
  git(dir, 'remote', 'add', 'origin', bare);
  git(dir, 'push', '-q', '-u', 'origin', 'main');
  git(dir, 'remote', 'set-head', 'origin', 'main');
  return dir;
}
/** a colleague commits on a branch of the server (the server's folder, not its address: it is this process) */
function mate(bare, branch, files, message, from = 'main') {
  const dir = join(tmp('kit-mate-'), 'w');
  git(tmpdir(), 'clone', '-q', bare, dir);
  git(dir, 'config', 'user.name', 'Ayşe Dev');
  git(dir, 'config', 'user.email', 'ayse@corp.local');
  const there = git(bare, 'for-each-ref', `refs/heads/${branch}`);
  git(dir, 'checkout', '-q', '-B', branch, there ? `origin/${branch}` : `origin/${from}`);
  const sha = commit(dir, files, message);
  git(dir, 'push', '-q', 'origin', branch);
  return sha;
}
const tip = (bare, branch) => git(bare, 'for-each-ref', '--format=%(objectname)', `refs/heads/${branch}`);
/** what the agent does for these words: its steps, then its answer */
const plan = (k, text, steps, end = 'Tamam, bitti.') => {
  (k.plans ??= []).unshift([text, steps, end]);
  k.script = (o) => {
    const p = k.plans.find(([t]) => o.user.includes(t));
    if (!p) return undefined;
    const at = typeof p[1] === 'function' ? p[1](o) : p[1][o.step];
    return at ?? say(p[2]);
  };
  return text;
};
/** how often the agent was asked with these words (0: its turn has not begun) */
const asked = (k, text) => k.asked.filter((a) => a.user.includes(text));
/** a session of this folder: the words sent; its id */
async function begin(k, dir, text, o = {}) {
  const { w } = k;
  // (the window may not have read its list of projects yet, with this one in it: then the box has another one – once more)
  for (let i = 0; ; i++) {
    await k.go('#/projects');
    await w.waitForTimeout(i ? 700 : 150);
    await k.go(`#/new/${encodeURIComponent(dir)}`);
    const ok = await w.waitForFunction((p) => document.querySelector('select[aria-label="Project"]')?.value === p, dir, { timeout: 2500 }).then(() => true, () => false);
    if (ok) break;
    if (i > 8) throw new Error(`the project ${dir} is not in the box: ${await w.evaluate(() => [...(document.querySelector('select[aria-label="Project"]')?.options ?? [])].map((x) => x.value).join(', '))}`);
  }
  if (o.agent) await w.getByLabel('Agent', { exact: true }).selectOption(o.agent);
  await w.getByLabel('Message').fill(text);
  await w.getByRole('button', { name: 'Send' }).click();
  await w.waitForFunction(() => location.hash.startsWith('#/s/'));
  return decodeURIComponent(await k.sid());
}
/** … which does one harmless thing, and its Git tab (for what only git and the panel decide) */
async function quiet(k, dir) {
  const text = plan(k, `Projeye bak ${++n}`, []);
  const id = await begin(k, dir, text);
  await k.ended(id);
  await k.sideTab('Git');
  await panel(k).waitFor({ timeout: 20_000 });
  return id;
}
const turn = async (k, id, text, steps, end) => {
  plan(k, text, steps, end);
  await k.send(text);
  await k.until(() => asked(k, text).length, 'the next turn');
  return k.ended(id);
};
const allowAll = (k) => k.answer(/^Allow all/);
/** commands are asked for until the turn is over: each allowed */
async function allowed(k, id) {
  const words = [];
  await k.until(async () => {
    const s = await k.session(id);
    if (!s.running) return true;
    if (await k.asks().count()) words.push(await allowAll(k).catch(() => ''));
    return false;
  }, 'the end of the turn', 90_000);
  await k.ended(id);
  return words;
}

// ---------- the panel, as a person sees it
const panel = (k) => k.w.locator('aside.details [data-git]');
const seen = (k) => k.w.evaluate(() => {
  const p = document.querySelector('aside.details .gitp');
  if (!p) return undefined;
  const t = (s) => p.querySelector(s)?.textContent.trim() ?? '';
  const b = (m) => { const x = p.querySelector(`[data-git-act="${m}"]`); return x ? { text: x.textContent.trim(), on: !x.disabled, title: x.title } : undefined; };
  return {
    branch: t('.gbname'), against: p.querySelector('.gbranchbtn')?.dataset.against ?? '', goes: t('[data-goes]'), flow: t('[data-flow-note]'),
    warns: [...p.querySelectorAll('.gwarn')].map((x) => x.textContent), note: t('[role=status]'), error: t('[role=alert]'),
    files: [...p.querySelectorAll('.gfile')].map((f) => ({ path: f.dataset.path, st: f.querySelector('.st').textContent, on: f.querySelector('input').checked, off: f.querySelector('input').disabled, rest: f.textContent.slice(f.querySelector('.st').textContent.length + f.querySelector('.p').textContent.length) })),
    commits: [...p.querySelectorAll('.gcommit .subj')].map((x) => x.textContent),
    commit: (() => { const x = [...p.querySelectorAll('.btn.primary')].find((y) => /^Commit/.test(y.textContent)); return x ? { text: x.textContent, on: !x.disabled } : undefined; })(),
    push: b('git.push'), create: b('git.request'), text: p.innerText,
  };
});
/** the panel once it is so (read anew until then) – else what it is */
async function shows(k, fn, ms = 15_000) {
  let s;
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 120))) {
    s = await seen(k);
    if (s && fn(s)) return true;
  }
  return JSON.stringify({ ...s, text: undefined });
}
const box = (k) => k.w.locator('.modal.ask');
/** something is pressed in the panel: what came of it – a question, a sign-in, a note or an error */
async function press(k, how, ms = 60_000) {
  const gp = panel(k);
  if (await gp.getByRole('alert').count()) {
    await gp.getByRole('button', { name: 'Refresh' }).click();
    await gp.getByRole('alert').waitFor({ state: 'detached', timeout: 10_000 }).catch(() => undefined);
  }
  await k.w.evaluate(() => document.querySelectorAll('aside.details .gitp').forEach((e) => (e.dataset.old = '1')));
  if (typeof how === 'string') await gp.locator(`[data-git-act="${how}"]`).click();
  else await how();
  return outcome(k, ms);
}
const outcome = (k, ms = 60_000) => k.until(() => k.w.evaluate(() => {
  const q = document.querySelector('.modal.ask');
  if (q) return { asked: true, words: q.innerText, error: q.querySelector('[role=alert]')?.textContent ?? '', note: '' };
  const p = document.querySelector('aside.details .gitp');
  if (!p || p.dataset.old) return undefined;
  const note = p.querySelector('[role=status]')?.textContent ?? '';
  const error = p.querySelector('[role=alert]')?.textContent ?? '';
  const creds = p.querySelector('.gcreds')?.textContent ?? '';
  return note || error || creds ? { note, error, creds } : undefined;
}), 'what the panel says', ms);
/** the branch's question answered; what came then */
async function answer(k, { stay, name, into, ok = true } = {}) {
  const dlg = box(k);
  if (into) await dlg.getByRole('combobox').selectOption(into).catch(async () => { await dlg.locator('select').selectOption(into, { force: true }); });
  if (stay) await dlg.locator('[data-to="stay"]').check();
  else if (name) {
    if (!(await dlg.locator('[data-to="branch"]').isChecked())) await dlg.locator('[data-to="branch"]').check();
    await dlg.getByLabel('Branch', { exact: true }).fill(name);
  }
  await k.w.evaluate(() => document.querySelectorAll('aside.details .gitp').forEach((e) => (e.dataset.old = '1')));
  const was = await dlg.elementHandle();
  await dlg.locator('footer button').nth(ok ? 1 : 0).click();
  await was.waitForElementState('hidden', { timeout: 20_000 }).catch(() => undefined);
  return ok ? outcome(k) : undefined;
}
const tick = async (k, ...paths) => {
  for (const p of paths) {
    await panel(k).getByLabel(`Stage ${p}`, { exact: true }).click({ timeout: 15_000 });
    await shows(k, (s) => s.files.some((f) => f.path === p && f.on) || s.error, 10_000);
  }
};
/** tick, write, Commit – `pick`: the answer to the branch's question */
async function commits(k, paths, text, pick) {
  if (paths) await tick(k, ...paths);
  else {
    await panel(k).getByRole('button', { name: 'Stage all' }).click();
    const all = await shows(k, (s) => s.commit?.on && s.files.every((f) => f.on || f.off), 10_000);
    if (all !== true) throw new Error(`Stage all did not take all: ${all}`);
  }
  await panel(k).getByLabel('Commit text', { exact: true }).fill(text);
  const r = await press(k, () => panel(k).locator('.btn.primary', { hasText: /^Commit/ }).click());
  if (pick && !r.asked) throw new Error(`Commit asked for no branch: ${JSON.stringify(r)}; the text box has "${await panel(k).getByLabel('Commit text', { exact: true }).inputValue()}"`);
  return r.asked && pick ? { ...(await answer(k, pick)), asked: true, words: r.words } : r;
}
const menu = (k) => k.w.getByRole('menu', { name: 'Branch' });
async function openMenu(k) {
  await panel(k).locator('.gbranchbtn').click();
  await menu(k).locator('[role=menuitemradio]').first().waitFor({ timeout: 10_000 });
  return menu(k);
}
const fromMenu = async (k, name, role = 'menuitem') => { await (await openMenu(k)).getByRole(role, { name, exact: typeof name === 'string' }).click(); };
const staged = (dir) => git(dir, 'diff', '--cached', '--name-only', '-z').split('\0').filter(Boolean).sort();
/** git's own list of what is changed */
const changed = (dir) => git(dir, '-c', 'core.quotepath=off', 'status', '--porcelain', '-uall').split('\n').filter(Boolean).map((l) => l.trim().replace(/^\S+\s+/, '')).sort();
const requests = (k, branch) => (k.host.az ? k.host.az.prs.filter((p) => p.branch === branch).map((p) => ({ n: p.id, title: p.title, into: p.target, body: p.description ?? '', state: p.status })) : Object.values(k.world.gitlab.mrs).filter((m) => m.branch === branch).map((m) => ({ n: m.iid, title: m.title, into: m.target, body: m.description ?? '', state: m.state ?? 'opened' })));
/** the server refuses a push to this branch, by its own words; the way to take it back */
function refuses(k, branch) {
  if (k.host.az) {
    k.host.az.refusePush = 'TF402455: Pushes to this branch are not permitted; you must use a pull request to update this branch.';
    return { re: /TF402455: Pushes to this branch are not permitted/, off: () => (k.host.az.refusePush = undefined) };
  }
  return hook(k.host.bare, 'pre-receive', `while read old new ref; do [ "$ref" = "refs/heads/${branch}" ] && { echo "GitLab: You are not allowed to push code to protected branches on this project." >&2; exit 1; }; done; exit 0`, /You are not allowed to push code to protected branches on this project/);
}
function hook(gitDir, name, script, re) {
  const file = join(gitDir, 'hooks', name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `#!/bin/sh\n${script}\n`);
  chmodSync(file, 0o755);
  return { re, off: () => rmSync(file, { force: true }) };
}

// ====================================================================================================================
// what the agent does in the folder: with all three

cell('The agent writes files: the panel lists exactly them, one and all are staged, the commit asks for a branch, push, request, one more push', { hosts: EVERY, features: ['git-tab-open', 'git-files-list', 'git-stage-one', 'git-stage-all', 'git-commit-text', 'git-message-model', 'git-commit-first-asks', 'git-branch-line', 'git-push', 'git-create-mr', 'git-create-mr-off', 'git-commit-next', 'git-show-commit', 'git-server-names', 'git-busy-lock', 'git-open-mr-link'] }, async (k, check) => {
  const dir = await folder(k);
  const W = word(k);
  const T = `src/Ödeme özeti ${++n}.js`;
  const branch = `fix/toplama-${n}`;
  const text = plan(k, `Toplamayı düzelt ${n}`, [write('src/math.js', FIXED), write(T, 'export const ozet = "şıkça";\n'), run('node test.js')], 'Toplama düzeldi.');
  const id = await begin(k, dir, text);
  // it asks before the command: nothing can be committed meanwhile
  await k.asks().waitFor({ timeout: 60_000 });
  await k.sideTab('Git');
  await check('while the agent waits for an answer the panel is locked, and says why', () => shows(k, (s) => s.warns.some((x) => /A session works in this folder/.test(x)) && s.files.length === 2 && s.files.every((f) => f.off) && !s.commit.on && !s.push.on && !s.create.on && !/Stage all/.test(s.text)));
  await check('and the core takes no commit then', () => k.call('git.stage', { project: dir, session: id, paths: ['src/math.js'], on: true }).then(() => 'it staged', (e) => has(e.message, /a session works in this folder/)));
  await k.answer('Allow');
  await k.ended(id);
  await check('free again by itself once the turn is over', () => shows(k, (s) => !s.warns.length && s.files.every((f) => !f.off)));
  await check('the files are those the agent wrote, and none of its own', async () => same((await seen(k)).files.map((f) => `${f.st} ${f.path}`).sort(), ['M src/math.js', `? ${T}`].sort()));
  await check('as git says', () => same(changed(dir).map((x) => x.replace(/^"|"$/g, '')).sort(), ['src/math.js', T].sort()));
  // one on, off; then all
  await tick(k, T);
  await check('ticked: staged, only this one', () => soon(() => staged(dir), [T]));
  await panel(k).getByLabel(`Stage ${T}`, { exact: true }).click();
  await shows(k, (s) => s.files.every((f) => !f.on));
  await check('the tick taken away: not staged any more, the file is still there', () => soon(() => [staged(dir), existsSync(join(dir, T))], [[], true]));
  await panel(k).getByRole('button', { name: 'Stage all' }).click();
  await check('Stage all: both staged, the button goes', () => shows(k, (s) => s.files.every((f) => f.on) && s.commit.text === 'Commit 2 files' && !/Stage all/.test(s.text)));
  // the message by a model, then as the person writes it
  await panel(k).getByRole('button', { name: 'Write it with the agent' }).click();
  const box1 = panel(k).getByLabel('Commit text', { exact: true });
  await check('a model writes the message', () => k.until(async () => (await box1.inputValue()) === 'fix: add the two numbers', 'the message', 20_000));
  await box1.fill('fix: toplama düzeldi\n\nÇıkarma yapıyordu.');
  const q = await press(k, () => panel(k).locator('.btn.primary', { hasText: /^Commit/ }).click());
  await check('the first commit asks on which branch, a new one chosen', async () => (q.asked && /Commit 2 files: on which branch\?/.test(q.words) && (await box(k).locator('[data-to="branch"]').isChecked())) || JSON.stringify(q));
  await check('the window speaks of this server\'s request only', () => (q.words.includes(W) && !other(k).test(q.words)) || q.words);
  await check('a ready name from the message', async () => same(await box(k).getByLabel('Branch', { exact: true }).inputValue(), 'fix/toplama-duzeldi'));
  await answer(k, { ok: false });
  await check('Cancel: nothing is committed, the ticks and the text stay', async () => same([git(dir, 'log', '-1', '--format=%s') !== 'fix: toplama düzeldi', staged(dir).length, await box1.inputValue()], [true, 2, 'fix: toplama düzeldi\n\nÇıkarma yapıyordu.']));
  await press(k, () => panel(k).locator('.btn.primary', { hasText: /^Commit/ }).click());
  const c = await answer(k, { name: branch });
  await check('committed on the new branch, main as it was', () => same([git(dir, 'branch', '--show-current'), git(dir, 'log', '-1', '--format=%B'), git(dir, 'rev-list', '--count', `main..${branch}`), /^Committed [0-9a-f]+ on /.test(c.note)], [branch, 'fix: toplama düzeldi\n\nÇıkarma yapıyordu.', '1', true]));
  await check('under the branch: where it goes; Push 1 and Create can be pressed', () => shows(k, (s) => s.branch === branch && /^Goes into main · Change$/.test(s.goes) && s.push.text === 'Push 1' && s.push.on && s.create.on && s.create.text === `Create ${W}`));
  await check('the branch stands under the message box too', () => k.w.locator('.projchip').filter({ hasText: branch }).first().waitFor({ timeout: 10_000 }).then(() => true));
  const r = await press(k, 'git.request');
  const on = requests(k, branch);
  if (k.plain) await check('no token: pushed, and said to open it on the server', () => has(r.note, /^Pushed .* – open its merge request on the server/));
  else {
    await check(`one ${W} on the server: its branch, its target, the commit's words`, () => same(on.map((x) => [x.title, x.into, x.body.trim()]), [['fix: toplama düzeldi', 'main', 'Çıkarma yapıyordu.']]));
    await check('the panel says its number', () => has(r.note, new RegExp(`^!${on[0]?.n} opened into main`)));
    await check('under the branch: its number and target, no Change; Create is off and says why', () => shows(k, (s) => s.goes === `!${on[0]?.n} into main` && !s.create.on && s.create.title === `Already has a ${W}: Push updates it.` && s.flow === s.create.title));
  }
  await check('the server has the commit', () => same(tip(k.host.bare, branch), git(dir, 'rev-parse', 'HEAD')));
  await check('nothing left to push', () => shows(k, (s) => !s.push.on && s.push.title === 'Everything is on the server'));
  // one more turn: two files, one of them committed
  await k.sideTab('Session');
  await turn(k, id, `Belgele ${n}`, [write('README.md', `# app\n\n${branch}\n`), write(`docs/not-${n}.md`, 'not\n')]);
  await k.sideTab('Git');
  await shows(k, (s) => s.files.length === 2);
  const c2 = await commits(k, ['README.md'], 'docs: toplama');
  await check('the next commit asks nothing, and takes the ticked file only', () => same([c2.asked ?? false, git(dir, 'show', '--name-only', '--format=', 'HEAD'), changed(dir)], [false, 'README.md', [`docs/not-${n}.md`]]));
  const p2 = await press(k, 'git.push');
  await check('Push asks nothing and sends it', () => same([p2.asked ?? false, p2.error, tip(k.host.bare, branch)], [false, '', git(dir, 'rev-parse', 'HEAD')]));
  await check(`still one ${W}, main on the server untouched by it`, () => same([requests(k, branch).length, git(k.host.bare, 'rev-list', '--count', `${git(dir, 'merge-base', 'main', branch)}..main`)], [k.plain ? 0 : 1, '0']));
  // a commit opens in the window
  await panel(k).locator('.gcommit', { hasText: 'fix: toplama düzeldi' }).click();
  const dlg = k.w.getByRole('dialog', { name: 'fix: toplama düzeldi' });
  await check('a commit of the list shows what it changed', async () => { await dlg.waitFor({ timeout: 10_000 }); const t = await dlg.innerText(); return (/Ödeme özeti/.test(t) && /a \+ b/.test(t)) || t.slice(0, 300); });
  await dlg.getByRole('button', { name: 'Close' }).click();
  await check('nowhere in the panel the other server\'s words', async () => { const t = (await seen(k)).text + (await panel(k).innerHTML()); const m = new RegExp(other(k).source, 'i').exec(t); return !m || `"${m[0]}" in ${t.slice(Math.max(0, m.index - 80), m.index + 80)}`; });
});

cell('The commits stay on main: Push is refused by the server (a protected branch), nothing is lost; Change gives the work its own branch', { hosts: EVERY, features: ['git-push-protected', 'git-commit-first-asks', 'git-change-where', 'git-create-mr-off', 'git-branch-line'] }, async (k, check) => {
  const dir = await folder(k);
  const W = word(k);
  const file = `src/korumali-${++n}.js`;
  const text = plan(k, `Yeni dosya yaz ${n}`, [write(file, 'export const x = 1;\n')]);
  const id = await begin(k, dir, text);
  await k.ended(id);
  await k.sideTab('Git');
  await shows(k, (s) => s.files.length === 1);
  const main = tip(k.host.bare, 'main');
  const c = await commits(k, [file], 'feat: korumalı', { stay: true });
  await check('staying on main says what that means', () => has(c.words, new RegExp(`Stay on main – no ${W}, Push sends it straight there`)));
  await check('straight to main: no request can be made, and why', () => shows(k, (s) => s.goes === 'Straight to main · Change' && s.push.text === 'Push 1' && !s.create.on && s.create.title === `Commits go straight to main: no ${W}.`));
  const no = refuses(k, 'main');
  try {
    const p = await press(k, 'git.push');
    await check('the server\'s own reason is shown', () => has(p.error, no.re));
    await check('the commit is still here and Push can be pressed again; the server has nothing', async () => same([git(dir, 'log', '-1', '--format=%s'), (await seen(k)).push.on, tip(k.host.bare, 'main')], ['feat: korumalı', true, main]));
    const q = await press(k, () => panel(k).locator('[data-goes]').getByRole('button', { name: 'Change' }).click());
    await check('Change asks for the branch, with "stay" chosen', async () => (q.asked && /The branch of this work/.test(q.words) && (await box(k).locator('[data-to="stay"]').isChecked())) || JSON.stringify(q));
    await box(k).locator('[data-to="branch"]').check();
    await box(k).getByLabel('Branch', { exact: true }).fill(`feat/korumali-${n}`);
    await box(k).locator('footer button').nth(1).click();
    await check('the work has its own branch now, and goes into main', () => shows(k, (s) => s.branch === `feat/korumali-${n}` && s.goes === 'Goes into main · Change' && s.create.on));
  } finally {
    // (Azure's stand-in refuses every branch: the policy is main's only)
    if (k.host.az) no.off();
  }
  try {
    const p = await press(k, 'git.push');
    await check('its branch goes to the server, main has nothing of it', () => same([p.error, tip(k.host.bare, `feat/korumali-${n}`), tip(k.host.bare, 'main')], ['', git(dir, 'rev-parse', 'HEAD'), main]));
  } finally {
    no.off();
  }
});

cell('The agent makes a branch and commits by itself: the panel follows, Push asks once, its request has the commit\'s words', { hosts: EVERY, features: ['session-agent-uses-git', 'git-branch-head', 'git-auto-look', 'git-push', 'git-commit-first-asks', 'git-create-mr'] }, async (k, check) => {
  const dir = await folder(k);
  const W = word(k);
  const b = `ajan/kendi-${++n}`;
  const text = plan(k, `Kendin commit et ${n}`, [run(`git switch -c ${b}`), write(`src/kendi-${n}.js`, 'export const k = 1;\n'), run('git add -A && git commit -q -m "feat: ajanın işi" -m "Co-Authored-By: Agent <agent@corp.local>"')]);
  const id = await begin(k, dir, text);
  const words = await allowed(k, id);
  await check('its first git command was asked, with the command in the question', () => has(words[0], /git switch -c/));
  await k.sideTab('Git');
  await check('the panel and the message box are on the agent\'s branch', async () => { const r = await shows(k, (s) => s.branch === b && !s.files.length && s.against === 'no upstream' && s.commits[0] === 'feat: ajanın işi'); await k.w.locator('.projchip').filter({ hasText: b }).first().waitFor({ timeout: 10_000 }); return r; });
  await check('the commit is not on the server: Push 1, which will ask', () => shows(k, (s) => s.push.text === 'Push 1' && s.push.on && /you are asked on which branch/.test(s.push.title)));
  const q = await press(k, 'git.push');
  await check('it asks, staying on the agent\'s branch chosen', async () => (/Push 1 commit: on which branch\?/.test(q.words) && q.words.includes(`Stay on ${b} – Push sends it there, its ${W} goes into main`) && (await box(k).locator('[data-to="stay"]').isChecked())) || JSON.stringify(q));
  const p = await answer(k, { stay: true });
  await check('pushed under its own name', () => same([p.error, tip(k.host.bare, b)], ['', git(dir, 'rev-parse', 'HEAD')]));
  const r = await press(k, 'git.request');
  await check('Create asks nothing any more', () => !r.asked || r.words);
  if (!k.plain) {
    await check(`the ${W} has the agent's commit as its name, the rest as its text`, () => same(requests(k, b).map((x) => [x.title, x.into, x.body.trim().split('\n')[0]]), [['feat: ajanın işi', 'main', 'Co-Authored-By: Agent <agent@corp.local>']]));
    // (Claude Code's own line is turned off in the settings Kurultay gives it)
    await check('the agent\'s program does not sign the person\'s commit by itself', () => { const t = git(dir, 'log', '-1', '--format=%B'); const notes = git(dir, 'for-each-ref', '--format=%(refname)', 'refs/notes'); return (!/Qwen-Coder|noreply@anthropic|opencode\.ai/i.test(t) && !notes) || `${t} ${notes}`; });
  }
  // a second turn that commits again on its branch: nothing is asked
  await k.sideTab('Session');
  plan(k, `Bir daha ${n}`, [write(`src/kendi-${n}.js`, 'export const k = 2;\n'), run('git commit -qam "fix: ajan yine"')]);
  await k.send(`Bir daha ${n}`);
  await k.until(() => asked(k, `Bir daha ${n}`).length, 'the next turn');
  await allowed(k, id);
  await k.sideTab('Git');
  await shows(k, (s) => s.push.text === 'Push 1');
  const p2 = await press(k, 'git.push');
  await check('the agent\'s next commit goes without a question', () => same([p2.asked ?? false, p2.error, tip(k.host.bare, b)], [false, '', git(dir, 'rev-parse', 'HEAD')]));
});

cell('The agent pushes by itself: to a server with a sign-in it cannot, and the person pushes; to one without, the panel says everything is there', { hosts: EVERY, features: ['session-agent-uses-git', 'git-push', 'session-git-signin'] }, async (k, check) => {
  const dir = await folder(k);
  const b = `ajan/iter-${++n}`;
  const text = plan(k, `Gönder ${n}`, [run(`git switch -q -c ${b}`), write(`src/iter-${n}.js`, 'export const i = 1;\n'), run('git add -A && git commit -q -m "feat: ajan gönderir"'), run(`GIT_TERMINAL_PROMPT=0 git push -u origin ${b}`), run('node -e "console.log(\'token:\' + Object.entries(process.env).filter(([, v]) => v.includes(process.argv[1])).map(([k]) => k).join())" glpat-te')], 'Denedim.');
  const id = await begin(k, dir, text);
  await allowed(k, id);
  const said = asked(k, text);
  await check('the server\'s token is not in the agent\'s environment', () => has(said.at(-1)?.last, /token:\s*($|\n)/));
  await k.sideTab('Git');
  if (k.host.repoUrl.startsWith('http')) {
    await check('the agent could not push: it has no sign-in', () => same([tip(k.host.bare, b), /could not read Username|Authentication failed|terminal prompts disabled/.test(said.map((a) => a.last).join('\n'))], ['', true]));
    await press(k, 'git.push');
    const p = await answer(k, { stay: true });
    await check('the person\'s Push sends it, with the token of Settings', () => same([p.error, p.creds, tip(k.host.bare, b)], ['', '', git(dir, 'rev-parse', 'HEAD')]));
  } else {
    await check('the agent\'s push arrived', () => same(tip(k.host.bare, b), git(dir, 'rev-parse', 'HEAD')));
    await check('the panel says that everything is on the server', () => shows(k, (s) => s.branch === b && s.against === `↑0 ↓0 origin/${b}` && !s.push.on && s.push.title === 'Everything is on the server'));
  }
});

cell('Stop in the middle of a command: the panel is locked until then, free after it, and the next commit works', { features: ['git-busy-lock', 'git-locks-windows', 'git-commit-next'] }, async (k, check) => {
  const { dir } = await ownServer(k);
  const text = plan(k, `Uzun iş ${++n}`, [write('src/uzun.js', 'export const u = 1;\n'), run('node -e "setTimeout(() => {}, 120000)"')]);
  const id = await begin(k, dir, text);
  await k.answer('Allow');
  await k.sideTab('Git');
  await check('locked while the command runs', () => shows(k, (s) => s.warns.some((x) => /A session works/.test(x)) && !s.commit.on));
  const m = await openMenu(k);
  await check('the menu\'s entries are off, the branches too', async () => same(await m.locator('.selopt').evaluateAll((x) => x.filter((e) => e.getAttribute('aria-disabled') !== 'true').map((e) => e.textContent)), ['main']));
  await k.w.keyboard.press('Escape');
  // looking is possible
  await panel(k).locator('.gfile[data-path="src/uzun.js"] button.p').click();
  const d = k.w.getByRole('dialog', { name: /^Changes/ });
  await check('looking at a change stays possible', () => d.getByText('export const u = 1;').first().waitFor({ timeout: 10_000 }).then(() => true));
  await k.w.keyboard.press('Escape');
  await k.w.locator('[data-stop]').click();
  await k.ended(id);
  await check('free again after Stop, without a click', () => shows(k, (s) => !s.warns.length && s.files.length === 1 && !s.files[0].off, 20_000));
  const c = await commits(k, ['src/uzun.js'], 'feat: uzun', { stay: true });
  await check('the commit works', () => same([c.error, git(dir, 'log', '-1', '--format=%s'), git(dir, 'status', '--porcelain')], ['', 'feat: uzun', '']));
});

cell('The server is ahead before a turn: Pull, and the agent works on the pulled files; Go on as it is; a change in the way; then Update project', { hosts: EVERY, features: ['session-branch-behind', 'git-warnings', 'git-update-project', 'git-branch-head'] }, async (k, check) => {
  // (the branch is compared before the first turn in a folder, and then every half an hour: a folder for each answer)
  const [dir, dir2, dir3] = [await folder(k), await folder(k), await folder(k)];
  const f = `docs/ekip-${++n}.md`;
  const bar = k.w.locator('main');
  const text = plan(k, `Ekibin notunu oku ${n}`, [read(f)], 'Okudum.');
  mate(k.host.bare, 'main', { [f]: 'Ayşe yazdı\n', 'README.md': `# app\n\nEkip ${n}\n` }, `docs: ekip ${n}`);
  const id = await begin(k, dir, text);
  await bar.getByRole('button', { name: 'Pull', exact: true }).waitFor({ timeout: 60_000 });
  await check('asked before the agent begins: how many commits, and what Pull does', async () => { const t = await bar.innerText(); return (/origin\/main has 1 commit your branch main does not have\. Pull it first\?/.test(t) && asked(k, text).length === 0) || `${asked(k, text).length} ${t.slice(-500)}`; });
  await bar.getByRole('button', { name: 'Pull', exact: true }).click();
  await k.until(() => asked(k, text).length, 'the turn');
  await k.ended(id);
  await check('pulled, and the agent read the pulled file', () => same([existsSync(join(dir, f)), /Ayşe yazdı/.test(asked(k, text).at(-1)?.last ?? ''), git(dir, 'rev-parse', 'HEAD')], [true, true, tip(k.host.bare, 'main')]));
  await check('the turn ran once', async () => same((await k.session(id)).turns.length, 1));
  // as it is
  const t2 = plan(k, `Olduğu gibi bak ${n}`, [], 'Baktım.');
  const id2 = await begin(k, dir2, t2);
  await bar.getByRole('button', { name: 'Go on as it is' }).click({ timeout: 60_000 });
  await k.until(() => asked(k, t2).length, 'the turn');
  await k.ended(id2);
  await k.sideTab('Git');
  await check('Go on as it is: nothing was pulled, and the panel says what is missing', async () => { const r = await shows(k, (s) => s.warns.includes('1 commit on the server you do not have') && s.against === '↑0 ↓1 origin/main'); return existsSync(join(dir2, f)) ? 'it was pulled' : r; });
  put(dir2, { 'README.md': 'benim değişikliğim\n' });
  const u = await press(k, () => fromMenu(k, 'Update project'));
  await check('Update project with a change in the way: git\'s reason, the person\'s change is kept', () => (/README\.md/.test(u.error) && k.fileOf('README.md', dir2) === 'benim değişikliğim\n') || JSON.stringify(u));
  git(dir2, 'checkout', '-q', '--', 'README.md');
  mate(k.host.bare, 'main', { [`docs/ekip-${n}b.md`]: 'iki\n' }, `docs: ekip ${n}b`);
  await shows(k, (s) => !s.files.length);
  const ok = await press(k, () => fromMenu(k, 'Update project'));
  await check('with nothing in the way Update project brings both commits', () => same([ok.error, git(dir2, 'rev-parse', 'HEAD'), /2 commit/.test(ok.note)], ['', tip(k.host.bare, 'main'), true]));
  const again = await press(k, () => fromMenu(k, 'Update project'));
  await check('once more: up to date', () => has(again.note, /up to date/));
  await k.sideTab('Session');
  await turn(k, id2, `Şimdi oku ${n}`, [read(`docs/ekip-${n}b.md`)]);
  await check('the next turn of the session reads what came', () => has(asked(k, `Şimdi oku ${n}`).at(-1)?.last, /iki/));
  // a change in the way of Pull
  put(dir3, { 'README.md': 'benim değişikliğim\n' });
  const t3 = plan(k, `Yolda değişiklik ${n}`, [], 'Peki.');
  const id3 = await begin(k, dir3, t3);
  await bar.getByRole('button', { name: 'Pull', exact: true }).click({ timeout: 60_000 });
  await k.until(() => asked(k, t3).length, 'the turn');
  await k.ended(id3);
  await check('Pull with a change in the way: said that it could not, the turn goes on, the change is kept', async () => { const log = JSON.stringify((await k.session(id3)).turns.at(-1).log); return (/could not pull origin\/main/.test(log) && k.fileOf('README.md', dir3) === 'benim değişikliğim\n') || log.slice(0, 500); });
});

cell('Branch and server have diverged before a turn: Stop starts no agent and the message can be sent again; Go on works as it is; Push and Update say what to do', { hosts: ['plain', 'gitlab'], features: ['session-branch-diverged', 'git-warnings', 'git-push-behind', 'git-update-project'] }, async (k, check) => {
  const dir = await folder(k);
  ++n;
  const mine = commit(dir, { [`src/ben-${n}.js`]: '1\n' }, `feat: ben ${n}`);
  const theirs = mate(k.host.bare, 'main', { [`src/o-${n}.js`]: '2\n' }, `feat: o ${n}`);
  const text = plan(k, `Ayrışmış iş ${n}`, [write(`src/ajan-${n}.js`, '3\n')]);
  const id = await begin(k, dir, text);
  const main = k.w.locator('main');
  await main.getByRole('button', { name: 'Go on as it is' }).waitFor({ timeout: 60_000 });
  await check('it says how many commits are on each side', async () => has(await main.innerText(), /Your branch main and origin\/main have diverged: 1 commit only on yours, 1 commit only on origin\/main/));
  // (the question's own Stop, not the one of the turn)
  await main.locator('.result.wait, .ask, [role=group]').getByRole('button', { name: 'Stop', exact: true }).last().click();
  await k.ended(id);
  await check('stopped: the agent was not asked, and nothing was merged', () => same([asked(k, text).length, git(dir, 'rev-parse', 'HEAD')], [0, mine]));
  await check('the reason is said', async () => has(await main.innerText(), /have diverged – merge or rebase them/));
  await check('said once, not "Stopped: stopped: …"', async () => { const t = await main.innerText(); return !/stopped: stopped:/i.test(t) || /[^\n]*stopped: stopped:[^\n]*/i.exec(t)[0]; });
  await check('the message stays in the conversation', async () => (await main.innerText()).includes(text));
  await k.w.getByLabel('Message').fill(text);
  await k.w.getByRole('button', { name: 'Send' }).click();
  await main.getByRole('button', { name: 'Go on as it is' }).click({ timeout: 60_000 });
  await k.until(() => asked(k, text).length, 'the turn');
  await k.ended(id);
  await k.sideTab('Git');
  await check('went on, nothing merged by itself; the panel says it', async () => { const r = await shows(k, (s) => s.warns.some((x) => /have diverged – merge or rebase them yourself/.test(x)) && s.against === '↑1 ↓1 origin/main' && s.files.length === 1); return git(dir, 'rev-parse', 'HEAD') === mine ? r : 'merged'; });
  let p = await press(k, 'git.push');
  if (p.asked) p = await answer(k, { stay: true });
  await check('Push: the server has commits this branch does not have – nobody\'s commit is lost', () => (/the server has commits your branch does not have – pull first/.test(p.error) && tip(k.host.bare, 'main') === theirs) || JSON.stringify(p));
  const u = await press(k, () => fromMenu(k, 'Update project'));
  await check('Update project: refused, and what to do', () => (!!u.error && /diverged|merge|rebase/i.test(u.error) && git(dir, 'rev-parse', 'HEAD') === mine) || JSON.stringify(u));
});

cell('Git asks for a sign-in before a turn: wrong, right, the password is nowhere; the panel uses it; Skip starts the turn', { features: ['session-git-signin', 'git-signin-https'] }, async (k, check) => {
  const { gitHttpServer } = await import(join(repo, 'dist', 'test', 'git-http-server.js'));
  const own = await ownServer(k);
  const srv = await gitHttpServer(own.root, 'deniz', 'gizli-Parola-9');
  try {
    const url = `${srv.url}/srv.git`;
    git(own.dir, 'remote', 'set-url', 'origin', url);
    const text = plan(k, `Girişli depo ${++n}`, [write('src/yeni.js', '1\n'), run('node -e "console.log(\'env:\' + JSON.stringify(process.env).includes(\'gizli-Parola\'))"')]);
    const id = await begin(k, own.dir, text);
    const creds = k.w.getByRole('group', { name: 'Git credentials' });
    await creds.waitFor({ timeout: 60_000 });
    await check('asked in the conversation, before the agent begins', async () => (/127\.0\.0\.1 asks for a user name and password/.test(await creds.innerText()) && !asked(k, text).length) || (await creds.innerText()));
    await creds.getByLabel('Git user name').fill('deniz');
    await creds.getByLabel('Git password or token').fill('yanlış');
    await creds.getByRole('button', { name: 'Fetch' }).click();
    await creds.getByText('That did not work.').waitFor({ timeout: 30_000 });
    await check('wrong: asked again, the name stays, the password is empty', async () => same([await creds.getByLabel('Git user name').inputValue(), await creds.getByLabel('Git password or token').inputValue()], ['deniz', '']));
    await creds.getByLabel('Git password or token').fill('gizli-Parola-9');
    await creds.getByLabel('Git password or token').press('Enter');
    await allowed(k, id);
    await check('the turn ran, once', async () => same([(await k.session(id)).turns.length, existsSync(join(own.dir, 'src/yeni.js'))], [1, true]));
    await check('the password is not in the agent\'s environment', () => has(asked(k, text).at(-1)?.last, /env:false/));
    await check('nor in the conversation, nor in any file of Kurultay or the repository', () => { const at = grep([k.home, join(own.dir, '.git')], 'gizli-Parola-9'); return !at.length || at.join(', '); });
    await k.sideTab('Git');
    const c = await commits(k, null, 'feat: girişli', { stay: true });
    const p = await press(k, 'git.push');
    await check('the panel\'s Push asks no more', () => same([c.error, p.creds, p.error, tip(own.bare, 'main')], ['', '', '', git(own.dir, 'rev-parse', 'HEAD')]));
    // another server: skipped
    const two = await ownServer(k);
    const srv2 = await gitHttpServer(two.root, 'deniz', 'baska-Parola-7');
    try {
      git(two.dir, 'remote', 'set-url', 'origin', `${srv2.url}/srv.git`);
      const t2 = plan(k, `Atla ${n}`, [write('src/atla.js', '1\n')]);
      const id2 = await begin(k, two.dir, t2);
      await creds.getByRole('button', { name: 'Skip' }).click({ timeout: 60_000 });
      await k.until(() => asked(k, t2).length, 'the turn');
      await k.ended(id2);
      await check('Skip: the turn runs without the fetch', async () => has(JSON.stringify((await k.session(id2)).turns.at(-1).log), /you skipped the credentials/));
      await k.sideTab('Git');
      await commits(k, null, 'feat: atla', { name: `feat/atla-${n}` });
      const q = await press(k, 'git.push');
      await check('the panel asks when it has to push', () => has(q.creds, /127\.0\.0\.1 asks for a user name and password or token/));
      await panel(k).locator('.gcreds').getByLabel('Git user name').fill('deniz');
      await panel(k).locator('.gcreds').getByLabel('Git password or token').fill('baska-Parola-7');
      await k.w.evaluate(() => document.querySelectorAll('aside.details .gitp').forEach((e) => (e.dataset.old = '1')));
      await panel(k).locator('.gcreds').getByRole('button', { name: 'Push' }).click();
      await k.until(async () => { const s = await seen(k); return !/asks for a user name/.test(s.text) && (s.note || s.error); }, 'what came of it');
      await check('the answer about the branch is not lost over it: the branch is there', async () => same([tip(two.bare, `feat/atla-${n}`), tip(two.bare, 'main') === git(two.dir, 'rev-parse', 'main')], [git(two.dir, 'rev-parse', 'HEAD'), true]));
    } finally { await shut(srv2); }
  } finally { await shut(srv); }
});
const shut = (srv) => Promise.race([srv.close(), new Promise((r) => setTimeout(r, 1000))]);
/** the files under these folders that have a text in them */
function grep(dirs, text) {
  const found = [];
  const go = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) go(p);
      else if (e.isFile()) { try { if (statSync(p).size < 20_000_000 && readFileSync(p).includes(text)) found.push(p); } catch { /* (gone meanwhile) */ } }
    }
  };
  for (const d of dirs) if (existsSync(d)) go(d);
  return found;
}

cell('The token of Settings is refused (ran out): asked in the conversation, the new one typed there goes', { hosts: SERVERS, features: ['session-git-signin', 'git-signin-https'] }, async (k, check) => {
  const dir = await folder(k);
  const acc = k.access();
  const wrong = { ...acc, [k.host.kind]: { ...acc[k.host.kind], token: 'eski-token' } };
  await k.call('settings.save', { access: wrong });
  try {
    const text = plan(k, `Eski token ${++n}`, [write(`src/eski-${n}.js`, '1\n')]);
    const id = await begin(k, dir, text);
    const creds = k.w.getByRole('group', { name: 'Git credentials' });
    await creds.waitFor({ timeout: 60_000 });
    await check('asked before the agent begins', () => asked(k, text).length === 0);
    await creds.getByLabel('Git user name').fill('deniz');
    await creds.getByLabel('Git password or token').fill(k.host.token);
    await creds.getByRole('button', { name: 'Fetch' }).click();
    await k.until(() => asked(k, text).length, 'the turn');
    await k.ended(id);
    await k.sideTab('Git');
    await commits(k, null, `feat: eski ${n}`, { name: `feat/eski-${n}` });
    const p = await press(k, 'git.push');
    await check('Push uses what was typed', () => same([p.creds, p.error, tip(k.host.bare, `feat/eski-${n}`)], ['', '', git(dir, 'rev-parse', 'HEAD')]));
  } finally {
    await k.call('settings.save', { access: acc });
  }
});

cell('A merge with a conflict is open: the panel says so and takes no commit; the agent resolves it; Commit ends the merge', { features: ['git-conflict-resolve', 'session-during-merge', 'git-warnings', 'git-commit-refused', 'git-switch-branch'] }, async (k, check) => {
  const { dir, bare } = await ownServer(k);
  git(dir, 'branch', 'baska');
  const id = await quiet(k, dir);
  mate(bare, 'main', { 'README.md': '# app\n\nOnların satırı\n' }, 'docs: onlar');
  commit(dir, { 'README.md': '# app\n\nBenim satırım\n' }, 'docs: ben');
  git(dir, 'fetch', '-q');
  try { git(dir, 'merge', '-q', 'origin/main'); } catch { /* the conflict */ }
  put(dir, { 'NOT.md': 'yeni\n' });
  await check('U, its box off, and the merge is said', () => shows(k, (s) => s.warns.some((x) => x === 'a merge is not finished') && s.files.some((f) => f.path === 'README.md' && f.st === 'U' && f.off && !f.on)));
  await panel(k).getByRole('button', { name: 'Stage all' }).click();
  await shows(k, (s) => s.files.some((f) => f.path === 'NOT.md' && f.on));
  await check('Stage all leaves the conflict out', () => same(git(dir, 'diff', '--name-only', '--diff-filter=U'), 'README.md'));
  await panel(k).getByLabel('Commit text', { exact: true }).fill('merge: birlikte');
  let c = await press(k, () => panel(k).locator('.btn.primary', { hasText: /^Commit/ }).click());
  if (c.asked) c = await answer(k, { stay: true });
  await check('Commit: resolve the conflicts first', () => has(c.error, /some files have conflicts – resolve them first/));
  if (await box(k).count()) await box(k).locator('footer button').first().click();
  const sw = await press(k, () => fromMenu(k, 'baska', 'menuitemradio'));
  await check('switching is refused meanwhile, with a reason', () => (!!sw.error && git(dir, 'branch', '--show-current') === 'main') || JSON.stringify(sw));
  const up = await press(k, () => fromMenu(k, 'Update project'));
  await check('Update project is refused meanwhile, with a reason', () => has(up.error, /merge/));
  // the agent does it
  await k.sideTab('Session');
  const text = plan(k, `Çatışmayı çöz ${++n}`, [read('README.md'), write('README.md', '# app\n\nBenim satırım\nOnların satırı\n'), run('git add README.md')], 'Çözdüm.');
  await k.send(text); // (the diverged branch was asked about before the first turn of this folder at most, not again within half an hour)
  await k.until(() => asked(k, text).length, 'the turn');
  await allowed(k, id);
  await check('the agent saw both sides', () => has(asked(k, text).find((a) => a.step === 1)?.last, /<<<<<<<[^]*Benim[^]*=======[^]*Onların/));
  await k.sideTab('Git');
  await check('resolved: its box can be ticked and is', () => shows(k, (s) => s.files.some((f) => f.path === 'README.md' && f.st !== 'U' && !f.off && f.on)));
  await panel(k).getByLabel('Commit text', { exact: true }).fill('merge: birlikte');
  let e = await press(k, () => panel(k).locator('.btn.primary', { hasText: /^Commit/ }).click());
  if (e.asked) e = await answer(k, { stay: true });
  await check('Commit ends the merge: both are its parents, the warning is gone', async () => { const r = await shows(k, (s) => !s.warns.some((x) => /not finished/.test(x))); return r === true ? same([e.error, git(dir, 'log', '-1', '--format=%P').split(' ').length], ['', 2]) : r; });
});

cell('A conflict the person resolved in an editor can be committed from the panel', { agents: ONE, features: ['git-conflict-resolve'] }, async (k, check) => {
  const { dir, bare } = await ownServer(k);
  await quiet(k, dir);
  mate(bare, 'main', { 'README.md': '# app\n\nOnlar\n' }, 'docs: onlar');
  commit(dir, { 'README.md': '# app\n\nBen\n' }, 'docs: ben');
  git(dir, 'fetch', '-q');
  try { git(dir, 'merge', '-q', 'origin/main'); } catch { /* the conflict */ }
  await shows(k, (s) => s.files.some((f) => f.st === 'U'));
  put(dir, { 'README.md': '# app\n\nBen\nOnlar\n' });
  await panel(k).getByRole('button', { name: 'Refresh' }).click();
  await check('once no conflict mark is left in the file, it can be ticked (or Stage all takes it)', async () => {
    const r = await shows(k, (s) => s.files.some((f) => f.path === 'README.md' && !f.off), 5000);
    return r === true || `the box stays off, and no way out is said: ${r}`;
  });
});

cell('A new branch chosen at the commit that ends a merge: it is made, or the window says why not', { agents: ONE, features: ['git-commit-first-asks', 'git-conflict-resolve'] }, async (k, check) => {
  const { dir, bare } = await ownServer(k);
  await quiet(k, dir);
  mate(bare, 'main', { 'README.md': '# app\n\nOnlar\n' }, 'docs: onlar');
  commit(dir, { 'README.md': '# app\n\nBen\n' }, 'docs: ben');
  git(dir, 'fetch', '-q');
  try { git(dir, 'merge', '-q', 'origin/main'); } catch { /* the conflict */ }
  commitless(dir, { 'README.md': '# app\n\nBen\nOnlar\n' });
  await shows(k, (s) => s.files.length === 1 && s.files[0].on);
  await panel(k).getByLabel('Commit text', { exact: true }).fill('merge: yeni dalda');
  const q = await press(k, () => panel(k).locator('.btn.primary', { hasText: /^Commit/ }).click());
  await check('it asks for the branch', () => q.asked === true || JSON.stringify(q));
  const r = await answer(k, { name: 'merge/yeni' });
  await check('the merge is committed on the new branch – or said in words what to do instead', () => (!r.error && git(dir, 'branch', '--show-current') === 'merge/yeni') || (/merge/i.test(r.error) && /stay|finish|first/i.test(r.error)) || JSON.stringify({ error: r.error, on: git(dir, 'branch', '--show-current') }));
  if (await box(k).count()) {
    await box(k).locator('[data-to="stay"]').check();
    await box(k).locator('footer button').nth(1).click();
    await check('staying works from the same window', () => k.until(() => git(dir, 'log', '-1', '--format=%P').split(' ').length === 2, 'the merge commit', 10_000));
  }
});
const commitless = (dir, files) => { put(dir, files); git(dir, 'add', '-A'); };

cell('Discard the ticked files of a turn: only they go; the agent\'s next turn works on what is there now', { features: ['git-discard-files', 'git-stage-one'] }, async (k, check) => {
  const { dir } = await ownServer(k);
  const text = plan(k, `İki dosya ${++n}`, [write('src/math.js', FIXED), write('yeni/klasor/dosya.js', '1\n'), write('kalsin.js', 'kal\n')]);
  const id = await begin(k, dir, text);
  await k.ended(id);
  await k.sideTab('Git');
  await shows(k, (s) => s.files.length === 3);
  await tick(k, 'src/math.js', 'yeni/klasor/dosya.js');
  const bin = panel(k).getByRole('button', { name: /^Discard/ });
  await bin.click();
  const dlg = k.w.getByRole('alertdialog', { name: 'Discard the changes of 2 files?' });
  await check('asked first, with the files and that a new one is deleted', async () => has(await dlg.innerText({ timeout: 10_000 }), /src\/math\.js[^]*yeni\/klasor\/dosya\.js[^]*1 new file the last commit does not have is deleted/));
  await k.w.keyboard.press('Escape');
  await dlg.waitFor({ state: 'detached' });
  await check('Esc: nothing happened', () => same(changed(dir).length, 3));
  await bin.click();
  await dlg.getByRole('button', { name: 'Discard' }).click();
  await shows(k, (s) => s.files.length === 1);
  await check('the changed file is as in the last commit, the new one and its empty folders are gone, the other stays', () => same([git(dir, 'diff', 'HEAD', '--name-only'), existsSync(join(dir, 'yeni')), k.fileOf('kalsin.js', dir)], ['', false, 'kal\n']));
  // the agent had written it: it must see that it is not so any more
  await k.sideTab('Session');
  const t2 = `Yine yaz ${n}`;
  await turn(k, id, t2, [read('src/math.js'), write('src/math.js', `${FIXED}// ikinci\n`)]);
  await check('the next turn reads the file as it is on the disk', () => has(asked(k, t2).find((a) => a.step === 1)?.last, /a - b/));
  await check('and its change is there again', () => same(k.fileOf('src/math.js', dir), `${FIXED}// ikinci\n`));
  await k.sideTab('Git');
  await check('the panel has it', () => shows(k, (s) => s.files.some((f) => f.path === 'src/math.js' && f.st === 'M')));
});

cell('Another branch by the menu, with changes: what fits goes along, what would be lost is refused; the agent goes on there; a new branch too', { features: ['git-switch-branch', 'git-new-branch', 'git-menu', 'git-branch-head'] }, async (k, check) => {
  const { dir, bare } = await ownServer(k);
  mate(bare, 'dal/b', { 'src/math.js': '// b dalı\nexport const add = (a, b) => b + a;\n' }, 'feat: b');
  git(dir, 'fetch', '-q');
  git(dir, 'branch', '-q', 'dal/b', 'origin/dal/b');
  const text = plan(k, `Dosya yaz ${++n}`, [read('src/math.js'), write('yeni.js', '1\n')]);
  const id = await begin(k, dir, text);
  await k.ended(id);
  await k.sideTab('Git');
  await shows(k, (s) => s.files.length === 1);
  const m = await openMenu(k);
  await check('the menu has its entries and the branches, the current one ticked', async () => same([await m.locator('.selopt .sv').allTextContents(), await m.getByRole('menuitemradio', { name: 'main' }).getAttribute('aria-checked')], [['Update project', 'New branch from main …', 'Force push …', 'dal/b', 'main'], 'true']));
  await m.getByRole('menuitemradio', { name: 'dal/b' }).click();
  await check('on the other branch, the new file came along', async () => { const r = await shows(k, (s) => s.branch === 'dal/b' && s.files.some((f) => f.path === 'yeni.js')); return r === true ? same([git(dir, 'branch', '--show-current'), existsSync(join(dir, 'yeni.js'))], ['dal/b', true]) : r; });
  await check('the message box says the branch too', () => k.w.locator('.projchip').filter({ hasText: 'dal/b' }).first().waitFor({ timeout: 10_000 }).then(() => true));
  await k.sideTab('Session');
  const t2 = `Burada çalış ${n}`;
  await turn(k, id, t2, [read('src/math.js'), write('src/math.js', '// b dalı\nexport const add = (a, b) => b + a + 0;\n')]);
  await check('the agent reads the file of this branch, and changes it', () => same([/b dalı/.test(asked(k, t2).find((a) => a.step === 1)?.last ?? ''), /b \+ a \+ 0/.test(k.fileOf('src/math.js', dir))], [true, true]));
  await k.sideTab('Git');
  await shows(k, (s) => s.files.length === 2);
  const no = await press(k, () => fromMenu(k, 'main', 'menuitemradio'));
  await check('back to main is refused: the change would be lost – and it is still there', () => (/src\/math\.js/.test(no.error) && git(dir, 'branch', '--show-current') === 'dal/b' && /b \+ a \+ 0/.test(k.fileOf('src/math.js', dir))) || JSON.stringify(no));
  await fromMenu(k, 'New branch from dal/b …');
  const name = panel(k).getByLabel('New branch name');
  await name.fill('dal');
  const way = await press(k, () => name.press('Enter'));
  await check('a name in the way of others is refused in words', () => has(way.error, /a branch dal\/b is there: git cannot have dal beside it/));
  await name.fill(`özellik/çalışma-${n}`);
  const nb = await press(k, () => name.press('Enter'));
  await check('a new branch with Turkish letters, the changes along', () => same([nb.error, git(dir, '-c', 'core.quotepath=off', 'branch', '--show-current'), changed(dir).length], ['', `özellik/çalışma-${n}`, 2]));
  const c = await commits(k, null, 'feat: devam', { stay: true });
  await check('its first commit asks there, staying chosen', () => (c.asked && !c.error && c.words.includes(`Stay on özellik/çalışma-${n}`)) || JSON.stringify(c));
  const p = await press(k, 'git.push');
  await check('and it is pushed under this name', () => same([p.error, tip(bare, `özellik/çalışma-${n}`)], ['', git(dir, 'rev-parse', 'HEAD')]));
});

cell('Two sessions of two agents in one folder: one works, both are locked; each is asked for its own branch', { features: ['git-two-works-one-folder', 'git-busy-lock', 'git-commit-first-asks'] }, async (k, check) => {
  const { dir } = await ownServer(k);
  const second = ALL[(ALL.indexOf(k.agent) + 1) % 3];
  const a = plan(k, `Birinci iş ${++n}`, [write('bir.js', '1\n')]);
  const idA = await begin(k, dir, a);
  await k.ended(idA);
  const b = plan(k, `İkinci iş ${n}`, [write('iki.js', '2\n'), run('node -e "setTimeout(() => {}, 120000)"')]);
  const idB = await begin(k, dir, b, { agent: second });
  await k.answer('Allow');
  await check('the second one is worked on by the other agent', async () => same((await k.session(idB)).agent?.id, second));
  await k.go(`#/s/${encodeURIComponent(idA)}`);
  await k.sideTab('Git');
  await check('the first session\'s panel has the files of both', () => shows(k, (s) => s.files.length === 2));
  await check('a commit from the first is refused while the second works, and says why', async () => {
    const s = await seen(k);
    if (!s.commit.on && s.files.every((f) => f.off)) return true;
    await panel(k).getByLabel('Stage bir.js').click();
    const r = await shows(k, (x) => /a session works in this folder now/.test(x.error), 8000);
    return r === true && !staged(dir).length ? true : `not locked: ${r}`;
  });
  await check('and the panel shows that it is locked before one clicks', () => shows(k, (s) => s.warns.some((x) => /works in this folder/.test(x)) && s.files.every((f) => f.off), 6000));
  await k.call('sessions.stop', { id: idB }).catch(() => undefined);
  await k.ended(idB);
  await shows(k, (s) => !s.warns.length && !s.files[0]?.off, 20_000);
  const c = await commits(k, ['bir.js'], 'feat: bir', { name: `feat/bir-${n}` });
  await check('the first is asked, and only its ticked file goes', () => same([c.asked, c.error, git(dir, 'show', '--name-only', '--format=', 'HEAD')], [true, '', 'bir.js']));
  await k.go(`#/s/${encodeURIComponent(idB)}`);
  await k.sideTab('Git');
  const c2 = await commits(k, ['iki.js'], 'feat: iki', { stay: true });
  await check('the second is asked for itself, on the branch the folder is on now', () => (c2.asked && !c2.error && c2.words.includes(`feat/bir-${n}`)) || JSON.stringify(c2));
});

cell('Files of every kind an agent leaves: Turkish names, moved, deleted, binary, CRLF, empty – listed, looked at, committed as they are', { features: ['git-files-list', 'git-file-diff', 'git-all-diff', 'git-stage-one', 'session-agent-uses-git'] }, async (k, check) => {
  const { dir, bare } = await ownServer(k, { 'README.md': '# app\n', 'eski ad.js': 'export const eski = 1;\nexport const iki = 2;\nexport const uc = 3;\n', 'silinecek.js': 'x\n', 'windows.txt': 'bir\r\niki\r\n' });
  const js = "const fs=require('fs');fs.writeFileSync('resim.bin',Buffer.from([0,1,2,3,0,255]));fs.writeFileSync('bos.txt','');fs.writeFileSync('windows.txt','bir\\r\\niki\\r\\nüç\\r\\n')";
  const text = plan(k, `Her türden dosya ${++n}`, [write('Şube müdürlüğü/ığüşöç İÇERİK.md', 'Türkçe içerik: ğüşiöç\n'), run('git mv "eski ad.js" "yeni ad.js"'), run('git rm -q silinecek.js'), run(`node -e "${js}"`)]);
  const id = await begin(k, dir, text);
  await allowed(k, id);
  await k.sideTab('Git');
  await check('each with its letter', async () => { await shows(k, (s) => s.files.length === 6); return same((await seen(k)).files.map((f) => `${f.st} ${f.path}`).sort(), ['? bos.txt', '? resim.bin', '? Şube müdürlüğü/ığüşöç İÇERİK.md', 'D silinecek.js', 'M windows.txt', 'R yeni ad.js'].sort()); });
  const look = async (path, re) => {
    await panel(k).locator(`.gfile[data-path="${path}"] button.p`).click();
    const d = k.w.getByRole('dialog', { name: /^Changes/ });
    await d.waitFor({ timeout: 10_000 });
    await k.w.waitForTimeout(150);
    const t = await d.locator(`.dvfile[data-file="${path}"]`).innerText({ timeout: 5000 }).catch((e) => `no such file in the window (${e.message.split('\n')[0]})`);
    await k.w.keyboard.press('Escape');
    await d.waitFor({ state: 'detached' });
    return has(t, re);
  };
  await check('a Turkish name opens at its change', () => look('Şube müdürlüğü/ığüşöç İÇERİK.md', /Türkçe içerik: ğüşiöç/));
  await check('the moved one says where it was', () => look('yeni ad.js', /eski ad\.js/));
  await check('the deleted one shows what goes', () => look('silinecek.js', /silinecek\.js[^]*x/));
  await check('the binary one is named as such', () => look('resim.bin', /[Bb]inary/));
  await check('the empty one opens too', () => look('bos.txt', /bos\.txt/));
  await check('a line more in a CRLF file is one line more', () => look('windows.txt', /\+1/));
  // (git rm and git mv of the agent have their ticks already)
  await panel(k).getByRole('button', { name: 'Stage all' }).click();
  await check('Stage all takes the rest, though a deleted and a moved file are ticked already', () => shows(k, (s) => s.files.every((f) => f.on), 6000));
  await tick(k, ...(await seen(k)).files.filter((f) => !f.on).map((f) => f.path));
  const c = await commits(k, [], 'feat: her türden', { stay: true });
  await check('all of it committed', () => same([c.error, git(dir, 'status', '--porcelain')], ['', '']));
  await check('as they are: CRLF, the binary, the move', () => same([git(dir, 'show', 'HEAD:windows.txt').includes('\r\n'), git(dir, 'cat-file', '-s', 'HEAD:resim.bin'), git(dir, 'show', '-M', '--name-status', '--format=', 'HEAD').includes('R100')], [true, '6', true]));
  const p = await press(k, 'git.push');
  await check('and pushed', () => same([p.error, tip(bare, 'main')], ['', git(dir, 'rev-parse', 'HEAD')]));
});

cell('A moved file: its tick taken away and given again takes both of its names', { features: ['git-stage-one', 'git-files-list'] }, async (k, check) => {
  const { dir } = await ownServer(k, { 'README.md': '# app\n', 'eski.js': 'export const eski = 1;\nexport const iki = 2;\nexport const uc = 3;\n' });
  const text = plan(k, `Dosyayı taşı ${++n}`, [run('git mv eski.js yeni.js')]);
  const id = await begin(k, dir, text);
  await allowed(k, id);
  await k.sideTab('Git');
  await shows(k, (s) => s.files.length === 1 && s.files[0].st === 'R' && s.files[0].on);
  await panel(k).getByLabel('Stage yeni.js', { exact: true }).click();
  await k.w.waitForTimeout(1000);
  await check('taken away: neither of its names is staged', () => soon(() => staged(dir), [], 3000));
  await panel(k).getByLabel('Stage yeni.js', { exact: true }).click();
  await k.w.waitForTimeout(1000);
  await check('given again: one moved file, as before', async () => same((await seen(k)).files.map((f) => `${f.st} ${f.path} ${f.on}`), ['R yeni.js true']));
});

cell('The project is a folder inside a repository: its changes are ticked, discarded and committed', { hosts: ['plain', 'gitlab'], features: ['git-files-list', 'git-stage-one', 'git-stage-all', 'git-discard-files', 'git-commit-next'] }, async (k, check) => {
  const own = await ownServer(k, { 'README.md': '# mono\n', 'paketler/uygulama/src/a.js': 'export const a = 1;\n', 'paketler/diger/b.js': 'b\n' }, 'mono');
  const dir = await opened(k, join(own.dir, 'paketler/uygulama'));
  const text = plan(k, `Alt klasör ${++n}`, [write('src/a.js', 'export const a = 2;\n'), write('src/yeni.js', '1\n')]);
  const id = await begin(k, dir, text);
  await k.ended(id);
  await k.sideTab('Git');
  await check('the panel lists the agent\'s two files', async () => { await shows(k, (s) => s.files.length === 2); return same((await seen(k)).files.map((f) => f.path).sort(), ['paketler/uygulama/src/a.js', 'paketler/uygulama/src/yeni.js']); });
  await panel(k).locator('.gfile', { hasText: 'src/a.js' }).locator('button.p').click();
  const d = k.w.getByRole('dialog', { name: /^Changes/ });
  await check('its change opens', () => d.getByText('export const a = 2;').first().waitFor({ timeout: 10_000 }).then(() => true));
  await k.w.keyboard.press('Escape');
  await panel(k).locator('.gfile', { hasText: 'src/a.js' }).locator('input').click();
  await check('a tick stages the file', async () => { const r = await shows(k, (s) => s.files.some((f) => /a\.js$/.test(f.path) && f.on), 8000); return r === true ? same(staged(own.dir), ['paketler/uygulama/src/a.js']) : r; });
  if (await panel(k).getByRole('button', { name: 'Stage all' }).count()) await panel(k).getByRole('button', { name: 'Stage all' }).click();
  await check('Stage all stages both', async () => { const r = await shows(k, (s) => s.commit.text === 'Commit 2 files', 8000); return r; });
  const s = await seen(k);
  if (s.commit.on) {
    const c = await commits(k, [], 'feat: alt klasör', { stay: true });
    await check('the commit has both', () => same([c.error, git(own.dir, 'show', '--name-only', '--format=', 'HEAD').split('\n').length], ['', 2]));
  }
  // a file of the same name above it, staged in a terminal: Discard in the panel is about that one
  put(own.dir, { 'ayni.txt': 'yukarıdaki\n', 'paketler/uygulama/ayni.txt': 'projenin dosyası\n' });
  git(own.dir, 'add', 'paketler/uygulama/ayni.txt');
  git(own.dir, 'commit', '-qm', 'feat: aynı ad', '--', 'paketler/uygulama/ayni.txt');
  git(own.dir, 'add', 'ayni.txt');
  await shows(k, (x) => x.files.some((f) => f.path === 'ayni.txt' && f.on));
  git(own.dir, 'reset', '-q', '--', 'paketler');
  await k.w.waitForFunction(() => document.querySelector('[data-git] button[aria-label="Discard 1 checked file"]'), null, { timeout: 10_000 });
  await panel(k).getByRole('button', { name: 'Discard 1 checked file' }).click();
  await k.w.getByRole('alertdialog').getByRole('button', { name: 'Discard' }).click();
  await k.w.waitForTimeout(1500);
  await check('Discard of a file above the project takes that one away, never the project\'s own file of the same name', () => same([existsSync(join(own.dir, 'ayni.txt')), k.fileOf('ayni.txt', dir)], [false, 'projenin dosyası\n']));
});

cell('A missing submodule before a turn: fetched, or asked – Go on without it, or Stop', { features: ['session-submodules'] }, async (k, check) => {
  // one that cannot be fetched (git takes none from a folder's address)
  const lib = await ownServer(k, { 'lib.js': 'export const lib = 1;\n' }, 'lib');
  const own = await ownServer(k);
  git(own.dir, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', lib.bare, 'kitap');
  git(own.dir, 'commit', '-qm', 'feat: kitap');
  git(own.dir, 'push', '-q');
  const fresh = join(tmp('kit-git-'), 'app');
  git(tmpdir(), 'clone', '-q', own.bare, fresh);
  await opened(k, me(fresh));
  const text = plan(k, `Alt modüllü ${++n}`, [write('src/yeni.js', '1\n')]);
  const id = await begin(k, fresh, text);
  const main = k.w.locator('main');
  const go = main.getByRole('button', { name: 'Go on without them' });
  await go.waitFor({ timeout: 90_000 });
  await check('it says which one is not here, before the agent begins', async () => (/1 submodule of the project is not here and could not be fetched/.test(await main.innerText()) && /kitap/.test(await main.innerText()) && !asked(k, text).length) || (await main.innerText()).slice(-500));
  await main.locator('.result.wait, [role=group]').getByRole('button', { name: 'Stop', exact: true }).last().click();
  await k.ended(id);
  await check('Stop: no agent, no file', () => same([asked(k, text).length, existsSync(join(fresh, 'src/yeni.js'))], [0, false]));
  await k.w.getByLabel('Message').fill(text);
  await k.w.getByRole('button', { name: 'Send' }).click();
  await go.click({ timeout: 90_000 });
  await k.until(() => asked(k, text).length, 'the turn');
  await k.ended(id);
  await check('Go on without them: the agent works, and knows what is missing', () => same([existsSync(join(fresh, 'src/yeni.js')), /kitap/.test(asked(k, text)[0].all)], [true, true]));
});

// ====================================================================================================================
// what only git and the server decide: with one agent

cell('The branch window: names git does not take, taken here and on the server, in the way; Esc; the name of the branch one is on; into another target', { agents: ONE, hosts: SERVERS, features: ['git-branch-window', 'git-commit-first-asks', 'git-change-where', 'git-create-mr'] }, async (k, check) => {
  const taken = `uzak/alinmis-${++n}`;
  const dev = `gelistirme-${n}`;
  mate(k.host.bare, taken, { 'uzak.md': 'x\n' }, 'feat: uzak');
  mate(k.host.bare, dev, { 'dev.md': 'x\n' }, 'feat: dev');
  const dir = await folder(k);
  git(dir, 'branch', `yerel/var-${n}`);
  const after = `sonradan-${n}`;
  mate(k.host.bare, after, { 's.md': 'x\n' }, 'feat: sonradan');
  await quiet(k, dir);
  put(dir, { 'src/p.js': `${n}\n` });
  await shows(k, (s) => s.files.length === 1);
  await tick(k, 'src/p.js');
  await panel(k).getByLabel('Commit text', { exact: true }).fill('feat: pencere');
  const go = () => press(k, () => panel(k).locator('.btn.primary', { hasText: /^Commit/ }).click());
  await go();
  const name = box(k).getByLabel('Branch', { exact: true });
  /** a name given: what the window says then (it goes, and comes again with the reason) */
  const tried = async (b) => {
    await name.fill(b);
    await k.w.evaluate(() => (document.querySelector('.modal.ask').dataset.old = '1'));
    await name.press('Enter');
    return k.until(() => k.w.evaluate(() => { const q = document.querySelector('.modal.ask'); return q && !q.dataset.old ? q.querySelector('[role=alert]')?.textContent : document.querySelector('aside.details [data-goes]')?.textContent.startsWith('Goes into') ? 'it was taken' : undefined; }), 'the window again', 30_000).catch((e) => e.message);
  };
  for (const [what, b, re] of [['not a name', 'kötü isim~1', /git does not take the branch name/], ['empty', '', /name/i], ['a branch here', `yerel/var-${n}`, /is there already|taken|exists/i], ['a branch of the server, as last fetched', taken, /server/i], ['one that came on the server since', after, /server/i], ['in the way of another', 'yerel', /cannot have|beside/i]]) {
    await check(`${what}: refused in the window, what was typed stays`, async () => { const t = await tried(b); const now = await name.inputValue().catch(() => undefined); return re.test(t) && now === b ? true : `"${t}" (typed: ${now})`; });
  }
  await check('nothing half done', () => same([git(dir, 'branch', '--show-current'), staged(dir)], ['main', ['src/p.js']]));
  await k.w.keyboard.press('Escape');
  await box(k).waitFor({ state: 'detached', timeout: 5000 });
  await check('Esc: nothing committed, the tick stays', () => same([git(dir, 'rev-list', '--count', 'origin/main..HEAD'), staged(dir)], ['0', ['src/p.js']]));
  await go();
  // a click into the name while "stay" is chosen goes to the new branch
  await box(k).locator('[data-to="stay"]').check();
  await check('"stay": the name is off', () => name.isDisabled());
  await box(k).locator('.pickin').first().click();
  await check('a click into the name chooses the new branch', () => box(k).locator('[data-to="branch"]').isChecked());
  const c = await answer(k, { name: `feat/pencere-${n}` });
  await check('a good name goes', () => same([c.error, git(dir, 'branch', '--show-current')], ['', `feat/pencere-${n}`]));
  // Change before the push: another name, another target
  const q = await press(k, () => panel(k).locator('[data-goes]').getByRole('button', { name: 'Change' }).click());
  await check('Change: the branches of the server as targets, not itself', async () => { const o = await box(k).locator('select option').allTextContents(); return (q.asked && o.includes(dev) && o.includes('main') && !o.includes(`feat/pencere-${n}`)) || o.join(', '); });
  await box(k).getByLabel('Branch', { exact: true }).fill(`feat/yeni-ad-${n}`);
  await box(k).locator('select').selectOption(dev, { force: true });
  await box(k).locator('footer button').nth(1).click();
  await check('renamed, the commit is on it, the old name is gone, the target is the chosen one', async () => { const r = await shows(k, (s) => s.branch === `feat/yeni-ad-${n}` && s.goes === `Goes into ${dev} · Change`); return r === true ? same([git(dir, 'log', '-1', '--format=%s'), git(dir, 'branch', '--list', `feat/pencere-${n}`)], ['feat: pencere', '']) : r; });
  const p = await press(k, 'git.push');
  await check('pushed', () => p.error === '' || p.error);
  const q2 = await press(k, () => panel(k).locator('[data-goes]').getByRole('button', { name: 'Change' }).click());
  await check('on the server the name is fixed, the target can still be changed', async () => (q2.asked && /is on the server already: its name stays/.test(q2.words) && (await box(k).getByLabel('Branch', { exact: true }).isDisabled()) && !(await box(k).locator('select').isDisabled())) || q2.words);
  await answer(k, { ok: false });
  const r = await press(k, 'git.request');
  await check('the request goes into the chosen target', () => (!r.error && same(requests(k, `feat/yeni-ad-${n}`).map((x) => x.into), [dev])) || JSON.stringify(r));
});

cell('From a branch of its own back to main and to its own again: the commits come along; back is refused once main moved', { agents: ONE, features: ['git-change-where', 'git-commit-first-asks'] }, async (k, check) => {
  const { dir, bare } = await ownServer(k);
  await quiet(k, dir);
  put(dir, { 'bir.js': '1\n' });
  await shows(k, (s) => s.files.length === 1);
  await commits(k, null, 'feat: bir', { name: 'feat/bir' });
  const sha = git(dir, 'rev-parse', 'HEAD');
  /** Change: the answer given; '' when it went, else what the window says (it goes, and comes again with the reason) */
  const change = async (o, done) => {
    await press(k, () => panel(k).locator('[data-goes]').getByRole('button', { name: 'Change' }).click());
    const dlg = box(k);
    if (o.stay) await dlg.locator('[data-to="stay"]').check();
    else { await dlg.locator('[data-to="branch"]').check(); await dlg.getByLabel('Branch', { exact: true }).fill(o.name); }
    await dlg.locator('footer button').nth(1).click();
    for (const end = Date.now() + 15_000; Date.now() < end; await k.w.waitForTimeout(100)) {
      if (await box(k).getByRole('alert').count()) return box(k).getByRole('alert').textContent();
      if (git(dir, 'branch', '--show-current') === done && !(await box(k).count())) return '';
    }
    return 'nothing came';
  };
  await check('back to main: the commit is on it, the branch goes', async () => { const e = await change({ stay: true }, 'main'); const r = await shows(k, (s) => s.branch === 'main' && s.goes === 'Straight to main · Change'); return r === true ? same([e, git(dir, 'rev-parse', 'main'), git(dir, 'branch', '--list', 'feat/bir')], ['', sha, '']) : `${e} ${r}`; });
  await check('and to a branch of its own once more', async () => { const e = await change({ name: 'feat/iki' }, 'feat/iki'); const r = await shows(k, (s) => s.branch === 'feat/iki' && s.goes === 'Goes into main · Change'); return r === true ? same([e, git(dir, 'rev-parse', 'HEAD')], ['', sha]) : `${e} ${r}`; });
  // main moved on here meanwhile
  git(dir, 'fetch', '-q');
  const other1 = mate(bare, 'main', { 'baska.js': '1\n' }, 'feat: başka');
  git(dir, 'fetch', '-q');
  git(dir, 'branch', '-f', 'main', 'origin/main');
  await check('main has commits the branch does not have: refused in words, both are as they were', async () => { const e = await change({ stay: true }, 'main'); return (/main has commits feat\/iki does not have/.test(e) && git(dir, 'rev-parse', 'main') === other1 && git(dir, 'rev-parse', 'feat/iki') === sha) || e || 'it went'; });
  if (await box(k).count()) await box(k).locator('footer button').first().click();
});

cell('On a branch of one\'s own with commits of its own: staying is chosen, a new one takes them along and says so', { agents: ONE, hosts: SERVERS, features: ['git-commit-first-asks', 'git-create-mr'] }, async (k, check) => {
  const b = `benim/is-${++n}`;
  mate(k.host.bare, b, { 'a.md': '1\n' }, `feat: önce ${n}`);
  const dir = await folder(k);
  git(dir, 'switch', '-q', b);
  await quiet(k, dir);
  put(dir, { 'b.md': '2\n' });
  await shows(k, (s) => s.files.length === 1);
  const c = await commits(k, null, `feat: sonra ${n}`);
  await check('staying is chosen; the new one says what it takes along', async () => ((await box(k).locator('[data-to="stay"]').isChecked()) && c.words.includes(`A new branch starts from ${b}, with its 1 commit.`)) || c.words);
  await answer(k, { stay: true });
  const r = await press(k, 'git.request');
  const on = requests(k, b);
  await check('one request with both commits: named by one, both in its text', () => (on.length === 1 && on[0].into === 'main' && on[0].body.includes(`- feat: önce ${n}`) && on[0].body.includes(`- feat: sonra ${n}`)) || JSON.stringify([r, on]));
  // … a request somebody opened for the branch one is on: told before the first commit
  const b2 = `benim/acik-${n}`;
  const sha = mate(k.host.bare, b2, { 'c.md': '1\n' }, `feat: açık ${n}`);
  const num = 300 + n;
  if (k.host.az) k.host.open({ iid: num, title: `Açık ${n}`, author: 'deniz', branch: b2 });
  else k.world.gitlab.mrs[num] = { iid: num, sha, base: git(k.host.bare, 'merge-base', 'main', sha), branch: b2, title: `Açık ${n}`, author: 'deniz', target: 'main', description: '' };
  await k.call('reviews.list', { refresh: true }).catch(() => undefined);
  const dir2 = await folder(k);
  git(dir2, 'switch', '-q', b2);
  await quiet(k, dir2);
  put(dir2, { 'd.md': '2\n' });
  await check('its open request stands under the branch', () => shows(k, (s) => s.goes.startsWith(`!${num} into main`), 20_000));
  await shows(k, (s) => s.files.length === 1);
  const c2 = await commits(k, null, `fix: açık ${n}`);
  await check('the window says that Push updates it', () => has(c2.words, new RegExp(`Stay on ${b2} – Push updates !${num}`)));
  await answer(k, { stay: true });
  const p = await press(k, 'git.push');
  await check('Push updates it, no second one', () => same([p.error, requests(k, b2).length, tip(k.host.bare, b2)], ['', 1, git(dir2, 'rev-parse', 'HEAD')]));
});

cell('Force push: after an amend it replaces the branch; somebody\'s new commit is not lost; a protected branch refuses', { agents: ONE, hosts: EVERY, features: ['git-force-push', 'git-push-behind', 'git-push-protected'] }, async (k, check) => {
  const dir = await folder(k);
  const b = `feat/zorla-${++n}`;
  await quiet(k, dir);
  put(dir, { 'z.md': '1\n' });
  await shows(k, (s) => s.files.length === 1);
  await commits(k, null, 'feat: zorla', { name: b });
  await press(k, 'git.push');
  git(dir, 'commit', '-q', '--amend', '-m', 'feat: zorla, daha iyi');
  await shows(k, (s) => s.against === `↑1 ↓1 origin/${b}`);
  const p = await press(k, 'git.push');
  await check('Push is refused: the server has the old commit', () => has(p.error, /the server has commits your branch does not have/));
  const force = async (yes = true) => { await fromMenu(k, 'Force push …'); const d = k.w.getByRole('alertdialog', { name: 'Are you sure?' }); await d.waitFor(); return press1(k, () => d.getByRole('button', { name: yes ? 'Force push' : 'Cancel' }).click(), yes); };
  // somebody pushed onto it meanwhile, not fetched here: theirs stays
  const theirs = mate(k.host.bare, b, { 'onun.md': '1\n' }, 'feat: onun');
  const no = await force();
  await check('changed on the server since the last fetch: refused, and what to do', () => (/changed since it was last fetched – Update project first/.test(no.error) && tip(k.host.bare, b) === theirs) || JSON.stringify(no));
  // … what it says leads on: Update project, then force push again
  await press(k, () => fromMenu(k, 'Update project'));
  const yes = await force();
  await check('after Update project force push goes as the message said', () => same([yes.error, tip(k.host.bare, b)], ['', git(dir, 'rev-parse', 'HEAD')]));
  git(dir, 'commit', '-q', '--amend', '-m', 'feat: zorla 3');
  const no2 = refuses(k, b);
  try {
    const r = await force();
    await check('a protected branch: the server\'s words', () => has(r.error, no2.re));
  } finally { no2.off(); }
});
/** a button of a window that stands over the panel: what the panel says then (`go` false: nothing is waited for) */
async function press1(k, how, go = true) {
  await k.w.evaluate(() => document.querySelectorAll('aside.details .gitp').forEach((e) => (e.dataset.old = '1')));
  await how();
  await box(k).waitFor({ state: 'detached', timeout: 10_000 });
  return go ? outcome(k) : undefined;
}

cell('A request of the branch is open on the server already: no second one; the server refuses or fails: said, and the button tries again', { agents: ONE, hosts: SERVERS, features: ['git-create-mr-exists', 'git-create-mr-refused'] }, async (k, check) => {
  const dir = await folder(k);
  const W = word(k);
  const b = `feat/acik-${++n}`;
  await quiet(k, dir);
  put(dir, { 'acik.md': '1\n' });
  await shows(k, (s) => s.files.length === 1);
  await commits(k, null, 'feat: açık', { name: b });
  await press(k, 'git.push');
  // opened by hand on the server, in the same moment
  const num = 500 + n;
  if (k.host.az) k.host.open({ iid: num, title: 'Elle', author: 'deniz', branch: b });
  else { const sha = tip(k.host.bare, b); k.world.gitlab.mrs[num] = { iid: num, sha, base: git(k.host.bare, 'merge-base', 'main', sha), branch: b, title: 'Elle', author: 'deniz', target: 'main', description: '' }; }
  const r = await press(k, 'git.request');
  await check('said that it was open already, no second one', () => (requests(k, b).length === 1 && new RegExp(`!${num} was open already: it has your commits now`).test(r.note)) || JSON.stringify([r, requests(k, b)]));
  await check('the panel has its number now', () => shows(k, (s) => s.goes === `!${num} into main` && !s.create.on));
  // refused by the server
  const two = await folder(k);
  await quiet(k, two);
  put(two, { 'red.md': '1\n' });
  await shows(k, (s) => s.files.length === 1);
  const b2 = `feat/red-${n}`;
  await commits(k, null, 'feat: red', { name: b2 });
  if (k.host.az) k.host.az.fail = (m, p) => (m === 'POST' && /pullrequests$/i.test(p) ? 503 : undefined);
  else k.world.gitlab.down = true;
  let f;
  try { f = await press(k, 'git.request'); } finally { if (k.host.az) k.host.az.fail = undefined; else k.world.gitlab.down = false; }
  await check('the server fails: said with its answer, and that the commits are there', () => (/503/.test(f.error) && /push|commits|branch/i.test(f.error) && tip(k.host.bare, b2) === git(two, 'rev-parse', 'HEAD')) || JSON.stringify(f));
  await check('the button stays', () => shows(k, (s) => s.create.on));
  const g = await press(k, 'git.request');
  await check(`pressed again the ${W} is opened`, () => same([g.error, requests(k, b2).length], ['', 1]));
});

cell('Without a token: the branch goes, the page for a new request opens in the browser – with the right branch and target', { agents: ONE, hosts: SERVERS, own: true, features: ['git-create-mr-no-token', 'git-signin-https', 'git-create-mr-off'] }, async (k, check) => {
  const dir = await folder(k);
  const acc = k.access();
  const b = `feat/jetonsuz-${++n}`;
  await k.call('settings.save', { access: { ...acc, [k.host.kind]: { ...acc[k.host.kind], token: '' } } });
  await k.app.evaluate(({ shell }) => { globalThis.__opened = []; shell.openExternal = async (u) => { globalThis.__opened.push(u); }; }).catch(() => undefined);
  const text = plan(k, `Jetonsuz ${n}`, [write('jetonsuz.md', '1\n')]);
  const id = await begin(k, dir, text);
  const creds = k.w.getByRole('group', { name: 'Git credentials' });
  await creds.getByRole('button', { name: 'Skip' }).click({ timeout: 60_000 });
  await k.until(() => asked(k, text).length, 'the turn');
  await k.ended(id);
  await k.sideTab('Git');
  await commits(k, null, 'feat: jetonsuz', { name: b });
  await check('Create can be pressed', () => shows(k, (s) => s.create.on));
  const q = await press(k, 'git.request');
  await check('the sign-in is asked, its button says what goes on', async () => (!!q.creds && (await panel(k).locator('.gcreds .btn.primary').textContent()) === `Create ${word(k)}`) || JSON.stringify(q));
  await panel(k).locator('.gcreds').getByLabel('Git user name').fill('deniz');
  await panel(k).locator('.gcreds').getByLabel('Git password or token').fill(k.host.token);
  await panel(k).locator('.gcreds').getByLabel('Git password or token').press('Enter');
  await check('pushed, and said where to open it', () => shows(k, (s) => /^Pushed .* – open its (merge|pull) request on the server/.test(s.note), 30_000));
  await check('the branch is on the server', () => same(tip(k.host.bare, b), git(dir, 'rev-parse', 'HEAD')));
  const urls = await k.app.evaluate(() => [...(globalThis.__opened ?? []), ...(globalThis.__kurultayOpened ?? [])]);
  await check('its page opened in the browser, with branch and target filled in', () => { const u = decodeURIComponent(urls.at(-1) ?? ''); return (k.host.az ? /pullrequestcreate/.test(u) : /merge_requests\/new/.test(u)) && u.includes(b) && u.includes('main') ? true : JSON.stringify(urls); });
  await check('the password typed is in no file', () => { const at = grep([k.home, join(dir, '.git')], k.host.token); return !at.length || at.join(', '); });
});

cell('The repository is on another server than the one of Settings: no request from here, and why; Push asks for its sign-in', { agents: ONE, hosts: SERVERS, features: ['git-create-mr-off', 'git-signin-https', 'git-server-names'] }, async (k, check) => {
  const { gitHttpServer } = await import(join(repo, 'dist', 'test', 'git-http-server.js'));
  const own = await ownServer(k);
  const srv = await gitHttpServer(own.root, 'deniz', 'baska-Sunucu-5');
  try {
    await quiet(k, own.dir);
    git(own.dir, 'remote', 'set-url', 'origin', `${srv.url.replace('127.0.0.1', 'localhost')}/srv.git`);
    put(own.dir, { 'x.md': '1\n' });
    await shows(k, (s) => s.files.length === 1);
    await commits(k, null, 'feat: x', { name: 'feat/x' });
    await check('Create is off with the reason, in this server\'s words', () => shows(k, (s) => !s.create.on && s.create.text === `Create ${word(k)}` && /This repository is on .*, not on the server of Settings › Git/.test(s.flow) && !other(k).test(s.flow.replace(/localhost\S*/g, ''))));
    const p = await press(k, 'git.push');
    await check('Push: the token of Settings is not sent there, the sign-in is asked', () => has(p.creds, /localhost asks for a user name and password or token/));
    // Cancel: nothing is pushed, nothing stays
    await panel(k).locator('.gcreds').getByRole('button', { name: 'Cancel' }).click();
    await check('Cancel: the box goes, nothing was pushed', async () => same([await panel(k).locator('.gcreds').count(), tip(own.bare, 'feat/x')], [0, '']));
    await press(k, 'git.push');
    await panel(k).locator('.gcreds').getByLabel('Git user name').fill('deniz');
    await panel(k).locator('.gcreds').getByLabel('Git password or token').fill('yanlış');
    await panel(k).locator('.gcreds').getByLabel('Git password or token').press('Enter');
    await check('a wrong one: asked again, the name stays, the password is empty', () => k.until(async () => (await panel(k).locator('.gcreds input[type=password]:not([disabled])').count()) && same([await panel(k).locator('.gcreds').getByLabel('Git user name').inputValue(), await panel(k).locator('.gcreds').getByLabel('Git password or token').inputValue()], ['deniz', '']) === true, 'the box again', 15_000).then(() => true, async () => `name "${await panel(k).locator('.gcreds').getByLabel('Git user name').inputValue()}" password "${await panel(k).locator('.gcreds').getByLabel('Git password or token').inputValue()}"`));
    await panel(k).locator('.gcreds').getByLabel('Git password or token').fill('baska-Sunucu-5');
    await panel(k).locator('.gcreds').getByLabel('Git password or token').press('Enter');
    await check('the right one: pushed', async () => { const r = await shows(k, (s) => /^pushed /.test(s.note), 20_000); return r === true ? same(tip(own.bare, 'feat/x'), git(own.dir, 'rev-parse', 'HEAD')) : r; });
  } finally { await shut(srv); }
});

cell('No repository, no commit, no server, no branch: the panel says each in words, and what can be done works', { agents: ONE, features: ['git-no-repo', 'git-branch-head', 'git-commit-first-asks', 'git-create-mr-off', 'git-stage-one', 'git-push', 'git-switch-branch', 'git-new-branch'] }, async (k, check) => {
  const dir = join(tmp('kit-git-'), 'bos');
  put(dir, { 'README.md': '# boş\n', 'b.md': 'b\n' });
  await opened(k, dir);
  const text = plan(k, `Gitsiz ${++n}`, []);
  const id = await begin(k, dir, text);
  await k.ended(id);
  await k.sideTab('Git');
  const p = k.w.locator('aside.details .gitp');
  await check('a folder that is no repository', async () => { await p.getByText(/^No git here: /).waitFor({ timeout: 15_000 }); return has(await p.innerText(), /No git here: not a git repository\./); });
  git(dir, 'init', '-q', '-b', 'main');
  me(dir);
  await p.getByRole('button', { name: 'Look again' }).click({ timeout: 2000 }).catch(() => undefined);
  await check('git init, Look again: the whole panel, no commit yet', () => shows(k, (s) => s.files.length === 2 && /No commit yet|no commit yet/.test(s.against)));
  await tick(k, 'b.md');
  await panel(k).getByLabel('Stage b.md', { exact: true }).click();
  await check('before the first commit a tick can be taken away too', async () => { const r = await shows(k, (s) => s.files.every((f) => !f.on)); return r === true ? soon(() => git(dir, 'ls-files'), '') : r; });
  const c = await commits(k, null, 'feat: ilk');
  await check('the first commit of a repository: staying is chosen, and no word of a push or a request', async () => ((await box(k).locator('[data-to="stay"]').isChecked()) && /The repository has no remote, so nothing is pushed/.test(c.words) && !/merge request/.test(c.words)) || c.words);
  const a = await answer(k, { stay: true });
  await check('committed, and that there is nowhere to push to', () => (/there is no remote to push it to/.test(a.note) && git(dir, 'rev-list', '--count', 'HEAD') === '1') || JSON.stringify(a));
  await check('Push and Create are off, with the reason', () => shows(k, (s) => !s.push.on && !s.create.on && s.flow === 'This repository has no remote: there is nowhere to push to.'));
  // on no branch, with a commit that is on none
  git(dir, 'checkout', '-q', '--detach');
  commit(dir, { 'yalniz.md': '1\n' }, 'feat: yalnız');
  const sha = git(dir, 'rev-parse', '--short=7', 'HEAD');
  await check('on no branch: its commit is named', () => shows(k, (s) => s.branch === `detached at ${sha}`));
  const no = await press(k, () => fromMenu(k, 'main', 'menuitemradio'));
  await check('switching away would lose the commit: refused, and how to keep it', () => (/1 commit here is on no branch and would be lost – make a branch for it/.test(no.error) && git(dir, 'rev-parse', '--short=7', 'HEAD') === sha) || JSON.stringify(no));
  await fromMenu(k, /^New branch from/);
  await panel(k).getByLabel('New branch name').fill('kurtar');
  const nb = await press(k, () => panel(k).getByRole('button', { name: 'Create branch' }).click());
  await check('a new branch keeps it', () => same([nb.error, git(dir, 'rev-parse', '--short=7', 'kurtar')], ['', sha]));
  rmSync(dir, { recursive: true, force: true });
  await check('the folder is gone: said', () => k.until(async () => /does not exist/.test(await k.w.locator('aside.details').innerText()), 'the words', 10_000));
  k.errors.length = 0;
});

cell('A commit that git refuses: a hook\'s words, no name set, another git\'s lock; text and ticks stay', { agents: ONE, features: ['git-commit-refused', 'git-commit-text', 'git-locks-windows'] }, async (k, check) => {
  const { dir } = await ownServer(k);
  await quiet(k, dir);
  put(dir, { 'a.md': '1\n' });
  await shows(k, (s) => s.files.length === 1);
  const empty = await commits(k, null, '');
  await check('no text: said, and no branch is asked for before it', () => (!empty.asked && /write the commit message/.test(empty.error)) || JSON.stringify(empty));
  const h = hook(join(dir, '.git'), 'pre-commit', 'echo "KURAL: dosya adı küçük olmalı" >&2; exit 1', /KURAL: dosya adı küçük olmalı/);
  await panel(k).getByLabel('Commit text', { exact: true }).fill('feat: a');
  await press(k, () => panel(k).locator('.btn.primary', { hasText: /^Commit/ }).click());
  const r = await answer(k, { stay: true });
  await check('the hook\'s own words', () => has(r.error, h.re));
  await check('the text and the tick are still there', async () => same([await panel(k).getByLabel('Commit text', { exact: true }).inputValue(), staged(dir)], ['feat: a', ['a.md']]));
  h.off();
  const ok = await press(k, () => panel(k).locator('.btn.primary', { hasText: /^Commit/ }).click());
  await check('pressed again it goes, and nothing is asked twice', () => same([ok.asked ?? false, ok.error, git(dir, 'log', '-1', '--format=%s')], [false, '', 'feat: a']));
  // no identity
  git(dir, 'config', 'user.name', '');
  put(dir, { 'b.md': '1\n' });
  await shows(k, (s) => s.files.length === 1);
  const who = await commits(k, null, 'feat: b');
  await check('git does not know the person: said how to set it', () => has(who.error, /git does not know who you are: set your name and e-mail once – git config --global user\.name/));
  me(dir);
  // the lock of another git (an IDE): waited for while it is there
  writeFileSync(join(dir, '.git/index.lock'), '');
  setTimeout(() => rmSync(join(dir, '.git/index.lock'), { force: true }), 2500);
  const l = await press(k, () => panel(k).locator('.btn.primary', { hasText: /^Commit/ }).click());
  await check('a lock of another git (an IDE): the commit waits for it, or says which file is in the way', () => (!l.error && git(dir, 'log', '-1', '--format=%s') === 'feat: b') || /index\.lock/.test(l.error) || JSON.stringify(l));
});

cell('The branch is gone from the server: said, Push puts it there again; Update project notices that it is gone', { agents: ONE, features: ['git-warnings', 'git-update-project', 'git-push'] }, async (k, check) => {
  const { dir, bare } = await ownServer(k);
  await quiet(k, dir);
  put(dir, { 'a.md': '1\n' });
  await shows(k, (s) => s.files.length === 1);
  await commits(k, null, 'feat: a', { name: 'feat/gider' });
  await press(k, 'git.push');
  await shows(k, (s) => !s.push.on);
  git(bare, 'branch', '-D', 'feat/gider');
  const u = await press(k, () => fromMenu(k, 'Update project'));
  await check('Update project does not say "up to date" for a branch the server does not have any more', () => (/not on the server/.test(u.error + u.note) ? true : JSON.stringify(u)));
  git(dir, 'fetch', '-q', '--prune');
  await check('once known: said, with what to do', () => shows(k, (s) => s.warns.some((x) => /origin\/feat\/gider is not on the server any more – Push \(under Commit\) puts the branch there again/.test(x))));
  await check('Push can be pressed then, as the line says', () => shows(k, (s) => s.push.on, 5000));
  if ((await seen(k)).push.on) {
    const p = await press(k, 'git.push');
    await check('it is there again', () => same([p.error, tip(bare, 'feat/gider')], ['', git(dir, 'rev-parse', 'HEAD')]));
  }
});

cell('Names with signs git reads as a pattern: one tick is one file', { agents: ONE, features: ['git-stage-one', 'git-discard-files', 'git-files-list'] }, async (k, check) => {
  const { dir } = await ownServer(k, { 'README.md': '# app\n', 'pages/[id].js': '1\n', 'pages/i.js': '1\n', 'pages/d.js': '1\n' });
  await quiet(k, dir);
  put(dir, { 'pages/[id].js': '2\n', 'pages/i.js': '2\n', 'pages/d.js': '2\n' });
  await shows(k, (s) => s.files.length === 3);
  await panel(k).getByLabel('Stage pages/[id].js', { exact: true }).click();
  await shows(k, (s) => s.files.some((f) => f.on));
  await k.w.waitForTimeout(700);
  await check('ticked [id].js: staged is only this file', () => same(staged(dir), ['pages/[id].js']));
  git(dir, 'add', 'pages/i.js');
  await shows(k, (s) => s.files.some((f) => f.path === 'pages/i.js' && f.on));
  await panel(k).getByLabel('Stage pages/[id].js', { exact: true }).click();
  await shows(k, (s) => s.files.some((f) => f.path === 'pages/[id].js' && !f.on));
  await k.w.waitForTimeout(700);
  await check('its tick taken away: the other file stays staged', () => same(staged(dir).includes('pages/i.js'), true));
  git(dir, 'reset', '-q');
  put(dir, { 'yeni [1].txt': 'x\n', 'yeni 1.txt': 'x\n' });
  await shows(k, (s) => s.files.length === 5);
  await tick(k, 'yeni [1].txt');
  await panel(k).getByRole('button', { name: /^Discard/ }).click();
  await k.w.getByRole('alertdialog').getByRole('button', { name: 'Discard' }).click();
  await shows(k, (s) => !s.files.some((f) => f.path === 'yeni [1].txt'));
  await check('discarded: only the ticked one is gone from the disk', () => same([existsSync(join(dir, 'yeni [1].txt')), existsSync(join(dir, 'yeni 1.txt'))], [false, true]));
});

cell('Staging by hand in between: part of a file, moved, deleted, a link, a file with a quote, 250 files at once, 14 discarded', { agents: ONE, features: ['git-stage-one', 'git-stage-all', 'git-discard-files', 'git-file-diff', 'git-files-list'] }, async (k, check) => {
  const { dir } = await ownServer(k, { 'README.md': '# app\n', 'eski.js': 'bir\niki\nüç\ndört\n', 'sil.js': 'x\n', 'parca.js': 'a\n' });
  await quiet(k, dir);
  put(dir, { 'parca.js': 'a\nb\n' });
  git(dir, 'add', 'parca.js');
  put(dir, { 'parca.js': 'a\nb\nc\n' });
  git(dir, 'mv', 'eski.js', 'yeni.js');
  put(dir, { 'sil.js': null });
  symlinkSync('README.md', join(dir, 'baglanti'));
  put(dir, { 'tırnak "iki".md': 'tırnaklı ad\n' });
  await check('a file staged in part is not ticked; its counts are of both parts', async () => { const r = await shows(k, (s) => s.files.length === 5 && s.files.some((f) => f.path === 'parca.js' && !f.on)); return r === true ? has((await seen(k)).files.find((f) => f.path === 'parca.js').rest, /\+2 −0/) : r; });
  await tick(k, 'parca.js', 'sil.js', 'tırnak "iki".md');
  await check('a tick takes the rest of it, a deleted file, one with quotes in its name', () => soon(() => [git(dir, 'show', ':parca.js'), git(dir, 'diff', '--cached', '--name-only', '-z').split('\0').filter(Boolean).sort()], ['a\nb\nc', ['parca.js', 'sil.js', 'tırnak "iki".md', 'yeni.js', 'eski.js'].filter((x) => x !== 'eski.js').sort()]));
  await panel(k).locator('.gfile[data-path="baglanti"] button.p').click();
  const d = k.w.getByRole('dialog', { name: /^Changes/ });
  await check('a link opens as what it names', () => d.locator('.dvfile[data-file="baglanti"]').getByText('README.md').first().waitFor({ timeout: 10_000 }).then(() => true));
  await k.w.keyboard.press('Escape');
  await panel(k).getByRole('button', { name: /^Discard/ }).click();
  const q = k.w.getByRole('alertdialog');
  await q.getByRole('button', { name: 'Discard' }).click();
  await q.waitFor({ state: 'detached' });
  await check('all ticked ones are back as in the last commit: the old name, the deleted file, the new one gone', async () => { const r = await shows(k, (s) => s.files.length === 1, 8000); return r === true ? same([existsSync(join(dir, 'eski.js')), existsSync(join(dir, 'yeni.js')), existsSync(join(dir, 'sil.js')), k.fileOf('parca.js', dir), existsSync(join(dir, 'tırnak "iki".md'))], [true, false, true, 'a\n', false]) : r; });
  git(dir, 'reset', '-q', '--hard');
  git(dir, 'clean', '-qfd');
  put(dir, Object.fromEntries(Array.from({ length: 250 }, (_, i) => [`cok/dosya ${String(i).padStart(3, '0')}.txt`, `${i}\n`])));
  await shows(k, (s) => s.files.length === 250);
  await panel(k).getByRole('button', { name: 'Stage all' }).click();
  await check('250 files staged at once', async () => { const r = await shows(k, (s) => s.commit.text === 'Commit 250 files', 20_000); return r === true ? same(staged(dir).length, 250) : r.slice(0, 300); });
  git(dir, 'reset', '-q');
  for (let i = 0; i < 14; i++) git(dir, 'add', `cok/dosya ${String(i).padStart(3, '0')}.txt`);
  await k.w.waitForFunction(() => document.querySelector('[data-git] button[aria-label="Discard 14 checked files"]'), null, { timeout: 10_000 });
  await panel(k).getByRole('button', { name: 'Discard 14 checked files' }).click();
  await check('more than 12: the rest as a number', async () => has(await q.innerText(), /and 2 more/));
  await q.getByRole('button', { name: 'Discard' }).click();
  await check('exactly these 14 are gone', async () => { await shows(k, (s) => s.files.length === 236); return same(readdirSync(join(dir, 'cok')).length, 236); });
});

// ====================================================================================================================
// more of what an agent does to a repository

cell('The agent makes the repository itself: the panel comes by itself', { features: ['git-no-repo', 'session-agent-uses-git'] }, async (k, check) => {
  const dir = join(tmp('kit-git-'), 'yeni');
  put(dir, { 'README.md': '# yeni\n' });
  await opened(k, dir);
  const g = { p: undefined };
  const text = plan(k, `Depo kur ${++n}`, [run('git init -q -b main . && git config user.name Ajan && git config user.email ajan@corp.local && git add README.md && git commit -q -m "feat: ilk"'), write('ikinci.md', '2\n')]);
  const id = await begin(k, dir, text);
  await k.sideTab('Git');
  void g;
  await allowed(k, id);
  await check('no click was needed: branch, file and commit are there', () => shows(k, (s) => s.branch === 'main' && s.files.some((f) => f.path === 'ikinci.md') && s.commits[0] === 'feat: ilk', 20_000));
  await check('no remote: Push and Create are off and say why', () => shows(k, (s) => !s.push.on && !s.create.on && /has no remote/.test(s.flow)));
});

cell('The agent commits with a trailer, takes the commit back, makes a work tree of its own: the panel follows each, is locked while it asks, and a branch of the other tree is refused', { features: ['session-agent-uses-git', 'git-busy-lock', 'git-switch-branch', 'git-auto-look'] }, async (k, check) => {
  const { dir } = await ownServer(k);
  const text = plan(k, `İmzalı kaydet ${++n}`, [write('src/iz.js', '1\n'), run('git add -A && git commit -q -m "feat: ajanın işi" -m "Co-Authored-By: Ajan <ajan@corp.local>"')]);
  const id = await begin(k, dir, text);
  await k.asks().first().waitFor({ timeout: 60_000 });
  await k.sideTab('Git');
  await check('locked while the agent waits for an answer', () => shows(k, (s) => s.warns.some((x) => /A session works/.test(x)) && !s.commit.on && s.files.every((f) => f.off)));
  await k.sideTab('Session');
  await allowed(k, id);
  await k.sideTab('Git');
  await check('its commit stands in the list, nothing is left to commit', () => shows(k, (s) => s.commits[0] === 'feat: ajanın işi' && !s.files.length));
  await k.sideTab('Session');
  const t2 = plan(k, `Geri al ${n}`, [run('git reset -q --soft HEAD~1'), run('git worktree add -q ../yan -b yan/dal')]);
  await k.send(t2);
  await k.until(() => asked(k, t2).length, 'the turn');
  await allowed(k, id);
  await k.sideTab('Git');
  await check('taken back: the commit is off the list, its file is there, ticked', () => shows(k, (s) => s.commits[0] === 'init: app' && s.files.length === 1 && s.files[0].on && s.files[0].st === 'A'));
  const sw = await press(k, () => fromMenu(k, 'yan/dal', 'menuitemradio'));
  await check('a branch that is checked out in the other work tree: refused, and where it is', () => (/already (checked out|used by)/.test(sw.error) && sw.error.includes('yan') && git(dir, 'branch', '--show-current') === 'main') || JSON.stringify(sw));
  const c = await commits(k, [], 'feat: benim', { stay: true });
  await check('the person commits it', () => same([c.error, git(dir, 'log', '-1', '--format=%s'), git(dir, 'status', '--porcelain')], ['', 'feat: benim', '']));
});

cell('The agent leaves a rebase half done: said, and what the panel cannot do is refused; it ends it in the next turn', { features: ['git-warnings', 'session-agent-uses-git', 'git-conflict-resolve', 'session-during-merge'] }, async (k, check) => {
  const { dir, bare } = await ownServer(k);
  const b = `is/rebase-${++n}`;
  git(dir, 'switch', '-q', '-c', b);
  commit(dir, { 'README.md': '# app\n\nBen\n' }, 'docs: ben');
  mate(bare, 'main', { 'README.md': '# app\n\nOnlar\n' }, 'docs: onlar');
  git(dir, 'fetch', '-q');
  const text = plan(k, `Üstüne al ${n}`, [run('git rebase origin/main')], 'Çatışma var.');
  const id = await begin(k, dir, text);
  await allowed(k, id);
  await k.sideTab('Git');
  await check('a rebase is not finished, the file is U, its box off', () => shows(k, (s) => s.warns.some((x) => x === 'a rebase is not finished') && s.files.some((f) => f.path === 'README.md' && f.st === 'U' && f.off)));
  await check('no push out of the middle of it', () => shows(k, (s) => !s.push.on));
  await k.sideTab('Session');
  const t2 = plan(k, `Bitir ${n}`, [read('README.md'), write('README.md', '# app\n\nOnlar\nBen\n'), run('git add README.md && GIT_EDITOR=true git rebase --continue')]);
  await k.send(t2);
  await k.until(() => asked(k, t2).length, 'the turn');
  await allowed(k, id);
  await k.sideTab('Git');
  await check('ended: on the branch again, nothing open, the commit on top of theirs', async () => { const r = await shows(k, (s) => s.branch === b && !s.warns.length && !s.files.length); return r === true ? same([git(dir, 'rev-list', '--count', 'origin/main..HEAD'), git(dir, 'show', 'HEAD:README.md')], ['1', '# app\n\nOnlar\nBen']) : r; });
  const p = await press(k, 'git.push');
  const q = p.asked ? await answer(k, { stay: true }) : p;
  await check('and it is pushed', () => same([q.error, tip(bare, b)], ['', git(dir, 'rev-parse', 'HEAD')]));
});

cell('A turn while a merge is open, then its Discard: only the turn goes, the merge and its conflict are as they were', { features: ['session-during-merge', 'git-conflict-resolve'] }, async (k, check) => {
  const { dir, bare } = await ownServer(k);
  const id = await quiet(k, dir);
  mate(bare, 'main', { 'README.md': '# app\n\nOnlar\n', 'onlarin.md': '1\n' }, 'docs: onlar');
  commit(dir, { 'README.md': '# app\n\nBen\n' }, 'docs: ben');
  git(dir, 'fetch', '-q');
  try { git(dir, 'merge', '-q', 'origin/main'); } catch { /* the conflict */ }
  const before = [git(dir, 'status', '--porcelain'), k.fileOf('README.md', dir), git(dir, 'rev-parse', 'MERGE_HEAD'), git(dir, 'ls-files', '-u')];
  await k.sideTab('Session');
  await turn(k, id, `Birleşirken yaz ${++n}`, [write('ajan.js', '1\n'), read('README.md'), write('README.md', 'ajan ezdi\n')]);
  await check('the turn changed what it was asked to', () => same([existsSync(join(dir, 'ajan.js')), k.fileOf('README.md', dir)], [true, 'ajan ezdi\n']));
  await k.w.locator('main').getByRole('button', { name: 'Discard', exact: true }).last().click({ timeout: 15_000 });
  await k.w.getByRole('alertdialog').getByRole('button', { name: /^Discard/ }).click({ timeout: 5000 }).catch(() => undefined);
  await k.until(() => !existsSync(join(dir, 'ajan.js')), 'the discard', 15_000).catch(() => undefined);
  await check('Discard of the turn: index, conflict and merge are as before it', () => same([git(dir, 'status', '--porcelain'), k.fileOf('README.md', dir), git(dir, 'rev-parse', 'MERGE_HEAD'), git(dir, 'ls-files', '-u')], before));
});

// ====================================================================================================================
// a Jira issue's work in git

async function issueManual(k, key, source, steps) {
  const u = ui(k);
  k.jira.add(key, `Toplama yanlış ${key}`, 'add(2, 3) 5 olmalı.');
  plan(k, key, steps, `Bitti (${key}).`);
  await k.call('jira.list', { refresh: true });
  await u.runIssue(key, { ...source, mode: 'manual' });
  await k.issueIn(key, ['yours', 'failed', 'paused'], 90_000);
  const { session } = await k.issue(key);
  await k.ended(session);
  return session;
}

cell('A Jira issue In project, the folder on another branch meanwhile: its panel takes no commit there; writing to it switches the folder back and tells the agent; a change in the way: refused, kept', { hosts: ['gitlab'], own: true, features: ['issue-back-to-branch', 'git-away-panel', 'issue-git-places'] }, async (k, check) => {
  const key = `APP-${700 + ++n}`;
  const file = `src/${key.toLowerCase()}.js`;
  const sid = await issueManual(k, key, { where: 'local', place: 'project' }, [write(file, 'export const a = 1;\n')]);
  await k.sideTab('Git');
  const c = await commits(k, null, 'feat: dosya', { name: `feat/${key}` });
  await check('the first commit asks here too; the message gets the issue', () => same([c.asked, c.error, git(k.project, 'log', '-1', '--format=%B').includes(key)], [true, '', true]));
  git(k.project, 'switch', '-q', 'main');
  put(k.project, { 'baska.md': 'başka iş\n' });
  const away = k.w.locator('aside.details [data-away]');
  await away.waitFor({ timeout: 15_000 });
  await check('the panel: the issue\'s branch, where the folder is, no commit box, none of the other files', async () => { const t = await away.innerText(); return (t.includes(`feat/${key}`) && /Your folder is on main now/.test(t) && !/baska\.md/.test(t) && !(await away.locator('textarea').count())) || t; });
  // a message of the person: back on the branch first
  await k.sideTab('Session');
  const t2 = `Bir satır daha ${n}`;
  plan(k, t2, [read(file), write(file, 'export const a = 1;\nexport const b = 2;\n')]);
  await k.send(t2);
  await k.until(() => asked(k, t2).length, 'the turn');
  await k.ended(sid);
  await check('the folder is on the issue\'s branch again, the other file came along', () => same([git(k.project, 'branch', '--show-current'), existsSync(join(k.project, 'baska.md')), /b = 2/.test(k.fileOf(file))], [`feat/${key}`, true, true]));
  await check('the agent was told', () => has(asked(k, t2)[0].all, new RegExp(`folder was on main|switched|other work`, 'i')));
  await check('the conversation says it', async () => has(JSON.stringify((await k.session(sid)).turns.at(-1).log), new RegExp(`your folder was on main – switched to feat/${key}`)));
  // in the way: main has this file changed, not committed
  git(k.project, 'add', file);
  git(k.project, 'commit', '-qm', `feat: iki ${key}`);
  git(k.project, 'switch', '-q', 'main');
  put(k.project, { [file]: 'benim taslağım\n' });
  const t3 = `Yine yaz ${n}`;
  plan(k, t3, [write(file, 'ajan\n')]);
  await k.send(t3);
  await k.until(async () => { const s = await k.session(sid); return !s.running && s.turns.at(-1).text?.includes(t3); }, 'the end', 60_000);
  await check('a change in the way: the agent does not begin, the change is kept, git\'s reason is said', async () => same([asked(k, t3).length, k.fileOf(file), git(k.project, 'branch', '--show-current'), /would be overwritten|could not switch/.test(JSON.stringify((await k.session(sid)).turns.at(-1)))], [0, 'benim taslağım\n', 'main', true]));
  await k.sideTab('Git');
  await away.getByRole('button', { name: 'Switch the folder to it' }).click({ timeout: 10_000 });
  await check('the button is refused too, in words', () => away.getByRole('alert').filter({ hasText: new RegExp(file) }).waitFor({ timeout: 15_000 }).then(() => true, async () => `"${await away.innerText()}"`));
  rmSync(join(k.project, file));
  await away.getByRole('button', { name: 'Switch the folder to it' }).click({ timeout: 10_000 });
  await check('with nothing in the way it goes, and the panel is whole again', () => shows(k, (s) => s.branch === `feat/${key}` && !!s.commit));
});

cell('A Jira issue in a work tree, a colleague pushed to its branch: taken in and sent; the same lines: nothing sent, the files named; the agent merges; then the request is merged and the work goes by itself', { hosts: SERVERS, own: true, features: ['git-push-behind', 'issue-git-places', 'issue-merged-clean', 'git-mr-ended', 'issue-finish'] }, async (k, check) => {
  const key = `APP-${800 + ++n}`;
  const u = ui(k);
  const file = `src/${key.toLowerCase()}.js`;
  const sid = await issueManual(k, key, { where: 'local', place: 'tree' }, [write(file, 'export const a = 1;\n')]);
  const tree = (await k.session(sid)).project;
  await k.sideTab('Git');
  const c = await commits(k, null, 'feat: dosya', { name: `feat/${key}` });
  await check('a work tree: the question has only the new branch\'s name to give, and it goes', () => same([c.asked, c.error], [true, '']));
  const r = await press(k, 'git.request');
  await check(`its ${word(k)} is open`, () => same([r.error, requests(k, `feat/${key}`).length], ['', 1]));
  const num = requests(k, `feat/${key}`)[0]?.n;
  // theirs: another file
  mate(k.host.bare, `feat/${key}`, { 'ayse.md': 'Ayşe\n' }, 'docs: Ayşe');
  const next = async (text, steps) => { await k.sideTab('Session'); await turn(k, sid, text, steps); await k.sideTab('Git'); };
  await next(`Ekle ${n}`, [read(file), write(file, 'export const a = 2;\n')]);
  await commits(k, [file], 'fix: iki');
  const p = await press(k, 'git.push');
  await check('another file: theirs is taken in, both are on the server', () => (!p.error && git(k.host.bare, 'log', '--format=%s', `main..feat/${key}`).includes('docs: Ayşe') && git(k.host.bare, 'show', `feat/${key}:${file}`) === 'export const a = 2;' && existsSync(join(tree, 'ayse.md'))) || JSON.stringify(p));
  await next(`Ayşe ne yazdı ${n}`, [read('ayse.md')]);
  await check('the agent\'s next turn sees it', () => has(asked(k, `Ayşe ne yazdı ${n}`).at(-1)?.last, /Ayşe/));
  // theirs: the same line
  const theirs = mate(k.host.bare, `feat/${key}`, { [file]: 'export const a = 30;\n' }, 'fix: Ayşe otuz');
  await next(`Üç yap ${n}`, [read(file), write(file, 'export const a = 3;\n')]);
  await commits(k, [file], 'fix: üç');
  const no = await press(k, 'git.push');
  await check('the same line: nothing is sent, the file is named, the folder is as it was', () => (no.error.includes(file) && /Nothing was sent – ask the agent to merge/.test(no.error) && tip(k.host.bare, `feat/${key}`) === theirs && !git(tree, 'status', '--porcelain') && k.fileOf(file, tree) === 'export const a = 3;\n') || JSON.stringify(no));
  // … what it says can be done: the agent merges
  await k.sideTab('Session');
  const t = plan(k, `Birleştir ${n}`, [run(`git merge origin/feat/${key}`), read(file), write(file, 'export const a = 33;\n'), run('git commit -qam "merge: ikisi"')]);
  await k.send(t);
  await k.until(() => asked(k, t).length, 'the turn');
  await allowed(k, sid);
  await k.sideTab('Git');
  await shows(k, (s) => s.push.on);
  const p3 = await press(k, 'git.push');
  await check('the agent merged it as the message said, and Push goes', () => same([p3.error, git(k.host.bare, 'show', `feat/${key}:${file}`)], ['', 'export const a = 33;']));
  await u.finish(key);
  await k.issueIn(key, ['mr', 'done'], 30_000);
  // merged on the server
  git(k.host.bare, 'update-ref', 'refs/heads/main', tip(k.host.bare, `feat/${key}`));
  if (k.host.az) k.host.shut(num);
  else Object.assign(k.world.gitlab.mrs[num], { state: 'merged', merged_at: new Date().toISOString(), sha: tip(k.host.bare, `feat/${key}`) });
  await k.call('jira.list', { refresh: true });
  const row = await k.issueIn(key, ['merged'], 60_000).catch(async () => (await k.issue(key)).row);
  await check('merged: the issue says so by itself', () => row.state === 'merged' || `${row.state}: ${row.detail}`);
  await check('everything is in main: its work tree and its branch here are gone, the person\'s folder is as it was', () => k.until(() => !existsSync(tree) && !git(k.project, 'branch', '--list', `feat/${key}`), 'the work tree to go', 20_000).then(() => same([git(k.project, 'branch', '--show-current'), git(k.project, 'status', '--porcelain')], ['main', '']), () => `tree ${existsSync(tree)}, branch "${git(k.project, 'branch', '--list', `feat/${key}`)}"`));
});

cell('The request of a project session ends on the server: another target, merged, closed – the panel follows, and the next commit asks again', { agents: ONE, hosts: SERVERS, own: true, features: ['git-mr-ended', 'git-open-mr-link', 'git-create-mr-exists'] }, async (k, check) => {
  const dir = await folder(k);
  const b = `feat/biter-${++n}`;
  mate(k.host.bare, 'surum', { 's.md': '1\n' }, 'feat: sürüm');
  await quiet(k, dir);
  git(dir, 'fetch', '-q', k.host.bare, '+refs/heads/*:refs/remotes/origin/*');
  put(dir, { 'biter.md': '1\n' });
  await shows(k, (s) => s.files.length === 1);
  await commits(k, null, 'feat: biter', { name: b });
  await press(k, 'git.request');
  const num = requests(k, b)[0]?.n;
  await shows(k, (s) => s.goes === `!${num} into main`);
  await k.app.evaluate(({ shell }) => { globalThis.__opened = []; shell.openExternal = async (u) => { globalThis.__opened.push(u); }; }).catch(() => undefined);
  await panel(k).locator('[data-goes] .linkbtn').first().click();
  await check('the number opens its page in the browser, not in the window', async () => { const urls = await k.app.evaluate(() => [...(globalThis.__opened ?? []), ...(globalThis.__kurultayOpened ?? [])]); return (k.host.az ? new RegExp(`pullrequest/${num}$`, 'i') : new RegExp(`merge_requests/${num}$`)).test(urls.at(-1) ?? '') || JSON.stringify(urls); });
  // another target, chosen on the server (the panel looks once a minute)
  if (k.host.az) k.host.retarget(num, 'surum'); else k.world.gitlab.mrs[num].target = 'surum';
  await check('its target changed on the server: the panel follows within a minute or so', () => shows(k, (s) => s.goes === `!${num} into surum`, 75_000));
  if (k.host.az) k.host.shut(num); else k.world.gitlab.mrs[num].state = 'merged';
  await check('merged: the number goes', () => shows(k, (s) => !s.goes.includes(`!${num}`), 75_000));
  put(dir, { 'biter.md': '2\n' });
  await shows(k, (s) => s.files.length === 1);
  const c = await commits(k, null, 'feat: sonrası');
  await check('the next commit asks for a branch again', () => c.asked || JSON.stringify(c));
});

cell('Every word for Azure DevOps: issue, Run window, Git tab, lists and Settings speak of pull requests, never of merge requests or GitLab', { agents: ONE, hosts: ['azure'], own: true, features: ['git-server-names'] }, async (k, check) => {
  const key = `APP-${900 + ++n}`;
  const words = async (root, what) => check(what, async () => {
    const t = await k.w.evaluate((sel) => { const e = document.querySelector(sel); if (!e) return 'not there'; const a = [e.innerText, ...[...e.querySelectorAll('[title],[placeholder],[aria-label]')].flatMap((x) => [x.title, x.placeholder, x.getAttribute('aria-label')])]; return a.filter(Boolean).join('\n'); }, root);
    const bad = t.split('\n').filter((l) => /merge request|gitlab/i.test(l)).map((l) => l.trim());
    return (!bad.length && t !== 'not there') || (bad.length ? `says: ${[...new Set(bad)].join(' ¦ ').slice(0, 900)}` : t);
  });
  k.jira.add(key, 'Sözcükler', 'Bir dosya yaz.');
  plan(k, key, [write('sozcuk.md', '1\n')]);
  await k.call('jira.list', { refresh: true });
  await k.go(`#/jira/${key}`);
  await k.w.locator('main aside.details [data-issue-part="actions"]').getByRole('button', { name: 'Run' }).click();
  await k.w.getByRole('dialog', { name: `Run ${key}` }).waitFor();
  await words('[role=dialog]', 'the Run window of an issue');
  await k.w.getByRole('dialog', { name: `Run ${key}` }).locator('[data-where="git"]').click();
  await k.w.waitForTimeout(800);
  await words('[role=dialog]', 'the Run window, Where: Git');
  await k.w.keyboard.press('Escape');
  const sid = await issueManualAgain(k, key);
  await k.sideTab('Git');
  await commits(k, null, 'feat: sözcük', { name: `feat/${key}` });
  await words('aside.details', 'the Git tab before the request');
  await press(k, 'git.request');
  await shows(k, (s) => /^!\d+ into main/.test(s.goes));
  await words('aside.details', 'the Git tab with the request open');
  await k.sideTab('Session');
  await words('aside.details', 'the Session tab of the issue');
  await words('main', 'the whole page of the issue');
  const clean = k.w.locator('main').getByRole('button', { name: 'Clean', exact: true });
  await k.sideTab('Git');
  if (await clean.count()) {
    await ui(k).finish(key).catch(() => undefined);
    await k.issueIn(key, ['mr', 'done'], 30_000).catch(() => undefined);
    await clean.first().click({ timeout: 10_000 }).catch(() => undefined);
    await k.w.locator('.modal.ask').waitFor({ timeout: 5000 }).catch(() => undefined);
    await words('.modal.ask', 'the question of Clean');
    await k.w.keyboard.press('Escape');
  }
  void sid;
  for (const [h, what] of [['#/jira', 'the list of Jira issues'], ['#/queue', 'the queue'], ['#/review', 'Review'], ['#/new', 'a new session']]) {
    await k.go(h);
    await k.w.waitForTimeout(700);
    await words('main', what);
  }
  await words('.side', 'the left side');
});
async function issueManualAgain(k, key) {
  await ui(k).runIssue(key, { where: 'local', place: 'tree', mode: 'manual' });
  await k.issueIn(key, ['yours', 'failed', 'paused'], 90_000);
  const { session } = await k.issue(key);
  await k.ended(session);
  return session;
}

cell('SSH: the key\'s passphrase is asked – before a turn and in the panel; wrong, right, kept; the address stays SSH', { agents: ONE, own: { env: { GIT_SSH_COMMAND: join(tmpdir(), 'kurultay-cells-ssh.sh') } }, features: ['git-signin-ssh', 'session-git-signin'] }, async (k, check) => {
  const { dir, bare, root } = await ownServer(k);
  // (an SSH that takes only this passphrase, then runs what git asks for in the server's folder)
  writeFileSync(join(tmpdir(), 'kurultay-cells-ssh.sh'), ['#!/bin/sh', 'p=""; [ -n "$KURULTAY_SSH_PASS" ] && p=$("$SSH_ASKPASS" "Enter passphrase: ")', 'if [ "$p" != "anahtar cümlem" ]; then echo "git@127.0.0.1: Permission denied (publickey,password)." >&2; exit 255; fi', 'for last; do :; done', `cd '${root}' && eval "$last"`, ''].join('\n'));
  chmodSync(join(tmpdir(), 'kurultay-cells-ssh.sh'), 0o755);
  git(dir, 'remote', 'set-url', 'origin', 'git@127.0.0.1:srv.git');
  const text = plan(k, `SSH ile ${++n}`, [write('ssh.md', '1\n')]);
  const id = await begin(k, dir, text);
  const creds = k.w.getByRole('group', { name: 'Git credentials' });
  await check('before the turn: asked for the passphrase only, no user name', async () => { await creds.waitFor({ timeout: 60_000 }); return same([/SSH asks for the passphrase of your key/.test(await creds.innerText()), await creds.getByLabel('Git user name').count()], [true, 0]); });
  await creds.getByRole('button', { name: 'Skip' }).click();
  await k.until(() => asked(k, text).length, 'the turn');
  await k.ended(id);
  await k.sideTab('Git');
  await commits(k, null, 'feat: ssh', { name: 'feat/ssh' });
  const p = await press(k, 'git.push');
  await check('the panel asks for it too', () => has(p.creds, /asks for the passphrase of your SSH key/));
  const pass = () => panel(k).locator('.gcreds').getByLabel('SSH key passphrase');
  await pass().fill('yanlış');
  await pass().press('Enter');
  await k.w.waitForTimeout(1500);
  await check('a wrong one is asked again', () => pass().waitFor({ timeout: 10_000 }).then(() => true));
  await pass().fill('anahtar cümlem');
  await pass().press('Enter');
  await check('the right one: pushed', async () => { const r = await shows(k, (s) => /^pushed /.test(s.note), 20_000); return r === true ? same(tip(bare, 'feat/ssh'), git(dir, 'rev-parse', 'HEAD')) : r; });
  await check('the address is still the SSH one', () => same(git(dir, 'remote', 'get-url', 'origin'), 'git@127.0.0.1:srv.git'));
  put(dir, { 'ssh.md': '2\n' });
  await shows(k, (s) => s.files.length === 1);
  await commits(k, null, 'feat: ssh 2');
  const p2 = await press(k, 'git.push');
  await check('kept: the next push asks nothing', () => same([p2.creds, p2.error], ['', '']));
  await check('and it is in no file', () => { const at = grep([k.home, join(dir, '.git')], 'anahtar cümlem'); return !at.length || at.join(', '); });
});

cell('A server that is not there, and one that says nothing: Push ends with a reason; Stop of a turn in its fetch ends it at once; Cancel of a sign-in on its way', { agents: ONE, features: ['git-silent-server', 'git-signin-https', 'git-update-project'] }, async (k, check) => {
  const { createServer } = await import('node:net');
  const { dir } = await ownServer(k);
  await quiet(k, dir);
  put(dir, { 'x.md': '1\n' });
  await shows(k, (s) => s.files.length === 1);
  await commits(k, null, 'feat: x', { stay: true });
  git(dir, 'remote', 'set-url', 'origin', 'http://127.0.0.1:9/srv.git');
  const p = await press(k, 'git.push');
  await check('no connection: git\'s reason, the commit stays, Push can be pressed again', async () => (/127\.0\.0\.1/.test(p.error) && /connect|refused|unable to access/i.test(p.error) && (await seen(k)).push.on) || JSON.stringify(p));
  const u = await press(k, () => fromMenu(k, 'Update project'));
  await check('Update project too', () => has(u.error, /connect|refused|unable to access/i));
  // … silent: it takes the connection and never answers
  const socks = new Set();
  const silent = createServer((s) => { socks.add(s); s.on('error', () => undefined); });
  await new Promise((r) => silent.listen(0, '127.0.0.1', r));
  try {
    const two = await ownServer(k);
    git(two.dir, 'remote', 'set-url', 'origin', `http://127.0.0.1:${silent.address().port}/srv.git`);
    const text = plan(k, `Sessiz sunucu ${++n}`, [write('sessiz.md', '1\n')]);
    const id = await begin(k, two.dir, text);
    await k.until(() => socks.size, 'the fetch');
    const t0 = Date.now();
    await k.w.locator('[data-stop]').click();
    await k.ended(id);
    await check('Stop during the fetch: over within seconds, the agent was not started', () => (Date.now() - t0 < 10_000 && !asked(k, text).length) || `${Date.now() - t0} ms, asked ${asked(k, text).length}`);
    await k.sideTab('Git');
    await check('and the panel is free', () => shows(k, (s) => !s.warns.some((x) => /works in this folder/.test(x))));
  } finally {
    for (const s of socks) s.destroy();
    silent.close();
  }
});

cell('A remote of another name, a branch that follows another one: it goes under its own name, the one it followed is left alone', { agents: ONE, features: ['git-push', 'git-force-push', 'git-branch-head', 'git-menu'] }, async (k, check) => {
  const { dir, bare } = await ownServer(k);
  mate(bare, 'dev', { 'dev.md': '1\n' }, 'feat: dev');
  git(dir, 'remote', 'rename', 'origin', 'ofis');
  git(dir, 'fetch', '-q', 'ofis');
  git(dir, 'switch', '-q', '-c', 'is/yan', '--track', 'ofis/dev');
  const dev = tip(bare, 'dev');
  await quiet(k, dir);
  await check('the button says what it follows', () => shows(k, (s) => s.branch === 'is/yan' && s.against === '↑0 ↓0 ofis/dev'));
  const m = await openMenu(k);
  const off = m.getByRole('menuitem', { name: 'Force push …' });
  await check('Force push is off before the branch was asked for – and says why', async () => { const t = await off.getAttribute('title'); return (await off.getAttribute('aria-disabled')) === 'true' && !/^Replace the server/.test(t ?? '') ? true : `off: ${await off.getAttribute('aria-disabled')}, its title: ${t}`; });
  await k.w.keyboard.press('Escape');
  await check('Esc: the menu closes, the focus is on its button again', () => k.w.evaluate(() => !document.querySelector('.gmenu') && document.activeElement?.classList.contains('gbranchbtn')));
  put(dir, { 'yan.md': '1\n' });
  await shows(k, (s) => s.files.length === 1);
  await commits(k, null, 'feat: yan', { stay: true });
  const p = await press(k, 'git.push');
  await check('pushed under its own name, dev is as it was', () => same([p.error, tip(bare, 'is/yan'), tip(bare, 'dev')], ['', git(dir, 'rev-parse', 'HEAD'), dev]));
  await check('it follows its own now', () => shows(k, (s) => s.against === '↑0 ↓0 ofis/is/yan'));
});

cell('The commit text by a model: quotes and thoughts taken off, a word of the person\'s in between, one model down, none left', { agents: ONE, own: true, features: ['git-message-model', 'git-commit-text'] }, async (k, check) => {
  const { dir } = await ownServer(k);
  await quiet(k, dir);
  put(dir, { 'mesaj.md': '1\n' });
  await shows(k, (s) => s.files.length === 1);
  const btn = panel(k).getByRole('button', { name: 'Write it with the agent' });
  await check('nothing ticked: off', () => btn.isDisabled());
  await tick(k, 'mesaj.md');
  const text = panel(k).getByLabel('Commit text', { exact: true });
  const is = (re, ms = 20_000) => k.until(async () => re.test(await text.inputValue()), 'the text', ms).then(() => true, async () => `"${await text.inputValue()}" ${JSON.stringify(await k.w.locator('.toast').allTextContents())}`);
  let answer1 = { content: '<think>\nhmm, uzun düşünce\n</think>\n"docs: mesajı ekle"' };
  const at = [];
  k.other = (r, user) => { if (!/commit message/i.test(user)) return undefined; at.push(user); return answer1; };
  await btn.click();
  await check('without the thoughts and the quotes', () => is(/^docs: mesajı ekle$/));
  await check('it was given only what is staged', () => /mesaj\.md/.test(at[0]) || at[0]?.slice(0, 300));
  await check('nothing is committed by it', () => same(staged(dir), ['mesaj.md']));
  // the person writes while it writes
  answer1 = { content: 'docs: modelin sözü', delayMs: 1500 };
  await text.fill('');
  await btn.click();
  await k.w.waitForTimeout(300);
  await text.fill('docs: benim yazdığım');
  await k.w.waitForTimeout(2200);
  await check('what the person wrote while the model wrote is not lost', () => is(/benim yazdığım/, 500));
  answer1 = { content: '<think>\nbitmeyen düşünce' };
  await btn.click();
  await check('a model that only thinks: said, one writes it oneself', () => k.toast(/the model gave no message – write it yourself/, 30_000).then(() => true));
  answer1 = { content: 'docs: ikinci model' };
  k.down.add('alfa');
  await text.fill('');
  await btn.click({ timeout: 20_000 });
  await check('the first model is down: the other writes', () => is(/^docs: ikinci model$/, 40_000));
  k.down.add('beta');
  await text.fill('docs: elle');
  await btn.click({ timeout: 20_000 });
  await check('none answers: said, the text typed stays', () => k.until(async () => (await k.w.locator('.toast').allTextContents()).some((t) => /overloaded|503|no model|not reachable|answer/i.test(t)), 'the words', 100_000).then(async () => same(await text.inputValue(), 'docs: elle'), async () => JSON.stringify(await k.w.locator('.toast').allTextContents())));
  k.down.clear();
  k.errors.length = 0;
});

cell('A sign-in taken back while it is on its way: nothing is pushed – or the panel says that it was; a hook of the server that takes its time', { agents: ONE, features: ['git-signin-https', 'git-push-protected'] }, async (k, check) => {
  const { gitHttpServer } = await import(join(repo, 'dist', 'test', 'git-http-server.js'));
  const own = await ownServer(k);
  const srv = await gitHttpServer(own.root, 'deniz', 'yavas-Parola-3');
  const h = hook(own.bare, 'pre-receive', 'sleep 4; exit 0', /x/);
  try {
    await quiet(k, own.dir);
    git(own.dir, 'remote', 'set-url', 'origin', `${srv.url}/srv.git`);
    put(own.dir, { 'y.md': '1\n' });
    await shows(k, (s) => s.files.length === 1);
    await commits(k, null, 'feat: y', { stay: true });
    await press(k, 'git.push');
    const c = panel(k).locator('.gcreds');
    await c.getByLabel('Git user name').fill('deniz');
    await c.getByLabel('Git password or token').fill('yavas-Parola-3');
    await c.getByRole('button', { name: 'Push', exact: true }).click();
    await k.w.waitForTimeout(1200);
    await check('while it is sent the box is off', async () => (await c.getByLabel('Git password or token').isDisabled()) && (await c.getByRole('button', { name: 'Push', exact: true }).isDisabled()));
    await c.getByRole('button', { name: 'Cancel' }).click();
    await k.w.waitForTimeout(6000);
    await check('Cancel: the server has nothing – or the panel says that it was pushed', async () => { const s = await seen(k); const there = tip(own.bare, 'main') === git(own.dir, 'rev-parse', 'HEAD'); return !there || /^pushed /.test(s.note) || `pushed without a word: ${JSON.stringify({ note: s.note, error: s.error })}`; });
  } finally { h.off(); await shut(srv); }
});

cell('What the panel shows by itself: a terminal\'s commit, switch and files come up; text and caret stay; Refresh does not ask the server; the tab is kept for the next session and after a restart', { agents: ONE, own: true, features: ['git-auto-look', 'git-tab-open'] }, async (k, check) => {
  const { dir, bare } = await ownServer(k);
  const id = await quiet(k, dir);
  const text = panel(k).getByLabel('Commit text', { exact: true });
  await text.fill('docs: yarım kalmış cümle');
  await text.evaluate((t) => t.setSelectionRange(6, 6));
  git(dir, 'switch', '-q', '-c', 'terminal/dal');
  commit(dir, { 't.md': '1\n' }, 'feat: terminalden');
  put(dir, { 'u.md': '1\n' });
  await check('within a few seconds: branch, commit and file, with no click', () => shows(k, (s) => s.branch === 'terminal/dal' && s.commits[0] === 'feat: terminalden' && s.files.some((f) => f.path === 'u.md'), 9000));
  await check('the text typed, the focus and the caret stay', () => k.w.evaluate(() => { const t = document.querySelector('[data-git] textarea'); return t.value === 'docs: yarım kalmış cümle' && document.activeElement === t && t.selectionStart === 6; }));
  git(dir, 'switch', '-q', 'main');
  mate(bare, 'main', { 'm.md': '1\n' }, 'docs: m');
  await shows(k, (s) => s.branch === 'main');
  await panel(k).getByRole('button', { name: 'Refresh' }).click();
  await k.w.waitForTimeout(800);
  await check('Refresh looks at the folder only: the numbers are as last fetched, and the button says so', async () => same([(await seen(k)).against, /as last fetched/.test(await panel(k).locator('.gbranchbtn').getAttribute('title'))], ['↑0 ↓0 origin/main', true]));
  const two = await ownServer(k);
  await begin(k, two.dir, plan(k, `İkinci oturum ${++n}`, []));
  await check('the next session has its Git tab open', () => panel(k).waitFor({ timeout: 20_000 }).then(() => true));
  await k.again();
  await k.go(`#/s/${encodeURIComponent(id)}`);
  await check('after a restart too', () => panel(k).waitFor({ timeout: 20_000 }).then(() => true));
  await k.go('#/new');
  await k.w.waitForTimeout(500);
  await check('a new session with nothing sent has no Git tab', async () => (await k.w.locator('aside.details .stabs').count()) === 0);
});
