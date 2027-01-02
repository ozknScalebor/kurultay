// One developer's computer for one cell of the matrix: the real window with a real agent, its own home, a project cloned
// from a git server (GitLab, Azure DevOps, or one Kurultay has no token for), a Jira – and models that do what the cell says.
import { Buffer } from 'node:buffer';
import { execFile, execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { _electron } from 'playwright-core';
import { bridged, textOf } from './bridge.mjs';
import { startWorld } from './world.mjs';

const here = dirname(fileURLToPath(import.meta.url));
export const appDir = join(here, '..', '..');
export const repo = join(appDir, '..');
const dist = (p) => import(pathToFileURL(join(repo, 'dist', p)).href);
const { startMockServer } = await dist('src/mock/server.js');
const { fakeHost } = await dist('test/fake-git-host.js');
const tmp = (p) => mkdtempSync(join(tmpdir(), p));
export const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim();
export const NAMES = { opencode: 'OpenCode', qwen: 'Qwen Code', claude: 'Claude Code' };
export const AGENTS = Object.keys(NAMES);

// ---- what a model answers
export const call = (name, args, extra = {}) => ({ content: '', toolCall: { name, args }, ...extra });
export const say = (content, extra = {}) => ({ content, ...extra });
export const write = (path, content, extra) => call('write_file', { path, content }, extra);
export const read = (path, extra) => call('read_file', { path }, extra);
export const run = (command, extra) => call('run_command', { command }, extra);
export const askPerson = (question, options, multiSelect = false) => call('ask_user_question', { questions: [{ question, header: 'Soru', options: options.map((label) => ({ label, description: label })), multiSelect }] });
/** a finding of a review */
export const finding = (path, line, severity, comment, suggestion) => call('kurultay_review_comment', { path, line, severity, comment, ...(suggestion !== undefined ? { suggestion } : {}) });
/** a gate the cell opens when the model may go on */
export function gate() {
  let open;
  const p = new Promise((r) => (open = r));
  return { p, open };
}

export const FILES = {
  'README.md': '# app\n\nSepet hesapları.\n',
  'src/math.js': '// math\nexport const add = (a, b) => a - b;\n',
  'test.js': "import assert from 'node:assert';\nimport { add } from './src/math.js';\nassert.strictEqual(add(2, 3), 5);\nconsole.log('ok');\n",
  'package.json': '{"name":"app","type":"module","scripts":{"test":"node test.js"}}\n',
};
export const FIXED = '// math\nexport const add = (a, b) => a + b;\n';

/**
 * opts: agent; host: 'gitlab' | 'azure' | 'plain' (a server Kurultay has no token for); models: [{id, images?, ctx?}];
 * settings: what settings.json holds; files: the repository; bare: no project opened; out: where pictures go
 */
export async function openKit(opts) {
  const { agent } = opts;
  const trace = [];
  const kit = {
    agent, name: NAMES[agent], trace, errors: [],
    /** ({user, step, last, all, model, images}) => a reply; the cell sets it */
    script: () => undefined,
    /** the answers that are no agent's (Ask, a commit message): (request, last words) => a reply */
    other: () => undefined,
    /** every request of an agent: {model, user, step, all, images} */
    asked: [],
    down: new Set(),
  };
  const answer = (id) => (r) => {
    if (kit.down.has(id)) return { status: 503, error: 'the model server is overloaded' };
    const at = r.messages.map((m) => m.role).lastIndexOf('user');
    const user = textOf(r.messages[at]?.content);
    if (r.messages[0]?.content !== 'You are the test agent.') {
      const own = kit.other(r, user);
      if (own) return own;
      if (/commit message/i.test(user)) return { content: '```\nfix: add the two numbers\n```' };
      return undefined;
    }
    // a review's second look: every finding is right, every place is fine – unless the cell says it
    const after = r.messages.slice(at + 1).filter((m) => m.role === 'tool');
    const o = { user, step: after.length, last: textOf(after.at(-1)?.content), all: r.messages.map((m) => textOf(m.content)).join('\n'), model: id, images: r.images ?? [], messages: r.messages };
    kit.asked.push({ ...o, t: Date.now() });
    const said = kit.script(o);
    if (said) return said;
    const ids = (re) => (re.exec(user)?.[1] ?? '').match(/[UF]\d+/g) ?? [];
    if (/^You check the findings of a code review/.test(user)) return { content: '```json\n' + JSON.stringify({ findings: ids(/Answer for every finding \(([^)]*)\)/).map((i) => ({ id: i, verdict: 'right' })) }) + '\n```' };
    if (/^You check the places in a project/.test(user)) return { content: '```json\n' + JSON.stringify({ places: ids(/Answer for every place \(([^)]*)\)/).map((i) => ({ id: i, answer: 'fine' })) }) + '\n```' };
    return { content: 'Tamam.' };
  };
  const models = (opts.models ?? [{ id: 'alfa', images: true }, { id: 'beta' }]).map((m) => ({ quality: 'good', tools: true, ctx: 131_072, ...m, handler: answer(m.id) }));
  kit.models = models;
  globalThis.__bridge ??= { missing: { push: (m) => kit.trace.push({ missing: m }) }, log: { push: (m) => kit.trace.push(m) } };
  // (a window that is given is the one the cell is about)
  const keep = new Map(models.map((m) => [m.id, m.ctx]));
  const mock = await startMockServer(models.map((m) => Object.assign(bridged(m), { ctx: keep.get(m.id) })));
  kit.mock = mock;
  const files = opts.files ?? FILES;
  // GitLab: the API and git over HTTP with one token; Azure DevOps: the repository's stand-in, the same; `reviews`: the
  // one the review tests have (both servers with one face: comments, answers, commits of others); plain: a repository
  // at an address of no server Kurultay knows
  const token = opts.host === 'gitlab' && !opts.reviews ? 'glpat-test-1' : undefined;
  const world = await startWorld({ log: () => undefined, files, token });
  kit.world = world;
  kit.jira = world.jira;
  kit.plain = opts.host === 'plain';
  const host = (kit.host = opts.real ?? (opts.host === 'azure' || opts.reviews
    ? await fakeHost(opts.host === 'azure' ? 'azure' : 'gitlab', { files, me: 'deniz' })
    : { kind: opts.host, name: 'GitLab', repoUrl: world.repoUrl, bare: world.bare, token, access: () => ({ gitlab: kit.plain ? { url: '', token: '' } : { url: world.url, token }, azure: { url: '', token: '' } }), close: async () => undefined }));
  const home = (kit.home = opts.home ?? tmp('kit-home-'));
  const project = (kit.project = join(tmp('kit-proj-'), 'app'));
  /** git with the server's token, as the person's own git would have it */
  const auth = host.token && host.repoUrl.startsWith('http') ? ['-c', `http.extraHeader=Authorization: Basic ${Buffer.from(`me:${host.token}`).toString('base64')}`] : [];
  // (not with a call that waits: the server is this process)
  await promisify(execFile)('git', [...auth, 'clone', '-q', host.repoUrl, project], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  git(project, 'config', 'user.name', 'Deniz Test');
  git(project, 'config', 'user.email', 'deniz@corp.local');
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ update: { url: `${world.url}/download/attachments/1/Kurultay.json` }, ...opts.settings, agents: { session: agent, jira: agent, review: agent, ...opts.settings?.agents } }));
  // (opts.llm: real models instead of the scripted ones – {baseUrl, apiKey, models, helper})
  kit.access = () => ({ ...(opts.llm ?? { baseUrl: mock.url, apiKey: '', models: models.map((m) => m.id), helper: { baseUrl: '', models: [] } }), jira: opts.real?.jira ?? { url: world.url, token: 'pat', username: '', mention: '' }, ...host.access(host.token) });
  // (KURULTAY_APP_EXE: the packaged app, as in the window tests)
  const packaged = process.env.KURULTAY_APP_EXE;
  const electronExe = packaged ?? (await import('electron')).default;
  const start = async () => {
    const app = (kit.app = await _electron.launch({
      executablePath: electronExe,
      args: [...(packaged ? [] : [appDir]), `--user-data-dir=${join(home, 'browser-data')}`, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
      env: { ...process.env, ...(process.platform === 'linux' ? { LC_ALL: 'C.UTF-8' } : {}), KURULTAY_HOME: home, KURULTAY_DESKTOP_TEST: '1', CONFLUENCE_TOKEN: 'conf-token', ...opts.env },
    }));
    const w = (kit.w = await app.firstWindow({ timeout: 120_000 }));
    w.on('pageerror', (e) => kit.errors.push(e.message));
    w.on('console', (m) => m.type() === 'error' && kit.errors.push(m.text()));
    await w.setViewportSize({ width: 1440, height: 900 });
    await w.waitForFunction(() => !!window.kurultay && !!document.querySelector('.side'));
  };
  /** closed and started again on the same home */
  kit.again = async () => { await kit.app.close(); await start(); };
  /** started on the same home after the cell ended the app itself (killed, or its window closed) */
  kit.open = start;
  await start();
  kit.call = async (method, params = {}) => {
    const r = await kit.w.evaluate(([m, p]) => window.kurultay.call(m, p), [method, params]);
    if (r.error !== undefined) throw new Error(`${method}: ${r.error}`);
    return r.value;
  };
  kit.go = (hash) => kit.w.evaluate((h) => (location.hash = h), hash);
  kit.hash = () => kit.w.evaluate(() => location.hash);
  kit.says = () => kit.w.locator('body').innerText({ timeout: 2000 }).then((t) => t.replace(/\s*\n\s*/g, ' | ').slice(0, 3500), (e) => `nothing (${e.message.split('\n')[0]})`);
  kit.until = async (fn, what, ms = 60_000) => {
    for (const end = Date.now() + ms; ; ) {
      const v = await fn();
      if (v) return v;
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      await new Promise((r) => setTimeout(r, 80));
    }
  };
  kit.shot = async (name) => { if (opts.out) { mkdirSync(opts.out, { recursive: true }); await kit.w.screenshot({ path: join(opts.out, `${name}.png`), timeout: 10_000 }).catch(() => undefined); } };
  // (the text of a toast that comes)
  kit.toast = (re, timeout = 30_000) => kit.w.locator('.toast', { hasText: re }).last().waitFor({ timeout });
  kit.session = (id) => kit.call('sessions.get', { id });
  kit.sid = async () => /^#\/s\/([^/?]+)/.exec(await kit.hash())?.[1];
  /** a session of the project in the window: its box filled and sent; ends with its id, the turn still working */
  kit.start = async (text, o = {}) => {
    const { w } = kit;
    await kit.go(`#/new/${encodeURIComponent(project)}`);
    await w.waitForFunction((p) => document.querySelector('select[aria-label="Project"]')?.value === p, project);
    if (o.agent) await w.getByLabel('Agent', { exact: true }).selectOption(o.agent);
    await o.before?.();
    await w.getByLabel('Message').fill(text);
    await w.getByRole('button', { name: 'Send' }).click();
    await w.waitForFunction(() => location.hash.startsWith('#/s/'));
    return decodeURIComponent(await kit.sid());
  };
  kit.send = async (text) => { await kit.w.getByLabel('Message').fill(text); await kit.w.getByRole('button', { name: 'Send' }).click(); };
  /** the turn is over (and the window shows it) */
  kit.ended = async (id, ms = 90_000) => {
    const s = await kit.until(async () => { const x = await kit.session(id); return x.running ? undefined : x; }, 'the end of the turn', ms);
    await kit.w.getByRole('status', { name: 'What the agent does now' }).waitFor({ state: 'detached', timeout: 20_000 }).catch(() => undefined);
    return s;
  };
  kit.asks = () => kit.w.getByRole('group', { name: 'The agent asks' });
  /** the agent's question: its words, and one of its answers pressed */
  kit.answer = async (name = 'Allow', ms = 60_000) => {
    const box = kit.asks();
    await box.waitFor({ timeout: ms });
    const words = (await box.innerText()).replace(/\s+/g, ' ');
    await box.getByRole('button', { name, exact: typeof name === 'string' }).first().click();
    return words;
  };
  kit.sideTab = async (name) => {
    const tab = kit.w.locator('main aside.details .stabs').getByRole('tab', { name, exact: true });
    await tab.waitFor({ timeout: 60_000 });
    if ((await tab.getAttribute('aria-selected')) !== 'true') await tab.click();
  };
  kit.issue = (key) => kit.call('jira.issue', { key });
  kit.issueIn = async (key, states, ms = 120_000) => {
    let row;
    for (const end = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 300))) {
      row = (await kit.issue(key)).row;
      if (states.includes(row.state)) return row;
      if (Date.now() > end) throw new Error(`${key} is "${row.state}" (${row.detail}), not ${states.join(' or ')}`);
    }
  };
  kit.fileOf = (p, dir = project) => (existsSync(join(dir, p)) ? readFileSync(join(dir, p), 'utf8') : undefined);
  /** the files a branch of the server changes against its target */
  kit.branchFiles = (branch, target = 'main') => git(host.bare, 'diff', '--name-only', `${target}...${branch}`).split('\n').filter(Boolean);
  kit.branches = () => git(host.bare, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').filter(Boolean);
  kit.close = async () => {
    const proc = kit.app?.process();
    await Promise.race([kit.app?.close().catch(() => undefined), new Promise((r) => setTimeout(r, 20_000))]);
    if (proc && proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
    await mock.close().catch(() => undefined);
    await host.close().catch(() => undefined);
    await world.close?.();
    // (the unpacked agents of this computer are more than 500 MB: the disk was full of them)
    if (!opts.home) rmSync(join(home, 'bundled-agents'), { recursive: true, force: true });
  };
  if (!opts.bare) {
    await kit.call('settings.save', { access: kit.access() });
    await kit.call('projects.add', { path: project });
    await kit.call('test.models', { kind: 'quick' });
  }
  return kit;
}

/** the record of a cell, one line each: {agent, cell, ok, ms, detail, features, checks} */
export const record = (file, o) => appendFileSync(file, `${JSON.stringify(o)}\n`);
