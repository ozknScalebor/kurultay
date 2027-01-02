// The desktop app end to end: the real Electron window, every screen and button, against the mock
// model server, a fake Jira and GitLab, and a local "GitLab" repository. Run: npm test (in desktop/,
// after "npm run build" in the repository). On Linux without a display: xvfb-run -a npm test.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { _electron } from 'playwright-core';
import { agentsInPlace } from './agents-in-place.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const appDir = join(here, '..');
const repo = join(appDir, '..');
const { startMockServer, DEFAULT_MOCK_MODELS } = await import(pathToFileURL(join(repo, 'dist', 'src', 'mock', 'server.js')).href);
const { projectStateDir } = await import(pathToFileURL(join(repo, 'dist', 'src', 'config.js')).href);
/** where Kurultay keeps what it knows about a project: under the test's home, not in the project */
const stateOf = (root) => { process.env.KURULTAY_HOME = home; return projectStateDir(root); };
const shots = process.env.KURULTAY_UI_SHOTS ? join(appDir, 'test-output') : undefined;
if (shots) mkdirSync(shots, { recursive: true });

const tmp = (p) => mkdtempSync(join(tmpdir(), p));
const write = (root, files) => {
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), c);
  }
  return root;
};
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
/** the merge requests of the fake GitLab (filled when its repository is made), what was said on them, and what a review sent */
const MRS = {};
const mrTalk = { 2: [{ id: 'd1', notes: [{ id: 1, body: 'Bir cümle daha iyi olur.', author: 'ayse', position: { new_path: 'README.md', old_path: 'README.md', new_line: 3 } }, { id: 2, body: 'Ekledim.', author: 'oz' }] }, { id: 'd2', notes: [{ id: 3, body: 'Genel olarak **tamam**.', author: 'ali' }] }] };
const mrPosts = [];
/** Kurultay's answers in the threads of a merge request */
const mrReplies = [];
/** what the reviewer of the mock does, step by step: one finding on the file the merge request changes, then its closing word */
/** the review of "Slow one": 'hold' – one finding, then it waits until reviewHeld lets go; 'silent' – it thinks until then; 'fail' – it says nothing at all */
let slowReview = 'hold';
/** set while the agent of the session that is stopped must keep working */
let stopHeld;
/** a long answer that comes slowly (12 characters a piece, 40 ms apart): the window shows it as it comes */
/** the last words of the agent that narrates its steps wait for this (the test lets them come) */
let narrateHeld = Promise.resolve();
/** the first answer of ABC-15 (Auto) waits for this; set once the agent asked for it */
let noteHeld = Promise.resolve();
let midAsked = false;
/** the turn "HOLD ME A WHILE" works until this lets go: what is written meanwhile waits */
let pendingHeld = Promise.resolve();
const SLOW_UI = `${Array.from({ length: 24 }, (_, i) => `Part ${i + 1} of the slow answer.`).join(' ')} The end: \`clamp(v, lo, hi)\`.`;
let reviewHeld;
/** a local review's closing word waits for this */
let localHeld = Promise.resolve();
/** the GitLab of the test refuses its lists while this is set */
let gitlabDown = false;
/** the server of the test answers a request (its method and address) after this – one that hangs */
let serverHeld;
/** set by remote(): open a merge request of a new branch, and put a commit on one that is open */
let openMr;
let moveMr;
/** the reviewer's words in the scripts (review_comment, finish) as the test agent does them: Kurultay's MCP tool, the last message */
const asAgent = (reply) => {
  const tc = reply?.toolCall;
  if (!reply || !tc) return reply ?? { content: '' };
  const rest = { ...reply };
  delete rest.toolCall;
  if (tc.name === 'finish') return { ...rest, content: tc.args.summary };
  return { ...rest, content: '', toolCall: { ...tc, name: `kurultay_${tc.name}` } };
};
/** what each review agent was asked first (the task, with the person's notes) */
const reviewBriefs = [];
const reviewScript = (task, step) =>
  /Title: Slow one/.test(task)
    ? slowReview === 'fail'
      ? { content: '' }
      : slowReview === 'silent'
      ? { content: '', thinks: reviewHeld }
      : slowReview === 'left out'
      ? [{ content: '', toolCall: { name: 'review_comment', args: { path: 'NOTES.md', line: 2, severity: 'minor', comment: 'Bu not eksik.' } } }, { content: '', toolCall: { name: 'review_comment', args: { path: 'NOTES.md', line: 1, severity: 'major', comment: 'Bu başlığın altında **hiç not yok**.' } } }, { content: '', toolCall: { name: 'finish', args: { summary: 'Bir not eklendi, 2 sorun var.' } } }][step]
      : [{ content: '', toolCall: { name: 'review_comment', args: { path: 'NOTES.md', line: 2, severity: 'minor', comment: 'Bu not eksik.' } } }, { content: '', toolCall: { name: 'finish', args: { summary: 'Bir not.' } }, after: reviewHeld }][step]
    : [
    /One more test/.test(task)
      ? { content: '', toolCall: { name: 'review_comment', args: { path: 'test.js', line: 6, severity: 'nit', comment: 'Bu durum zaten kapsanıyor.' } } }
      : { content: '', toolCall: { name: 'review_comment', args: { path: 'src/mathutil.js', line: 3, severity: 'major', comment: 'Üst sınır yerine `min` kullanılmış: `clamp(42, 0, 10)` 0 döner.', suggestion: '  return Math.min(Math.max(value, min), max);' } } },
    { content: '', toolCall: { name: 'finish', args: { summary: /One more test/.test(task) ? 'Bir test eklendi.' : 'clamp eklendi; üst sınır yanlış.' } } },
  ][step];
/** the reviewer of a local review: a finding with a fix, one without, then its closing word */
const localScript = (step) => [
  { content: '', toolCall: { name: 'review_comment', args: { path: 'src/mathutil.js', line: 3, severity: 'major', comment: 'Üst sınır yerine `min` kullanılmış.', suggestion: '  return Math.min(Math.max(value, min), max);' } } },
  { content: '', toolCall: { name: 'review_comment', args: { path: 'src/extra.js', line: 1, severity: 'minor', comment: 'Bu dosyanın testi yok.', suggestion: 'import assert from "node:assert";\nassert.ok(true);' } } },
  { content: '', toolCall: { name: 'review_comment', args: { path: 'src/extra.js', line: 1, severity: 'major', comment: 'Bu sabit başka yerde de tanımlı olabilir.' } } },
  { content: '', toolCall: { name: 'finish', args: { summary: 'clamp yanlış; extra.js test edilmemiş.' } }, after: localHeld },
][step];
const TODO = '// math utilities\nexport function clamp(value, min, max) {\n  throw new Error("TODO");\n}\n';
const STATS_PATH = 'src/reporting/quarterly/aggregated-user-statistics-of-every-department/stats.py';
const STATS = 'def mean(values):\n    total = sum(values)\n    return total / len(values)\n\n\ndef read_config(path):\n    f = open(path)\n    data = f.read()\n    return eval(data)\n\n\ndef find_user(conn, name):\n    cur = conn.execute("SELECT id FROM users WHERE name = \'" + name + "\'")\n    return cur.fetchone()[0]\n';
const STATS_FIXED = STATS.replace('def read_config', 'import ast\n\n\ndef read_config').replace('eval(data)', 'ast.literal_eval(data)').replace(/ {4}cur = conn[^]*$/, '    cur = conn.execute("SELECT id FROM users WHERE name = ?", [name])\n    row = cur.fetchone()\n    return row[0] if row else None\n');
const DONE_CLAMP = '// math utilities\nexport function clamp(value, min, max) {\n  return Math.min(Math.max(value, min), max);\n}\n';
/** … as the local reviewer finds it: its upper bound is wrong */
const WRONG_CLAMP = DONE_CLAMP.replace('min), max)', 'min), min)');
/** the "model" behind the bundled agent's stand-in (test/scripted-acp-agent.ts): what it does for each message of the tests */
function agentScript(r) {
  const msgs = r.messages;
  const at = msgs.map((m) => m.role).lastIndexOf('user');
  const user = String(msgs[at]?.content ?? '');
  const step = msgs.slice(at + 1).filter((m) => m.role === 'tool').length;
  const call = (name, args) => ({ content: '', toolCall: { name, args } });
  const say = (content) => ({ content });
  // the second look of a review: every finding is right, but for the ones the code says nothing about
  const second = /Answer for every (finding|place) \(([^)]*)\)/.exec(user);
  if (second) {
    const unsure = (id) => new RegExp(`^${id}, .*(?:başka yerde de tanımlı|Bu not eksik)`, 'm').test(user);
    const wrong = (id) => new RegExp(`^${id}, .*hiç not yok`, 'm').test(user);
    const answers = (second[2].match(/[UF]\d+/g) ?? []).map((id) => (second[1] === 'place' ? { id, answer: 'fine' } : wrong(id) ? { id, verdict: 'wrong', why: '`One note.` satırı başlığın altında duruyor', proof: { path: 'NOTES.md', line: 3, code: 'One note.' } } : unsure(id) ? { id, verdict: 'unsure', question: 'Bilerek mi böyle?' } : { id, verdict: 'right' }));
    return say(`\`\`\`json\n${JSON.stringify({ [`${second[1]}s`]: answers })}\n\`\`\``);
  }
  // the closing word once more, as the second look took a finding out
  if (/^\[Kurultay\] The findings were checked once more/.test(user)) return say('Bir not eklendi.');
  if (/ABC-15: Mid-step note/.test(user)) {
    midAsked = true;
    return [{ ...call('write_file', { path: 'mid.txt', content: 'one\n' }), after: noteHeld }][step] ?? say('mid.txt is written.');
  }
  if (/Also write mid2\.txt/.test(user)) return [call('write_file', { path: 'mid2.txt', content: 'two\n' })][step] ?? say('mid2.txt is written too.');
  if (/Tell me slowly about clamp|ABC-13: Slow issue/.test(user)) return { content: SLOW_UI, chunkMs: 40 };
  if (stopHeld && /Implement clamp, then stop/.test(user)) return { content: '', after: stopHeld };
  // a small model at the comments of a merge request: it answers in its own form and leaves one out, then does the one it was to leave, too
  if (/# Review comments on the merge request[^]*User statistics/.test(user)) return say('**Comment 1 (satır 9):** `eval()` güvenli değil, `ast.literal_eval()` kullanılmalı.\n\nComment 2 (satır 13): SQL injection riski var, parametreli sorgu kullanılmalı.\n\nİkisi de doğru.');
  if (/# What I chose[^]*stats\.py/.test(user)) return [call('write_file', { path: STATS_PATH, content: STATS_FIXED })][step] ?? say('Comment 1: done\nComment 2: done\nComment 3: not done – İstenmedi.');
  // the comments of a merge request handed to the work (Fix with AI): weighed first, then what the developer decided
  if (/# Review comments on the merge request/.test(user)) return say('Comment 1: do – a named constant reads better; I would add LIMIT.\nComment 2: skip – this project has no test framework.');
  // a finding of a local review handed to the agent: weighed first, then what the person says
  if (/^A review of [^]*found this:/m.test(user)) return say('It is right: nothing uses `extra`. I would take the file out – shall I?');
  if (/^What would you name it\?$/m.test(user)) return say('LIMIT: it is the only one in this file.');
  if (/# What I chose/.test(user)) return [call('write_file', { path: 'src/mathutil.js', content: `${DONE_CLAMP}export const LIMIT = 10;\n` })][step] ?? say('LIMIT is added.\n\nComment 1: done');
  // a Jira issue, done unattended: ABC-7 implements clamp, ABC-9 adds a line to a log
  if (/Nobody is watching this work/.test(user)) return [/ABC-9/.test(user) ? call('write_file', { path: 'second.log', content: 'second issue\n' }) : call('write_file', { path: 'src/mathutil.js', content: DONE_CLAMP })][step] ?? say('Done; the tests pass.');
  // a Jira issue worked on with the person (Manual): it asks first, then writes; a message of theirs adds a line
  if (/ABC-12: Direct issue/.test(user)) return [call('write_file', { path: 'src/direct.js', content: 'export const direct = true;\n' })][step] ?? say('src/direct.js is written.');
  if (/ABC-23: Reviewed issue/.test(user)) return [call('write_file', { path: 'src/mathutil.js', content: WRONG_CLAMP }), call('write_file', { path: 'src/extra.js', content: 'export const extra = 1;\n' })][step] ?? say('clamp is written.');
  if (/ABC-21: Folder issue/.test(user)) return [call('write_file', { path: 'src/folder.js', content: 'export const folder = 1;\n' })][step] ?? say('src/folder.js is written.');
  if (/ABC-11: Manual issue/.test(user)) return [call('ask_user', { question: 'Should the helper keep the case?' }), call('write_file', { path: 'src/helper.js', content: 'export const helper = (s) => s;\n' })][step] ?? say('The helper is written.');
  if (/^Add a line about it to README\.md$/m.test(user)) return [call('write_file', { path: 'README.md', content: '# app\n\nhelper(s) keeps s.\n' })][step] ?? say('README.md has the line.');
  // an agent that says what it does between its steps (Qwen Code, OpenCode do): its words and steps, one after another
  if (/HOLD ME A WHILE/.test(user)) return { content: 'Held a while.', after: pendingHeld };
  if (/NARRATE AS YOU GO/.test(user)) return [{ content: 'First I read the README.', toolCall: { name: 'write_file', args: { path: 'notes.txt', content: 'one\n' } }, chunkMs: 20 }, { content: 'Now the rest of the project.', toolCall: { name: 'write_file', args: { path: 'notes.txt', content: 'two\n' } }, chunkMs: 20 }][step] ?? { content: 'The answer: the project has a README.', chunkMs: 20, after: narrateHeld };
  if (/EDIT, THEN ASK/.test(user)) return [call('write_file', { path: 'src/long.js', content: Array.from({ length: 30 }, (_, i) => `export const v${i} = ${i};`).join('\n') + '\n' }), call('ask_user', { question: 'Keep all thirty values?' })][step] ?? say('Done: kept them.');
  if (/PLAN FIRST/.test(user)) return [call('exit_plan_mode', { plan: '1. Return Math.min(Math.max(value, min), max) in src/mathutil.js\n2. Run node test.js' })][step] ?? say('Kept planning; nothing changed.');
  if (/ASK THE USER/.test(user)) return [call('ask_user', { question: 'Should clamp also accept min > max (swap them)?' }), call('write_file', { path: 'src/mathutil.js', content: DONE_CLAMP })][step] ?? say('Done: clamp swaps them.');
  if (/^Implement clamp in src\/mathutil\.js$/m.test(user)) return [call('todo', { items: [{ content: 'Read src/mathutil.js', status: 'completed' }, { content: 'Implement clamp', status: 'in_progress' }, { content: 'Run the tests', status: 'pending' }] }), call('write_file', { path: 'src/mathutil.js', content: DONE_CLAMP }), call('run_command', { command: 'node test.js' })][step] ?? say('clamp keeps the value between min and max; the tests pass.');
  if (/^My comments on your changes/m.test(user)) return say('Kept as it is: the throw is gone on purpose.');
  if (/^Change the plan: write the test first/m.test(user)) return say('## Steps\n1. Write a test for `clamp(42, 0, 10)` first.\n2. Return `Math.min(Math.max(value, min), max)`.\n3. Run `node test.js`.');
  if (/Implement clamp once more|^Do it$|^Do the plan/m.test(user)) return [call('write_file', { path: 'src/mathutil.js', content: DONE_CLAMP })][step] ?? say('Done.');
  if (/Make a plan/.test(user)) return say('## Steps\n1. In `src/mathutil.js` return `Math.min(Math.max(value, min), max)` instead of throwing.\n2. Run `node test.js`.');
  if (/Which file has clamp/.test(user)) return say(`clamp is in src/mathutil.js (answered by ${r.model})`);
  if (/Where is clamp/.test(user)) return say('clamp is defined in src/mathutil.js');
  return say('OK');
}
const PROJECT = {
  'src/mathutil.js': TODO,
  'test.js': "import { clamp } from './src/mathutil.js';\nimport assert from 'node:assert';\nassert.strictEqual(clamp(5,0,10),5);\nassert.strictEqual(clamp(-3,0,10),0);\nassert.strictEqual(clamp(42,0,10),10);\n",
  'package.json': '{"type":"module"}',
  'kurultay.config.json': JSON.stringify({ verify: { test: 'node test.js' } }),
};

const home = tmp('k-ui-home-');
const project = write(tmp('k-ui-proj-'), { ...PROJECT, '.agents/skills/repo-rules/SKILL.md': '---\nname: repo-rules\ndescription: Rules the repository carries\n---\n1. keep it\n' });
git(project, 'init', '-q');
const skillSrc = write(tmp('k-ui-skills-'), { 'imported/SKILL.md': '---\nname: imported\ndescription: An imported skill\n---\nsteps\n' });

function remote() {
  const bare = join(tmp('k-ui-remote-'), 'app.git');
  mkdirSync(bare);
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  const seed = write(tmp('k-ui-seed-'), PROJECT);
  git(seed, 'init', '-q', '-b', 'main');
  git(seed, 'add', '.');
  git(seed, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  git(seed, 'push', '-q', bare, 'main');
  // three open merge requests for the review: each a branch, its head where GitLab keeps it (refs/merge-requests/<iid>/head)
  const base = git(seed, 'rev-parse', 'HEAD').trim();
  const branch = (iid, name, files, message) => {
    git(seed, 'checkout', '-q', '-b', name, 'main');
    write(seed, files);
    git(seed, 'add', '.');
    git(seed, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', message);
    git(seed, 'push', '-q', bare, name);
    const sha = git(seed, 'rev-parse', 'HEAD').trim();
    git(bare, 'update-ref', `refs/merge-requests/${iid}/head`, sha);
    git(seed, 'checkout', '-q', 'main');
    MRS[iid] = { iid, sha, base, branch: name, title: message };
  };
  openMr = branch;
  moveMr = (iid, files, message) => {
    git(seed, 'checkout', '-q', MRS[iid].branch);
    write(seed, files);
    git(seed, 'add', '.');
    git(seed, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', message);
    git(seed, 'push', '-q', bare, MRS[iid].branch);
    MRS[iid].sha = git(seed, 'rev-parse', 'HEAD').trim();
    git(bare, 'update-ref', `refs/merge-requests/${iid}/head`, MRS[iid].sha);
    git(seed, 'checkout', '-q', 'main');
  };
  branch(1, 'feat/clamp', { 'src/mathutil.js': '// math utilities\nexport function clamp(value, min, max) {\n  return Math.min(Math.max(value, min), min);\n}\n' }, 'Implement clamp');
  branch(2, 'docs/readme', { 'README.md': '# app\n\nMath utilities.\n' }, 'Add a readme');
  branch(3, 'test/more', { 'test.js': PROJECT['test.js'] + 'assert.strictEqual(clamp(0,0,0),0);\n' }, 'One more test');
  return bare;
}

async function fakeServers() {
  const comments = [];
  const issues = [
    { key: 'ABC-7', fields: { summary: 'Implement clamp', description: `Implement clamp(value, min, max) in src/mathutil.js @kurultay{repo:${pathToFileURL(bare).href},target_branch:main}\n{code:javascript}\nclamp(5, 0, 10) === 5\n{code}`, status: { name: 'To Do' }, updated: '2026-11-29', project: { key: 'ABC' }, comment: { comments: [] } } },
    { key: 'ABC-9', fields: { summary: 'Second issue', description: `Something else @kurultay{repo:${pathToFileURL(bare).href}}`, status: { name: 'To Do' }, updated: '2026-11-29', project: { key: 'ABC' }, comment: { comments: [] } } },
  ];
  /** Confluence's pages (bug reports): the download page is 1 */
  const confl = { pages: new Map([['1', { id: '1', title: 'Kurultay downloads', version: 1, body: '<p>Download</p>' }]]), refuse: false };
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const url = req.url ?? '';
    await serverHeld?.(req.method, url);
    const json = (code, v) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(v));
    if (url.startsWith('/rest/api/2/search')) return json(200, { issues });
    if (url === '/rest/api/2/serverInfo') return json(200, { version: '8.20.4', deploymentType: 'Server' });
    if (url === '/rest/api/2/myself') return json(200, { name: 'oz', displayName: 'Test User' });
    if (url.startsWith('/rest/api/2/mypermissions')) return json(200, { permissions: { ADD_COMMENTS: { havePermission: true } } });
    const m = /^\/rest\/api\/2\/issue\/([^/?]+)(\/comment)?/.exec(url);
    if (m) {
      if (m[2]) {
        comments.push(JSON.parse(raw).body);
        return json(201, { id: String(100 + comments.length) });
      }
      return json(200, issues.find((i) => i.key === m[1]) ?? {});
    }
    // the download server of the updates (a Confluence attachment): it wants the token
    if (url.startsWith('/download/')) {
      if (req.headers.authorization !== 'Bearer conf-token') return void res.writeHead(302, { location: '/login.action' }).end();
      if (url.endsWith('/Kurultay.json')) return json(200, update.manifest());
      if (url.endsWith('/Kurultay.exe')) return void res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(update.exe);
    }
    if (url === '/login.action') return void res.writeHead(200, { 'content-type': 'text/html' }).end('<html>Log in</html>');
    // Confluence's REST API (bug reports): the download page (1, space KUR) and the pages made under it
    if (url.startsWith('/rest/api/content') || url.startsWith('/rest/api/user/current')) {
      if (req.headers.authorization !== 'Bearer conf-token') return json(401, { message: 'not signed in' });
      const view = (pg, body) => ({ id: pg.id, title: pg.title, space: { key: 'KUR' }, version: { number: pg.version }, ...(body ? { body: { storage: { value: pg.body } } } : {}), _links: { webui: `/pages/viewpage.action?pageId=${pg.id}` } });
      const u = new URL(url, 'http://x');
      const withBody = (u.searchParams.get('expand') ?? '').includes('body.storage');
      if (u.pathname === '/rest/api/user/current') return json(200, { displayName: 'Test User' });
      const one = /^\/rest\/api\/content\/(\d+)$/.exec(u.pathname);
      if (one && req.method === 'GET') return confl.pages.has(one[1]) ? json(200, view(confl.pages.get(one[1]), withBody)) : json(404, { message: 'No content found' });
      if (u.pathname === '/rest/api/content' && req.method === 'GET') return json(200, { results: [...confl.pages.values()].filter((pg) => pg.title === u.searchParams.get('title')).map((pg) => view(pg, withBody)) });
      const b = raw ? JSON.parse(raw) : {};
      if (u.pathname === '/rest/api/content' && req.method === 'POST') {
        const pg = { id: String(500 + confl.pages.size), title: b.title, parent: b.ancestors[0].id, version: 1, body: b.body.storage.value };
        confl.pages.set(pg.id, pg);
        return json(200, view(pg, false));
      }
      if (one && req.method === 'PUT') {
        if (confl.refuse) return json(403, { message: 'Not permitted' });
        const pg = confl.pages.get(one[1]);
        pg.version = b.version.number;
        pg.body = b.body.storage.value;
        return json(200, view(pg, false));
      }
    }
    // the merge requests of the review
    const person = (u) => ({ username: u, name: { oz: 'Test User', ayse: 'Ayşe', ali: 'Ali' }[u] ?? u });
    const mrView = (m) => ({ iid: m.iid, project_id: 7, title: m.title, description: `About: ${m.title}`, author: person(m.iid === 2 ? 'oz' : 'ali'), source_branch: m.branch, target_branch: 'main', web_url: `https://gitlab.local/team/app/-/merge_requests/${m.iid}`, updated_at: '2026-12-01T10:00:00Z', sha: m.sha, draft: false, user_notes_count: (mrTalk[m.iid] ?? []).reduce((n, d) => n + d.notes.length, 0), reviewers: m.iid === 1 ? [person('oz')] : [], assignees: [], labels: [], references: { full: `team/app!${m.iid}` }, diff_refs: { base_sha: m.base, start_sha: m.base, head_sha: m.sha } });
    if (url === '/api/v4/user') return json(200, person('oz'));
    if (url.startsWith('/api/v4/merge_requests?')) return gitlabDown ? json(503, { message: '503 Service Unavailable' }) : json(200, Object.values(MRS).map(mrView));
    if (url === '/api/v4/projects/7') return json(200, { path_with_namespace: 'team/app', http_url_to_repo: pathToFileURL(bare).href });
    // the repositories the token reaches (Run's window)
    if (url.startsWith('/api/v4/projects?')) return json(200, [{ path_with_namespace: 'team/app', http_url_to_repo: pathToFileURL(bare).href, default_branch: 'main' }, { path_with_namespace: 'team/docs', http_url_to_repo: pathToFileURL(join(tmpdir(), 'k-ui-no-docs.git')).href, default_branch: 'main' }].filter((p) => p.path_with_namespace.includes(new URL(url, 'http://x').searchParams.get('search') ?? '')));
    // the change of a merge request file by file (for the lines a comment stands on); no earlier versions are kept
    // Kurultay's answer in a thread of a merge request
    const ans = /^\/api\/v4\/projects\/[^/]+\/merge_requests\/(\d+)\/discussions\/([^/?]+)\/notes$/.exec(url);
    if (ans && req.method === 'POST') {
      const d = (mrTalk[ans[1]] ?? []).find((x) => x.id === decodeURIComponent(ans[2]));
      if (!d) return json(404, { message: '404 Not found' });
      const id = 900 + mrReplies.length;
      mrReplies.push({ iid: Number(ans[1]), discussion: d.id, body: JSON.parse(raw).body });
      d.notes.push({ id, body: JSON.parse(raw).body, author: 'oz' });
      return json(201, { id });
    }
    // the open merge request of a branch (a second one of a branch is refused: 409)
    if (/^\/api\/v4\/projects\/[^/]+\/merge_requests\?/.test(url) && req.method === 'GET') {
      const b = new URL(url, 'http://x').searchParams.get('source_branch');
      return json(200, Object.values(MRS).filter((m) => m.branch === b).map(mrView));
    }
    const df = /^\/api\/v4\/projects\/[^/]+\/merge_requests\/(\d+)\/(diffs|versions)(?:\?.*)?$/.exec(url);
    if (df) {
      const mr = MRS[df[1]];
      if (!mr) return json(404, { message: '404 Not found' });
      if (df[2] === 'versions') return json(200, []);
      return json(200, git(bare, 'diff', '--no-color', mr.base, mr.sha).split(/^diff --git /m).filter(Boolean).map((part) => {
        const to = /^\+\+\+ b\/(.+)$/m.exec(part)?.[1] ?? '';
        const at = part.indexOf('\n@@ ');
        return { old_path: /^--- a\/(.+)$/m.exec(part)?.[1] ?? to, new_path: to, diff: at < 0 ? '' : part.slice(at + 1) };
      }));
    }
    const rv = /^\/api\/v4\/projects\/[^/]+\/merge_requests\/(\d+)(\/discussions|\/notes)?(?:\?.*)?$/.exec(url);
    if (rv) {
      const mr = MRS[rv[1]];
      if (!mr) return json(404, { message: '404 Not found' });
      if (!rv[2]) return json(200, mrView(mr));
      const talk = (mrTalk[mr.iid] ??= []);
      if (req.method === 'GET') return json(200, talk.map((d) => ({ id: d.id, notes: d.notes.map((n) => ({ id: n.id, body: n.body, author: person(n.author), created_at: '2026-12-01T10:00:00Z', system: false, resolvable: !!n.position, resolved: false, ...(n.position ? { position: { head_sha: mr.sha, ...n.position } } : {}) })) })));
      const sent = JSON.parse(raw);
      mrPosts.push({ iid: mr.iid, kind: rv[2] === '/notes' ? 'note' : 'line', ...sent });
      talk.push({ id: `p${mrPosts.length}`, notes: [{ id: 100 + mrPosts.length, body: sent.body, author: 'oz', ...(sent.position ? { position: sent.position } : {}) }] });
      return json(201, { id: `p${mrPosts.length}` });
    }
    if (url === '/api/v4/version') return json(200, { version: '19.2.7-ee' });
    if (url === '/api/v4/personal_access_tokens/self') return json(200, { scopes: ['api'], expires_at: null });
    if (url.includes('/merge_requests')) {
      // the second issue takes a while, so that it can be stopped while it runs
      if (/ABC-9/.test(raw)) await new Promise((r) => setTimeout(r, 3000));
      const asked = raw ? JSON.parse(raw) : {};
      if (Object.values(MRS).some((m) => m.branch === asked.source_branch)) return json(409, { message: ['Another open merge request already exists for this source branch'] });
      // ABC-20's merge request is one of the list (the Review place), its head where GitLab keeps it
      if (/ABC-20/.test(raw)) {
        const sha = git(bare, 'rev-parse', asked.source_branch).trim();
        git(bare, 'update-ref', 'refs/merge-requests/20/head', sha);
        MRS[20] = { iid: 20, sha, base: git(bare, 'merge-base', 'main', asked.source_branch).trim(), branch: asked.source_branch, title: asked.title };
        return json(201, { web_url: 'https://gitlab.local/team/app/-/merge_requests/20', iid: 20 });
      }
      return json(201, { web_url: `https://gitlab.local/team/app/-/merge_requests/${/ABC-9/.test(raw) ? 9 : /ABC-11/.test(raw) ? 11 : 7}`, iid: 7 });
    }
    if (url.includes('/repository/branches/')) return json(200, { name: 'main' });
    if (url.includes('/repository/files/')) return json(404, {});
    if (url.startsWith('/api/v4/projects/')) return json(200, { default_branch: 'main', permissions: { project_access: { access_level: 40 } } });
    return json(404, {});
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, comments, issues, confl, close: () => {
    server.closeAllConnections?.();
    server.close();
  } };
}

/** what the download server has: the version of this app at first, a newer one when a test says so */
const appVersion = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')).version;
const update = {
  version: appVersion,
  exe: Buffer.from('MZ the next Kurultay '.repeat(3000)),
  manifest() {
    return { version: this.version, exe: 'Kurultay.exe', sha256: createHash('sha256').update(this.exe).digest('hex'), size: this.exe.length, notes: '- **Updates**: the app updates itself' };
  },
};
// the update before this start was downloaded but not put in place: its download and its log are still next to the exe
const portableExe = join(write(tmp('k-ui-exe-'), { 'Kurultay.exe': 'MZ this version', 'Kurultay.exe.download': 'MZ not put in place', 'Kurultay.exe.update.log': '2026-12-17 09:00:00 the app puts Kurultay.exe.download in place of Kurultay.exe: starting PowerShell\r\n2026-12-17 09:00:01 the PowerShell launcher ended (1) – it could not start the script (blocked?)\r\n' }), 'Kurultay.exe');

let app;
let w;
let electronExe;
let mock;
let testHeld;
let fake;
const errors = [];
const bare = remote();

const shot = async (name) => shots && w.screenshot({ path: join(shots, `${name}.png`) });

/**
 * One family of controls (the design system): every visible button 28 or 32 px high (36 for the few
 * large ones), every field and select 28 or 32 px, control corners of 9 px, control text 12–14 px,
 * selects with the app's chevron (not the system's arrow), icons of one set (Lucide: 1.75 stroke,
 * 14 / 16 / 18 px), card headings in the text colour – not the link blue.
 */
const designCheck = async (where) => {
  const bad = await w.evaluate(() => {
    const out = [];
    const shown = (el) => el.offsetParent && el.getBoundingClientRect().width > 0 && !el.closest('.modal-back[hidden], [hidden]');
    const css = (el) => window.getComputedStyle(el);
    const name = (el) => `${el.tagName.toLowerCase()}.${[...el.classList].join('.')} "${(el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 24)}"`;
    for (const el of document.querySelectorAll('button.btn, button.iconbtn, .side a.ri')) {
      if (!shown(el)) continue;
      const hgt = Math.round(el.getBoundingClientRect().height);
      if (![28, 32, 36].includes(hgt)) out.push(`${name(el)}: ${hgt} px high`);
      if (css(el).borderTopLeftRadius !== '9px') out.push(`${name(el)}: corner ${css(el).borderTopLeftRadius}`);
      const fs = parseFloat(css(el).fontSize);
      if (el.classList.contains('btn') && (fs < 12 || fs > 14)) out.push(`${name(el)}: text ${fs} px`);
    }
    for (const el of document.querySelectorAll('input.inp, select, .side .sfind')) {
      if (!shown(el) || el.type === 'checkbox' || el.classList.contains('switch')) continue;
      const hgt = Math.round(el.getBoundingClientRect().height);
      if (![28, 32].includes(hgt)) out.push(`${name(el)}: ${hgt} px high`);
      if (el.tagName === 'SELECT' && (css(el).appearance !== 'none' || !/svg/.test(css(el).backgroundImage))) out.push(`${name(el)}: the system's arrow`);
    }
    for (const svg of document.querySelectorAll('.iconbtn svg, .side a.ri svg, .btn svg')) {
      if (!shown(svg.parentElement)) continue;
      const sw = svg.getAttribute('stroke-width');
      const size = svg.getAttribute('width');
      if (sw && sw !== '1.75') out.push(`an icon in ${name(svg.closest('button, a'))}: stroke ${sw}`);
      if (!['14', '16', '18'].includes(size)) out.push(`an icon in ${name(svg.closest('button, a'))}: ${size} px`);
    }
    const text = css(document.documentElement).getPropertyValue('--text').trim().toUpperCase();
    const rgb = (hex) => `rgb(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)})`;
    for (const h2 of document.querySelectorAll('.card h2, .setcard h2')) if (shown(h2) && css(h2).color !== rgb(text)) out.push(`heading "${h2.textContent.trim()}" in ${css(h2).color}`);
    // a chosen button is not blue inside an accent frame: its text is the text colour
    const blue = ['--cyan', '--cyan-text'].map((v) => rgb(css(document.documentElement).getPropertyValue(v).trim()));
    for (const el of document.querySelectorAll('button[aria-checked="true"], button[aria-selected="true"], button[aria-pressed="true"]')) if (shown(el) && blue.includes(css(el).color)) out.push(`${name(el)}: chosen, its text blue (${css(el).color})`);
    // a number's unit is in its name, not beside the box: the boxes of a card stand in one line on the right
    if (document.querySelector('.setrow .unit')) out.push('a unit beside a box');
    for (const card of document.querySelectorAll('.setcard')) {
      const rights = [...card.querySelectorAll('.setrow input.num')].filter(shown).map((i) => Math.round(i.getBoundingClientRect().right));
      if (new Set(rights).size > 1) out.push(`the number boxes of "${card.querySelector('h2')?.textContent}" end at ${[...new Set(rights)].join(', ')} px`);
    }
    return out;
  });
  assert.deepEqual(bad, [], `the design system on ${where}`);
};

const pick = (p) => app.evaluate((_, path) => (globalThis.__kurultayPick = path), p);
// the toast that matches (an earlier one may still be on screen); on a timeout the last one says what happened
const toast = async (re) => {
  try {
    await w.locator('.toast', { hasText: re }).last().waitFor({ timeout: 30_000 });
  } catch {
    assert.match(await w.locator('.toast').last().textContent({ timeout: 1000 }).catch(() => '(no toast)'), re);
  }
  // a message never covers a button, a box to write in or a link (it covered Send and the right bar's last links) –
  // looked at once it has found its place on the settled screen
  await w.waitForTimeout(350);
  const covered = await w.evaluate(() => {
    const t = document.querySelector('.toast')?.getBoundingClientRect();
    if (!t) return [];
    // (on the screen: its middle is it – not one scrolled out of its list or behind a window)
    return [...document.querySelectorAll('button, a[href], textarea, input, select')].filter((e) => {
      if (e.closest('.toast') || !e.checkVisibility?.()) return false;
      const r = e.getBoundingClientRect();
      const at = document.elementFromPoint(Math.min(Math.max(r.left + r.width / 2, 0), window.innerWidth - 1), Math.min(Math.max(r.top + r.height / 2, 0), window.innerHeight - 1));
      if (!at || !(at === e || e.contains(at))) return false;
      return r.width && r.height && r.left < t.right && r.right > t.left && r.top < t.bottom && r.bottom > t.top;
    }).map((e) => `${e.getAttribute('aria-label') || e.textContent?.trim().slice(0, 30) || e.tagName}`);
  });
  assert.deepEqual(covered, [], 'what the message covers');
};
const go = (hash) => w.evaluate((h) => (location.hash = h), hash);
/** the settings: the field that was written in is left – nothing else saves it, and nothing says that it was: `stored` */
const leave = () => w.keyboard.press('Tab');
/** the next requests of this kind wait in the main process until release() */
const hold = (method) => app.evaluate((_electron, m) => {
  const h = { count: 0 };
  const gate = new Promise((r) => (h.release = r));
  globalThis.__kurultayHeld = h;
  globalThis.__kurultayHold = (x) => (x === m ? (h.count++, gate) : undefined);
}, method);
const held = async () => {
  for (let i = 0; i < 200 && !(await app.evaluate(() => globalThis.__kurultayHeld.count)); i++) await w.waitForTimeout(50);
  assert.ok(await app.evaluate(() => globalThis.__kurultayHeld.count), 'the request is held');
};
/** (the later ones go through: `held` ones still wait) */
const holdNoMore = () => app.evaluate(() => void delete globalThis.__kurultayHold);
const release = () => app.evaluate(() => {
  delete globalThis.__kurultayHold;
  globalThis.__kurultayHeld?.release();
});

/** waits until a file of the settings holds this (`of`: the part that is looked at) */
const stored = async (file, of, expected) => {
  let now;
  for (const end = Date.now() + 30_000; ; ) {
    // (before the first save there is none)
    try { now = of(JSON.parse(readFileSync(join(home, file), 'utf8'))); } catch (e) { now = e.message; }
    if (isDeepStrictEqual(now, expected) || Date.now() > end) break;
    await w.waitForTimeout(50);
  }
  assert.deepEqual(now, expected, file);
};
/** waits in the test until a Jira issue is in a state (a page predicate that returns a promise is true at once) */
const issueIn = async (key, states, ms = 180_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const d = (await w.evaluate((k) => window.kurultay.call('jira.issue', { key: k }), key)).value;
    if (d && states.includes(d.row.state)) return d;
    if (Date.now() > end) throw new Error(`${key} is ${d?.row.state}, not ${states.join(' or ')}`);
    await new Promise((r) => setTimeout(r, 200));
  }
};
/** + of a box, then Skills: the menu of its skills (or of their groups) */
const skillsOf = async (box) => {
  await box.getByRole('button', { name: 'Add', exact: true }).click();
  await w.getByRole('menu', { name: 'Add' }).getByRole('menuitem', { name: /^Skills/ }).click();
  const menu = w.getByRole('menu', { name: 'Skills' });
  await menu.waitFor();
  return menu;
};
/** the tab of the card beside a conversation (Session or Git) */
const sideTab = async (name) => {
  const tab = w.locator('main aside.details .stabs').getByRole('tab', { name, exact: true });
  await tab.waitFor({ timeout: 60_000 });
  if ((await tab.getAttribute('aria-selected')) !== 'true') await tab.click();
};
/**
 * The queue waits, so nothing put in it starts while a test looks at it: paused, with an issue in it (HOLD-1 – one with
 * nothing in it is not paused). letQueueGo takes that off again.
 */
function holdQueue(history = []) {
  writeFileSync(join(home, 'jira-queue.json'), JSON.stringify({ paused: true, items: [{ key: 'HOLD-1', title: 'Holds the queue', added: new Date().toISOString() }], history }));
}
const letQueueGo = () => w.evaluate(() => window.kurultay.call('jira.queue.remove', { key: 'HOLD-1' }));

/** A new session in a project: Projects, the project, its + (a session's own screen shows the work list, not the projects). */
async function newSessionIn(root) {
  const name = root.split(/[\\/]/).pop();
  await w.locator('.side .places').getByRole('link', { name: 'Projects', exact: true }).click();
  await w.locator('.side .proj a.pl', { hasText: name }).click();
  await hoverClick(w.locator('.side .proj', { hasText: name }), w.locator('.side').getByRole('button', { name: `New session in ${name}` }));
  // the project's own screen asks "What should Kurultay do?" too: wait for the new session's
  await w.waitForFunction(() => location.hash.startsWith('#/new/'));
  await w.waitForFunction((r) => document.querySelector('select[aria-label="Project"]')?.value === r, root);
}
/** Discard the changes of the last task: the button under the turn, then the question it asks. */
async function discardLast(scope = w) {
  await scope.getByRole('button', { name: 'Discard', exact: true }).click();
  const dialog = w.getByRole('alertdialog');
  await dialog.getByText('Discard the changes of this task?').waitFor();
  await dialog.getByRole('button', { name: 'Discard', exact: true }).click();
}
/**
 * The window is drawn anew whenever something changes, also between the moment Playwright finds an element and the one
 * in which a test reads it. Taken out of the window it has no size and no style: what is there now is read instead.
 */
function readWhatIsThere(page) {
  const locator = Object.getPrototypeOf(page.locator('body'));
  for (const [name, there] of [['evaluate', 'e.isConnected'], ['evaluateAll', 'e.every((x) => x.isConnected)']]) {
    const read = locator[name];
    locator[name] = async function (fn, ...more) {
      for (;;) {
        const r = await read.call(this, new Function('e', 'arg', `return ${there} && Promise.resolve((${fn})(e, arg)).then((value) => ({ value }));`), ...more);
        if (r) return r.value;
      }
    };
  }
}
/** A button shown on hover: when the row changed its place meanwhile (a work that goes on comes first), it is hovered again, as a user does. */
async function hoverClick(row, button) {
  for (let i = 0; ; i++) {
    await row.hover();
    if (await button.click({ timeout: 3000 }).then(() => true, (e) => (i < 5 ? false : Promise.reject(e)))) return;
  }
}

before(async () => {
  // the first question of a model test can be held back: a test of the models that lasts until the test of this file lets it go on
  // … and a merge request review follows a script (reviewScript), step by step
  mock = await startMockServer(DEFAULT_MOCK_MODELS.map((m) => ({ ...m, handler: (r) => {
    if (testHeld && /Count from 1 to 60/.test(JSON.stringify(r.messages))) return { content: 'PONG', after: testHeld };
    if (r.messages[0]?.content === 'You are the test agent.') {
      // a review: the bundled agent reads, gives its findings with Kurultay's tool and ends with the closing word
      const at = r.messages.map((m) => m.role).lastIndexOf('user');
      const brief = String(r.messages[at]?.content ?? '');
      const step = r.messages.slice(at + 1).filter((m) => m.role === 'tool').length;
      // Kurultay asks a reviewer that said nothing once more: the reviewers of these tests stay silent then too
      const nudged = /^\[Kurultay\] Your turn ended without a review/.test(brief);
      const task = nudged ? String(r.messages.find((m) => m.role === 'user' && /You review/.test(String(m.content ?? '')))?.content ?? '') : brief;
      if (/You review/.test(task) && !nudged && step === 0) reviewBriefs.push(brief);
      if (/You review a change in a project/.test(task)) return asAgent(nudged ? { content: '' } : localScript(step));
      if (/You review a merge request/.test(task)) return asAgent(nudged ? { content: '' } : reviewScript(brief, step));
      return agentScript(r);
    }
    // Ask (a question with no project): slowly; a model that only thinks (every model); the next question shows whether
    // the one before reached it
    if (/^Answer the question clearly/.test(String(r.messages[0]?.content ?? ''))) {
      const q = String(r.messages.at(-1)?.content ?? '');
      if (/ASK SLOWLY/.test(q)) return { content: SLOW_UI, chunkMs: 40 };
      if (/^ASK THINKS ONLY$/.test(q)) return { content: '<think>Thinking about it, and on, and on.</think>' };
      if (/Did you see my question\?$/.test(q)) return { content: /ASK THINKS ONLY/.test(q) ? 'Yes – I saw your question.' : 'No earlier question.' };
    }
    // the Git panel's commit message: written by a model from what is staged
    if (/Write the git commit message/.test(String(r.messages.at(-1)?.content ?? ''))) return { content: '```\ndocs: add the notes\n```' };
    return undefined;
  } })));
  fake = await fakeServers();
  // KURULTAY_APP_EXE: test the packaged app (release/linux-unpacked/kurultay, release/win-unpacked/Kurultay.exe)
  // the updates come from the fake download server; the "portable exe" they replace is a file of the test
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ update: { url: `${fake.url}/download/attachments/1/Kurultay.json` } }));
  electronExe = (await import('electron')).default;
  app = await _electron.launch(launchOptions());
  w = await app.firstWindow();
  readWhatIsThere(w);
  w.on('pageerror', (e) => errors.push(e.message));
  w.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await w.setViewportSize({ width: 1440, height: 900 });
});

/** the processes under a process (its children, theirs, …) – what has to end with it */
function processTree(root) {
  const rows = process.platform === 'win32'
    ? execFileSync('powershell.exe', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.Name)" }'], { encoding: 'utf8' })
    : execFileSync('ps', ['-eo', 'pid=,ppid=,comm='], { encoding: 'utf8' });
  const all = rows.split(/\r?\n/).map((l) => l.trim().split(/\s+/)).filter((x) => x.length >= 3).map(([pid, ppid, ...name]) => ({ pid: Number(pid), ppid: Number(ppid), name: name.join(' ') }));
  const out = [];
  for (let at = [root]; at.length; ) {
    const kids = all.filter((x) => at.includes(x.ppid) && !out.some((o) => o.pid === x.pid));
    out.push(...kids);
    at = kids.map((x) => x.pid);
  }
  return out;
}
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/** the processes of an app that did not end with it (waited for a while), ended here so the run goes on */
async function leftBehind(tree) {
  for (let i = 0; i < 40 && tree.some((x) => alive(x.pid)); i++) await new Promise((r) => setTimeout(r, 250));
  const left = tree.filter((x) => alive(x.pid));
  for (const x of left) {
    try {
      process.kill(x.pid, 'SIGKILL');
    } catch {
      /* gone meanwhile */
    }
  }
  return left.map((x) => `${x.name} (${x.pid})`);
}

/** how the app is started (the same home: a second start sees what the first left) */
function launchOptions(at = home) {
  const packaged = process.env.KURULTAY_APP_EXE;
  // (the first folder gets them from the app itself)
  if (at !== home) agentsInPlace(at);
  return {
    executablePath: packaged ?? electronExe,
    // its own browser data: what an earlier run left in the window's storage (a filter, folded panels) must not decide this one
    args: [...(packaged ? [] : [appDir]), `--user-data-dir=${join(at, 'browser-data')}`, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    // sessions run on the scripted stand-in of a bundled agent (it talks to the gateway like OpenCode does)
    env: { ...process.env, KURULTAY_HOME: at, KURULTAY_DESKTOP_TEST: '1', PORTABLE_EXECUTABLE_FILE: portableExe, CONFLUENCE_TOKEN: 'conf-token', KURULTAY_TEST_AGENT: join(repo, 'dist', 'test', 'scripted-acp-agent.js') },
  };
}

after(async () => {
  // (the last test closes the window: the app has ended already)
  // an app that does not end (a regression of a test above) is ended, so the run does not hang
  // (an app that has ended has no process to read: that is not an error of the run)
  let proc;
  try {
    proc = app?.process();
  } catch {
    proc = undefined;
  }
  await Promise.race([app?.close().catch(() => undefined), new Promise((r) => setTimeout(r, 15_000))]);
  if (proc && proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
});
// the servers close whatever happened to the app (a server left open keeps the run from ending)
after(async () => {
  await mock?.close();
  fake?.close();
});

test('first start: the settings ask for the model server', async () => {
  await w.getByRole('heading', { name: 'Settings' }).waitFor();
  // the update before was not put in place: said once at the start, with where it stopped; its download cleared, its log kept
  await toast(/^The last update was not put in place: the PowerShell launcher ended \(1\) – it could not start the script \(blocked\?\) \(Kurultay\.exe\.update\.log\)$/);
  assert.equal(existsSync(`${portableExe}.download`), false);
  assert.match(readFileSync(`${portableExe}.update.log`, 'utf8'), /started again with the update not in place/);
  await w.getByText('Welcome. Enter the address of your model server').waitFor();
  // the settings panel lists the tabs
  await w.locator('.side a.q', { hasText: /^Git$/ }).waitFor();
  // nothing to press: what is written is saved when its field is left
  assert.equal(await w.locator('main').getByRole('button', { name: /^Save/ }).count(), 0);
  assert.equal(await w.locator('.savenote').textContent(), '');
  // the welcome is only on the Models tab
  await w.locator('.side a.q', { hasText: /^Jira$/ }).click();
  await w.locator('.side a.q.on', { hasText: /^Jira$/ }).waitFor();
  assert.equal(await w.getByText('Welcome. Enter the address').count(), 0);
  // the Jira and GitLab forms use the whole width, like the Models tab
  const width = async () => w.locator('.panes .card').first().evaluate((e) => e.getBoundingClientRect().right);
  const jiraRight = await width();
  await w.locator('.side a.q', { hasText: /^Git$/ }).click();
  await w.locator('.side a.q.on', { hasText: /^Git$/ }).waitFor();
  assert.equal(await w.getByText('Welcome. Enter the address').count(), 0);
  const gitRight = await width();
  await w.locator('.side a.q', { hasText: /^Models$/ }).click();
  await w.locator('.side a.q.on', { hasText: /^Models$/ }).waitFor();
  await w.getByText('Welcome. Enter the address').waitFor();
  const modelsRight = await width();
  assert.ok(Math.abs(jiraRight - modelsRight) < 2 && Math.abs(gitRight - modelsRight) < 2, `${jiraRight} ${gitRight} ${modelsRight}`);
  // Models at the bottom of the rail: closed by default, opens upwards, the choice kept in settings.json
  const minfo = w.locator('.side .status button.minfo');
  assert.equal(await minfo.getAttribute('aria-expanded'), 'false');
  assert.equal(await w.getByText('no model set up').count(), 0);
  await minfo.click();
  await w.getByText('no model set up').waitFor();
  assert.equal(await w.locator('.side .status button.minfo').getAttribute('aria-expanded'), 'true');
  const uiPref = () => JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8')).ui?.modelInfo;
  for (let i = 0; i < 50 && uiPref() !== true; i++) await w.waitForTimeout(100);
  assert.equal(uiPref(), true);
  // the list is above the line (it opens upwards)
  const [listBottom, lineTop] = [await w.locator('.side .status .minfolist').evaluate((e) => e.getBoundingClientRect().bottom), await minfo.evaluate((e) => e.getBoundingClientRect().top)];
  assert.ok(listBottom <= lineTop + 1, `${listBottom} ${lineTop}`);
  await minfo.click();
  await w.getByText('no model set up').waitFor({ state: 'detached' });
  for (let i = 0; i < 50 && uiPref() !== false; i++) await w.waitForTimeout(100);
  assert.equal(uiPref(), false);
  // the requests of the app go through the browser's network stack (Windows proxy and certificate store)
  // Kurultay's core runs in a process of its own: long steps never freeze the window
  const host = (await w.evaluate(() => window.kurultay.call('host.info'))).value;
  assert.equal(host.network, process.env.KURULTAY_NODE_FETCH ? 'node' : 'browser');
  assert.equal(host.process, process.env.KURULTAY_IN_PROCESS ? 'main' : 'utility');
  assert.notEqual(host.pid, await app.evaluate(() => process.pid));
  // the packaged app carries its agents as one pack, unpacked once into the Kurultay folder – not as
  // files the portable exe would unpack at every start
  if (process.env.KURULTAY_APP_EXE) {
    const core = join(dirname(process.env.KURULTAY_APP_EXE), 'resources', 'app', 'core');
    assert.equal(existsSync(join(core, 'vendor', 'agents')), false, 'no agents folder in the package');
    const pack = JSON.parse(readFileSync(join(core, 'vendor', 'agents.pack.json'), 'utf8'));
    const mark = join(home, 'bundled-agents', pack.hash, '.kurultay-pack.json');
    for (let i = 0; i < 600 && !existsSync(mark); i++) await w.waitForTimeout(100);
    assert.equal(JSON.parse(readFileSync(mark, 'utf8')).sha256, pack.sha256);
    for (const c of pack.check) assert.equal(statSync(join(home, 'bundled-agents', pack.hash, ...c.p.split('/'))).size, c.s, c.p);
  }
  // Jira and GitLab not set up yet: their logos are there, grey, and lead to their settings
  for (const k of ['jira', 'gitlab']) {
    const m = w.locator(`.side .status [data-service="${k}"]`);
    assert.equal(await m.getAttribute('data-state'), 'off');
    assert.equal(await m.getAttribute('href'), k === 'jira' ? '#/settings/jira' : '#/settings/git');
    assert.equal(await m.locator('img').getAttribute('src'), `brand/${k}.svg`);
    await w.waitForFunction((x) => document.querySelector(`.side .status [data-service="${x}"] img`)?.naturalWidth > 0, k);
    assert.match(await m.locator('img').evaluate((e) => window.getComputedStyle(e).filter), /grayscale\(1\)/, `${k}: grey`);
  }
  await shot('01-first-start');
  // Home: the version only – no "offline" beside the name
  await go('#/new');
  assert.match(await w.locator('.side .brand .home').getAttribute('title'), /Kurultay v\d/);
  assert.doesNotMatch(await w.locator('.side .brand').textContent(), /offline/);
  await go('#/settings/models');
});

test('settings: models, saved as their fields are left, quick test, full probe', async () => {
  await w.getByPlaceholder('http://10.0.0.5:8000/v1').fill(mock.url);
  await w.getByLabel('Model name').first().fill('mock-coder-strong');
  await w.getByRole('button', { name: '+ Add model' }).click();
  await w.getByLabel('Model name').nth(1).fill('mock-coder-weak');
  await w.getByRole('button', { name: '+ Add model' }).click();
  assert.equal(await w.getByLabel('Model name').count(), 3);
  await w.getByRole('button', { name: 'Remove model' }).nth(2).click();
  assert.equal(await w.getByLabel('Model name').count(), 2);
  await stored('config.json', (c) => c.models, ['mock-coder-strong', 'mock-coder-weak']);
  await w.getByText('Welcome. Enter the address').waitFor({ state: 'detached' });
  // the server's state stands under its address
  await w.locator('.connstate[data-connection="server"][data-state="ok"]', { hasText: /^Connected$/ }).waitFor();
  // the models are tested by themselves; Quick test asks every model again
  const measured = () => w.waitForFunction(() => {
    const rows = [...document.querySelectorAll('.modelgrid [data-model]')];
    const quick = [...document.querySelectorAll('button')].find((b) => /^Quick test/.test(b.textContent));
    return rows.length === 2 && rows.every((r) => /yes/.test(r.textContent)) && !quick.disabled;
  }, undefined, { timeout: 60_000 });
  await measured();
  await w.getByRole('button', { name: /Quick test/ }).click();
  await measured();
  // the sidebar ends the test with the table: its "Testing the models …" goes at once, not up to a second later
  await w.waitForFunction(() => !document.querySelector('.side .testing'), undefined, { timeout: 250 }).catch(async () => assert.fail(`the sidebar still says: ${await w.locator('.side .testing').textContent().catch(() => '')}`));
  assert.match(await w.locator('[data-model="mock-coder-strong"]').textContent(), /primary.*yes.*native/);
  assert.match(await w.locator('[data-model="mock-coder-weak"]').textContent(), /^mock-coder-weak\W*yes.*text/, 'no role beside a backup model – only primary is said');
  // the sidebar: the model's role, and how much of its measured speed it gives now
  // closed, Models keeps one light per model; opened, each model with its role and usage bar – no token counts
  await w.waitForFunction(() => document.querySelectorAll('.side .status .minfo .mdots i[data-ok="yes"]').length === 2);
  assert.equal(await w.locator('.side .status .minfo .mlabel').textContent(), 'Models');
  // the lights: a lit bead (highlight, colour, rim, glow), not a flat dot – the same beside each model when open
  const light = (q) => w.locator(q).first().evaluate((e) => ({ img: window.getComputedStyle(e).backgroundImage, glow: window.getComputedStyle(e).boxShadow }));
  for (const q of ['.side .status .minfo .mdots i[data-ok="yes"]']) {
    const l = await light(q);
    assert.ok(/radial-gradient/.test(l.img) && /px/.test(l.glow), JSON.stringify(l));
  }
  assert.equal(await w.locator('.side .status .model').count(), 0);
  // the rail is drawn again often (a place, a model's usage): Models' key stays the same element – one drawn anew under the pointer flickered
  const key = await w.locator('.side .status .minfo').elementHandle();
  await w.locator('.side .status .minfo').hover();
  await go('#/jira');
  await go('#/settings/models');
  assert.equal(await key.evaluate((e) => e.isConnected), true, 'Models\' key is not drawn anew');
  // the fold key: a 20 px rounded key with a chevron pointing up while closed, turned down when open
  // found and measured in one script: the sidebar is drawn again as the models' status changes, and a key found in one
  // call and measured in the next may be one that was just replaced (0 px wide)
  const fold = () => w.evaluate(() => {
    const e = document.querySelector('.side .status button.minfo .mfold');
    const r = e.getBoundingClientRect();
    return { w: r.width, h: r.height, radius: parseFloat(window.getComputedStyle(e).borderTopLeftRadius), turn: window.getComputedStyle(e.querySelector('svg')).transform, path: e.querySelector('svg path').getAttribute('d') };
  });
  let f = await fold();
  assert.deepEqual([f.w, f.h, f.radius >= 4, f.turn, f.path], [20, 20, true, 'none', 'm6.5 14.5 5.5-5.5 5.5 5.5']);
  await w.locator('.side .status button.minfo').click();
  await w.locator('.side .status').getByText('mock-coder-strong · primary').waitFor();
  await w.waitForFunction(() => window.getComputedStyle(document.querySelector('.side .status button.minfo .mfold svg')).transform.startsWith('matrix(-1'));
  f = await fold();
  assert.deepEqual([f.w, f.path], [20, 'm6.5 14.5 5.5-5.5 5.5 5.5'], 'the same key, turned');
  const strong = w.locator('.side .status .model[data-usage="mock-coder-strong"]');
  assert.equal(await strong.locator('.ubar[role="meter"]').count(), 1);
  assert.equal(await w.locator('.side .status .mval').count(), 0);
  assert.doesNotMatch(await w.locator('.side .status .minfolist').innerText(), /t\/s|tok/);
  assert.match(await strong.getAttribute('title'), /tok\/s/);
  assert.match((await light('.side .status .model .mline i')).img, /radial-gradient/, 'the light beside a model: the same bead');
  // opened, the models start at the left – where the "Models" line below starts – and their bars run to the right edge (was: centred)
  const x = await w.evaluate(() => {
    const r = (q) => document.querySelector(q).getBoundingClientRect();
    return { dot: r('.side .status .model .mline i').left, label: r('.side .status .minfo .mlabel').left, row: r('.side .status .model').right, list: r('.side .status .minfolist').right };
  });
  assert.ok(Math.abs(x.dot - x.label) <= 1 && Math.abs(x.row - x.list) <= 1, JSON.stringify(x));
  await w.getByRole('button', { name: /Full probe/ }).click();
  await w.locator('[data-model="mock-coder-strong"]').getByText(/edit_file|whole file|search_replace/).waitFor({ timeout: 120_000 });
  assert.ok(existsSync(join(home, 'capabilities.json')), 'the full probe saves the profile');
  // how many requests at once is measured, and a busy machine measures two: the tests after this hold three works at
  // their model, so the number is given (as a person does it for a server with a known limit)
  writeFileSync(join(home, 'config.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')), maxConcurrency: 6 }, null, 2));
  await shot('02-models');
  await designCheck('the models settings');
});

test('settings: how long a work waits for an answer is a setting of its own, beside the two for small requests', async () => {
  await go('#/settings/models');
  const field = (l) => w.getByLabel(l, { exact: true });
  const wait = field('Wait for an answer (min)');
  await wait.waitFor();
  assert.deepEqual([await wait.inputValue(), await field('First token (small requests) (s)').inputValue(), await field('Silence (small requests) (s)').inputValue()], ['10', '180', '90']);
  await wait.scrollIntoViewIfNeeded();
  await shot('02-wait-for-an-answer');
  for (const [minutes, ms] of [['15', 900_000], ['10', 600_000]]) {
    await wait.fill(minutes);
    await leave();
    let saved;
    for (let i = 0; i < 100 && saved !== ms; i++) {
      saved = JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8')).llm.answerWaitMs;
      if (saved !== ms) await w.waitForTimeout(100);
    }
    assert.equal(saved, ms, `${minutes} min saved`);
  }
});

test('settings: a model added or removed counts at once – the table, the sidebar, its quick test', async () => {
  const models = () => JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).models;
  const side = w.locator('.side .status .model');
  const rows = w.locator('.modelgrid [data-model]');
  assert.equal(await side.count(), 2);
  // added: Enter takes the name; it is saved, listed and tested by itself
  await w.getByRole('button', { name: '+ Add model' }).click();
  const name = w.getByLabel('Model name').nth(2);
  await name.fill('mock-coder-slow');
  await name.press('Enter');
  await w.locator('.modelgrid [data-model="mock-coder-slow"]').waitFor();
  await w.waitForFunction(() => document.querySelectorAll('.side .status .model').length === 3);
  assert.deepEqual(models(), ['mock-coder-strong', 'mock-coder-weak', 'mock-coder-slow']);
  // (the third column: whether it answers)
  await w.locator('.modelgrid [data-model="mock-coder-slow"] > span').nth(2).getByText(/^(✓ )?(yes|no)$|^✕ no$/).waitFor({ timeout: 60_000 });
  await w.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => /^Quick test/.test(b.textContent) && !b.disabled));
  await shot('02b-model-added');
  // removed: gone from both at once
  await w.getByRole('button', { name: 'Remove model' }).nth(2).click();
  await w.waitForFunction(() => document.querySelectorAll('.side .status .model').length === 2 && document.querySelectorAll('.modelgrid [data-model]').length === 2);
  assert.deepEqual(models(), ['mock-coder-strong', 'mock-coder-weak']);
  assert.match(await rows.first().textContent(), /edit_file|whole file|search_replace/, 'the others keep what was measured');
});

test('settings: Jira and GitLab with their tests', async () => {
  await w.locator('.side a.q', { hasText: /^Jira$/ }).click();
  await w.getByPlaceholder('https://jira.company.local').fill(fake.url);
  await w.getByPlaceholder('personal access token').fill('jira-pat');
  await w.getByRole('button', { name: 'Test' }).click();
  await w.locator('.testpanel .r[data-st="ok"]').nth(3).waitFor({ timeout: 30_000 });
  const rows = await w.locator('.testpanel .r').allTextContents();
  assert.match(rows.join('\n'), /Server answers.*Jira 8\.20\.4/);
  assert.match(rows.join('\n'), /Signed in.*Test User/);
  assert.match(rows.join('\n'), /2 issues assigned to you/);
  assert.match(rows.join('\n'), /Transition after the merge request.*not set/);
  await shot('03-jira-test');
  // before GitLab is set up, the Review screen says what is missing (here: the address), with the way to the settings
  await go('#/review');
  const setupNote = w.locator('.side [data-review-setup]');
  await setupNote.waitFor();
  assert.match(await setupNote.textContent(), /GitLab is not set up: its address is missing.*open Settings › Git/);
  await setupNote.locator('a').click();
  await w.getByText('GitLab address', { exact: true }).waitFor();
  // the address and the token only: no test repository, no target branch, no note above them, no branch prefix,
  // and the address is not asked a second time among the settings below
  assert.equal(await w.locator('[data-gitlab-note]').count(), 0);
  for (const gone of ['Test repository', 'Test target branch', 'Branch prefix']) assert.equal(await w.getByText(gone).count(), 0, gone);
  assert.equal(await w.getByText('GitLab address', { exact: true }).count(), 1);
  assert.equal(await w.locator('.setrow[data-path="gitlab.url"]').count(), 0);
  // GitLab or Azure DevOps: neither has a token – both can be set up
  const subs = w.locator('.gitsubs');
  assert.deepEqual(await subs.getByRole('tab').allTextContents(), ['GitLab', 'Azure DevOps']);
  assert.deepEqual(await subs.getByRole('tab').evaluateAll((b) => b.map((x) => x.disabled)), [false, false]);
  await subs.getByRole('tab', { name: 'Azure DevOps' }).click();
  await w.getByText('Collection address', { exact: true }).waitFor();
  assert.equal(await w.getByText('GitLab address', { exact: true }).count(), 0);
  await w.getByPlaceholder('personal access token (Code: read & write)').fill('az-token');
  // a token on one side: that server is the one used, the other side closed
  assert.equal(await subs.getByRole('tab', { name: 'GitLab' }).isDisabled(), true);
  assert.match(await w.locator('.gitnote').textContent(), /Azure DevOps is the git server Kurultay uses\. GitLab cannot be set up while it has a token\./);
  await w.getByPlaceholder('personal access token (Code: read & write)').fill('');
  assert.equal(await subs.getByRole('tab', { name: 'GitLab' }).isDisabled(), false);
  await subs.getByRole('tab', { name: 'GitLab' }).click();
  await w.getByPlaceholder('https://gitlab.company.local', { exact: true }).fill(`${fake.url}/`);
  await w.getByPlaceholder('access token with scope api').fill('gl-token');
  assert.equal(await subs.getByRole('tab', { name: 'Azure DevOps' }).isDisabled(), true);
  assert.match(await w.locator('.gitnote').textContent(), /^GitLab is the git server Kurultay uses\. Azure DevOps cannot be set up while it has a token\.$/);
  await leave();
  // saved as gitlab.url, without the slash at the end
  await stored('config.json', (c) => [c.gitlab?.url, c.gitlab?.token, c.gitlab?.repo], [fake.url, 'gl-token', undefined]);
  await w.getByRole('button', { name: 'Test' }).click();
  await w.getByText(/^3 open merge requests in your projects/).waitFor({ timeout: 30_000 });
  const gl = (await w.locator('.testpanel .r').allTextContents()).join('\n');
  assert.match(gl, /GitLab answers.*19\.2\.7/);
  assert.doesNotMatch(gl, /Repository access|git over HTTPS|Test repository/);
  assert.equal(await w.locator('.testpanel .r[data-st="fail"]').count(), 0, gl);
  // Jira and GitLab have a mark each: only the mark, in its own colour once the connection test passed
  const mark = (k) => w.locator(`.side .status [data-service="${k}"]`);
  await w.locator('.side .status [data-service="jira"][data-state="on"]').waitFor();
  await w.locator('.side .status [data-service="gitlab"][data-state="on"]').waitFor();
  assert.equal(await mark('jira').getAttribute('aria-label'), 'Jira 8.20 · connected');
  // (its name with the version comes with the status after the test: waited for)
  await w.waitForFunction(() => /^GitLab 19\.2.* · connected$/.test(document.querySelector('.side .status [data-service="gitlab"]')?.getAttribute('aria-label') ?? ''), undefined, { timeout: 10_000 });
  assert.equal((await mark('jira').textContent()).trim(), '', 'no text beside the logo');
  // (the sidebar is drawn again as the status comes: read from the logo that is there)
  for (const k of ['jira', 'gitlab']) await w.waitForFunction((x) => { const i = document.querySelector(`.side .status [data-service="${x}"] img`); return !!i && window.getComputedStyle(i).filter === 'none'; }, k);
  // no larger than the Settings gear beside them
  const gear = await w.locator('.side .status .foot a.ri[href="#/settings"] svg').evaluate((e) => e.getBoundingClientRect().height);
  for (const k of ['jira', 'gitlab']) assert.ok((await mark(k).locator('img').evaluate((e) => e.getBoundingClientRect().height)) <= gear, `${k}: not larger than the gear (${gear}px)`);
  // the bug button beside it: the same size
  assert.equal(await w.locator('.side .status .foot [data-bug-report] svg').evaluate((e) => e.getBoundingClientRect().height), gear);
  await shot('04-gitlab-test');
});

test('settings: every setting with its ⓘ, saved in settings.json; the light theme', async () => {
  // a setting of Kurultay's own agent (an earlier version): not named – it goes with the next save
  const old = JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8'));
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ ...old, orchestrator: { maxIterations: 3 } }));
  await go('#/new');
  await go('#/settings/jira');
  await w.locator('.setgrid:not([hidden]) .setcard').first().waitFor();
  assert.equal(await w.locator('[data-obsolete]').count(), 0);
  assert.doesNotMatch(await w.locator('main').textContent(), /no longer used|orchestrator/);
  // Git: the merge request's settings in one group – its comments, the merge, its pipeline
  await go('#/settings/git');
  const mrCard = w.locator('.setgrid:not([hidden]) .setcard', { has: w.locator('h2', { hasText: /^Merge request$/ }) });
  await mrCard.waitFor();
  assert.deepEqual(await mrCard.locator('.setrow').evaluateAll((rs) => rs.map((r) => r.dataset.path)), ['gitlab.followMrComments', 'gitlab.cleanMerged', 'gitlab.followPipeline', 'gitlab.pipelineFixRounds', 'gitlab.pipelineWaitMinutes']);
  assert.equal(await w.locator('.setgrid:not([hidden]) .setcard h2', { hasText: /^(Merge request comments|Merged merge request|Merge request pipeline)$/ }).count(), 0);
  await go('#/settings/jira');
  // Jira's own settings are on the Jira tab
  await w.locator('.side a.q', { hasText: /^Jira$/ }).click();
  await w.getByLabel('Look at Jira every (min)', { exact: true }).fill('7');
  await w.getByLabel('Read the running issue every (s)', { exact: true }).fill('1');
  // the ⓘ says what a field means and which values it takes
  await w.locator('button.info[data-about="Look at Jira every"]').hover();
  const tip = w.locator('#tip');
  await tip.waitFor({ state: 'visible' });
  assert.match(await tip.innerText(), /kurultay jira --watch[\s\S]*how often it looks for issues[\s\S]*The app does not look for work by itself[\s\S]*Values: Minutes[\s\S]*Default: 5 min[\s\S]*settings\.json: jira\.intervalMinutes/);
  await w.locator('button.info[data-about="Personal access token"]').hover();
  assert.match(await tip.innerText(), /Personal Access Tokens[\s\S]*config\.json: jira\.token/);
  // the pipeline settings are on the Git tab
  await w.locator('.side a.q', { hasText: /^Git$/ }).click();
  await w.getByLabel('Fix rounds for a failing pipeline', { exact: true }).fill('1');
  // a number's unit is in its name; the review's language is a choice of two; the GitLab address is not asked again here
  await w.getByText('Stop following after (min)', { exact: true }).waitFor();
  assert.deepEqual(await w.getByLabel('Language of the comments', { exact: true }).evaluate((e) => [e.tagName, [...e.options].filter((o) => !o.hidden).map((o) => o.value), e.value]), ['SELECT', ['Turkish', 'English'], 'Turkish']);
  await w.getByLabel('Language of the comments', { exact: true }).selectOption('English');
  await designCheck('the GitLab settings');
  await w.locator('button.info[data-about="Follow the pipeline"]').focus();
  assert.match(await tip.innerText(), /Failed because of the change: the issue waits, and its next Run fixes it/);
  // General: only what a user changes – the settings for special cases stay in settings.json
  await w.locator('.side a.q', { hasText: /^General$/ }).click();
  assert.equal(await w.locator('.setrow[data-path="tools.javaRelease"]').count(), 0);
  assert.equal(await w.locator('.setrow[data-path="orchestrator.raceWidth"]').count(), 0);
  // the settings of what is gone – several models at once, copies of the project for the commands – are not there
  for (const gone of ['orchestrator.defaultMode', 'orchestrator.councilSize', 'tools.isolation', 'tools.sandbox.size']) assert.equal(await w.locator(`.setrow[data-path="${gone}"]`).count(), 0, gone);
  assert.match(await w.getByText(/more settings for special cases are in settings\.json/).textContent(), /^\d+ more/);
  await w.getByRole('button', { name: 'Open settings.json' }).click();
  for (let i = 0; i < 50 && !(await app.evaluate(() => globalThis.__kurultayOpened.some((x) => x.endsWith('settings.json')))); i++) await w.waitForTimeout(50);
  assert.ok(await app.evaluate(() => globalThis.__kurultayOpened.some((x) => x.endsWith('settings.json'))));
  // one column: every card under the one before, the fields in one line
  const lefts = await w.locator('.setcard').evaluateAll((cs) => [...new Set(cs.map((c) => Math.round(c.getBoundingClientRect().left)))]);
  assert.equal(lefts.length, 1);
  // search
  await w.getByLabel('Find a setting', { exact: true }).fill('update');
  assert.equal(await w.locator('.setrow[data-path="update.url"]').isVisible(), true);
  await w.getByLabel('Find a setting', { exact: true }).fill('nothing like this');
  assert.equal(await w.locator('.setrow[data-path="update.url"]').isVisible(), false);
  await w.getByLabel('Find a setting', { exact: true }).fill('');
  // Agents: which there are, which one does what, what every agent is given
  await w.locator('.side a.q', { hasText: /^Agents$/ }).click();
  await w.getByRole('heading', { name: 'Settings · Agents' }).waitFor();
  const rows = w.getByRole('list', { name: 'Agents' }).getByRole('listitem');
  await rows.nth(1).waitFor();
  assert.deepEqual(await rows.locator('b').allTextContents(), ['OpenCode', 'Qwen Code', 'Claude Code']);
  // which agent does what is said once, by the choices under it – not again as chips in the list
  assert.equal(await w.locator('.agentrow .chip').count(), 0);
  // Check starts the agent and stops it again
  await w.getByRole('button', { name: 'Check Qwen Code' }).click();
  await w.locator('.agentrow[data-agent="qwen"] .agentstate.c-ok', { hasText: /^✓ works · 1\.0\.0 · \d+\.\d s$/ }).waitFor({ timeout: 30_000 });
  // every choice has its ⓘ with the values and the file
  for (const label of ['Project sessions', 'Jira issues', 'Reviews', 'Model of the Jira work', 'Ask before']) assert.equal(await w.locator(`button.info[data-about="${label}"]`).count(), 1, label);
  // the explanation shows when the pointer is on the setting's name (its i shows only then)
  await w.locator('.setrow[data-path="agents.jira"] label').hover();
  assert.match(await tip.innerText(), /asks nothing[\s\S]*opencode – [\s\S]*qwen – [\s\S]*claude – [\s\S]*Default: OpenCode[\s\S]*settings\.json: agents\.jira/);
  const iOf = () => w.locator('.setrow[data-path="agents.jira"] button.info').evaluate((b) => window.getComputedStyle(b).opacity);
  for (let i = 0; i < 40 && (await iOf()) !== '1'; i++) await w.waitForTimeout(25);
  assert.equal(await iOf(), '1');
  await w.locator('.pagehead').hover();
  for (let i = 0; i < 40 && (await iOf()) !== '0'; i++) await w.waitForTimeout(25);
  assert.equal(await iOf(), '0', 'the i is out of sight when the row is not pointed at');
  // Agent Core: each agent's own settings, from its pinned version, in its own groups
  const coreCard = w.getByRole('region', { name: 'Agent Core' });
  const coreTabs = coreCard.getByRole('tablist', { name: 'Agent Core' });
  await coreTabs.getByRole('tab').nth(1).waitFor();
  assert.deepEqual(await coreTabs.getByRole('tab').allTextContents(), ['OpenCode', 'Qwen Code', 'Claude Code']);
  await coreCard.locator('.corerow[data-key="compaction.auto"]').waitFor({ state: 'attached' });
  assert.match(await coreCard.textContent(), /OpenCode 2\.7\.0/);
  await coreCard.locator('details.coregroup[data-group="compaction"] > summary').click();
  await coreCard.locator('button.info[data-about="compaction.auto"]').hover();
  assert.match(await tip.innerText(), /Conversation compaction behavior[\s\S]*agentCore\.opencode › "compaction\.auto"/);
  await coreCard.getByLabel('compaction.auto', { exact: true }).selectOption('false');
  // what Kurultay decides is not listed: one line says how many, its explanation why
  assert.equal(await coreCard.locator('.corerow[data-key="providers"]').count(), 0);
  await coreCard.locator('.corefixed', { hasText: /^\d+ settings set by Kurultay/ }).hover();
  assert.match(await tip.innerText(), /cannot be changed here[\s\S]*local gateway[\s\S]*read from opencode serve/);
  // its head (version, buttons), the search and the groups do not touch: no border on another
  const coreGaps = await w.evaluate(() => {
    const p = document.querySelector('.corepanel');
    const kids = [...p.children].filter((x) => x.offsetParent);
    return kids.slice(1).map((k, i) => Math.round(k.getBoundingClientRect().top - kids[i].getBoundingClientRect().bottom));
  });
  assert.ok(coreGaps.length >= 2 && coreGaps.every((g) => g >= 10), `apart: ${coreGaps}`);
  await shot('05c-agent-core');
  await stored('settings.json', (s) => s.agentCore, { opencode: { 'compaction.auto': false } });
  await coreCard.locator('details.coregroup[data-group="compaction"] .muted', { hasText: '1 changed' }).waitFor();
  // what it starts with: the file Kurultay writes for it, with the setting in it
  await coreCard.getByRole('button', { name: 'What it starts with' }).click();
  const launch = w.getByRole('alertdialog', { name: 'What OpenCode starts with' });
  assert.match(await launch.textContent(), /opencode-ask-commands\.json[\s\S]*"compaction": \{[\s\S]*?"auto": false,[\s\S]*OPENCODE_CONFIG=<agent folder>/);
  await launch.getByRole('button', { name: 'Close' }).first().click();
  await coreCard.getByRole('button', { name: 'Reset to defaults' }).click();
  const reset = w.getByRole('alertdialog', { name: 'Reset OpenCode?' });
  assert.match(await reset.textContent(), /Its 1 setting you changed goes back to OpenCode's defaults\./);
  await reset.getByRole('button', { name: 'Reset' }).click();
  await toast(/OpenCode: back to its defaults/);
  assert.equal(JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8')).agentCore, undefined);
  // another agent: its own settings and its own search
  await coreTabs.getByRole('tab', { name: 'Qwen Code' }).click();
  // the chosen agent is seen at once: its tab raised on the pill, the other one flat
  await coreTabs.locator('[aria-selected="true"]', { hasText: 'Qwen Code' }).waitFor();
  const tabLook = (name) => coreTabs.getByRole('tab', { name }).evaluate((e) => { const c = window.getComputedStyle(e); return [c.backgroundColor, c.boxShadow, c.color]; });
  const [chosenTab, otherTab] = [await tabLook('Qwen Code'), await tabLook('OpenCode')];
  assert.notEqual(chosenTab[0], otherTab[0], 'the chosen tab has its own ground');
  assert.notEqual(chosenTab[1], 'none');
  assert.equal(otherTab[1], 'none');
  assert.equal(chosenTab[2], await w.evaluate(() => window.getComputedStyle(document.body).color));
  await coreCard.getByLabel('Find a setting of Qwen Code', { exact: true }).fill('vim keybindings');
  await coreCard.locator('.corerow[data-key="general.vimMode"]').waitFor();
  assert.equal(await coreCard.locator('.corerow:not([hidden])').count(), 1);
  // the ones Kurultay decides (what it asks before) are not among its settings
  assert.equal(await coreCard.locator('.corerow[data-key="tools.approvalMode"]').count(), 0);
  await w.getByLabel('Jira issues', { exact: true }).selectOption('qwen');
  await w.getByLabel('Ask before', { exact: true }).selectOption('ask-all');
  await w.getByLabel('MCP servers', { exact: true }).fill('{"tracker": {"command": "node", "args": ["t.js"]}}');
  // Editor: the theme and the size of the work area's text
  await w.locator('.side a.q', { hasText: /^Editor$/ }).click();
  await w.getByRole('radio', { name: '125 %' }).click();
  assert.equal(await w.evaluate(() => window.getComputedStyle(document.documentElement).getPropertyValue('--ts').trim()), '1.25');
  for (let i = 0; i < 50 && JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8')).ui?.textSize !== 125; i++) await w.waitForTimeout(50);
  assert.equal(JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8')).ui.textSize, 125);
  await w.getByRole('radio', { name: '100 % (default)' }).click();
  // the chosen size: an accent frame, its text in the text colour (not blue)
  const chosenSize = w.getByRole('radio', { name: '100 % (default)' });
  assert.equal(await chosenSize.getAttribute('aria-checked'), 'true');
  assert.equal(await chosenSize.evaluate((e) => window.getComputedStyle(e).color), await w.evaluate(() => window.getComputedStyle(document.body).color));
  await w.getByRole('radio', { name: /Light/ }).click();
  assert.equal(await w.evaluate(() => document.documentElement.dataset.theme), 'light');
  // the window's title bar follows it
  for (let i = 0; i < 50 && (await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)) !== 'light'; i++) await w.waitForTimeout(50);
  assert.equal(await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource), 'light');
  const settingsFile = () => JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8'));
  // (the theme is what was changed last)
  await stored('settings.json', (x) => x.ui?.theme, 'light');
  const s = settingsFile();
  assert.equal(s.orchestrator, undefined, 'the old setting is gone');
  assert.equal(await w.locator('[data-obsolete]').count(), 0);
  assert.equal(s.jira.intervalMinutes, 7);
  assert.equal(s.jira.pollSeconds, 1);
  assert.equal(s.gitlab.pipelineFixRounds, 1);
  assert.equal(s.review.language, 'English');
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ ...settingsFile(), review: { ...settingsFile().review, language: 'Turkish' } }));
  assert.deepEqual([s.agents.jira, s.agents.session, s.agents.permissions], ['qwen', 'opencode', 'ask-all']);
  assert.deepEqual(s.mcp.servers, { tracker: { command: 'node', args: ['t.js'] } });
  // the choice is kept
  await w.locator('.side a.q', { hasText: /^Agents$/ }).click();
  assert.equal(await w.getByLabel('Jira issues', { exact: true }).inputValue(), 'qwen');
  await shot('05b-agents');
  assert.equal(s.ui.theme, 'light');
  assert.equal(s.llm.firstTokenTimeoutMs, 180000, 'an unchanged setting keeps its value');
  await shot('05-general-light');
  await designCheck('the agents settings, light');
  // the colours are OpenChamber's own themes: warm paper with an orange accent, warm ink in the dark
  const palette = () => w.evaluate(() => { const c = window.getComputedStyle(document.documentElement); return ['--bg', '--side', '--text', '--primary', '--user-bubble'].map((v) => c.getPropertyValue(v).trim().toUpperCase()); });
  assert.deepEqual(await palette(), ['#FDFCFA', '#F7F6F4', '#262521', '#B35017', '#F3E9E3']);
  assert.equal(await w.evaluate(() => window.getComputedStyle(document.body).backgroundColor), 'rgb(253, 252, 250)');
  await w.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  assert.deepEqual(await palette(), ['#120F0E', '#0E0C0B', '#EBE7DC', '#DA7C47', '#2D1C12']);
  assert.equal(await w.evaluate(() => window.getComputedStyle(document.body).backgroundColor), 'rgb(18, 15, 14)');
  await w.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
  // a wrong value is named under its field and not written
  const mcp = w.locator('.setrow[data-path="mcp.servers"]');
  await w.getByLabel('MCP servers', { exact: true }).fill('{ not json');
  await w.keyboard.press('Tab');
  await mcp.locator('.wrong', { hasText: 'MCP servers: not valid JSON' }).waitFor();
  assert.equal(await w.locator('.savenote').textContent(), '', 'it is not saved');
  assert.equal(await w.getByLabel('MCP servers', { exact: true }).inputValue(), '{ not json', 'what was typed stays, to be put right');
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8')).mcp.servers, { tracker: { command: 'node', args: ['t.js'] } });
  await w.getByLabel('MCP servers', { exact: true }).fill('{}');
  await w.keyboard.press('Tab');
  await w.getByLabel('Jira issues', { exact: true }).selectOption('opencode');
  await w.getByLabel('Ask before', { exact: true }).selectOption('ask-commands');
  await stored('settings.json', (x) => [x.mcp.servers, x.agents.jira, x.agents.permissions], [{}, 'opencode', 'ask-commands']);
  // the value is right now: its reason is gone
  await mcp.locator('.wrong').waitFor({ state: 'detached' });
  await w.locator('.side a.q', { hasText: /^Editor$/ }).click();
  await w.getByRole('radio', { name: /Dark/ }).click();
  assert.equal(await w.evaluate(() => document.documentElement.dataset.theme), 'dark');
  await stored('settings.json', (x) => x.ui.theme, 'dark');
  // Send with: Enter by default (Shift+Enter a new line), Ctrl+Enter for whoever prefers it – kept in settings.json
  const sendWith = w.getByRole('radiogroup', { name: 'Send with' });
  assert.equal(await sendWith.getByRole('radio', { name: 'Enter (default)' }).getAttribute('aria-checked'), 'true');
  assert.equal(await sendWith.getByRole('radio', { name: 'Ctrl+Enter', exact: true }).getAttribute('aria-checked'), 'false');
  await sendWith.getByRole('radio', { name: 'Enter (default)' }).click();
  await sendWith.locator('[data-send="enter"][aria-checked="true"]').waitFor();
  for (let i = 0; i < 50 && JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8')).ui?.sendKey !== 'enter'; i++) await w.waitForTimeout(50);
  assert.equal(JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8')).ui.sendKey, 'enter');
  await designCheck('the editor settings');
  // the box says it, Shift+Enter is a new line there, and the choice stays after a restart of the window
  await go('#/ask');
  const question = w.getByLabel('Question', { exact: true });
  await question.waitFor();
  await w.getByText('Enter sends · Shift+Enter new line · the answer comes from the model only').waitFor();
  await question.fill('one');
  await question.press('Shift+Enter');
  await question.type('two');
  assert.equal(await question.inputValue(), 'one\ntwo');
  await w.reload();
  await go('#/new');
  assert.match(await w.getByLabel('Message').getAttribute('placeholder'), /Enter sends · Shift\+Enter new line$/);
  await go('#/settings/editor');
  await w.getByRole('radiogroup', { name: 'Send with' }).getByRole('radio', { name: 'Ctrl+Enter', exact: true }).click();
  await w.getByRole('radiogroup', { name: 'Send with' }).locator('[data-send="ctrl-enter"][aria-checked="true"]').waitFor();
  for (let i = 0; i < 50 && JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8')).ui?.sendKey !== 'ctrl-enter'; i++) await w.waitForTimeout(50);
  await go('#/ask');
  await w.getByLabel('Question', { exact: true }).fill('three');
  await w.getByLabel('Question', { exact: true }).press('Enter');
  assert.equal(await w.getByLabel('Question', { exact: true }).inputValue(), 'three\n', 'Enter is a new line again');
  await w.getByLabel('Question', { exact: true }).fill('');
  await go('#/settings/editor');
});

test('a project: open the folder, do a task, look at the diff, apply', async () => {
  await pick(project);
  await go('#/new');
  // with no project the picker has nothing to pick; the button beside it opens a folder
  const picker = w.getByLabel('Project', { exact: true });
  assert.equal(await picker.isDisabled(), true);
  assert.equal(await picker.locator('option').textContent(), 'No project yet');
  await w.locator('.where').getByRole('button', { name: 'Open project folder' }).click();
  const name = project.split(/[\\/]/).pop();
  await w.locator('.side .proj').getByText(name).waitFor();
  await w.waitForFunction((p) => document.querySelector('select[aria-label="Project"]')?.value === p && !document.querySelector('select[aria-label="Project"]').disabled, project);
  // no analysis of Kurultay's own: the box takes the request at once
  assert.equal(await w.locator('.anbar').count(), 0);
  assert.equal(await w.getByLabel('Message').isDisabled(), false);
  await w.getByLabel('Message').fill('Implement clamp in src/mathutil.js');
  await w.getByLabel('Message').press('Control+Enter');
  // the agent asks before it runs a command: the button says what it allows, and for how long
  const asks = w.getByRole('group', { name: 'The agent asks' });
  await asks.waitFor({ timeout: 60_000 });
  assert.match(await asks.textContent(), /The agent wants to run: node test\.js/);
  assert.deepEqual((await asks.locator('.opt').allTextContents()).map((t) => t.trim()), ['Allow', 'Allow all commands for this session', 'Reject']);
  await shot('09i-permission');
  await asks.getByRole('button', { name: 'Allow all commands for this session' }).click();
  // nothing waits to be applied: the work ends with the change in the folder, and Discard under it
  await w.getByText(/^Changed in your folder: 1 file, \+1 \/ −1 lines\.$/).waitFor({ timeout: 120_000 });
  assert.match(readFileSync(join(project, 'src/mathutil.js'), 'utf8'), /Math\.min/);
  assert.equal(await w.getByRole('button', { name: 'Apply to project' }).count(), 0);
  await w.locator('.turns').getByRole('button', { name: 'Discard', exact: true }).waitFor();
  // the head shows no state (the conversation does)
  assert.equal(await w.locator('.sessionhead .pill').count(), 0);
  // the conversation and the message box use the whole middle on any window – a full screen leaves no empty sides (28 px margins)
  const widths = () => w.evaluate(() => ({ conv: document.querySelector('.conv').clientWidth, box: document.querySelector('.composer').getBoundingClientRect().width, turn: document.querySelector('.turns .turn').getBoundingClientRect().width }));
  const full = (x, what) => {
    assert.ok(Math.abs(x.box - (x.conv - 56)) <= 2, `${what}: the box fills the middle: ${JSON.stringify(x)}`);
    assert.ok(x.turn >= x.conv - 56 - 16 && x.turn <= x.conv - 56 + 2, `${what}: the turns too (a scroll bar aside): ${JSON.stringify(x)}`);
  };
  const normal = await widths();
  full(normal, 'this window');
  try {
    // a screen far wider than the test's display: the page zoomed out to 60 % has as many CSS pixels
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(0.6));
    await w.waitForFunction((c) => document.querySelector('.conv').clientWidth > c + 500, normal.conv);
    const wide = await widths();
    await shot('06b-wide-session');
    full(wide, 'a full screen');
    // a narrow window: zoomed in, the page has fewer CSS pixels
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.5));
    await w.waitForFunction((c) => document.querySelector('.conv').clientWidth < c, normal.conv);
    full(await widths(), 'a narrow window');
  } finally {
    // back to the window as it was, also when a check above failed (the next tests measure it)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1));
  }
  await w.waitForFunction((c) => Math.abs(document.querySelector('.conv').clientWidth - c) < 2, normal.conv);
  // the work is part of the conversation: one list of steps, no fixed stages – folded to its line once done
  const flow = w.locator('.turn').last().locator('.flow');
  assert.equal(await w.locator('.turns .worklog').count(), 0, 'no log box in the conversation');
  assert.equal(await flow.locator('.fstage').count(), 1, 'one list of steps');
  assert.equal(await flow.locator('.sth b').count(), 0, 'no stage names (Project, Agent, Build …)');
  const agentStage = flow.locator('.fstage[data-stage="agent"]');
  assert.equal(await agentStage.locator('.sth .mk').textContent(), '✓');
  assert.equal(await agentStage.locator('.fstep').count(), 0, 'a finished turn is folded');
  assert.equal(await agentStage.locator('.sth').getAttribute('aria-expanded'), 'false');
  assert.match(await agentStage.locator('.sth .sum').textContent(), /^\d+ steps$/);
  await agentStage.locator('.sth').click();
  assert.equal(await agentStage.locator('.sth').getAttribute('aria-expanded'), 'true');
  if (await agentStage.locator('.fmore').count()) await agentStage.locator('.fmore').click();
  // the folder was analysed when it was opened: the message does not analyse it again
  assert.equal(await agentStage.locator('.fstep', { hasText: /analys/i }).count(), 0, (await agentStage.locator('.fstep').allTextContents()).join(' | '));
  // the steps in plain words, paths as code; an edit says how many lines it added and removed
  const edit = agentStage.locator('.fstep', { hasText: /^Editing/ }).first();
  await edit.waitFor();
  assert.equal(await edit.locator('code').first().textContent(), 'src/mathutil.js');
  assert.equal(await agentStage.locator('.fstep', { hasText: /^Running/ }).first().locator('code').textContent(), 'node test.js');
  assert.equal(await edit.locator('.fdiff').textContent(), '+1 −1');
  // a step's detail when it is clicked: the diff, coloured
  await edit.locator('.fline').click();
  await edit.locator('.fdetail .ln.add', { hasText: 'Math.min' }).waitFor();
  await edit.locator('.fline').click();
  assert.equal(await edit.locator('.fdetail').count(), 0);
  // a command's detail: the command
  await agentStage.locator('.fstep .fline', { hasText: 'node test.js' }).first().click();
  await agentStage.locator('.fdetail .ln.cmd', { hasText: '$ node test.js' }).first().waitFor();
  await agentStage.locator('.sth').click();
  assert.equal(await agentStage.locator('.fstep').count(), 0, 'folded again');
  // Full log: the whole log, as the Jira work shows it – follow the end, copy
  await flow.getByRole('button', { name: 'Full log' }).click();
  const dialog = w.getByRole('dialog', { name: 'Full log' });
  await dialog.locator('.worklog .ln.cmd', { hasText: '$ node test.js' }).first().waitFor();
  assert.ok((await dialog.locator('.worklog .ln.add', { hasText: 'Math.min' }).count()) > 0);
  const follow = dialog.getByLabel('Follow the end');
  assert.equal(await follow.isChecked(), true);
  const log = dialog.locator('.worklog .log');
  const fromEnd = () => log.evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight);
  const scrolls = await log.evaluate((e) => e.scrollHeight > e.clientHeight + 40);
  if (scrolls) {
    assert.ok((await fromEnd()) < 8, 'following: at the end');
    const following = () => follow.isChecked();
    for (let i = 0; i < 10 && (await following()); i++) {
      await log.hover();
      await w.mouse.wheel(0, -400);
      await w.waitForTimeout(150);
    }
    assert.equal(await following(), false, 'a wheel up on the log stops following');
    for (let i = 0; i < 20 && !(await following()); i++) {
      await w.mouse.wheel(0, 5000);
      await w.waitForTimeout(150);
    }
    assert.ok(await following(), 'back at the end it follows again');
  }
  await dialog.getByRole('button', { name: 'Copy log' }).click();
  await toast(/clipboard/);
  assert.match(await app.evaluate(({ clipboard }) => clipboard.readText()), /## Work[\s\S]*\$ node test\.js/);
  await shot('08b-full-log');
  await w.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  // the changes in the side panel while they wait for Apply
  assert.match(await w.locator('aside.details').textContent(), /src\/mathutil\.js\+1 −1/);
  await shot('06-work-done');
  // the agent's answer is the larger text of a turn – above the person's message; the main button of a place filled
  const sizes = await w.evaluate(() => ({ answer: parseFloat(window.getComputedStyle(document.querySelector('.turn > .answer')).fontSize), bubble: parseFloat(window.getComputedStyle(document.querySelector('.turn .bubble')).fontSize) }));
  assert.ok(sizes.answer > sizes.bubble, JSON.stringify(sizes));
  const filled = await w.evaluate(() => {
    const b = document.createElement('button');
    b.className = 'btn primary';
    document.body.append(b);
    const probe = document.createElement('i');
    probe.style.color = 'var(--primary)';
    document.body.append(probe);
    const out = [window.getComputedStyle(b).backgroundColor, window.getComputedStyle(probe).color];
    b.remove();
    probe.remove();
    return out;
  });
  assert.equal(filled[0], filled[1], 'a primary button is filled with the primary colour');
  await designCheck('a finished session');
  await w.locator('.turns').getByRole('button', { name: 'View diff' }).click();
  await w.getByRole('dialog', { name: 'Changes' }).getByText('+    return Math.min(Math.max(value, min), max);').waitFor();
  // the changed line is tinted, the code in it coloured as JavaScript (from the file's name)
  assert.ok((await w.locator('.diff .dl.add .tk-k', { hasText: 'return' }).count()) >= 1);
  await shot('07-diff');
  // the diff's text larger and smaller (kept for the next start), and its window larger by its corner (kept too)
  const dvw = w.getByRole('dialog', { name: 'Changes' });
  const lineSize = () => dvw.locator('.dvl.add').first().evaluate((e) => window.getComputedStyle(e).fontSize);
  assert.equal(await lineSize(), '13px');
  await dvw.getByRole('button', { name: 'Larger text' }).click();
  await dvw.getByRole('button', { name: 'Larger text' }).click();
  assert.equal(await lineSize(), '15px');
  assert.equal(await dvw.locator('[data-diff-text]').textContent(), '15px');
  const uiOf = () => JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8')).ui ?? {};
  for (let i = 0; i < 50 && uiOf().diffText !== 15; i++) await w.waitForTimeout(100);
  assert.equal(uiOf().diffText, 15);
  for (let i = 0; i < 20 && !(await dvw.getByRole('button', { name: 'Smaller text' }).isDisabled()); i++) await dvw.getByRole('button', { name: 'Smaller text' }).click();
  assert.equal(await lineSize(), '10px', 'no smaller than 10 px');
  assert.equal(await dvw.getByRole('button', { name: 'Smaller text' }).isDisabled(), true);
  await dvw.getByRole('button', { name: 'Usual text size' }).click();
  assert.equal(await lineSize(), '13px');
  await dvw.getByRole('button', { name: 'Larger text' }).click();
  // its corner dragged: a smaller window, kept (its other edges: the test of the diff window's size)
  const win = dvw;
  const r0 = await win.boundingBox();
  await w.mouse.move(r0.x + r0.width - 4, r0.y + r0.height - 4);
  await w.mouse.down();
  await w.mouse.move(r0.x + r0.width - 204, r0.y + r0.height - 104, { steps: 5 });
  await w.mouse.up();
  const r1 = await win.boundingBox();
  assert.ok(Math.abs(r1.x + r1.width - (r0.x + r0.width - 200)) <= 1 && Math.abs(r1.y + r1.height - (r0.y + r0.height - 100)) <= 1, `the corner goes where the pointer goes: ${JSON.stringify(r0)} → ${JSON.stringify(r1)}`);
  for (let i = 0; i < 50 && !uiOf().diffBox; i++) await w.waitForTimeout(100);
  assert.deepEqual(uiOf().diffBox, { w: Math.round(r1.width), h: Math.round(r1.height) });
  await w.getByRole('button', { name: 'Close' }).click();
  // opened again: the same size and text
  await w.locator('.turns').getByRole('button', { name: 'View diff' }).click();
  const r2 = await dvw.boundingBox();
  assert.ok(Math.abs(r2.width - r1.width) <= 1 && Math.abs(r2.height - r1.height) <= 1, `${JSON.stringify(r1)} → ${JSON.stringify(r2)}`);
  assert.equal(await lineSize(), '14px');
  // made as large as it goes (its corner far out): it stays under the system's buttons at the top – they stand over
  // everything, and what was under them (A−, A+, Close) could not be clicked – and no drag area of the app under it
  // takes the clicks of its buttons
  const tbh = await w.evaluate(() => { const p = document.createElement('div'); p.style.height = 'var(--tbh)'; document.body.append(p); const v = p.getBoundingClientRect().height; p.remove(); return v; });
  const env = await w.evaluate(() => ({ h: window.innerHeight, overlay: !!window.navigator.windowControlsOverlay?.visible }));
  const big = await dvw.boundingBox();
  await w.mouse.move(big.x + big.width - 4, big.y + big.height - 4);
  await w.mouse.down();
  await w.mouse.move(big.x + big.width + 2000, big.y + big.height + 2000, { steps: 6 });
  await w.mouse.up();
  const huge = await dvw.boundingBox();
  assert.ok(huge.height > big.height + 20, `larger: ${JSON.stringify(big)} → ${JSON.stringify(huge)}`);
  assert.ok(huge.y >= tbh - 0.5, `under the buttons (${tbh} px, overlay ${env.overlay}): ${JSON.stringify(huge)}`);
  assert.ok(huge.y + huge.height <= env.h + 0.5, 'in the window');
  assert.equal(await w.locator('.modal-back').evaluate((e) => window.getComputedStyle(e).webkitAppRegion ?? window.getComputedStyle(e).getPropertyValue('-webkit-app-region')), 'no-drag');
  // its buttons take a click where they are drawn (the pointer, not a click by script)
  for (const name of ['Larger text', 'Smaller text']) {
    const b = await dvw.getByRole('button', { name }).boundingBox();
    assert.ok(b.y >= tbh, `${name} under the buttons`);
    const before = await lineSize();
    await w.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    assert.notEqual(await lineSize(), before, `${name} took the click`);
  }
  // opened again (the size kept is the large one): under the buttons too
  const closeAt = await dvw.getByRole('button', { name: 'Close' }).boundingBox();
  await w.mouse.click(closeAt.x + closeAt.width / 2, closeAt.y + closeAt.height / 2);
  assert.equal(await w.getByRole('dialog').count(), 0, 'Close took the click');
  for (let i = 0; i < 50 && !(uiOf().diffBox?.h > big.height + 20); i++) await w.waitForTimeout(100);
  await w.locator('.turns').getByRole('button', { name: 'View diff' }).click();
  const again = await dvw.boundingBox();
  assert.ok(again.y >= tbh - 0.5 && again.y + again.height <= env.h + 0.5, `the kept large size fits under the buttons: ${JSON.stringify(again)}`);
  // what the next start reads
  for (let i = 0; i < 50 && uiOf().diffText !== 14; i++) await w.waitForTimeout(100);
  const info = (await w.evaluate(() => window.kurultay.call('app.info'))).value;
  assert.deepEqual([info.diffText, info.diffBox], [14, uiOf().diffBox]);
  await dvw.getByRole('button', { name: 'Usual text size' }).click();
  await w.getByRole('button', { name: 'Close' }).click();
  assert.equal(await w.getByRole('dialog').count(), 0);
  assert.match(readFileSync(join(project, 'src/mathutil.js'), 'utf8'), /Math\.min/);
  assert.match(await w.locator('aside.details').textContent(), /src\/mathutil\.js\+1 −1/);
  // the sidebar: a green mark for the finished session, a usage bar per model
  await w.locator('.side .sess', { hasText: 'Implement clamp in src/mathutil.js' }).locator('.smark.done').waitFor();
  assert.equal(await w.locator('.side .status .ubar').count(), 2);
  assert.equal(await w.locator('.side .legend').count(), 0, 'the marks explain themselves');
  assert.match(await w.locator('.turn .meta .mode').first().textContent(), /mock-coder/, 'each turn names the model it worked on');
  // the Session card names the agent and the agent's todo list
  assert.match(await w.locator('aside.details').textContent(), /Agent: OpenCode/);
  assert.match(await w.locator('aside.details [data-todos]').textContent(), /TODO · 1\/3/);
  await shot('08-applied');
});

test('the same session goes on: a question, then a task that is discarded', async () => {
  // no mode to choose: the agent sees a question and answers it
  assert.equal(await w.getByRole('group', { name: 'Mode' }).count(), 0, 'no Agent / Plan / Ask');
  await w.getByLabel('Message').fill('Where is clamp defined? It is called like this:\n```js\nclamp(5, 0, 10)\n```');
  await w.getByRole('button', { name: 'Send' }).click();
  await w.locator('.answer', { hasText: 'src/mathutil.js' }).waitFor({ timeout: 60_000 });
  // code pasted into the message is shown coloured, with its language and Copy
  const pasted = w.locator('.bubble .cb[data-lang="js"]').last();
  await pasted.waitFor();
  assert.deepEqual(await pasted.locator('.tk-n').allTextContents(), ['5', '0', '10']);
  assert.equal(await pasted.locator('.cbh span').textContent(), 'JavaScript');
  await pasted.getByRole('button', { name: 'Copy the code' }).click();
  assert.equal(await app.evaluate(({ clipboard }) => clipboard.readText()), 'clamp(5, 0, 10)');
  // a question changes nothing, says nothing about changes, and is not analysed again
  const second = w.locator('.turn').nth(1);
  assert.equal(await second.locator('.result').count(), 0, 'an answer has no result bar');
  await second.locator('.fstage .sth').click();
  assert.equal(await second.locator('.fstep', { hasText: /analys/i }).count(), 0, 'the project was made ready by the first message');
  await second.locator('.fstage .sth').click();
  // a change by hand after the first task (the file is not as that task found it)
  const EDITED = `${TODO}// my note\n`;
  writeFileSync(join(project, 'src/mathutil.js'), EDITED);
  await w.getByLabel('Message').fill('Implement clamp once more');
  await w.getByRole('button', { name: 'Send' }).click();
  const third = w.locator('.turn').nth(2);
  await third.getByText(/^Changed in your folder: /).waitFor({ timeout: 120_000 });
  // only the last task's changes can be discarded: one button
  assert.equal(await w.locator('.turns').getByRole('button', { name: 'Discard', exact: true }).count(), 1);
  // the Session card has it too, for the same task
  assert.equal(await w.locator('aside.details').getByRole('button', { name: 'Discard', exact: true }).count(), 1);
  assert.equal(await w.locator('aside.details .filerow').count(), 1);
  // a changed file's name opens the changes at that file
  const changedName = await w.locator('aside.details .filerow .fpath').first().textContent();
  await w.locator('aside.details .filerow .fpath').first().click();
  const changesWin = w.getByRole('dialog', { name: 'Changes' });
  await changesWin.locator(`.dvfile[data-file="${changedName}"]`).waitFor();
  await changesWin.press('Escape');
  await changesWin.waitFor({ state: 'detached' });
  // the question first; Cancel leaves everything
  await third.getByRole('button', { name: 'Discard', exact: true }).click();
  await w.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click();
  await third.getByText(/^Changed in your folder: /).waitFor();
  await discardLast(third);
  await toast(/^Discarded: 1 file put back as before the task\.$/);
  await third.getByText(/^Discarded – 1 file put back as it was before this task\.$/).waitFor({ timeout: 30_000 });
  assert.equal(readFileSync(join(project, 'src/mathutil.js'), 'utf8'), EDITED);
  assert.equal(await w.locator('.turn').count(), 3);
  // a step of the turn says so too
  await third.locator('.fstage .sth').click();
  if (await third.locator('.fmore').count()) await third.locator('.fmore').click();
  await third.locator('.fstep', { hasText: /^Discarded – 1 file put back as it was before this task$/ }).waitFor();
  await third.locator('.fstage .sth').click();
  // the side panel lists no change once they are discarded
  await w.locator('aside.details', { hasText: 'none – the last changes were discarded' }).waitFor();
  // – and says what the turn before it left in the folder, so that the folder is not taken for clean
  assert.equal(await w.locator('aside.details [data-earlier]').evaluate((e) => e.firstChild.textContent), 'Still in your folder from an earlier turn: 1 file');
  assert.deepEqual(await w.locator('aside.details .filerow').allTextContents(), ['src/mathutil.js']);
  assert.equal(await w.locator('aside.details [data-earlier] .filerow').count(), 1);
  await shot('09-question-and-discard');
  // the task before it is the one Discard means now – its file was changed by hand since (above): asked, and kept
  const first = w.locator('.turn').first();
  await first.getByRole('button', { name: 'Discard', exact: true }).waitFor();
  await discardLast(first);
  const since = w.getByRole('alertdialog', { name: 'You changed files after the task' });
  await since.getByText('src/mathutil.js').waitFor();
  await shot('09b-discard-changed-since');
  await since.getByRole('button', { name: 'Keep my edits' }).click();
  await toast(/^Discarded: 0 files put back; 1 file left as you changed it\.$/);
  await first.getByText(/^Discarded – 0 files put back as they were before this task; src\/mathutil\.js left as you changed it\.$/).waitFor();
  assert.equal(readFileSync(join(project, 'src/mathutil.js'), 'utf8'), EDITED);
  assert.equal(await w.getByRole('button', { name: 'Discard', exact: true }).count(), 0, 'nothing left to discard');
  // "put these back too": a task, an edit by hand after it, and both are gone
  await w.getByLabel('Message').fill('Implement clamp in src/mathutil.js');
  await w.getByRole('button', { name: 'Send' }).click();
  const fourth = w.locator('.turn').nth(3);
  await fourth.getByText(/^Changed in your folder: /).waitFor({ timeout: 120_000 });
  // (whichever file the model of the test chose to change)
  const touched = await w.locator('aside.details .filerow .fpath').first().textContent();
  const beforeFourth = touched === 'src/mathutil.js' ? EDITED : PROJECT[touched];
  writeFileSync(join(project, touched), `${readFileSync(join(project, touched), 'utf8')}// a line of my own\n`);
  await discardLast(fourth);
  await w.getByRole('alertdialog', { name: 'You changed files after the task' }).getByText(touched).waitFor();
  await w.getByRole('alertdialog', { name: 'You changed files after the task' }).getByRole('button', { name: 'Put these back too' }).click();
  await toast(/^Discarded: 1 file put back as before the task\.$/);
  await fourth.getByText(/^Discarded – 1 file put back as it was before this task\.$/).waitFor();
  assert.equal(readFileSync(join(project, touched), 'utf8'), beforeFourth, 'the task\'s change and the line added by hand are both gone');
  assert.equal(readFileSync(join(project, 'src/mathutil.js'), 'utf8'), EDITED);
});

test('a plan when asked for one: nothing changed; no buttons on it – what should change, and doing it, is written in the message box; comments on lines of the change go to the agent', async () => {
  const before = readFileSync(join(project, 'src/mathutil.js'), 'utf8');
  await w.getByLabel('Message').fill('Make a plan to fix clamp so it keeps the value within min and max');
  await w.getByRole('button', { name: 'Send' }).click();
  // the plan's Markdown is formatted: its headings and numbered steps – in a card of its own
  const turn = w.locator('.turn').last();
  await turn.locator('.answer h4', { hasText: 'Steps' }).waitFor({ timeout: 60_000 });
  assert.equal(await turn.locator('.answer ol li').count(), 2);
  assert.equal(readFileSync(join(project, 'src/mathutil.js'), 'utf8'), before, 'a plan changes nothing');
  assert.equal(await turn.locator('.result').count(), 0, 'nothing to discard, nothing to implement by a button');
  assert.equal(await w.getByRole('button', { name: 'Implement' }).count(), 0);
  const planId = await turn.getByRole('region', { name: "The agent's plan" }).getAttribute('data-plan');
  const card = w.locator(`[data-plan="${planId}"]`);
  assert.match(await card.locator('.phead').textContent(), /^Plan2 steps$/);
  // the plan's card once the turn has ended: its steps only – no Do it, no Revise, no comment on a step
  await w.waitForFunction(() => document.querySelector('.turn:last-child .meta') && !document.querySelector('.activity'), undefined, { timeout: 60_000 });
  assert.equal(await card.getByRole('button').count(), 0, 'no buttons on a plan');
  assert.equal(await card.locator('textarea, .pfoot').count(), 0, 'no box or foot of its own');
  // the side card shows the plan's steps (no todo list in a plan), with no comment counts
  assert.equal(await w.locator('aside.details [data-plan-steps]').textContent().then((x) => /^Plan · 2 steps/i.test(x)), true);
  assert.equal(await w.locator('aside.details [data-plan-steps] .todo').count(), 2);
  // a step pointed at gets nothing to click
  await card.locator('li.pstep').nth(1).hover();
  assert.equal(await card.locator('li.pstep button').count(), 0);
  await shot('09c-plan');
  // what should change is written in the message box: the agent writes the plan again, the first one takes no button any more
  const turns = await w.locator('.turn').count();
  await w.getByLabel('Message').fill('Change the plan: write the test first');
  await w.getByRole('button', { name: 'Send' }).click();
  const revised = w.locator('.turn').nth(turns);
  await revised.getByRole('region', { name: "The agent's plan" }).waitFor({ timeout: 60_000 });
  const card2 = w.locator(`[data-plan="${await revised.getByRole('region', { name: "The agent's plan" }).getAttribute('data-plan')}"]`);
  assert.equal(await revised.locator('.bubble').textContent(), 'Change the plan: write the test first');
  await w.waitForFunction(() => !document.querySelector('.activity'), undefined, { timeout: 60_000 });
  assert.equal(await card2.getByRole('button').count(), 0);
  assert.equal(await card2.locator('li.pstep').count(), 3);
  assert.equal(readFileSync(join(project, 'src/mathutil.js'), 'utf8'), before, 'revising changes nothing');
  // doing it is a message too
  await w.getByLabel('Message').fill('Do the plan');
  await w.getByRole('button', { name: 'Send' }).click();
  const task = w.locator('.turn').nth(turns + 1);
  await task.getByRole('button', { name: 'Discard', exact: true }).waitFor({ timeout: 120_000 });
  assert.equal(await task.locator('.bubble').textContent(), 'Do the plan');
  assert.match(readFileSync(join(project, 'src/mathutil.js'), 'utf8'), /Math\.min\(Math\.max\(value, min\), max\)/);

  // View diff: a comment on a new line and one on a removed line, edited and deleted, then sent together
  await task.getByRole('button', { name: 'View diff' }).click();
  const dv = w.getByRole('dialog', { name: 'Changes' });
  await dv.locator('.dvfh', { hasText: 'src/mathutil.js' }).waitFor();
  assert.equal(await dv.getByRole('button', { name: /^Send/ }).isDisabled(), true);
  await dv.getByRole('button', { name: 'Comment on line 3 of src/mathutil.js' }).click();
  await dv.getByLabel('Comment on line 3', { exact: true }).fill('Keep a NaN check');
  await dv.getByRole('button', { name: 'Add comment' }).click();
  await dv.locator('.dvc', { hasText: 'Keep a NaN check' }).waitFor();
  assert.equal(await dv.locator('.dvl.hascomment').count(), 1);
  // a line longer than the window: scrolled to its end, the comment and the file's name are still in view
  const wide = await dv.locator('.dvfiles').evaluate((e) => {
    const code = e.querySelector('.dvl.add .code');
    const text = code.textContent;
    code.textContent = 'x'.repeat(600);
    e.scrollLeft = e.scrollWidth;
    const box = e.getBoundingClientRect();
    const inView = (q) => { const r = e.querySelector(q).getBoundingClientRect(); return r.left >= box.left - 1 && r.right <= box.right + 1; };
    const out = { scrolled: e.scrollLeft > 1000, comment: inView('.dvc'), name: inView('.dvfh') };
    code.textContent = text;
    e.scrollLeft = 0;
    return out;
  });
  assert.deepEqual(wide, { scrolled: true, comment: true, name: true });
  await dv.getByRole('button', { name: 'Comment on removed line 3 of src/mathutil.js' }).click();
  await dv.getByLabel('Comment on removed line 3', { exact: true }).fill('Why did the throw go?');
  await dv.getByLabel('Comment on removed line 3', { exact: true }).press('Control+Enter');
  await dv.locator('.dvc', { hasText: 'Why did the throw go?' }).waitFor();
  await dv.getByRole('button', { name: 'Send 2 comments to the agent' }).waitFor();
  await shot('07b-diff-comments');
  await dv.locator('.dvc', { hasText: 'Keep a NaN check' }).getByRole('button', { name: 'Edit' }).click();
  await dv.getByLabel('Comment on line 3', { exact: true }).fill('Keep a check for NaN');
  await dv.getByRole('button', { name: 'Save comment' }).click();
  await dv.locator('.dvc', { hasText: 'Keep a check for NaN' }).waitFor();
  await dv.locator('.dvc', { hasText: 'Why did the throw go?' }).getByRole('button', { name: 'Delete' }).click();
  await dv.getByRole('button', { name: 'Send 1 comment to the agent' }).waitFor();
  // closed and opened again: the comment is kept with the session
  await dv.getByRole('button', { name: 'Close' }).click();
  await task.getByRole('button', { name: 'View diff' }).click();
  await dv.locator('.dvc', { hasText: 'Keep a check for NaN' }).waitFor();
  await dv.getByRole('button', { name: 'Send 1 comment to the agent' }).click();
  await toast(/^1 comment sent to the agent\.$/);
  const reply = w.locator('.turn').nth(turns + 2);
  await reply.locator('.answer', { hasText: 'Kept as it is' }).waitFor({ timeout: 60_000 });
  // (the message as the bubble shows it: its Markdown formatted)
  assert.match(await reply.locator('.bubble').textContent(), /^My comments on your changes \(from View diff\).*src\/mathutil\.js:line 3 return Math\.min\(Math\.max\(value, min\), max\);: Keep a check for NaN$/);
  await discardLast(task);
  await task.locator('.result').getByText(/^Discarded – /).waitFor({ timeout: 30_000 });
  assert.equal(readFileSync(join(project, 'src/mathutil.js'), 'utf8'), before);
  // the changes are gone: View diff says the comments cannot be sent, and has no + any more
  await task.getByRole('button', { name: 'View diff' }).click();
  await dv.getByText('These changes were discarded').waitFor();
  assert.equal(await dv.locator('.lc').count(), 0);
  await dv.getByRole('button', { name: 'Close' }).click();
  // the session's screen does not scroll as a whole: its turns and its side bar scroll on their own
  const page = await w.locator('main.screen').evaluate((e) => ({ top: e.scrollTop, over: e.scrollHeight - e.clientHeight, below: [...e.querySelectorAll('*')].filter((c) => c.getBoundingClientRect().bottom > window.innerHeight + 1 && !c.closest('.turns, .details, .log')).map((c) => `${c.tagName}.${c.className}`).slice(0, 8) }));
  assert.deepEqual([page.top, page.over <= 0], [0, true], JSON.stringify(page));
});

test('the Git panel beside a session: the branch against its server, stage, a message by the model, commit, push, switch branch', async () => {
  // a project of its own with a server (a bare repository) its main tracks
  const server = join(tmp('k-ui-gitp-srv-'), 'srv.git');
  git(dirname(server), 'init', '-q', '--bare', '-b', 'main', server);
  const gproj = write(tmp('k-ui-gitp-'), { 'README.md': '# app\n', 'src/app.js': 'export const x = 1;\n' });
  git(gproj, 'init', '-q', '-b', 'main');
  git(gproj, 'config', 'user.name', 'Dev');
  git(gproj, 'config', 'user.email', 'dev@example.com');
  git(gproj, 'add', '-A');
  git(gproj, 'commit', '-qm', 'feat: the app');
  git(gproj, 'remote', 'add', 'origin', server);
  git(gproj, 'push', '-q', '-u', 'origin', 'main');
  git(gproj, 'branch', 'feature/y');
  await pick(gproj);
  await go('#/new');
  await w.locator('.where').getByRole('button', { name: 'Open project folder' }).click();
  await w.waitForFunction((p) => document.querySelector('select[aria-label="Project"]')?.value === p, gproj);
  await w.getByLabel('Message').fill('Look at the app');
  await w.getByRole('button', { name: 'Send' }).click();
  await w.locator('.turn .answer', { hasText: 'OK' }).waitFor({ timeout: 60_000 });
  // the side card: Session | Git
  const side = w.locator('aside.details');
  await side.getByRole('tab', { name: 'Git' }).click();
  const gp = side.locator('[data-git]');
  await gp.locator('.gbranch', { hasText: 'main' }).first().waitFor();
  assert.match(await gp.locator('.gbranch').first().textContent(), /^main▾$/, 'only the branch – nothing written beside it');
  assert.equal(await gp.locator('.gbranchbtn').getAttribute('data-against'), '↑0 ↓0 origin/main');
  assert.match(await gp.locator('.gbranchbtn').getAttribute('title'), /^main · ↑0 ↓0 origin\/main \(as last fetched\)/);
  // the top: the branch's button only – Pull, Push and New branch are in its menu and under Commit
  assert.deepEqual(await gp.locator('section').first().locator('button').allTextContents(), ['main▾']);
  // under it, where the work goes: not known yet – and with no commit there is nothing to push or to open, and why
  const goes = async () => (await gp.locator('[data-goes]').textContent()).trim();
  const note = async () => (await gp.locator('[data-flow-note]').count()) ? (await gp.locator('[data-flow-note]').textContent()).trim() : '';
  const create = gp.getByRole('button', { name: 'Create merge request' });
  const pushBtn = gp.locator('[data-git-act="git.push"]');
  assert.equal(await goes(), 'The first commit asks: a new branch, or this one');
  assert.deepEqual([await pushBtn.isDisabled(), await create.isDisabled(), await note()], [true, true, 'Commit first, then Push or Create merge request.']);
  await gp.getByText('nothing to commit – the work tree is clean').waitFor();
  assert.equal(await gp.getByRole('button', { name: 'Commit' }).isDisabled(), true);
  // a change made outside: the tab shows it by itself (Refresh at once); ticked, it is staged
  writeFileSync(join(gproj, 'NOTES.md'), 'notes\n');
  writeFileSync(join(gproj, 'src/app.js'), 'export const x = 2;\n');
  await gp.locator('.gfile[data-path="NOTES.md"]').waitFor({ timeout: 10_000 });
  await gp.getByRole('button', { name: 'Refresh' }).click();
  assert.match(await gp.locator('.gfile[data-path="src/app.js"]').textContent(), /Msrc\/app\.js\+1 −1/);
  // Stage all is a button of the app, not a blue link
  assert.equal(await gp.getByRole('button', { name: 'Stage all' }).evaluate((b) => b.className), 'btn small');
  // a changed file's name opens the Changes window – every changed file on the left, their diff on the right – at that file;
  // the name does not stage it
  await gp.locator('.gfile[data-path="src/app.js"] button.p').click();
  const fileWin = w.getByRole('dialog', { name: /^Changes/ });
  await fileWin.locator('.dvfile[data-file="src/app.js"] .dvl.del', { hasText: 'export const x = 1;' }).waitFor();
  await fileWin.locator('.dvfile[data-file="src/app.js"] .dvl.add', { hasText: 'export const x = 2;' }).waitFor();
  await fileWin.locator('.dvfile[data-file="NOTES.md"] .dvl.add', { hasText: 'notes' }).waitFor();
  assert.deepEqual(await fileWin.locator('nav button').evaluateAll((b) => b.map((x) => x.dataset.nav).sort()), ['NOTES.md', 'src/app.js']);
  assert.equal(await fileWin.locator('button.lc').count(), 0, 'no comments to the agent on it');
  // its list of files folds away and back; its text size and corner as every diff window's
  await fileWin.getByRole('button', { name: 'The list of files' }).click();
  assert.equal(await fileWin.locator('nav').isVisible(), false);
  await fileWin.getByRole('button', { name: 'The list of files' }).click();
  assert.equal(await fileWin.locator('nav').isVisible(), true);
  await fileWin.getByRole('button', { name: 'Larger text' }).waitFor();
  assert.equal(await fileWin.locator('.dvedge').count(), 8);
  await fileWin.getByRole('button', { name: 'Close' }).click();
  await fileWin.waitFor({ state: 'detached' });
  assert.equal(await gp.getByLabel('Stage src/app.js').isChecked(), false, 'not staged by the click');
  assert.equal(git(gproj, 'diff', '--cached', '--name-only').trim(), '');
  // the button beside Changes opens the same window
  await gp.getByRole('button', { name: 'Open the changes in a window' }).click();
  await w.getByRole('dialog', { name: /^Changes/ }).locator('.dvfile[data-file="NOTES.md"] .dvl.add', { hasText: 'notes' }).waitFor();
  await w.getByRole('dialog', { name: /^Changes/ }).press('Escape');
  // Discard beside Stage all: the checked files only – none checked, it cannot be pressed
  const discardBtn = gp.getByRole('button', { name: /^Discard/ });
  assert.equal(await discardBtn.isDisabled(), true, 'nothing checked: no discard');
  writeFileSync(join(gproj, 'scratch.txt'), 'thrown away\n');
  await gp.getByLabel('Stage scratch.txt').waitFor();
  await gp.getByLabel('Stage scratch.txt').check();
  await w.waitForFunction(() => !document.querySelector('[data-git] button[aria-label^="Discard 1 checked"]')?.disabled);
  await gp.getByRole('button', { name: 'Discard 1 checked file' }).click();
  const sureDiscard = w.getByRole('alertdialog', { name: 'Discard the changes of 1 file?' });
  await sureDiscard.waitFor();
  assert.match(await sureDiscard.textContent(), /Only the checked files.*scratch\.txt.*1 new file the last commit does not have is deleted\./s);
  await sureDiscard.getByRole('button', { name: 'Discard' }).click();
  await gp.getByLabel('Stage scratch.txt').waitFor({ state: 'detached' });
  assert.equal(existsSync(join(gproj, 'scratch.txt')), false, 'the new file is gone');
  assert.equal(await gp.getByLabel('Stage src/app.js').count(), 1, 'the unchecked files stay changed');
  assert.match(readFileSync(join(gproj, 'src/app.js'), 'utf8'), /./);
  assert.equal(await discardBtn.isDisabled(), true);
  await gp.getByLabel('Stage NOTES.md').check();
  await w.waitForFunction(() => document.querySelector('[data-git] .btn.primary')?.textContent === 'Commit 1 file');
  assert.equal(git(gproj, 'diff', '--cached', '--name-only').trim(), 'NOTES.md');
  // the model writes the message from what is staged; the commit takes only that file
  await gp.getByRole('button', { name: 'Write it with the agent' }).click();
  await w.waitForFunction(() => document.querySelector('[data-git] textarea')?.value === 'docs: add the notes');
  await shot('09f-git-panel');
  await designCheck('the Git panel');
  // nothing above the middle: the bar's button is at the end of its tabs
  assert.equal(await w.locator('.sessionhead button').count(), 0);
  assert.equal(await w.locator('aside.details .bartop [role="tablist"] + button.rtoggle').count(), 1);
  await sideTab('Session');
  // no buttons of its own for a new session or deleting this one: New session on top of the sidebar, the bin of the session in it
  assert.equal(await w.locator('aside.details').getByRole('button', { name: /^(New session in this project|Delete session)$/ }).count(), 0);
  assert.ok((await w.locator('.side [aria-label^="Delete session "]').count()) >= 1, 'deleted from the sidebar');
  await sideTab('Git');
  // nothing of the panel sticks out: every button within it, no sideways scrolling
  const insidePanel = async (when) => {
    const r = await w.evaluate(() => {
      const aside = document.querySelector('aside.details');
      const box = aside.getBoundingClientRect();
      const out = [...aside.querySelectorAll('.gitp button, .gitp select, .gitp input, .gitp textarea')].filter((b) => b.offsetParent).map((b) => [b.textContent.trim() || b.getAttribute('aria-label') || b.tagName, b.getBoundingClientRect()]).filter(([, q]) => q.right > box.right - 1 || q.left < box.left).map(([n]) => n);
      // and none cut short (an ellipsis in place of its words)
      const cut = [...aside.querySelectorAll('.gitp button:not(.p)')].filter((b) => b.offsetParent && b.scrollWidth > b.clientWidth + 1).map((b) => b.textContent.trim());
      return { scroll: aside.scrollWidth - aside.clientWidth, out, cut };
    });
    assert.deepEqual(r, { scroll: 0, out: [], cut: [] }, `the Git panel ${when}`);
  };
  await insidePanel('as it opens');
  // the card runs down to the bottom of the window; the branch is one box across it, nothing beside it
  const lay = await w.evaluate(() => {
    const a = document.querySelector('aside.details');
    const c = a.querySelector('.scard');
    const b = a.querySelector('.gbranchbtn');
    const [ar, cr, br] = [a, c, b].map((e) => e.getBoundingClientRect());
    const pad = parseFloat(window.getComputedStyle(c).paddingLeft) + parseFloat(window.getComputedStyle(c).paddingRight);
    return { toBottom: Math.round(ar.bottom - cr.bottom), padBottom: parseFloat(window.getComputedStyle(a).paddingBottom), wide: Math.round(br.width), inner: Math.round(cr.width - pad - 2) };
  });
  assert.ok(lay.toBottom <= lay.padBottom + 1, `the card down to the bottom: ${JSON.stringify(lay)}`);
  assert.ok(Math.abs(lay.wide - lay.inner) <= 2, `the branch box across the card: ${JSON.stringify(lay)}`);
  // the window does not get smaller than its layout holds
  const min = await app.evaluate(({ BrowserWindow }) => {
    const bw = BrowserWindow.getAllWindows()[0];
    const before = bw.getSize();
    bw.setSize(600, 400);
    const small = bw.getSize();
    bw.setSize(before[0], before[1]);
    return { min: bw.getMinimumSize(), small, want: globalThis.__kurultayMinSize };
  });
  assert.deepEqual(min.min, [min.want.w, min.want.h]);
  assert.ok(min.small[0] >= min.want.w && min.small[1] >= min.want.h, `not smaller than ${JSON.stringify(min.want)}: ${min.small}`);
  await w.waitForTimeout(200);
  // the changed files in a pane of their own, in a smaller type – a box of the room the panel has (to the foot of the
  // bar), not of the number of files: more files than it holds scroll in it
  const pane = gp.getByRole('group', { name: 'Changed files' });
  assert.equal(await pane.locator('.gfile').count(), 2);
  assert.deepEqual(await pane.evaluate((el) => [window.getComputedStyle(el).overflowY, window.getComputedStyle(el.querySelector('.gfile')).fontSize]), ['auto', '12px']);
  const paneBox = async () => pane.evaluate((el) => {
    const card = el.closest('.scard').getBoundingClientRect();
    const r = el.getBoundingClientRect();
    return { h: Math.round(r.height), cardBottom: Math.round(card.bottom), bar: Math.round(el.closest('aside').getBoundingClientRect().bottom), rows: el.querySelectorAll('.gfile').length * el.querySelector('.gfile').getBoundingClientRect().height };
  });
  const box2 = await paneBox();
  assert.ok(box2.h >= 150 && box2.h > box2.rows * 2, `a tall box, not two rows high: ${JSON.stringify(box2)}`);
  assert.ok(box2.bar - box2.cardBottom <= 24, `the card reaches the foot of the bar: ${JSON.stringify(box2)}`);
  // forty more files: the box keeps its height, the files scroll in it
  for (let i = 0; i < 40; i++) writeFileSync(join(gproj, `many-${String(i).padStart(2, '0')}.txt`), `${i}\n`);
  await gp.locator('.gfile[data-path="many-39.txt"]').waitFor({ state: 'attached', timeout: 15_000 });
  const box42 = await paneBox();
  assert.equal(box42.h, box2.h, 'the same height with 42 files');
  assert.ok(await pane.evaluate((el) => el.scrollHeight > el.clientHeight), 'they scroll');
  for (let i = 0; i < 40; i++) rmSync(join(gproj, `many-${String(i).padStart(2, '0')}.txt`));
  await w.waitForFunction(() => !document.querySelector('.gitp .gfile[data-path="many-00.txt"]'), undefined, { timeout: 15_000 });
  // main is a branch others share: the first commit asks on which branch, a new one chosen already – Cancel commits nothing
  await gp.getByRole('button', { name: 'Commit 1 file' }).click();
  const onMain = w.getByRole('alertdialog', { name: 'Commit 1 file: on which branch?' });
  await onMain.waitFor();
  assert.equal(await onMain.locator('[data-to="branch"]').isChecked(), true);
  assert.equal(await onMain.getByLabel('Branch', { exact: true }).inputValue(), 'docs/add-the-notes', 'a ready name, from the message');
  assert.equal(await w.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Branch', 'the name has the focus');
  assert.match(await onMain.textContent(), /Stay on main – no merge request, Push sends it straight there/);
  assert.equal(await onMain.locator('[data-once]').textContent(), 'Asked once: Push and Create merge request use this branch. You can change it until the first push.');
  assert.deepEqual(await onMain.locator('footer button').allTextContents(), ['Cancel', 'Commit']);
  await shot('09f3-commit-branch');
  await onMain.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(git(gproj, 'log', '-1', '--format=%s').trim(), 'feat: the app', 'not committed');
  assert.equal(git(gproj, 'diff', '--cached', '--name-only').trim(), 'NOTES.md', 'still staged');
  assert.equal(await gp.getByLabel('Commit text', { exact: true }).inputValue(), 'docs: add the notes', 'the message stays too');
  // a name git refuses is said in the window
  await gp.getByRole('button', { name: 'Commit 1 file' }).click();
  await onMain.getByLabel('Branch', { exact: true }).fill('bad name');
  await onMain.getByLabel('Branch', { exact: true }).press('Enter');
  await onMain.getByRole('alert').filter({ hasText: /^git does not take the branch name "bad name": / }).waitFor();
  assert.equal(git(gproj, 'log', '-1', '--format=%s').trim(), 'feat: the app');
  await onMain.locator('[data-to="stay"]').check();
  assert.equal(await onMain.getByLabel('Branch', { exact: true }).isDisabled(), true, 'no name for a branch that is there');
  await onMain.getByRole('button', { name: 'Commit' }).click();
  // committed – and told that it is not on the server until it is pushed
  await gp.getByRole('status').filter({ hasText: /^Committed [0-9a-f]+ on main: 1 commit not on the server yet – push to share it \(Push runs git push\)\.$/ }).waitFor();
  assert.equal(await goes(), 'Straight to main · Change');
  assert.deepEqual([(await pushBtn.textContent()).trim(), await pushBtn.isDisabled(), await create.isDisabled(), await note()], ['Push 1', false, true, 'Commits go straight to main: no merge request.']);
  await gp.locator('[data-goes]').getByRole('button', { name: 'Change' }).click();
  const where = w.getByRole('alertdialog', { name: 'The branch of this work' });
  await where.waitFor();
  assert.deepEqual([await where.locator('[data-to="stay"]').isChecked(), await where.locator('footer button').allTextContents()], [true, ['Cancel', 'Change']]);
  await shot('09g2-change-branch');
  await where.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(git(gproj, 'log', '-1', '--format=%s').trim(), 'docs: add the notes');
  assert.equal(await gp.getByLabel('Commit text', { exact: true }).inputValue(), '', 'the message box is empty again');
  assert.ok(await gp.getByLabel('Commit text', { exact: true }).evaluate((t) => parseFloat(window.getComputedStyle(t).borderTopLeftRadius) >= 8 && window.getComputedStyle(t).borderTopWidth === '0px'), 'the commit text box is the rounded field of the app');
  // the commits: their names only (the id in the tooltip); a click shows what one changed, as a changed file does
  const commit = gp.locator('.gcommit', { hasText: 'docs: add the notes' });
  await commit.waitFor();
  const sha = git(gproj, 'rev-parse', '--short', 'HEAD').trim();
  assert.equal((await commit.textContent()).includes(sha), false, 'no id written');
  assert.match(await commit.getAttribute('title'), new RegExp(`^${sha.slice(0, 7)}`));
  assert.equal(await commit.evaluate((e) => e.tagName), 'BUTTON');
  await commit.click();
  const cdiff = w.getByRole('dialog', { name: 'docs: add the notes' });
  await cdiff.waitFor();
  assert.match(await cdiff.textContent(), /NOTES\.md/);
  assert.match(await cdiff.textContent(), new RegExp(`${sha.slice(0, 7)} · `));
  assert.doesNotMatch(await cdiff.textContent(), /src\/app\.js/, 'only what the commit changed');
  await shot('09f2-commit-diff');
  await cdiff.getByRole('button', { name: 'Close' }).click();
  await cdiff.waitFor({ state: 'detached' });
  assert.equal(await gp.locator('.gbranchbtn').getAttribute('data-against'), '↑1 ↓0 origin/main');
  // Push to a server that asks for a sign-in: the panel asks (in memory only), a wrong password again, then the server has it
  const { gitHttpServer } = await import(pathToFileURL(join(repo, 'dist', 'test', 'git-http-server.js')).href);
  const srv = await gitHttpServer(dirname(server), 'dev', 's3cret');
  try {
    git(gproj, 'remote', 'set-url', 'origin', `${srv.url}/srv.git`);
    await gp.getByRole('button', { name: /^Push( \d+)?$/ }).click();
    const creds = gp.getByRole('group', { name: 'Git credentials' });
    await creds.waitFor();
    await creds.getByLabel('Git user name').fill('dev');
    await creds.getByLabel('Git password or token').fill('wrong');
    await creds.getByRole('button', { name: 'Push' }).click();
    await w.waitForFunction(() => !document.querySelector('[data-git] .gcreds button:disabled'));
    await creds.waitFor();
    await creds.getByLabel('Git password or token').fill('s3cret');
    await creds.getByRole('button', { name: 'Push' }).click();
    await gp.getByRole('status').filter({ hasText: 'pushed main to origin/main' }).waitFor();
    assert.equal(await creds.count(), 0);
  } finally {
    await srv.close();
    git(gproj, 'remote', 'set-url', 'origin', server);
  }
  assert.equal(git(server, 'log', '-1', '--format=%s', 'main').trim(), 'docs: add the notes');
  // everything is on the server: Push has nothing to send
  await w.waitForFunction(() => document.querySelector('[data-git-act="git.push"]')?.disabled);
  assert.equal(await pushBtn.getAttribute('title'), 'Everything is on the server');
  // the tab is remembered: Session and back
  await side.getByRole('tab', { name: 'Session' }).click();
  await side.getByText('Context').waitFor();
  await side.getByRole('tab', { name: 'Git' }).click();
  // the branch's menu: Update project and New branch from it, then the branches – a click switches
  // (src/app.js is the same on both: git takes it along)
  const menu = w.getByRole('menu', { name: 'Branch' });
  await gp.getByRole('button', { name: 'Branch: main' }).click();
  await menu.getByRole('menuitemradio', { name: 'feature/y' }).waitFor();
  assert.deepEqual(await menu.locator('.selopt .sv').allTextContents(), ['Update project', 'New branch from main …', 'Force push …', 'feature/y', 'main']);
  assert.equal(await menu.getByRole('menuitemradio', { name: 'main' }).getAttribute('aria-checked'), 'true');
  await shot('09h-git-branch-menu');
  await menu.getByRole('menuitemradio', { name: 'feature/y' }).click();
  await w.waitForFunction(() => /feature\/y/.test(document.querySelector('[data-git] .gbranch')?.textContent ?? ''));
  assert.equal(git(gproj, 'branch', '--show-current').trim(), 'feature/y');
  // Update project without an upstream: off
  await gp.getByRole('button', { name: 'Branch: feature/y' }).click();
  assert.equal(await menu.getByRole('menuitem', { name: 'Update project' }).getAttribute('aria-disabled'), 'true');
  // a new branch from here: a name git refuses is said, a good one is made and switched to
  await menu.getByRole('menuitem', { name: 'New branch from feature/y …' }).click();
  assert.equal(await menu.count(), 0, 'the menu closes');
  const nb = gp.getByRole('group', { name: 'New branch' });
  await shot('09g-git-new-branch');
  await insidePanel('with the new branch box');
  assert.match(await nb.textContent(), /A new branch from feature\/y – the changes not committed go with it\./);
  assert.equal(await w.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'New branch name', 'the name box has the focus');
  await gp.getByRole('button', { name: 'Branch: feature/y' }).click();
  assert.equal(await menu.getByRole('menuitem', { name: 'New branch from feature/y …' }).getAttribute('aria-disabled'), 'true', 'one at a time');
  await w.keyboard.press('Escape');
  assert.equal(await menu.count(), 0);
  await nb.getByLabel('New branch name').fill('bad name');
  await nb.getByRole('button', { name: 'Create branch' }).click();
  await gp.getByRole('alert').filter({ hasText: /"bad name" cannot be a branch name/ }).waitFor();
  await nb.getByLabel('New branch name').fill('feature/ui-new');
  await nb.getByLabel('New branch name').press('Enter');
  await gp.getByRole('status').filter({ hasText: 'on the new branch feature/ui-new – it is only here until you push it' }).waitFor();
  assert.equal(await nb.count(), 0, 'the box closes');
  assert.equal(git(gproj, 'branch', '--show-current').trim(), 'feature/ui-new');
  assert.match(await gp.locator('.gbranch').first().textContent(), /^feature\/ui-new▾$/);
  assert.equal(await gp.locator('.gbranchbtn').getAttribute('data-against'), 'no upstream');
  assert.equal(await gp.getByRole('button', { name: 'Branch: feature/ui-new' }).count(), 1, 'the branch button follows at once');
  // on a branch of your own: asked there, too – staying is chosen already, Enter commits
  const asks = 'The first commit asks: a new branch, or this one';
  assert.equal(await goes(), asks);
  writeFileSync(join(gproj, 'NEW.md'), 'new\n');
  await gp.getByRole('button', { name: 'Refresh' }).click();
  await gp.getByLabel('Stage NEW.md').check();
  await gp.getByLabel('Commit text', { exact: true }).fill('docs: new');
  await gp.getByRole('button', { name: 'Commit 1 file' }).click();
  await onMain.waitFor();
  assert.deepEqual([await onMain.locator('[data-to="stay"]').isChecked(), await onMain.getByLabel('Branch', { exact: true }).isDisabled(), await onMain.getByLabel('Branch', { exact: true }).inputValue()], [true, true, 'docs/new']);
  assert.match(await onMain.textContent(), /Stay on feature\/ui-new – Push sends it there, its merge request goes into main/);
  assert.equal(await onMain.locator('[data-about]').count(), 0, 'no commit of its own yet: nothing comes along');
  assert.equal(await w.evaluate(() => document.activeElement?.textContent), 'Commit');
  await shot('09g1-commit-own-branch');
  await w.keyboard.press('Enter');
  await gp.getByRole('status').filter({ hasText: /^Committed [0-9a-f]+ on feature\/ui-new: feature\/ui-new is not on the server yet – push to share them \(Push runs git push -u origin feature\/ui-new\)\.$/ }).waitFor();
  assert.equal(await goes(), 'Goes into main · Change');
  assert.deepEqual([(await pushBtn.textContent()).trim(), await create.isDisabled(), await note()], ['Push 1', false, '']);
  await gp.getByRole('button', { name: /^Push( \d+)?$/ }).click();
  await gp.getByRole('status').filter({ hasText: 'pushed feature/ui-new to origin/feature/ui-new with git push -u origin feature/ui-new (it was not on the server) – its upstream from now on' }).waitFor();
  assert.equal(git(server, 'log', '-1', '--format=%s', 'feature/ui-new').trim(), 'docs: new');
  assert.equal(await gp.locator('.gbranchbtn').getAttribute('data-against'), '↑0 ↓0 origin/feature/ui-new');
  // the commit rewritten: Push is refused by the server, Force push in the branch's menu (asked first) replaces the server's branch
  git(gproj, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--amend', '-m', 'docs: new, said better');
  git(gproj, 'fetch', '-q', 'origin');
  await gp.getByRole('button', { name: 'Refresh' }).click();
  // (the panel drawn again first: a Push clicked before that is the old one, gone from the page – nothing happens)
  await gp.locator('.gbranchbtn[data-against="↑1 ↓1 origin/feature/ui-new"]').waitFor();
  await gp.getByRole('button', { name: /^Push( \d+)?$/ }).click();
  const refused = gp.getByRole('alert').filter({ hasText: /the server has commits your branch does not have – pull first \(or force push to replace them\)/ });
  await refused.waitFor();
  // it stays to be read: the panel's own look every 3 s does not take it away
  await new Promise((r) => setTimeout(r, 3600));
  assert.equal(await refused.isVisible(), true, 'still there after the panel looked again');
  const force = async () => {
    await gp.getByRole('button', { name: 'Branch: feature/ui-new' }).click();
    await menu.getByRole('menuitem', { name: 'Force push …' }).click();
  };
  assert.equal(await gp.getByRole('button', { name: /Force push/ }).count(), 0, 'not beside Push: Create merge request is');
  await force();
  // a click asks first, in a small window – Cancel focused, so Enter pushes nothing
  const fp = w.getByRole('alertdialog', { name: 'Are you sure?' });
  await fp.waitFor();
  assert.equal(await fp.textContent(), 'Are you sure?Force push replaces origin/feature/ui-new with your feature/ui-new: commits only on the server are lost.CancelForce push');
  assert.ok((await fp.evaluate((e) => e.getBoundingClientRect().width)) <= 380, 'a small window');
  assert.equal(await w.evaluate(() => document.activeElement?.textContent), 'Cancel');
  await w.keyboard.press('Enter');
  await fp.waitFor({ state: 'detached' });
  assert.equal(git(server, 'log', '-1', '--format=%s', 'feature/ui-new').trim(), 'docs: new', 'Cancel pushes nothing');
  await force();
  await fp.getByRole('button', { name: 'Force push' }).click();
  await gp.getByRole('status').filter({ hasText: 'force pushed feature/ui-new to origin/feature/ui-new' }).waitFor();
  assert.equal(git(server, 'log', '-1', '--format=%s', 'feature/ui-new').trim(), 'docs: new, said better');
  // back on main – switched outside the app: the branch button follows by itself
  git(gproj, 'switch', '-q', 'main');
  await gp.getByRole('button', { name: 'Branch: main' }).waitFor({ timeout: 10_000 });
  // the last answer was for another branch: asked again here
  writeFileSync(join(gproj, 'MAIN.md'), 'main\n');
  await gp.getByRole('button', { name: 'Refresh' }).click();
  await gp.getByLabel('Stage MAIN.md').check();
  await gp.getByLabel('Commit text', { exact: true }).fill('docs: main');
  assert.equal(await goes(), asks);
  const commitMain = gp.getByRole('button', { name: 'Commit 1 file' });
  await commitMain.click();
  await onMain.waitFor();
  // the folder goes to another branch while the window is open: nothing is done, it says so and asks as it is now
  git(gproj, 'switch', '-q', 'feature/y');
  await onMain.getByLabel('Branch', { exact: true }).fill('feature/from-main');
  await onMain.getByLabel('Branch', { exact: true }).press('Enter');
  await onMain.getByRole('alert').getByText('the work is on feature/y now, not on main any more – nothing was done: look at the answer again').waitFor();
  assert.match(await onMain.textContent(), /Stay on feature\/y – /);
  await onMain.getByRole('button', { name: 'Cancel' }).click();
  git(gproj, 'switch', '-q', 'main');
  await gp.getByRole('button', { name: 'Branch: main' }).waitFor({ timeout: 10_000 });
  // once more: a new branch, and the commit goes on it
  await commitMain.click();
  await onMain.getByLabel('Branch', { exact: true }).fill('feature/from-main');
  await onMain.getByRole('button', { name: 'Commit' }).click();
  await gp.getByRole('status').filter({ hasText: /^Committed [0-9a-f]+ on feature\/from-main/ }).waitFor();
  await gp.getByRole('button', { name: 'Branch: feature/from-main' }).waitFor();
  await w.locator('.composer .projchip').filter({ hasText: / · feature\/from-main$/ }).waitFor();
  assert.equal(await goes(), 'Goes into main · Change');
  assert.equal(git(gproj, 'log', '-1', '--format=%s', 'main').trim(), 'docs: add the notes', 'main has nothing new');
  // the command window beside Search opens in this session's project
  await w.getByRole('button', { name: 'Open a command window' }).click();
  await toast(new RegExp(`A command window opened in ${gproj.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}`));
  assert.ok((await app.evaluate(() => globalThis.__kurultayOpened)).includes(`terminal:${gproj}`));
  await side.getByRole('tab', { name: 'Session' }).click();
});

test('the Git panel\'s sign-in: what is typed stays when the panel is drawn again; while it is sent it cannot be sent again', async () => {
  const server = join(tmp('k-ui-cred-srv-'), 'srv.git');
  git(dirname(server), 'init', '-q', '--bare', '-b', 'main', server);
  const root = write(tmp('k-ui-cred-'), { 'README.md': '# app\n' });
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.name', 'Dev');
  git(root, 'config', 'user.email', 'dev@example.com');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'feat: the app');
  git(root, 'remote', 'add', 'origin', server);
  git(root, 'push', '-q', '-u', 'origin', 'main');
  git(root, 'commit', '-q', '--allow-empty', '-m', 'feat: to push');
  await pick(root);
  await go('#/new');
  await w.locator('.where').getByRole('button', { name: 'Open project folder' }).click();
  await w.waitForFunction((p) => document.querySelector('select[aria-label="Project"]')?.value === p, root);
  await w.getByLabel('Message').fill('Look at the app');
  await w.getByRole('button', { name: 'Send' }).click();
  await w.locator('.turn .answer', { hasText: 'OK' }).waitFor({ timeout: 60_000 });
  await sideTab('Git');
  const gp = w.locator('aside.details [data-git]');
  await gp.locator('.gbranchbtn[data-against="↑1 ↓0 origin/main"]').waitFor();
  const { gitHttpServer } = await import(pathToFileURL(join(repo, 'dist', 'test', 'git-http-server.js')).href);
  const srv = await gitHttpServer(dirname(server), 'dev', 's3cret');
  try {
    git(root, 'remote', 'set-url', 'origin', `${srv.url}/srv.git`);
    const creds = gp.getByRole('group', { name: 'Git credentials' });
    const user = creds.getByLabel('Git user name');
    const pass = creds.getByLabel('Git password or token');
    // the panel's own look is still on its way when the server asks for the sign-in: it ends while the person types
    await hold('git.status');
    await held();
    await gp.getByRole('button', { name: /^Push( \d+)?$/ }).click();
    // (a commit on main nobody was asked about: on which branch first – the sign-in after it goes on with that answer)
    const where = w.getByRole('alertdialog', { name: 'Push 1 commit: on which branch?' });
    await where.locator('[data-to="stay"]').check();
    await where.getByRole('button', { name: 'Push' }).click();
    await creds.waitFor();
    await user.fill('dev');
    await pass.fill('wrong');
    writeFileSync(join(root, 'one.txt'), '1\n');
    await release();
    await gp.locator('.gfile[data-path="one.txt"]').waitFor();
    assert.deepEqual([await user.inputValue(), await pass.inputValue()], ['dev', 'wrong'], 'what was typed is still there');
    assert.equal(await w.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Git password or token', 'and typed on in');
    assert.equal(await pass.evaluate((e) => e.outerHTML.includes('wrong')), false, 'the password is not written in the page');
    // drawn again while the server is asked: still being sent – not a box to type in that the answer then empties
    await hold('git.push');
    await creds.getByRole('button', { name: 'Push' }).click();
    await held();
    writeFileSync(join(root, 'two.txt'), '2\n');
    await gp.getByRole('button', { name: 'Refresh' }).click();
    await gp.locator('.gfile[data-path="two.txt"]').waitFor();
    assert.deepEqual([await user.isDisabled(), await pass.isDisabled(), await creds.getByRole('button', { name: 'Push' }).isDisabled()], [true, true, true], 'nothing to type or press while it is sent');
    await release();
    // refused: asked again – the name stays, the wrong password goes
    await w.waitForFunction(() => document.querySelector('[data-git] .gcreds input[type="password"]')?.disabled === false);
    assert.deepEqual([await user.inputValue(), await pass.inputValue()], ['dev', '']);
    await pass.fill('s3cret');
    await pass.press('Enter');
    await gp.getByRole('status').filter({ hasText: 'pushed main to origin/main' }).waitFor();
    assert.equal(await creds.count(), 0);
  } finally {
    await release();
    await srv.close();
  }
  assert.equal(git(server, 'log', '-1', '--format=%s', 'main').trim(), 'feat: to push');
  await sideTab('Session');
});

test('one flow: an edit is shown where it happened, a question of the agent is at the bottom; View diff while it works shows what changed so far', async () => {
  await go(`#/new/${encodeURIComponent(project)}`);
  await w.waitForFunction((p) => document.querySelector('select[aria-label="Project"]')?.value === p, project);
  await w.getByLabel('Message').fill('Write src/long.js. EDIT, THEN ASK.');
  await w.getByRole('button', { name: 'Send' }).click();
  const box = w.getByRole('group', { name: 'The agent asks' });
  await box.waitFor({ timeout: 60_000 });
  const turn = w.locator('.turn').last();
  // the edit is in the flow of the steps, under its step – not a group of its own below them
  const card = turn.locator('.flow .fstep .ccard[data-file="src/long.js"]');
  await card.waitFor();
  assert.equal(await turn.locator(':scope > .cards').count(), 0);
  // the question is the last thing of the turn; what the agent does now (its time, Stop) is in the head of the steps' box
  assert.equal(await turn.locator('.qmsg + .activity').count(), 0);
  assert.equal(await turn.locator('.flow > .flive .activity').count(), 1);
  assert.match(await turn.locator('.flow .activity .txt').textContent(), /^Waiting for your answer$/);
  // View diff while the agent works: what it changed so far, to read – no + to comment yet
  await card.getByRole('button', { name: /more lines – View diff$/ }).click();
  const dv = w.getByRole('dialog', { name: 'Changes' });
  await dv.getByText('The agent is still working: this is what it changed so far. Comments open when its turn is done.').waitFor();
  assert.ok((await dv.locator('.dvl.add').count()) >= 30);
  assert.equal(await dv.locator('button.lc').count(), 0);
  await dv.getByRole('button', { name: 'Close' }).click();
  await shot('09d-one-flow');
  await box.getByRole('button', { name: 'Allow', exact: true }).click();
  await w.locator('.turns').getByRole('button', { name: 'Discard', exact: true }).waitFor({ timeout: 120_000 });
  await discardLast(turn);
  await turn.locator('.result').getByText(/^Discarded – /).waitFor({ timeout: 30_000 });
});

test('the agent asks before it acts; the question is a message of the session and the answer lets the work go on', async () => {
  await go(`#/new/${encodeURIComponent(project)}`);
  await w.waitForFunction((p) => document.querySelector('select[aria-label="Project"]')?.value === p, project);
  await w.getByLabel('Message').fill('Implement clamp in src/mathutil.js. ASK THE USER first.');
  await w.getByRole('button', { name: 'Send' }).click();
  const box = w.getByRole('group', { name: 'The agent asks' });
  await box.waitFor({ timeout: 60_000 });
  // the question is a message in the conversation, under the steps
  assert.equal(await w.locator('.turn').last().locator('.flow + .qmsg').count(), 1);
  const q = box.getByRole('group', { name: /^The agent wants to do this: Should clamp also accept min > max \(swap them\)\?$/ });
  await q.waitFor();
  assert.deepEqual((await q.locator('.opt').allTextContents()).map((t) => t.trim()), ['Allow', 'Allow all steps like this for this session', 'Reject']);
  // the box under the conversation answers it; Esc writes to the agent instead, Answer the agent brings it back
  const composer = w.locator('.composer');
  await w.locator('.composer.answering').waitFor();
  const answer = w.getByLabel('Your answer');
  await answer.press('Escape');
  assert.equal(await w.locator('.composer.answering').count(), 0);
  assert.match(await composer.locator('.answering').textContent(), /The agent waits for your answer/);
  await composer.getByRole('button', { name: 'Answer the agent' }).click();
  await w.locator('.composer.answering').waitFor();
  await shot('09e-agent-asks');
  await q.getByRole('button', { name: 'Allow', exact: true }).click();
  await w.locator('.turns').getByRole('button', { name: 'Discard', exact: true }).waitFor({ timeout: 120_000 });
  assert.equal(await box.count(), 0);
  assert.equal(await w.locator('.composer.answering').count(), 0);
  assert.equal(await w.getByLabel('Message').isVisible(), true);
  // the answer is a step of the agent
  const agent = w.locator('.turn').last().locator('.fstage[data-stage="agent"]');
  await agent.locator('.sth').click();
  if (await agent.locator('.fmore').count()) await agent.locator('.fmore').click();
  const said = await agent.locator('.fstep').allTextContents();
  assert.ok(said.some((t) => /^You answered: Allow$/.test(t)), said.join(' | '));
  await discardLast(w.locator('.turn').last());
  await w.locator('.turn').last().locator('.result').getByText(/^Discarded – /).waitFor({ timeout: 30_000 });
});

test('a select opens the app\'s own list: rounded, the hovered row grey (not blue), the chosen one checked; search, keys, click; every text box the same rounded field', async () => {
  await go('#/new');
  await w.evaluate(() => {
    const s = document.createElement('select');
    s.id = 'tsel';
    s.setAttribute('aria-label', 'Test list');
    const g = document.createElement('optgroup');
    g.label = 'Branches';
    for (const [v, t, off] of [['dev', 'dev'], ['fix', 'fix/YNAVYS-4240-auto-resize'], ['master', 'master'], ['old', 'old', true]]) {
      const o = new window.Option(t, v);
      o.disabled = !!off;
      g.append(o);
    }
    s.append(g);
    for (let i = 0; i < 8; i++) s.append(new window.Option(`release/${i}`, `r${i}`));
    window.__changes = [];
    s.addEventListener('change', () => window.__changes.push(s.value));
    s.style.cssText = 'position:fixed;left:360px;top:140px;width:220px;z-index:50';
    document.body.append(s);
  });
  const sel = w.locator('#tsel');
  const pop = w.getByRole('listbox', { name: 'Test list' });
  await sel.click();
  await pop.waitFor();
  const look = await pop.evaluate((p) => {
    const act = p.querySelector('.selopt.act');
    const nums = (c) => (c.match(/[\d.]+/g) ?? []).map(Number);
    return { radius: parseFloat(window.getComputedStyle(p).borderTopLeftRadius), act: window.getComputedStyle(act).backgroundColor, row: parseFloat(window.getComputedStyle(act).borderTopLeftRadius), chosen: act.getAttribute('aria-selected'), check: !!act.querySelector('.ck svg'), text: act.textContent, nums: nums(window.getComputedStyle(act).backgroundColor) };
  });
  assert.ok(look.radius >= 8 && look.row >= 4, `rounded: ${JSON.stringify(look)}`);
  assert.deepEqual([look.text, look.chosen, look.check], ['dev', 'true', true], 'the chosen one first in sight, with its check');
  const [r, g, b] = look.nums;
  assert.ok(Math.max(r, g, b) - Math.min(r, g, b) <= (r > 1 || g > 1 || b > 1 ? 30 : 0.12), `the hovered row is grey, not blue: ${look.act}`);
  await shot('09h-select-list');
  // more than eight: a search box; Enter takes the one found
  await pop.getByRole('textbox', { name: 'Find in the list' }).fill('auto');
  assert.deepEqual(await pop.locator('.selopt:not([hidden]) .sv').allTextContents(), ['fix/YNAVYS-4240-auto-resize']);
  await w.keyboard.press('Enter');
  await pop.waitFor({ state: 'detached' });
  assert.equal(await sel.inputValue(), 'fix');
  assert.deepEqual(await w.evaluate(() => window.__changes), ['fix'], 'one change event, as a select gives');
  // the keys: Enter opens, Esc closes with nothing changed, the arrows pass over what cannot be chosen
  await sel.focus();
  await w.keyboard.press('Enter');
  await pop.waitFor();
  await w.keyboard.press('Escape');
  await pop.waitFor({ state: 'detached' });
  assert.equal(await sel.inputValue(), 'fix');
  await w.keyboard.press('Enter');
  await pop.waitFor();
  await w.keyboard.press('ArrowDown');
  await w.keyboard.press('ArrowDown');
  await w.keyboard.press('Enter');
  assert.equal(await sel.inputValue(), 'r0', 'master, then past the disabled "old" to release/0');
  // a click outside closes it; a click on a row chooses it
  await sel.click();
  await pop.waitFor();
  await w.locator('.welcome h2').click();
  await pop.waitFor({ state: 'detached' });
  await sel.click();
  await pop.getByRole('option', { name: 'master' }).click();
  assert.equal(await sel.inputValue(), 'master');
  assert.equal(await w.locator('.selpop').count(), 0);
  // a text box without a class of its own gets the field's look too: rounded, framed, not the system's
  const field = await w.evaluate(() => {
    const t = document.createElement('textarea');
    document.body.append(t);
    const c = window.getComputedStyle(t);
    const out = { radius: parseFloat(c.borderTopLeftRadius), shadow: c.boxShadow, border: c.borderTopWidth };
    t.remove();
    document.getElementById('tsel').remove();
    return out;
  });
  assert.ok(field.radius >= 8 && field.shadow !== 'none' && field.border === '0px', JSON.stringify(field));
  // a select of the app opens the same list
  await w.getByLabel('Agent', { exact: true }).click();
  await w.getByRole('listbox', { name: 'Agent' }).waitFor();
  await w.keyboard.press('Escape');
  await w.locator('.selpop').waitFor({ state: 'detached' });
});

test('the agent\'s plan is asked with the plan on its lines and two answers; keep planning changes nothing', async () => {
  await go(`#/new/${encodeURIComponent(project)}`);
  await w.waitForFunction((p) => document.querySelector('select[aria-label="Project"]')?.value === p, project);
  await w.getByLabel('Message').fill('PLAN FIRST for clamp, change nothing yet.');
  await w.getByRole('button', { name: 'Send' }).click();
  const box = w.getByRole('group', { name: 'The agent asks' });
  await box.waitFor({ timeout: 60_000 });
  const q = box.locator('.askq').first();
  assert.equal(await q.locator('.jtag').textContent(), 'Plan');
  const txt = q.locator('.qhead .txt');
  assert.equal(await txt.innerText(), 'The plan is ready – start the changes?\n\n1. Return Math.min(Math.max(value, min), max) in src/mathutil.js\n2. Run node test.js', 'the plan keeps its lines');
  const lineHeight = await txt.evaluate((e) => parseFloat(window.getComputedStyle(e).lineHeight) || 18);
  assert.ok((await txt.boundingBox()).height > 3 * lineHeight, 'shown on several lines, not run together');
  assert.deepEqual((await q.locator('.opt').allTextContents()).map((t) => t.split(/\s+[–-]\s+|\n/)[0].trim()), ['Start the changes', 'Keep planning']);
  // the box under the conversation names the question by its first line only
  assert.equal(await w.locator('.composer .answering .to').textContent(), 'The plan is ready – start the changes?');
  await shot('09f-agent-plan');
  await q.getByRole('button', { name: /^Keep planning/ }).click();
  await w.locator('.turn').last().getByText('Kept planning; nothing changed.').waitFor({ timeout: 60_000 });
  assert.equal(await w.locator('.turn').last().getByRole('button', { name: 'Discard', exact: true }).count(), 0, 'nothing changed');
});

test('a model short name: set in Settings › Models, shown in the sidebar and the model menus', async () => {
  const back = await w.evaluate(() => location.hash);
  await go('#/settings/models');
  const row = w.locator('.modelnames .r').filter({ has: w.locator('input.mname') }).nth(1);
  assert.equal(await row.getByLabel('Model name').inputValue(), 'mock-coder-weak');
  // the short name sits beside the name, on the same line
  const [n, a] = await Promise.all([row.getByLabel('Model name').boundingBox(), row.getByLabel('Short name').boundingBox()]);
  assert.ok(Math.abs(n.y - a.y) <= 1 && a.x > n.x + n.width - 1, JSON.stringify({ n, a }));
  await row.getByLabel('Short name').fill('Weak');
  await leave();
  await stored('config.json', (c) => c.models, ['mock-coder-strong', { id: 'mock-coder-weak', alias: 'Weak' }]);
  // the sidebar: the short name, the whole name on hover
  const weak = w.locator('.side .status .model[data-usage="mock-coder-weak"] .mname');
  if (!(await weak.count())) await w.locator('.side .status button.minfo').click();
  await w.waitForFunction(() => document.querySelector('.side .status .model[data-usage="mock-coder-weak"] .mname')?.textContent === 'Weak');
  assert.equal(await weak.getAttribute('title'), 'mock-coder-weak');
  assert.equal(await w.locator('.side .status .model[data-usage="mock-coder-strong"] .mname').getAttribute('title'), null, 'no short name: no title');
  // read back after a reload of the screen
  await go('#/new');
  await go('#/settings/models');
  assert.equal(await w.locator('.modelnames .r').nth(1).getByLabel('Short name').inputValue(), 'Weak');
  // the session's model menu: the short name, the whole name beside it; the button shows the short name
  await go(back);
  await w.getByRole('button', { name: 'Model', exact: true }).click();
  const dlg = w.getByRole('dialog', { name: 'Choose the model' });
  const pr = dlg.locator('.pickrow[data-model="mock-coder-weak"]');
  await pr.waitFor();
  assert.match(await pr.locator('.mono').textContent(), /^Weakmock-coder-weak/);
  assert.equal(await pr.locator('.mono .muted').textContent(), 'mock-coder-weak');
  assert.equal(await dlg.locator('.pickrow[data-model="mock-coder-strong"] .mono .muted').count(), 0);
  await pr.click();
  await dlg.waitFor({ state: 'detached' });
  await w.getByRole('button', { name: 'Model', exact: true }).filter({ hasText: /^Weak$/ }).waitFor();
  await w.getByRole('button', { name: 'Model', exact: true }).click();
  await w.getByRole('dialog', { name: 'Choose the model' }).locator('.pickrow[data-model="auto"]').click();
  // taken away again: the plain name everywhere, config.json back to the names
  await go('#/settings/models');
  await w.locator('.modelnames .r').nth(1).getByLabel('Short name').fill('');
  await leave();
  await stored('config.json', (c) => c.models, ['mock-coder-strong', 'mock-coder-weak']);
  await w.waitForFunction(() => document.querySelector('.side .status .model[data-usage="mock-coder-weak"] .mname')?.textContent === 'mock-coder-weak');
  await go(back);
  await w.getByRole('button', { name: 'Model', exact: true }).waitFor();
});

test('a session chooses its model; the picker shows the usage and the performance', async () => {
  await w.getByRole('button', { name: 'Model', exact: true }).click();
  const dlg = w.getByRole('dialog', { name: 'Choose the model' });
  await dlg.locator('.pickrow[data-model="mock-coder-weak"]').waitFor();
  assert.equal(await dlg.locator('.pickrow').count(), 3, 'Auto and the two models');
  assert.match(await dlg.locator('.pickrow[data-model="mock-coder-strong"]').textContent(), /primary.*\/\d.*tok\/s.*native.*K/);
  await shot('09b-model-picker');
  await dlg.locator('.pickrow[data-model="mock-coder-weak"]').click();
  await toast(/From the next task on: mock-coder-weak/);
  await dlg.waitFor({ state: 'detached' });
  await w.getByRole('button', { name: 'Model', exact: true }).filter({ hasText: /^mock-coder-weak$/ }).waitFor();
  await w.getByRole('button', { name: 'Model', exact: true }).click();
  await w.getByRole('dialog', { name: 'Choose the model' }).locator('.pickrow[data-model="auto"]').click();
  await w.getByRole('button', { name: 'Model', exact: true }).filter({ hasText: /^Auto( · .+)?$/ }).waitFor();
  // a new session (the project's +) takes the choice with it
  await newSessionIn(project);
  await w.getByRole('button', { name: 'Model', exact: true }).click();
  await w.getByRole('dialog', { name: 'Choose the model' }).locator('.pickrow[data-model="mock-coder-weak"]').click();
  await w.getByLabel('Message').fill('Which file has clamp?');
  await w.getByRole('button', { name: 'Send' }).click();
  // the weak model calls no tools: an agent cannot work with it – said in the turn, and the strong one answers
  await w.locator('.answer', { hasText: 'answered by mock-coder-strong' }).waitFor({ timeout: 60_000 });
  const turn = w.locator('.turn').last();
  // the answer can show while the turn still runs (its steps open): open them once it is done, or the click closes them
  await turn.locator('.fstage.st-done .sth[aria-expanded="false"]').click();
  await turn.locator('.fstep', { hasText: /^Mock-coder-weak \(your choice\) cannot work with an agent – it does not call tools natively; mock-coder-strong works on it$/ }).waitFor();
  await w.getByRole('button', { name: 'Model', exact: true }).filter({ hasText: /^mock-coder-weak$/ }).waitFor();
  // a question: its answer, and nothing changed
  assert.equal(await w.locator('.turn').last().locator('.result').count(), 0);
});

test('a session chooses its agent; the box\'s frame when it is focused; the rail\'s rows on hover', async () => {
  const sid = () => decodeURIComponent(location.hash.split('/').pop());
  const agentSel = w.getByLabel('Agent', { exact: true });
  await agentSel.locator('option').nth(1).waitFor({ state: 'attached' });
  assert.deepEqual(await agentSel.locator('option').allTextContents(), ['Agent: OpenCode', 'Agent: Qwen Code', 'Agent: Claude Code']);
  assert.equal(await agentSel.inputValue(), 'opencode', 'Settings › Agents › Sessions');
  // the box focused: one thin line in the accent, no wide ring around it
  await w.getByLabel('Message').focus();
  // the frame eases in: read it when it has
  await w.locator('.composer').evaluate((e) => Promise.all(e.getAnimations().map((x) => x.finished)));
  const frame = await w.locator('.composer').evaluate((e) => window.getComputedStyle(e).boxShadow);
  // the shadows without their colours (the work area may be zoomed: sizes are compared, not written out)
  const shadows = frame.replace(/\([^)]*\)/g, '').split(',').map((x) => ({ inset: /inset/.test(x), px: (x.match(/-?[\d.]+px/g) ?? []).map(parseFloat) }));
  assert.ok(shadows.some((x) => x.inset), frame);
  // a ring is a shadow with no offset and no blur that spreads outwards: none
  assert.deepEqual(shadows.filter((x) => !x.inset && x.px[0] === 0 && x.px[1] === 0 && x.px[2] === 0 && x.px[3] > 0), [], frame);
  // the window at its smallest, both bars open: the composer's line does not wrap – the send button stays beside the box, inside it (was: it went to a line of its own)
  const minWidth = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getMinimumSize()[0]);
  try {
    await w.setViewportSize({ width: minWidth, height: 720 });
    if (await w.getByRole('button', { name: 'Show the details' }).count()) await w.getByRole('button', { name: 'Show the details' }).click();
    if (await w.getByRole('button', { name: 'Show the sidebar' }).count()) await w.getByRole('button', { name: 'Show the sidebar' }).click();
    await w.waitForTimeout(200);
    const fit = await w.locator('.composer').evaluate((c) => {
      const r = (e) => e.getBoundingClientRect();
      const row = c.querySelector('.row');
      const kids = [...row.children].filter((e) => r(e).width > 0);
      const send = r(c.querySelector('button.send'));
      return { tops: [...new Set(kids.map((e) => Math.round(r(e).top + r(e).height / 2)))], sendRight: send.right, boxRight: r(c).right, details: !!document.querySelector('aside.details') && r(document.querySelector('aside.details')).width > 0 };
    });
    assert.ok(fit.tops.every((t) => Math.abs(t - fit.tops[0]) <= 2), `one line: ${JSON.stringify(fit)}`);
    assert.ok(fit.sendRight <= fit.boxRight, `the send button inside the box: ${JSON.stringify(fit)}`);
  } finally {
    await w.setViewportSize({ width: 1440, height: 900 });
  }
  // a session's agent changes from the next task on, and is kept
  const id = await w.evaluate(sid);
  await agentSel.selectOption('qwen');
  await toast(/From the next task on: Qwen Code\./);
  assert.equal((await w.evaluate((x) => window.kurultay.call('sessions.get', { id: x }), id)).value.agent.id, 'qwen');
  await agentSel.selectOption('opencode');
  await toast(/From the next task on: OpenCode\./);
  // a new session starts with the agent picked in its box
  await newSessionIn(project);
  await w.getByLabel('Agent', { exact: true }).locator('option').nth(1).waitFor({ state: 'attached' });
  await w.getByLabel('Agent', { exact: true }).selectOption('qwen');
  await w.getByLabel('Message').fill('Where is clamp?');
  await w.getByRole('button', { name: 'Send' }).click();
  await w.waitForFunction(() => location.hash.startsWith('#/s/'));
  const fresh = await w.evaluate(sid);
  await w.waitForFunction(async (x) => !(await window.kurultay.call('sessions.get', { id: x })).value.running, fresh, { timeout: 60_000 });
  const got = (await w.evaluate((x) => window.kurultay.call('sessions.get', { id: x }), fresh)).value;
  assert.equal(got.agent.id, 'qwen');
  assert.equal(await w.getByLabel('Agent', { exact: true }).inputValue(), 'qwen');
  // the rail: rows with room between them; on hover the delete button covers none of a row's words
  await go('#/new');
  const rows = w.locator('.side .wk.sess');
  await rows.nth(1).waitFor();
  const boxes = await rows.evaluateAll((els) => els.filter((e) => e.offsetParent).map((e) => e.getBoundingClientRect()).map((r) => [r.top, r.bottom]));
  for (let i = 1; i < boxes.length; i++) assert.ok(boxes[i][0] >= boxes[i - 1][1] + 1, `row ${i} touches the one above: ${JSON.stringify(boxes)}`);
  const row = rows.first();
  await row.hover();
  await row.locator('.del').waitFor({ state: 'visible' });
  const clash = await row.evaluate((e) => {
    const del = e.querySelector('.del').getBoundingClientRect();
    const hit = (r) => r.width > 0 && r.left < del.right && r.right > del.left && r.top < del.bottom && r.bottom > del.top;
    return [...e.querySelectorAll('.wt, .wr, .ww, .wtag')].filter((x) => window.getComputedStyle(x).visibility !== 'hidden' && hit(x.getBoundingClientRect())).map((x) => `${x.className}: ${x.textContent}`);
  });
  assert.deepEqual(clash, [], 'words under the delete button');
  // (read in the page: the rail is drawn again now and then – a node read after it was replaced has no style)
  const timeShown = await w.waitForFunction(() => {
    const e = document.querySelector('.side .wk.sess .wr');
    return e?.isConnected && window.getComputedStyle(e).visibility === 'visible';
  }, undefined, { timeout: 5_000 }).then(() => 'visible', async () => w.evaluate(() => { const e = document.querySelector('.side .wk.sess .wr'); return e ? window.getComputedStyle(e).visibility : 'no time'; }));
  assert.equal(timeShown, 'visible', 'the time stays');
  await shot('09c-rail-hover');
});

test('a new session from the sidebar, stopped while it works', async () => {
  await newSessionIn(project);
  await w.getByText('What should Kurultay do?').waitFor();
  let release;
  stopHeld = new Promise((r) => (release = r));
  try {
    await w.getByLabel('Message').fill('Implement clamp, then stop');
    await w.getByRole('button', { name: 'Send' }).click();
    // while it works: what it does now, how long the turn takes and Stop beside it
    const activity = w.getByRole('status', { name: 'What the agent does now' });
    await activity.waitFor({ timeout: 60_000 });
    // in the head of the steps' box, at its right – nothing of it under the answer; what it does now is the box's last
    // step (said to a screen reader only, not again beside Stop); the box's own time is not shown twice
    const where = await w.evaluate(() => {
      const a = document.querySelector('.activity');
      const box = a.closest('.flow')?.getBoundingClientRect();
      const r = a.getBoundingClientRect();
      const head = a.closest('.flow')?.querySelector('.fstage .sth')?.getBoundingClientRect();
      const txt = a.querySelector('.txt');
      return { inBox: !!box, right: box ? box.right - r.right >= 8 && box.right - r.right <= 14 : false, sameRow: head ? Math.abs((r.top + r.height / 2) - (head.top + head.height / 2)) <= 3 : false, said: txt.classList.contains('sr'), below: document.querySelectorAll('.turn > .activity').length, times: [...a.closest('.flow').querySelectorAll('.fstage.st-running .sth .tm')].filter((x) => x.offsetParent).length };
    });
    assert.deepEqual(where, { inBox: true, right: true, sameRow: true, said: true, below: 0, times: 0 });
    await activity.locator('[data-turn-time]', { hasText: /^\d+s$/ }).waitFor();
    const t1 = await activity.locator('[data-turn-time]').textContent();
    await w.waitForFunction((t) => document.querySelector('.activity [data-turn-time]')?.textContent !== t, t1, { timeout: 5_000 });
    // the models' list open while a model works: the rail is drawn again and again (the usage, the time) – Models'
    // key under the pointer is never taken out and put back (it lost its hover and flickered in that rhythm)
    if ((await w.locator('.side .status button.minfo').getAttribute('aria-expanded')) !== 'true') await w.locator('.side .status button.minfo').click();
    await w.locator('.side .status .minfolist .model').first().waitFor();
    await w.locator('.side .status button.minfo').hover();
    await w.evaluate(() => {
      const key = document.querySelector('.side .status button.minfo');
      Object.assign(window, { __key: key, __keyOut: 0, __asked: window.kurultayCalls['status.get'] });
      new window.MutationObserver((ms) => {
        for (const m of ms) {
          if ([...m.removedNodes].some((n) => n === key || n.contains?.(key))) window.__keyOut++;
        }
      }).observe(document.querySelector('.side'), { childList: true, subtree: true });
    });
    await w.waitForFunction(() => window.kurultayCalls['status.get'] - window.__asked > 3, null, { timeout: 30_000 });
    const kept = await w.evaluate(() => ({ out: window.__keyOut, same: window.__key === document.querySelector('.side .status button.minfo'), hover: window.__key.matches(':hover') }));
    assert.deepEqual(kept, { out: 0, same: true, hover: true }, 'Models\' key stays put under the pointer');
    await activity.getByRole('button', { name: 'Stop' }).click();
    await activity.waitFor({ state: 'detached', timeout: 60_000 });
    assert.equal(await w.locator('.sessionhead .pill').count(), 0);
    assert.equal(await activity.count(), 0, 'nothing works any more');
  } finally {
    stopHeld = undefined;
    release();
  }
  // the sessions of the project in the sidebar; one opens again
  await w.locator('.side .sess').nth(1).waitFor();
  await w.locator('.side .sess', { has: w.locator('a[title="Implement clamp in src/mathutil.js"]') }).click();
  await w.locator('.turn').nth(2).waitFor();
  assert.equal(await w.locator('.sessionhead h1').textContent(), 'Implement clamp in src/mathutil.js');
});

test('Jira Issues: list, filters, no watch, run an issue to the merge request', async () => {
  await w.getByRole('link', { name: 'Jira', exact: true }).click();
  await w.getByRole('heading', { name: 'Jira', exact: true }).waitFor();
  await w.locator('.table .tr', { hasText: 'ABC-7' }).waitFor({ timeout: 30_000 });
  // the app does not look at Jira by itself: no Watch on the page
  assert.equal(await w.getByText(/^Watch every/).count(), 0);
  assert.equal(await w.locator('main .pagehead input.switch').count(), 0);
  assert.match(await w.locator('main .page > p.muted').last().textContent(), /Kurultay does not look at Jira by itself: what you Run or put in the queue is worked on/);
  assert.match(await w.getByRole('tab', { name: /^All/ }).textContent(), /All 2/);
  // one button, Refresh: on the row of the filters, at its right – none in the head. Issues are handed over one by one
  assert.equal(await w.getByRole('button', { name: /all waiting/ }).count(), 0);
  const jiraRow = () => w.evaluate(() => {
    const box = (e) => { const b = e.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom), left: Math.round(b.left), right: Math.round(b.right) }; };
    const page = document.querySelector('.screen .page');
    const pad = parseFloat(window.getComputedStyle(page).paddingRight) || 0;
    const buttons = [...document.querySelectorAll('.screen .filteracts button')];
    return { right: Math.round(page.getBoundingClientRect().right - pad), head: document.querySelectorAll('.screen .pagehead button').length, names: buttons.map((b) => b.textContent.trim()), refresh: box(buttons[0]), tabs: [...document.querySelectorAll('.screen [role=tablist] [role=tab]')].map(box) };
  });
  for (const [width, oneRow] of [[2200, true], [1000, false]]) {
    await w.setViewportSize({ width, height: 900 });
    await w.waitForFunction((wd) => window.innerWidth === wd, width);
    const r = await jiraRow();
    assert.equal(r.head, 0, 'no button in the head');
    assert.deepEqual(r.names, ['Refresh']);
    const refreshB = r.refresh;
    assert.ok(Math.abs(r.right - refreshB.right) <= 2, `at the right edge (${refreshB.right} vs ${r.right})`);
    const last = r.tabs.at(-1);
    if (oneRow) {
      // on the line of the filters (Failed the last of them), after them
      assert.ok(refreshB.top < last.bottom && last.top < refreshB.bottom, `on the row of the filters: ${JSON.stringify({ last, refresh: refreshB })}`);
      assert.ok(last.right < refreshB.left, 'after the filters');
    } else assert.ok(refreshB.top >= last.top, `a narrow window: under the filters or beside them, still at the right (${JSON.stringify({ last, refresh: refreshB })})`);
  }
  await w.setViewportSize({ width: 1440, height: 900 });
  // assigned to you, not handed over yet: a tab of their own; none waits for Kurultay
  await w.getByRole('tab', { name: /^Assigned/ }).click();
  assert.equal(await w.locator('.table .tr:not(.th)').count(), 2);
  assert.match(await w.locator('.table .tr', { hasText: 'ABC-7' }).textContent(), /assigned to you – Run hands it to Kurultay and asks where the work is done/);
  await w.getByRole('tab', { name: /^Waiting/ }).click();
  await w.getByText('No issue is waiting.').waitFor();
  await w.getByRole('tab', { name: /^Failed/ }).click();
  await w.getByText('No issue is failed.').waitFor();
  await w.getByRole('tab', { name: /^All/ }).click();
  await shot('10-jira-list');
  // the sidebar's refresh button reads Jira again
  await w.getByRole('button', { name: 'Refresh Jira issues' }).click();
  await w.locator('.side .item', { hasText: 'ABC-9' }).waitFor();
  // run one issue from its row: Run's window asks where the work is done (nothing was chosen before: Git, the first repository and
  // its default branch – what the description says of them is not read), then its own screen
  await w.locator('.table .tr', { hasText: 'ABC-7' }).getByRole('button', { name: 'Run' }).click();
  const runDlg = w.getByRole('dialog', { name: 'Run ABC-7' });
  await runDlg.waitFor();
  assert.equal(await runDlg.locator('[data-where="git"]').getAttribute('aria-pressed'), 'true');
  await runDlg.getByLabel('Branch', { exact: true }).locator('option', { hasText: 'main (default)' }).waitFor({ state: 'attached' });
  assert.equal(await runDlg.getByLabel('Repository', { exact: true }).inputValue(), pathToFileURL(bare).href);
  assert.equal(await runDlg.getByLabel('Branch', { exact: true }).inputValue(), 'main');
  assert.equal(await runDlg.locator('[data-mode="auto"]').getAttribute('aria-pressed'), 'true');
  await runDlg.locator('[data-run]').click();
  await runDlg.waitFor({ state: 'detached' });
  await w.locator('.issuehead h1').waitFor();
  // the list is in the sidebar beside it: no link back to it in the head
  assert.equal(await w.locator('.issuehead a').count(), 0, 'no "← Jira"');
  await issueIn('ABC-7', ['mr']);
  // the head: no state, no mode – the mode is on the Session tab
  assert.equal(await w.locator('.issuehead .pill').count(), 0);
  assert.equal(await w.locator('.issuehead [data-mode-chip]').count(), 0);
  await sideTab('Session');
  await w.locator('main aside.details [data-issue-part="mode"] [data-mode-chip="auto"]').waitFor();
  // Auto: the work is a conversation as in a project – the issue, the agent's steps and answer, what it changed; nothing to write but notes
  const conv = w.locator('.issuemid .conv');
  await conv.locator('.turn').first().waitFor();
  assert.match(await conv.locator('.turn .bubble').first().textContent(), /ABC-7/);
  await w.waitForFunction(() => /mathutil\.js/.test(document.querySelector('.issuemid .conv .turn')?.textContent ?? ''), undefined, { timeout: 30_000 });
  assert.equal(await w.locator('.issuemid').getByRole('tab').count(), 0, 'no tabs: the conversation only');
  assert.equal(await w.getByLabel('Message').count(), 0, 'nothing to write to an Auto agent');
  assert.equal(await w.locator('.goalbox').isVisible(), true, 'the note box under it');
  assert.equal(await conv.getByRole('button', { name: 'Discard' }).count(), 0, 'its changes are the merge request\'s');
  // Kurultay's own steps (fetch, work tree, merge request): not on the screen – not above the conversation, not on the
  // Git tab; their whole log opens from the Session tab
  assert.equal(await w.locator('.issuemid .issuegit').count(), 0, 'not above the conversation');
  assert.equal(await w.locator('.issuemid .worklog').count(), 0);
  await sideTab('Git');
  assert.equal(await w.locator('main aside.details .issuegit, main aside.details [data-issue-part="steps"]').count(), 0, 'not on the Git tab');
  assert.doesNotMatch(await w.locator('main aside.details').textContent(), /Prepare|Deliver|KURULTAY'S STEPS/i);
  // the branch goes to the one chosen
  await sideTab('Session');
  assert.match(await w.locator('aside.details').textContent(), /Branch.*→ main/s);
  // the repository by its name, the merge request by its number – not their addresses; the mode once
  const kv = Object.fromEntries(await w.locator('[data-issue-part="details"] .kv').evaluateAll((rows) => rows.map((r) => [r.children[0].textContent, r.children[1].textContent])));
  assert.equal(kv.Project, 'app');
  assert.equal(kv['Merge req.'], '!7');
  assert.equal(kv.Mode, undefined, 'the mode is on top of the tab – not twice');
  assert.equal(await w.locator('main aside.details [data-issue-part="mode"]').count(), 1);
  assert.doesNotMatch(await w.locator('.side').textContent(), /\/\/\/tmp/, 'no address in the side bar');
  // the full log, stage by stage, and its folding
  await w.locator('[data-issue-part="kurultay-log"]').getByRole('button', { name: 'Open' }).click();
  const full = w.getByRole('dialog', { name: 'Full log' });
  // one row on top: its name, follow, fold, copy and × – no line under it
  assert.deepEqual(await full.locator('header').evaluate((hd) => [hd.querySelectorAll('button').length, window.getComputedStyle(hd).borderBottomWidth, hd.querySelector('[aria-label="Close"]')?.textContent.trim()]), [3, '0px', ''], 'Collapse all, Copy log and × (Follow the end: its box)');
  const row = await full.locator('header').evaluate((hd) => [...hd.querySelectorAll('button, label')].map((b) => Math.round(b.getBoundingClientRect().top + b.getBoundingClientRect().height / 2)));
  assert.ok(Math.max(...row) - Math.min(...row) <= 2, `one row: ${row}`);
  const stages = await full.locator('header .bar .prog').allTextContents();
  assert.deepEqual(stages.map((s) => s.replace(/ – .*/, '')), ['✓Prepare', '✓Deliver']);
  await full.locator('.worklog .ln', { hasText: 'https://gitlab.local/team/app/-/merge_requests/7' }).waitFor();
  const prep = full.locator('.worklog .stage[data-stage="prepare"]');
  assert.ok((await prep.locator('.step').count()) > 0);
  await prep.getByRole('button', { expanded: true }).click();
  await full.locator('.worklog .stage.folded[data-stage="prepare"]').waitFor();
  assert.equal(await prep.locator('.step').count(), 0);
  await prep.getByRole('button', { expanded: false }).click();
  await prep.locator('.step').first().waitFor();
  await full.getByRole('button', { name: 'Collapse all' }).click();
  assert.equal(await full.locator('.worklog .stage:not(.folded)').count(), 0);
  await full.getByRole('button', { name: 'Expand all' }).click();
  assert.equal(await full.locator('.worklog .stage.folded').count(), 0);
  await full.getByRole('button', { name: 'Close' }).click();
  assert.match(await w.locator('aside.details').textContent(), /DESCRIPTION.*@kurultay/s);
  assert.match(await w.locator('.mention').textContent(), /^@kurultay\{repo:file:.*,target_branch:main\}$/);
  // Jira's {code:javascript} block in the description is coloured
  assert.deepEqual(await w.locator('.desc .cb[data-lang="js"] .tk-n').allTextContents(), ['5', '0', '10', '5']);
  assert.ok(fake.comments.some((c) => /merge request/.test(c)));
  await shot('11-jira-issue');
  await designCheck('a Jira issue');
  // no button above the middle: the issue's are on the Session tab (Run …, Open in Jira) and the Git tab (the work)
  assert.equal(await w.locator('.issuehead button:not(.rtoggle)').count(), 0, 'nothing but the bar\'s toggle in the head');
  const sess = w.locator('main aside.details [data-issue-part="actions"]');
  await sess.getByRole('button', { name: 'Open in Jira' }).click();
  await sess.getByRole('button', { name: 'Open MR' }).click();
  const opened = await app.evaluate(() => globalThis.__kurultayOpened);
  assert.ok(opened.some((u) => /\/browse\/ABC-7$/.test(u)), JSON.stringify(opened));
  assert.equal(opened.filter((u) => u === 'https://gitlab.local/team/app/-/merge_requests/7').length, 1, JSON.stringify(opened));
  await go('#/jira/ABC-9');
  // beside Run: the agent of this run, the one of the settings by default
  const jiraPick = w.getByLabel('Agent for this issue', { exact: true });
  await jiraPick.locator('option').nth(1).waitFor({ state: 'attached' });
  assert.equal(await jiraPick.inputValue(), 'opencode');
  await go('#/jira');
  await w.locator('.table .tr', { hasText: 'ABC-7' }).getByText('Merge request').waitFor();
  await w.locator('.side .item', { hasText: 'ABC-7' }).locator('.smark.done').waitFor();
  assert.equal(await w.locator('.side .item', { hasText: 'ABC-9' }).locator('.smark.waiting').count(), 1);
  await w.getByRole('tab', { name: /^Merge request/ }).click();
  // the list is drawn again with the filter: wait for it, not for the next frame
  await w.waitForFunction(() => document.querySelectorAll('.table .tr:not(.th)').length === 1);
  await w.getByRole('tab', { name: /^All/ }).click();
  // its merge request merged (the state as the look leaves it): Merged – a filter of its own, done in the side bar, the
  // reason in the row; Open MR still opens it (once)
  const stFile = join(home, 'jira-state.json');
  const savedState = readFileSync(stFile, 'utf8');
  const st7 = JSON.parse(savedState);
  st7.issues['ABC-7'] = { ...st7.issues['ABC-7'], status: 'merged', merged: { at: new Date().toISOString() } };
  writeFileSync(stFile, JSON.stringify(st7));
  await w.getByRole('button', { name: 'Refresh', exact: true }).click();
  const row7 = w.locator('.table .tr', { hasText: 'ABC-7' });
  await row7.getByText('Merged', { exact: true }).waitFor();
  assert.match(await row7.textContent(), /merged – its work tree was removed/);
  await w.locator('.side .item', { hasText: 'ABC-7' }).locator('.smark.done').waitFor();
  assert.match(await w.locator('.side .item', { hasText: 'ABC-7' }).textContent(), /merged/);
  assert.match(await w.getByRole('tab', { name: /^Merged/ }).textContent(), /Merged\s*1/);
  assert.match(await w.getByRole('tab', { name: /^Merge request/ }).textContent(), /Merge request\s*0/);
  await w.getByRole('tab', { name: /^Merged/ }).click();
  await w.waitForFunction(() => document.querySelectorAll('.table .tr:not(.th)').length === 1 && document.querySelector('.table .tr:not(.th)').textContent.includes('ABC-7'));
  await w.getByRole('tab', { name: /^All/ }).click();
  assert.equal(await row7.getByRole('button', { name: 'Open MR' }).count(), 1, 'one Open MR');
  const before7 = (await app.evaluate(() => globalThis.__kurultayOpened)).length;
  await row7.getByRole('button', { name: 'Open MR' }).click();
  let opened7 = [];
  for (let i = 0; i < 100 && !opened7.length; i++) {
    opened7 = (await app.evaluate(() => globalThis.__kurultayOpened)).slice(before7);
    if (!opened7.length) await new Promise((r) => setTimeout(r, 50));
  }
  assert.deepEqual(opened7, ['https://gitlab.local/team/app/-/merge_requests/7']);
  writeFileSync(stFile, savedState);
  await w.getByRole('button', { name: 'Refresh', exact: true }).click();
  await row7.getByText('Merge request', { exact: true }).waitFor();
  // nothing takes an issue that was never handed over: ABC-9 is still assigned; Run hands it over, and it can be stopped while it runs
  const row9 = w.locator('.table .tr', { hasText: 'ABC-9' });
  assert.equal((await w.evaluate(() => window.kurultay.call('jira.list'))).value.issues.find((i) => i.key === 'ABC-9').state, 'assigned');
  await row9.getByRole('button', { name: 'Run' }).click();
  // the window starts from the place of the issue handed over before it
  const dlg9 = w.getByRole('dialog', { name: 'Run ABC-9' });
  await dlg9.getByLabel('Branch', { exact: true }).locator('option', { hasText: 'main (default)' }).waitFor({ state: 'attached' });
  await dlg9.locator('[data-run]').click();
  // Run opens the issue's screen: back to the list once it is there (the list is in the sidebar too)
  await w.waitForFunction(() => location.hash === '#/jira/ABC-9');
  await go('#/jira');
  await row9.getByRole('button', { name: 'Pause' }).waitFor({ timeout: 60_000 });
  // while it runs: an orange mark, and its model is kept for it – no session may choose it
  assert.equal(await row9.locator('.smark.running').count(), 1);
  await w.locator('.side .status .model[data-usage="mock-coder-strong"] .jtag', { hasText: 'ABC-9' }).waitFor();
  const reserved = await w.evaluate(() => window.kurultay.call('models.list'));
  assert.equal(reserved.value.models.find((m) => m.name === 'mock-coder-strong').jira, 'ABC-9');
  await row9.getByRole('button', { name: 'Pause' }).click();
  await row9.getByRole('button', { name: /Resume|Retry|Run|Open MR/ }).waitFor({ timeout: 60_000 });
  // the issue changes: it waits again, and Run does it – its window shows the place it has
  fake.issues[1].fields.description += '\nAnd one more thing.';
  await w.getByRole('button', { name: 'Refresh', exact: true }).click();
  await row9.getByRole('button', { name: /Run|Resume/ }).waitFor({ timeout: 30_000 });
  await row9.getByRole('button', { name: /^(Run|Resume)$/ }).click();
  await dlg9.getByLabel('Branch', { exact: true }).locator('option', { hasText: 'main (default)' }).waitFor({ state: 'attached' });
  assert.equal(await dlg9.getByLabel('Repository', { exact: true }).inputValue(), pathToFileURL(bare).href);
  await dlg9.locator('[data-run]').click();
  await w.waitForFunction(() => location.hash === '#/jira/ABC-9');
  await go('#/jira');
  await row9.getByRole('button', { name: 'Pause' }).waitFor({ timeout: 60_000 });
  await row9.getByRole('button', { name: /Open MR|Resume|Retry|Run again/ }).waitFor({ timeout: 90_000 });
  // Clean: the local copy of ABC-7's repository goes, after asking
  await go('#/jira/ABC-7');
  await sideTab('Git');
  await w.locator('aside.details .gwork').getByRole('button', { name: 'Clean' }).click();
  const dlg = w.getByRole('alertdialog', { name: 'Clean ABC-7?' });
  assert.match(await dlg.textContent(), /the work tree of ABC-7.*Other issues still use this repository/s);
  // Cancel (or Esc) keeps everything
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await dlg.waitFor({ state: 'detached' });
  await w.getByRole('button', { name: 'Clean' }).click();
  await w.keyboard.press('Escape');
  await dlg.waitFor({ state: 'detached' });
  await w.getByRole('button', { name: 'Clean' }).click();
  await dlg.getByRole('button', { name: 'Delete' }).click();
  await toast(/Deleted: \d folders?\./);
  // it can be run again from the start
  await w.locator('main aside.details [data-issue-part="actions"]').getByRole('button', { name: 'Run' }).waitFor();
  assert.equal(existsSync(join(home, 'jira-work')) && readdirSync(join(home, 'jira-work')).some((f) => f.endsWith('.issues') && readdirSync(join(home, 'jira-work', f)).includes('ABC-7')), false);
  // ABC-9 still uses the repository: its clone and project folder stay
  const left = (await w.evaluate(() => window.kurultay.call('jira.issue', { key: 'ABC-7' }))).value.local;
  assert.ok(left && !left.tree && left.clone && left.project && left.shared === true, JSON.stringify(left));
  await shot('12-jira-after');
});

test('Run\'s window: Local or Git, Auto or Manual (each with its tooltip); Manual – the conversation in the middle, the agent asks the person, Create merge request', async (t) => {
  // whatever comes of it, the next tests start from no note and no issue at work
  t.after(() => w.evaluate(async () => {
    await window.kurultay.call('jira.stop', { key: 'ABC-11' });
    for (let i = 0; i < 100 && (await window.kurultay.call('jira.issue', { key: 'ABC-11' })).value.running; i++) await new Promise((r) => setTimeout(r, 100));
    for (const g of (await window.kurultay.call('goals.list', { key: 'ABC-11' })).value.goals) await window.kurultay.call('goals.remove', { id: g.id }).catch(() => undefined);
  }).catch(() => undefined));
  fake.issues.push({ key: 'ABC-11', fields: { summary: 'Manual issue', description: 'Write a helper.', status: { name: 'To Do' }, updated: '2026-12-15', project: { key: 'ABC' }, comment: { comments: [] } } });
  await go('#/jira');
  await w.getByRole('button', { name: 'Refresh', exact: true }).click();
  const row = w.locator('.table .tr', { hasText: 'ABC-11' });
  await row.waitFor({ timeout: 30_000 });
  assert.match(await row.textContent(), /assigned to you – Run hands it to Kurultay and asks where the work is done/);
  // its model, beside its Run and under the agent: Auto by default; what is chosen is kept – Run from the list takes it
  await go('#/jira/ABC-11');
  const issueModel = w.getByLabel('Model for this issue', { exact: true });
  await issueModel.locator('option').nth(2).waitFor({ state: 'attached' });
  assert.equal(await issueModel.inputValue(), '');
  assert.match((await issueModel.locator('option').allTextContents())[0], /^Auto model \(/);
  await issueModel.selectOption('mock-coder-strong');
  await w.waitForFunction(async () => (await window.kurultay.call('jira.issue', { key: 'ABC-11' })).value.model === 'mock-coder-strong');
  await go('#/jira');
  await go('#/jira/ABC-11');
  await issueModel.locator('option').nth(2).waitFor({ state: 'attached' });
  assert.equal(await issueModel.inputValue(), 'mock-coder-strong');
  await shot('13-jira-issue-model');
  await designCheck('an issue with its model');
  await go('#/jira');
  await row.getByRole('button', { name: 'Run' }).click();
  const dlg = w.getByRole('dialog', { name: 'Run ABC-11' });
  await dlg.waitFor();
  // where: Local or Git; how: Auto or Manual – each says what it means when hovered
  assert.deepEqual(await dlg.getByRole('group', { name: 'Where the work is done' }).getByRole('button').allTextContents(), ['Local', 'Git']);
  assert.deepEqual(await dlg.getByRole('group', { name: 'How' }).getByRole('button').allTextContents(), ['Auto', 'Manual']);
  assert.match(await dlg.locator('[data-mode="auto"]').getAttribute('title'), /^Auto: the agent does the issue by itself and opens the merge request\. It asks you nothing/);
  assert.match(await dlg.locator('[data-mode="manual"]').getAttribute('title'), /^Manual: you work on the issue with the agent in a conversation, as in a project\. It asks you before/);
  assert.match(await dlg.locator('[data-where="local"]').getAttribute('title'), /An open project on this computer/);
  // Local: the open projects; a folder that is not a git repository cannot be chosen
  await dlg.locator('[data-where="local"]').click();
  assert.equal(await dlg.locator('[data-where="local"]').getAttribute('aria-pressed'), 'true');
  await dlg.locator('[data-pane="local"]').getByLabel('Project', { exact: true }).waitFor();
  assert.match(await dlg.locator('[data-pane="local"]').textContent(), /in a work tree of this repository \(git worktree\), from .*, on a branch of its own – .* and its branch stay as they are, so you can go on working there/s);
  // in a work tree (the default) or in the project itself – each says what it means when hovered
  const placeSeg = dlg.getByRole('group', { name: 'Work tree or in the project' });
  assert.deepEqual(await placeSeg.getByRole('button').allTextContents(), ['Work tree', 'In project']);
  assert.equal(await dlg.locator('[data-place="tree"]').getAttribute('aria-pressed'), 'true');
  assert.match(await dlg.locator('[data-place="tree"]').getAttribute('title'), /^Work tree: Kurultay works in a copy of this repository of its own \(git worktree\), beside your folder\..*open the work tree in your IDE/s);
  assert.match(await dlg.locator('[data-place="project"]').getAttribute('title'), /^In project: Kurultay works in this folder itself – the project your IDE has open sees the work as it is done/);
  await dlg.locator('[data-place="project"]').click();
  assert.equal(await dlg.locator('[data-place="project"]').getAttribute('aria-pressed'), 'true');
  assert.match(await dlg.locator('[data-pane="local"]').textContent(), /The work is done in .* itself, on a branch of its own made from .* – your IDE sees it as it is done/s);
  await dlg.locator('[data-mode="manual"]').click();
  assert.match(await dlg.locator('[data-pane="local"]').textContent(), /itself, from .*: the first commit asks for its branch – your IDE sees it as it is done/s);
  await dlg.locator('[data-mode="auto"]').click();
  await dlg.locator('[data-place="tree"]').click();
  assert.match(await dlg.locator('[data-pane="local"]').textContent(), /in a work tree of this repository/);
  // Open project…: a folder not among the projects – its repository joins them (a folder in it stands for it); a
  // folder of no repository is refused, and says why
  const openBtn = dlg.locator('[data-open-project]');
  assert.equal(await openBtn.textContent(), 'Open project…');
  assert.match(await openBtn.getAttribute('title'), /joins your projects \(Projects\) as well\. The issue's work tree does not/);
  await pick(tmp('k-ui-plain-'));
  await openBtn.click();
  await dlg.getByRole('alert').filter({ hasText: /is not in a git repository – Local works on a branch of its own/ }).waitFor();
  const opened = tmp('k-ui-open-');
  git(opened, 'init', '-q', '-b', 'trunk');
  git(opened, '-c', 'user.name=x', '-c', 'user.email=x@x', 'commit', '-q', '--allow-empty', '-m', 'first');
  mkdirSync(join(opened, 'src'));
  await pick(join(opened, 'src'));
  await openBtn.click();
  await w.waitForFunction((p) => document.querySelector('.rundlg select[aria-label="Project"]')?.value === p, opened);
  assert.equal(await dlg.getByRole('alert').isVisible(), false, 'the earlier refusal is gone');
  assert.match(await dlg.locator('[data-pane="local"]').textContent(), /in a work tree of this repository \(git worktree\), from trunk.*It has no remote \(origin\)/s);
  assert.ok((await w.evaluate(() => window.kurultay.call('projects.list'))).value.some((p) => p.path === opened), 'it is among the projects');
  await shot('13-jira-run-window-local');
  // no label before Work tree / In project nor before Auto / Manual (the line under each says what it is): each starts
  // at the left, as wide as its buttons
  assert.equal(await dlg.locator('.runrow > span.muted').filter({ hasText: /^(In|How)$/ }).count(), 0);
  const lefts = await w.evaluate(() => {
    const box = (q) => document.querySelector(q).getBoundingClientRect();
    const pane = box('.rundlg [data-pane="local"]');
    const place = box('.rundlg [data-pane="local"] .seg');
    const how = box('.rundlg .seg[aria-label="How"]');
    return { place: Math.round(place.left - box('.rundlg [data-pane="local"] > label').left), how: Math.round(how.left - box('.rundlg textarea[aria-label="First note"]').left), narrow: place.width < pane.width / 2 && how.width < pane.width / 2 };
  });
  assert.deepEqual(lefts, { place: 0, how: 0, narrow: true });
  await w.evaluate((p) => window.kurultay.call('projects.remove', { path: p }), opened);
  // Git: the repositories of the server (looked for by a word), and the branches of the one chosen
  await dlg.locator('[data-where="git"]').click();
  const repoSel = dlg.getByLabel('Repository', { exact: true });
  await repoSel.locator('option', { hasText: 'team/app' }).waitFor({ state: 'attached' });
  assert.deepEqual(await repoSel.locator('option').allTextContents(), ['team/app', 'team/docs']);
  await dlg.getByLabel('Look for a repository').fill('docs');
  await w.waitForFunction(() => [...document.querySelectorAll('.rundlg select[aria-label="Repository"] option')].map((o) => o.textContent).join() === 'team/docs');
  await dlg.getByLabel('Look for a repository').fill('');
  await repoSel.locator('option', { hasText: 'team/app' }).waitFor({ state: 'attached' });
  await repoSel.selectOption(pathToFileURL(bare).href);
  await dlg.getByLabel('Branch', { exact: true }).locator('option', { hasText: 'main (default)' }).waitFor({ state: 'attached' });
  assert.match(await dlg.locator('[data-pane="git"]').textContent(), /a branch of its own from the branch chosen above, and the merge request to it\.$/, 'the line is under the branch');
  await dlg.locator('[data-mode="manual"]').click();
  assert.match(await dlg.locator('.askbody').textContent(), /Manual: you work on the issue with the agent/);
  // + under the note: a skill of the place chosen above (its project's, every project's), put in the note as $name; Esc
  // closes the menu, not the window
  const skillOf = (target, name) => w.evaluate(([t, n]) => window.kurultay.call('skills.save', { target: t, name: n, body: `---\nname: ${n}\ndescription: ${n}\n---\n# ${n}\n`, enabled: true, always: false, keywords: [], tag: 'general' }), [target, name]);
  const places = (await w.evaluate(() => window.kurultay.call('skills.all'))).value.targets;
  const serverPlace = places.find((t) => t.kind === 'jira' && /app/.test(t.id));
  assert.ok(serverPlace, `the repository is a place of skills: ${JSON.stringify(places)}`);
  for (const [t, n] of [[serverPlace.id, 'yy-of-app'], ['global', 'yy-of-all']]) assert.equal((await skillOf(t, n)).error, undefined);
  await dlg.getByLabel('First note').fill('Keep it short, with ');
  const skillMenu = await skillsOf(dlg);
  await w.keyboard.press('Escape');
  await skillMenu.waitFor({ state: 'detached' });
  await w.keyboard.press('Escape');
  await w.locator('.popmenu').waitFor({ state: 'detached' });
  assert.equal(await dlg.isVisible(), true, 'the window stays');
  await skillsOf(dlg);
  const general = skillMenu.getByRole('menuitem', { name: /^General/ });
  if (await general.count()) await general.click();
  await shot('13-note-skill');
  await w.getByRole('menuitem', { name: /^\$yy-of-app/ }).click();
  assert.equal(await w.locator('.popmenu').count(), 0);
  assert.equal(await dlg.getByLabel('First note').inputValue(), 'Keep it short, with $yy-of-app ');
  await shot('13-jira-run-window');
  await designCheck('Run\'s window');
  await dlg.locator('[data-run]').click();
  await dlg.waitFor({ state: 'detached' });
  // Manual: the conversation is the middle of the issue – the box to write in, not the note box; the mode on the Session
  // tab, the buttons of the work on the Git tab (the head has neither, nor a state)
  await w.locator('.issuemid .conv').waitFor();
  await sideTab('Session');
  await w.locator('main aside.details [data-issue-part="mode"] [data-mode-chip="manual"]').waitFor();
  assert.equal(await w.locator('.issuehead [data-mode-chip], .issuehead [data-finish], .issuehead .pill').count(), 0);
  assert.equal(await w.locator('.issuemid').getByRole('tab').count(), 0, 'no tabs: the conversation only');
  // it works on the model chosen beside the issue's Run
  await w.locator('.issuemid .modelbtn').filter({ hasText: /^mock-coder-strong$/ }).waitFor();
  assert.equal(await w.locator('.goalbox').isVisible(), false);
  // the box to write in (named "Your answer" once the agent asks – on a slow machine that may come first)
  await w.locator('.issuemid .conv textarea[aria-label="Message"], .issuemid .conv textarea[aria-label="Your answer"]').first().waitFor();
  const box = w.getByRole('group', { name: 'The agent asks' });
  await box.waitFor({ timeout: 60_000 });
  assert.match(await w.locator('.turn').first().textContent(), /ABC-11: Manual issue/);
  // the first note is the person's own, as they wrote it – what the agent is told about it is for the agent
  const bubble1 = await w.locator('.turn').first().locator('.bubble').innerText();
  assert.match(bubble1, /Your note: Keep it short, with \$yy-of-app/);
  assert.doesNotMatch(bubble1, /Note added by the user in Kurultay/);
  // nobody answers for the person: it waits for them
  await w.waitForTimeout(1200);
  assert.equal(await box.count(), 1);
  // while the agent works, the buttons of the work (the Git tab) wait for it (they say why)
  await sideTab('Git');
  const acts = () => w.evaluate(() => Object.fromEntries(['git.push', 'git.request'].map((k) => [k, document.querySelector(`main aside.details [data-git-act="${k}"]`)]).concat([['finish', document.querySelector('main aside.details [data-finish]')]]).map(([k, b]) => [k, b ? `${b.textContent.trim()}${b.disabled ? ' (off)' : ''}` : null])));
  await w.waitForFunction(() => document.querySelector('main aside.details [data-finish]')?.disabled === true, undefined, { timeout: 10_000 });
  assert.deepEqual(await acts(), { 'git.push': 'Push (off)', 'git.request': 'Create merge request (off)', finish: 'Finish (off)' });
  assert.match(await w.locator('[data-finish]').getAttribute('title'), /The agent is working/);
  await shot('14-jira-manual-asks');
  await box.getByRole('button', { name: 'Allow', exact: true }).click();
  await w.waitForFunction(async () => { const d = (await window.kurultay.call('jira.issue', { key: 'ABC-11' })).value; const s = (await window.kurultay.call('sessions.get', { id: d.session })).value; return !s.running && s.turns.length === 1; }, undefined, { polling: 100, timeout: 60_000 });
  // the person writes more
  await w.getByLabel('Message').fill('Add a line about it to README.md');
  await w.getByRole('button', { name: 'Send' }).click();
  await w.waitForFunction(async () => { const d = (await window.kurultay.call('jira.issue', { key: 'ABC-11' })).value; const s = (await window.kurultay.call('sessions.get', { id: d.session })).value; return !s.running && s.turns.length === 2; }, undefined, { polling: 100, timeout: 60_000 });
  // it has finished: Finish can be pressed; it is the person's turn (not "Running") – and Manual goes on in
  // its conversation: no Stop, Pause, Resume or Retry on top, no agent to pick for a next Run
  await w.waitForFunction(() => document.querySelector('[data-finish]')?.disabled === false, undefined, { timeout: 10_000 });
  await issueIn('ABC-11', ['yours'], 10_000);
  for (const name of ['Stop', 'Pause', 'Resume', 'Retry', 'Run', 'Run again']) assert.equal(await w.locator('.issuehead, main aside.details').getByRole('button', { name, exact: true }).count(), 0, name);
  // Clean is there, on the Git tab (it ends the Manual work first) once the issue's local copy is read
  await sideTab('Git');
  await w.locator('aside.details .gwork').getByRole('button', { name: 'Clean', exact: true }).waitFor({ timeout: 10_000 });
  // in the Jira list too
  assert.equal(await w.evaluate(async () => (await window.kurultay.call('jira.list', {})).value.issues.find((r) => r.key === 'ABC-11')?.conv), true);
  // beside the issue, Session and Git tabs as beside a project session: the issue's own parts are in the Session tab
  const card = w.locator('aside.details .scard');
  await sideTab('Session');
  await card.getByText('CHANGES').waitFor();
  for (const part of ['description', 'details']) await card.locator(`[data-issue-part="${part}"]`).waitFor();
  assert.equal(await card.locator('[data-issue-part]').evaluateAll((els) => els.every((e) => e.closest('.scard')?.querySelector('[role=tablist]'))), true, 'the issue parts are under the tabs');
  await w.waitForFunction(() => /README\.md/.test(document.querySelector('aside.details .scard')?.textContent ?? ''), undefined, { timeout: 10_000 });
  assert.equal(await card.getByText('DESCRIPTION', { exact: true }).count(), 1);
  await card.getByRole('tab', { name: 'Git' }).click();
  // the Git tab: the work tree's own panel, the same as beside a project session – without Kurultay's folder in it,
  // without Kurultay's own steps; under the buttons where the work is, Finish and Clean
  await card.locator('.gfile', { hasText: 'README.md' }).waitFor({ timeout: 20_000 });
  assert.equal(await card.locator('[data-issue-part]').count(), 0, 'the issue\'s parts are only in the Session tab');
  // no branch yet, nothing committed: Push and Create merge request are off, and why
  assert.match(await card.locator('.gbranchbtn').textContent(), /^No branch yet/);
  assert.equal((await card.locator('[data-goes]').textContent()).trim(), 'You choose it at the first commit');
  assert.deepEqual(await acts(), { 'git.push': 'Push (off)', 'git.request': 'Create merge request (off)', finish: 'Finish' });
  assert.equal((await card.locator('[data-flow-note]').textContent()).trim(), 'Commit first, then Push or Create merge request.');
  assert.doesNotMatch(await card.textContent(), /\.kurultay|Prepare/);
  // nothing above the middle but the bar's toggle
  assert.equal(await w.locator('.issuehead button:not(.rtoggle)').count(), 0);
  // where the work is: the work tree – opened in the file manager (an IDE opens it from there), its path copied, shown
  const wt = card.locator('.gwork [data-folder]');
  await wt.waitFor();
  const wtPath = await wt.getAttribute('data-folder');
  assert.equal(wtPath, (await w.evaluate(async () => { const d = (await window.kurultay.call('jira.issue', { key: 'ABC-11' })).value; return (await window.kurultay.call('sessions.get', { id: d.session })).value.project; })), 'the conversation\'s folder');
  assert.match(await wt.getByRole('button', { name: 'Work tree', exact: true }).getAttribute('title'), /open it in your IDE to build and try the work while it is done/);
  await wt.getByRole('button', { name: 'Work tree', exact: true }).click();
  for (let i = 0; i < 50 && !(await app.evaluate((_electron, p) => globalThis.__kurultayOpened.includes(`folder:${p}`), wtPath)); i++) await w.waitForTimeout(50);
  assert.ok(await app.evaluate((_electron, p) => globalThis.__kurultayOpened.includes(`folder:${p}`), wtPath));
  await wt.getByRole('button', { name: 'Copy the path of the work' }).click();
  await w.locator('.toast', { hasText: `Copied: ${wtPath}` }).waitFor();
  await wt.getByRole('button', { name: 'A command window in the work' }).click();
  for (let i = 0; i < 50 && !(await app.evaluate((_electron, p) => globalThis.__kurultayOpened.includes(`terminal:${p}`), wtPath)); i++) await w.waitForTimeout(50);
  assert.ok(await app.evaluate((_electron, p) => globalThis.__kurultayOpened.includes(`terminal:${p}`), wtPath));
  assert.ok((await wt.getByRole('button', { name: 'Work tree', exact: true }).getAttribute('title')).endsWith(`\n${wtPath}`), 'its path is in the tooltip');
  // Kurultay's own steps (fetch, work tree): nowhere on the screen
  assert.equal(await w.locator('.issuemid .issuegit, .issuemid .worklog, aside.details .issuegit').count(), 0);
  await card.getByRole('tab', { name: 'Session' }).click();
  await card.locator('[data-issue-part="description"]').waitFor();
  await sideTab('Git');
  assert.equal(await w.locator('.goalbox').isVisible(), false, 'no note box in Manual');
  // the buttons stay the same elements while the screen is read again (a button drawn anew under the pointer loses the click)
  const finishBtn = await w.locator('[data-finish]').elementHandle();
  await w.evaluate(async () => {
    const g = (await window.kurultay.call('goals.add', { key: 'ABC-7', text: 'a note that makes the screens read again' })).value.goals.find((x) => x.text === 'a note that makes the screens read again');
    await new Promise((r) => setTimeout(r, 800));
    await window.kurultay.call('goals.remove', { id: g.id });
  });
  await w.waitForTimeout(500);
  assert.equal(await finishBtn.evaluate((e) => e.isConnected), true, 'the panel is not drawn anew');
  // one of the two files committed in the Git panel: the first commit asks for the branch, the one Settings › Git gives chosen already
  git(wtPath, 'config', 'user.name', 't');
  git(wtPath, 'config', 'user.email', 't@t');
  await card.getByLabel('Stage src/helper.js').check();
  await card.getByLabel('Commit text').fill('feat: add the helper from the ui');
  await card.getByRole('button', { name: 'Commit 1 file' }).click();
  const onWhich = w.getByRole('alertdialog', { name: 'Commit 1 file: on which branch?' });
  await onWhich.waitFor();
  const branchIn = onWhich.getByLabel('Branch', { exact: true });
  assert.equal(await branchIn.inputValue(), 'kurultay/ABC-11');
  assert.match(await onWhich.textContent(), /A new branch.*Stay on main – no merge request, Push sends it straight there.*Asked once/s);
  await shot('15b-jira-commit-branch');
  await designCheck('the branch window');
  // a name git refuses is said in the window; Enter goes on
  await branchIn.fill('bad name');
  await branchIn.press('Enter');
  await onWhich.getByRole('alert').getByText(/git does not take the branch name "bad name"/).waitFor();
  await branchIn.fill('feature/ABC-11-ui');
  await branchIn.press('Enter');
  await w.getByRole('alertdialog').waitFor({ state: 'detached' });
  await card.locator('.gcommit', { hasText: 'feat: add the helper from the ui' }).waitFor({ timeout: 30_000 });
  assert.match(await card.locator('.gbranchbtn').textContent(), /^feature\/ABC-11-ui/);
  assert.equal((await card.locator('[data-goes]').textContent()).trim(), 'Goes into main · Change');
  assert.deepEqual(await acts(), { 'git.push': 'Push 1', 'git.request': 'Create merge request', finish: 'Finish' });
  await shot('15a-jira-committed');
  // Create merge request asks nothing more: the branch is known, only what is committed goes
  await card.getByRole('button', { name: 'Create merge request' }).click();
  // what the click said at once (a refusal is a toast that goes away)
  const said = await w.locator('.toast').last().textContent({ timeout: 5000 }).catch(() => '(no toast)');
  await issueIn('ABC-11', ['mr'], 120_000).catch(async (e) => {
    const sess = (await w.evaluate(async () => { const d = (await window.kurultay.call('jira.issue', { key: 'ABC-11' })).value; return (await window.kurultay.call('sessions.get', { id: d.session })).value; }));
    e.message += `\nthe click said: ${said}\nthe conversation: running ${sess.running}, ${sess.turns.length} turns: ${sess.turns.map((t) => `${t.text.slice(0, 60)} → ${t.result?.status ?? 'none'}`).join(' | ')}`;
    // what the issue came to instead, and what was said
    const d = (await w.evaluate(() => window.kurultay.call('jira.issue', { key: 'ABC-11' }))).value;
    const log = (d.log?.stages ?? []).flatMap((st) => st.lines.map((l) => `${l.what} ${l.logs.join(' ')}`)).join('\n');
    const jlog = existsSync(join(home, 'jira.log')) ? readFileSync(join(home, 'jira.log'), 'utf8').trim().split('\n').slice(-25).join('\n') : '(no jira.log)';
    let procs = '';
    try {
      procs = process.platform === 'win32' ? execFileSync('tasklist', ['/v', '/fo', 'csv'], { encoding: 'utf8' }).split('\n').filter((l) => /git|node|cmd/i.test(l)).slice(0, 25).join('\n') : execFileSync('ps', ['-eo', 'pid,etime,args'], { encoding: 'utf8' }).split('\n').filter((l) => /\bgit\b/.test(l)).join('\n');
    } catch {
      /* best effort */
    }
    throw new Error(`${e.message}\nrow: ${d.row.state} – ${d.row.detail}; manual ${d.manual}\ntoasts: ${(await w.locator('.toast').allTextContents()).join(' | ')}\n${log}\n--- jira.log\n${jlog}\n--- processes\n${procs}`);
  });
  assert.ok(fake.comments.some((c) => /merge_requests\/11/.test(c)), fake.comments.join('\n'));
  // only what was committed; the file left out stays changed in the work tree
  {
    const tree = (await w.evaluate(async () => { const d = (await window.kurultay.call('jira.issue', { key: 'ABC-11' })).value; return (await window.kurultay.call('sessions.get', { id: d.session })).value.project; }));
    assert.equal(execFileSync('git', ['-C', tree, 'log', '-1', '--format=%s', 'feature/ABC-11-ui'], { encoding: 'utf8' }).trim(), 'feat: add the helper from the ui');
    assert.deepEqual(execFileSync('git', ['-C', tree, 'show', '--name-only', '--format=', 'feature/ABC-11-ui'], { encoding: 'utf8' }).trim().split('\n'), ['src/helper.js']);
    assert.match(execFileSync('git', ['-C', tree, 'status', '--porcelain'], { encoding: 'utf8' }), /^(?: M|\?\?) README\.md$/m);
  }
  // the conversation stays with the issue, and so do Commit and Push: its merge request is there, Push updates it
  assert.equal(await w.getByLabel('Message').isVisible(), true);
  await w.waitForFunction(() => document.querySelector('[data-goes]')?.textContent.trim() === '!11 into main', undefined, { timeout: 20_000 });
  assert.deepEqual(await acts(), { 'git.push': 'Push (off)', 'git.request': 'Create merge request (off)', finish: null });
  assert.equal((await card.locator('[data-flow-note]').textContent()).trim(), 'Already has a merge request: Push updates it.');
  for (const name of ['Stop', 'Pause', 'Retry', 'Run', 'Run again']) assert.equal(await w.locator('.issuehead, main aside.details').getByRole('button', { name, exact: true }).count(), 0, name);
  await shot('15-jira-manual-done');
  // Force push is in the branch's menu, also when the work tree let go of the branch (it could be checked out elsewhere)
  const menu = w.getByRole('menu', { name: 'Branch' });
  await card.locator('.gbranchbtn').click();
  assert.equal(await menu.getByRole('menuitem', { name: 'Force push …' }).getAttribute('aria-disabled'), null);
  await menu.getByRole('menuitemradio', { name: 'feature/ABC-11-ui' }).waitFor();
  await shot('15g-jira-branch-menu');
  await w.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  // the other file with no Run before it: Commit asks nothing, Push updates the merge request
  await card.getByLabel('Stage README.md').check();
  await card.getByLabel('Commit text').fill('docs: a line about it');
  await card.getByRole('button', { name: 'Commit 1 file' }).click();
  await w.waitForFunction(() => document.querySelector('[data-git-act="git.push"]')?.textContent.trim() === 'Push 1', undefined, { timeout: 20_000 });
  assert.equal(await w.getByRole('alertdialog').count(), 0);
  await card.locator('[data-git-act="git.push"]').click();
  await w.waitForFunction(() => document.querySelector('[data-git-act="git.push"]')?.textContent.trim() === 'Push' && document.querySelector('[data-git-act="git.push"]').disabled, undefined, { timeout: 30_000 });
  assert.match(git(bare, 'log', '-1', '--format=%s', 'feature/ABC-11-ui').trim(), /^docs: a line about it/);
  // writing in the conversation is how it goes on: the work is made ready again, and Finish is back
  await w.getByLabel('Message').fill('One more thing for the helper');
  await w.getByRole('button', { name: 'Send' }).click();
  await w.locator('[data-finish]').waitFor({ timeout: 60_000 });
  await w.waitForFunction(async () => { const d = (await window.kurultay.call('jira.issue', { key: 'ABC-11' })).value; const s = (await window.kurultay.call('sessions.get', { id: d.session })).value; return !s.running && s.turns.at(-1).text === 'One more thing for the helper'; }, undefined, { polling: 100, timeout: 60_000 });
  for (const name of ['Stop', 'Pause', 'Retry']) assert.equal(await w.locator('.issuehead, main aside.details').getByRole('button', { name, exact: true }).count(), 0, name);
  await w.evaluate(() => window.kurultay.call('jira.stop', { key: 'ABC-11' }));
});

test('a commit the agent or a terminal made in a work tree: Push asks on which branch, once – straight to the branch it was made from; Change; Finish closes the work', async (t) => {
  t.after(() => w.evaluate(() => window.kurultay.call('jira.stop', { key: 'ABC-12' })).catch(() => undefined));
  // a long name, as real ones are: it must not squeeze the choice beside it
  const target = 'team/bugfix/ABC-12-fix-the-table-height-when-a-new-line-is-used-in-a-cell';
  git(bare, 'branch', target, 'main');
  const start = git(bare, 'rev-parse', target).trim();
  fake.issues.push({ key: 'ABC-12', fields: { summary: 'Direct issue', description: 'Write src/direct.js.', status: { name: 'To Do' }, updated: '2026-12-18', project: { key: 'ABC' }, comment: { comments: [] } } });
  await w.evaluate(async () => window.kurultay.call('jira.list', { refresh: true }));
  await w.evaluate(([repo, t]) => window.kurultay.call('jira.run', { key: 'ABC-12', source: { kind: 'git', repo, target: t }, mode: 'manual' }), [pathToFileURL(bare).href, target]);
  await issueIn('ABC-12', ['yours'], 60_000);
  await go('#/jira/ABC-12');
  // Kurultay's own copy: the person's folder has nothing of it
  await w.locator('.issuemid').getByText(/^Changed in the work tree: 1 file, \+1 \/ −0 lines\.$/).waitFor({ timeout: 30_000 });
  await sideTab('Git');
  await w.waitForFunction(() => document.querySelector('[data-finish]')?.disabled === false, undefined, { timeout: 30_000 });
  // nothing is committed yet: Push is off
  const push = w.locator('.gpush [data-git-act="git.push"]');
  const create = w.locator('.gpush [data-git-act="git.request"]');
  const goes = async () => (await w.locator('.gitp [data-goes]').textContent()).trim();
  assert.deepEqual([await push.isDisabled(), await create.isDisabled()], [true, true]);
  const root = await w.evaluate(async () => { const d = (await window.kurultay.call('jira.issue', { key: 'ABC-12' })).value; return (await window.kurultay.call('sessions.get', { id: d.session })).value.project; });
  writeFileSync(join(root, 'notes.txt'), 'mine\n');
  git(root, 'add', 'src/direct.js');
  git(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'feat: direct');
  // seen by itself; now Push asks
  await w.waitForFunction(() => document.querySelector('[data-git-act="git.push"]')?.textContent.trim() === 'Push 1', undefined, { timeout: 20_000 });
  await push.click();
  const where = w.getByRole('alertdialog', { name: 'Push 1 commit: on which branch?' });
  await where.waitFor();
  assert.equal(await where.locator('[data-to="branch"]').isChecked(), true);
  assert.equal(await where.getByLabel('Branch', { exact: true }).inputValue(), 'kurultay/ABC-12');
  assert.deepEqual(await where.locator('footer button').allTextContents(), ['Cancel', 'Push']);
  // round, whatever the length of the name beside them
  assert.deepEqual(await where.locator('input[type=radio]').evaluateAll((els) => els.map((e) => { const b = e.getBoundingClientRect(); return [Math.round(b.width - b.height), window.getComputedStyle(e).boxShadow]; }).filter(([d, light]) => d !== 0 || light !== 'none')), []);
  assert.ok(await where.locator('.pick').evaluateAll((els) => els.every((e) => e.scrollWidth <= e.clientWidth && (e.querySelector('.mono')?.scrollWidth ?? 0) <= e.clientWidth)), 'the whole name can be read');
  await shot('15d-jira-push-asks');
  await where.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(git(bare, 'rev-parse', target).trim(), start, 'cancelled: nothing pushed');
  assert.equal(await goes(), 'You choose it at the first commit', 'and nothing is chosen');
  await push.click();
  await where.locator('[data-to="stay"]').check();
  await shot('15c-jira-push-straight');
  await where.getByRole('button', { name: 'Push' }).click();
  await w.waitForFunction(() => document.querySelector('[data-git-act="git.push"]')?.textContent.trim() === 'Push', undefined, { timeout: 30_000 });
  assert.match(git(bare, 'log', '-1', '--format=%s', target).trim(), /^feat: direct/);
  assert.deepEqual(git(bare, 'diff', '--name-only', start, target).trim().split('\n'), ['src/direct.js'], 'what is not committed stays');
  assert.equal((await w.evaluate(async () => (await window.kurultay.call('jira.issue', { key: 'ABC-12' })).value.row.state)), 'yours', 'the work goes on');
  assert.equal(await goes(), `Straight to ${target} · Change`);
  assert.deepEqual([await push.isDisabled(), await create.isDisabled()], [true, true]);
  assert.equal((await w.locator('.gitp [data-flow-note]').textContent()).trim(), `Commits go straight to ${target}: no merge request.`);
  // nobody replaces a branch others work on from here
  await w.locator('.gitp .gbranchbtn').click();
  assert.equal(await w.getByRole('menuitem', { name: 'Force push …' }).getAttribute('aria-disabled'), 'true');
  await w.keyboard.press('Escape');
  // Change: a branch of its own after all, and back
  await w.locator('.gitp [data-goes]').getByRole('button', { name: 'Change' }).click();
  const change = w.getByRole('alertdialog', { name: 'The branch of this work' });
  await change.waitFor();
  assert.match(await change.textContent(), /goes into/);
  await change.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(await goes(), `Straight to ${target} · Change`);
  // Finish: asked in a small window, Cancel leaves it; then the work is closed with a comment on the issue
  await w.locator('[data-finish]').click();
  const fin = w.getByRole('alertdialog', { name: 'Finish ABC-12?' });
  await fin.waitFor();
  assert.match(await fin.textContent(), /The work is closed here, with a comment on the issue that says where it is\.1 file not committed stays where it is\./);
  await shot('15e-jira-finish');
  await fin.getByRole('button', { name: 'Cancel' }).click();
  assert.equal((await w.evaluate(async () => (await window.kurultay.call('jira.issue', { key: 'ABC-12' })).value.row.state)), 'yours');
  await w.locator('[data-finish]').click();
  await fin.getByRole('button', { name: 'Finish' }).click();
  const d = await issueIn('ABC-12', ['done'], 120_000);
  assert.equal(d.row.detail, `pushed to ${target} – no merge request`);
  assert.equal(d.row.mr, undefined);
  await w.locator('.side a.item', { hasText: 'ABC-12' }).locator('.st', { hasText: 'done' }).waitFor();
  assert.equal(await w.getByRole('button', { name: 'Open MR' }).count(), 0, 'there is none to open');
  assert.equal(git(bare, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').filter((b) => b.includes('ABC-12') && b !== target).length, 0, 'no branch of its own');
  assert.ok(fake.comments.some((c) => c.includes(`{{${target}}} (no merge request)`)), fake.comments.join('\n'));
  await w.waitForFunction(() => !document.querySelector('[data-finish]'), undefined, { timeout: 20_000 });
});

test('a paused Jira issue done In project, the folder on another branch meanwhile: the right panel shows the issue\'s branch – not the other work\'s – and switches the folder back', async (t) => {
  const dir = join(tmp('k-ui-inproject-'), 'shop');
  git(tmpdir(), 'clone', '-q', '-b', 'main', pathToFileURL(bare).href, dir);
  git(dir, 'config', 'user.name', 'Person');
  git(dir, 'config', 'user.email', 'p@p');
  t.after(async () => {
    await w.evaluate(() => window.kurultay.call('jira.stop', { key: 'ABC-21' })).catch(() => undefined);
    fake.issues.splice(fake.issues.findIndex((i) => i.key === 'ABC-21'), 1);
    await w.evaluate(async () => window.kurultay.call('jira.list', { refresh: true }));
  });
  fake.issues.push({ key: 'ABC-21', fields: { summary: 'Folder issue', description: 'Write src/folder.js.', status: { name: 'To Do' }, updated: '2026-12-24', project: { key: 'ABC' }, comment: { comments: [] } } });
  await w.evaluate(async () => window.kurultay.call('jira.list', { refresh: true }));
  await w.evaluate((d) => window.kurultay.call('jira.run', { key: 'ABC-21', source: { kind: 'local', dir: d, inPlace: true }, mode: 'manual' }), dir);
  await issueIn('ABC-21', ['yours'], 60_000);
  await w.waitForFunction(async () => { const d = (await window.kurultay.call('jira.issue', { key: 'ABC-21' })).value; const s = (await window.kurultay.call('sessions.get', { id: d.session })).value; return !s.running && s.turns.length === 1; }, undefined, { timeout: 60_000 });
  await w.evaluate(() => window.kurultay.call('jira.stop', { key: 'ABC-21' }));
  await issueIn('ABC-21', ['paused'], 30_000);
  // other work in the same folder: its own branch, its own commit and change
  git(dir, 'checkout', '-q', '-b', 'feature/other');
  writeFileSync(join(dir, 'other.txt'), 'other\n');
  git(dir, 'add', 'other.txt');
  git(dir, 'commit', '-q', '-m', 'the other work');
  writeFileSync(join(dir, 'other-2.txt'), 'other\n');
  await go('#/jira/ABC-21');
  await w.locator('.issuemid').getByText(/^Changed in your folder: /).waitFor({ timeout: 20_000 });
  await sideTab('Git');
  const card = w.locator('aside.details .scard');
  await card.locator('[data-issue-branch]').waitFor({ timeout: 20_000 });
  assert.equal(await card.locator('[data-issue-branch]').textContent(), 'main');
  await card.getByText('Your folder is on feature/other now.').waitFor();
  assert.doesNotMatch(await card.locator('.gcommits').textContent(), /the other work/);
  assert.equal(await card.getByText('other-2.txt').count(), 0);
  assert.equal(await card.getByRole('button', { name: /^(Commit|Push|Force push)/ }).count(), 0, 'nothing goes to the other branch from here');
  await shot('15d-jira-folder-on-another-branch');
  await sideTab('Session');
  assert.doesNotMatch(await w.locator('main.screen').textContent(), /feature\/other/);
  assert.match(await w.locator('.composer .projchip').textContent(), /shop · main$/);
  await sideTab('Git');
  await card.getByRole('button', { name: 'Switch the folder to it' }).click();
  await card.getByRole('button', { name: 'Branch: main' }).waitFor({ timeout: 20_000 });
  assert.equal(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main');
  await sideTab('Session');
});

test('a Jira issue done In project: the first Commit asks on which branch – the same window; stay on it, and Change gives it a branch of its own; the next Commit asks nothing', async (t) => {
  const dir = join(tmp('k-ui-inproject-'), 'store');
  git(tmpdir(), 'clone', '-q', '-b', 'main', pathToFileURL(bare).href, dir);
  git(dir, 'config', 'user.name', 'Person');
  git(dir, 'config', 'user.email', 'p@p');
  git(dir, 'switch', '-q', '-c', 'mine/start');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'feat: mine, from before');
  t.after(async () => {
    await w.evaluate(() => window.kurultay.call('jira.stop', { key: 'ABC-22' })).catch(() => undefined);
    fake.issues.splice(fake.issues.findIndex((i) => i.key === 'ABC-22'), 1);
    await w.evaluate(async () => window.kurultay.call('jira.list', { refresh: true }));
  });
  fake.issues.push({ key: 'ABC-22', fields: { summary: 'Folder commit', description: 'Write src/folder.js.', status: { name: 'To Do' }, updated: '2026-12-24', project: { key: 'ABC' }, comment: { comments: [] } } });
  await w.evaluate(async () => window.kurultay.call('jira.list', { refresh: true }));
  await w.evaluate((d) => window.kurultay.call('jira.run', { key: 'ABC-22', source: { kind: 'local', dir: d, inPlace: true }, mode: 'manual' }), dir);
  await issueIn('ABC-22', ['yours'], 60_000);
  await w.waitForFunction(async () => { const d = (await window.kurultay.call('jira.issue', { key: 'ABC-22' })).value; const s = (await window.kurultay.call('sessions.get', { id: d.session })).value; return !s.running && s.turns.length === 1; }, undefined, { timeout: 60_000 });
  const from = git(dir, 'rev-parse', 'HEAD').trim();
  writeFileSync(join(dir, 'a.txt'), 'a\n');
  writeFileSync(join(dir, 'b.txt'), 'b\n');
  await go('#/jira/ABC-22');
  await sideTab('Git');
  const card = w.locator('aside.details .scard');
  const commit = async (file) => {
    await card.getByLabel(`Stage ${file}`).check({ timeout: 20_000 });
    await card.getByLabel('Commit text').fill(`feat: ${file}`);
    await card.getByRole('button', { name: 'Commit 1 file' }).click();
  };
  const goes = async () => (await card.locator('[data-goes]').textContent()).trim();
  const box = w.getByRole('alertdialog', { name: 'Commit 1 file: on which branch?' });
  // a repository with no remote: nothing is said of a push or a merge request
  const remote = git(dir, 'remote', 'get-url', 'origin').trim();
  git(dir, 'remote', 'remove', 'origin');
  await commit('a.txt');
  await box.waitFor();
  assert.deepEqual([(await box.locator('.pick').last().textContent()).trim(), (await box.locator('[data-once]').textContent()).trim()], ['Stay on mine/start', 'Asked once: every commit of this work goes on this branch. The repository has no remote, so nothing is pushed.']);
  await box.getByRole('button', { name: 'Cancel' }).click();
  git(dir, 'remote', 'add', 'origin', remote);
  git(dir, 'fetch', '-q', 'origin');
  git(dir, 'remote', 'set-head', 'origin', 'main');
  // with one: the branch is the person's own, not one others share – it can have a merge request too
  await card.getByRole('button', { name: 'Commit 1 file' }).click();
  await box.waitFor();
  assert.match(await box.textContent(), /Stay on mine\/start – Push sends it there, its merge request goes into main/);
  assert.deepEqual([await box.locator('[data-to="stay"]').isChecked(), await box.getByLabel('Branch', { exact: true }).inputValue(), await box.locator('[data-about]').textContent()], [true, 'kurultay/ABC-22', 'A new branch starts from mine/start, with its 1 commit.']);
  await shot('15f-jira-in-project-commit-asks');
  await box.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(git(dir, 'rev-parse', 'HEAD').trim(), from, 'cancelled: nothing committed');
  // go on there: on the branch it started from
  await card.getByRole('button', { name: 'Commit 1 file' }).click();
  await box.locator('[data-to="stay"]').check();
  await box.getByRole('button', { name: 'Commit' }).click();
  await card.locator('.gcommit', { hasText: 'feat: a.txt' }).waitFor({ timeout: 20_000 });
  const stayed = git(dir, 'rev-parse', 'mine/start').trim();
  assert.notEqual(stayed, from);
  // asked once: the next commit asks nothing
  await commit('b.txt');
  await card.locator('.gcommit', { hasText: 'feat: b.txt' }).waitFor({ timeout: 20_000 });
  assert.equal(await w.getByRole('alertdialog').count(), 0);
  assert.equal(await goes(), 'Goes into main · Change');
  assert.equal(await card.getByRole('button', { name: 'Create merge request' }).isEnabled(), true);
  // Change shows how it is now; a click on the name, which is off, is the other answer
  await card.locator('[data-goes]').getByRole('button', { name: 'Change' }).click();
  const change = w.getByRole('alertdialog', { name: 'The branch of this work' });
  const name = change.getByLabel('Branch', { exact: true });
  const into = change.getByLabel('The merge request goes into');
  assert.deepEqual([await change.locator('[data-to="stay"]').isChecked(), await name.isDisabled(), await into.isDisabled(), await into.inputValue()], [true, true, false, 'main']);
  await shot('15h-jira-in-project-change');
  await change.locator('.pickin').first().click();
  assert.deepEqual([await change.locator('[data-to="branch"]').isChecked(), await name.isDisabled()], [true, false]);
  // nothing is pushed yet: a branch of its own; a name git refuses is said in the window
  await name.fill('bad name');
  await name.press('Enter');
  await change.getByRole('alert').getByText(/git does not take the branch name "bad name"/).waitFor();
  assert.equal(await name.inputValue(), 'bad name');
  await name.fill('mine/folder');
  await name.press('Enter');
  await card.getByRole('button', { name: 'Branch: mine/folder' }).waitFor({ timeout: 20_000 });
  assert.equal(git(dir, 'log', '-1', '--format=%s', 'mine/folder').trim(), 'feat: b.txt');
  assert.equal(await goes(), 'Goes into main · Change');
  await sideTab('Session');
});

test('skills: written with a tag and where it applies; switched off, moved, deleted; imported; repository skills are read-only', async () => {
  await w.getByRole('link', { name: 'Skills', exact: true }).click();
  // the panel lists every skill by tag; the repository's own are there too
  await w.locator('.side a.q', { hasText: 'repo-rules' }).waitFor();
  await w.getByRole('button', { name: 'New skill' }).click();
  await w.getByRole('heading', { name: 'New skill' }).waitFor();
  await w.getByLabel('Skill name').fill('commit-style');
  const md = w.getByLabel('SKILL.md');
  await w.waitForFunction(() => document.querySelector('textarea[aria-label="SKILL.md"]').value.includes('description'));
  // the name as it is typed: in the frontmatter and the title – a title written by hand stays
  assert.match(await md.inputValue(), /^---\nname: commit-style\n[\s\S]*\n---\n# commit-style\n/);
  assert.doesNotMatch(await md.inputValue(), /new-skill/);
  await w.getByLabel('Skill name').fill('commit-msg');
  assert.match(await md.inputValue(), /\nname: commit-msg\n[\s\S]*\n# commit-msg\n/);
  await md.fill((await md.inputValue()).replace('# commit-msg', '# How we commit'));
  await w.getByLabel('Skill name').fill('commit-style');
  assert.match(await md.inputValue(), /\nname: commit-style\n[\s\S]*\n# How we commit\n/);
  await md.fill((await md.inputValue()).replace('# How we commit', '# commit-style'));
  await md.fill((await md.inputValue()).replace('One line: when the agent should open this skill.', 'How commit messages are written'));
  // Preview shows the SKILL.md as it reads: the front matter as a table; Edit goes back to the text
  await w.getByRole('button', { name: 'Preview', exact: true }).click();
  await w.locator('.skillpreview table.meta td', { hasText: 'How commit messages are written' }).waitFor();
  assert.equal(await md.isVisible(), false);
  await w.getByRole('button', { name: 'Edit', exact: true }).click();
  assert.equal(await md.isVisible(), true);
  // keywords are asked only for a general skill
  await w.getByLabel('Keywords', { exact: true }).fill('commit, message');
  await w.getByRole('radio', { name: 'Deliver' }).click();
  assert.match(await w.locator('.tagnote').textContent(), /commit and merge request/);
  assert.equal(await w.getByLabel('Keywords', { exact: true }).isVisible(), false);
  await w.getByRole('button', { name: 'Save', exact: true }).click();
  await toast(/Saved/);
  const file = join(home, 'skills', 'commit-style', 'SKILL.md');
  await w.locator('.side .day', { hasText: 'Deliver' }).waitFor();
  await w.locator('.side a.q', { hasText: 'commit-style' }).waitFor();
  assert.match(readFileSync(file, 'utf8'), /^tag: deliver$/m);
  assert.match(readFileSync(file, 'utf8'), /keywords: \[commit, message\]/);
  await w.getByLabel('Enabled', { exact: true }).uncheck();
  await w.getByRole('button', { name: 'Save', exact: true }).click();
  await w.locator('.side a.q', { hasText: 'commit-style' }).locator('.off').waitFor();
  // it applies to one project now: the folder moves there
  const name = project.split(/[\\/]/).pop();
  await w.getByLabel('Applies to').selectOption({ label: `${name} (this project only)` });
  await w.getByRole('button', { name: 'Save', exact: true }).click();
  await toast(/Saved/);
  await w.waitForFunction(() => location.hash.includes(encodeURIComponent('::commit-style')) && !location.hash.includes('global'));
  assert.ok(!existsSync(file));
  assert.ok(existsSync(join(stateOf(project), 'skills', 'commit-style', 'SKILL.md')));
  await w.getByRole('button', { name: 'Delete' }).click();
  await w.getByRole('alertdialog', { name: 'Delete the skill "commit-style"?' }).getByRole('button', { name: 'Delete' }).click();
  await toast(/Deleted commit-style/);
  assert.ok(!existsSync(join(stateOf(project), 'skills', 'commit-style')));
  // a repository's own skill: read-only
  await w.locator('.side a.q', { hasText: 'repo-rules' }).click();
  await w.getByText(/This skill comes with the repository/).waitFor();
  assert.equal(await w.getByLabel('SKILL.md').isDisabled(), true);
  // import a folder: for every project
  await pick(join(skillSrc, 'imported'));
  await w.getByRole('button', { name: 'Import a folder' }).click();
  await toast(/Imported for every project: imported/);
  assert.ok(existsSync(join(home, 'skills', 'imported', 'SKILL.md')));
  await w.locator('.side a.q', { hasText: 'imported' }).click();
  // the Jira repository is a place a skill can apply to
  await w.getByRole('heading', { name: 'imported', exact: true }).waitFor();
  await w.waitForFunction(() => [...(document.querySelector('select[aria-label="Applies to"]')?.options ?? [])].some((o) => o.textContent.includes('(Jira repository)')));
  await shot('13-skills');
  await designCheck('the skills');
});

test('notes on an issue, and a question with no project', async () => {
  await go('#/jira/ABC-9');
  // + in front of the note: a skill, where the caret is
  await w.getByLabel('Add a note').fill('Also log the second issue');
  await skillsOf(w.locator('.goalbox'));
  const generalSkills = w.getByRole('menu', { name: 'Skills' }).getByRole('menuitem', { name: /^General/ });
  if (await generalSkills.count()) await generalSkills.click();
  await shot('33-note-skill');
  await w.getByRole('menuitem', { name: '$yy-of-all' }).click();
  assert.equal(await w.getByLabel('Add a note').inputValue(), 'Also log the second issue $yy-of-all ');
  await w.getByRole('button', { name: 'Add note', exact: true }).click();
  await toast(/The note is added/);
  // the notes are on the Session tab (the issue has a conversation: Session and Git tabs)
  if (await w.locator('main aside.details .stabs').count()) await sideTab('Session');
  await w.locator('aside .goal', { hasText: 'Also log the second issue' }).getByText('Waiting').waitFor();
  // the notes are on the issue's screen only: no Notes place in the rail any more, and its old address leads home
  assert.equal(await w.locator('.side a', { hasText: /^Notes$/ }).count(), 0, 'no Notes in the rail');
  assert.equal(await w.locator('.side a[href="#/notes"]').count(), 0);
  await shot('33-notes');
  await w.locator('aside .goal', { hasText: 'Also log the second issue' }).getByRole('button', { name: /Delete note/ }).click();
  await w.locator('aside', { hasText: 'No note yet' }).waitFor();
  await go('#/notes');
  assert.equal(await w.getByRole('heading', { name: 'Notes', exact: true }).count(), 0, 'the Notes screen is gone');
  // + Add note on an issue's row in Jira: a small window for that issue (no issue to choose) – the note is on its screen
  await go('#/jira');
  await w.getByRole('button', { name: 'Add a note to ABC-9' }).click();
  const noteDlg = w.getByRole('alertdialog', { name: 'Add a note' });
  await noteDlg.waitFor();
  assert.equal(await noteDlg.locator('b.mono').textContent(), 'ABC-9');
  assert.equal(await noteDlg.getByLabel('Issue').count(), 0, 'no issue to pick');
  await noteDlg.getByLabel('Note').fill('From the row');
  await skillsOf(noteDlg);
  await shot('33-note-dialog');
  await w.keyboard.press('Escape');
  await w.keyboard.press('Escape');
  await w.locator('.popmenu').waitFor({ state: 'detached' });
  assert.equal(await noteDlg.isVisible(), true, 'Esc closes the menu first');
  await noteDlg.getByRole('button', { name: 'Add note' }).click();
  await toast(/The note is added/);
  await go('#/jira/ABC-9');
  const fromRow = w.locator('aside .goal', { hasText: 'From the row' });
  await fromRow.waitFor();
  await fromRow.getByRole('button', { name: /Delete note/ }).click();
  await fromRow.waitFor({ state: 'detached' });
  // Ask: no project, the model answers; the panel keeps it under Today
  await w.getByRole('link', { name: 'Ask', exact: true }).click();
  await w.getByLabel('Question', { exact: true }).fill('What is a mutex?');
  await w.getByLabel('Question', { exact: true }).press('Control+Enter');
  await w.waitForFunction(() => /^#\/ask\/./.test(location.hash));
  await w.locator('.answer').first().waitFor({ timeout: 60_000 });
  await w.locator('.side .day', { hasText: 'Today' }).waitFor();
  await w.locator('.side a.q', { hasText: 'What is a mutex?' }).waitFor();
  await shot('34-ask');
  await w.getByRole('button', { name: 'Delete' }).click();
  await w.getByRole('alertdialog', { name: 'Delete the question?' }).getByRole('button', { name: 'Delete' }).click();
  await w.locator('.side .note', { hasText: 'No question yet' }).waitFor();
  // Projects: the panel lists the projects; one opens at once
  await w.getByRole('link', { name: 'Projects', exact: true }).click();
  const name = project.split(/[\\/]/).pop();
  // the panel's + stands right after its title
  await w.locator('.side .ptitle', { hasText: 'Projects' }).waitFor();
  await w.locator('.side .logo').getByRole('button', { name: 'Open a folder', exact: true }).waitFor();
  const gap = await w.evaluate(() => {
    const t = document.querySelector('.side .ptitle').getBoundingClientRect();
    const b = document.querySelector('.side .logo .acts button').getBoundingClientRect();
    return b.left - t.right;
  });
  assert.ok(gap >= 0 && gap < 20, `the + is ${gap}px from "Projects"`);
  // a new session starts in a project (its +), or with New session at the top of the sidebar
  await w.locator('.side .proj a.pl', { hasText: name }).waitFor();
  assert.equal(await w.locator('.side .brand').getByRole('button', { name: 'New session', exact: true }).count(), 1);
  await w.locator('.side .proj a.pl', { hasText: name }).click();
  await w.getByRole('heading', { name, exact: true }).first().waitFor();
  // the open project's + shows under the pointer only, as its delete button does
  await w.mouse.move(900, 400);
  await w.locator('.side').getByRole('button', { name: `New session in ${name}` }).waitFor({ state: 'hidden' });
  await w.getByLabel('Message').waitFor();
  assert.equal(await w.getByRole('group', { name: 'Mode' }).count(), 0);
  await shot('35-project');
  assert.deepEqual(errors, []);
});

test('every screen renders in both themes without a script error, its status dots lit beads', async () => {
  const flats = [];
  for (const theme of ['light', 'dark']) {
    await w.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
    for (const h of ['#/new', '#/projects', '#/jira', '#/jira/ABC-7', '#/queue', '#/review', '#/notes', '#/ask', '#/settings/models', '#/settings/jira', '#/settings/git', '#/settings/editor', '#/settings/general', '#/skills']) {
      await go(h);
      await w.waitForTimeout(250);
      await shot(`20-${theme}-${h.replace(/[#/]+/g, '-').replace(/^-|-$/g, '')}`);
      // every filled round status dot is a lit bead (as the models' lights), none a flat one
      const flat = await w.evaluate(() => [...document.querySelectorAll('i, span')].filter((e) => {
        const c = window.getComputedStyle(e);
        const r = e.getBoundingClientRect();
        if (!r.width || r.width > 12 || Math.abs(r.width - r.height) > 0.5 || parseFloat(c.borderTopLeftRadius) < r.width / 2 - 0.5) return false;
        return c.backgroundColor !== 'rgba(0, 0, 0, 0)' && !/radial-gradient/.test(c.backgroundImage);
      }).map((e) => `${e.tagName.toLowerCase()}.${[...e.classList].join('.')} in ${e.parentElement?.className}`));
      flats.push(...flat.map((x) => `${theme} ${h}: ${x}`));
    }
    // the chosen settings page stands apart from the one under the pointer (they looked the same: two seemed chosen)
    await go('#/settings/general');
    const models = w.locator('.side a.q', { hasText: 'Models' });
    await models.hover();
    const looks = await w.evaluate(() => [...document.querySelectorAll('.side a.q')].filter((a) => a.matches(':hover') || a.classList.contains('on')).map((a) => {
      const c = window.getComputedStyle(a);
      return { t: a.textContent, cur: a.getAttribute('aria-current'), look: `${c.backgroundColor}|${c.boxShadow}|${c.fontWeight}` };
    }));
    assert.deepEqual(looks.map((x) => [x.t, x.cur]), [['Models', null], ['General', 'page']], theme);
    assert.notEqual(looks[0].look, looks[1].look, `${theme}: hovered and chosen look alike`);
    await w.mouse.move(1, 1);
  }
  assert.deepEqual([...new Set(flats)], [], 'flat dots');
  assert.deepEqual(errors, []);
});

test('the queue: issues are put in it from Jira, shown in order, and taken off; with nothing left in it there is nothing to go on with, and nothing to pause', async () => {
  await go('#/queue');
  await w.getByRole('heading', { name: 'Queue' }).waitFor();
  await w.locator('.qlist .empty', { hasText: 'Nothing in the queue' }).waitFor();
  holdQueue([{ key: 'ABC-7', title: 'Implement clamp', status: 'no-change', at: new Date().toISOString() }]);
  await go('#/jira');
  // its window opens for every issue, also for one that has a place: that one is chosen already. Auto only
  await w.getByRole('button', { name: 'Add ABC-9 to the queue' }).click();
  const dlg = w.getByRole('dialog', { name: 'Queue ABC-9' });
  await dlg.getByLabel('Branch', { exact: true }).locator('option', { hasText: 'main (default)' }).waitFor({ state: 'attached' });
  assert.equal(await dlg.getByLabel('Repository', { exact: true }).inputValue(), pathToFileURL(bare).href);
  assert.deepEqual([await dlg.locator('[data-mode="auto"]').getAttribute('aria-pressed'), await dlg.locator('[data-mode="manual"]').isDisabled()], ['true', true]);
  await shot('32-queue-window');
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await dlg.waitFor({ state: 'detached' });
  assert.deepEqual((await w.evaluate(() => window.kurultay.call('jira.queue'))).value.items.map((i) => i.key), ['HOLD-1'], 'cancelled: not in the queue');
  await w.getByRole('button', { name: 'Add ABC-9 to the queue' }).click();
  await dlg.getByLabel('Branch', { exact: true }).locator('option', { hasText: 'main (default)' }).waitFor({ state: 'attached' });
  await dlg.getByLabel('First note').fill('A note for the queue');
  await dlg.locator('[data-run]').click();
  await dlg.waitFor({ state: 'detached' });
  await w.getByRole('button', { name: 'Remove ABC-9 from the queue' }).waitFor();
  const notes = (await w.evaluate(() => window.kurultay.call('goals.list', { key: 'ABC-9' }))).value.goals;
  assert.deepEqual(notes.map((g) => [g.text, g.state]), [['A note for the queue', 'waiting']], 'its note goes with it');
  await w.evaluate((id) => window.kurultay.call('goals.remove', { id }), notes[0].id);
  // one that is worked on with you is not for the queue: said at once, no window
  await w.getByRole('button', { name: 'Add ABC-11 to the queue' }).click();
  await toast(/ABC-11 is worked on with you \(Manual\)/);
  assert.equal(await w.getByRole('dialog', { name: 'Queue ABC-11' }).count(), 0);
  assert.match(await w.getByRole('button', { name: 'Remove ABC-9 from the queue' }).textContent(), /Queued #2/);
  // the issue's own page says it, too, and takes it off
  await go('#/jira/ABC-9');
  const here = w.locator('main').getByRole('button', { name: 'Remove ABC-9 from the queue' });
  assert.match(await here.textContent(), /Queued #2/);
  await here.click();
  await w.locator('main').getByRole('button', { name: 'Add ABC-9 to the queue' }).click();
  await dlg.getByLabel('Branch', { exact: true }).locator('option', { hasText: 'main (default)' }).waitFor({ state: 'attached' });
  await dlg.locator('[data-run]').click();
  await here.waitFor();
  await w.getByRole('link', { name: 'Queue', exact: true }).click();
  const row = w.locator('.qrow', { hasText: 'ABC-9' });
  await row.waitFor();
  assert.match(await row.locator('.pill').textContent(), /Paused/);
  const count = w.locator('.toolbar b').first();
  assert.equal(await count.textContent(), '2 issues in the queue · paused');
  await w.getByRole('button', { name: 'Go on', exact: true }).waitFor();
  await shot('32-queue');
  await row.getByRole('button', { name: 'Remove ABC-9 from the queue' }).click();
  await row.waitFor({ state: 'detached' });
  assert.equal(await count.textContent(), '1 issue in the queue · paused');
  assert.equal(await w.getByRole('button', { name: 'Go on', exact: true }).isDisabled(), false);
  // the last one: Go on stayed there, and what was added next waited for it
  await w.getByRole('button', { name: 'Remove HOLD-1 from the queue' }).click();
  await w.locator('.qlist .empty', { hasText: 'Nothing in the queue' }).waitFor();
  await w.locator('main').getByRole('button', { name: 'Pause', exact: true, disabled: true }).waitFor({ timeout: 5000 });
  assert.equal(await count.textContent(), '0 issues in the queue');
  assert.equal(await w.getByRole('button', { name: 'Go on', exact: true }).count(), 0);
  await shot('32-queue-empty');
  // a button that closes by its own press stays closed: it was open again once the press was done
  const clear = w.locator('main').getByRole('button', { name: 'Clear', exact: true });
  await clear.click();
  await w.locator('.qlist .empty', { hasText: 'No issue done from the queue yet' }).waitFor();
  await w.waitForTimeout(300);
  assert.equal(await clear.isDisabled(), true);
  assert.deepEqual(errors, []);
});

test('the window of Queue: with no access token the repository it had, or the address of one; a folder that is gone is not taken for another', async () => {
  const [cfg, st] = ['config.json', 'jira-state.json'].map((f) => join(home, f));
  const [cfgWas, stWas] = [cfg, st].map((f) => readFileSync(f, 'utf8'));
  const change = (file, edit) => {
    const v = JSON.parse(readFileSync(file, 'utf8'));
    edit(v);
    writeFileSync(file, JSON.stringify(v));
  };
  const dlg = w.getByRole('dialog', { name: 'Queue ABC-9' });
  const url = pathToFileURL(bare).href;
  try {
    change(cfg, (c) => delete c.gitlab.token);
    await go('#/jira');
    await w.getByRole('button', { name: 'Add ABC-9 to the queue' }).click();
    const [repo, branch] = ['Repository', 'Branch'].map((n) => dlg.getByLabel(n, { exact: true }));
    await branch.locator('option', { hasText: 'main (default)' }).waitFor({ state: 'attached' });
    assert.deepEqual([await repo.inputValue(), await branch.inputValue()], [url, 'main'], 'where its work was');
    assert.match(await dlg.locator('[data-pane="git"]').textContent(), /GitLab's repositories are listed here when its address and token are in Settings › Git\./);
    // another one, by its address
    const search = dlg.getByLabel('Look for a repository');
    assert.equal(await search.getAttribute('placeholder'), 'The address of a repository (https://… or git@…)');
    await search.fill('team/other');
    await repo.locator('option', { hasText: 'GitLab is not set up' }).waitFor({ state: 'attached' });
    const other = tmp('k-ui-other-');
    git(other, 'init', '-q', '-b', 'trunk');
    git(other, '-c', 'user.name=x', '-c', 'user.email=x@x', 'commit', '-q', '--allow-empty', '-m', 'first');
    await search.fill(pathToFileURL(other).href);
    await branch.locator('option', { hasText: 'trunk (default)' }).waitFor({ state: 'attached' });
    assert.equal(await repo.inputValue(), pathToFileURL(other).href);
    await shot('32-queue-window-no-token');
    await dlg.getByRole('button', { name: 'Cancel' }).click();
    await dlg.waitFor({ state: 'detached' });
    // the folder it was worked on in is gone
    const gone = join(home, 'no-such-folder');
    change(st, (s) => { s.choices['ABC-9'] = { source: { kind: 'local', dir: gone }, mode: 'auto', at: new Date().toISOString() }; });
    await w.getByRole('button', { name: 'Add ABC-9 to the queue' }).click();
    const proj = dlg.locator('[data-pane="local"]').getByLabel('Project', { exact: true });
    await proj.waitFor();
    assert.equal(await proj.inputValue(), '');
    assert.equal(await proj.locator('option').first().textContent(), `${gone} is not there any more – choose a project`);
    await dlg.locator('[data-run]').click();
    await dlg.getByRole('alert').filter({ hasText: 'choose an open project' }).waitFor();
    await dlg.getByRole('button', { name: 'Cancel' }).click();
    await dlg.waitFor({ state: 'detached' });
  } finally {
    writeFileSync(cfg, cfgWas);
    writeFileSync(st, stWas);
  }
  assert.deepEqual((await w.evaluate(() => window.kurultay.call('jira.queue'))).value.items, []);
  assert.deepEqual(errors, []);
});

test('the window of Queue: what was chosen before can be taken while the server\'s list is read; a repository by its address; a branch that is gone is not taken for another', async () => {
  const st = join(home, 'jira-state.json');
  const was = readFileSync(st, 'utf8');
  const url = pathToFileURL(bare).href;
  const add = w.getByRole('button', { name: 'Add ABC-9 to the queue' });
  const dlg = w.getByRole('dialog', { name: 'Queue ABC-9' });
  const [repo, branch] = ['Repository', 'Branch'].map((n) => dlg.getByLabel(n, { exact: true }));
  const search = dlg.getByLabel('Look for a repository');
  const chosen = async () => [await repo.inputValue(), await branch.inputValue()];
  /** … and queued: where it is to be done */
  const queued = async () => {
    await dlg.locator('[data-run]').click();
    await dlg.waitFor({ state: 'detached' });
    await w.getByRole('button', { name: 'Remove ABC-9 from the queue' }).click();
    await add.waitFor();
    const { source } = JSON.parse(readFileSync(st, 'utf8')).choices['ABC-9'];
    return [source.repo, source.target];
  };
  git(bare, 'branch', 'release', 'main');
  try {
    const s = JSON.parse(was);
    s.choices['ABC-9'] = { source: { kind: 'git', repo: url, target: 'release' }, mode: 'auto', at: new Date().toISOString() };
    writeFileSync(st, JSON.stringify(s));
    holdQueue();
    await go('#/jira');
    await hold('jira.repos');
    await add.click();
    await held();
    assert.deepEqual(await chosen(), [url, 'release']);
    assert.deepEqual(await queued(), [url, 'release']);
    await release();
    // the branch chosen here stays while the branches are read again, and after
    await add.click();
    await branch.locator('option', { hasText: 'main (default)' }).waitFor({ state: 'attached' });
    assert.deepEqual(await chosen(), [url, 'release']);
    await branch.selectOption('main');
    await hold('jira.branches');
    await search.fill('app');
    await held();
    assert.deepEqual(await chosen(), [url, 'main']);
    await release();
    await branch.locator('option', { hasText: 'release' }).waitFor({ state: 'attached' });
    assert.deepEqual(await chosen(), [url, 'main']);
    // one the server's list does not have; the answer to the word before comes late
    const other = tmp('k-ui-elsewhere-');
    git(other, 'init', '-q', '-b', 'trunk');
    git(other, '-c', 'user.name=x', '-c', 'user.email=x@x', 'commit', '-q', '--allow-empty', '-m', 'first');
    await hold('jira.repos');
    await search.fill('docs');
    await held();
    await holdNoMore();
    await search.fill(pathToFileURL(other).href);
    await branch.locator('option', { hasText: 'trunk (default)' }).waitFor({ state: 'attached' });
    await release();
    await w.evaluate(() => window.kurultay.call('jira.repos', { search: '' }));
    await w.waitForTimeout(200);
    assert.deepEqual(await chosen(), [pathToFileURL(other).href, 'trunk']);
    // half an address, or one of another server (the token is not for that one): not read, and what was there comes back
    await search.fill('https://git.example.invalid/te');
    await dlg.getByText(/^Kurultay signs in to 127\.0\.0\.1 only – choose a repository of it$/).waitFor();
    await search.fill('');
    await branch.locator('option', { hasText: 'main (default)' }).waitFor({ state: 'attached' });
    assert.deepEqual(await chosen(), [url, 'main']);
    await dlg.getByRole('button', { name: 'Cancel' }).click();
    await dlg.waitFor({ state: 'detached' });
    // the branch was deleted since
    git(bare, 'branch', '-D', 'release');
    await add.click();
    await branch.locator('option', { hasText: 'main (default)' }).waitFor({ state: 'attached' });
    assert.deepEqual([await branch.inputValue(), await branch.locator('option').first().textContent()], ['', 'release is not on the server any more – choose a branch']);
    await shot('32-queue-window-branch-gone');
    await dlg.locator('[data-run]').click();
    await dlg.getByRole('alert').filter({ hasText: 'choose a branch: release is not on the server any more' }).waitFor();
    await branch.selectOption('main');
    assert.deepEqual(await queued(), [url, 'main']);
  } finally {
    await release();
    writeFileSync(st, was);
    await letQueueGo();
  }
  assert.deepEqual((await w.evaluate(() => window.kurultay.call('jira.queue'))).value.items, []);
  assert.deepEqual(errors, []);
});

test('a git server that asks for a password: typed in the session, then the work goes on', async () => {
  const want = `Basic ${Buffer.from('ozkan:p@ss').toString('base64')}`;
  const http = createServer((req, res) => (req.headers.authorization === want ? res.writeHead(404).end() : res.writeHead(401, { 'www-authenticate': 'Basic realm="git"' }).end()));
  await new Promise((r) => http.listen(0, '127.0.0.1', r));
  try {
    const proj = write(tmp('k-ui-creds-'), PROJECT);
    git(proj, 'init', '-q', '-b', 'dev');
    git(proj, '-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.');
    git(proj, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'one');
    git(proj, 'remote', 'add', 'origin', `http://ozkan@127.0.0.1:${http.address().port}/team/app.git`);
    git(proj, 'config', 'branch.dev.remote', 'origin');
    git(proj, 'config', 'branch.dev.merge', 'refs/heads/dev');
    git(proj, 'update-ref', 'refs/remotes/origin/dev', 'HEAD');
    await w.evaluate((p) => window.kurultay.call('projects.add', { path: p }), proj);
    await go('#/projects');
    await w.locator('.side .proj', { hasText: proj.split(/[\\/]/).pop() }).waitFor();
    await go(`#/new/${encodeURIComponent(proj)}`);
    await w.waitForFunction((p) => document.querySelector('select[aria-label="Project"]')?.value === p, proj);
    await w.getByLabel('Message').fill('Where is clamp defined?');
    await w.getByRole('button', { name: 'Send' }).click();
    const box = w.getByRole('group', { name: 'Git credentials' });
    await box.waitFor({ timeout: 60_000 });
    assert.match(await box.textContent(), /127\.0\.0\.1 asks for a user name and password/);
    assert.equal(await w.getByLabel('Git user name').inputValue(), 'ozkan');
    assert.equal(await w.getByLabel('Git password or token').getAttribute('type'), 'password');
    await w.getByLabel('Git password or token').fill('p@ss');
    await shot('12b-git-credentials');
    // the session renders again while it waits: what is typed stays
    const sid = decodeURIComponent((await w.evaluate(() => location.hash)).split('/').pop());
    await w.evaluate((id) => window.kurultay.call('sessions.setModel', { id, model: '' }), sid);
    await w.waitForTimeout(400);
    assert.equal(await w.getByLabel('Git password or token').inputValue(), 'p@ss');
    await box.getByRole('button', { name: 'Fetch' }).click();
    await w.locator('.turn').last().locator('.answer').waitFor({ timeout: 60_000 });
    assert.equal(await box.count(), 0);
  } finally {
    http.close();
  }
});

test('the bars fold to a rail and back; a session and a project are deleted from the disk', async () => {
  await go('#/jira/ABC-7');
  await w.getByRole('button', { name: 'Hide the sidebar' }).click();
  assert.equal(await w.locator('nav.side.folded').count(), 1);
  assert.ok((await w.locator('nav.side').boundingBox()).width <= 60, 'a thin strip');
  // the strip: open it again, a new session, Settings
  await w.locator('nav.side').getByRole('button', { name: 'New session', exact: true }).waitFor();
  await w.locator('nav.side').getByRole('link', { name: 'Settings' }).waitFor();
  // the details' button: at the end of the bar's first row (its tabs), in the bar – nothing in the head
  assert.equal(await w.locator('.issuehead button').count(), 0);
  const top = async () => w.evaluate(() => {
    const b = [...document.querySelectorAll('.rbar button.rtoggle')].find((x) => x.offsetParent);
    const r = b.getBoundingClientRect();
    const row = b.closest('.bartop');
    const tabs = row?.querySelector('[role="tablist"], h2')?.getBoundingClientRect();
    const card = b.closest('.scard')?.getBoundingClientRect();
    return { inRow: !!row, top: Math.round(r.top), right: Math.round(r.right), mid: Math.round(r.top + r.height / 2), tabsMid: tabs ? Math.round(tabs.top + tabs.height / 2) : null, tabsRight: tabs ? Math.round(tabs.right) : null, cardRight: card ? Math.round(card.right) : null, pad: card ? Math.round(card.right - r.right) : null };
  });
  await w.locator('.rbar button.rtoggle:visible').first().waitFor();
  const open = await top();
  assert.ok(open.inRow && Math.abs(open.mid - open.tabsMid) <= 1 && open.tabsRight < open.right - 20 && open.pad <= 20, `beside the tabs, at the bar's right (${JSON.stringify(open)})`);
  await w.getByRole('button', { name: 'Hide the details' }).click();
  assert.equal(await w.locator('.rbar.folded aside.details').isVisible(), false);
  // folded: a thin strip at the right, from top to bottom, with a chevron in its middle – all of it the button that
  // opens the bar; under the pointer all of it is lit
  const rail = w.locator('.rbar.folded .rrail');
  const shape = await rail.evaluate((b) => {
    const r = b.getBoundingClientRect();
    const bar = b.closest('.rbar').getBoundingClientRect();
    const chev = b.querySelector('svg').getBoundingClientRect();
    return { tag: b.tagName, label: b.getAttribute('aria-label'), expanded: b.getAttribute('aria-expanded'), width: Math.round(r.width), full: Math.abs(r.top - bar.top) <= 1 && Math.abs(r.bottom - bar.bottom) <= 1, right: Math.abs(r.right - bar.right) <= 1, midY: Math.abs((chev.top + chev.bottom) / 2 - (r.top + r.bottom) / 2) <= 2, midX: Math.abs((chev.left + chev.right) / 2 - (r.left + r.right) / 2) <= 2, tall: r.height > 300, bg: window.getComputedStyle(b).backgroundColor };
  });
  const { bg, ...plain } = shape;
  assert.deepEqual(plain, { tag: 'BUTTON', label: 'Show the details', expanded: 'false', width: 16, full: true, right: true, midY: true, midX: true, tall: true });
  assert.equal(await w.locator('.rbar.folded button.rtoggle:visible').count(), 1, 'the strip is the only button');
  await rail.hover({ position: { x: 8, y: 20 } });
  await w.waitForTimeout(250);
  const lit = await rail.evaluate((b) => window.getComputedStyle(b).backgroundColor);
  assert.notEqual(lit, bg, `lit under the pointer – at its top too (${bg} → ${lit})`);
  await shot('30-bars-folded');
  await w.mouse.move(400, 300);
  // kept across screens
  await go('#/new');
  await go('#/jira/ABC-7');
  assert.equal(await w.locator('nav.side.folded').count(), 1);
  await w.getByRole('button', { name: 'Show the sidebar' }).click();
  await w.getByRole('button', { name: 'Show the details' }).click();
  assert.ok(await w.locator('aside.details').isVisible());
  assert.equal(await w.locator('nav.side.folded').count(), 0);
  await shot('31-bars-open');

  const name = project.split(/[\\/]/).pop();
  // Home: the work – the sessions of every project, the Jira issues – in its groups
  await go('#/new');
  const files = () => readdirSync(join(home, 'sessions')).filter((f) => f.endsWith('.json'));
  const before = files().length;
  // the list may be ordered again while the test works (another session ends): the row by its title
  const title = await w.locator('.side .sess').first().locator('a').getAttribute('title');
  const row = w.locator('.side .sess', { has: w.locator(`a[title="${title.replace(/"/g, '\\"')}"]`) }).first();
  // the side panel is drawn again when the models' usage changes: its row loses the hover – hover again, as a user does
  await hoverClick(row, row.getByRole('button', { name: `Delete session ${title}` }));
  await w.getByRole('alertdialog', { name: 'Delete the session?' }).getByRole('button', { name: 'Delete' }).click();
  await row.waitFor({ state: 'detached' });
  assert.equal(files().length, before - 1, 'the session file is gone');

  assert.ok(existsSync(stateOf(project)));
  assert.ok(!existsSync(join(project, '.kurultay')), 'nothing of Kurultay is in the project');
  // the project's own page is open while it is deleted from the sidebar
  await go(`#/projects/${encodeURIComponent(project)}`);
  await w.locator('main').getByText(name, { exact: true }).first().waitFor();
  await hoverClick(w.locator('.side .proj', { hasText: name }), w.getByRole('button', { name: `Delete project ${name}` }));
  const dialog = w.getByRole('alertdialog', { name: 'Delete the project?' });
  assert.match(await dialog.textContent(), /The project folder itself is not touched/);
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await w.locator('.side .proj', { hasText: name }).waitFor({ state: 'detached' });
  // its page was open: the middle is a new session again, the deleted project neither shown nor in the box (was: its page stayed, nothing could be sent)
  await w.waitForFunction(() => location.hash === '#/new');
  const picker = w.locator('select[aria-label="Project"]');
  await w.waitForFunction((n) => ![...document.querySelectorAll('select[aria-label="Project"] option')].some((o) => o.textContent.startsWith(n)), name);
  assert.notEqual(await picker.inputValue(), project);
  assert.equal(await w.locator('main').getByText(project, { exact: true }).count(), 0);
  assert.equal(await w.locator('main').getByText(name, { exact: true }).count(), 0, 'its name is not left in the middle');
  assert.ok(!existsSync(stateOf(project)), `Kurultay's folder for the project is gone – left: ${existsSync(stateOf(project)) ? readdirSync(stateOf(project), { recursive: true }).slice(0, 8).join(', ') : ''} – said: ${(await w.locator('.toast').allTextContents()).join(' | ')}`);
  assert.ok(existsSync(join(project, 'src', 'mathutil.js')), 'the project files stay');
  assert.ok(!files().some((f) => JSON.parse(readFileSync(join(home, 'sessions', f), 'utf8')).project === project), 'its sessions are gone');
  assert.deepEqual(errors, []);
});

test('review: the open merge requests in their groups, what was said on one, a review as a draft, edited and published; another through the queue', async () => {
  await w.locator('.side .places a[aria-label="Review"]').click();
  const side = w.locator('.side');
  await side.getByText('3 merge requests').waitFor({ timeout: 30_000 });
  const groups = () => side.locator('.day').evaluateAll((els) => els.map((e) => e.textContent.trim()));
  assert.deepEqual(await groups(), ['Unreviewed 2', 'Reviewed 1']);
  assert.match(await side.locator('a.item', { hasText: 'Add a readme' }).textContent(), /app!2 · 3 comments\s*Add a readme/);
  // in a row too narrow for all of it the number of comments stays with its word, and nothing is cut off
  for (const width of [145, 165, 185]) {
    assert.deepEqual(await side.locator('a.item', { hasText: 'Add a readme' }).evaluate((e, px) => {
      e.style.width = `${px}px`;
      const at = e.querySelector('.txt').getBoundingClientRect();
      const out = [...e.querySelectorAll('.key small')].map((s) => [s.textContent, s.getClientRects().length, s.getBoundingClientRect().right <= at.right + 1 && s.getBoundingClientRect().bottom <= at.bottom + 1]);
      e.style.width = '';
      return out;
    }, width), [[' · 3 comments', 1, true]], `${width}px`);
  }
  await shot('47-review-list');
  // the filter: by words, and "mine"
  await side.getByLabel('Filter merge requests').fill('clamp');
  assert.deepEqual(await side.locator('a.item').allTextContents().then((t) => t.length), 1);
  await side.getByText('1 of 3').waitFor();
  await side.getByLabel('Filter merge requests').fill('');
  await side.getByLabel('Which merge requests').selectOption('mine');
  await side.locator('a.item', { hasText: 'Add a readme' }).waitFor();
  assert.equal(await side.locator('a.item').count(), 1);
  await side.getByLabel('Which merge requests').selectOption('forme');
  await side.locator('a.item', { hasText: 'Implement clamp' }).waitFor();
  assert.equal(await side.locator('a.item').count(), 1);
  await side.getByLabel('Which merge requests').selectOption('all');
  await side.getByText('3 merge requests').waitFor();
  // two lists, the project on top, then the kind, then the text – which searches in what they leave
  const project = side.getByLabel('Project', { exact: true });
  const kind = side.getByLabel('Which merge requests');
  assert.deepEqual(await side.locator('.rvfilter > *').evaluateAll((els) => els.map((e) => `${e.tagName}.${e.className}`)), ['SELECT.rvproject', 'SELECT.rvscope', 'INPUT.rvfind']);
  const options = () => project.locator('option').allTextContents();
  assert.deepEqual(await options(), ['All projects', 'team/app (3)']);
  await project.selectOption('team/app');
  assert.equal(await project.inputValue(), 'team/app');
  assert.equal(await side.locator('a.item').count(), 3);
  await side.getByLabel('Filter merge requests').fill('clamp');
  await side.getByText('1 of 3').waitFor();
  await side.getByLabel('Filter merge requests').fill('');
  // a kind with fewer merge requests: the counts follow it, the project stays chosen
  await kind.selectOption('mine');
  assert.deepEqual(await options(), ['All projects', 'team/app (1)']);
  assert.equal(await project.inputValue(), 'team/app');
  assert.equal(await side.locator('a.item').count(), 1);
  await kind.selectOption('all');
  assert.equal(await side.locator('a.item').count(), 3);
  // a list stays as it is while it is open: the app's updates (here: the projects changed) do not draw
  // the panel again under it – once it is left, they do
  await project.evaluate((e) => {
    e.focus();
    e.dataset.kept = 'yes';
  });
  const other = tmp('k-ui-redraw-');
  await w.evaluate((p) => window.kurultay.call('projects.add', { path: p }), other);
  await w.waitForTimeout(700);
  assert.equal(await project.getAttribute('data-kept'), 'yes', 'not drawn again while it is open');
  for (const v of ['', 'team/app']) {
    await project.selectOption(v);
    assert.equal(await project.inputValue(), v, 'an option can be chosen');
  }
  assert.equal(await project.getAttribute('data-kept'), 'yes', 'choosing does not draw it again either');
  await side.locator('.sub').click();
  await w.waitForFunction(() => !document.querySelector('.side .rvproject')?.dataset.kept);
  assert.equal(await project.inputValue(), 'team/app', 'drawn again, with the choice');
  await project.selectOption('');
  await w.evaluate((p) => window.kurultay.call('projects.remove', { path: p }), other);
  // a chosen project that has no merge request any more is still the filter – it can be taken off
  await w.evaluate(() => window.localStorage.setItem('reviewFilter', JSON.stringify({ scope: 'all', text: '', project: 'old/gone' })));
  await w.reload();
  await w.locator('.side .rvproject').waitFor();
  await side.getByText('0 of 3').waitFor();
  assert.deepEqual(await options(), ['All projects', 'old/gone (0)', 'team/app (3)']);
  assert.equal(await project.inputValue(), 'old/gone');
  await project.selectOption('');
  await side.getByText('3 merge requests').waitFor();
  assert.equal(await w.evaluate(() => JSON.parse(window.localStorage.getItem('reviewFilter')).project), '');
  // a filter kept by 0.3.18 (a list of projects): its one project is kept
  await w.evaluate(() => window.localStorage.setItem('reviewFilter', JSON.stringify({ scope: 'all', text: '', projects: ['team/app'] })));
  await w.reload();
  await w.locator('.side .rvproject').waitFor();
  assert.equal(await project.inputValue(), 'team/app');
  await project.selectOption('');

  // choosing a merge request far down the list does not move the list back to its top
  // low enough for the list to scroll, high enough for a whole row to show in it (a focused row half out of
  // sight is brought into view by the browser – a move that is not the list losing its place)
  // what the panel showed, frame by frame from the resize on (window height, the list's place and room, its rows and
  // first line, the panel, a list drawn anew): said if the list does not scroll or loses its place
  await w.evaluate(() => {
    const rec = (window.__sideRec = []);
    const t0 = window.performance.now();
    let last = '';
    let list;
    const look = () => {
      const e = document.querySelector('.side .scroll');
      const now = JSON.stringify([window.innerHeight, e?.scrollTop ?? -1, e ? e.scrollHeight - e.clientHeight : -1, e?.querySelectorAll('a.item').length ?? -1, e?.firstElementChild?.textContent?.slice(0, 60), document.querySelector('.side')?.dataset.place, e === list ? '' : 'drawn anew']);
      list = e;
      if (now !== last && rec.length < 200) rec.push(`${Math.round(window.performance.now() - t0)} ms ${now}`);
      last = now;
      if (!window.__sideRecDone) window.requestAnimationFrame(look);
    };
    look();
  });
  const sideRec = () => w.evaluate(() => window.__sideRec.join(' · ')).catch((e) => `not read: ${e.message}`);
  await w.setViewportSize({ width: 1440, height: 480 });
  // found and measured in one step: a list found first and measured after it was drawn anew is a list no longer on
  // the page ("0 of 0", while every frame showed it in its place)
  const listTop = () => w.evaluate(() => { const e = document.querySelector('.side .scroll'); return e ? [e.scrollTop, e.scrollHeight - e.clientHeight] : [0, 0]; });
  // the whole list drawn first (it is drawn again when the merge requests come)
  // scrolled to its end and measured in one step; what the panel shows is kept for the message if it does not scroll
  const scrolled = await w.waitForFunction(() => {
    const e = document.querySelector('.side .scroll');
    if (!e || e.scrollHeight <= e.clientHeight) return false;
    e.scrollTop = e.scrollHeight;
    return e.scrollTop > 0 ? [e.scrollTop, e.scrollHeight - e.clientHeight] : false;
  }, null, { timeout: 10_000 }).then((x) => x.jsonValue()).catch(async () => {
    const seen = await w.evaluate(() => ({ height: window.innerHeight, lists: document.querySelectorAll('.side .scroll').length, text: document.querySelector('.side .scroll')?.textContent?.slice(0, 200), loads: window.performance.getEntriesByType('navigation').length }));
    throw new Error(`the list does not scroll in this window: ${JSON.stringify(seen)} – ${await sideRec()}`);
  });
  const [was, room] = scrolled;
  if (!(room > 0 && was > 0)) assert.fail(`the list scrolls in this window (${was} of ${room}) – ${await sideRec()}`);
  await side.locator('a.item').last().click();
  await w.locator('.issuehead h1').waitFor();
  await side.locator('a.item.on').waitFor();
  // as far down as before (or as far as the list now goes)
  const [nowTop, nowRoom] = await listTop();
  if (!(nowTop > 0 && nowTop === Math.min(was, nowRoom))) assert.fail(`the list kept its place (${nowTop} of ${nowRoom}, was ${was}) – ${await sideRec()}`);
  await w.evaluate(() => (window.__sideRecDone = true));
  await w.setViewportSize({ width: 1440, height: 900 });
  await go('#/review');

  // a reviewed one: the comments in order, each with its place and its replies
  await side.locator('a.item', { hasText: 'Add a readme' }).click();
  await w.locator('.issuehead h1', { hasText: 'Add a readme' }).waitFor();
  await w.locator('.issuehead .pill', { hasText: 'Reviewed' }).waitFor();
  const ds = w.locator('.rvd');
  await ds.first().waitFor();
  assert.deepEqual(await ds.locator('.rvloc').allTextContents(), ['README.md:3', 'General']);
  assert.deepEqual(await ds.first().locator('.rvnote').evaluateAll((els) => els.map((e) => [e.classList.contains('reply'), e.querySelector('.rvwho b').textContent, e.querySelector('.rvbody').textContent.trim()])), [[false, 'Ayşe', 'Bir cümle daha iyi olur.'], [true, 'Test User', 'Ekledim.']]);
  assert.equal(await ds.nth(1).locator('.rvbody b').textContent(), 'tamam', 'a comment is shown as Markdown');
  // a comment keeps its own look – the rows of the person's review notes are another thing
  assert.deepEqual(await ds.first().locator('.rvnote').first().evaluate((e) => [window.getComputedStyle(e).flexDirection, window.getComputedStyle(e).paddingLeft, window.getComputedStyle(e).alignItems]), ['column', '0px', 'normal']);
  // the lines the comment stands on, as on the merge request's page: both line numbers, the commented line last and marked
  const hunk = ds.first().locator('.rvhunk .dl');
  assert.ok(await hunk.count() >= 1);
  assert.deepEqual(await hunk.last().evaluate((e) => [e.classList.contains('at'), e.classList.contains('add'), [...e.querySelectorAll('.ln')].map((x) => x.textContent), e.querySelector('.dm').textContent]), [true, true, ['', '3'], '+']);
  assert.equal(await ds.nth(1).locator('.rvhunk').count(), 0, 'a general comment has no lines');
  // the place is the comment's link on the server
  assert.equal(await ds.first().locator('a.rvloc').getAttribute('href'), 'https://gitlab.local/team/app/-/merge_requests/2#note_1');
  await ds.first().locator('a.rvloc').click();
  assert.ok((await app.evaluate(() => globalThis.__kurultayOpened)).includes('https://gitlab.local/team/app/-/merge_requests/2#note_1'));
  assert.match(await w.locator('.issuehead h1').textContent(), /Add a readme/, 'the app stays on the merge request');
  await shot('48-review-comments');

  // an unreviewed one: nothing to show but the way to review it
  await side.locator('a.item', { hasText: 'Implement clamp' }).click();
  await w.locator('.issuehead .pill', { hasText: 'Unreviewed' }).waitFor();
  await w.getByText('Nobody has commented on this merge request yet.').waitFor();
  assert.equal(await w.locator('.rvd').count(), 0);
  // the agent of the review: the one of the settings unless another is picked
  const mrPick = w.getByLabel('Agent for this review', { exact: true });
  await mrPick.locator('option').nth(1).waitFor({ state: 'attached' });
  assert.deepEqual(await mrPick.locator('option').allTextContents(), ['OpenCode', 'Qwen Code', 'Claude Code']);
  assert.equal(await mrPick.inputValue(), 'opencode');
  // and its model: Auto (the best free one), or one by name – the review works on the one picked
  const modelPick = w.getByLabel('Model for this review', { exact: true });
  // the screen may draw the menu again (it is filled when the models are read): found and read in one script
  const opts = await w.waitForFunction(() => {
    const o = [...(document.querySelector('select[aria-label="Model for this review"]')?.options ?? [])].map((x) => x.textContent);
    return o.length === 3 ? o : undefined;
  }, undefined, { polling: 50 });
  assert.deepEqual(await opts.jsonValue(), ['Auto model (mock-coder-strong)', 'mock-coder-strong', 'mock-coder-weak']);
  assert.equal(await modelPick.inputValue(), '');
  await modelPick.selectOption('mock-coder-strong');
  // a note for the review, in the box under the middle: listed, given to the review when it starts
  const notesBox = w.locator('.rvnotes');
  await notesBox.getByLabel('Add a note to the review').fill('Look at the bounds of clamp first');
  await notesBox.getByRole('button', { name: 'Add note', exact: true }).click();
  await notesBox.locator('.rvpnote', { hasText: 'Look at the bounds of clamp first' }).waitFor();
  await notesBox.getByLabel('Add a note to the review').fill('A note to delete');
  await notesBox.getByLabel('Add a note to the review').press('Enter');
  await notesBox.locator('.rvpnote', { hasText: 'A note to delete' }).waitFor();
  await notesBox.locator('.rvpnote', { hasText: 'A note to delete' }).getByRole('button', { name: /Delete note/ }).click();
  await notesBox.locator('.rvpnote', { hasText: 'A note to delete' }).waitFor({ state: 'detached' });
  assert.equal(await notesBox.locator('.rvpnote').count(), 1);
  // a note added elsewhere (the service) shows up at once; what is being typed in the box stays while the screen is read again
  await notesBox.getByLabel('Add a note to the review').fill('typed, not sent');
  const rvId = await w.evaluate(() => decodeURIComponent(location.hash.replace(/^#\/review\//, '')));
  await w.evaluate((id) => window.kurultay.call('reviews.addNote', { id, text: 'From elsewhere' }), rvId);
  await notesBox.locator('.rvpnote', { hasText: 'From elsewhere' }).waitFor();
  assert.equal(await notesBox.getByLabel('Add a note to the review').inputValue(), 'typed, not sent');
  await notesBox.locator('.rvpnote', { hasText: 'From elsewhere' }).getByRole('button', { name: /Delete note/ }).click();
  await notesBox.locator('.rvpnote', { hasText: 'From elsewhere' }).waitFor({ state: 'detached' });
  const notesFile = () => JSON.parse(readFileSync(join(home, 'reviews', 'notes.json'), 'utf8'));
  assert.deepEqual(Object.values(notesFile()).flat().map((n) => n.text), ['Look at the bounds of clamp first'], 'kept on the disk');
  await shot('47b-review-note');
  const briefsBefore = reviewBriefs.length;
  await w.getByRole('button', { name: 'Review', exact: true }).click();
  // the review ends as a draft: the finding on its line, with the lines of the change and the suggestion
  const draft = w.locator('.rvsection[aria-label="Kurultay review"]');
  await draft.getByText('Draft – not on the merge request yet').waitFor({ timeout: 120_000 });
  const brief = reviewBriefs.slice(briefsBefore).find((b) => /Title: Implement clamp/.test(b)) ?? '';
  assert.match(brief, /Notes from the person who asked for this review – follow them[^\n]*\n- Look at the bounds of clamp first/, 'the review got the note');
  assert.doesNotMatch(brief, /A note to delete|typed, not sent/);
  assert.equal(await notesBox.getByLabel('Add a note to the review').inputValue(), 'typed, not sent', 'what was typed stays while the review runs and the screen is read again and again');
  await notesBox.getByLabel('Add a note to the review').fill('');
  await w.locator('[data-agent]', { hasText: /^Test agent \(OpenCode\) 1\.0\.0$/ }).waitFor();
  const f = draft.locator('.rvf');
  await f.waitFor();
  assert.equal(await f.locator('.rvloc').textContent(), 'src/mathutil.js:3');
  assert.match(await f.locator('.rvbody').textContent(), /Üst sınır yerine min kullanılmış: clamp\(42, 0, 10\) 0 döner\./);
  assert.deepEqual(await f.locator('.rvcode .dl').evaluateAll((els) => els.map((e) => [e.querySelector('.ln').textContent, e.classList.contains('add'), e.classList.contains('at')])), [['1', false, false], ['2', false, false], ['3', true, true], ['4', false, false]]);
  assert.match(await f.locator('.rvsug').textContent(), /Suggested\s*.*return Math\.min\(Math\.max\(value, min\), max\);/s);
  assert.equal(await f.getByLabel('Severity').inputValue(), 'major');
  assert.equal(await draft.getByLabel('Summary').inputValue(), 'clamp eklendi; üst sınır yanlış.');
  await draft.locator('.rvfacts .chip', { hasText: /^mock-coder-strong$/ }).waitFor();
  // the summary box is as tall as its text when the review ends – and follows it as it grows, and the window's width
  const sum = draft.getByLabel('Summary');
  // (the screen is drawn again while a review ends, and a box that has just been replaced is 0 px high: found and measured in one script, once it has its size)
  const fits = async () => (await w.waitForFunction(() => {
    const el = document.querySelector('.rvsection textarea[aria-label="Summary"]');
    return el?.dataset.fitted && el.clientHeight ? { h: el.clientHeight, s: el.scrollHeight } : undefined;
  }, undefined, { polling: 50 })).jsonValue();
  let box = await fits();
  assert.ok(box.s <= box.h + 1, `no scroll in the summary: ${JSON.stringify(box)}`);
  const short = box.h;
  assert.ok(short <= 70, `one line of summary gets a box of one line, not of four: ${short}px`);
  assert.ok((await w.getByLabel('Model for this review', { exact: true }).evaluate((el) => el.getBoundingClientRect().width)) <= 240, 'the model menu is as wide as a name needs');
  await sum.fill(Array.from({ length: 4 }, (_, i) => `Satır ${i + 1}: ${'bu özetin uzun bir satırı, dar bir pencerede daha çok kırılır; '.repeat(4)}`).join('\n'));
  // the screen refreshed while the summary is typed in (a change of the review, the queue): the text stays (was: the saved one came back)
  const typedIn = await sum.elementHandle();
  await w.evaluate(() => window.kurultay.call('jira.queue.remove', { key: 'NOT-QUEUED-1' }));
  await w.waitForTimeout(500);
  assert.deepEqual(await typedIn.evaluate((e) => [e.isConnected, document.activeElement === e]), [true, true], 'the box being typed in stays, with the focus');
  assert.match(await sum.inputValue(), /^Satır 1: /, 'the text being typed is kept');
  box = await fits();
  assert.ok(box.h > short + 50 && box.s <= box.h + 1, `grown with the text: ${short} → ${JSON.stringify(box)}`);
  const tall = box.h;
  try {
    // narrower (zoomed in: fewer CSS pixels across) – the lines wrap more and the box follows
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.4));
    await w.waitForFunction((t) => document.querySelector('.rvsection textarea[aria-label="Summary"]').clientHeight > t, tall);
    box = await fits();
    assert.ok(box.s <= box.h + 1, 'narrower: the wrapped lines still fit');
  } finally {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1));
  }
  await sum.fill('clamp eklendi; üst sınır yanlış.');
  await w.waitForFunction((t) => document.querySelector('.rvsection textarea[aria-label="Summary"]').clientHeight <= t + 1, short).catch(async (e) => {
    // what the box came to (once seen on Windows after the zoom went back): its size, the zoom, the width it was fitted at
    const at = await sum.evaluate((el) => ({ h: el.clientHeight, s: el.scrollHeight, w: el.clientWidth, style: el.style.height, dpr: window.devicePixelRatio, fitted: el.dataset.fitted }));
    const zoom = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getZoomFactor());
    e.message += `\nshort ${short}px; the box: ${JSON.stringify(at)}; zoom ${zoom}`;
    throw e;
  });
  await sum.press('Tab');
  assert.match(await draft.locator('.rvfacts').textContent(), /JavaScript.*review-general/);
  await w.locator('.issuehead .pill', { hasText: 'Draft – not published' }).waitFor();
  await side.locator('.day[data-group="draft"]').waitFor();
  assert.deepEqual(await groups(), ['Draft – not published 1', 'Unreviewed 1', 'Reviewed 1']);
  assert.equal(mrPosts.length, 0, 'a draft: nothing went to GitLab');
  await shot('49-review-draft');
  await designCheck('a review draft');

  // copied as Markdown: the whole draft with its summary, or one finding
  const clip = () => app.evaluate(({ clipboard }) => clipboard.readText());
  await draft.getByRole('button', { name: 'Copy review' }).click();
  await toast(/The review is on the clipboard/);
  assert.match(await clip(), /^# Review: team\/app!1 – [^\n]+\n\nclamp eklendi; üst sınır yanlış\.\n\n## src\/mathutil\.js:3 – \w+\n\n[\s\S]+\n\nSuggested:\n\n```\w+\n {2}return Math\.min\(Math\.max\(value, min\), max\);\n```\n$/);
  await f.getByRole('button', { name: 'Copy the finding on src/mathutil.js:3' }).click();
  await toast(/The finding is on the clipboard/);
  assert.match(await clip(), /^## src\/mathutil\.js:3 – \w+\n\n[\s\S]+```$/);
  assert.equal(mrPosts.length, 0, 'copying sends nothing');

  // edit the finding, then publish
  await f.getByRole('button', { name: 'Edit' }).click();
  await f.getByRole('textbox', { name: 'Comment' }).fill('Üst sınır yerine `min` kullanılmış.');
  await f.getByRole('button', { name: 'Save' }).click();
  await f.locator('.rvbody', { hasText: /^Üst sınır yerine min kullanılmış\.$/ }).waitFor();
  await f.getByLabel('Severity').selectOption('blocker');
  await w.locator('.rvf.sev-blocker').waitFor();
  await draft.getByRole('button', { name: 'Publish 1 comment' }).click();
  await toast(/The review is on the merge request/);
  await w.locator('.issuehead .pill', { hasText: 'Reviewed' }).waitFor();
  assert.deepEqual(mrPosts.map((p) => [p.iid, p.kind, p.position?.new_path, p.position?.new_line, p.position?.head_sha]), [[1, 'line', 'src/mathutil.js', 3, MRS[1].sha], [1, 'note', undefined, undefined, undefined]]);
  assert.match(mrPosts[0].body, /^\*\*Blocker:\*\* Üst sınır yerine `min` kullanılmış\.\n\n```suggestion:-0\+0\n {2}return Math\.min\(Math\.max\(value, min\), max\);\n```\n\n<sub>— Kurultay<\/sub>$/);
  assert.match(mrPosts[1].body, /^## Kurultay review\n\nclamp eklendi; üst sınır yanlış\./);
  // what was published is in the conversation now, marked as Kurultay's; the draft is gone
  await w.locator('.rvd .chip', { hasText: 'Kurultay' }).first().waitFor();
  assert.deepEqual(await w.locator('.rvd .rvloc').allTextContents(), ['src/mathutil.js:3', 'General']);
  assert.equal(await w.locator('.rvf').count(), 0);
  await w.getByText(/Reviewed by Kurultay .* at commit/).waitFor();
  assert.deepEqual(await groups(), ['Unreviewed 1', 'Reviewed 2']);
  // published: the whole review is copied from its line on top, one comment from the conversation
  await w.getByRole('button', { name: 'Copy review' }).click();
  await toast(/The review is on the clipboard/);
  assert.match(await clip(), /## src\/mathutil\.js:3 – Blocker\n\nÜst sınır yerine `min` kullanılmış\./);
  await w.locator('.rvd').getByRole('button', { name: 'Copy the finding on src/mathutil.js:3' }).click();
  await toast(/The finding is on the clipboard/);
  assert.match(await clip(), /^## src\/mathutil\.js:3\n\n\*\*Blocker:\*\* Üst sınır yerine `min` kullanılmış\./);
  assert.doesNotMatch(await clip(), /<sub>/, 'without the mark Kurultay puts under its comments');
  await shot('50-review-published');

  // through the queue: reviewed when its turn comes, and published at once
  await side.locator('a.item', { hasText: 'One more test' }).click();
  await w.locator('.issuehead h1', { hasText: 'One more test' }).waitFor();
  await w.getByRole('button', { name: 'Add to queue' }).click();
  await toast(/In the queue/);
  await go('#/queue');
  const done = w.locator('.qlist[aria-label="Done"] .qrow', { hasText: 'team/app!3' });
  const paused = w.getByRole('button', { name: 'Go on' });
  if (await paused.isVisible().catch(() => false)) await paused.click();
  await done.waitFor({ timeout: 120_000 });
  assert.match(await done.textContent(), /Reviewed – 1 comment/);
  assert.deepEqual(mrPosts.slice(2).map((p) => [p.iid, p.kind]), [[3, 'line'], [3, 'note']]);
  await done.locator('a.qmain').click();
  await w.locator('.issuehead h1', { hasText: 'One more test' }).waitFor();
  await w.locator('.issuehead .pill', { hasText: 'Reviewed' }).waitFor();
});

test('review: while it runs – its progress and Stop; the draft of a stopped one is thrown away; a review that fails says why; new commits after a review; a server that does not answer; a review in the queue', async () => {
  openMr(4, 'docs/notes', { 'NOTES.md': '# Notes\n\nOne note.\n' }, 'Slow one');
  await go('#/review');
  const side = w.locator('.side');
  // a merge request opened since the list was read: Refresh shows it
  await side.getByRole('button', { name: 'Refresh merge requests' }).click();
  await side.getByText('4 merge requests').waitFor({ timeout: 30_000 });
  await side.locator('a.item', { hasText: 'Slow one' }).click();
  await w.locator('.issuehead h1', { hasText: 'Slow one' }).waitFor({ timeout: 30_000 });

  // running: the phase, the findings so far (not to be changed yet), Stop in place of Review
  let letGo = () => {};
  reviewHeld = new Promise((r) => (letGo = r));
  slowReview = 'hold';
  await w.getByRole('button', { name: 'Review', exact: true }).click();
  const run = w.locator('[aria-label="Review progress"]');
  await run.getByText('1 finding so far').waitFor({ timeout: 120_000 });
  assert.match(await run.locator('.rvphase b').textContent(), /^Reviewing/);
  // what it waits for, and how long: counted on by the screen itself, the rest of it stays as it is
  await run.locator('.rvnow', { hasText: 'Waiting for the model …' }).waitFor({ timeout: 30_000 });
  const waited = async () => /^(?:(\d+)m )?(\d+)s$/.exec(await run.locator('[data-waited]').textContent()).slice(1).reduce((n, x) => n * 60 + Number(x ?? 0), 0);
  const stopIt = await run.getByRole('button', { name: 'Stop', exact: true }).elementHandle();
  const s = await waited();
  for (const end = Date.now() + 30_000; (await waited()) < s + 2;) {
    assert.ok(Date.now() < end, 'the seconds go on');
    await w.waitForTimeout(200);
  }
  assert.ok(await stopIt.evaluate((e) => e.isConnected), 'Stop is the same button');
  await w.locator('.issuehead .pill', { hasText: 'Reviewing' }).waitFor();
  const draft = w.locator('.rvsection[aria-label="Kurultay review"]');
  await draft.getByRole('heading', { name: 'Findings so far' }).waitFor();
  const f = draft.locator('.rvf');
  assert.equal(await f.locator('.rvloc').textContent(), 'NOTES.md:2');
  assert.equal(await f.getByRole('button', { name: 'Edit' }).count(), 0, 'a finding of a running review is not edited');
  assert.equal(await f.getByLabel('Severity').isDisabled(), true);
  assert.equal(await draft.getByRole('button', { name: /^Publish/ }).count(), 0);
  assert.equal(await w.getByRole('button', { name: 'Review', exact: true }).count(), 0);
  await side.locator('a.item', { hasText: 'Slow one' }).locator('[title^="being reviewed"]').waitFor();
  await shot('53-review-running');
  await w.getByRole('button', { name: 'Stop', exact: true }).click();
  letGo();
  // stopped: what it found is a draft, with what happened; nothing was sent
  await draft.getByRole('heading', { name: 'Draft – not on the merge request yet' }).waitFor({ timeout: 60_000 });
  assert.match(await draft.locator('.rverr').textContent(), /stopped/);
  await w.locator('.issuehead .pill', { hasText: 'Draft – not published' }).waitFor();
  assert.equal(await run.count(), 0);
  const posts = mrPosts.length;
  // the draft is thrown away after a question
  await draft.getByRole('button', { name: 'Discard', exact: true }).click();
  const dialog = w.getByRole('alertdialog');
  await dialog.getByText('Throw this draft away?').waitFor();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await draft.waitFor();
  // its only finding taken out: nothing is left of the stopped review – no draft, nothing to publish, and gone without a question
  await f.getByRole('button', { name: 'Remove the comment on NOTES.md:2' }).click();
  await f.waitFor({ state: 'detached' });
  const stoppedEmpty = async () => {
    await draft.getByRole('heading', { name: 'The review was stopped', exact: true }).waitFor({ timeout: 60_000 });
    await draft.getByText('It was stopped before it found anything: there is nothing to publish. Review again starts it from the beginning.').waitFor();
    assert.equal(await draft.getByRole('button', { name: /^Publish/ }).count(), 0);
    assert.equal(await draft.getByLabel('Summary').count(), 0);
    await w.locator('.issuehead .pill', { hasText: 'Unreviewed' }).waitFor();
    await w.getByRole('button', { name: 'Review again' }).waitFor();
    await side.locator('.day[data-group="draft"]').waitFor({ state: 'detached' });
  };
  await stoppedEmpty();
  await draft.getByRole('button', { name: 'Discard', exact: true }).click();
  await w.getByText('Nobody has commented on this merge request yet.').waitFor();
  assert.equal(await dialog.count(), 0);
  // … and one that is stopped before it found anything is that from the start
  const heldReview = async (how, button) => {
    slowReview = how;
    reviewHeld = new Promise((r) => (letGo = r));
    await w.getByRole('button', { name: button, exact: true }).click();
    // (its log is empty: what it does is said all the same)
    if (how === 'silent') {
      await run.locator('.rvphase b', { hasText: 'Reviewing' }).waitFor({ timeout: 120_000 });
      await run.locator('.rvnow', { hasText: 'Thinking …' }).waitFor({ timeout: 30_000 });
      assert.equal(await run.locator('.rvact').count(), 0);
      await shot('53-review-thinking');
    }
    else await run.getByText('1 finding so far').waitFor({ timeout: 120_000 });
    await w.getByRole('button', { name: 'Stop', exact: true }).click();
    letGo();
    await run.waitFor({ state: 'detached', timeout: 60_000 });
  };
  await heldReview('silent', 'Review');
  await stoppedEmpty();
  await shot('53-review-stopped');

  // a draft: what the second look took out is under a closed line, with the reason; the closing word does not count it
  slowReview = 'left out';
  await w.getByRole('button', { name: 'Review again' }).click();
  await draft.getByRole('heading', { name: 'Draft – not on the merge request yet' }).waitFor({ timeout: 120_000 });
  assert.equal(await draft.getByLabel('Summary').inputValue(), 'Bir not eklendi.');
  assert.deepEqual(await draft.locator('.rvf .rvloc').allTextContents(), ['NOTES.md:2']);
  const out = draft.locator('[data-left-out]');
  assert.deepEqual([await out.locator('summary').textContent(), await out.evaluate((e) => e.open)], ['1 finding left out by the second look', false]);
  await out.locator('summary').click();
  assert.equal(await out.locator('li').innerText().then((t) => t.replace(/\s+/g, ' ').trim()), 'NOTES.md:1 · Major Bu başlığın altında hiç not yok. Left out because: One note. satırı başlığın altında duruyor');
  await shot('53-review-left-out');
  // the person writes in the draft; Review again, stopped before it found anything: the draft is there as they left it, and it is said
  const edit = async (text) => {
    await draft.locator('.rvf').getByRole('button', { name: 'Edit' }).click();
    await draft.locator('.rvf').getByLabel('Comment', { exact: true }).fill(text);
    await draft.locator('.rvf').getByRole('button', { name: 'Save' }).click();
    await draft.locator('.rvf .rvbody', { hasText: text }).waitFor();
  };
  await edit('Benim notum.');
  await heldReview('silent', 'Review again');
  await draft.locator('[data-newer]', { hasText: 'The new review was stopped before it found anything – this is the draft from before it, as you left it.' }).waitFor({ timeout: 60_000 });
  await draft.getByRole('heading', { name: 'Draft – not on the merge request yet' }).waitFor();
  assert.equal(await draft.locator('.rvf .rvbody').innerText(), 'Benim notum.');
  await draft.getByRole('button', { name: 'Publish 1 comment' }).waitFor();
  await shot('53-review-draft-back');
  // stopped after it found something: that is shown, and Discard brings the draft back
  await heldReview('hold', 'Review again');
  await draft.locator('[data-older]').waitFor({ timeout: 60_000 });
  assert.match(await draft.locator('.rvf .rvbody').innerText(), /Bu not eksik\./);
  await shot('53-review-new-stopped');
  await draft.getByRole('button', { name: 'Discard', exact: true }).click();
  await dialog.getByText(/The draft from before it comes back\./).waitFor();
  await dialog.getByRole('button', { name: 'Discard', exact: true }).click();
  await draft.locator('.rvf .rvbody', { hasText: 'Benim notum.' }).waitFor();
  assert.equal(await draft.locator('[data-newer], [data-older]').count(), 0);
  await draft.getByRole('button', { name: 'Discard', exact: true }).click();
  await dialog.getByRole('button', { name: 'Discard', exact: true }).click();
  await w.getByText('Nobody has commented on this merge request yet.').waitFor();
  await w.locator('.issuehead .pill', { hasText: 'Unreviewed' }).waitFor();
  assert.equal(mrPosts.length, posts);

  // a reviewer that says nothing: the review failed, with the reason; nothing to publish, Review tries again
  slowReview = 'fail';
  await w.getByRole('button', { name: 'Review', exact: true }).click();
  await draft.getByRole('heading', { name: 'The review failed' }).waitFor({ timeout: 120_000 });
  assert.ok((await draft.locator('.rverr').textContent()).trim().length > 10);
  assert.equal(await draft.getByRole('button', { name: /^Publish/ }).count(), 0);
  assert.equal(await draft.getByLabel('Summary').count(), 0);
  await w.locator('.issuehead .pill', { hasText: 'Unreviewed' }).waitFor();
  await w.getByRole('button', { name: 'Review again' }).waitFor();
  await shot('54-review-failed');

  // in the queue: its place on the button, no review by hand beside it; stopped from the queue's screen, the queue waits
  slowReview = 'hold';
  reviewHeld = new Promise((r) => (letGo = r));
  holdQueue();
  await w.getByRole('button', { name: 'Add to queue' }).click();
  await toast(/In the queue/);
  const queued = w.getByRole('button', { name: /Queued #2/ });
  await queued.waitFor();
  assert.equal(await w.getByRole('button', { name: 'Review again' }).isDisabled(), true);
  await queued.click();
  await toast(/The review is off the queue/);
  await w.getByRole('button', { name: 'Add to queue' }).click();
  await queued.waitFor();
  await letQueueGo();
  await go('#/queue');
  const row = w.locator('.qlist .qrow', { hasText: 'team/app!4' }).first();
  await row.waitFor();
  assert.match(await row.locator('.qt').textContent(), /^Review: Slow one$/);
  assert.match(await w.locator('.toolbar b').first().textContent(), /1 in the queue – 0 issues, 1 review · paused/);
  await w.getByRole('button', { name: 'Go on' }).click();
  await row.locator('.pill', { hasText: 'Running' }).waitFor({ timeout: 60_000 });
  await w.waitForFunction(async () => ((await window.kurultay.call('reviews.get', { id: '7!4' })).review?.findings.length ?? 0) === 1, null, { timeout: 120_000 });
  await row.getByRole('button', { name: 'Stop' }).click();
  letGo();
  await w.getByRole('button', { name: 'Go on' }).waitFor({ timeout: 60_000 });
  assert.equal(mrPosts.length, posts, 'a stopped review of the queue sends nothing');
  await row.getByRole('button', { name: 'Remove team/app!4 from the queue' }).click();
  await w.locator('.qlist .empty', { hasText: 'Nothing in the queue' }).waitFor();
  await w.locator('main').getByRole('button', { name: 'Pause', exact: true, disabled: true }).waitFor({ timeout: 5000 });
  await w.evaluate(() => window.kurultay.call('reviews.discard', { id: '7!4' }));

  // new commits on a merge request Kurultay reviewed: its own group, and its comments are of an earlier commit
  moveMr(1, { 'src/mathutil.js': '// math utilities\nexport function clamp(value, min, max) {\n  return Math.min(Math.max(value, min), max);\n}\n' }, 'Fix the upper bound');
  await go('#/review/7!1');
  await side.getByRole('button', { name: 'Refresh merge requests' }).click();
  await side.locator('.day[data-group="changed"]').waitFor({ timeout: 30_000 });
  await w.locator('.issuehead h1', { hasText: 'Implement clamp' }).waitFor();
  await w.locator('.issuehead .pill', { hasText: 'Changed since review' }).waitFor({ timeout: 30_000 });
  // the list is beside it: no link back to it in the head
  assert.equal(await w.locator('.issuehead a').count(), 0, 'no "← Review"');
  await w.getByText(/Reviewed by Kurultay .* at commit [0-9a-f]{10} – the merge request has new commits since\./).waitFor();
  assert.deepEqual(await w.locator('.rvd').evaluateAll((els) => els.map((e) => [e.querySelector('.rvloc').textContent, [...e.querySelectorAll('.chip')].map((c) => c.textContent)])), [['src/mathutil.js:3', ['Kurultay', 'earlier commit', 'Not answered']], ['General', ['Kurultay']]], 'its finding can go to Fix with AI, its closing note not');
  await w.getByRole('button', { name: 'Review the changes' }).waitFor();
  await shot('55-review-changed');

  // the server does not answer: the list stays as it was read, with the reason
  gitlabDown = true;
  await go('#/review');
  await side.getByRole('button', { name: 'Refresh merge requests' }).click();
  const note = side.locator('.note', { hasText: 'HTTP 503' });
  await note.waitFor({ timeout: 30_000 });
  assert.equal(await side.locator('a.item').count(), 4);
  gitlabDown = false;
  await side.getByRole('button', { name: 'Refresh merge requests' }).click();
  await note.waitFor({ state: 'detached', timeout: 30_000 });
  // the screen without a merge request: how many there are of each kind
  assert.deepEqual(await w.locator('.page .chip[data-count]').allTextContents(), ['Reviewing: 0', 'Draft – not published: 0', 'Unreviewed: 1', 'Changed since review: 1', 'Reviewed: 2']);
  assert.deepEqual(errors, []);
});

test('review, Local: a project open here – what is not committed, its findings under the lines; Apply and Fix with AI go on in the project; Discard, Skip; committed and pushed, the review is done', async () => {
  // a git project with work not committed: a changed file and a new one
  const lp = write(tmp('k-ui-local-'), { 'src/mathutil.js': '// math utilities\nexport function clamp(value, min, max) {\n  return value;\n}\n', 'test.js': 'console.log("ok");\n' });
  git(lp, 'init', '-q', '-b', 'dev');
  git(lp, '-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.');
  git(lp, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'one');
  const lserver = join(tmp('k-ui-local-srv-'), 'srv.git');
  git(dirname(lserver), 'init', '-q', '--bare', '-b', 'dev', lserver);
  git(lp, 'config', 'user.name', 't');
  git(lp, 'config', 'user.email', 't@t');
  git(lp, 'remote', 'add', 'origin', lserver);
  git(lp, 'push', '-q', '-u', 'origin', 'dev');
  git(lp, 'checkout', '-q', '-b', 'feature/x');
  writeFileSync(join(lp, 'src/mathutil.js'), WRONG_CLAMP);
  writeFileSync(join(lp, 'src/extra.js'), 'export const extra = 1;\n');
  await w.evaluate((p) => window.kurultay.call('projects.add', { path: p }), lp);
  const name = lp.split(/[\\/]/).pop();
  await go('#/review');
  const side = w.locator('.side');
  // GitLab | Local on top: a choice of two, not a list
  const tabs = side.getByRole('tablist', { name: 'What to review' });
  assert.deepEqual(await tabs.getByRole('tab').allTextContents(), ['Git', 'Local']);
  assert.equal(await tabs.getByRole('tab', { name: 'Git' }).getAttribute('aria-selected'), 'true');
  await tabs.getByRole('tab', { name: 'Local' }).click();
  // Local: no filters, the projects open here with their branch and changed files
  assert.equal(await side.locator('.rvfilter').count(), 0, 'no filters for local projects');
  const row = side.locator(`a.item[data-local="${lp.replace(/\\/g, '\\\\')}"]`);
  await row.waitFor();
  assert.match(await row.textContent(), new RegExp(`${name}feature/x · 2 changed files`));
  await w.getByRole('heading', { name: 'Review – local' }).waitFor();
  assert.equal(await w.evaluate(() => JSON.parse(window.localStorage.getItem('reviewFilter')).source), 'local', 'kept for the next time');
  await row.click();
  const scope = w.getByRole('radiogroup', { name: 'What to review' });
  assert.equal(await scope.getByLabel('What is not committed').isChecked(), true, 'what is not committed, by default');
  assert.equal(await w.getByLabel('Compare with').isDisabled(), true);
  await scope.getByLabel('This branch, against').check();
  assert.equal(await w.getByLabel('Compare with').isDisabled(), false);
  assert.equal(await w.getByLabel('Compare with').inputValue(), 'dev');
  await scope.getByLabel('What is not committed').check();
  // the agent of this review: the one of the settings, or another for this one
  const agentPick = w.getByLabel('Agent for this review', { exact: true });
  await agentPick.locator('option').nth(1).waitFor({ state: 'attached' });
  assert.equal(await agentPick.inputValue(), 'opencode');
  await agentPick.selectOption('qwen');
  assert.equal(await w.locator('.issuehead a').count(), 0, 'no "← Review" on a local review either');
  // a note on the local review too: the same box under the middle
  await w.locator('.rvnotes').getByLabel('Add a note to the review').fill('Check the rounding');
  await w.locator('.rvnotes').getByRole('button', { name: 'Add note', exact: true }).click();
  await w.locator('.rvnotes .rvpnote', { hasText: 'Check the rounding' }).waitFor();
  const localBefore = reviewBriefs.length;
  await w.getByRole('button', { name: 'Review', exact: true }).click();
  // the findings under their lines, the files of the change with both line numbers
  const f1 = w.locator('.lrf[data-finding="f1"]');
  await f1.waitFor({ timeout: 60_000 });
  await w.locator('.issuehead .pill', { hasText: 'Findings open' }).waitFor({ timeout: 60_000 });
  await w.locator('[data-agent]', { hasText: /^Test agent \(Qwen Code\) 1\.0\.0$/ }).waitFor();
  assert.match(reviewBriefs.slice(localBefore).join('\n'), /Notes from the person who asked for this review[^\n]*\n- Check the rounding/, 'the local review got its note');
  const math = w.locator('details.lrfilebox[data-file="src/mathutil.js"]');
  assert.equal(await math.evaluate((e) => e.open), true);
  assert.equal(await math.locator('.lrdiff .dl.add + .lrnotes .lrf[data-finding="f1"]').count(), 1, 'the finding stands under its line');
  assert.equal(await math.locator('.dl.del').count(), 1);
  assert.match(await f1.textContent(), /Majorsrc\/mathutil\.js:3/);
  // a finding in the diff is text, not code: the app's font, the code of its fix in the code font
  assert.match(await f1.locator('.rvbody').evaluate((e) => e.ownerDocument.defaultView.getComputedStyle(e).fontFamily), /^Inter/);
  assert.match(await f1.locator('.rvsug pre, .rvsug code').first().evaluate((e) => e.ownerDocument.defaultView.getComputedStyle(e).fontFamily), /JetBrains Mono/);
  // code is shown as written: no ligatures (=> is not ⇒, === is not ≡) – in the diff too
  assert.deepEqual(await w.evaluate(() => [...document.querySelectorAll('.rvsug pre, .rvsug code, .lrdiff .dl')].slice(0, 6).map((e) => window.getComputedStyle(e).fontVariantLigatures).filter((x, i, a) => a.indexOf(x) === i)), ['none']);
  await w.locator('details.lrfilebox[data-file="src/extra.js"] .lrf[data-finding="f2"]').getByRole('button', { name: 'Fix with AI' }).waitFor();
  assert.equal(await f1.getByRole('button', { name: 'Fix with AI' }).count(), 0, 'a finding with a fix is applied, not sent');
  // … one whose fix would take its line away: the code is read in the comment, there is nothing to apply
  const adds = w.locator('.lrf[data-finding="f2"]');
  assert.equal((await adds.locator('.rvbody pre').innerText()).trim(), 'import assert from "node:assert";\nassert.ok(true);');
  assert.deepEqual([await adds.locator('.rvsug').count(), await adds.getByRole('button', { name: 'Apply', exact: true }).count()], [0, 0]);
  await w.getByRole('button', { name: 'Apply all (1)' }).waitFor();
  // one the second look could not settle: apart under the files, with its question and its lines, not under the change
  const f3 = w.locator('.lrf[data-finding="f3"]');
  assert.equal(await w.locator('.lrdiff .lrf[data-finding="f3"]').count(), 0);
  assert.equal(await w.locator('.rvunsure h3').textContent(), 'Not certain');
  assert.equal(await w.locator('.rvunsure ~ .lrf[data-finding="f3"]').count(), 1);
  assert.match(await f3.locator('.rvbody').innerText(), /^Bilerek mi böyle\?\s+Bu sabit başka yerde de tanımlı olabilir\.$/);
  assert.equal(await f3.locator('.chip.sev').count(), 0, 'a question has no severity');
  assert.equal(await f3.locator('.rvcode .dl.at').count(), 1);
  await f3.scrollIntoViewIfNeeded();
  await shot('49b-local-review-not-certain');
  await f1.scrollIntoViewIfNeeded();
  // copied as Markdown: every finding (one without a fix too), or one
  const clip = () => app.evaluate(({ clipboard }) => clipboard.readText());
  await w.getByRole('button', { name: 'Copy review' }).click();
  await toast(/The review is on the clipboard/);
  assert.match(await clip(), /^# Review: [^\n]+ – what is not committed\n[\s\S]*\n## src\/mathutil\.js:3 – Major\n[\s\S]*Suggested:\n\n```[\s\S]*\n## src\/extra\.js:\d+ – \w+\n[\s\S]*\n## src\/extra\.js:1 – Not certain\n\nBilerek mi böyle\?/);
  await f1.getByRole('button', { name: 'Copy the finding on src/mathutil.js:3' }).click();
  await toast(/The finding is on the clipboard/);
  assert.match(await clip(), /^## src\/mathutil\.js:3 – Major\n\n/);
  assert.doesNotMatch(await clip(), /extra\.js/);
  await shot('49-local-review');
  // Apply: the fix in the file, and on to the project – its Git tab, with what was applied in the conversation
  await f1.getByRole('button', { name: 'Apply', exact: true }).click();
  await toast(/^Applied in src\/mathutil\.js\.$/);
  await w.waitForFunction(() => location.hash.startsWith('#/s/'), undefined, { timeout: 20_000 });
  assert.match(readFileSync(join(lp, 'src/mathutil.js'), 'utf8'), /Math\.max\(value, min\), max\)/);
  const gp = w.locator('aside.details [data-git]');
  await gp.locator('.gfile', { hasText: 'src/mathutil.js' }).waitFor({ timeout: 20_000 });
  assert.equal(await gp.getByRole('button', { name: 'Branch: feature/x' }).count(), 1, 'the same folder, the same branch');
  assert.equal(git(lp, 'worktree', 'list').trim().split('\n').length, 1, 'no work tree');
  await w.locator('.turn .bubble', { hasText: 'Apply a fix of the local review' }).waitFor();
  assert.equal(await w.locator('.turn .fulllog').count(), 0, 'no steps of an agent: no log to open');
  const lrPart = w.locator('aside.details [data-local-review]');
  assert.match(await lrPart.textContent(), /Back to the review · 2 of 3 findings left/);
  await shot('49c-local-apply-in-the-project');
  await designCheck('the project after Apply');
  // the way back; Discard puts the fix back (asked first)
  await lrPart.getByRole('link', { name: 'Back to the review' }).click();
  await f1.locator('.pill', { hasText: 'Applied' }).waitFor();
  assert.equal(await w.getByRole('button', { name: /^Apply all/ }).count(), 0);
  // the change the Apply made is told to the screen a moment later: it brings nothing new, so the button stays the
  // same one – a click while it came was lost (Windows: the "Put back" question did not open)
  const discardBtn = w.locator('.rvsection').getByRole('button', { name: 'Discard', exact: true });
  await new Promise((r) => setTimeout(r, 500));
  await discardBtn.evaluate((e) => (e.dataset.same = '1'));
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal(await w.locator('.rvsection button[data-same="1"]').count(), 1, 'not drawn again');
  await discardBtn.click();
  const putBack = w.getByRole('alertdialog', { name: 'Put the applied fixes back?' });
  assert.match(await putBack.textContent(), /1 file goes back to how it was before the first fix\./);
  await putBack.getByRole('button', { name: 'Discard' }).click();
  await toast(/^Put back: 1 file\.$/);
  await f1.getByRole('button', { name: 'Apply', exact: true }).waitFor();
  assert.equal(readFileSync(join(lp, 'src/mathutil.js'), 'utf8'), WRONG_CLAMP);
  // Apply all: the same way
  await w.getByRole('button', { name: 'Apply all (1)' }).click();
  await toast(/^Applied 1 fix\.$/);
  await w.waitForFunction(() => location.hash.startsWith('#/s/'), undefined, { timeout: 20_000 });
  assert.match(readFileSync(join(lp, 'src/mathutil.js'), 'utf8'), /Math\.max\(value, min\), max\)/);
  await lrPart.getByRole('link', { name: 'Back to the review' }).click();
  // a finding without a fix: to the agent, in the same conversation of the project – weighed first, nothing changes
  const f2 = w.locator('.lrf[data-finding="f2"]');
  await f2.getByRole('button', { name: 'Fix with AI' }).click();
  await toast(/The agent weighs the finding first\./);
  await w.waitForFunction(() => location.hash.startsWith('#/s/'), undefined, { timeout: 20_000 });
  await w.locator('.turn .bubble', { hasText: 'A review of the changes not committed yet found this' }).waitFor();
  await w.getByText('I would take the file out – shall I?').waitFor({ timeout: 60_000 });
  // its turn ends (the head shows no state: nothing works any more under the conversation)
  await w.waitForFunction(() => document.querySelector('.turns .turn .meta') && !document.querySelector('.activity'), undefined, { timeout: 120_000 });
  assert.equal(existsSync(join(lp, 'src/extra.js')), true, 'nothing changed');
  await shot('49d-local-weighed-in-the-project');
  // the two that are left are not wanted after all: skipped (one of them taken back and skipped again)
  await lrPart.getByRole('link', { name: 'Back to the review' }).click();
  await f2.getByRole('button', { name: 'Skip', exact: true }).click();
  await f2.locator('.pill', { hasText: 'Skipped' }).waitFor();
  await f2.getByRole('button', { name: 'Take back' }).click();
  await f2.getByRole('button', { name: 'Skip', exact: true }).click();
  await f2.locator('.pill', { hasText: 'Skipped' }).waitFor();
  await f3.getByRole('button', { name: 'Skip', exact: true }).click();
  await f3.locator('.pill', { hasText: 'Skipped' }).waitFor();
  await shot('49e-local-skipped');
  // committed and pushed as any work of the project: the review is done and goes, the project can be reviewed anew
  await w.goBack();
  await lrPart.getByText('every finding is handled: once it is pushed, the review is done').waitFor({ timeout: 20_000 });
  await sideTab('Git');
  await gp.getByRole('button', { name: 'Stage all' }).click();
  await gp.getByLabel('Commit text', { exact: true }).fill('fix: clamp to max');
  await gp.getByRole('button', { name: 'Commit 2 files' }).click();
  // asked as in any session of the project
  const onX = w.getByRole('alertdialog', { name: 'Commit 2 files: on which branch?' });
  await onX.waitFor();
  assert.match(await onX.textContent(), /Stay on feature\/x/);
  await onX.getByRole('button', { name: 'Commit' }).click();
  await gp.locator('.gcommit', { hasText: 'fix: clamp to max' }).waitFor({ timeout: 20_000 });
  await gp.locator('[data-git-act="git.push"]').click();
  await gp.getByRole('status').filter({ hasText: /pushed feature\/x .*The local review is done\.$/ }).waitFor({ timeout: 30_000 });
  await lrPart.waitFor({ state: 'detached' });
  assert.equal(git(lserver, 'log', '-1', '--format=%s', 'feature/x').trim(), 'fix: clamp to max');
  await sideTab('Session');
  await go(`#/review/local/${encodeURIComponent(lp)}`);
  await w.getByText('Not reviewed yet. Choose what to look at and press Review.').waitFor({ timeout: 20_000 });
  // the GitLab tab: its filters again
  await go('#/review');
  await side.getByRole('tab', { name: 'Git', exact: true }).click();
  await side.locator('.rvfilter').waitFor();
  await w.evaluate((p) => window.kurultay.call('projects.remove', { path: p }), lp);
  assert.deepEqual(errors, []);
});

test('review, Local, of what the agent of a Jira issue wrote In project: Apply goes back to the issue\'s conversation; Commit asks there as always, and the push ends the review', async (t) => {
  const dir = join(tmp('k-ui-local-jira-'), 'store');
  git(tmpdir(), 'clone', '-q', '-b', 'main', pathToFileURL(bare).href, dir);
  git(dir, 'config', 'user.name', 'Person');
  git(dir, 'config', 'user.email', 'p@p');
  t.after(async () => {
    // (the next test counts what is in work: seen there, then gone)
    const row = w.locator('.side .wk[data-kind="jira"]', { hasText: 'ABC-23' });
    await go('#/new');
    await row.waitFor({ timeout: 10_000 }).catch(() => undefined);
    await w.evaluate(() => window.kurultay.call('jira.stop', { key: 'ABC-23' })).catch(() => undefined);
    await w.evaluate((p) => window.kurultay.call('projects.remove', { path: p }), dir);
    fake.issues.splice(fake.issues.findIndex((i) => i.key === 'ABC-23'), 1);
    await w.evaluate(async () => window.kurultay.call('jira.list', { refresh: true }));
    await row.waitFor({ state: 'detached', timeout: 30_000 });
  });
  fake.issues.push({ key: 'ABC-23', fields: { summary: 'Reviewed issue', description: 'Write clamp.', status: { name: 'To Do' }, updated: '2026-12-25', project: { key: 'ABC' }, comment: { comments: [] } } });
  await w.evaluate(async () => window.kurultay.call('jira.list', { refresh: true }));
  await w.evaluate((p) => window.kurultay.call('projects.add', { path: p }), dir);
  await w.evaluate((d) => window.kurultay.call('jira.run', { key: 'ABC-23', source: { kind: 'local', dir: d, inPlace: true }, mode: 'manual' }), dir);
  await issueIn('ABC-23', ['yours'], 60_000);
  const conv = await (await w.waitForFunction(async () => { const d = (await window.kurultay.call('jira.issue', { key: 'ABC-23' })).value; const s = (await window.kurultay.call('sessions.get', { id: d.session })).value; return !s.running && s.turns.length === 1 && d.session; }, undefined, { timeout: 60_000 })).jsonValue();
  await go(`#/review/local/${encodeURIComponent(dir)}`);
  await w.getByRole('button', { name: 'Review', exact: true }).click();
  await w.locator('.lrf[data-finding="f1"]').getByRole('button', { name: 'Apply', exact: true }).click({ timeout: 60_000 });
  await w.waitForFunction((id) => location.hash === `#/s/${encodeURIComponent(id)}`, conv, { timeout: 20_000 });
  await w.locator('.side .proj', { hasText: 'store' }).waitFor({ timeout: 20_000 });
  await w.locator('.turn .bubble', { hasText: 'Apply a fix of the local review' }).waitFor();
  const lrPart = w.locator('aside.details [data-local-review]');
  assert.match(await lrPart.textContent(), /Back to the review · 2 of 3 findings left/);
  await w.evaluate(async (root) => { for (const finding of ['f2', 'f3']) await window.kurultay.call('local.skip', { root, finding }); }, dir);
  await lrPart.getByText('every finding is handled: once it is pushed, the review is done').waitFor({ timeout: 20_000 });
  const gp = w.locator('aside.details [data-git]');
  await gp.getByRole('button', { name: 'Branch: main' }).waitFor({ timeout: 20_000 });
  await gp.getByRole('button', { name: 'Stage all' }).click();
  await gp.getByLabel('Commit text', { exact: true }).fill('feat: clamp');
  await gp.getByRole('button', { name: 'Commit 2 files' }).click();
  const box = w.getByRole('alertdialog', { name: 'Commit 2 files: on which branch?' });
  await box.waitFor();
  assert.match(await box.textContent(), /Stay on main – no merge request, Push sends it straight there/);
  assert.equal(await box.getByLabel('Branch', { exact: true }).inputValue(), 'kurultay/ABC-23');
  await shot('49f-local-review-of-an-issue');
  await box.getByRole('button', { name: 'Commit' }).click();
  await gp.getByRole('button', { name: 'Branch: kurultay/ABC-23' }).waitFor({ timeout: 20_000 });
  await gp.locator('[data-git-act="git.push"]').click();
  await gp.getByRole('status').filter({ hasText: /The local review is done\.$/ }).waitFor({ timeout: 30_000 });
  await lrPart.waitFor({ state: 'detached' });
  assert.equal(git(bare, 'show', 'kurultay/ABC-23:src/mathutil.js'), DONE_CLAMP);
  await sideTab('Session');
});

test('the work list: what is in work stands under its kind – Jira issues, merge request reviews, local reviews, project sessions; each leaves it when it ends', async () => {
  const side = w.locator('.side');
  const work = side.locator('.wgroup[data-group="work"]');
  // Home, the first of the places, opens the work list from anywhere and is marked while it is open
  await go('#/jira');
  const home = side.locator('.places > *').first();
  assert.equal(await home.getAttribute('aria-label'), 'Home');
  assert.equal(await home.getAttribute('aria-current'), null);
  // an issue not started is in Jira's list, under Waiting …
  const waiting = await side.locator('a.item', { hasText: 'waiting' }).locator('.key').allTextContents();
  assert.ok(waiting.length > 0, 'an issue waits in Jira');
  await side.locator('[data-fold="jira:waiting"]').waitFor();
  await home.click();
  await side.locator('.wgroup').first().waitFor();
  assert.equal(await side.getAttribute('data-place'), 'home');
  assert.equal(await home.getAttribute('aria-current'), 'page');
  // … and not in the work list: only In work and Done
  const groups = await side.locator('.wgroup').evaluateAll((els) => els.map((g) => g.dataset.group));
  assert.ok(groups.length > 0 && groups.every((g) => ['work', 'done'].includes(g)), JSON.stringify(groups));
  const listed = await side.locator('.wk .wt').allTextContents();
  for (const key of waiting) assert.ok(!listed.some((t) => t.startsWith(`${key} `)), `${key} is not in the work list`);
  // every icon of the row is inside the sidebar
  assert.ok(await side.locator('.places').evaluate((e) => e.scrollWidth <= e.clientWidth && e.lastElementChild.getBoundingClientRect().right <= e.getBoundingClientRect().right - 8), 'the places fit');
  // what is in work now, kind by kind: the line of each kind and its rows
  const kinds = () => work.evaluateAll((els) => els.flatMap((g) => [...g.querySelectorAll('.wkind')].map((k) => [k.querySelector('.wkhead').textContent, ...[...k.querySelectorAll('.wk')].map((x) => `${x.querySelector('.wt').textContent} | ${x.querySelector('.wr').textContent}`)])));
  // (an issue paused by an earlier test is in work too; the session the test before handed a finding to ends first)
  await side.locator('.wgroup').first().waitFor();
  await work.locator('.wkind[data-work="session"]').waitFor({ state: 'detached', timeout: 60_000 });
  const before = await kinds();
  assert.ok(before.every((k) => k[0].startsWith('Jira issues')), JSON.stringify(before));
  const issues = (before[0]?.length ?? 1) - 1;

  const lp = write(tmp('k-ui-kinds-'), { 'src/mathutil.js': TODO });
  git(lp, 'init', '-q', '-b', 'dev');
  git(lp, '-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.');
  git(lp, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'one');
  writeFileSync(join(lp, 'src/mathutil.js'), DONE_CLAMP);
  const name = lp.split(/[\\/]/).pop();
  await w.evaluate((p) => window.kurultay.call('projects.add', { path: p }), lp);
  let endReview = () => {};
  let endLocal = () => {};
  reviewHeld = new Promise((r) => (endReview = r));
  localHeld = new Promise((r) => (endLocal = r));
  slowReview = 'hold';
  try {
    // a Jira issue in the queue (paused, so it stays there), a merge request and a project being reviewed – Review was not opened for it
    holdQueue();
    await w.evaluate(() => window.kurultay.call('jira.queue.add', { key: 'ABC-9' })); // (at the place it has)
    await letQueueGo();
    await w.evaluate(() => window.kurultay.call('reviews.start', { id: '7!4' }));
    await w.evaluate((p) => window.kurultay.call('local.start', { root: p }), lp);
    // and a session that waits for an answer
    await newSessionIn(lp);
    await w.getByLabel('Message').fill('Implement clamp in src/mathutil.js. ASK THE USER first.');
    await w.getByRole('button', { name: 'Send' }).click();
    await w.getByRole('group', { name: 'The agent asks' }).waitFor({ timeout: 60_000 });
    // its place is Projects; the work list is a click away
    assert.equal(await side.getAttribute('data-place'), 'projects');
    await go('#/new');
    await work.locator('.wkind[data-work="session"] .wr', { hasText: 'your turn' }).waitFor({ timeout: 30_000 });
    await work.locator('.wkind[data-work="local"] .ww', { hasText: 'dev · not committed' }).waitFor({ timeout: 30_000 });
    const all = await kinds();
    assert.deepEqual(all.map((k) => k[0]), [`Jira issues${issues + 1}`, 'Merge request reviews1', 'Local reviews1', 'Project sessions1']);
    assert.ok(all[0].some((x) => /^ABC-9 .* \| queued #1$/.test(x)), JSON.stringify(all[0]));
    assert.equal(all[1][1], 'app!4 Slow one | reviewing');
    assert.equal(all[2][1], `${name} | reviewing`);
    assert.match(all[3][1], /^Implement clamp.* \| your turn$/);
    assert.equal(await work.locator('.whead .wcount').textContent(), String(issues + 4));
    await shot('56-work-by-kind');
    await designCheck('the work by kind');
    // a click on a group's line folds it, its count stays; kept for the next start; a search looks in it too
    const head = (key) => side.locator(`[data-fold="${key}"]`);
    await head('home:work/review').click();
    assert.equal(await head('home:work/review').getAttribute('aria-expanded'), 'false');
    assert.deepEqual((await kinds())[1], ['Merge request reviews1']);
    assert.equal((await kinds())[2].length, 2, 'only the one clicked');
    await shot('57-work-folded');
    await head('home:work').click();
    assert.equal(await work.locator('.wkind').count(), 0);
    assert.equal(await work.locator('.wcount').textContent(), String(issues + 4));
    assert.deepEqual(await w.evaluate(() => JSON.parse(window.localStorage.getItem('kurultay.shut'))), ['home:work/review', 'home:work']);
    await side.getByRole('button', { name: 'Search the work' }).click();
    await side.getByRole('searchbox', { name: 'Search the work' }).fill('slow one');
    await work.locator('.wt', { hasText: 'app!4 Slow one' }).waitFor();
    await side.getByRole('searchbox', { name: 'Search the work' }).press('Escape');
    await head('home:work').click();
    await head('home:work/review').click();
    assert.equal((await kinds())[1].length, 2, 'open again');
    // each row opens in its own place, chosen in the list there – Review on the right one of Git and Local
    for (const [kind, where, tab] of [['jira', 'jira'], ['session', 'projects'], ['local', 'review', 'Local'], ['review', 'review', 'Git']]) {
      await go('#/new');
      await work.locator(`.wkind[data-work="${kind}"] .wk > a`).first().click();
      await w.locator(`.side[data-place="${where}"] .scroll :is(.item, .sess).on`).waitFor({ timeout: 30_000 });
      if (tab) assert.equal(await side.getByRole('tab', { name: tab }).getAttribute('aria-selected'), 'true');
      // (a local review says what it waits for, and how long, as one of a merge request does)
      if (kind === 'local') {
        const now = w.locator('[aria-label="Review progress"] .rvnow', { hasText: 'Waiting for the model …' });
        await now.waitFor({ timeout: 30_000 });
        assert.match(await now.locator('[data-waited]').textContent(), /^(?:\d+m )?\d+s$/);
      }
    }
    // the groups of Review and of Jira fold too
    const rows = side.locator('a.item');
    // (the one being reviewed stands in a group of its own, first; it was in Unreviewed)
    for (const [hash, group] of [['#/review', 'review:reviewing'], ['#/jira', 'jira:work']]) {
      await go(hash);
      await head(group).waitFor();
      if (group === 'review:reviewing') {
        const groups = await side.locator('.day[data-group]').evaluateAll((els) => els.map((e) => [e.dataset.group, e.textContent]));
        assert.equal(groups[0][0], 'reviewing', JSON.stringify(groups));
        assert.match(await rows.first().textContent(), /Slow one/);
        assert.equal(await rows.filter({ hasText: 'Slow one' }).count(), 1, 'and only there');
        await shot('58-reviewing');
      }
      const [n, had] = [Number(await head(group).locator('.badge').textContent()), await rows.count()];
      await head(group).click();
      assert.equal(await rows.count(), had - n, `${group}: its rows are folded`);
      await head(group).click();
      assert.equal(await rows.count(), had);
    }
    assert.match(await side.locator('a.item', { hasText: 'ABC-9' }).textContent(), /queued #1$/);
    await shot('58-jira-groups');
    await go('#/new');
    // ended: gone from the list, and its kind's line with it
    await w.evaluate((p) => window.kurultay.call('local.stop', { root: p }), lp);
    await w.evaluate(() => window.kurultay.call('reviews.stop', { id: '7!4' }));
    endReview();
    endLocal();
    await work.locator('.wkind[data-work="local"]').waitFor({ state: 'detached', timeout: 60_000 });
    await work.locator('.wkind[data-work="review"]').waitFor({ state: 'detached', timeout: 60_000 });
    assert.deepEqual((await kinds()).map((k) => k[0]), [`Jira issues${issues + 1}`, 'Project sessions1']);
    await work.locator('.wkind[data-work="session"] .wk > a').click();
    await w.getByRole('group', { name: 'The agent asks' }).getByRole('button', { name: 'Reject' }).click();
    await w.evaluate(() => window.kurultay.call('jira.queue.remove', { key: 'ABC-9' }));
    await go('#/new');
    await work.locator('.wkind[data-work="session"]').waitFor({ state: 'detached', timeout: 60_000 });
    await w.waitForFunction((n) => document.querySelectorAll('.side .wgroup[data-group="work"] .wk').length === n, issues, { timeout: 60_000 });
  } finally {
    endReview();
    endLocal();
    localHeld = Promise.resolve();
    await w.evaluate(() => window.kurultay.call('jira.queue.remove', { key: 'ABC-9' })).catch(() => undefined);
    await w.evaluate(() => window.kurultay.call('reviews.discard', { id: '7!4' })).catch(() => undefined);
  }
  assert.deepEqual(errors, []);
});

test('a reviewer\'s comments on Kurultay\'s merge request: the badge (Review and the Jira row), the comments in Review; Fix with AI stays there, the agent knows the issue; pushed and answered, the badge goes and the merge request stays', async (t) => {
  t.after(() => w.evaluate(() => window.kurultay.call('jira.stop', { key: 'ABC-20' })).catch(() => undefined));
  const issueOf = () => w.evaluate(async () => (await window.kurultay.call('jira.issue', { key: 'ABC-20' })).value);
  /** waits in the test (a predicate of the page that returns a promise would be true at once) */
  const poll = async (fn, ms, what) => {
    const t0 = Date.now();
    for (;;) {
      if (await fn()) return;
      if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}: ${JSON.stringify((await issueOf()).row)}`);
      await new Promise((r) => setTimeout(r, 200));
    }
  };
  fake.issues.push({ key: 'ABC-20', fields: { summary: 'Limit constant', description: 'Clamp with a limit.', status: { name: 'To Do' }, updated: '2026-12-17', project: { key: 'ABC' }, comment: { comments: [] } } });
  await w.evaluate(async () => window.kurultay.call('jira.list', { refresh: true }));
  // Kurultay does it by itself and opens the merge request
  const started = await w.evaluate((repoUrl) => window.kurultay.call('jira.run', { key: 'ABC-20', source: { kind: 'git', repo: repoUrl, target: 'main' }, mode: 'auto' }), pathToFileURL(bare).href);
  assert.ok(!started.error, JSON.stringify(started));
  await poll(async () => (await issueOf()).row.state === 'mr', 120_000, 'the merge request');
  assert.ok(MRS[20], `its merge request: ${JSON.stringify((await issueOf()).row)}`);
  // a reviewer comments on a line, and on the whole
  mrTalk[20] = [
    { id: 'r1', notes: [{ id: 501, body: 'Put the limit in a named constant.', author: 'ayse', position: { new_path: 'src/mathutil.js', old_path: 'src/mathutil.js', new_line: 3 } }] },
    { id: 'r2', notes: [{ id: 502, body: 'Add a unit test too.', author: 'ali' }] },
  ];
  // the Jira list read again: the issue's row says how many comments are not answered
  await go('#/jira');
  await w.getByRole('button', { name: 'Refresh', exact: true }).click();
  await poll(async () => (await w.evaluate(async () => (await window.kurultay.call('jira.list', {})).value.issues.find((r) => r.key === 'ABC-20')?.comments)) === 2, 30_000, 'the comments counted');
  const row = w.locator('.table .tr', { hasText: 'ABC-20' });
  await row.locator('[data-comments="2"]').waitFor({ timeout: 30_000 });
  assert.match(await row.locator('[data-comments]').getAttribute('title'), /2 comments on its merge request not answered – Fix with AI in Review/);
  // Review: the merge request with the badge and its issue (the list read anew – a new merge request is on it)
  await w.evaluate(() => window.kurultay.call('reviews.list', { refresh: true }));
  await go('#/review');
  await w.locator('.side').getByRole('tab', { name: 'Git', exact: true }).click();
  const item = w.locator('a.item', { hasText: '!20' });
  await item.waitFor({ timeout: 30_000 }).catch(async (e) => {
    e.message += `\n${JSON.stringify((await w.evaluate(() => window.kurultay.call('reviews.list', {}))))}\n${(await w.locator("body").textContent()).slice(0, 1500)}`;
    throw e;
  });
  await item.locator('[data-comments="2"]').waitFor({ timeout: 30_000 });
  assert.match(await item.textContent(), /ABC-20/);
  assert.match(await item.locator('[data-comments]').getAttribute('title'), /^2 comments not answered – Kurultay's work for ABC-20$/);
  await shot('40-review-badge');
  // clicked: its comments, each marked not answered; Fix with AI with how many
  await item.click();
  const talk = w.locator('section[aria-label="Comments on the merge request"]');
  await talk.waitFor({ timeout: 30_000 });
  await talk.locator('[data-jira-of="ABC-20"]').waitFor();
  assert.match(await talk.locator('[data-jira-of]').textContent(), /Kurultay's work for ABC-20 – 2 comments not answered yet\./);
  assert.equal(await talk.locator('[data-discussion="r1"] [data-waiting]').count(), 1);
  assert.equal(await talk.locator('[data-discussion="r2"] [data-waiting]').count(), 1);
  assert.match(await talk.locator('[data-discussion="r1"]').textContent(), /Put the limit in a named constant\./);
  const fixBtn = talk.locator('[data-fix-ai]');
  assert.equal((await fixBtn.textContent()).trim(), 'Fix with AI (2)');
  assert.match(await fixBtn.getAttribute('title'), /weighs/);
  assert.equal(await talk.getByRole('button', { name: 'Apply', exact: true }).count(), 0, 'no Apply of one comment');
  await shot('41-review-fix-with-ai');
  // Fix with AI: here, in Review – every comment with its code, weighed first; the agent has the issue's description too
  const review = await w.evaluate(() => location.hash);
  const fixOf = async () => (await w.evaluate((id) => window.kurultay.call('reviews.get', { id }), decodeURIComponent(review.split('/').pop()))).value.fix;
  // the issue's own Git panel says how many wait, and leads to Review
  await go('#/jira/ABC-20');
  await sideTab('Git');
  await w.locator('aside.details [data-goes]', { hasText: '!20 into main · 2 comments to answer' }).waitFor({ timeout: 30_000 });
  await shot('42b-issue-comments-to-answer');
  await w.locator('aside.details [data-goes] a').click();
  await w.waitForFunction((h) => location.hash === h, review, { timeout: 10_000 });
  await fixBtn.click();
  const list = w.locator('.fixlist');
  const fixRow = (n) => list.locator('[data-fix]').nth(n - 1);
  await fixRow(2).getByText('this project has no test framework.').waitFor({ timeout: 60_000 });
  assert.equal(await w.evaluate(() => location.hash), review, 'the screen stays');
  const { dir, session } = (await fixOf()).work;
  git(dir, 'config', 'user.name', 't');
  git(dir, 'config', 'user.email', 't@t');
  const sent = (await w.evaluate(async (id) => (await window.kurultay.call('sessions.get', { id })).value, session)).turns[0];
  assert.equal(sent.weigh, true);
  assert.match(sent.text, /## Comment 1 on src\/mathutil\.js line 3[\s\S]*» 3 \|[\s\S]*Ayşe: Put the limit in a named constant\./);
  assert.match(sent.text, /## Comment 2 on the merge request\n\nAli: Add a unit test too\./);
  assert.match(sent.text, /ABC-20[\s\S]*Clamp with a limit\./, 'the issue is with it');
  await shot('42-issue-weighed');
  // the side card reaches the foot of the window
  const gapAtFoot = () => w.evaluate(() => {
    const a = document.querySelector('main aside.details');
    const c = a?.querySelector('.scard');
    if (!a || !c) return 'no card';
    const pad = parseFloat(window.getComputedStyle(a).paddingBottom);
    return Math.round(a.getBoundingClientRect().bottom - pad - c.getBoundingClientRect().bottom);
  });
  assert.ok((await gapAtFoot()) <= 2, `${await gapAtFoot()} px under the card`);
  // on the left it is a work of its own; the issue is as it was: its merge request is open, nothing runs in it
  await go('#/home');
  await w.locator('.side .wkind[data-work="fix"] .wk', { hasText: 'app!20' }).waitFor({ timeout: 20_000 });
  assert.equal((await issueOf()).row.state, 'mr');
  await go(review);
  // the developer decides: comment 1 is done, the other is skipped with a reason of theirs
  await fixRow(2).getByLabel('Why comment 2 is skipped').fill('no test framework in this project yet – it is planned');
  await w.getByRole('button', { name: 'Do what I chose (1)' }).click();
  await fixRow(1).getByText('Done', { exact: true }).waitFor({ timeout: 60_000 });
  const panel = w.locator('aside.details .gitp');
  await panel.getByRole('button', { name: 'Stage all' }).click({ timeout: 20_000 });
  await panel.getByRole('button', { name: 'Commit 1 file' }).click();
  await w.waitForFunction(() => document.querySelector('[data-git-act="git.push"]')?.textContent.trim() === 'Push and answer (2)' && !document.querySelector('[data-git-act="git.push"]').disabled, undefined, { timeout: 30_000 });
  await panel.locator('[data-git-act="git.push"]').click();
  const box = w.getByRole('alertdialog', { name: 'Push and answer – !20' });
  await box.waitFor();
  assert.equal(await box.getByLabel('Why comment 2 was not done').inputValue(), 'no test framework in this project yet – it is planned');
  await shot('43-push-and-answer');
  await box.getByRole('button', { name: 'Push and answer' }).click();
  await w.locator('[data-fix-ended]').waitFor({ timeout: 60_000 });
  const sha = git(bare, 'rev-parse', '--short=8', MRS[20].branch).trim();
  assert.deepEqual(mrReplies.filter((r) => r.iid === 20).map((r) => [r.discussion, r.body]), [
    ['r1', `Yapıldı (${sha}): \`src/mathutil.js\`.\n\n— Kurultay`],
    ['r2', 'Değiştirilmedi: no test framework in this project yet – it is planned\n\n— Kurultay'],
  ]);
  assert.match(git(bare, 'show', `${MRS[20].branch}:src/mathutil.js`), /export const LIMIT = 10;/, 'the same branch – its merge request updated');
  await talk.locator('[data-jira-of="ABC-20"]', { hasText: 'every comment is answered' }).waitFor({ timeout: 30_000 });
  assert.equal(await w.locator('[data-fix-ai]').count(), 0, 'nothing to fix');
  // answered: the badge goes at once, in Review and on the Jira row – and stays gone when the server is read again; the
  // merge request stays in Review with its comments
  const noBadge = (rows, text) => w.waitForFunction(([q, t]) => { const a = [...document.querySelectorAll(q)].find((x) => x.textContent.includes(t)); return a && !a.querySelector('[data-comments]'); }, [rows, text], { timeout: 10_000 });
  await noBadge('a.item', '!20');
  await shot('43b-answered');
  await go('#/jira');
  await noBadge('.table .tr', 'ABC-20');
  await w.getByRole('button', { name: 'Refresh', exact: true }).click();
  await poll(async () => (await w.evaluate(async () => (await window.kurultay.call('jira.list', {})).value.issues.find((r) => r.key === 'ABC-20')?.comments)) === undefined, 30_000, 'the badge gone');
  await noBadge('.table .tr', 'ABC-20');
  await go('#/review');
  await w.locator('a.item', { hasText: '!20' }).waitFor({ timeout: 30_000 });
  await noBadge('a.item', '!20');
  await w.locator('a.item', { hasText: '!20' }).click();
  await talk.locator('[data-discussion="r1"]', { hasText: `Yapıldı (${sha})` }).waitFor({ timeout: 30_000 });
  assert.equal(await w.locator('.side .wkind[data-work="fix"]').count(), 0);
  assert.deepEqual(errors, []);
});

test('no title bar: the window is the app, the system buttons stand over its top right corner in the theme\'s colours', async () => {
  await go('#/settings/models');
  await w.getByRole('heading', { name: 'Settings · Models' }).waitFor();
  const wco = await w.evaluate(() => ({ visible: window.navigator.windowControlsOverlay?.visible ?? false, rect: window.navigator.windowControlsOverlay?.getTitlebarAreaRect().toJSON(), width: document.documentElement.clientWidth }));
  assert.equal(wco.visible, true, 'frameless, with the window controls over the app');
  assert.ok(wco.rect.width < wco.width && wco.rect.height >= 30, JSON.stringify(wco));
  // nothing of the settings stands under the buttons: what says "Not saved" ends before them
  const note = await w.locator('.savenote').evaluate((e) => { e.textContent = 'Not saved'; const r = e.getBoundingClientRect().toJSON(); e.textContent = ''; return r; });
  assert.ok(note.width > 20 && note.right <= wco.rect.x + wco.rect.width, `"Not saved" (to ${note.right}) beside the buttons (from ${wco.rect.x + wco.rect.width})`);
  await go('#/new');
  // the top of the app moves the window; its buttons do not (read in the page at once: the sidebar is
  // drawn again after a navigation, and a node it replaced has no style any more)
  const region = (sel) => w.waitForFunction((q) => {
    const e = document.querySelector(q);
    if (!e?.isConnected) return undefined;
    const st = window.getComputedStyle(e);
    return st.webkitAppRegion || st.getPropertyValue('-webkit-app-region') || undefined;
  }, sel, { timeout: 5000 }).then((h) => h.jsonValue());
  assert.equal(await region('.side .brand'), 'drag');
  assert.equal(await region('.side .brand .new'), 'no-drag');
  await shot('40-frameless');
});

test('a large window: the groups of the settings and the panes of a review fill it; a small one keeps one column', async () => {
  /** the boxes of what a screen shows, against the page they stand in */
  const boxes = (sel) => w.evaluate((s) => {
    const page = document.querySelector('.screen .page') ?? document.querySelector('.screen');
    const p = page.getBoundingClientRect();
    const pad = parseFloat(window.getComputedStyle(page).paddingRight) || 0;
    return { right: p.right - pad, left: p.left, items: [...document.querySelectorAll(s)].filter((e) => !e.hidden && e.offsetParent).map((e) => { const b = e.getBoundingClientRect(); return { top: Math.round(b.top), left: Math.round(b.left), right: Math.round(b.right), width: Math.round(b.width) }; }) };
  }, sel);
  try {
    for (const [tab, min] of [['agents', 2], ['general', 1], ['models', 1], ['jira', 1], ['git', 1]]) {
      await go(`#/settings/${tab}`);
      await w.locator('.setgrid:not([hidden]) .setcard').first().waitFor();
      await w.setViewportSize({ width: 2560, height: 1380 });
      const wide = await boxes('.setgrid .setcard');
      assert.ok(wide.items.length >= min, `${tab}: ${wide.items.length} groups`);
      const firstRow = wide.items.filter((b) => b.top === wide.items[0].top);
      if (wide.items.length > 1) assert.ok(firstRow.length >= 2, `${tab}: the groups stand beside each other in a large window (${JSON.stringify(wide.items)})`);
      // every row of groups ends at the page's edge – also a single group and a last row that is not full: no empty strip beside them
      for (const top of new Set(wide.items.map((b) => b.top))) {
        const rowRight = Math.max(...wide.items.filter((b) => b.top === top).map((b) => b.right));
        assert.ok(wide.right - rowRight <= 2, `${tab}: the row at ${top} reaches the right edge (${wide.right} vs ${rowRight})`);
      }
      assert.ok(wide.items.every((b) => b.width >= 600), `${tab}: no group is squeezed`);
      await w.setViewportSize({ width: 1100, height: 800 });
      const narrow = await boxes('.setgrid .setcard');
      assert.ok(new Set(narrow.items.map((b) => b.left)).size === 1, `${tab}: one column in a small window`);
      assert.ok(narrow.items.every((b) => narrow.right - b.right <= 2), `${tab}: each group as wide as the page`);
    }
    // General: the version card above the groups is as wide as they are together
    await go('#/settings/general');
    await w.setViewportSize({ width: 2560, height: 1380 });
    const ver = await boxes('section.card[aria-label="Version"]');
    assert.ok(ver.right - ver.items[0].right <= 2, 'the version card fills the page');
    // a review: its comments use the width of the window
    await go('#/review/7!2');
    await w.locator('.rvd').first().waitFor();
    const rv = await boxes('.rvd');
    assert.ok(rv.items.every((b) => rv.right - b.right <= 2 && b.width > 1800), JSON.stringify(rv));
    await shot('51-wide-review');
    // the words of a screen run across the whole page in a large window – not half of it (Jira, the queue, Review)
    for (const [hash, sel] of [['#/jira', '.screen p.muted'], ['#/queue', '.screen p.lead'], ['#/review', '.screen p.lead']]) {
      await go(hash);
      await w.locator(sel).first().waitFor();
      const t = await boxes(sel);
      assert.ok(t.items.length && t.items.every((b) => t.right - b.right <= 2), `${hash}: its text reaches the right edge (${t.right}: ${JSON.stringify(t.items)})`);
    }
    await go('#/settings/general');
    await w.locator('.setgrid:not([hidden]) .setcard').first().waitFor();
    await shot('52-wide-settings');
  } finally {
    await w.setViewportSize({ width: 1440, height: 900 });
  }
});

test('while the models are tested: the sidebar says so, the marks are grey, the boxes are closed – and open again with the colours', async () => {
  const side = w.locator('.side .status');
  const marks = () => side.locator('.minfo .mdots i').evaluateAll((els) => els.map((e) => e.dataset.ok));
  // before: every model has its colour (tested earlier in this run), nothing says "testing"
  await go('#/settings/models');
  const quick = w.getByRole('button', { name: /Quick test/ });
  // the button is closed for as long as its test runs (an older "measured …" on the screen says nothing)
  const tested = () => w.waitForFunction(() => [...document.querySelectorAll('button')].find((b) => /Quick test/.test(b.textContent))?.disabled === false, undefined, { timeout: 60_000 });
  await quick.click();
  await tested();
  await side.locator('.testing').waitFor({ state: 'detached', timeout: 60_000 });
  await w.waitForFunction(() => { const m = [...document.querySelectorAll('.side .status .minfo .mdots i')]; return m.length > 0 && m.every((e) => e.dataset.ok === 'yes'); });

  let openTest = () => {};
  testHeld = new Promise((r) => (openTest = r));
  await quick.click();
  // the line is there only while the test runs; the marks lose their colour for that time
  await side.locator('.testing', { hasText: 'Testing the models …' }).waitFor();
  assert.ok((await marks()).length > 0 && (await marks()).every((m) => m === 'unknown'), 'grey during the test');
  assert.match(await side.locator('.model').first().getAttribute('title'), /^being tested/);
  // a new session: the box is closed and says why
  await go('#/new');
  const box = w.getByLabel('Message');
  await box.waitFor();
  await w.waitForFunction(() => document.querySelector('textarea[aria-label="Message"]')?.disabled === true);
  assert.equal(await box.getAttribute('placeholder'), 'The models are being tested – you can write when the test is done …');
  assert.equal(await w.getByRole('button', { name: 'Send' }).isDisabled(), true);
  // a question with no project: the same
  await go('#/ask');
  const q = w.getByLabel('Question', { exact: true });
  await q.waitFor();
  assert.equal(await q.isDisabled(), true);
  assert.equal(await q.getAttribute('placeholder'), 'The models are being tested – you can write when the test is done …');
  assert.equal(await w.getByRole('button', { name: 'Send' }).isDisabled(), true);
  // Jira: Run is refused with the reason, in its window
  await go('#/jira');
  await w.locator('.table .tr').getByRole('button', { name: /^(Run|Run again|Retry|Resume)$/ }).first().click();
  const runs = w.getByRole('dialog', { name: /^Run ABC-/ });
  await runs.getByLabel('Branch', { exact: true }).locator('option', { hasText: '(default)' }).waitFor({ state: 'attached' });
  await runs.locator('[data-run]').click();
  await runs.getByRole('alert').filter({ hasText: /the models are being tested – press Run when the test is done/ }).waitFor();
  await runs.getByRole('button', { name: 'Cancel' }).click();
  await runs.waitFor({ state: 'detached' });
  await shot('45-testing');
  assert.equal(await side.locator('.testing').count(), 1, 'all of it while the test ran');

  // the test ends: the line goes, the colours come, the boxes open with their own words
  testHeld = undefined;
  openTest();
  await side.locator('.testing').waitFor({ state: 'detached', timeout: 60_000 });
  await w.waitForFunction(() => { const m = [...document.querySelectorAll('.side .status .minfo .mdots i')]; return m.length > 0 && m.every((e) => e.dataset.ok === 'yes'); });
  assert.equal(await side.getByText(/Testing the models/).count(), 0);
  await go('#/ask');
  await w.waitForFunction(() => document.querySelector('textarea[aria-label="Question"]')?.disabled === false);
  // New question stands in line with the questions under it (8 px in), not at the edge of the sidebar
  assert.equal(await w.evaluate(() => Math.round(document.querySelector('.side .new.askq').getBoundingClientRect().left - document.querySelector('.side').getBoundingClientRect().left)), 8);
  assert.equal(await q.getAttribute('placeholder'), 'Ask anything – no project needed …');
  await go('#/new');
  await w.waitForFunction(() => document.querySelector('textarea[aria-label="Message"]')?.disabled === false);
  assert.match(await box.getAttribute('placeholder'), /^Ask, plan or describe a task/);
  await shot('46-tested');
});

test('a bug: the button beside Settings; a title and a description – sent as a row of the bug page under the download page in Confluence; refused: said, nothing lost; what was not sent is there again', async () => {
  await go('#/new');
  // beside Settings, in the foot of the sidebar
  const foot = w.locator('.side .foot');
  const bug = foot.locator('[data-bug-report]');
  assert.equal(await bug.getAttribute('aria-label'), 'Report a bug');
  assert.ok(await foot.evaluate((f) => f.querySelector('a[href="#/settings"]').nextElementSibling?.hasAttribute('data-bug-report')), 'right after Settings');
  await bug.click();
  const dlg = w.getByRole('dialog', { name: 'Report a bug' });
  await dlg.waitFor();
  assert.match(await dlg.locator('[data-bug-where]').textContent(), /It goes as a row of the page "Kurultay – Bug reports" in Confluence, with Kurultay's version, the system and the date\./);
  const send = dlg.locator('[data-bug-send]');
  assert.equal(await send.isDisabled(), true, 'no title: nothing to send');
  assert.equal(await w.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Bug title');
  await dlg.getByLabel('Bug title').fill('The bar is empty');
  await dlg.getByLabel('Bug description').fill('Opened Git.\nNothing <b>there</b>.');
  // closed before sending: what was written is there when it opens again
  await w.keyboard.press('Escape');
  await dlg.waitFor({ state: 'detached' });
  await bug.click();
  await dlg.waitFor();
  assert.equal(await dlg.getByLabel('Bug title').inputValue(), 'The bar is empty');
  assert.equal(await dlg.getByLabel('Bug description').inputValue(), 'Opened Git.\nNothing <b>there</b>.');
  // Confluence refuses: said in the window, which stays with the text
  fake.confl.refuse = true;
  await send.click();
  await dlg.getByRole('alert').filter({ hasText: 'Confluence: your token may not edit the page "Kurultay – Bug reports" – ask for the right to edit it (its page restrictions, or the space\'s permissions)' }).waitFor();
  assert.equal(await dlg.getByLabel('Bug title').inputValue(), 'The bar is empty');
  fake.confl.refuse = false;
  await shot('40-bug-report');
  await send.click();
  await dlg.locator('[data-bug-sent="1"]').waitFor();
  assert.equal(await dlg.locator('[data-bug-sent]').textContent(), 'Bug 1 is on the page "Kurultay – Bug reports". Thank you.');
  const page = [...fake.confl.pages.values()].find((pg) => pg.title === 'Kurultay – Bug reports');
  assert.equal(page.parent, '1', 'under the download page');
  const cells = [...page.body.matchAll(/<tr>(.*?)<\/tr>/g)].map((m) => [...m[1].matchAll(/<t[hd]>(.*?)<\/t[hd]>/g)].map((c) => c[1]));
  assert.deepEqual([cells[1][0], cells[1][2], cells[1][3], cells[1][4]], ['1', 'Test User', 'The bar is empty', 'Opened Git.<br/>Nothing &lt;b&gt;there&lt;/b&gt;.']);
  assert.match(cells[1][5], /^\d+\.\d+\.\d+/);
  const before = (await app.evaluate(() => globalThis.__kurultayOpened)).length;
  await dlg.getByRole('button', { name: 'Open the page' }).click();
  let opened = [];
  for (let i = 0; i < 100 && !opened.length; i++) {
    opened = (await app.evaluate(() => globalThis.__kurultayOpened)).slice(before);
    if (!opened.length) await new Promise((r) => setTimeout(r, 50));
  }
  assert.deepEqual(opened, [`${fake.url}/pages/viewpage.action?pageId=${page.id}`]);
  await dlg.getByRole('button', { name: 'Close' }).click();
  await dlg.waitFor({ state: 'detached' });
  // sent: a new one starts empty
  await bug.click();
  await dlg.waitFor();
  assert.deepEqual([await dlg.getByLabel('Bug title').inputValue(), await dlg.getByLabel('Bug description').inputValue()], ['', '']);
  await w.keyboard.press('Escape');
  await dlg.waitFor({ state: 'detached' });
});

test('updates: a newer version is downloaded, then put in place of the exe by "Restart now"', async () => {
  // the app looked when it opened: the server had this version
  await go('#/settings/general');
  const state = w.locator('.updstate');
  await state.filter({ hasText: `Up to date – the server has ${appVersion}` }).waitFor();
  assert.match(await state.first().textContent(), /The last update was not put in place: the PowerShell launcher ended \(1\)/, 'and in Settings › General, for this run');
  assert.equal(await w.locator('.updatebar').count(), 0);
  // the address is a setting of the General tab
  assert.match(await w.locator('.setrow[data-path="update.url"] input').inputValue(), /\/download\/attachments\/1\/Kurultay\.json$/);
  // a newer one: "Check now" downloads it (with the token – the server sends a sign-in page without one)
  update.version = '99.0.0';
  await w.getByRole('button', { name: 'Check now' }).click();
  await state.filter({ hasText: 'Kurultay 99.0.0 is ready – "Restart now" opens it' }).waitFor();
  // the running exe is not touched while the app runs (Windows keeps the portable exe's file locked)
  assert.equal(readFileSync(portableExe, 'utf8'), 'MZ this version');
  assert.deepEqual(readFileSync(`${portableExe}.download`), update.exe);
  // the bar offers the restart, with the first line of the notes – on every screen
  const bar = w.locator('.updatebar');
  await bar.waitFor();
  assert.match(await bar.innerText(), /Kurultay 99\.0\.0 is ready\s+Updates: the app updates itself/);
  await shot('40-update-ready');
  // Later: the bar goes; the new version is put in place when the app closes
  await bar.getByRole('button', { name: 'Later' }).click();
  await toast(/Kurultay 99\.0\.0 is put in place when you close Kurultay/);
  assert.equal(await w.locator('.updatebar').count(), 0);
  await go('#/new');
  await w.waitForTimeout(200);
  assert.equal(await w.locator('.updatebar').count(), 0);
  // a check does not download it again
  await go('#/settings/general');
  await w.getByRole('button', { name: 'Check now' }).click();
  await state.filter({ hasText: 'Kurultay 99.0.0 is ready' }).waitFor();
  // Restart now (Settings › General, or the bar): the new exe takes the place of the running one
  // (on Windows by a script once the exe is free) – the tests replace it and record the restart
  await w.locator('.panes').getByRole('button', { name: 'Restart now' }).click();
  for (let i = 0; i < 100 && !(await app.evaluate(() => globalThis.__kurultayOpened.some((x) => x.startsWith('restart:')))); i++) await w.waitForTimeout(50);
  assert.deepEqual(await app.evaluate(() => globalThis.__kurultayOpened.filter((x) => x.startsWith('restart:'))), [`restart:${portableExe}`]);
  for (let i = 0; i < 200 && existsSync(`${portableExe}.download`); i++) await w.waitForTimeout(100);
  assert.deepEqual(readFileSync(portableExe), update.exe);
  assert.equal(existsSync(`${portableExe}.download`), false);
  await state.filter({ hasText: 'Kurultay 99.0.0 takes the place of this one when Kurultay closes' }).waitFor();
  assert.equal(await w.locator('.updatebar').count(), 0);
  assert.deepEqual(errors, []);
});

// (near the end: they run Jira work and Ask threads that the tests above do not expect)
test('the answer comes as it is written: piece by piece under the turn, with a caret – the steps, the time and Stop stay; the whole answer once the turn ends; the same in an issue\'s conversation', async (t) => {
  t.after(() => w.evaluate(() => window.kurultay.call('jira.stop', { key: 'ABC-13' })).catch(() => undefined));
  // every text the window shows as it comes, in order (read in the page: the pieces come faster than a test looks)
  const watchStream = (scope) => w.evaluate((sel) => {
    window.__seen = [];
    window.__withStop = 0;
    window.__caret = '';
    window.__obs?.disconnect();
    window.__obs = new window.MutationObserver(() => {
      const all = document.querySelectorAll(`${sel} [data-streaming]`);
      const e = all[all.length - 1];
      const text = e?.textContent;
      if (!text || text === window.__seen.at(-1)) return;
      window.__seen.push(text);
      if (document.querySelector(`${sel} .activity button`)) window.__withStop++;
      const last = e.querySelector('.answer')?.lastElementChild;
      if (last) window.__caret = window.getComputedStyle(last, '::after').content;
    });
    window.__obs.observe(document.body, { childList: true, subtree: true, characterData: true });
  }, scope);
  const check = async (where) => {
    // (a piece that ends inside `code` shows its backtick until the closing one comes – as the answer is written)
    const seen = (await w.evaluate(() => window.__seen)).map((x) => x.replace(/`/g, ''));
    const answer = (await w.locator(`${where} .turn`).last().locator('.answer').last().textContent()).trim();
    assert.equal(answer, SLOW_UI.replace(/`/g, ''), 'the whole answer once the turn ends');
    assert.ok(seen.length >= 4, `${where}: seen in ${seen.length} pieces`);
    assert.ok(seen[0].length < answer.length / 2, `${where}: the first piece came early (${seen[0].length} of ${answer.length})`);
    for (let i = 1; i < seen.length; i++) assert.ok(seen[i].startsWith(seen[i - 1]), `${where}: piece ${i} goes on from the one before`);
    for (const x of seen) assert.ok(answer.startsWith(x), `${where}: every piece is the start of the answer: ${x.slice(-40)}`);
    assert.ok((await w.evaluate(() => window.__withStop)) >= seen.length - 1, 'what it does now, its time and Stop stay while the answer comes');
    assert.notEqual(await w.evaluate(() => window.__caret), 'none', 'a caret after the last piece');
    assert.equal(await w.locator(`${where} [data-streaming]`).count(), 0, 'no answer as it comes once the turn ends');
  };
  // a project of its own (the one of the tests above was deleted from the disk by then)
  const own = tmp('k-ui-stream-');
  writeFileSync(join(own, 'README.md'), '# stream\n');
  git(own, 'init', '-q');
  git(own, '-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.');
  git(own, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  await w.evaluate((p) => window.kurultay.call('projects.add', { path: p }), own);
  await newSessionIn(own);
  await w.getByText('What should Kurultay do?').waitFor();
  await watchStream('.turns');
  await w.getByLabel('Message').fill('Tell me slowly about clamp');
  await w.getByRole('button', { name: 'Send' }).click();
  await w.locator('.turns [data-streaming]').waitFor({ timeout: 60_000 });
  await shot('16-answer-as-it-comes');
  await w.getByRole('status', { name: 'What the agent does now' }).waitFor({ state: 'detached', timeout: 60_000 });
  await check('.turns');
  // its words between its steps: under the steps as they come – and all of them are the answer once the turn ends:
  // nothing that was on the screen goes away
  await watchStream('.turns');
  // its last words wait until the ones between its steps were seen (a fast machine ends the turn before a look)
  let narrated;
  narrateHeld = new Promise((r) => (narrated = r));
  // the turn before is not drawn again at the steps of this one (a long conversation drawn anew several times a second
  // did not scroll), nor is the session read whole at each of them
  await w.evaluate(() => {
    const t = document.querySelector('.turns .turn');
    window.__kept = [t, ...t.children];
  });
  const readsBefore = await w.evaluate(() => ({ ...window.kurultayCalls }));
  // the session's model requests and tokens count the turn at work too, as its answers come (they said "no requests yet")
  await sideTab('Session');
  const requestsNow = () => w.locator('aside.details .sfoot').textContent().then((x) => Number(/(\d+) requests?$/.exec(x)?.[1] ?? 0));
  const requestsBefore = await requestsNow();
  await w.getByLabel('Message').fill('NARRATE AS YOU GO');
  await w.getByRole('button', { name: 'Send' }).click();
  await w.locator('.turns .turn').last().locator('[data-streaming]', { hasText: 'Now the rest of the project.' }).waitFor({ timeout: 60_000 });
  await w.waitForFunction((n) => Number(/(\d+) requests?$/.exec(document.querySelector('aside.details .sfoot')?.textContent ?? '')?.[1] ?? 0) >= n + 1, requestsBefore, { timeout: 30_000 }).catch(async () => assert.fail(`the turn at work is not counted: ${await w.locator('aside.details .sfoot').textContent()} (${requestsBefore} before it)`));
  // the Git tab as the turn ends: it reads the folder again, what it showed stays until then (it was "Reading the repository …")
  await sideTab('Git');
  await w.locator('aside.details [data-git] .gbranch').first().waitFor({ timeout: 30_000 });
  await w.evaluate(() => {
    window.__gitBlank = 0;
    window.__gitObs?.disconnect();
    window.__gitObs = new window.MutationObserver(() => { if (/Reading the repository/.test(document.querySelector('aside.details')?.textContent ?? '')) window.__gitBlank++; });
    window.__gitObs.observe(document.querySelector('main'), { childList: true, subtree: true, characterData: true });
  });
  assert.ok(await w.evaluate(() => window.__kept.every((e) => e.isConnected)), 'the turn before stays as it was drawn');
  // the running turn is read by itself (its words come by their own way and may be on the screen before its steps are read)
  await w.waitForFunction((n) => (window.kurultayCalls['sessions.live'] ?? 0) > n, readsBefore['sessions.live'] ?? 0, { timeout: 30_000 });
  narrated();
  await w.getByRole('status', { name: 'What the agent does now' }).waitFor({ state: 'detached', timeout: 60_000 });
  // (the new look, with notes.txt the turn wrote)
  await w.locator('aside.details [data-git] .gfile[data-path="notes.txt"]').waitFor({ timeout: 30_000 });
  assert.equal(await w.evaluate(() => { window.__gitObs.disconnect(); return window.__gitBlank; }), 0, 'the Git panel kept what it showed while it read the folder again');
  await sideTab('Session');
  assert.ok((await requestsNow()) >= requestsBefore + 3, 'the ended turn counts its three requests');
  // (each its own paragraph)
  assert.deepEqual(await w.locator('.turns .turn').last().locator('.answer').last().locator('p').allTextContents(), ['First I read the README.', 'Now the rest of the project.', 'The answer: the project has a README.']);
  const flat = (x) => x.replace(/\s+/g, '');
  const said = flat(await w.locator('.turns .turn').last().locator('.answer').last().textContent());
  for (const x of await w.evaluate(() => window.__seen)) assert.ok(said.startsWith(flat(x)), `shown while it worked, kept in the answer: ${x}`);
  assert.ok((await w.evaluate(() => window.__seen)).some((x) => x.includes('First I read the README.') && !x.includes('The answer')), 'its first words were shown before its last');
  // only what was said can be selected: the message and the answer – not the app around them (the sidebar, the head,
  // the steps, the buttons); a box keeps its text selectable
  const sel = await w.evaluate(() => {
    const us = (q) => { const e = document.querySelector(q); return e ? window.getComputedStyle(e).userSelect : 'missing'; };
    return { bubble: us('.turns .turn:last-child .bubble'), answer: us('.turns .turn:last-child .answer'), brand: us('.side .home b'), head: us('.sessionhead'), steps: us('.turns .turn:last-child .flow'), meta: us('.turns .turn:last-child .meta'), message: us('textarea[aria-label="Message"]') };
  });
  assert.deepEqual(sel, { bubble: 'text', answer: 'text', brand: 'none', head: 'none', steps: 'none', meta: 'none', message: 'text' });
  // written while the agent works: shown at once under the turn, dimmed, with Waiting – the box is empty again; it is
  // the next turn when this one ends, and the agent's work goes on under it
  let letGo;
  pendingHeld = new Promise((r) => (letGo = r));
  const turnsBefore = await w.locator('.turns .turn').count();
  await w.getByLabel('Message').fill('HOLD ME A WHILE');
  await w.getByRole('button', { name: 'Send' }).click();
  await w.getByRole('status', { name: 'What the agent does now' }).waitFor({ timeout: 60_000 });
  assert.equal(await w.locator('.composer .hint, .box .hint').first().textContent(), 'What you write now waits – it is sent when the agent ends this turn');
  await w.getByLabel('Message').fill('then this one');
  await w.getByRole('button', { name: 'Send' }).click();
  const pending = w.locator('.turns [data-pending]');
  await pending.locator('.bubble', { hasText: 'then this one' }).waitFor({ timeout: 10_000 });
  assert.equal(await w.getByLabel('Message').inputValue(), '', 'the box is empty again');
  await w.getByLabel('Message').fill('and **this**');
  await w.getByRole('button', { name: 'Send' }).click();
  await pending.locator('.bubble').nth(1).waitFor({ timeout: 10_000 });
  const look = await w.evaluate(() => {
    const p = document.querySelector('.turns [data-pending]');
    const b = [...p.querySelectorAll('.bubble')];
    const wait = p.querySelector('.pwait');
    const run = [...document.querySelectorAll('.turns .turn')].at(-1);
    const mine = run.querySelector(':scope > .bubble').getBoundingClientRect();
    return {
      texts: b.map((x) => x.textContent.trim()), bold: !!b[1].querySelector('b'), waits: p.querySelectorAll('.pwait').length, wait: wait.textContent, under: !!(run.compareDocumentPosition(p) & window.Node.DOCUMENT_POSITION_FOLLOWING),
      dim: Number(window.getComputedStyle(b[0]).opacity) < 1, right: Math.abs(b[0].getBoundingClientRect().right - mine.right) <= 1, waitRight: Math.abs(wait.getBoundingClientRect().right - mine.right) <= 10, waitBelow: wait.getBoundingClientRect().top >= b[1].getBoundingClientRect().bottom,
      toast: [...document.querySelectorAll('.toast')].some((t) => /next step/.test(t.textContent)), last: document.querySelector('.turns').lastElementChild === p,
    };
  });
  assert.deepEqual(look, { texts: ['then this one', 'and this'], bold: true, waits: 1, wait: 'Waiting', under: true, dim: true, right: true, waitRight: true, waitBelow: true, toast: false, last: true });
  assert.equal(await w.locator('.turns .turn').count(), turnsBefore + 1, 'not a turn yet');
  await shot('16b-written-while-it-works');
  letGo();
  await pending.waitFor({ state: 'detached', timeout: 60_000 });
  await w.locator('.turns .turn').nth(turnsBefore + 1).waitFor({ timeout: 60_000 });
  const next = await w.evaluate((n) => {
    const t = document.querySelectorAll('.turns .turn')[n];
    const b = t.querySelector(':scope > .bubble');
    return { paras: [...b.querySelectorAll('p')].map((p) => p.textContent), first: t.firstElementChild === b, dim: window.getComputedStyle(b).opacity };
  }, turnsBefore + 1);
  assert.deepEqual(next, { paras: ['then this one', 'and this'], first: true, dim: '1' });
  await w.getByRole('status', { name: 'What the agent does now' }).waitFor({ state: 'detached', timeout: 60_000 });
  // stopped before it was sent: it is not sent – it comes back into the box, before what is written there now
  pendingHeld = new Promise((r) => (letGo = r));
  await w.getByLabel('Message').fill('HOLD ME A WHILE');
  await w.getByRole('button', { name: 'Send' }).click();
  const activity = w.getByRole('status', { name: 'What the agent does now' });
  await activity.waitFor({ timeout: 60_000 });
  await w.getByLabel('Message').fill('words not sent');
  await w.getByRole('button', { name: 'Send' }).click();
  await pending.locator('.bubble', { hasText: 'words not sent' }).waitFor({ timeout: 10_000 });
  await w.getByLabel('Message').fill('typed after');
  const count = await w.locator('.turns .turn').count();
  await activity.getByRole('button', { name: 'Stop' }).click();
  await w.waitForFunction(() => document.querySelector('textarea[aria-label="Message"]').value === 'words not sent\n\ntyped after', null, { timeout: 30_000 });
  letGo();
  await activity.waitFor({ state: 'detached', timeout: 60_000 });
  await w.waitForTimeout(500);
  assert.equal(await pending.count(), 0);
  assert.equal(await w.locator('.turns .turn').count(), count, 'no turn of it');
  assert.equal(await w.getByLabel('Message').inputValue(), 'words not sent\n\ntyped after', 'given back once');
  await w.getByLabel('Message').fill('');
  // the side panel while the agent works: its changes come every few hundred ms – the panel is read again once a
  // second at most (it was read at each: 4 calls each time, several a second)
  pendingHeld = new Promise((r) => (letGo = r));
  await w.getByLabel('Message').fill('HOLD ME A WHILE');
  await w.getByRole('button', { name: 'Send' }).click();
  await activity.waitFor({ timeout: 60_000 });
  const sid = await w.evaluate(() => decodeURIComponent(location.hash.split('/').pop()));
  const at = await w.evaluate(() => ({ ...window.kurultayCalls }));
  const t0 = Date.now();
  for (let i = 0; i < 10; i++) {
    await w.evaluate(([id, n]) => window.kurultay.call('sessions.send', { id, text: `burst ${n}` }), [sid, i]);
    await w.waitForTimeout(300);
  }
  await w.waitForTimeout(1200);
  const secs = (Date.now() - t0) / 1000;
  const now = await w.evaluate(() => ({ ...window.kurultayCalls }));
  const calls = (m) => (now[m] ?? 0) - (at[m] ?? 0);
  for (const m of ['jira.list', 'jira.queue']) assert.ok(calls(m) >= 1 && calls(m) <= Math.ceil(secs) + 1, `${m}: ${calls(m)} in ${secs.toFixed(1)} s`);
  await pending.locator('.bubble', { hasText: 'burst 9' }).waitFor({ timeout: 5000 });
  await activity.getByRole('button', { name: 'Stop' }).click();
  letGo();
  await activity.waitFor({ state: 'detached', timeout: 60_000 });
  await w.waitForFunction(() => document.querySelector('textarea[aria-label="Message"]').value.includes('burst 9'), null, { timeout: 30_000 });
  await w.getByLabel('Message').fill('');
  // an issue's conversation (Manual): the same
  fake.issues.push({ key: 'ABC-13', fields: { summary: 'Slow issue', description: 'Say it slowly.', status: { name: 'To Do' }, updated: '2026-12-18', project: { key: 'ABC' }, comment: { comments: [] } } });
  await w.evaluate(async () => window.kurultay.call('jira.list', { refresh: true }));
  await go('#/jira');
  await watchStream('.issuemid');
  await w.evaluate((repo) => window.kurultay.call('jira.run', { key: 'ABC-13', source: { kind: 'git', repo, target: 'main' }, mode: 'manual' }), pathToFileURL(bare).href);
  await go('#/jira/ABC-13');
  await w.locator('.issuemid [data-streaming]').waitFor({ timeout: 60_000 });
  await issueIn('ABC-13', ['yours'], 60_000);
  await w.locator('.issuemid .activity').waitFor({ state: 'detached', timeout: 30_000 });
  await check('.issuemid');
  assert.deepEqual(errors, []);
});

test('Ask: the answer comes as it is written; a model that only thinks is said – not left "Thinking …"; the next question carries the one with no answer', async () => {
  await go('#/ask');
  const qbox = w.getByLabel('Question', { exact: true });
  await qbox.waitFor();
  await w.waitForFunction(() => document.querySelector('textarea[aria-label="Question"]')?.disabled === false);
  await w.evaluate(() => {
    window.__askSeen = [];
    window.__askObs?.disconnect();
    window.__askObs = new window.MutationObserver(() => {
      const text = document.querySelector('[data-ask-live] [data-streaming]')?.textContent;
      if (text && text !== window.__askSeen.at(-1)) window.__askSeen.push(text);
    });
    window.__askObs.observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  await qbox.fill('ASK SLOWLY about clamp');
  await qbox.press('Control+Enter');
  await w.waitForFunction(() => /^#\/ask\/./.test(location.hash));
  await w.locator('[data-ask-live] [data-streaming]').waitFor({ timeout: 60_000 });
  await shot('34b-ask-as-it-comes');
  await w.locator('.turn').last().locator(':scope > .answer').waitFor({ timeout: 60_000 });
  const answer = (await w.locator('.turn').last().locator(':scope > .answer').textContent()).trim();
  assert.equal(answer, SLOW_UI.replace(/`/g, ''));
  const seen = (await w.evaluate(() => window.__askSeen)).map((x) => x.replace(/`/g, ''));
  assert.ok(seen.length >= 4, `seen in ${seen.length} pieces`);
  for (let i = 1; i < seen.length; i++) assert.ok(seen[i].startsWith(seen[i - 1]), `piece ${i}`);
  for (const x of seen) assert.ok(answer.startsWith(x), x.slice(-40));
  assert.equal(await w.locator('[data-ask-live]').count(), 0);
  // the answer ends while the screen is still being read: what was read before is not drawn over it
  const id = await w.evaluate(() => decodeURIComponent(location.hash.split('/')[2]));
  await hold('ask.stream');
  await qbox.fill('ASK SLOWLY once more');
  await qbox.press('Control+Enter');
  await held();
  const answered = () => w.evaluate(async (i) => (await window.kurultay.call('ask.get', { id: i })).value, id);
  let t;
  for (const end = Date.now() + 30_000; (t = await answered()).running && Date.now() < end; ) await w.waitForTimeout(50);
  assert.equal(t.running, false);
  const said = t.turns.at(-1).a;
  assert.ok(said);
  await w.waitForTimeout(300);
  await release();
  await answered();
  await w.locator('.turn').last().locator(':scope > .answer', { hasText: said.replace(/`/g, '') }).waitFor({ timeout: 10_000 });
  assert.equal(await w.getByText('Thinking …').count(), 0);
  // a model that only thinks: said under the question, the box open again
  await qbox.fill('ASK THINKS ONLY');
  await qbox.press('Control+Enter');
  const fail = w.locator('.turn').last().locator('.banner.fail');
  await fail.waitFor({ timeout: 60_000 });
  assert.match(await fail.textContent(), /no answer came – .* sent only their thinking\. Ask again, or pick another model|gave no answer \(it only thought\), and no other model answered/);
  assert.equal(await w.getByText('Thinking …').count(), 0);
  // the next question: the model sees the one before it too
  await qbox.fill('Did you see my question?');
  await qbox.press('Control+Enter');
  await w.locator('.turn').last().locator(':scope > .answer', { hasText: 'Yes – I saw your question.' }).waitFor({ timeout: 60_000 });
  await w.getByRole('button', { name: 'Delete' }).click();
  await w.getByRole('alertdialog', { name: 'Delete the question?' }).getByRole('button', { name: 'Delete' }).click();
  await w.waitForFunction(() => location.hash === '#/ask');
  assert.deepEqual(errors, []);
});

test('+ in the box: the skills in groups by their step – only the groups that have skills –, each opening its skills at its right; by the pointer and the keys', async () => {
  const save = async (name, tag) => assert.equal((await w.evaluate(([n, t]) => window.kurultay.call('skills.save', { target: 'global', name: n, body: `---\nname: ${n}\ndescription: ${n}\n---\n# ${n}\n`, enabled: true, always: false, keywords: [], tag: t }), [name, tag])).error, undefined);
  await save('zz-unit-tests', 'testing');
  await save('zz-e2e-tests', 'testing');
  await save('zz-roadmap', 'planning');
  await save('zz-off', 'deliver');
  await w.evaluate(() => window.kurultay.call('skills.save', { target: 'global', name: 'zz-off', body: '---\nname: zz-off\ndescription: off\n---\n# zz-off\n', enabled: false, always: false, keywords: [], tag: 'deliver' }));
  await go('#/new');
  await w.getByLabel('Message').waitFor();
  const root = await w.getByLabel('Project', { exact: true }).inputValue();
  const all = (await w.evaluate(() => window.kurultay.call('skills.all'))).value.skills.filter((k) => k.enabled !== false && (k.target === 'global' || k.target === root));
  const order = ['analysis', 'planning', 'coding', 'build', 'testing', 'formatting', 'review', 'deliver', 'general'];
  const names = { analysis: 'Analysis', planning: 'Planning', coding: 'Coding', build: 'Build', testing: 'Testing', formatting: 'Formatting', review: 'Review', deliver: 'Deliver', general: 'General' };
  const want = order.filter((t) => all.some((k) => (k.tag ?? 'general') === t));
  assert.ok(want.length > 1 && !want.includes('deliver'), `groups of the skills that are on: ${want}`);
  const box = w.getByLabel('Message');
  const composer = w.locator('.composer');
  await box.waitFor();
  await box.fill('');
  const menu = await skillsOf(composer);
  const rows = await menu.locator(':scope > button').evaluateAll((bs) => bs.map((b) => [b.querySelector('.gname')?.textContent, b.querySelector('.gcount')?.textContent, b.getAttribute('aria-haspopup'), b.getAttribute('aria-expanded')]));
  assert.deepEqual(rows, want.map((t) => [names[t], String(all.filter((k) => (k.tag ?? 'general') === t).length), 'menu', 'false']), 'only the groups that have skills, in the order of the steps, with how many');
  // the pointer on a group: its skills at its right, the first level with it
  const testing = menu.getByRole('menuitem', { name: /^Testing/ });
  await testing.hover();
  const sub = w.getByRole('menu', { name: 'Testing' });
  await sub.waitFor();
  assert.deepEqual((await sub.getByRole('menuitem').allTextContents()).sort(), ['$zz-e2e-tests', '$zz-unit-tests']);
  const geo = await w.evaluate(() => {
    // the menu of +, the groups beside its Skills, the skills beside their group
    const menus = [...document.querySelectorAll('.popmenu')];
    return menus.slice(1).map((el, i) => {
      const m = menus[i].getBoundingClientRect();
      const s = el.getBoundingClientRect();
      const row = [...menus[i].querySelectorAll('.grp')].find((b) => b.textContent.startsWith(el.getAttribute('aria-label')));
      const first = el.querySelector('button').getBoundingClientRect();
      return { name: el.getAttribute('aria-label'), right: s.left >= m.right && s.left - m.right <= 8, level: Math.abs(first.top - row.getBoundingClientRect().top) <= 2, open: row.classList.contains('open') && row.getAttribute('aria-expanded') === 'true', inside: s.right <= window.innerWidth && s.bottom <= window.innerHeight };
    });
  });
  assert.deepEqual(geo, ['Skills', 'Testing'].map((name) => ({ name, right: true, level: true, open: true, inside: true })));
  // another group under the pointer: its own skills – one menu at a time
  await menu.getByRole('menuitem', { name: /^Planning/ }).hover();
  await w.getByRole('menu', { name: 'Planning' }).waitFor();
  assert.deepEqual(await w.locator('.popmenu').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label'))), ['Add', 'Skills', 'Planning']);
  assert.deepEqual(await w.getByRole('menu', { name: 'Planning' }).getByRole('menuitem').allTextContents(), ['$zz-roadmap']);
  // a skill picked: in the message, all menus closed
  await w.getByRole('menu', { name: 'Planning' }).getByRole('menuitem', { name: '$zz-roadmap' }).click();
  assert.equal(await box.inputValue(), '$zz-roadmap ');
  assert.equal(await w.locator('.popmenu').count(), 0);
  // the keys: ↓ to a group, → opens it on its first skill, ← back to the group, Esc closes its menu, then the one before
  await skillsOf(composer);
  const at = want.indexOf('testing');
  for (let i = 0; i < at; i++) await w.keyboard.press('ArrowDown');
  assert.match(await w.evaluate(() => document.activeElement.textContent), /^Testing/);
  await w.keyboard.press('ArrowRight');
  await sub.waitFor();
  assert.match(await w.evaluate(() => document.activeElement.textContent), /^\$zz-/);
  await w.keyboard.press('ArrowDown');
  await w.keyboard.press('ArrowLeft');
  await sub.waitFor({ state: 'detached' });
  assert.match(await w.evaluate(() => document.activeElement.textContent), /^Testing/);
  await w.keyboard.press('Enter');
  await sub.waitFor();
  await w.keyboard.press('Escape');
  await sub.waitFor({ state: 'detached' });
  assert.equal(await menu.count(), 1, 'Esc closes the group first');
  await w.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  assert.match(await w.evaluate(() => document.activeElement.textContent), /^Skills/);
  await w.keyboard.press('Escape');
  await w.locator('.popmenu').waitFor({ state: 'detached' });
  // a click outside closes all
  await skillsOf(composer);
  await testing.hover();
  await sub.waitFor();
  await w.mouse.click(5, 300);
  await menu.waitFor({ state: 'detached' });
  assert.equal(await w.locator('.popmenu').count(), 0);
  // all of one step: no groups – the skills themselves, beside the menu of +
  for (const k of all.filter((x) => x.target === 'global' && x.editable !== false)) assert.equal((await w.evaluate((n) => window.kurultay.call('skills.save', { target: 'global', name: n.name, previous: n.name, body: n.body, enabled: n.enabled !== false, always: !!n.always, keywords: n.keywords ?? [], tag: 'testing' }), k)).error, undefined, k.name);
  await skillsOf(composer);
  if (!all.some((k) => k.target !== 'global' && (k.tag ?? 'general') !== 'testing')) assert.equal(await menu.locator('.grp').count(), 0);
  else assert.deepEqual(await menu.locator('.grp .gname').allTextContents(), order.filter((t) => t === 'testing' || all.some((k) => k.target !== 'global' && (k.tag ?? 'general') === t)).map((t) => names[t]));
  if (!(await menu.locator('.grp').count())) assert.ok((await menu.getByRole('menuitem').allTextContents()).includes('$zz-roadmap'));
  await w.keyboard.press('Escape');
  await w.keyboard.press('Escape');
  await box.fill('');
  assert.deepEqual(errors, []);
});

test('a note while an Auto issue works: the turn stopped for it says so (not "No change") – the note is the next turn', async () => {
  let open;
  noteHeld = new Promise((r) => (open = r));
  midAsked = false;
  fake.issues.push({ key: 'ABC-15', fields: { summary: 'Mid-step note', description: 'Write mid.txt.', status: { name: 'To Do' }, updated: '2026-12-20', project: { key: 'ABC' }, comment: { comments: [] } } });
  await w.evaluate(async () => window.kurultay.call('jira.list', { refresh: true }));
  await w.evaluate((repo) => window.kurultay.call('jira.run', { key: 'ABC-15', source: { kind: 'git', repo, target: 'main' }, mode: 'auto' }), pathToFileURL(bare).href);
  await go('#/jira/ABC-15');
  for (let i = 0; i < 600 && !midAsked; i++) await w.waitForTimeout(100);
  assert.ok(midAsked, 'the agent asked its model');
  await w.evaluate(() => window.kurultay.call('goals.add', { key: 'ABC-15', text: 'Also write mid2.txt' }));
  // the note is seen while the model still answers (a look at the notes every 250 ms) – then the answer comes
  await w.waitForTimeout(1200);
  open();
  await issueIn('ABC-15', ['mr']);
  const first = w.locator('.issuemid .turn').first();
  const handed = first.locator('.result.handed');
  await handed.waitFor({ timeout: 30_000 });
  assert.match(await handed.locator('.txt').textContent(), /^Stopped here to give the agent your note – it goes on with it in the next turn; 1 file.* changed in the work tree until then\.$/);
  assert.equal(await handed.getByRole('button', { name: 'View diff' }).count(), 1);
  assert.equal(await first.getByText(/No change/).count(), 0);
  await w.locator('.issuemid .turn').nth(1).locator('.bubble', { hasText: 'Also write mid2.txt' }).waitFor();
  assert.deepEqual(errors, []);
});

test('closing the window (its ×) ends the app – nothing of the window is used once it is gone: no error of the main process', async () => {
  const log = join(home, 'main-errors.log');
  rmSync(log, { force: true });
  // a second start while the app is open: its window comes to the front – nothing else happens
  await app.evaluate(({ app: a }) => a.emit('second-instance'));
  await w.waitForTimeout(300);
  assert.equal(await w.evaluate(() => document.title.length > 0), true, 'the window is still there');
  // the core still tells the window of changes while it closes (a session list read again, say)
  await w.evaluate(() => window.kurultay.call('sessions.list', {})).catch(() => undefined);
  const proc = app.process();
  const exited = proc.exitCode !== null ? Promise.resolve() : new Promise((r) => proc.once('exit', r));
  const tree = processTree(proc.pid);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
  await Promise.race([exited, new Promise((_, no) => setTimeout(() => no(new Error(`the app did not end within 30 s of its window closing${existsSync(log) ? `:\n${readFileSync(log, 'utf8')}` : ''}`)), 30_000))]);
  assert.equal(existsSync(log) ? readFileSync(log, 'utf8') : '', '', 'an error of the main process while it closed');
  assert.deepEqual(await leftBehind(tree), [], 'processes of the app that did not end with it');
});

test('an app left without its window (it did not end): a second start ends it and starts it again – not an error, not nothing', async () => {
  const log = join(home, 'main-errors.log');
  rmSync(log, { force: true });
  app = await _electron.launch(launchOptions());
  w = await app.firstWindow();
  await w.locator('.side').waitFor({ timeout: 60_000 });
  const proc = app.process();
  const exited = new Promise((r) => proc.once('exit', r));
  // as an older version did on its way out: the window gone, the app still running
  await app.evaluate(({ app: a, BrowserWindow }) => {
    a.removeAllListeners('window-all-closed');
    BrowserWindow.getAllWindows()[0]?.destroy();
  });
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(proc.exitCode, null, 'left running, with no window');
  const tree = processTree(proc.pid);
  // the second start (Windows tells the running one)
  await app.evaluate(({ app: a }) => a.emit('second-instance')).catch(() => undefined);
  await Promise.race([exited, new Promise((_, no) => setTimeout(() => no(new Error(`the app did not end on a second start${existsSync(log) ? `:\n${readFileSync(log, 'utf8')}` : ''}`)), 30_000))]);
  assert.equal(existsSync(log) ? readFileSync(log, 'utf8') : '', '', 'an error of the main process');
  assert.deepEqual(await leftBehind(tree), [], 'processes of the app that did not end with it');
});

test('Projects: every project has its sessions under it before one is opened; a long list ends with how many more', async () => {
  // a start of its own: two projects, one with more sessions than the panel shows at once
  const own = tmp('k-ui-tree-home-');
  const [few, many] = [tmp('k-ui-few-'), tmp('k-ui-many-')];
  const at = (n) => new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString();
  const session = (project, id, title, n) => ({ [`sessions/${id}.json`]: JSON.stringify({ id, project, title, createdAt: at(n), updatedAt: at(n), status: 'done', turns: [] }) });
  write(own, {
    'console.json': JSON.stringify({ recent: [few, many].map((path) => ({ path, lastUsed: at(0) })), history: [] }),
    ...session(few, 'few-1', 'Fix the login page', 1),
    ...Object.assign({}, ...Array.from({ length: 14 }, (_, i) => session(many, `many-${i + 1}`, `Report ${i + 1}`, i + 1))),
  });
  // (the app of the other tests has ended by now; one that runs beside it is closed after the run)
  const second = await _electron.launch(launchOptions(own));
  try {
  const w = await second.firstWindow();
  await w.setViewportSize({ width: 1440, height: 900 });
  await w.locator('.side .places').getByRole('link', { name: 'Projects', exact: true }).click();
  const tree = (path) => w.locator('.side .scroll > div', { has: w.locator(`.proj[title="${path.replace(/\\/g, '\\\\')}"]`) });
  const titles = (path) => tree(path).locator('.sess a').evaluateAll((els) => els.map((e) => e.title));
  const newest = (n) => Array.from({ length: n }, (_, i) => `Report ${14 - i}`);
  await tree(many).waitFor();
  assert.equal(await w.evaluate(() => location.hash), '#/projects', 'no project is opened');
  assert.deepEqual(await titles(few), ['Fix the login page']);
  assert.deepEqual(await titles(many), newest(12), 'the newest first');
  assert.equal(await tree(few).locator('.smore').count(), 0);
  if (shots) await w.screenshot({ path: join(shots, '35b-projects-sessions.png') });
  // opening one project leaves the sessions of the others where they are
  await tree(few).locator('a.pl').click();
  await tree(few).locator('.proj.on').waitFor();
  assert.deepEqual(await titles(many), newest(12));
  // the rest of a long list: said, and shown on a click
  assert.equal(await tree(many).locator('.smore').textContent(), '2 more');
  await tree(many).locator('.smore').click();
  await tree(many).locator('.smore').waitFor({ state: 'detached' });
  assert.deepEqual(await titles(many), newest(14));
  // a project closed by its chevron: only its own sessions go, and it stays closed when the window is loaded again
  const fold = (path) => tree(path).locator('.pfold');
  assert.equal(await fold(many).getAttribute('aria-expanded'), 'true');
  await fold(many).click();
  await tree(many).locator('.pfold[aria-expanded="false"]').waitFor();
  assert.deepEqual([await titles(many), await titles(few)], [[], ['Fix the login page']]);
  assert.equal(await tree(many).locator('.smore').count(), 0);
  if (shots) await w.screenshot({ path: join(shots, '35c-projects-closed.png') });
  await w.reload();
  await tree(many).locator('.pfold[aria-expanded="false"]').waitFor();
  assert.deepEqual(await titles(many), []);
  await fold(many).click();
  await tree(many).locator('.pfold[aria-expanded="true"]').waitFor();
  assert.deepEqual(await titles(many), newest(12));
  // a session opens straight from the panel
  await tree(few).locator('.sess a').click();
  await w.locator('.sessionhead h1', { hasText: 'Fix the login page' }).waitFor();
  // … and is the one row marked, in a light tone: its project is not marked with it
  const marked = () => w.locator('.side .scroll .on').evaluateAll((els) => els.map((e) => (e.matches('.sess') ? e.querySelector('a').title : e.title)));
  const colour = (row) => row.evaluate((e) => window.getComputedStyle(e).backgroundColor);
  const [project, open] = [tree(few).locator('.proj'), tree(few).locator('.sess')];
  await w.locator('.side .sess.on').waitFor();
  assert.deepEqual(await marked(), ['Fix the login page']);
  const none = 'rgba(0, 0, 0, 0)';
  await w.mouse.move(900, 400);
  assert.equal(await colour(project), none);
  const tone = await colour(open);
  assert.ok(tone !== none && Number(/, ([\d.]+)\)$/.exec(tone)?.[1]) < 0.1, `a light tone: ${tone}`);
  // the project's + comes with the pointer, as the delete buttons do, and goes with it – also after a click on the row
  const plus = project.locator('button[aria-label^="New session in "]');
  const buttons = [plus, project.locator('.del'), open.locator('.del')];
  const gone = () => Promise.all(buttons.map((b) => b.waitFor({ state: 'hidden' })));
  await gone();
  await open.locator('a').click();
  await w.mouse.move(900, 400);
  await gone();
  if (shots) await w.screenshot({ path: join(shots, '35d-session-open.png') });
  // the keyboard reaches them, too: Tab goes from the project's name to its + (a hidden button takes no focus)
  await project.locator('a.pl').focus();
  await w.keyboard.press('Shift+Tab');
  const label = await plus.getAttribute('aria-label');
  const reached = [];
  while (reached.length < 6 && reached.at(-1) !== label) {
    await w.keyboard.press('Tab');
    reached.push(await w.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName));
  }
  assert.equal(reached.at(-1), label, reached.join(', '));
  // a project closed over the open session is marked in its place
  await fold(few).click();
  await tree(few).locator('.proj.on').waitFor();
  assert.deepEqual(await marked(), [few]);
  await fold(few).click();
  await w.locator('.side .sess.on').waitFor();
  assert.deepEqual(await marked(), ['Fix the login page']);
  // its + starts a new session: no session is open yet, the project is what is marked
  await hoverClick(project, plus);
  await w.waitForFunction(() => location.hash.startsWith('#/new/'));
  await tree(few).locator('.proj.on').waitFor();
  assert.deepEqual(await marked(), [few]);
  await w.mouse.move(900, 400);
  await gone();
  } finally {
    await second.close();
  }
});

test('Search the work: a click elsewhere closes it and what is typed goes there; the list drawn again does not take the focus back; a click on what it found opens it', async () => {
  // a start of its own: two finished sessions to look for
  const own = tmp('k-ui-search-home-');
  const project = tmp('k-ui-search-');
  const at = new Date(Date.UTC(2026, 0, 1)).toISOString();
  const session = (id, title) => ({ [`sessions/${id}.json`]: JSON.stringify({ id, project, title, createdAt: at, updatedAt: at, status: 'done', turns: [] }) });
  write(own, {
    'console.json': JSON.stringify({ recent: [{ path: project, lastUsed: at }], history: [] }),
    ...session('one', 'Fix the login page'),
    ...session('two', 'Write the report'),
  });
  const second = await _electron.launch(launchOptions(own));
  try {
    const w = await second.firstWindow();
    await w.setViewportSize({ width: 1440, height: 900 });
    const side = w.locator('.side');
    const button = side.getByRole('button', { name: 'Search the work' });
    const box = side.getByRole('searchbox', { name: 'Search the work' });
    const message = w.getByLabel('Message');
    const row = (title) => side.locator('.wk > a', { hasText: title });
    const focused = (el) => el.evaluate((x) => x === document.activeElement);
    const closed = async () => {
      await box.waitFor({ state: 'detached' });
      await row('Write the report').waitFor();
      assert.equal(await button.getAttribute('aria-pressed'), 'false');
    };
    const open = async (text) => {
      await button.click();
      await w.waitForFunction(() => document.activeElement?.matches('.sfind'));
      assert.equal(await box.inputValue(), '', 'what was looked for before is gone');
      await box.fill(text);
      await row('Write the report').waitFor({ state: 'detached' });
    };
    /** something changes in Kurultay, as while a work runs: the sidebar reads its lists again */
    const change = () => w.evaluate((p) => window.kurultay.call('projects.add', { path: p }), tmp('k-ui-search-more-'));
    const home = () => w.evaluate(() => (location.hash = '#/new'));
    await side.locator('.places').waitFor();
    await home();
    await row('Fix the login page').waitFor();

    // the focus moved on by the keyboard: the search stays open, and drawn again it does not take the focus
    await open('login');
    await message.focus();
    await side.locator('.scroll').evaluate((el) => (el.dataset.old = '1'));
    await change();
    await side.locator('.scroll[data-old]').waitFor({ state: 'detached' });
    assert.equal(await box.inputValue(), 'login');
    assert.ok(await focused(message), 'the focus stays in the message');
    // … and what it had left out is there again when its text goes
    await box.fill('');
    await row('Write the report').waitFor({ timeout: 5000 });
    await box.fill('login');
    await row('Write the report').waitFor({ state: 'detached' });

    // a click elsewhere closes it; what is typed goes there
    await message.click();
    await closed();
    await w.keyboard.type('hello');
    assert.equal(await message.inputValue(), 'hello');
    // also where nothing takes the focus
    await open('login');
    await side.locator('.scroll').click({ position: { x: 100, y: 400 } });
    await closed();

    // a click in it, and text selected in it with the mouse let go outside, leave it open
    await open('login');
    await box.click();
    const b = await box.boundingBox();
    await w.mouse.move(b.x + 40, b.y + b.height / 2);
    await w.mouse.down();
    await w.mouse.move(b.x + 40, b.y + 300, { steps: 4 });
    await w.mouse.up();
    await w.waitForTimeout(200);
    assert.equal(await box.inputValue(), 'login');
    // Escape and its button close it
    await box.press('Escape');
    await closed();
    await open('login');
    await button.click();
    await closed();

    // a click on what it found opens it – also when the list waits to be drawn again until the search is left
    await open('login');
    await change();
    await w.waitForTimeout(1500);
    const r = await row('Fix the login page').boundingBox();
    await w.mouse.move(r.x + 60, r.y + r.height / 2);
    await w.mouse.down();
    await w.waitForTimeout(150);
    await w.mouse.up();
    await w.locator('.sessionhead h1', { hasText: 'Fix the login page' }).waitFor({ timeout: 10_000 });
    await home();
    await closed();
  } finally {
    await second.close();
  }
});

test('the sidebar while something works: what is under the pointer stays as it is, a press opens what was pressed, the focus stays on its row', async () => {
  // a start of its own: the core's lists are the test's, and it says when something changed – as it does every second while a work runs
  const second = await _electron.launch(launchOptions(tmp('k-ui-steady-home-')));
  try {
    const w = await second.firstWindow();
    await w.setViewportSize({ width: 1280, height: 700 });
    const at = (n) => new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString();
    const session = (n, more) => ({ id: `s${n}`, title: `Work ${n}`, status: 'done', updatedAt: at(n), ...more });
    const mr = (n, project) => ({ id: `m${n}`, iid: n, project, title: `Change ${n}`, group: 'unreviewed', author: { username: 'ali', name: 'Ali' }, sourceBranch: `b${n}`, targetBranch: 'main' });
    const lists = {
      look: 0,
      'projects.list': [{ path: '/p/app', name: 'app', branch: 'main', sessions: [session(99, { title: 'Runs', status: 'running' }), ...Array.from({ length: 30 }, (_, i) => session(30 - i))] }],
      'jira.queue': { paused: true, history: [], items: Array.from({ length: 40 }, (_, i) => ({ key: `ABC-${i}`, title: `Issue ${i}`, state: 'queued', position: i + 1 })) },
      'reviews.list': { configured: true, fetchedAt: at(1), items: Array.from({ length: 12 }, (_, i) => mr(i + 1, `team/p${i + 1}`)) },
    };
    await second.evaluate(({ ipcMain }, made) => {
      const core = ipcMain._invokeHandlers.get('call');
      ipcMain.removeHandler('call');
      ipcMain.handle('call', async (e, method, params) => {
        // (`late`: the git server answers last, after everything else was drawn)
        if (method === 'reviews.list' && made.late) await new Promise((r) => setTimeout(r, made.late));
        if (method in made) return { ok: true, value: made[method] };
        const r = await core(e, method, params);
        // (Jira's mark at the foot says which look this is: the sidebar has drawn it when its name is there)
        return method === 'status.get' && r.ok ? { ...r, value: { ...r.value, jira: `Jira ${made.look}` } } : r;
      });
      globalThis.__lists = made;
    }, lists);
    /** the core says that something changed, and the sidebar has read its lists again (it does so at most once a second) … */
    const read = async (more = {}) => {
      Object.assign(lists, more, { look: lists.look + 1 });
      const calls = () => w.evaluate(() => window.kurultayCalls['status.get'] ?? 0);
      const before = await calls();
      await second.evaluate(({ BrowserWindow }, made) => {
        Object.assign(globalThis.__lists, made);
        BrowserWindow.getAllWindows()[0].webContents.send('change', { topic: 'projects' });
      }, lists);
      while ((await calls()) === before) await w.waitForTimeout(50);
      await w.waitForTimeout(400);
    };
    /** … and is drawn with them */
    const drawn = async (more) => {
      await read(more);
      await w.locator(`.side .svcmark.jira[title^="Jira ${lists.look} "]`).waitFor();
    };
    const side = w.locator('.side');
    const icon = (name) => side.locator('.places').getByRole('link', { name, exact: true });
    const row = (title) => side.locator('.sess', { has: w.locator(`a[title="${title}"]`) });
    const middle = async (el) => { const b = await el.boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
    const go = async (hash) => {
      await w.evaluate((h) => (location.hash = h), hash);
      await w.waitForFunction((h) => location.hash === h, hash);
      await drawn();
    };
    const hash = () => w.evaluate(() => location.hash);
    await side.locator('.places').waitFor();
    await go('#/new');
    await row('Runs').waitFor();

    // looked at frame by frame while it is drawn again, twice: the same element, lit all the time
    for (const [name, el] of [['an icon', icon('Projects')], ['New session', side.locator('button.new')], ['a row', row('Work 28').locator('a')], ['Settings', side.locator('.foot').getByRole('link', { name: 'Settings', exact: true })]]) {
      await w.mouse.move(...(await middle(el)));
      await w.waitForTimeout(300);
      await el.evaluate(async (e) => {
        // (once it is lit)
        await Promise.all((e.closest('.wk') ?? e).getAnimations({ subtree: true }).map((a) => a.finished));
        const lit = (x) => { const c = window.getComputedStyle(x.closest('.wk') ?? x); return `${c.backgroundColor} ${c.backgroundImage} ${window.getComputedStyle(x).color}`; };
        const seen = (window.__seen = { on: true, frames: 0, other: 0, look: new Set([lit(e)]) });
        const r = e.getBoundingClientRect();
        const frame = () => {
          const now = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest(e.tagName);
          seen.frames++;
          if (now !== e || !e.matches(':hover')) seen.other++;
          if (now) seen.look.add(lit(now));
          if (seen.on) window.requestAnimationFrame(frame);
        };
        window.requestAnimationFrame(frame);
      });
      await drawn();
      await drawn();
      const seen = await w.evaluate(() => { window.__seen.on = false; return { ...window.__seen, look: [...window.__seen.look] }; });
      assert.ok(seen.frames > 5, `${name}: ${seen.frames} frames`);
      assert.equal(seen.other, 0, `${name}: the same element under the pointer in each of ${seen.frames} frames`);
      assert.equal(seen.look.length, 1, `${name} is lit all the time: ${seen.look.join(' | ')}`);
    }
    // … and the mark of what runs goes on, it does not begin again
    const beat = () => row('Runs').locator('.smark').evaluate((e) => e.getAnimations()[0].currentTime);
    const before = await beat();
    await drawn();
    assert.ok((await beat()) > before + 200, 'the mark goes on');

    // pressed while it is drawn again
    const press = async (el, meanwhile) => {
      const [x, y] = await middle(el);
      await w.mouse.move(x, y);
      await w.mouse.down();
      await meanwhile([x, y]);
      await w.mouse.up();
    };
    await press(icon('Jira'), () => read());
    await w.waitForFunction(() => location.hash === '#/jira');
    // … a row, when others come above it: they come once it is let go
    await go('#/projects');
    await press(row('Work 29').locator('a'), async () => {
      const top = await row('Work 29').evaluate((e) => e.getBoundingClientRect().top);
      await read({ 'projects.list': [{ path: '/p/first', name: 'first', sessions: [session(100), session(101)] }, ...lists['projects.list']] });
      assert.equal(await row('Work 29').evaluate((e) => e.getBoundingClientRect().top), top, 'the pressed row stays under the pointer');
    });
    await w.waitForFunction(() => location.hash === '#/s/s29');
    await row('Work 101').waitFor();
    // … when the screen moves on by itself meanwhile (a session that was just sent opens)
    await press(icon('Queue'), async () => {
      await w.evaluate(() => (location.hash = '#/s/s28'));
      await row('Work 28').waitFor();
      await w.waitForTimeout(200);
    });
    await w.waitForFunction(() => location.hash === '#/queue');
    await go('#/new');
    await press(side.getByRole('button', { name: 'Search the work' }), async () => {
      await w.evaluate(() => (location.hash = '#/s/s28'));
      await w.waitForTimeout(200);
    });
    await side.getByRole('searchbox', { name: 'Search the work' }).waitFor();
    await w.keyboard.press('Escape');
    // … and when the hand moves a little: a click, not a link dragged away
    await press(icon('Skills'), async ([x, y]) => {
      await w.mouse.move(x + 3, y);
      await w.mouse.move(x + 8, y);
    });
    await w.waitForFunction(() => location.hash === '#/skills');
    // a press that ended where the page did not hear it holds nothing back
    await go('#/new');
    await icon('Jira').evaluate((e) => e.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true })));
    await w.mouse.move(800, 300);
    await drawn({ 'projects.list': [{ ...lists['projects.list'][1], sessions: [session(102), ...lists['projects.list'][1].sessions] }] });
    await row('Work 102').waitFor({ timeout: 5000 });

    // what stays does what the new one does: the key that opened the models' list closes it, and the bin of a session
    // knows of the work tree it has got since
    const models = side.locator('button.minfo');
    for (const open of ['true', 'false']) {
      await models.click();
      await side.locator(`button.minfo[aria-expanded="${open}"]`).waitFor();
    }
    const [app] = lists['projects.list'];
    await drawn({ 'projects.list': [{ ...app, sessions: app.sessions.map((x) => (x.title === 'Work 29' ? { ...x, tree: '/trees/29' } : x)) }] });
    await row('Work 29').hover();
    await row('Work 29').getByRole('button', { name: 'Delete session Work 29' }).click();
    const sure = w.getByRole('alertdialog');
    await sure.getByText('Its work tree goes too').waitFor();
    await sure.getByRole('button', { name: 'Cancel' }).click();
    // … and Search was drawn on Home, and is pressed on another place
    await go('#/queue');
    await side.getByRole('button', { name: 'Search the work' }).click();
    await side.getByRole('searchbox', { name: 'Search the work' }).waitFor();
    assert.equal(await hash(), '#/new');
    await read();
    await w.keyboard.type('work 27');
    await row('Work 26').waitFor({ state: 'detached' });
    await row('Work 27').waitFor();
    await w.keyboard.press('Escape');
    await row('Work 26').waitFor();

    // the keyboard stays on its row, also when another one comes above it
    await row('Work 30').locator('a').focus();
    await drawn({ 'projects.list': [{ ...lists['projects.list'][0], sessions: [session(103), ...lists['projects.list'][0].sessions] }] });
    await row('Work 103').waitFor();
    assert.equal(await w.evaluate(() => document.activeElement?.title), 'Work 30');
    // a row that only changes its place takes the focus with it
    await drawn({ 'projects.list': [{ ...lists['projects.list'][0], sessions: lists['projects.list'][0].sessions.map((x) => (x.title === 'Work 30' ? { ...x, updatedAt: at(500) } : x)) }] });
    assert.equal(await side.locator('[data-group="done"] .wk').first().locator('a').getAttribute('title'), 'Work 30', 'the newest is first');
    assert.equal(await w.evaluate(() => document.activeElement?.title), 'Work 30');

    // the list of another place begins at its top; the same one stays where it was read
    const list = side.locator('.scroll');
    await list.evaluate((e) => (e.scrollTop = 200));
    await drawn();
    assert.equal(await list.evaluate((e) => e.scrollTop), 200);
    for (const place of ['#/projects', '#/queue']) {
      await go(place);
      assert.equal(await list.evaluate((e) => e.scrollTop), 0, place);
      if (place === '#/projects') {
        await side.locator('.smore').click();
        await row('Work 1').waitFor();
      }
      await list.evaluate((e) => (e.scrollTop = 200));
      assert.equal(await list.evaluate((e) => e.scrollTop), 200, `${place} is long enough`);
    }

    // Review: the open list of projects stays while things change – one looks for a project in it, and picks that one,
    // also when another project came above it meanwhile
    await go('#/review');
    const items = side.locator('a.item');
    const project = side.getByLabel('Project', { exact: true });
    const find = w.getByLabel('Find in the list');
    await items.nth(11).waitFor();
    await project.selectOption('team/p8');
    await items.filter({ hasText: 'p8!8' }).waitFor();
    await project.click();
    await find.waitFor();
    await read();
    await w.keyboard.type('p7');
    await read({ 'reviews.list': { ...lists['reviews.list'], items: [mr(20, 'team/a'), ...lists['reviews.list'].items] } });
    assert.equal(await project.getAttribute('aria-expanded'), 'true');
    await w.keyboard.press('Enter');
    await find.waitFor({ state: 'detached' });
    await items.filter({ hasText: 'p7!7' }).waitFor();
    assert.deepEqual([await project.inputValue(), await items.count()], ['team/p7', 1]);
    await w.mouse.click(800, 400);
    await side.locator('option[value="team/a"]').waitFor({ state: 'attached' });
    assert.deepEqual([await project.inputValue(), await items.count()], ['team/p7', 1]);
    // … nor does the last one of the list lose its place to another
    await project.selectOption('team/p9');
    await w.mouse.click(800, 400);
    await drawn({ late: 800, 'reviews.list': { ...lists['reviews.list'], items: [mr(22, 'team/b'), ...lists['reviews.list'].items] } });
    await side.locator('option[value="team/b"]').waitFor({ state: 'attached' });
    assert.deepEqual([await project.inputValue(), await items.count()], ['team/p9', 1]);
    await project.selectOption('team/p7');
    await w.mouse.click(800, 400);
    // … left without a choice, the panel is drawn with what came meanwhile; and it closes when the screen moves on by itself
    await drawn({ late: 0 });
    await project.click();
    await find.waitFor();
    await read({ 'reviews.list': { ...lists['reviews.list'], items: [mr(23, 'team/p7'), ...lists['reviews.list'].items] } });
    assert.equal(await items.count(), 1, 'it waits while the list is open');
    await w.mouse.click(800, 400);
    await find.waitFor({ state: 'detached' });
    await items.nth(1).waitFor({ timeout: 5000 });
    await project.click();
    await find.waitFor();
    await w.evaluate(() => (location.hash = '#/s/s28'));
    await find.waitFor({ state: 'detached' });
    await row('Work 28').waitFor();
    await go('#/review');
    // a box that was left with no word of it (the screen changed while the window was behind another) holds nothing back
    await go('#/new');
    await side.getByRole('button', { name: 'Search the work' }).click();
    await w.waitForFunction(() => document.activeElement?.matches('.sfind'));
    await read();
    await w.evaluate(() => {
      const unheard = new window.AbortController();
      window.addEventListener('blur', (e) => e.stopImmediatePropagation(), { capture: true, signal: unheard.signal });
      window.addEventListener('hashchange', () => setTimeout(() => unheard.abort()), { signal: unheard.signal });
      location.hash = '#/review';
    });
    await items.first().waitFor();
    await side.getByLabel('Filter merge requests').click();
    await read({ 'reviews.list': { ...lists['reviews.list'], items: [mr(21, 'team/p7'), ...lists['reviews.list'].items] } });
    assert.equal(await items.count(), 2, 'it waits while one is in a box');
    await w.mouse.click(800, 400);
    await items.nth(2).waitFor({ timeout: 5000 });
    // … and its search fills the list that is on the page
    await project.selectOption('');
    await items.nth(15).waitFor();
    await side.getByLabel('Filter merge requests').fill('Change 12');
    await w.waitForFunction(() => document.querySelectorAll('.side a.item').length === 1);
  } finally {
    await second.close();
  }
});

test('a diff with lines longer than its window scrolls sideways to their end: the Changes window and a local review', async () => {
  // a start of its own: a project with a long line in a changed file, and a review of it that is done
  const own = tmp('k-ui-wide-home-');
  const long = `export const LONG = '${'abcdefghi '.repeat(60)}END';`;
  const many = Array.from({ length: 120 }, (_, i) => `export const v${i} = ${i};`);
  const proj = write(tmp('k-ui-wide-'), { 'src/wide.js': 'export const a = 1;\n', 'src/z-short.js': 'const z = 1;\n' });
  git(proj, 'init', '-q', '-b', 'main');
  git(proj, 'config', 'user.name', 'Dev');
  git(proj, 'config', 'user.email', 'dev@example.com');
  git(proj, 'add', '-A');
  git(proj, 'commit', '-qm', 'feat: the app');
  write(proj, { 'src/wide.js': `${['export const a = 1;', long, ...many].join('\n')}\n`, 'src/z-short.js': `const z = 2;\n${'z();\n'.repeat(60)}` });
  const at = new Date(Date.UTC(2026, 0, 1)).toISOString();
  write(own, {
    'console.json': JSON.stringify({ recent: [{ path: proj, lastUsed: at }], history: [] }),
    'sessions/wide-1.json': JSON.stringify({ id: 'wide-1', project: proj, title: 'Long lines', createdAt: at, updatedAt: at, status: 'done', turns: [] }),
  });
  process.env.KURULTAY_HOME = own;
  const state = projectStateDir(proj);
  process.env.KURULTAY_HOME = home;
  assert.ok(state.startsWith(own), 'the review is put in the home of this test');
  const finding = { id: 'f1', path: 'src/wide.js', line: 2, reviewedLine: 2, text: long, severity: 'major', body: 'The line is long.', code: [], state: 'open' };
  write(state, {
    'local-review.json': JSON.stringify({
      root: proj, scope: { kind: 'uncommitted' }, branch: 'main', head: 'x', base: 'x', status: 'done', startedAt: at, endedAt: at, languages: [], skills: [], added: 121, removed: 0, summary: '', findings: [finding],
      files: [{ path: 'src/wide.js', oldPath: 'src/wide.js', status: 'modified', binary: false, added: 121, removed: 0, rows: [{ kind: 'hunk', text: '@@ -1 +1,122 @@' }, { kind: 'ctx', old: 1, line: 1, text: 'export const a = 1;' }, ...[long, ...many].map((text, i) => ({ kind: 'add', line: i + 2, text }))] }],
    }),
  });
  const second = await _electron.launch(launchOptions(own));
  try {
    const w = await second.firstWindow();
    await w.setViewportSize({ width: 1440, height: 900 });
    await w.locator('.side').waitFor();
    // the Changes window
    await w.evaluate(() => { location.hash = '#/s/wide-1'; });
    await w.locator('aside.details').getByRole('tab', { name: 'Git' }).click();
    await w.locator('.gfile[data-path="src/wide.js"] button.p').click();
    const files = w.getByRole('dialog', { name: /^Changes/ }).locator('.dvfiles');
    const line = files.locator('.dvl.add', { hasText: 'LONG' });
    await line.waitFor();
    /** the right end of a line's text against the right end of what is seen of the box */
    const past = (row, box) => row.evaluate((e, b) => { const r = document.createRange(); r.selectNodeContents(e); return Math.round(r.getBoundingClientRect().right - document.querySelector(b).getBoundingClientRect().right); }, box);
    assert.ok((await past(line.locator('.code'), '.dvfiles')) > 500, 'the line is longer than the window');
    await line.hover();
    await w.mouse.wheel(5000, 0);
    await w.waitForFunction(() => { const e = document.querySelector('.dvfiles'); return e.scrollLeft > 0 && e.scrollLeft + e.clientWidth >= e.scrollWidth - 1; });
    assert.ok((await past(line.locator('.code'), '.dvfiles')) <= 0, 'its end is seen');
    const name = await files.evaluate((e) => { const [r, b] = [e.querySelector('.dvfh').getBoundingClientRect(), e.getBoundingClientRect()]; return [r.left - b.left, r.right - b.left - e.clientWidth].map((x) => Math.abs(x) <= 1); });
    assert.deepEqual(name, [true, true], "the file's name stays in view, beside the scrollbar");
    // the tint of a short line goes on as far as the long one's
    const rights = await files.locator('.dvl.add').evaluateAll((els) => [...new Set(els.map((e) => Math.round(e.getBoundingClientRect().right)))]);
    assert.equal(rights.length, 1);
    if (shots) await w.screenshot({ path: join(shots, '36-diff-scrolled.png') });
    // another file chosen on the left now: its lines from their start on (they are short – it was an empty green box)
    await w.locator('.diffview nav button[data-nav="src/z-short.js"]').click();
    const short = await files.evaluate((e) => {
      const b = e.getBoundingClientRect();
      const file = e.querySelector('.dvfile[data-file="src/z-short.js"]');
      const r = document.createRange();
      r.selectNodeContents(file.querySelector('.dvl.add .code'));
      const text = r.getBoundingClientRect();
      return { at: e.scrollLeft, text: text.left >= b.left && text.right <= b.right && text.top >= b.top && text.bottom <= b.bottom, name: Math.abs(file.getBoundingClientRect().top - b.top) <= 1 };
    });
    assert.deepEqual(short, { at: 0, text: true, name: true });
    await w.keyboard.press('Escape');
    // the local review: its scrollbar is in view though the end of the file is not, and moves the diff
    await w.evaluate((p) => { location.hash = `#/review/local/${encodeURIComponent(p)}`; }, proj);
    const box = w.locator('details.lrfilebox[data-file="src/wide.js"]');
    const bar = box.locator('.dscroll');
    await bar.waitFor();
    const seen = await bar.evaluate((e) => { const r = e.getBoundingClientRect(); const page = e.closest('.rvpage').getBoundingClientRect(); return [Math.abs(page.bottom - r.bottom) <= 1, e.parentElement.getBoundingClientRect().bottom > page.bottom]; });
    assert.deepEqual(seen, [true, true], 'the bar is in view, the end of the file is not');
    await bar.evaluate((e) => { e.scrollLeft = e.scrollWidth; });
    await w.waitForFunction(() => { const e = document.querySelector('.lrdiff'); return e.scrollLeft > 0 && e.scrollLeft + e.clientWidth >= e.scrollWidth - 1; });
    assert.ok((await past(box.locator('.dl.add', { hasText: 'LONG' }), '.lrdiff')) <= 0, 'the end of the line is seen');
    const note = await box.locator('.lrnotes').evaluate((e) => { const [a, b] = [e.getBoundingClientRect(), e.closest('.lrdiff').getBoundingClientRect()]; return [a.left - b.left, a.right - b.right].map((x) => Math.abs(x) <= 1); });
    assert.deepEqual(note, [true, true], 'the finding stays in view');
    if (shots) await w.screenshot({ path: join(shots, '36b-local-review-scrolled.png') });
    // the diff moved by the wheel moves the bar
    await box.locator('.dl.add', { hasText: 'LONG' }).hover();
    await w.mouse.wheel(-9000, 0);
    await w.waitForFunction(() => document.querySelector('.dscroll').scrollLeft === 0);
  } finally {
    await second.close();
  }
});

test('a very large change: every file is in its window, in its place and with all its lines, and the window opens with few of them drawn; what is far too large for one look is read when one comes to it', async () => {
  const own = tmp('k-ui-large-home-');
  const at = new Date(Date.UTC(2026, 0, 1)).toISOString();
  const js = (f, n) => Array.from({ length: n }, (_, i) => `const f${f}_${i + 1} = ${i + 1};\n`).join('');
  const file = (f) => `src/f${String(f).padStart(2, '0')}.js`;
  // 60 files of 450 lines, three that are more than is read at once by themselves (two of many lines, one of one line), one after them; a large new one and a small one
  const small = Array.from({ length: 60 }, (_, f) => f);
  const proj = write(tmp('k-ui-large-'), { ...Object.fromEntries(small.map((f) => [file(f), `// ${f}\n`])), 'lib/lock.json': '{}\n', 'lib/one-line.js': '1\n', 'src/f15.json': '{}\n', 'zz/last.js': '// z\n' });
  git(proj, 'init', '-q', '-b', 'main');
  git(proj, 'config', 'user.name', 'Dev');
  git(proj, 'config', 'user.email', 'dev@example.com');
  git(proj, 'config', 'core.autocrlf', 'false');
  git(proj, 'add', '-A');
  git(proj, 'commit', '-qm', 'feat: the app');
  const entry = (i) => `  "package-${i}": { "version": "1.${i}.0", "resolved": "a registry" },`;
  const lock = `${Array.from({ length: 80_000 }, (_, i) => entry(i + 1)).join('\n')}\n`;
  write(proj, { ...Object.fromEntries(small.map((f) => [file(f), js(f, 450)])), 'lib/lock.json': lock, 'lib/one-line.js': `${'0123456789'.repeat(520_000)}\n`, 'src/f15.json': lock, 'zz/last.js': js('z', 450), 'zzy-large.txt': lock, 'zzz-new.txt': 'the new one\n' });
  // the same files as what a session's turn changed: with comments on their lines
  const patch = join(own, 'turn.diff');
  writeFileSync(patch, git(proj, 'diff', 'HEAD', '--', 'src/*.js'));
  write(own, {
    'console.json': JSON.stringify({ recent: [{ path: proj, lastUsed: at }], history: [] }),
    'sessions/large-1.json': JSON.stringify({ id: 'large-1', project: proj, title: 'Much', createdAt: at, updatedAt: at, status: 'done', turns: [{ id: 't1', text: 'Do much', at, mode: 'task', steps: [], todos: [], result: { status: 'done', files: small.map((f) => ({ path: file(f), status: 'modified', added: 450, removed: 1 })), applied: true, diffPath: patch } }] }),
  });
  const second = await _electron.launch(launchOptions(own));
  try {
    const w = await second.firstWindow();
    const failed = [];
    w.on('pageerror', (e) => failed.push(e.message));
    await w.setViewportSize({ width: 1440, height: 900 });
    await w.locator('.side').waitFor();
    await w.evaluate(() => { location.hash = '#/s/large-1'; });
    await w.locator('aside.details').getByRole('tab', { name: 'Git' }).click();
    const win = w.getByRole('dialog', { name: /^Changes/ });
    const files = win.locator('.dvfiles');
    /** the file at the top of the window and the lines of it that are seen (a place with nothing drawn in it is said) */
    const seen = () => files.evaluate((e) => {
      const b = e.getBoundingClientRect();
      const at = (y) => document.elementFromPoint(b.left + 200, b.top + y);
      const file = at(60).closest('.dvfile');
      const rows = [...file.querySelectorAll('.dvl')].filter((r) => { const q = r.getBoundingClientRect(); return q.top >= b.top + 30 && q.bottom <= b.bottom; });
      return { file: file.dataset.file, top: Math.abs(file.getBoundingClientRect().top - b.top) <= 1, first: rows[0]?.querySelector('.code').textContent, last: rows.at(-1)?.querySelector('.code').textContent, empty: [60, b.height / 2, b.height - 30].filter((y) => !at(y)?.closest('.dvl, .dvfh')).length };
    });
    const until = async (is, why) => {
      let s;
      for (let i = 0; i < 100; i++) {
        s = await seen();
        if (is(s)) return s;
        await new Promise((r) => setTimeout(r, 100));
      }
      assert.fail(`${why}: ${JSON.stringify(s)}`);
    };

    // a file of the panel's list that was missing: the window opens at it
    await w.locator('.gfile[data-path="zz/last.js"] button.p').click();
    await win.waitFor();
    const last = await seen();
    assert.deepEqual([last.file, last.first, last.last?.startsWith('+const fz_')], ['zz/last.js', '@@ -1 +1,450 @@', true]);
    const names = await win.locator('nav button').evaluateAll((els) => els.map((e) => [e.dataset.nav, e.querySelector('.mono').textContent]));
    assert.deepEqual(names, [['lib/lock.json', '+80000 −1'], ['lib/one-line.js', '+1 −1'], ...small.flatMap((f) => [[file(f), '+450 −1'], ...(f === 15 ? [['src/f15.json', '+80000 −1']] : [])]), ['zz/last.js', '+450 −1'], ['zzy-large.txt', '…'], ['zzz-new.txt', '+1 −0']]);
    const total = () => win.locator('header').textContent();
    assert.match(await total(), new RegExp(`66 files · at least \\+${160_000 + 61 * 450 + 2} −64`));
    assert.deepEqual(await files.locator('.dvfile').evaluateAll((els) => els.map((e) => e.dataset.file)), names.map(([n]) => n), 'in the order of the list');
    assert.ok((await files.locator('.dvl').count()) < 3000, 'only what is near is drawn');
    if (shots) await w.screenshot({ path: join(shots, '36d-large-change.png') });

    // the last one chosen: it stays in view while the large one before it, of which only the name was there, gets its lines
    await win.locator('nav [data-nav="zzz-new.txt"]').click();
    await win.locator('nav [data-nav="zzy-large.txt"] .plus', { hasText: '+80000' }).waitFor();
    assert.match(await total(), new RegExp(`66 files · \\+${240_000 + 61 * 450 + 2} −64`));
    const foot = () => files.evaluate((e) => { const b = e.getBoundingClientRect(); const f = e.querySelector('.dvfile[data-file="zzz-new.txt"]').getBoundingClientRect(); return f.top >= b.top - 1 && f.bottom <= b.bottom; });
    assert.ok(await foot());

    // each file chosen: there at once, from its first line
    for (const f of [0, 31, 59, 7]) {
      await win.locator(`nav [data-nav="${file(f)}"]`).click();
      const s = await seen();
      assert.deepEqual([s.file, s.top, s.first, s.empty], [file(f), true, '@@ -1 +1,450 @@', 0]);
    }
    // by the wheel through a file and into the next one: no line missing, none twice
    await files.hover();
    const read = new Set();
    for (let i = 0; i < 90 && (await seen()).file === file(7); i++) {
      await w.mouse.wheel(0, 400);
      await w.waitForTimeout(20);
      for (const l of await files.locator(`.dvfile[data-file="${file(7)}"] .dvl.add .n:nth-child(3)`).allTextContents()) read.add(l);
    }
    await until((s) => s.file === file(8) && !s.empty, 'the next file');
    assert.deepEqual([...read].map(Number).sort((a, b) => a - b), Array.from({ length: 450 }, (_, i) => i + 1));
    assert.equal(await files.locator(`.dvfile[data-file="${file(7)}"] .dvl.add`).count(), 450);

    // one that was only named: read when it is chosen, from its first line – and wherever one goes in it
    await win.locator('nav [data-nav="lib/lock.json"]').click();
    const top = await until((s) => s.file === 'lib/lock.json' && s.first, 'its lines are read');
    assert.deepEqual([top.top, top.first], [true, '@@ -1 +1,80000 @@']);
    await files.hover();
    await w.mouse.wheel(0, 10);
    const end = await files.evaluate((e) => { const f = e.querySelector('.dvfile[data-file="lib/lock.json"]'); e.scrollTop = f.offsetTop + f.offsetHeight - e.clientHeight - 2; return f.offsetHeight; });
    assert.ok(end > 80_000 * 20, `as high as all its lines: ${end}`);
    await until((s) => s.file === 'lib/lock.json' && !s.empty && s.last === `+${entry(80_000)}`, 'its last line');
    // everything in one line: cut where it is shown, and said
    await win.locator('nav [data-nav="lib/one-line.js"]').click();
    await files.locator('.dvfile[data-file="lib/one-line.js"] .dvcut', { hasText: '… 5,180,000 more characters' }).waitFor({ state: 'attached' });
    // git cannot be asked: said there, and tried again
    const head = readFileSync(join(proj, '.git', 'HEAD'), 'utf8');
    writeFileSync(join(proj, '.git', 'HEAD'), 'nothing\n');
    await win.locator('nav [data-nav="src/f15.json"]').click();
    const undone = files.locator('.dvfile[data-file="src/f15.json"]');
    await undone.getByText(/^Its changes could not be read: .*not a git repository/).waitFor();
    writeFileSync(join(proj, '.git', 'HEAD'), head);
    // … and undone meanwhile: that is said, too
    git(proj, 'checkout', '--', 'src/f15.json');
    await undone.getByRole('button', { name: 'Try again' }).click();
    await undone.getByText('It has no change any more.').waitFor();
    assert.ok((await undone.boundingBox()).height < 200, 'and takes no more room than that');
    assert.match(await win.locator('header').textContent(), new RegExp(`66 files · \\+${160_000 + 61 * 450 + 2} −63`));
    // a file was chosen, then one goes elsewhere by the scrollbar: one is not taken back while other files get their lines
    await win.locator(`nav [data-nav="${file(20)}"]`).click();
    const bar = await files.evaluate((e) => { const b = e.getBoundingClientRect(); return { x: b.left + e.clientWidth + (b.width - e.clientWidth) / 2, y: b.top + 14 + ((e.clientHeight - 28) * (e.scrollTop + e.clientHeight / 2)) / e.scrollHeight, down: e.clientHeight / 3 }; });
    const was = await files.evaluate((e) => e.scrollTop);
    await w.mouse.move(bar.x, bar.y);
    await w.mouse.down();
    await w.mouse.move(bar.x, bar.y + bar.down / 10, { steps: 5 });
    await w.waitForTimeout(400);
    const now = await files.evaluate((e) => e.scrollTop);
    await w.mouse.up();
    assert.ok(now > was + 1000, `${was} → ${now}`);
    await until((s) => !s.empty, 'the lines where the scrollbar was let go');

    // text larger: the lines not drawn yet take their room as they will
    await win.locator(`nav [data-nav="${file(20)}"]`).click();
    for (let i = 0; i < 4; i++) await win.getByRole('button', { name: 'Larger text' }).click();
    await win.locator(`nav [data-nav="${file(40)}"]`).click();
    const large = await seen();
    assert.deepEqual([large.file, large.top, large.first, large.empty], [file(40), true, '@@ -1 +1,450 @@', 0]);
    await win.getByRole('button', { name: 'Usual text size' }).click();

    await win.getByRole('button', { name: 'Close' }).click();

    // the session's own changes: a comment far down in a file is written, kept and sent as in a small one, and nothing jumps
    await w.locator('.turn').getByRole('button', { name: 'View diff' }).first().click();
    await win.locator(`nav [data-nav="${file(33)}"]`).click();
    await files.hover();
    for (let i = 0; i < 14; i++) await w.mouse.wheel(0, 500);
    const row = files.locator(`[data-line="${file(33)}:new:320"]`);
    await row.scrollIntoViewIfNeeded();
    const place = async () => Math.round((await row.boundingBox()).y);
    const before = await place();
    await row.hover();
    await win.getByRole('button', { name: `Comment on line 320 of ${file(33)}` }).click();
    await win.getByLabel('Comment on line 320', { exact: true }).fill('Why this one?');
    assert.ok(Math.abs((await place()) - before) <= 1, 'the line stays where it is');
    await win.getByRole('button', { name: 'Add comment' }).click();
    await win.locator('.dvc', { hasText: 'Why this one?' }).waitFor();
    assert.ok(Math.abs((await place()) - before) <= 1);
    assert.equal(await win.locator(`nav [data-nav="${file(33)}"] .ncount`).textContent(), '1 ●');
    await win.getByRole('button', { name: 'Send 1 comment to the agent' }).waitFor();
    // opened again: the comment is where it was, once one comes there
    await win.getByRole('button', { name: 'Close' }).click();
    await w.locator('.turn').getByRole('button', { name: 'View diff' }).first().click();
    assert.equal(await win.locator(`nav [data-nav="${file(33)}"] .ncount`).textContent(), '1 ●');
    await win.locator(`nav [data-nav="${file(33)}"]`).click();
    await files.hover();
    for (let i = 0; i < 14; i++) await w.mouse.wheel(0, 500);
    await win.locator('.dvc', { hasText: 'Why this one?' }).waitFor();
    assert.equal(await files.locator('.dvl.hascomment').count(), 1);
    // … and gone when they are cleared: from the lines, and from the list
    await win.getByRole('button', { name: 'Clear comments' }).click();
    await win.getByRole('button', { name: 'Send to the agent' }).waitFor();
    assert.equal(await files.locator('.dvc, .dvl.hascomment').count(), 0);
    assert.equal(await win.locator(`nav [data-nav="${file(33)}"]`).textContent(), 'f33.js+450 −1');
    await win.getByRole('button', { name: 'Close' }).click();

    // a commit so large: the same. A file that is too large for the window says so there, and keeps its line counts; one
    // of so many lines that all together would be higher than a page can be: what comes after it is still come to
    write(proj, { 'lib/one-line.js': '0123456789'.repeat(1_700_000), 'src/f45.txt': '\n'.repeat(3_000_000) });
    git(proj, 'add', '-A');
    git(proj, 'commit', '-qm', 'feat: much of it');
    await w.getByRole('button', { name: 'Refresh' }).click();
    await w.locator('.gcommit', { hasText: 'feat: much of it' }).click();
    const commit = w.getByRole('dialog', { name: 'feat: much of it' });
    await commit.waitFor();
    assert.equal(await commit.locator('nav button').count(), 66);
    for (const f of [59, 46]) {
      await commit.locator(`nav [data-nav="${file(f)}"]`).click();
      const s = await commit.locator('.dvfiles').evaluate((e, name) => { const f = e.querySelector(`.dvfile[data-file="${name}"]`); return [Math.round(f.getBoundingClientRect().top - e.getBoundingClientRect().top), f.querySelector('.code')?.textContent]; }, file(f));
      assert.deepEqual([Math.abs(s[0]) <= 1, s[1]], [true, '@@ -1 +1,450 @@'], `${file(f)}: ${s}`);
    }
    await commit.locator('nav [data-nav="zzy-large.txt"]').click();
    await commit.locator('.dvfile[data-file="zzy-large.txt"] .dvl.add', { hasText: '"package-1"' }).waitFor();
    await commit.locator('nav [data-nav="lib/one-line.js"]').click();
    await commit.locator('.dvfile[data-file="lib/one-line.js"]').getByText('Not shown: its changes are more than 16 MB').waitFor();
    assert.equal(await commit.locator('nav [data-nav="lib/one-line.js"]').textContent(), 'one-line.js+1 −1');
    assert.deepEqual(failed, []);
  } finally {
    await second.close();
  }
});

test('the diff window opens at what was clicked: a turn\'s own changes – an earlier one\'s, too, to read –, each of its files, also one without lines; in the Git panel one that was moved, or taken out of git and is still there', async () => {
  const own = tmp('k-ui-opens-home-');
  const many = (w) => Array.from({ length: 300 }, (_, i) => `${w} ${i + 1}\n`).join('');
  const proj = write(tmp('k-ui-opens-'), { 'a.txt': 'a\n', 'long.txt': many('old'), 'moved.txt': many('moved'), 'out.txt': many('out'), 'same.txt': 'same\n' });
  git(proj, 'init', '-q', '-b', 'main');
  git(proj, 'config', 'user.name', 'Dev');
  git(proj, 'config', 'user.email', 'dev@example.com');
  git(proj, 'config', 'core.autocrlf', 'false');
  git(proj, 'add', '-A');
  git(proj, 'commit', '-qm', 'feat: the app');
  const at = new Date(Date.UTC(2026, 0, 1)).toISOString();
  const added = (path, lines) => `--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join('\n')}\n`;
  const turn = (id, diff, files) => {
    const diffPath = join(own, `${id}.diff`);
    writeFileSync(diffPath, diff);
    return { id, text: `Do ${id}`, at, mode: 'task', steps: [], todos: [], result: { status: 'done', applied: true, diffPath, files } };
  };
  const long = Array.from({ length: 300 }, (_, i) => `line ${i + 1}`);
  write(own, {
    'console.json': JSON.stringify({ recent: [{ path: proj, lastUsed: at }], history: [] }),
    'sessions/opens-1.json': JSON.stringify({ id: 'opens-1', project: proj, title: 'Opens', createdAt: at, updatedAt: at, status: 'done', turns: [
      turn('t1', added('first.txt', ['of the first turn']), [{ path: 'first.txt', status: 'added', added: 1, removed: 0 }]),
      turn('t2', added('a-long.txt', long) + added('last.txt', ['of the last turn']), [{ path: 'a-long.txt', status: 'added', added: 300, removed: 0 }, { path: 'empty.txt', status: 'added', added: 0, removed: 0 }, { path: 'icon.png', status: 'modified', added: 0, removed: 0, unkept: true }, { path: 'last.txt', status: 'added', added: 1, removed: 0 }]),
    ], diffComments: [{ turn: 't2', path: 'last.txt', line: 1, side: 'new', code: 'of the last turn', text: 'Why?' }] }),
  });
  const second = await _electron.launch(launchOptions(own));
  try {
    const w = await second.firstWindow();
    const failed = [];
    w.on('pageerror', (e) => failed.push(e.message));
    await w.setViewportSize({ width: 1440, height: 900 });
    await w.locator('.side').waitFor();
    await w.evaluate(() => { location.hash = '#/s/opens-1'; });
    const win = w.locator('.diffview');
    const names = () => win.locator('.dvfile').evaluateAll((els) => els.map((e) => e.dataset.file));
    /** the nth of the files with this name: seen as a whole, or from its first line on */
    const seen = (path, n = 0) => win.locator(`.dvfile[data-file="${path}"]`).nth(n).evaluate((e) => {
      const b = e.closest('.dvfiles').getBoundingClientRect();
      const f = e.getBoundingClientRect();
      return f.top >= b.top - 1 && (f.top <= b.top + 1 || f.bottom <= b.bottom + 1);
    });
    const close = () => win.getByRole('button', { name: 'Close' }).click();

    // an earlier turn: what it changed, to read
    await w.locator('.turn[data-turn="t1"]').getByRole('button', { name: 'View diff' }).click();
    await win.locator('.dvl.add', { hasText: 'of the first turn' }).waitFor();
    assert.deepEqual(await names(), ['first.txt']);
    await win.locator('.dvold').getByText('This is what an earlier turn changed.').waitFor();
    assert.deepEqual([await win.locator('.lc').count(), await win.locator('.dvc').count(), await win.getByRole('button', { name: /to the agent$/ }).isDisabled()], [0, 0, true]);
    assert.equal(await win.locator('footer').textContent(), 'Send to the agent', 'the comment there is belongs to the last turn');
    await close();
    // the last one: comments on its lines, and the files that have none in the diff
    await w.locator('.turn[data-turn="t2"]').getByRole('button', { name: 'View diff' }).click();
    await win.waitFor();
    assert.deepEqual(await names(), ['a-long.txt', 'empty.txt', 'icon.png', 'last.txt']);
    assert.deepEqual([await win.locator('.dvold, .dvnone').count(), await win.locator('nav [data-nav="last.txt"] .ncount').textContent(), await win.getByRole('button', { name: 'Send 1 comment to the agent' }).isDisabled()], [0, '1 ●', false]);
    assert.ok((await win.locator('.lc').count()) > 100);
    await close();
    // the Session card: the file that was clicked
    await w.locator('aside.details .fpath', { hasText: 'icon.png' }).click();
    await win.locator('.dvfile[data-file="icon.png"]').getByText('Not shown: binary, or too large to keep').waitFor();
    assert.ok(await seen('icon.png'));
    await close();

    // the Git panel: moved outside git, only its new name ticked; taken out of git and still there; back as it was
    writeFileSync(join(proj, 'long.txt'), many('new'));
    renameSync(join(proj, 'moved.txt'), join(proj, 'renamed.txt'));
    git(proj, 'add', 'renamed.txt');
    git(proj, 'rm', '-q', '--cached', 'out.txt');
    writeFileSync(join(proj, 'same.txt'), 'other\n');
    git(proj, 'add', 'same.txt');
    writeFileSync(join(proj, 'same.txt'), 'same\n');
    await w.locator('aside.details').getByRole('tab', { name: 'Git' }).click();
    await w.locator('.gfile[data-path="renamed.txt"]').waitFor();
    const row = (path) => w.locator(`.gfile[data-path="${path}"]`);
    await row('moved.txt').locator('button.p').click();
    await win.waitFor();
    assert.deepEqual(await names(), ['long.txt', 'out.txt', 'renamed.txt', 'out.txt']);
    assert.ok(await seen('renamed.txt'));
    await close();
    for (const [i, kind] of [[0, 'del'], [1, 'add']]) {
      await row('out.txt').filter({ has: w.locator('.st', { hasText: kind === 'del' ? 'D' : '?' }) }).locator('button.p').click();
      await win.waitFor();
      assert.ok(await seen('out.txt', i), kind);
      assert.equal(await win.locator('.dvfile[data-file="out.txt"]').nth(i).locator('.dvl').nth(1).getAttribute('class'), `dvl ${kind}`);
      // … and by the list on the left, whichever is seen now
      await win.locator('nav [data-nav="out.txt"]').nth(1 - i).click();
      assert.ok(await seen('out.txt', 1 - i), `the other than ${kind}`);
      await close();
    }
    await row('same.txt').locator('button.p').click();
    await win.getByText('There is nothing to show of same.txt: it is as it was at the last commit.').waitFor();
    await close();
    assert.deepEqual(failed, []);
  } finally {
    await second.close();
  }
});

test('the diff window is as large as one makes it: any edge or corner is dragged and goes with the pointer, the list of files too; both are kept, a double click gives the usual size', async () => {
  const own = tmp('k-ui-size-home-');
  const names = Array.from({ length: 30 }, (_, i) => `src/a-file-with-quite-a-long-name-${i}.js`);
  const proj = write(tmp('k-ui-size-'), { 'README.md': '# P\n' });
  git(proj, 'init', '-q', '-b', 'main');
  git(proj, 'config', 'user.name', 'Dev');
  git(proj, 'config', 'user.email', 'dev@example.com');
  git(proj, 'add', '-A');
  git(proj, 'commit', '-qm', 'feat: the app');
  write(proj, Object.fromEntries(names.map((n, i) => [n, `export const v = ${i};\n`.repeat(20)])));
  const at = new Date(Date.UTC(2026, 0, 1)).toISOString();
  write(own, {
    'console.json': JSON.stringify({ recent: [{ path: proj, lastUsed: at }], history: [] }),
    'sessions/size-1.json': JSON.stringify({ id: 'size-1', project: proj, title: 'Sizes', createdAt: at, updatedAt: at, status: 'done', turns: [] }),
  });
  // (before the first save there is no file, and one that is written just now may not open)
  const kept = () => { try { return JSON.parse(readFileSync(join(own, 'settings.json'), 'utf8')).ui?.diffBox; } catch (e) { return e.message; } };
  const keeps = async (is, why) => {
    for (let i = 0; i < 100 && !is(kept()); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(is(kept()), `${why}: ${JSON.stringify(kept())}`);
  };
  const second = await _electron.launch(launchOptions(own));
  try {
    const w = await second.firstWindow();
    await w.setViewportSize({ width: 1440, height: 900 });
    await w.locator('.side').waitFor();
    await w.evaluate(() => { location.hash = '#/s/size-1'; });
    await w.locator('aside.details').getByRole('tab', { name: 'Git' }).click();
    const win = w.getByRole('dialog', { name: /^Changes/ });
    const open = async () => {
      await w.getByRole('button', { name: 'Open the changes in a window' }).click();
      await win.locator('.dvfile').first().waitFor();
    };
    const box = async () => { const b = await win.boundingBox(); return { w: Math.round(b.width), h: Math.round(b.height) }; };
    const near = (a, b) => Math.abs(a.w - b.w) <= 1 && Math.abs(a.h - b.h) <= 1;
    /** the pointer takes hold of something in its middle, and lets go `dx`, `dy` further; how far it is from there then */
    const drag = async (what, dx, dy) => {
      const mid = async () => { const b = await what.boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
      const [x, y] = await mid();
      await w.mouse.move(x, y);
      await w.mouse.down();
      await w.mouse.move(x + dx / 2, y + dy / 2, { steps: 3 });
      await w.mouse.move(x + dx, y + dy, { steps: 3 });
      await w.mouse.up();
      const [x2, y2] = await mid();
      return [x2 - x - dx, y2 - y - dy];
    };
    await open();
    const usual = await box();
    // each edge changes one measure, each corner both – and stays under the pointer
    let now = usual;
    for (const [edge, dx, dy, to] of [['e', -90, 0, [-180, 0]], ['w', 40, 0, [-80, 0]], ['s', 0, -60, [0, -120]], ['n', 0, 30, [0, -60]], ['se', 30, 20, [60, 40]], ['nw', 25, 15, [-50, -30]], ['ne', 20, -10, [40, 20]], ['sw', -35, 25, [70, 50]]]) {
      const off = await drag(win.locator(`[data-edge="${edge}"]`), dx, dy);
      assert.ok(Math.abs(off[0]) <= 1 && Math.abs(off[1]) <= 1, `${edge} is under the pointer (${off})`);
      const next = await box();
      assert.ok(near(next, { w: now.w + to[0], h: now.h + to[1] }), `${edge}: ${JSON.stringify(now)} → ${JSON.stringify(next)}`);
      now = next;
    }
    // let go over what is behind the window (a click there closes it): it is still open
    const top = (await win.boundingBox()).y;
    const right = await win.locator('[data-edge="e"]').boundingBox();
    await drag(win.locator('[data-edge="e"]'), 20, top / 2 - (right.y + right.height / 2));
    assert.equal(await win.count(), 1, 'letting go beside it does not close it');
    now = { w: now.w + 40, h: now.h };
    assert.ok(near(await box(), now));
    await keeps((b) => b && near(b, now), 'the size is kept');
    // a press that moves nothing changes nothing; the scrollbar beside the right edge is a scrollbar
    await win.locator('[data-edge="e"]').click();
    assert.ok(near(await box(), now));
    const files = win.locator('.dvfiles');
    const fb = await files.boundingBox();
    await w.mouse.move(fb.x + fb.width - 5, fb.y + 25);
    await w.mouse.down();
    await w.mouse.move(fb.x + fb.width - 5, fb.y + 200, { steps: 4 });
    await w.mouse.up();
    assert.ok(await files.evaluate((e) => e.scrollTop > 0), 'the scrollbar scrolls');
    assert.ok(near(await box(), now));
    // the list of files: wider, the names in one line; never so wide or narrow that one of the two is gone
    const list = win.locator('nav');
    const width = async () => Math.round((await list.boundingBox()).width);
    const grip = win.getByRole('separator', { name: 'Width of the list of files' });
    assert.equal(await width(), 230);
    await drag(grip, 170, 0);
    assert.equal(await width(), 400);
    if (shots) await w.screenshot({ path: join(shots, '36c-diff-size.png') });
    // closed and opened again: both as they were left
    await w.keyboard.press('Escape');
    await win.waitFor({ state: 'detached' });
    await open();
    assert.ok(near(await box(), now), 'opened again: the same size');
    assert.equal(await width(), 400);
    // folded, the list has no border to drag
    await win.getByRole('button', { name: 'The list of files' }).click();
    assert.equal(await grip.isVisible(), false);
    await win.getByRole('button', { name: 'The list of files' }).click();
    await drag(grip, 3000, 0);
    assert.ok((await files.boundingBox()).width >= 235, 'the changes are still seen');
    await drag(grip, -3000, 0);
    assert.equal(await width(), 120);
    // let go far outside of it: it is as small, or as large, as it goes
    await drag(win.locator('[data-edge="nw"]'), 3000, 3000);
    assert.deepEqual(await box(), { w: 480, h: 320 });
    await drag(win.locator('[data-edge="se"]'), 3000, 3000);
    const large = await box();
    assert.ok(large.w === 1440 - 16 && large.h > usual.h, JSON.stringify(large));
    // a smaller app window: it goes along, all of it in sight
    await w.setViewportSize({ width: 1100, height: 700 });
    const small = await win.boundingBox();
    assert.ok(small.x >= 0 && small.y >= 0 && small.x + small.width <= 1100 && small.y + small.height <= 700, JSON.stringify(small));
    await w.setViewportSize({ width: 1440, height: 900 });
    // a double click: the usual size, also the next time
    await grip.dblclick();
    assert.equal(await width(), 230);
    await win.locator('[data-edge="s"]').dblclick();
    assert.ok(near(await box(), usual));
    await keeps((b) => b === undefined, 'no size of its own is kept');
    await w.keyboard.press('Escape');
    await win.waitFor({ state: 'detached' });
    await open();
    assert.ok(near(await box(), usual));
    assert.equal(await width(), 230);
  } finally {
    await second.close();
  }
});

test('a long conversation keeps its place: read further up while the agent works, scrolled through, and at its end when its room changes', async () => {
  const own = tmp('k-ui-long-home-');
  const second = await _electron.launch(launchOptions(own));
  try {
    const w = await second.firstWindow();
    await w.setViewportSize({ width: 1280, height: 900 });
    // the core's answers for one session, made here: 30 turns of very different heights, the last one at work
    await second.evaluate(({ ipcMain, BrowserWindow }) => {
      const at = new Date(Date.now() - 60_000).toISOString();
      const text = (n) => Array.from({ length: n }, (_, i) => `Paragraph ${i} of an answer, with \`code\` and enough words to wrap over more than one line of the conversation on this screen, however wide it is.`).join('\n\n');
      const log = (n, st) => ({ kind: 'task', startedAt: at, stages: [{ id: 'work', name: 'Work', st, summary: `${n} steps`, time: '3s', lines: Array.from({ length: n }, (_, i) => ({ t: '10:00:00', k: 'edit', what: `edit src/f${i}.js`, logs: ['+const a = 1;', '+const b = 2;', '+const c = 3;'] })) }] });
      const turn = (id, more) => ({ id, text: `Message ${id}`, at, mode: 'task', ...more });
      const s = { id: 'long', title: 'Long one', name: 'p', project: '/p', running: true, turns: [
        ...Array.from({ length: 30 }, (_, i) => turn(`t${i}`, { log: log(1 + (i % 5), 'done'), answer: text(1 + ((i * 7) % 23)), result: { status: 'answered', applied: false, files: [] } })),
        turn('live', { log: log(1, 'running') }),
      ] };
      let rev = 1;
      const live = () => {
        const { turns, ...head } = s;
        const { log: l, ...t } = turns.at(-1);
        const steps = l.stages[0].lines.map((x, i) => [i, x]);
        return { ...head, count: turns.length, turn: t, log: { kind: l.kind, startedAt: l.startedAt, uid: 'live', rev, steps, stages: l.stages.map(({ lines, ...st }) => ({ ...st, ids: lines.map((_, i) => i) })) } };
      };
      const mine = { 'sessions.get': () => s, 'sessions.live': live, 'sessions.stream': () => ({ turn: 'live', text: s.streaming ?? '' }) };
      const core = ipcMain._invokeHandlers.get('call');
      ipcMain.removeHandler('call');
      ipcMain.handle('call', (e, method, params) => (params?.id === 'long' && mine[method] ? { ok: true, value: mine[method]() } : core(e, method, params)));
      const send = (c) => BrowserWindow.getAllWindows()[0].webContents.send('change', { id: 'long', ...c });
      globalThis.__long = {
        step: (n) => {
          s.turns.at(-1).log = log(n, 'running');
          s.streaming = text(n);
          rev++;
          send({ topic: 'session', live: true });
          send({ topic: 'stream' });
        },
        whole: () => send({ topic: 'session' }),
      };
    });
    await w.evaluate(() => (location.hash = '#/s/long'));
    await w.locator('.turn[data-turn="live"]').waitFor({ state: 'attached' });
    const at = () => w.evaluate(() => {
      const e = document.querySelector('.turns');
      return { top: Math.round(e.scrollTop), height: e.scrollHeight, end: Math.round(e.scrollHeight - e.scrollTop - e.clientHeight) };
    });
    /** the agent goes on: `from`…`to` steps, its answer longer with each; every one is on the screen before the next */
    const work = async (from, to) => {
      for (let n = from; n <= to; n++) {
        await second.evaluate((_, x) => globalThis.__long.step(x), n);
        await w.waitForFunction((x) => {
          const t = document.querySelector('.turn[data-turn="live"]');
          return t.querySelector('.sth .sum').textContent === `${x} steps` && t.querySelectorAll('[data-streaming] p').length === x;
        }, n);
      }
    };
    const settled = () => w.evaluate(() => new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => r()))));
    // at its end it follows what comes – also when its room got smaller between two steps
    await w.waitForFunction(() => { const e = document.querySelector('.turns'); return e.scrollTop > 0 && e.scrollHeight - e.scrollTop - e.clientHeight < 2; });
    await work(2, 6);
    assert.ok((await at()).end < 2, 'it follows its end');
    await w.setViewportSize({ width: 1280, height: 640 });
    await settled();
    assert.ok((await at()).end < 2, 'at its end in a smaller window too');
    await work(7, 10);
    assert.ok((await at()).end < 2, 'and it goes on following');
    await w.setViewportSize({ width: 1280, height: 900 });
    await settled();
    // scrolled through: the bar moves by what was scrolled, and what is above is as long as the bar said
    const from = await at();
    for (let i = 1; i <= 40; i++) {
      await w.evaluate(() => { document.querySelector('.turns').scrollTop -= 400; });
      await settled();
      const now = await at();
      assert.equal(now.height, from.height, `the length of the conversation stays (step ${i})`);
      assert.equal(now.top, from.top - i * 400, `the place is where it was scrolled to (step ${i})`);
    }
    // read there while the agent works: nothing moves, whatever is drawn at the end
    const read = await at();
    await work(11, 20);
    for (let i = 0; i < 5; i++) {
      await second.evaluate(() => globalThis.__long.whole());
      await w.waitForTimeout(60);
    }
    await w.setViewportSize({ width: 1280, height: 860 });
    await settled();
    const later = await at();
    assert.ok(later.height > read.height, 'the agent went on');
    assert.equal(later.top, read.top, 'the place that is read stays');
  } finally {
    await second.close();
  }
});

/** One session whose core's answers are made in the test (`s`: what sessions.get gives), in an app of its own: `change(s)` and the screen is told. */
async function madeSession(second, s) {
  await second.evaluate(({ ipcMain, BrowserWindow }, made) => {
    const core = ipcMain._invokeHandlers.get('call');
    const mine = { 'sessions.get': () => made.s, 'sessions.live': () => ({}), 'sessions.stream': () => (made.s.streaming ? { turn: made.s.turns.at(-1).id, text: made.s.streaming } : {}), 'sessions.reply': (p) => { made.replies.push(p.answers); return { ok: true }; }, 'sessions.send': (p) => { made.sent.push(p.text); return { ok: true }; }, 'ask.get': () => made.s.asked };
    Object.assign(made, { replies: [], sent: [] });
    ipcMain.removeHandler('call');
    ipcMain.handle('call', (e, method, params) => (params?.id === made.s.id && mine[method] ? { ok: true, value: mine[method](params) } : core(e, method, params)));
    globalThis.__made = made;
    made.tell = (topic = 'session') => BrowserWindow.getAllWindows()[0].webContents.send('change', { topic, id: made.s.id });
  }, { s });
}
const madeTurn = (id, more) => ({ id, text: id, at: '2026-01-01T00:00:00.000Z', mode: 'task', todos: [], log: { kind: 'session', startedAt: 1, endedAt: 2, stages: [] }, result: { status: 'answered', applied: false, files: [] }, ...more });

test('a numbered list in an answer is a plan only when one was asked for, or the answer says so – the headings of a README are a list, beside the conversation too', async () => {
  const second = await _electron.launch(launchOptions(tmp('k-ui-lists-home-')));
  try {
    const w = await second.firstWindow();
    await w.setViewportSize({ width: 1280, height: 900 });
    const heads = 'README.md dosyasında toplam **3 başlık** bulunmaktadır:\n\n1. Gateway\n2. Introduction\n3. Hardware';
    await madeSession(second, { id: 'lists', title: 'Lists', name: 'p', project: '/p', turns: [
      madeTurn('asked', { text: 'tools/stats.py için yalnızca plan yap, dosyayı değiştirme', answer: '1. find_user None döndürsün\n2. mean boş listede 0 döndürsün' }),
      madeTurn('said', { text: 'clamp nasıl düzelir?', answer: '## Plan\n\n1. Write a test\n2. Return the value' }),
      madeTurn('heads', { text: '$deneme-imza README.md dosyasında kaç başlık var?', answer: heads }),
    ] });
    await w.evaluate(() => (location.hash = '#/s/lists'));
    const turn = (id) => w.locator(`.turn[data-turn="${id}"]`);
    await turn('heads').locator('.answer ol li').nth(2).waitFor();
    assert.deepEqual(await w.locator('.turn .plancard').evaluateAll((els) => els.map((e) => e.dataset.plan)), ['asked', 'said']);
    assert.equal(await turn('said').locator('li.pstep').count(), 2);
    const aside = w.locator('aside.details');
    await aside.waitFor();
    assert.equal(await aside.locator('[data-plan-steps]').count(), 0, 'no Plan in the Session card');
    if (shots) await w.screenshot({ path: join(shots, '09j-lists.png') });
    // the last turn is a plan: the card beside it says it too
    await second.evaluate(() => { globalThis.__made.s.turns.splice(2); globalThis.__made.tell(); });
    await aside.locator('[data-plan-steps="said"] .todo').nth(1).waitFor();
  } finally {
    await second.close();
  }
});

test('$ in the box: the skills this message can use as a list – filtered while one types, by the keys and the pointer; Esc leaves the text, and "$" alone is not sent while it is open', async () => {
  const root = tmp('k-ui-dollar-');
  const second = await _electron.launch(launchOptions(tmp('k-ui-dollar-home-')));
  try {
    const w = await second.firstWindow();
    await w.setViewportSize({ width: 1280, height: 900 });
    await madeSession(second, { id: 'dollar', title: 'Dollar', name: 'p', project: root, turns: [madeTurn('one', { answer: 'Hello.' })] });
    await w.evaluate(() => (location.hash = '#/s/dollar'));
    const box = w.getByLabel('Message');
    const list = w.getByRole('listbox', { name: 'Skills' });
    const names = () => list.getByRole('option').locator('.sv').allTextContents();
    const marked = () => list.locator('.selopt.act .sv').textContent();
    const sent = () => second.evaluate(() => globalThis.__made.sent);
    const gone = () => list.waitFor({ state: 'detached' });
    await box.click();
    // no skill: where to add one – and Enter sends no message "$"
    await w.keyboard.type('$');
    await list.getByText('No skill here yet – add one on the Skills screen.').waitFor();
    await w.keyboard.press('Enter');
    await w.keyboard.press('Control+Enter');
    assert.equal(await box.inputValue(), '$');
    await w.keyboard.press('Escape');
    await gone();
    assert.equal(await box.inputValue(), '$', 'Esc leaves the text');
    for (const [name, description, enabled] of [['review-notes', 'How to look at a change', true], ['sum-table', 'A table of the sums', true], ['unit-tests', 'When a unit test is written', true], ['zz-off', 'Switched off', false]]) {
      const r = await w.evaluate((p) => window.kurultay.call('skills.save', p), { target: 'global', name, body: `---\nname: ${name}\ndescription: ${description}\n---\n# ${name}\n`, enabled, always: false, keywords: [], tag: 'general' });
      assert.ok(r.ok, r.error);
    }
    await box.fill('');
    assert.deepEqual(await sent(), []);
    // Enter faster than the skills are read
    await box.evaluate((el) => {
      el.setRangeText('$', 0, 0, 'end');
      el.dispatchEvent(new window.Event('input', { bubbles: true }));
      el.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    await list.waitFor();
    assert.deepEqual(await sent(), [], 'Enter while they are read sends nothing');
    // the ones that are on, with what they are for, over the box, which keeps the focus; none is marked yet
    await box.fill('Look at this ');
    await gone();
    await w.keyboard.type('$');
    await list.waitFor();
    assert.deepEqual(await names(), ['$review-notes', '$sum-table', '$unit-tests']);
    assert.deepEqual(await list.locator('.sd').allTextContents(), ['How to look at a change', 'A table of the sums', 'When a unit test is written']);
    assert.equal(await list.locator('.selopt.act').count(), 0);
    assert.ok(await box.evaluate((el) => document.activeElement === el));
    const at = await w.evaluate(() => { const l = document.querySelector('#skill-list').getBoundingClientRect(); const b = document.querySelector('.composer textarea').getBoundingClientRect(); return { over: l.bottom <= b.top, inside: l.top >= 0 && l.left >= 0 && l.right <= window.innerWidth }; });
    assert.deepEqual(at, { over: true, inside: true });
    if (shots) await w.screenshot({ path: join(shots, '09k-skill-list.png') });
    // the keys: ↓ marks, Enter puts it in
    await w.keyboard.press('ArrowDown');
    assert.equal(await marked(), '$review-notes');
    await w.keyboard.press('ArrowDown');
    assert.equal(await marked(), '$sum-table');
    await w.keyboard.press('Enter');
    await gone();
    assert.equal(await box.inputValue(), 'Look at this $sum-table ');
    // filtered while one types: the ones that begin with it, then those that have it; Tab puts it in, too
    await w.keyboard.type('$n');
    await list.waitFor();
    assert.deepEqual(await names(), ['$review-notes', '$unit-tests']);
    await w.keyboard.type('ot');
    await w.waitForFunction(() => document.querySelectorAll('#skill-list .selopt').length === 1);
    await w.keyboard.press('Tab');
    await gone();
    assert.equal(await box.inputValue(), 'Look at this $sum-table $review-notes ');
    // the pointer; in the middle of the text the words after it stay
    await box.fill('With  please');
    await box.evaluate((el) => el.setSelectionRange(5, 5));
    await w.keyboard.type('$u');
    await list.getByRole('option', { name: /^\$unit-tests/ }).click();
    await gone();
    assert.equal(await box.inputValue(), 'With $unit-tests please');
    await w.keyboard.type('now ');
    assert.equal(await box.inputValue(), 'With $unit-tests now please');
    // Esc: closed for this word, the text stays – and Enter is the box's again
    await box.fill('');
    await w.keyboard.type('$un');
    await list.waitFor();
    await w.keyboard.press('Escape');
    await gone();
    await w.keyboard.type('i');
    assert.equal(await box.inputValue(), '$uni');
    assert.equal(await list.count(), 0);
    assert.deepEqual(await sent(), [], 'nothing was sent so far');
    const send = async (text, open) => {
      await box.fill('');
      await w.keyboard.type(text);
      if (open) await list.waitFor();
      else {
        await gone();
        await w.waitForTimeout(150);
        assert.equal(await list.count(), 0, text);
      }
      const n = (await sent()).length;
      await w.keyboard.press('Enter');
      await w.waitForFunction(() => document.querySelector('.composer textarea').value === '');
      assert.deepEqual((await sent()).slice(n), [text]);
    };
    // money and a $ within a word are text; a skill's whole name needs no second Enter
    await send('It costs $5');
    await send('a$u');
    await send('$unit-tests', true);
    await gone();
    // the list is open, but nothing was chosen in it: an amount and a variable are sent as they are
    await send('fiyat 100 $', true);
    await send('echo $R', true);
    // a name begun is chosen – one that is there in full is that skill, whatever longer one stands before it
    for (const [method, p] of [['projects.add', { path: root }], ['skills.save', { target: root, name: 'unit', body: '---\nname: unit\ndescription: Of this project\n---\n# unit\n', enabled: true, always: false, keywords: [], tag: 'general' }]]) {
      const r = await w.evaluate(([m, x]) => window.kurultay.call(m, x), [method, p]);
      assert.ok(r.ok, r.error);
    }
    await box.fill('With ');
    await w.keyboard.type('$uni');
    await list.waitFor();
    assert.deepEqual((await names()).map((x) => x.split(' ')[0]), ['$unit-tests', '$unit']);
    assert.equal(await marked(), '$unit-tests');
    await w.keyboard.press('Enter');
    assert.equal(await box.inputValue(), 'With $unit-tests ');
    await send('With $unit', true);
  } finally {
    await second.close();
  }
});

test('what the agent asks stays in its place while steps come in above it: in a short conversation and in a long one – and a press on its button counts whatever is drawn meanwhile', async () => {
  const second = await _electron.launch(launchOptions(tmp('k-ui-card-home-')));
  try {
    const w = await second.firstWindow();
    await w.setViewportSize({ width: 1280, height: 900 });
    const ask = { questions: [{ question: 'Run this command: npm test?', header: 'Permission', options: [{ label: 'Allow', description: 'this time' }, { label: 'Reject', description: 'the agent hears that you said no' }] }] };
    const live = (n) => madeTurn('live', { result: undefined, log: { kind: 'session', startedAt: 1, stages: [{ id: 'work', name: 'Work', st: 'running', summary: `${n} steps`, time: '3s', lines: Array.from({ length: n }, (_, i) => ({ t: '10:00:00', k: 'read', what: `read src/f${i}.js`, logs: [] })) }] } });
    await madeSession(second, { id: 'card', title: 'Card', name: 'p', project: '/p', running: true, ask, turns: [live(1)] });
    const change = (more, topic) => second.evaluate((_, [m, t]) => { Object.assign(globalThis.__made.s, m); globalThis.__made.tell(t); }, [more, topic]);
    const settled = () => w.evaluate(() => new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => r()))));
    await w.evaluate(() => (location.hash = '#/s/card'));
    const allow = w.getByRole('button', { name: 'Allow', exact: true });
    await allow.waitFor();
    let before = [];
    let steps = 1;
    /** one step more, on the screen */
    const step = async () => {
      await change({ turns: [...before, live(++steps)] });
      await w.waitForFunction((n) => document.querySelector('.turn[data-turn="live"] .sth .sum')?.textContent === `${n} steps`, steps);
    };
    let said = '';
    const word = async () => {
      said += `${said && '\n\n'}One paragraph more.`;
      await change({ streaming: said }, 'stream');
      await w.waitForFunction((n) => document.querySelectorAll('.turn[data-turn="live"] [data-streaming] p').length === n, said.split('\n\n').length);
    };
    const top = () => allow.evaluate((b) => b.getBoundingClientRect().top);
    const scrolled = () => w.evaluate(() => { const t = document.querySelector('.turns'); return { top: Math.round(t.scrollTop), end: Math.round(t.scrollHeight - t.scrollTop - t.clientHeight) }; });
    const stays = async (what, draw) => {
      await settled();
      const was = await top();
      for (let i = 1; i <= 5; i++) {
        await draw();
        await settled();
        const now = await top();
        assert.ok(Math.abs(now - was) <= 1, `${what}, ${i}: it is at ${now}, it was at ${was}`);
      }
    };
    await stays('a step in a short conversation', step);
    // the window gets lower, and higher again: the room that held it goes and comes with it
    const held = await top();
    for (const height of [660, 420, 900]) {
      await w.setViewportSize({ width: 1280, height });
      await settled();
      const seen = await w.evaluate(() => { const [c, t] = ['.turns .qmsg', '.turns'].map((x) => document.querySelector(x).getBoundingClientRect()); return { above: Math.round(c.top - t.top), under: Math.round(t.bottom - c.bottom) }; });
      assert.ok(seen.under >= 0 && (height < 500 || seen.above >= 0), `the question is in sight at ${height}: ${JSON.stringify(seen)}`);
      if (height === 660) assert.ok(Math.abs((await top()) - held) <= 1, `it is at ${await top()}, it was at ${held}`);
    }
    await stays('the words of the agent', word);
    // answered: the room that held it goes
    await change({ ask: undefined });
    await allow.waitFor({ state: 'detached' });
    assert.equal(await w.evaluate(() => document.querySelector('.turns').style.paddingBottom), '');
    // at the end of a long one, and scrolled up a little with the question still in sight
    before = Array.from({ length: 20 }, (_, i) => madeTurn(`t${i}`, { answer: 'An answer.\n\nWith two paragraphs.' }));
    await change({ turns: [...before, live(steps)], ask });
    await allow.waitFor();
    await settled();
    assert.ok((await scrolled()).end < 2, 'the question is shown when it comes');
    await stays('a step in a long conversation', step);
    await w.evaluate(() => { document.querySelector('.turns').scrollTop -= 60; });
    await stays('a step while one looked a little further up', step);
    // a message written meanwhile comes under it, and is seen
    await w.evaluate(() => { const t = document.querySelector('.turns'); t.scrollTop = t.scrollHeight; });
    await settled();
    await change({ pending: ['Look at the tests, too'] });
    await w.locator('.pending').waitFor();
    await settled();
    assert.ok((await scrolled()).end < 2, 'the message that waits is on the screen');
    // read further up, the question out of sight: what is read stays
    await w.evaluate(() => { document.querySelector('.turns').scrollTop = 100; });
    await settled();
    await step();
    await settled();
    assert.equal((await scrolled()).top, 100);
    // pressed, and a step comes in before the button is let go
    await allow.scrollIntoViewIfNeeded();
    const box = await allow.boundingBox();
    await w.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await w.mouse.down();
    await step();
    await w.mouse.up();
    await w.getByText('Sending your answers …').waitFor();
    assert.deepEqual(await second.evaluate(() => globalThis.__made.replies), [['Allow']]);
  } finally {
    await second.close();
  }
});

test('a simple formula a model writes is text one can read, in a session and in Ask; one that is not known is shown as it was written, and money stays', async () => {
  const second = await _electron.launch(launchOptions(tmp('k-ui-formula-home-')));
  try {
    const w = await second.firstWindow();
    await w.setViewportSize({ width: 1280, height: 900 });
    const text = 'What is $x^2$ in $A_1/${B_1}?';
    const answer = 'The mean of the squares, with $n > 0$:\n\n$$\n\\sigma^2 = \\frac{1}{n} \\sum_{i=1}^{n} (x_i - \\mu)^2\n$$\n\n- the root: \\(\\sqrt{x^2 + y^2}\\)\n- in **all $\\alpha$ cases** it costs $5 and $10\n\n\\[\\begin{matrix} a & b \\end{matrix}\\]';
    await madeSession(second, { id: 'formula', title: 'Formulas', name: 'p', project: '/p', turns: [madeTurn('one', { text, answer })],
      asked: { id: 'formula', title: 'Formulas', turns: [{ at: '2026-01-01T00:00:00.000Z', q: text, a: answer }] } });
    for (const [at, shot] of [['#/s/formula', '09l-formula-session'], ['#/ask/formula', '09m-formula-ask']]) {
      await w.evaluate((hash) => (location.hash = hash), at);
      const said = w.locator('.answer');
      await said.locator('li').nth(1).waitFor();
      assert.deepEqual(await said.locator('p, li').allTextContents(), [
        'The mean of the squares, with n > 0:', 'σ² = 1/n ∑ᵢ₌₁ⁿ (xᵢ - μ)²', 'the root: √(x² + y²)', 'in all α cases it costs $5 and $10', '\\[\\begin{matrix} a & b \\end{matrix}\\]',
      ], at);
      assert.deepEqual(await said.locator('code').allTextContents(), ['\\[\\begin{matrix} a & b \\end{matrix}\\]']);
      assert.equal(await w.locator('.bubble').textContent(), text, 'the message stands there as it was written');
      if (shots) await w.screenshot({ path: join(shots, shot + '.png') });
      await w.evaluate(() => (location.hash = '#/home'));
      await said.waitFor({ state: 'detached' });
    }
  } finally {
    await second.close();
  }
});

test('a model that does not answer: the question in the conversation and in a review – its countdown, tried again in its place, another model picked and kept', async () => {
  const own = tmp('k-ui-stuck-home-');
  const root = write(tmp('k-ui-stuck-'), { 'a.js': 'export const a = 1;\n' });
  git(root, 'init', '-q');
  git(root, 'add', '.');
  git(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'one');
  write(root, { 'a.js': 'export const a = 2;\n' });
  /** what the first model does with the work's requests */
  let first = { status: 500, error: 'the server is down' };
  const does = (id, r) => {
    if (r.messages[0]?.content !== 'You are the test agent.') return undefined;
    return id === 'one' ? (typeof first === 'function' ? first(r) : first) : { content: `Answered by ${id}.` };
  };
  const server = await startMockServer(['one', 'two', 'three'].map((id) => ({ id, quality: 'good', tools: true, ctx: 65_536, handler: (r) => does(id, r) })));
  writeFileSync(join(own, 'config.json'), JSON.stringify({ endpoints: [{ name: 'e', baseUrl: server.url, apiKey: '', models: ['one', 'two', 'three'] }] }));
  write(join(own, 'sessions'), { 'closed.json': JSON.stringify({ id: 'closed', project: root, title: 'Look', createdAt: '2026-12-01', updatedAt: '2026-12-01', status: 'done', turns: [{ id: 't1', text: 'Look', mode: 'task', at: '2026-12-01', answer: 'It is right as it is.', todos: [], result: { status: 'done', files: [] } }] }) });
  const second = await _electron.launch(launchOptions(own));
  try {
    const w = await second.firstWindow();
    const wrong = [];
    w.on('pageerror', (e) => wrong.push(e.message));
    await w.setViewportSize({ width: 1280, height: 900 });
    const core = async (method, params) => {
      const r = await w.evaluate(([m, p]) => window.kurultay.call(m, p), [method, params]);
      assert.ok(r.ok, `${method}: ${r.error}`);
      return r.value;
    };
    await core('projects.add', { path: root });
    // the models' first test, when the app opens, is over: it begins a moment after the window is there, so its end is
    // known by what it measured, not by "no test runs"
    const tested = async () => { const st = await core('status.get'); return !st.testing && st.models.length === 3 && st.models.every((m) => m.ok); };
    for (let i = 0; i < 300 && !(await tested()); i++) await w.waitForTimeout(100);
    assert.ok(await tested(), 'the models were tested');
    const { id } = await core('sessions.start', { project: root, text: 'Say hello', model: 'one' });
    await w.evaluate((x) => (location.hash = `#/s/${x}`), id);
    const bar = w.locator('.stuck');
    await bar.waitFor({ timeout: 60_000 });
    assert.match(await bar.locator('.txt').textContent(), /^one does not answer: .*(500|server is down)/);
    const again = bar.getByRole('button', { name: /^Try one again \(\d+\)$/ });
    const left = async () => Number(/\((\d+)\)/.exec(await again.textContent())[1]);
    const n = await left();
    assert.ok(n <= 60 && n > 30, `a minute to choose: ${n}`);
    // it counts down in its place: the same element, also when the screen is drawn again; an open choice stays
    await bar.evaluate((e) => (e.dataset.mine = '1'));
    await bar.getByLabel('Another model').selectOption({ label: 'three' });
    await w.waitForFunction((was) => Number(/\((\d+)\)/.exec(document.querySelector('.stuck button').textContent)?.[1]) < was - 1, n);
    assert.deepEqual(await bar.getByLabel('Another model').locator('option').allTextContents().then((x) => x.sort()), ['three', 'two']);
    if (shots) await w.screenshot({ path: join(shots, 'stuck-1-asked.png') });
    // tried again: said in the same place, with the time so far; another model can still be picked
    first = { hangMs: 120_000 };
    await again.click();
    await w.waitForFunction(() => /Trying it again … 0:0[1-9]$/.test(document.querySelector('.stuck .txt')?.textContent ?? ''));
    assert.equal(await w.locator('.stuck[data-mine="1"]').count(), 1);
    assert.equal(await w.locator('.stuck').count(), 1, 'one question, not one more');
    assert.equal(await bar.locator('button').first().isVisible(), false, 'nothing to press again while it is tried');
    assert.equal(await bar.getByLabel('Another model').inputValue(), 'three@e', 'the choice stays');
    if (shots) await w.screenshot({ path: join(shots, 'stuck-2-tried.png') });
    await bar.getByRole('button', { name: 'Go on with it' }).click();
    await w.locator('.answer', { hasText: 'Answered by three.' }).waitFor({ timeout: 30_000 });
    await bar.waitFor({ state: 'detached' });
    await w.getByRole('button', { name: 'Model', exact: true }).filter({ hasText: /^three$/ }).waitFor();
    // a model that answers with nothing: that is said, and no turn that is done – also after a step it had no word for
    const silent = async (text) => {
      const s = await core('sessions.start', { project: root, text, model: 'one' });
      await w.evaluate((x) => (location.hash = `#/s/${x}`), s.id);
      await w.locator('.turn', { hasText: text }).locator('.result').waitFor({ timeout: 60_000 });
      return w.locator('.turn', { hasText: text }).locator('.result .txt').textContent();
    };
    first = { content: '' };
    assert.equal(await silent('What is in a.js?'), 'Failed: no answer came – one sent an empty answer. Send the message again, or choose another model.');
    first = (r) => (r.messages.at(-1).role === 'tool' ? { content: '' } : { content: '', toolCall: { name: 'read_file', args: { path: 'a.js' } } });
    assert.equal(await silent('Look at a.js'), 'The agent ended without an answer.');
    // (one that has its answer, and the app closed before it was known what it changed)
    await w.evaluate(() => (location.hash = '#/s/closed'));
    await w.locator('.answer', { hasText: 'It is right as it is.' }).waitFor();
    assert.equal(await w.locator('.turn .result').count(), 0);
    // a review of the project's change: the same question on its screen
    first = { status: 500, error: 'the server is down' };
    await core('local.start', { root, scope: 'uncommitted', model: 'one' });
    await w.evaluate((r) => (location.hash = `#/review/local/${encodeURIComponent(r)}`), root);
    await bar.waitFor({ timeout: 60_000 });
    assert.match(await bar.locator('.txt').textContent(), /^one does not answer: /);
    if (shots) await w.screenshot({ path: join(shots, 'stuck-3-review.png') });
    await bar.getByLabel('Another model').selectOption({ label: 'two' });
    await bar.getByRole('button', { name: 'Go on with it' }).click();
    await bar.waitFor({ state: 'detached', timeout: 30_000 });
    await w.getByRole('button', { name: 'Review again' }).waitFor({ timeout: 60_000 });
    // … and the next review starts with the model picked
    await w.waitForFunction(() => document.querySelector('select[aria-label="Model for this review"]')?.value === 'two');
    assert.deepEqual(wrong, []);
  } finally {
    await second.close().catch(() => undefined);
    await server.close();
  }
});

test('Claude Code is the one of this computer: without one the settings say so, and its place can be named', async () => {
  const own = tmp('k-ui-claude-home-');
  const none = join(own, 'nowhere', 'claude');
  write(own, { 'settings.json': JSON.stringify({ update: { url: `${fake.url}/download/attachments/1/Kurultay.json` }, agents: { session: 'claude' } }), 'config.json': JSON.stringify({ endpoints: [{ name: 'e', baseUrl: mock.url, apiKey: '' }] }) });
  const o = launchOptions(own);
  delete o.env.KURULTAY_TEST_AGENT;
  const second = await _electron.launch({ ...o, env: { ...o.env, KURULTAY_CLAUDE_PATH: none } });
  try {
    const w = await second.firstWindow();
    const wrong = [];
    w.on('pageerror', (e) => wrong.push(e.message));
    await w.setViewportSize({ width: 1280, height: 900 });
    await w.evaluate(() => { location.hash = '#/settings/agents'; });
    const row = w.locator('.agentrow[data-agent="claude"]');
    await row.locator('.agentstate', { hasText: /^Claude Code is not installed on this computer\. Kurultay works with the one you install yourself: / }).waitFor();
    const check = w.getByRole('button', { name: 'Check Claude Code' });
    // (it can be chosen all the same, and the choice says what it is)
    const sessions = w.getByLabel('Project sessions', { exact: true });
    const chosen = () => sessions.evaluate((s) => s.selectedOptions[0].textContent);
    for (let i = 0; i < 100 && (await chosen()) !== 'Claude Code – missing'; i++) await w.waitForTimeout(50);
    assert.equal(await chosen(), 'Claude Code – missing');
    if (shots) await w.screenshot({ path: join(shots, 'settings-claude-missing.png') });
    // a place where there is none
    const place = w.getByLabel('Place of Claude Code', { exact: true });
    await place.fill(join(own, 'claude.exe'));
    await place.press('Tab');
    await row.locator('.agentstate', { hasText: /^There is no Claude Code at .*claude\.exe, the place the settings name/ }).waitFor();
    // a program that is there, and is another one
    await place.fill(process.execPath);
    await place.press('Tab');
    await row.locator('.agentstate', { hasText: /does not say its version, so Kurultay cannot tell whether it is a Claude Code it can work with/ }).waitFor({ timeout: 30_000 });
    // … and one that is too old: updated, it is there as soon as it is checked (what stands at its place may only start another file)
    write(own, { 'tool.js': "console.log('2.1.101 (Claude Code)');\n", 'claude.js': "require('./tool.js');\n" });
    await place.fill(join(own, 'claude.js'));
    await place.press('Tab');
    await row.locator('.agentstate', { hasText: /^The Claude Code of this computer is version 2\.1\.101 / }).waitFor({ timeout: 30_000 });
    assert.equal(await chosen(), 'Claude Code – missing');
    write(own, { 'tool.js': "console.log('2.1.400 (Claude Code)');\n" });
    await check.click();
    for (let i = 0; i < 400 && (await chosen()) !== 'Claude Code'; i++) await w.waitForTimeout(50);
    assert.equal(await chosen(), 'Claude Code');
    await row.locator('.mono', { hasText: /^2\.1\.400$/ }).waitFor();
    // Check pressed while the place is still being typed: it is about the new place, and its answer is there
    const said = row.locator('.agentstate');
    write(own, { 'broken.js': "setTimeout(() => { console.error('no such instruction'); process.exit(3); }, 700);\n" });
    await place.fill(join(own, 'broken.js'));
    const at = await check.boundingBox();
    await w.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
    await said.filter({ hasText: /^✕ .*broken\.js does not start: it ended with 3 and said: no such instruction/ }).waitFor({ timeout: 30_000 });
    await w.waitForTimeout(1000);
    assert.match(await said.textContent(), /^✕ .*broken\.js/, 'and it stays');
    assert.equal(await chosen(), 'Claude Code – missing');
    // … and one that is changed while the old one starts: what is said is about the new one
    await check.click();
    await said.filter({ hasText: 'starting…' }).waitFor();
    await place.fill(join(own, 'nothing.js'));
    await place.press('Tab');
    await said.filter({ hasText: /^✕ There is no Claude Code at .*nothing\.js/ }).waitFor({ timeout: 30_000 });
    assert.equal(await check.isEnabled(), true);
    // empty: looked for again
    await place.fill('');
    await place.press('Tab');
    await row.locator('.agentstate', { hasText: /^Claude Code is not installed on this computer/ }).waitFor();
    assert.deepEqual(wrong, []);
  } finally {
    await second.close();
  }
});

test('a model whose context window is too small for the agent: one line where the two are chosen – a session, a review of a project, one of a merge request –, and what cannot go is not started', async () => {
  const own = tmp('k-ui-window-home-');
  const root = write(tmp('k-ui-window-'), { 'a.js': 'export const a = 1;\n' });
  git(root, 'init', '-q');
  git(root, 'add', '.');
  git(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'one');
  write(root, { 'a.js': 'export const a = 2;\n' });
  const sizes = { tiny: 8192, roomy: 65_536 };
  const server = await startMockServer(Object.entries(sizes).map(([id, ctx]) => ({ id, quality: 'good', tools: true, ctx, handler: (r) => (r.messages[0]?.content === 'You are the test agent.' ? { content: 'Done.' } : undefined) })));
  const models = (...ids) => writeFileSync(join(own, 'config.json'), JSON.stringify({ endpoints: [{ name: 'e', baseUrl: server.url, apiKey: '', models: ids.map((id) => ({ id, contextWindow: sizes[id] })) }], gitlab: { url: fake.url, token: 'glpat-ui' } }));
  models('tiny');
  write(own, { 'console.json': JSON.stringify({ recent: [{ path: root, lastUsed: new Date().toISOString() }], history: [] }), 'settings.json': JSON.stringify({ update: { url: `${fake.url}/download/attachments/1/Kurultay.json` } }) });
  const second = await _electron.launch(launchOptions(own));
  try {
    const w = await second.firstWindow();
    const wrong = [];
    w.on('pageerror', (e) => wrong.push(e.message));
    await w.setViewportSize({ width: 1280, height: 900 });
    await w.locator('.side').waitFor();
    const go = (hash) => w.evaluate((h) => (location.hash = h), hash);
    const line = w.locator('main [data-window]');
    const says = (text) => w.waitForFunction((t) => document.querySelector('main [data-window]')?.textContent === t, text, { timeout: 30_000 }).catch(async () => assert.fail(`the line says ${JSON.stringify(await line.textContent())}, not ${JSON.stringify(text)}`));
    /** the line is whole, inside the box it stands in */
    const inside = async (box) => assert.deepEqual(await line.evaluate((e, sel) => { const [r, b] = [e.getBoundingClientRect(), e.closest(sel).getBoundingClientRect()]; return [r.height > 0, r.left >= b.left, r.right <= b.right, r.bottom <= b.bottom, e.scrollWidth <= e.clientWidth]; }, box), [true, true, true, true, true]);
    const toast = (text) => w.locator('.toast', { hasText: text }).last().waitFor({ timeout: 30_000 });
    // a session: what the agent of the settings needs; another agent, its own words
    await go(`#/new/${encodeURIComponent(root)}`);
    const cannot = 'tiny\'s context window is 8K tokens, OpenCode needs about 12K for a session: choose a model with a larger window.';
    await says(cannot);
    await inside('.composer');
    if (shots) await w.screenshot({ path: join(shots, 'window-1-session.png') });
    await w.getByLabel('Agent', { exact: true }).selectOption('qwen');
    await says('tiny\'s context window is 8K tokens, Qwen Code needs about 15K for a session: choose a model with a larger window.');
    await w.getByLabel('Agent', { exact: true }).selectOption('opencode');
    await says(cannot);
    // sent all the same: it does not start, for the same reason, and what was written stays
    await w.getByLabel('Message').fill('Look at a.js');
    await w.getByRole('button', { name: 'Send' }).click();
    await toast(cannot);
    assert.equal(await w.getByLabel('Message').inputValue(), 'Look at a.js');
    assert.ok(!(await w.evaluate(() => location.hash)).startsWith('#/s/'));
    // a review of the project: it needs less – this agent only just works, the other one cannot
    await go(`#/review/local/${encodeURIComponent(root)}`);
    await says('tiny\'s context window is 8K tokens: just enough for OpenCode, which has to shorten its conversation often there and forgets a part of it each time. From 16K on it seldom does.');
    await inside('.lrscope');
    await w.getByLabel('Agent for this review').selectOption('qwen');
    const less = 'tiny\'s context window is 8K tokens, Qwen Code needs about 10K for a review: choose OpenCode, which needs less, or a model with a larger window.';
    await says(less);
    if (shots) await w.screenshot({ path: join(shots, 'window-2-local-review.png') });
    await w.getByRole('button', { name: 'Review', exact: true }).click();
    await toast(less);
    await w.getByText('Not reviewed yet.').waitFor();
    // … of a merge request, in the right bar
    await go(`#/review/${encodeURIComponent('7!1')}`);
    await w.getByLabel('Agent for this review').locator('option').nth(1).waitFor({ state: 'attached', timeout: 30_000 });
    await w.getByLabel('Agent for this review').selectOption('qwen');
    await says(less);
    await inside('aside.details');
    if (shots) await w.screenshot({ path: join(shots, 'window-3-merge-request.png') });
    // a larger model beside it: Auto takes that one and nothing is said; the small one chosen by name is
    models('tiny', 'roomy');
    await go(`#/review/local/${encodeURIComponent(root)}`);
    await w.getByLabel('Model for this review').locator('option[value="tiny"]').waitFor({ state: 'attached', timeout: 30_000 });
    await w.getByLabel('Agent for this review').selectOption('qwen');
    await says('');
    assert.equal(await line.isVisible(), false);
    await w.getByLabel('Model for this review').selectOption('tiny');
    await says(`${less} Until then roomy works on it.`);
    await w.getByLabel('Model for this review').selectOption('roomy');
    await says('');
    assert.deepEqual(wrong, []);
  } finally {
    await second.close().catch(() => undefined);
    await server.close();
  }
});

test('Fix with AI on a merge request: the work stays in Review – the comments with Do it / Skip, the conversation under them, the Git panel of a work tree beside it; Commit asks nothing, Push shows the answers; then the work closes and the merge request stays', async () => {
  const own = tmp('k-ui-mrfix-home-');
  const root = join(tmp('k-ui-mrfix-'), 'app');
  git(dirname(root), 'clone', '-q', bare, root);
  git(root, 'config', 'user.name', 't');
  git(root, 'config', 'user.email', 't@t');
  writeFileSync(join(root, 'notes.txt'), 'mine\n');
  openMr(30, 'feat/limit', { 'src/mathutil.js': DONE_CLAMP }, 'Clamp with a limit');
  mrTalk[30] = [
    { id: 'x1', notes: [{ id: 701, body: 'Put the limit in a named constant.', author: 'ayse', position: { new_path: 'src/mathutil.js', old_path: 'src/mathutil.js', new_line: 3 } }] },
    { id: 'x2', notes: [{ id: 702, body: 'Add a unit test too.', author: 'ayse' }] },
  ];
  write(own, {
    'config.json': JSON.stringify({ endpoints: [{ name: 'e', baseUrl: mock.url, apiKey: 'x', models: [DEFAULT_MOCK_MODELS[0].id] }], gitlab: { url: fake.url, token: 'glpat-ui' } }),
    'console.json': JSON.stringify({ recent: [{ path: root, lastUsed: new Date().toISOString() }], history: [] }),
  });
  const second = await _electron.launch(launchOptions(own));
  const wrong = [];
  try {
    const w = await second.firstWindow();
    w.on('pageerror', (e) => wrong.push(e.message));
    await w.setViewportSize({ width: 1440, height: 900 });
    const snap = async (name) => shots && w.screenshot({ path: join(shots, `${name}.png`) });
    const here = `#/review/${encodeURIComponent('7!30')}`;
    const talk = w.locator('section[aria-label="Comments on the merge request"]');
    await w.evaluate((h) => (location.hash = h), here);
    const btn = talk.locator('[data-fix-ai]');
    await btn.waitFor({ timeout: 30_000 });
    assert.equal((await btn.textContent()).trim(), 'Fix with AI (2)');
    assert.equal(await talk.locator('[data-discussion] [data-waiting]').count(), 2);
    await snap('mrfix-1-review');
    // the folder is on main, with a change of the person's: a work tree at once, no window – and the screen stays
    await btn.click();
    await w.locator('.toast', { hasText: '2 comments with the agent: it weighs them first and changes nothing.' }).waitFor({ timeout: 30_000 });
    assert.equal(await w.getByRole('alertdialog').count(), 0);
    const list = w.locator('.fixlist');
    const row = (n) => list.locator('[data-fix]').nth(n - 1);
    await row(1).getByText('a named constant reads better; I would add LIMIT.').waitFor({ timeout: 30_000 });
    assert.equal(await w.evaluate(() => location.hash), here);
    assert.equal((await list.locator('h2').first().textContent()).trim(), 'Comments · 2');
    // the agent's proposals are chosen already; skipping has its reason in a box
    const on = (n, name) => row(n).getByRole('button', { name, exact: true }).getAttribute('aria-pressed');
    assert.deepEqual([await on(1, 'Do it'), await on(1, 'Skip'), await on(2, 'Do it'), await on(2, 'Skip')], ['true', 'false', 'false', 'true']);
    assert.match(await row(1).textContent(), /Ayşe: Put the limit in a named constant\.Agent: a named constant reads better/);
    const why = row(2).getByLabel('Why comment 2 is skipped');
    assert.equal(await why.inputValue(), 'this project has no test framework.');
    // the lines a comment is on open under it
    await row(1).getByRole('button', { name: 'src/mathutil.js:3' }).click();
    await row(1).locator('.dl.at', { hasText: 'return Math.min' }).waitFor();
    await row(1).getByRole('button', { name: 'src/mathutil.js:3' }).click();
    // the Git panel: the merge request's branch, nothing to choose; nothing to commit yet
    const panel = w.locator('aside.details .gitp');
    await panel.locator('[data-mr-branch]', { hasText: 'feat/limit' }).waitFor({ timeout: 20_000 });
    assert.equal((await panel.locator('[data-goes]').textContent()).trim(), 'The branch of !30 · in a work tree, your folder stays as it is');
    assert.equal(await w.getByRole('button', { name: 'Create merge request' }).count(), 0, 'it has one');
    assert.equal(await panel.locator('.gbranchbtn').count(), 0);
    assert.equal(await panel.getByLabel('Commit text').inputValue(), 'fix: address the review comments of !30');
    const push = panel.locator('[data-git-act="git.push"]');
    // (the panel is there before it knows what is to be answered)
    await push.filter({ hasText: 'Push and answer (1)' }).waitFor({ timeout: 20_000 });
    assert.deepEqual([(await push.textContent()).trim(), await push.isDisabled()], ['Push and answer (1)', true]);
    assert.equal((await panel.locator('[data-flow-note]').textContent()).trim(), 'Commit first. Push sends to feat/limit and answers the comments.');
    // no tabs beside it, and what was handed to the agent is folded
    assert.equal(await w.locator('main aside.details .stabs').count(), 0);
    assert.equal(await w.locator('details.handed').evaluate((d) => d.open), false);
    await snap('mrfix-2-weighed');
    // the conversation goes on under them
    await w.getByLabel('Message').fill('What would you name it?');
    await w.getByRole('button', { name: 'Send' }).click();
    await w.getByText('LIMIT: it is the only one in this file.').waitFor({ timeout: 30_000 });
    // the left panel: a work of its own, "your turn"; a click leads here
    await w.evaluate(() => (location.hash = '#/home'));
    const work = w.locator('.side .wkind[data-work="fix"] .wk');
    await work.filter({ hasText: /app!30 Clamp with a limit[^]*your turn/ }).waitFor({ timeout: 20_000 });
    assert.equal(await w.locator('.side .wkind[data-work="session"] .wk', { hasText: '!30' }).count(), 0, 'not a session of the project');
    await snap('mrfix-3-side');
    await work.locator('a').click();
    await w.waitForFunction((h) => location.hash === h, here);
    // another choice, a reason of the person's: kept, also when the screen is drawn again
    await row(2).getByRole('button', { name: 'Do it', exact: true }).click();
    await w.getByRole('button', { name: 'Do what I chose (2)' }).waitFor();
    await row(2).getByRole('button', { name: 'Skip', exact: true }).click();
    await why.fill('no test framework here');
    await why.press('Enter');
    await w.waitForFunction(async () => (await window.kurultay.call('reviews.get', { id: '7!30' })).value.fix.work.rows[1].why === 'no test framework here');
    await w.getByRole('button', { name: 'Do what I chose (1)' }).click();
    await w.getByText('LIMIT is added.').waitFor({ timeout: 30_000 });
    await row(1).getByText('Done', { exact: true }).waitFor({ timeout: 20_000 });
    assert.equal(await why.inputValue(), 'no test framework here');
    // Commit asks nothing: the branch is the merge request's
    await panel.locator('.gfile', { hasText: 'src/mathutil.js' }).waitFor({ timeout: 20_000 });
    await panel.getByRole('button', { name: 'Stage all' }).click();
    await snap('mrfix-4-done');
    await panel.getByRole('button', { name: 'Commit 1 file' }).click();
    await panel.locator('.gcommit', { hasText: 'fix: address the review comments of !30' }).waitFor({ timeout: 20_000 });
    assert.equal(await w.getByRole('alertdialog').count(), 0);
    // Push shows what is written first; cancelled, nothing is sent
    const before = git(bare, 'rev-parse', 'feat/limit').trim();
    await w.waitForFunction(() => document.querySelector('[data-git-act="git.push"]')?.textContent.trim() === 'Push and answer (2)');
    await push.click();
    const box = w.getByRole('alertdialog', { name: 'Push and answer – !30' });
    await box.waitFor();
    assert.match(await box.locator('[data-answers]').textContent(), /^1 commit goes to feat\/limit, the branch of !30\. /);
    assert.equal(await box.getByLabel('Comment 1 done').isChecked(), true);
    assert.equal(await box.getByLabel('Comment 2 done').isChecked(), false);
    assert.equal(await box.getByLabel('Why comment 2 was not done').inputValue(), 'no test framework here');
    await snap('mrfix-5-answers');
    await box.getByRole('button', { name: 'Cancel' }).click();
    assert.equal(git(bare, 'rev-parse', 'feat/limit').trim(), before);
    assert.equal(mrReplies.filter((x) => x.iid === 30).length, 0);
    await push.click();
    await box.getByRole('button', { name: 'Push and answer' }).click();
    // sent and answered: the work closes, the merge request stays with its comments
    const ended = w.locator('[data-fix-ended]');
    await ended.waitFor({ timeout: 30_000 });
    assert.equal(await ended.locator('.txt').textContent(), '1 commit pushed to feat/limit, 2 comments answered. The work is closed.');
    assert.equal(await list.count(), 0);
    await ended.getByRole('button', { name: 'Review the changes' }).waitFor();
    await w.waitForFunction(() => document.querySelectorAll('[data-discussion]').length === 2 && !document.querySelector('[data-waiting], [data-fix-ai]'), undefined, { timeout: 30_000 });
    await snap('mrfix-6-closed');
    const sha = git(bare, 'rev-parse', '--short=8', 'feat/limit').trim();
    assert.deepEqual(mrReplies.filter((x) => x.iid === 30).map((x) => [x.discussion, x.body]), [
      ['x1', `Yapıldı (${sha}): \`src/mathutil.js\`.\n\n— Kurultay`],
      ['x2', 'Değiştirilmedi: no test framework here\n\n— Kurultay'],
    ]);
    assert.match(git(bare, 'show', 'feat/limit:src/mathutil.js'), /export const LIMIT = 10;/);
    // the person's folder was never touched; the work tree is gone, and its row on the left
    assert.equal(git(root, 'status', '--porcelain', '-b').trim(), '## main...origin/main\n?? notes.txt');
    assert.equal(git(root, 'worktree', 'list').trim().split('\n').length, 1);
    await w.evaluate(() => (location.hash = '#/home'));
    await w.waitForFunction(() => !document.querySelector('.side .wkind[data-work="fix"]'), undefined, { timeout: 20_000 });
    // a new comment: Fix with AI again; Stop fixing gives it back, asked when something is only in the tree
    mrTalk[30].push({ id: 'x3', notes: [{ id: 709, body: 'Say why it is 10.', author: 'ayse' }] });
    await w.evaluate((h) => (location.hash = h), here);
    await w.locator('[data-fix-ai]', { hasText: 'Fix with AI (1)' }).click({ timeout: 30_000 });
    await list.locator('[data-fix]').waitFor({ timeout: 30_000 });
    const stop = w.locator('[data-fix-stop]:not([disabled])');
    await stop.waitFor({ timeout: 30_000 });
    const tree = (await w.evaluate(async () => (await window.kurultay.call('reviews.get', { id: '7!30' })).value.fix.work.dir));
    writeFileSync(join(tree, 'why.txt'), '10 fits\n');
    await stop.click();
    await w.getByRole('alertdialog', { name: 'Stop fixing?' }).getByRole('button', { name: 'Stop fixing' }).click();
    const sure = w.getByRole('alertdialog', { name: 'Delete what was not pushed?' });
    await sure.waitFor();
    assert.match(await sure.textContent(), /Only this work tree has it: 1 file not committed\. It is lost\./);
    await sure.getByRole('button', { name: 'Cancel' }).click();
    assert.equal(existsSync(join(tree, 'why.txt')), true, 'cancelled: it is there');
    await stop.click();
    await w.getByRole('alertdialog', { name: 'Stop fixing?' }).getByRole('button', { name: 'Stop fixing' }).click();
    await sure.getByRole('button', { name: 'Delete' }).click();
    await w.locator('[data-fix-ai]', { hasText: 'Fix with AI (1)' }).waitFor({ timeout: 30_000 });
    assert.equal(existsSync(tree), false);
    assert.equal(mrReplies.filter((x) => x.iid === 30).length, 2, 'nothing more was written');
    assert.deepEqual(wrong, []);
  } finally {
    await second.close().catch(() => undefined);
    delete MRS[30];
  }
});

test('Fix with AI with a small model: its words are read in its own form, a comment it left out says so; Skip with no reason stays the person\'s when the agent reports on it, and says that its line was changed all the same; Push shows the comments as they read, with the end of a long path', async () => {
  const own = tmp('k-ui-mrsmall-home-');
  openMr(34, 'feat/stats', { [STATS_PATH]: STATS }, 'User statistics');
  const on = (line) => ({ new_path: STATS_PATH, old_path: STATS_PATH, new_line: line });
  mrTalk[34] = [
    { id: 's1', notes: [{ id: 741, body: '**Blocker:** `eval(data)` kullanımı kritik güvenlik açığıdır. `ast.literal_eval()` kullanın.\n\n```suggestion:-0+0\n    return ast.literal_eval(data)\n```\n\n<sub>— Kurultay</sub>', author: 'ayse', position: on(9) }] },
    { id: 's2', notes: [{ id: 742, body: '**Blocker:** SQL injection yuvası: `name` doğrudan SQL sorgusuna ekleniyor. Parametreli sorgu kullanın.', author: 'ayse', position: on(13) }] },
    { id: 's3', notes: [{ id: 743, body: '**Blocker:** Kullanıcı bulunamazsa `fetchone()` `None` döner ve `[0]` IndexError verir.', author: 'ayse', position: on(14) }] },
  ];
  write(own, { 'config.json': JSON.stringify({ endpoints: [{ name: 'e', baseUrl: mock.url, apiKey: 'x', models: [DEFAULT_MOCK_MODELS[0].id] }], gitlab: { url: fake.url, token: 'glpat-ui', repo: pathToFileURL(bare).href } }) });
  const second = await _electron.launch(launchOptions(own));
  const wrong = [];
  try {
    const w = await second.firstWindow();
    w.on('pageerror', (e) => wrong.push(e.message));
    await w.setViewportSize({ width: 1440, height: 900 });
    const snap = async (name) => shots && w.screenshot({ path: join(shots, `${name}.png`) });
    await w.evaluate((h) => (location.hash = h), `#/review/${encodeURIComponent('7!34')}`);
    await w.locator('[data-fix-ai]').click({ timeout: 30_000 });
    const row = (n) => w.locator('.fixlist [data-fix]').nth(n - 1);
    const button = (n, name) => row(n).getByRole('button', { name, exact: true });
    // the way is gone to its end whatever is wrong on it: what the person saw at each place is held against what is due there
    const seen = {};
    const due = {};
    const see = async (what, want, read) => {
      due[what] = want;
      for (const end = Date.now() + 30_000; ;) {
        seen[what] = await read();
        if (isDeepStrictEqual(seen[what], want) || Date.now() > end) return;
        await w.waitForTimeout(100);
      }
    };
    const says = (at) => at.locator('[data-agent-says]').allTextContents();
    // weighed: its words on two of them, nothing chosen for the person, and nothing on the third
    await w.getByText('İkisi de doğru.').waitFor({ timeout: 60_000 });
    await see('weighed', [['Agent: eval() güvenli değil, ast.literal_eval() kullanılmalı.'], ['Agent: SQL injection riski var, parametreli sorgu kullanılmalı.'], ['No answer for this comment could be read – see the conversation.'], 1, 0], async () =>
      [await says(row(1)), await says(row(2)), await row(3).locator('[data-silent]').allTextContents(), await w.locator('.fixlist [data-silent]').count(), await w.locator('.fixlist .seg [aria-pressed="true"]').count()]);
    await snap('mrsmall-1-weighed');
    await button(1, 'Do it').click();
    await w.getByRole('button', { name: 'Do what I chose (1)' }).waitFor();
    await button(2, 'Do it').click();
    await w.getByRole('button', { name: 'Do what I chose (2)' }).waitFor();
    await button(3, 'Skip').click();
    const why = row(3).getByLabel('Why comment 3 is skipped');
    await why.waitFor();
    await w.getByRole('button', { name: 'Do what I chose (2)' }).click();
    await row(2).getByText('Done', { exact: true }).waitFor({ timeout: 60_000 });
    // what the agent says of the comment it was to leave is its word: the reason stays empty
    await see('done', ['', 'true', ['Agent: İstenmedi.'], ['It is on Skip, but the agent changed the line it is on – View diff shows what it changed.'], 1], async () =>
      [await why.inputValue(), await button(3, 'Skip').getAttribute('aria-pressed'), await says(row(3)), await row(3).locator('[data-anyway]').allTextContents(), await w.locator('.fixlist [data-anyway]').count()]);
    // (beside "Done" and a long path the choice keeps its one line)
    await see('choice', true, () => button(1, 'Do it').evaluate((e) => e.scrollWidth <= e.clientWidth && e.getBoundingClientRect().height === document.querySelector('.fixlist [data-fix="s3"] .seg button').getBoundingClientRect().height && e.getBoundingClientRect().width >= document.querySelector('.fixlist [data-fix="s3"] .seg button').getBoundingClientRect().width - 1));
    await row(3).scrollIntoViewIfNeeded();
    await snap('mrsmall-2-done');
    const { dir } = (await w.evaluate(async () => (await window.kurultay.call('reviews.get', { id: '7!34' })).value.fix.work));
    git(dir, 'config', 'user.name', 't');
    git(dir, 'config', 'user.email', 't@t');
    const panel = w.locator('aside.details .gitp');
    await panel.getByRole('button', { name: 'Stage all' }).click({ timeout: 20_000 });
    await panel.getByRole('button', { name: 'Commit 1 file' }).click();
    const push = panel.locator('[data-git-act="git.push"]:not([disabled])', { hasText: /Push and answer \(\d\)/ });
    await push.waitFor({ timeout: 30_000 });
    await see('push', 'Push and answer (2)', async () => (await push.textContent()).trim());
    await push.click();
    const box = w.getByRole('alertdialog', { name: 'Push and answer – !34' });
    await box.waitFor();
    // the comments read as on the merge request: no marks, no suggested block; the file and its line can be read
    const first = box.locator('[data-comment="s1"]');
    const asked = first.locator('.finrow .muted');
    await see('comment', ['Blocker: eval(data) kullanımı kritik güvenlik açığıdır. ast.literal_eval() kullanın.', ['Blocker:'], ['eval(data)', 'ast.literal_eval()']], async () => [await asked.textContent(), await asked.locator('b').allTextContents(), await asked.locator('code').allTextContents()]);
    await see('file', { long: true, end: true, start: false, title: `${STATS_PATH}:9` }, () => first.locator('.finrow .mono').evaluate((e) => {
      const text = (e.querySelector('bdi') ?? e).firstChild;
      const at = (from, to) => {
        const range = document.createRange();
        range.setStart(text, from);
        range.setEnd(text, to);
        return range.getBoundingClientRect();
      };
      const [all, end] = [e.getBoundingClientRect(), at(text.length - 'stats.py:9'.length, text.length)];
      return { long: e.scrollWidth > e.clientWidth, end: end.left >= all.left - 1 && end.right <= all.right + 1, start: at(0, 3).right > all.left, title: e.title };
    }));
    await see('answers', [true, false, ''], async () => [await box.getByLabel('Comment 2 done').isChecked(), await box.getByLabel('Comment 3 done').isChecked(), await box.getByLabel('Why comment 3 was not done').inputValue()]);
    await snap('mrsmall-3-answers');
    await box.getByRole('button', { name: 'Push and answer' }).click();
    await w.locator('[data-fix-ended]').waitFor({ timeout: 60_000 });
    // written in the language of the reviews; nothing on the one that was skipped
    const sha = git(bare, 'rev-parse', '--short=8', 'feat/stats').trim();
    await see('written', ['s1', 's2'].map((d) => [d, `Yapıldı (${sha}): \`${STATS_PATH}\`.\n\n— Kurultay`]), () => mrReplies.filter((x) => x.iid === 34).map((x) => [x.discussion, x.body]));
    assert.deepEqual(seen, due);
    assert.deepEqual(wrong, []);
  } finally {
    await second.close().catch(() => undefined);
    delete MRS[34];
  }
});

test('Stop: the press is seen at once – "Stopping …", nothing to press again – until the work has ended: a session, a Jira issue in its list, on its page and in the queue, a local review; a question\'s answer stops with what had come', async () => {
  const own = tmp('k-ui-stop-home-');
  const root = write(tmp('k-ui-stop-'), { 'a.js': 'export const a = 1;\n' });
  git(root, 'init', '-q');
  git(root, 'add', '.');
  git(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'one');
  write(root, { 'a.js': 'export const a = 2;\n' });
  // the agent starts a command and hears nothing any more: Stop ends it after 5 s – the time "Stopping …" is there
  const deaf = { content: '', toolCall: { name: 'deaf', args: {} } };
  const words = Array.from({ length: 300 }, (_, i) => `Word ${i + 1}.`).join(' ');
  const does = (r) => {
    if (/Answer the question clearly and correctly/.test(r.messages[0]?.content ?? '')) return { content: words, chunkMs: 30 };
    if (r.messages[0]?.content !== 'You are the test agent.') return undefined;
    const at = r.messages.map((m) => m.role).lastIndexOf('user');
    if (/go on now$/.test(r.messages[at].content)) return { content: 'Here again.' };
    return r.messages.slice(at + 1).some((m) => m.role === 'tool') ? { content: 'Done.' } : deaf;
  };
  const server = await startMockServer([{ id: 'one', quality: 'good', tools: true, ctx: 65_536, handler: does }]);
  fake.issues.push({ key: 'ABC-90', fields: { summary: 'Stop me', description: 'Something long.', status: { name: 'To Do' }, updated: '2026-12-20', project: { key: 'ABC' }, comment: { comments: [] } } });
  write(own, {
    'config.json': JSON.stringify({ endpoints: [{ name: 'e', baseUrl: server.url, apiKey: '', models: ['one'] }], jira: { url: fake.url, token: 'pat' }, gitlab: { url: fake.url, token: 'glpat-ui', workDir: join(own, 'work') } }),
    'console.json': JSON.stringify({ recent: [{ path: root, lastUsed: new Date().toISOString() }], history: [] }),
  });
  const second = await _electron.launch(launchOptions(own));
  try {
    const w = await second.firstWindow();
    const wrong = [];
    w.on('pageerror', (e) => wrong.push(e.message));
    await w.setViewportSize({ width: 1280, height: 860 });
    const snap = async (name) => shots && w.screenshot({ path: join(shots, `${name}.png`) });
    const core = async (method, params) => {
      const r = await w.evaluate(([m, p]) => window.kurultay.call(m, p), [method, params]);
      assert.ok(r.ok, `${method}: ${r.error}`);
      return r.value;
    };
    const go = (hash) => w.evaluate((h) => (location.hash = h), hash);
    const tested = async () => { const st = await core('status.get'); return !st.testing && st.models.length === 1 && st.models[0].ok; };
    for (let i = 0; i < 300 && !(await tested()); i++) await w.waitForTimeout(100);
    /** presses it, and gives what it is right after – before the core has answered: its words, and whether it is closed */
    const press = (button) => button.evaluate((b) => { b.click(); return [b.textContent, b.disabled]; });
    const works = async (read, what) => {
      for (let i = 0; i < 300; i++) {
        if (JSON.stringify(await read()).includes('build in')) return w.waitForTimeout(200);
        await w.waitForTimeout(100);
      }
      throw new Error(`the command of ${what} did not start`);
    };

    // a session
    const { id } = await core('sessions.start', { project: root, text: 'build it' });
    await go(`#/s/${id}`);
    const activity = w.getByRole('status', { name: 'What the agent does now' });
    await activity.waitFor({ timeout: 60_000 });
    await works(() => core('sessions.get', { id }), 'the session');
    const t0 = Date.now();
    assert.deepEqual(await press(activity.getByRole('button', { name: 'Stop' })), ['Stop', true]);
    const said = activity.locator('.txt', { hasText: /^Stopping …$/ });
    await said.waitFor({ timeout: 1000 });
    assert.equal(await said.evaluate((e) => e.classList.contains('sr') || e.getBoundingClientRect().width < 20), false, 'it is seen, not only said');
    await snap('stop-1-session');
    await activity.waitFor({ state: 'detached', timeout: 25_000 });
    const took = Date.now() - t0;
    // (a slow Windows machine takes up to 8 s for its first list of the processes)
    assert.ok(took > 3500 && took < (process.platform === 'win32' ? 20_000 : 12_000), `${took} ms`);
    await w.getByText(/did not stop within 5 s – Kurultay ended its process/).first().waitFor({ state: 'attached', timeout: 5000 });
    await snap('stop-2-ended');
    // the conversation goes on
    await w.getByLabel('Message').fill('go on now');
    await w.getByRole('button', { name: 'Send' }).click();
    await w.locator('.answer', { hasText: 'Here again.' }).waitFor({ timeout: 30_000 });

    // a Jira issue of the queue: in its list, on its page, in the queue
    await core('jira.list', { refresh: true });
    await core('jira.queue.add', { key: 'ABC-90', title: 'Stop me', source: { kind: 'git', repo: bare, target: 'main' } });
    await works(() => core('jira.issue', { key: 'ABC-90' }).then(async (x) => [x, x.session ? await core('sessions.get', { id: x.session }) : '']), 'the issue');
    await go('#/jira');
    const row = w.locator('.table .tr', { hasText: 'ABC-90' });
    await row.getByRole('button', { name: 'Pause' }).waitFor({ timeout: 20_000 });
    assert.deepEqual(await press(row.getByRole('button', { name: 'Pause' })), ['Stopping …', true]);
    const off = (at) => at.getByRole('button', { name: 'Stopping …', disabled: true }).waitFor({ timeout: 2000 });
    await off(row);
    await row.locator('small', { hasText: /^stopping …$/ }).waitFor({ timeout: 2000 });
    await snap('stop-3-jira');
    await go('#/queue');
    await off(w.locator('.qrow', { hasText: 'ABC-90' }));
    await go('#/jira/ABC-90');
    await off(w.locator('main'));
    await snap('stop-4-issue');
    await w.locator('main').getByRole('button', { name: 'Resume' }).waitFor({ timeout: 25_000 });
    await go('#/queue');
    await w.getByRole('button', { name: 'Go on', exact: true }).waitFor({ timeout: 10_000 });
    await core('jira.queue.remove', { key: 'ABC-90' });

    // a local review
    await core('local.start', { root, scope: 'uncommitted' });
    await go(`#/review/local/${encodeURIComponent(root)}`);
    const run = w.getByRole('status', { name: 'Review progress' });
    await run.waitFor({ timeout: 30_000 });
    await works(() => core('local.get', { root }), 'the review');
    assert.deepEqual(await press(run.getByRole('button', { name: 'Stop' })), ['Stopping …', true]);
    await off(run);
    await snap('stop-5-review');
    await run.waitFor({ state: 'detached', timeout: 25_000 });

    // a question with no project: Stop beside Send while the answer comes – what had come stays
    await go('#/ask');
    await w.getByLabel('Question', { exact: true }).fill('Tell me many words');
    const stop = w.locator('.composer').getByRole('button', { name: 'Stop' });
    assert.equal(await stop.isVisible(), false, 'nothing to stop yet');
    await w.getByRole('button', { name: 'Send' }).click();
    await w.locator('.turns', { hasText: 'Word 20.' }).waitFor({ timeout: 20_000 });
    await snap('stop-6-ask');
    await stop.click();
    await w.locator('[data-ask-stopped]', { hasText: 'Stopped by you – this is what had come of the answer.' }).waitFor({ timeout: 5000 });
    const had = await w.locator('.turns').textContent();
    assert.ok(had.includes('Word 20.') && !had.includes('Word 300.'));
    assert.equal(await stop.isVisible(), false);
    assert.equal(await w.getByRole('button', { name: 'Send' }).isDisabled(), false);
    await snap('stop-7-ask-ended');
    assert.deepEqual(wrong, []);
  } finally {
    await second.close().catch(() => undefined);
    await server.close();
  }
});

test('Stop pressed, and texts typed, while the screen is drawn anew: the press is heard, no comment of a review is lost or sent unsaved, and a message that came back is not taken for an answer', { timeout: 200_000 }, async () => {
  const own = tmp('k-ui-anew-home-');
  const root = write(tmp('k-ui-anew-'), { 'a.txt': 'a\n' });
  git(root, 'init', '-q');
  git(root, 'add', '.');
  git(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'one');
  const N = 12;
  const many = `${Array.from({ length: N }, (_, k) => `export const v${k} = ${k};`).join('\n')}\n`;
  for (const n of [32, 33]) openMr(n, `feat/many-${n}`, { 'src/many.js': many }, `Many ${n}`);
  const comment = (line, text) => ({ content: '', toolCall: { name: 'review_comment', args: { path: 'src/many.js', line, severity: 'minor', comment: text } } });
  let round = 'first';
  const does = (r) => {
    if (r.messages[0]?.content !== 'You are the test agent.') return undefined;
    const at = r.messages.map((m) => m.role).lastIndexOf('user');
    const user = String(r.messages[at].content);
    const step = r.messages.slice(at + 1).filter((m) => m.role === 'tool').length;
    if (/You review a merge request/.test(user)) return round === 'nothing' ? { content: '' } : asAgent([...Array.from({ length: N }, (_, k) => comment(k + 1, `${round} ${k + 1}`)), { content: '', toolCall: { name: 'finish', args: { summary: 'Many things.' } } }][step]);
    if (/hear nothing$/.test(user)) return { content: '', toolCall: { name: 'deaf', args: {} } };
    if (/ask me$/.test(user)) return [{ content: '', toolCall: { name: 'ask_user', args: { question: 'May I?' } } }, { content: '', toolCall: { name: 'ask_user_question', args: { questions: [{ question: 'Which colour?', header: 'Colour', options: [{ label: 'Red', description: 'red' }, { label: 'Green', description: 'green' }] }] } } }][step] ?? { content: `Done: ${String(r.messages.at(-1).content).split('\n').at(-1)}` };
    return { content: round === 'nothing' ? '' : 'ok' };
  };
  const server = await startMockServer([{ id: 'one', quality: 'good', tools: true, ctx: 65_536, handler: does }]);
  write(own, {
    'config.json': JSON.stringify({ endpoints: [{ name: 'e', baseUrl: server.url, apiKey: '', models: ['one'] }], jira: { url: fake.url, token: 'pat' }, gitlab: { url: fake.url, token: 'glpat-ui', workDir: join(own, 'work') } }),
    'console.json': JSON.stringify({ recent: [{ path: root, lastUsed: new Date().toISOString() }], history: [] }),
  });
  const second = await _electron.launch(launchOptions(own));
  try {
    const w = await second.firstWindow();
    const wrong = [];
    w.on('pageerror', (e) => wrong.push(e.message));
    await w.setViewportSize({ width: 1280, height: 860 });
    const snap = async (name) => shots && w.screenshot({ path: join(shots, `${name}.png`) });
    const core = async (method, params) => {
      const r = await w.evaluate(([m, p]) => window.kurultay.call(m, p), [method, params]);
      assert.ok(r.ok, `${method}: ${r.error}`);
      return r.value;
    };
    const go = (hash) => w.evaluate((h) => (location.hash = h), hash);
    const until = async (is, what) => { for (let i = 0; i < 600; i++) { if (await is()) return; await w.waitForTimeout(50); } throw new Error(what); };
    await until(async () => { const st = await core('status.get'); return !st.testing && st.models.length === 1 && st.models[0].ok; }, 'the model');
    const review = async (n) => {
      await core('reviews.start', { id: `7!${n}` });
      await until(async () => { const d = await core('reviews.get', { id: `7!${n}` }); return !d.running && d.review?.status === 'draft' && d.review.findings.length === N; }, 'the draft');
    };
    const slowly = () => (serverHeld = (m, u) => (m === 'POST' && /\/(discussions|notes)$/.test(u) ? new Promise((r) => setTimeout(r, 250)) : undefined));
    const posted = (n) => mrPosts.filter((p) => p.iid === n);
    /** the mouse goes down on Stop, the screen is drawn anew a few times, and the mouse is let go */
    const press = async (stop, redrawn) => {
      const b = await stop.boundingBox();
      await w.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      const node = await stop.elementHandle();
      await w.mouse.down();
      await redrawn(node);
      await w.mouse.up();
    };

    // the comments of a review are sent, four a second: Stop is the same button all the time
    await review(32);
    await go(`#/review/${encodeURIComponent('7!32')}`);
    const draft = w.locator('.rvsection[aria-label="Kurultay review"]');
    const run = w.getByRole('status', { name: 'Review progress' });
    slowly();
    await draft.getByRole('button', { name: `Publish ${N} comments` }).click();
    const sentNow = async () => Number(/ (\d+) of /.exec(await run.locator('.rvphase').textContent())?.[1] ?? 0);
    await until(async () => (await sentNow()) >= 1, 'the first comment');
    const at = await sentNow();
    const stop = run.getByRole('button', { name: 'Stop' });
    await press(stop, async (n) => {
      await until(async () => (await sentNow()) >= at + 2, 'two more');
      assert.equal(await n.evaluate((b) => b.isConnected), true, 'the button that was pressed is still there');
    });
    await draft.locator('.rverr', { hasText: 'stopped by you' }).waitFor({ timeout: 10_000 });
    const done = posted(32).length;
    assert.ok(done < N, `${done} sent`);
    await w.waitForTimeout(700);
    assert.equal(posted(32).length, done);

    // what is typed in one comment stays while another one is opened, and nothing is published before it is saved
    const card = (text) => draft.locator('.rvf', { hasText: text });
    const open = (await core('reviews.get', { id: '7!32' })).review.findings.filter((f) => f.state !== 'published');
    const [one, two, three] = open.slice(-3).map((f) => draft.locator(`.rvf[data-finding="${f.id}"]`));
    const words = (c) => c.getByLabel('Comment', { exact: true });
    const publish = draft.getByRole('button', { name: /^Publish \d+ comments$/ });
    await one.getByRole('button', { name: 'Edit' }).click();
    await words(one).fill('mine, one');
    await two.getByRole('button', { name: 'Edit' }).click();
    await three.getByRole('button', { name: 'Edit' }).click();
    assert.deepEqual([await words(one).inputValue(), await words(two).count(), await words(three).count()], ['mine, one', 0, 1], 'an editor in which nothing was typed closes');
    await words(three).fill('mine, three');
    await snap('stop-14-two-editors');
    await three.getByRole('button', { name: 'Save' }).click();
    await card('mine, three').waitFor({ timeout: 10_000 });
    assert.deepEqual([await words(one).inputValue(), await words(three).count(), await publish.isDisabled()], ['mine, one', 0, true]);
    // another review: its comments have the same numbers, and are not the ones that were typed in
    // (the screen sees nothing of it before it is done)
    round = 'second';
    await second.evaluate(() => {
      const held = new Promise((r) => (globalThis.__freeLooks = r));
      globalThis.__kurultayHold = (method) => (method === 'reviews.get' ? held : undefined);
    });
    const pressed = new Date().toISOString();
    await w.locator('main').getByRole('button', { name: 'Review again' }).click();
    await until(async () => (await core('reviews.list')).items.some((m) => m.iid === 32 && !m.running && m.review?.status === 'draft' && m.review.at > pressed), 'the new review');
    await second.evaluate(() => { delete globalThis.__kurultayHold; globalThis.__freeLooks(); });
    await card('second 12').waitFor({ timeout: 30_000 });
    await until(async () => (await publish.count()) === 1 && !(await publish.isDisabled()), 'the new draft');
    for (const f of open.slice(-3)) {
      const c = draft.locator(`.rvf[data-finding="${f.id}"]`);
      await c.getByRole('button', { name: 'Edit' }).click();
      assert.match(await words(c).inputValue(), /^second \d+$/);
      await c.getByRole('button', { name: 'Cancel' }).click();
    }
    // one is open in its editor: what is pressed beside it is on the screen all the same
    await one.getByRole('button', { name: 'Edit' }).click();
    await words(one).fill('typed on');
    await two.getByRole('button', { name: /^Remove the comment/ }).click();
    await two.waitFor({ state: 'detached', timeout: 5000 });
    assert.equal(await words(one).inputValue(), 'typed on');
    // saved, and the next one opened before the screen is drawn again (it asks the server): the words that were saved are shown
    await second.evaluate(() => {
      const held = new Promise((r) => (globalThis.__freeLooks = r));
      globalThis.__looks = 0;
      globalThis.__kurultayHold = (method) => (method === 'reviews.get' ? (globalThis.__looks++, held) : undefined);
    });
    await one.getByRole('button', { name: 'Save' }).click();
    await until(() => second.evaluate(() => globalThis.__looks > 0), 'the look after Save');
    await w.waitForTimeout(100);
    await three.getByRole('button', { name: 'Edit' }).click();
    assert.match(await one.textContent(), /typed on/);
    await second.evaluate(() => { delete globalThis.__kurultayHold; globalThis.__freeLooks(); });
    await w.waitForTimeout(500);
    assert.deepEqual([/typed on/.test(await one.textContent()), await words(one).count(), await words(three).count()], [true, 0, 1]);
    // (and a press on Save while the screen is drawn anew – another comment changed – is heard)
    await words(three).fill('pressed slowly');
    await three.getByRole('button', { name: 'Save' }).hover();
    await w.mouse.down();
    await core('reviews.edit', { id: '7!32', finding: await one.getAttribute('data-finding'), body: 'said elsewhere' });
    await one.getByText('said elsewhere').waitFor({ timeout: 10_000 });
    await w.mouse.up();
    await until(async () => (await core('reviews.get', { id: '7!32' })).review.findings.some((f) => f.body === 'pressed slowly'), 'the press on Save');
    await words(three).waitFor({ state: 'detached', timeout: 10_000 });

    // what is pressed right after a text was typed has its click, whatever changed meanwhile: the comment itself, another one
    const click = async (button) => {
      await button.hover();
      await w.mouse.down();
      await w.waitForTimeout(150);
      await w.mouse.up();
    };
    const elsewhere = async (c, severity) => {
      await core('reviews.edit', { id: '7!32', finding: await c.getAttribute('data-finding'), severity });
      await w.waitForTimeout(400);
    };
    const says = (text) => until(async () => (await core('reviews.get', { id: '7!32' })).review.findings.some((f) => f.body === text), `saved: ${text}`);
    await one.getByRole('button', { name: 'Edit' }).click();
    await words(one).fill('graver than that');
    await elsewhere(one, 'blocker');
    await click(one.getByRole('button', { name: 'Save' }));
    await says('graver than that');
    await one.getByRole('button', { name: 'Edit' }).click();
    await words(one).fill('not this');
    await elsewhere(three, 'major');
    await click(draft.getByRole('button', { name: 'Discard' }));
    await w.getByRole('alertdialog', { name: 'Throw this draft away?' }).getByRole('button', { name: 'Cancel' }).click();
    await one.getByRole('button', { name: 'Cancel' }).click();
    // beside the work on the comments the draft stands under what else is there: as a whole, also the second time
    const cards = await draft.locator('.rvf').count();
    for (const time of ['first', 'second']) {
      await w.locator('[data-fix-ai]').click({ timeout: 30_000 });
      const also = w.locator('.fixrest');
      await also.waitFor({ timeout: 60_000 });
      if (!(await also.evaluate((d) => d.open))) await also.locator('summary').click();
      assert.deepEqual([await also.locator('.rvf').count(), await also.getByRole('button', { name: /^Publish/ }).count()], [cards, 1], `the ${time} time`);
      const stopFixing = w.locator('[data-fix-stop]:not([disabled])');
      await stopFixing.waitFor({ timeout: 30_000 });
      await one.getByRole('button', { name: 'Edit' }).click();
      await words(one).fill(`beside it, the ${time} time`);
      await elsewhere(three, time === 'first' ? 'minor' : 'major');
      await click(one.getByRole('button', { name: 'Save' }));
      await says(`beside it, the ${time} time`);
      if (time === 'first') await snap('stop-18-beside-the-fixes');
      await stopFixing.click();
      await w.getByRole('alertdialog', { name: 'Stop fixing?' }).getByRole('button', { name: 'Stop fixing' }).click();
      await w.locator('[data-fix-ai]').waitFor({ timeout: 30_000 });
    }

    // changed, or taken out, after it had got to the merge request: it is said on the page, with the person's words
    let lost;
    const before = posted(32).length;
    serverHeld = (m, u) => (m === 'POST' && /\/32\/(discussions|notes)$/.test(u) && posted(32).length >= before + 1 ? new Promise((r) => (lost = r)) : undefined);
    // (sent from elsewhere, with the first one open in its editor: that one is closed then, and is in nobody's way)
    const editor = draft.locator('.rvf', { has: w.getByLabel('Comment', { exact: true }) });
    await card('second 1').first().getByRole('button', { name: 'Edit' }).click();
    await words(editor).fill('too late');
    const sending = core('reviews.publish', { id: '7!32' });
    await until(() => !!lost, 'the second comment');
    await run.getByRole('button', { name: 'Stop' }).click();
    await sending;
    await draft.locator('.rverr', { hasText: 'one may have got there' }).waitFor({ timeout: 15_000 });
    assert.equal(await editor.count(), 0);
    await until(async () => (await publish.count()) === 1 && !(await publish.isDisabled()), 'Publish');
    lost();
    await until(() => posted(32).length === before + 2, 'the second comment');
    serverHeld = undefined;
    await card('second 2').first().getByRole('button', { name: 'Edit' }).click();
    const changing = draft.locator('.rvf', { has: w.getByLabel('Comment', { exact: true }) });
    await words(changing).fill('said in my words');
    await changing.getByRole('button', { name: 'Save' }).click();
    await card('said in my words').waitFor({ timeout: 10_000 });
    await draft.getByRole('button', { name: `Publish ${N - 2} comments` }).click();
    const mine = w.locator('[data-by-hand]');
    await mine.getByText('It had got there before you changed it. Your words:').waitFor({ timeout: 20_000 });
    assert.match(await mine.locator('pre').textContent(), /said in my words/);
    await snap('stop-15-by-hand');
    assert.equal(posted(32).filter((p) => /second 2(?!\d)/.test(JSON.stringify(p))).length, 1);
    await mine.getByRole('button', { name: 'Done' }).click();
    await mine.waitFor({ state: 'detached', timeout: 10_000 });

    // one is on its way and taken out, and the review anew fails: the draft comes back, without the one taken out
    round = 'third';
    await review(32);
    let way;
    serverHeld = (m, u) => (m === 'POST' && /\/32\/(discussions|notes)$/.test(u) ? new Promise((r) => (way = r)) : undefined);
    await draft.getByRole('button', { name: `Publish ${N} comments` }).click({ timeout: 15_000 });
    await until(() => !!way, 'a comment on its way');
    await run.getByRole('button', { name: 'Stop' }).click();
    await draft.locator('.rverr', { hasText: 'one may have got there' }).waitFor({ timeout: 15_000 });
    await draft.getByRole('button', { name: 'Remove the comment on src/many.js:1', exact: true }).click();
    await until(async () => (await core('reviews.get', { id: '7!32' })).review.takenOut?.length === 1, 'taken out');
    round = 'nothing';
    await w.locator('main').getByRole('button', { name: 'Review again' }).click();
    await draft.locator('[data-newer]', { hasText: /^The new review failed: .* – this is the draft from before it, as you left it\.$/ }).waitFor({ timeout: 60_000 });
    assert.equal((await core('reviews.get', { id: '7!32' })).review.takenOut?.length, 1);
    await draft.getByRole('button', { name: `Publish ${N - 1} comments` }).waitFor();
    way();

    // the Queue: its list is made anew at every step of a work – a press on Stop is heard all the same
    round = 'queued';
    slowly();
    await go('#/queue');
    await core('reviews.queue', { id: '7!33', label: 'team/app!33', title: 'Many 33' });
    await until(() => posted(33).length > 1, 'its comments');
    await press(w.locator('.qrow.live').getByRole('button', { name: 'Stop' }), (n) => until(() => n.evaluate((b) => !b.isConnected), 'the list drawn anew'));
    // (it waits – until that review, its last one, has ended with what was sent)
    await until(async () => { const q = await core('jira.queue'); return q.paused || !q.items.length; }, 'the queue waits');
    await until(async () => !(await core('reviews.get', { id: '7!33' })).publishing, 'the end');
    assert.ok(posted(33).length < N, `${posted(33).length} sent`);
    serverHeld = undefined;

    // a message that came back into the box after Stop, and the agent asks something: the box is for the answer, and the
    // message is in it again after that – kept until it is sent
    const { id: sid } = await core('sessions.start', { project: root, text: 'hear nothing' });
    await go(`#/s/${sid}`);
    const main = w.locator('main');
    await until(async () => (await core('sessions.get', { id: sid })).turns[0].log.stages.some((x) => x.id === 'agent' && x.lines.length > 1), 'the agent');
    await core('sessions.send', { id: sid, text: 'long and dear' });
    await w.getByRole('status', { name: 'What the agent does now' }).getByRole('button', { name: 'Stop' }).click();
    const box = main.locator('.composer textarea');
    await until(async () => (await box.inputValue()) === 'long and dear', 'the message comes back');
    // (the work goes on without it, as with Run of an issue)
    await core('sessions.send', { id: sid, text: 'ask me' });
    const asks = main.locator('.qmsg');
    await asks.getByText('May I?').waitFor({ timeout: 30_000 });
    await until(async () => (await box.getAttribute('aria-label')) === 'Your answer', 'the box for the answer');
    await until(async () => (await core('sessions.takeUnsent', { id: sid, all: true })).text === 'long and dear', 'the message is kept');
    await until(async () => (await box.inputValue()) === '', 'the box is empty');
    assert.match(await box.getAttribute('placeholder'), /^Write your answer … Your message is in the box again after this\.$/);
    await snap('stop-16-answering');
    // (an option is chosen: that is the answer, and what was typed is not)
    await box.pressSequentially('and more');
    await asks.getByRole('button', { name: 'Allow', exact: true }).click();
    await asks.getByText('Which colour?').waitFor({ timeout: 10_000 });
    await until(async () => (await box.getAttribute('aria-label')) === 'Your answer' && (await box.inputValue()) === '', 'the box for the next answer');
    // (also in a screen that is opened anew)
    await go('#/queue');
    await box.waitFor({ state: 'detached' });
    await go(`#/s/${sid}`);
    await asks.getByText('Which colour?').waitFor({ timeout: 10_000 });
    await w.waitForTimeout(600);
    assert.deepEqual([await box.getAttribute('aria-label'), await box.inputValue()], ['Your answer', '']);
    await box.pressSequentially('blue, please');
    await w.waitForTimeout(600);
    assert.equal((await core('sessions.takeUnsent', { id: sid, all: true })).text, 'long and dear\n\nand more');
    await box.press('Enter');
    await main.getByText('Done: **Colour**: blue, please').or(main.getByText(/Done:.*blue, please/)).first().waitFor({ timeout: 10_000 });
    await until(async () => (await box.inputValue()) === 'long and dear\n\nand more' && (await box.getAttribute('aria-label')) === 'Message', 'the message is back');
    await w.waitForTimeout(600);
    assert.equal((await core('sessions.takeUnsent', { id: sid, all: true })).text, 'long and dear\n\nand more');
    await w.getByRole('button', { name: 'Send' }).click();
    await main.locator('.turn', { hasText: 'long and dear' }).waitFor({ timeout: 10_000 });
    await until(async () => (await core('sessions.takeUnsent', { id: sid, all: true })).text === '', 'sent');

    // Stop, and the next message is sent just as the one that waited comes back: it is in the box after that
    await until(async () => !(await core('sessions.get', { id: sid })).running, 'its answer');
    await core('sessions.send', { id: sid, text: 'hear nothing' });
    await until(async () => (await core('sessions.get', { id: sid })).turns.at(-1).log.stages.some((x) => x.id === 'agent' && x.lines.length > 1), 'the agent');
    await core('sessions.send', { id: sid, text: 'not to be lost' });
    await main.locator('[data-pending]', { hasText: 'not to be lost' }).waitFor();
    await box.fill('and now this');
    await second.evaluate(() => {
      const h = (globalThis.__kurultayHeld = { seen: {}, free: {} });
      const gates = Object.fromEntries(['sessions.takeUnsent', 'sessions.send'].map((m) => [m, new Promise((r) => (h.free[m] = r))]));
      globalThis.__kurultayHold = (m) => (gates[m] ? ((h.seen[m] = true), gates[m]) : undefined);
    });
    const seen = (m) => until(() => second.evaluate((_e, x) => !!globalThis.__kurultayHeld.seen[x], m), m);
    const free = (m) => second.evaluate((_e, x) => globalThis.__kurultayHeld.free[x](), m);
    await w.getByRole('status', { name: 'What the agent does now' }).getByRole('button', { name: 'Stop' }).click();
    await seen('sessions.takeUnsent');
    await box.press('Enter');
    await seen('sessions.send');
    await free('sessions.takeUnsent');
    await until(async () => /not to be lost/.test(await box.inputValue()), 'the message comes back');
    // (the core has it before it hears of the message that is sent, and empties its copy then)
    await w.waitForTimeout(600);
    await free('sessions.send');
    await second.evaluate(() => { delete globalThis.__kurultayHold; });
    await main.locator('.turn', { hasText: 'and now this' }).waitFor({ timeout: 15_000 });
    await until(async () => (await core('sessions.takeUnsent', { id: sid, all: true })).text === 'not to be lost', 'kept');
    assert.equal(await box.inputValue(), 'not to be lost');
    // … and one that cannot be sent is in the box again
    await until(async () => !(await core('sessions.get', { id: sid })).running, 'its answer');
    await second.evaluate(() => { globalThis.__kurultayHold = (m) => { if (m === 'sessions.send') throw new Error('not now'); }; });
    await box.press('Enter');
    await w.locator('.toast', { hasText: 'not now' }).waitFor({ timeout: 10_000 });
    assert.equal(await box.inputValue(), 'not to be lost');
    await second.evaluate(() => { delete globalThis.__kurultayHold; });
    assert.deepEqual(wrong, []);
  } finally {
    serverHeld = undefined;
    await second.close().catch(() => undefined);
    await server.close();
    for (const n of [32, 33]) delete MRS[n];
  }
});

test('what the screens say of a work that is done: its merge request and where that goes, the branches, how long ago', async () => {
  // a start of its own: an issue done in the project's folder, on a branch with a long name that was made from another one,
  // its merge request open into main
  const own = tmp('k-ui-says-home-');
  const branch = 'docs/add-a-test-note-from-an-issue-with-many-words';
  openMr(40, branch, { 'tools/stats.py': 'def mean(xs):\n    try:\n        return sum(xs) / len(xs)\n    except:\n        return 0\n' }, 'Add the mean');
  const root = join(tmp('k-ui-says-'), 'stats');
  git(tmpdir(), 'clone', '-q', pathToFileURL(bare).href, root);
  git(root, 'config', 'user.name', 'Dev');
  git(root, 'config', 'user.email', 'dev@example.com');
  git(root, 'switch', '-q', '-c', 'feat/other', 'origin/main');
  git(root, 'switch', '-q', branch);
  git(root, 'commit', '-q', '--allow-empty', '-m', 'docs: said now');
  // (the list names the repository by its path on the server)
  git(root, 'config', `url.${pathToFileURL(bare).href}.pushInsteadOf`, `${fake.url}/team/app.git`);
  git(root, 'remote', 'set-url', 'origin', `${fake.url}/team/app.git`);
  const at = new Date(Date.UTC(2026, 0, 1)).toISOString();
  // (a suggestion as Kurultay publishes it: the block says "suggestion", not what language its code is in)
  mrTalk[40] = [{ id: 'k1', notes: [{ id: 801, body: '**Major:** Catch what is meant only.\n\n```suggestion:-0+0\n    except ZeroDivisionError:\n```\n\n<sub>— Kurultay</sub>', author: 'oz', position: { new_path: 'tools/stats.py', old_path: 'tools/stats.py', new_line: 4 } }] }];
  const said = { summary: 'Say the mean', description: 'Write tools/stats.py.' };
  // (ABC-71 was done by itself, and something was added to it since)
  for (const key of ['ABC-70', 'ABC-71']) fake.issues.push({ key, fields: { ...said, status: { name: 'To Do' }, updated: '2026-12-20', project: { key: 'ABC' }, comment: { comments: [] } } });
  const { issueHash } = await import(pathToFileURL(join(repo, 'dist', 'src', 'integrations', 'jira-worker.js')).href);
  write(own, {
    'config.json': JSON.stringify({ endpoints: [{ name: 'e', baseUrl: mock.url, apiKey: 'x', models: [DEFAULT_MOCK_MODELS[0].id] }], jira: { url: fake.url, token: 'pat' }, gitlab: { url: fake.url, token: 'glpat-ui', workDir: join(own, 'work') } }),
    'console.json': JSON.stringify({ recent: [{ path: root, lastUsed: at }], history: [] }),
    'branches.json': JSON.stringify({ [root]: { [branch]: { into: 'feat/other' } } }),
    'sessions/says-1.json': JSON.stringify({ id: 'says-1', project: root, title: 'A question', createdAt: at, updatedAt: at, status: 'done', turns: [] }),
    'sessions/says-2.json': JSON.stringify({ id: 'says-2', project: root, title: `ABC-70: ${said.summary}`, jira: { key: 'ABC-70' }, createdAt: at, updatedAt: at, status: 'done', turns: [] }),
    'jira-state.json': JSON.stringify({
      issues: Object.fromEntries([['ABC-70', issueHash(said)], ['ABC-71', 'before']].map(([key, hash]) => [key, { hash, status: 'merge-request', mr: 'https://gitlab.local/team/app/-/merge_requests/40', mrNotes: { repo: `${fake.url}/team/app.git`, iid: 40, seen: {}, mine: [] }, branch, at }])),
      choices: { 'ABC-70': { mode: 'manual', source: { kind: 'local', dir: root, inPlace: true } }, 'ABC-71': { mode: 'auto', source: { kind: 'local', dir: root }, at } },
    }),
  });
  const second = await _electron.launch(launchOptions(own));
  try {
    const w = await second.firstWindow();
    await w.setViewportSize({ width: 1280, height: 860 });
    await w.locator('.side').waitFor();
    const snap = async (name) => shots && w.screenshot({ path: join(shots, `${name}.png`) });

    // Home: an issue worked on in the project's folder is one work – its conversation is not a second one
    const done = w.locator('.side .wgroup[data-group="done"] .wk .wt');
    // (until the issues are read the conversation stands there by its own title, "ABC-70: …")
    await done.filter({ hasText: 'ABC-70 Say' }).first().waitFor({ timeout: 20_000 });
    assert.deepEqual((await done.allTextContents()).sort(), ['A question', 'ABC-70 Say the mean']);
    await snap('60-one-work');
    // …which is its row only while it goes on (a fix of a local review, the issue is done): in work, not under Done as well
    const goesOn = (more) => second.evaluate(({ ipcMain, BrowserWindow }, more) => {
      const core = (globalThis.__core ??= ipcMain._invokeHandlers.get('call'));
      ipcMain.removeHandler('call');
      ipcMain.handle('call', async (e, method, params) => {
        const r = await core(e, method, params);
        if (method === 'projects.list') Object.assign(r.value.flatMap((p) => p.sessions).find((x) => x.id === 'says-2'), more);
        return r;
      });
      BrowserWindow.getAllWindows()[0].webContents.send('change', { topic: 'projects' });
    }, more);
    await goesOn({ status: 'running' });
    const working = w.locator('.side .wgroup[data-group="work"] .wk .wt');
    await working.waitFor();
    assert.deepEqual([await working.allTextContents(), await done.allTextContents()], [['ABC-70: Say the mean'], ['A question']]);
    // …and when that failed, the one row says so, and when it was
    await goesOn({ status: 'failed', updatedAt: new Date().toISOString() });
    await working.waitFor({ state: 'detached' });
    assert.deepEqual(await done.allTextContents(), ['ABC-70 Say the mean', 'A question']);
    const row = w.locator('.side .wk', { hasText: 'ABC-70' });
    assert.deepEqual([await row.locator('.wr').textContent(), await row.getByRole('img').getAttribute('aria-label')], ['now', 'failed']);
    await goesOn({});
    await row.getByRole('img', { name: 'done' }).waitFor();
    assert.deepEqual((await done.allTextContents()).sort(), ['A question', 'ABC-70 Say the mean']);

    // the Git panel: the branch its merge request goes into – not the one the branch was made from
    await w.evaluate(() => { location.hash = '#/s/says-1'; });
    await w.locator('aside.details').getByRole('tab', { name: 'Git' }).click();
    const panel = w.locator('aside.details .gitp');
    await panel.locator('[data-goes]', { hasText: '!40' }).waitFor({ timeout: 20_000 });
    assert.equal((await panel.locator('[data-goes]').textContent()).trim(), '!40 into main');
    await snap('60-request-into');

    // its branch menu is in the window as a whole, however long the names are
    await panel.locator('.gbranchbtn').click();
    const menu = w.getByRole('menu', { name: 'Branch' });
    await menu.getByRole('menuitemradio', { name: branch }).waitFor();
    const past = await menu.evaluate((e) => { const r = e.getBoundingClientRect(); return [r.left >= 0, r.right <= window.innerWidth, r.bottom <= window.innerHeight]; });
    assert.deepEqual(past, [true, true, true], 'the menu is inside the window');
    await snap('61-branch-menu');
    await w.keyboard.press('Escape');

    // how long ago something was moves on while the window stays open
    const when = panel.locator('.gcommit', { hasText: 'docs: said now' }).locator('.when');
    assert.match(await when.textContent(), /^just now/);
    await w.evaluate(() => { const now = Date.now; Date.now = () => now() + 360_000; });
    await when.filter({ hasText: /^6 min ago/ }).waitFor();

    // Run's window: the merge request that is open is updated, wherever it goes – no branch of its own is made, and none is
    // opened into the branch chosen (Git: the address of this repository is not the server's, the answer is given here)
    await w.evaluate(() => { location.hash = '#/jira/ABC-71'; });
    await w.locator('aside.details').getByRole('button', { name: 'Run', exact: true }).click();
    const dlg = w.getByRole('dialog', { name: 'Run ABC-71' });
    const updated = '!40 into main is open: the work goes on on its branch and updates it.';
    await dlg.locator('[data-pane="local"]', { hasText: updated }).waitFor({ timeout: 20_000 });
    const says = async (pane) => (await dlg.locator(`[data-pane="${pane}"]`).textContent()).replace(/^.*(?=The work is|Kurultay works)/s, '');
    assert.equal(await says('local'), `The work is done in a work tree of this repository (git worktree) – stats and its branch stay as they are, so you can go on working there. ${updated}`);
    await dlg.locator('[data-place="project"]').click();
    await dlg.locator('[data-mode="manual"]').click();
    assert.equal(await says('local'), `The work is done in stats itself – your IDE sees it as it is done. ${updated}`);
    await snap('62-run-updates');
    await dlg.locator('[data-where="git"]').click();
    await dlg.locator('[data-pane="git"]', { hasText: 'own copy of team/app: a branch of its own from the branch chosen above' }).waitFor({ timeout: 20_000 });
    await second.evaluate(({ ipcMain }) => {
      const core = ipcMain._invokeHandlers.get('call');
      ipcMain.removeHandler('call');
      ipcMain.handle('call', (e, method, params) => (method === 'jira.request' ? { ok: true, value: { mr: { label: '!40', into: 'main', known: false } } } : core(e, method, params)));
    });
    await dlg.locator('[data-mode="auto"]').click();
    await dlg.getByLabel('Branch', { exact: true }).selectOption(branch);
    await dlg.locator('[data-pane="git"]', { hasText: updated }).waitFor();
    assert.equal(await says('git'), `Kurultay works in its own copy of team/app: ${updated}`);
    // (not the one of the issue's work, as last known: Manual starts on its branch, too, and asks)
    await dlg.locator('[data-mode="manual"]').click();
    assert.equal(await says('git'), 'Kurultay works in its own copy of team/app: !40 into main is open: the work starts on its branch, and the first commit asks whether it stays there.');
    await w.keyboard.press('Escape');
    await dlg.waitFor({ state: 'detached' });

    // no skills yet: what Kurultay brings of its own is said here as Review says it
    await w.getByRole('link', { name: 'Skills', exact: true }).click();
    await w.locator('.empty', { hasText: 'No skills yet.' }).waitFor();
    assert.match(await w.locator('.empty', { hasText: 'No skills yet.' }).textContent(), /Kurultay brings only the rules of its reviews \(general, C, C\+\+ and Java\)/);
    await snap('62-no-skills');

    // a suggestion on the merge request: its code is in the language of the file it is on
    await w.evaluate(() => { location.hash = `#/review/${encodeURIComponent('7!40')}`; });
    const block = w.locator('.rvd[data-discussion="k1"] .md .cb');
    await block.waitFor({ timeout: 20_000 });
    assert.equal(await block.locator('.cbh span').first().textContent(), 'Python');
    await snap('63-suggestion');
  } finally {
    await second.close();
    delete MRS[40];
    delete mrTalk[40];
    fake.issues.splice(fake.issues.findIndex((i) => i.key === 'ABC-70'), 2);
  }
});

test('Stop while something does not come back: a Jira that is silent when the app opens, the comments of a review on their way to the server, a git server that is silent, a stopped turn whose folder is still compared (nothing to discard until it is)', async () => {
  const posix = process.platform !== 'win32';
  const slow = posix ? (await import(pathToFileURL(join(repo, 'dist', 'test', 'slow-git.js')).href)).slowGit() : undefined;
  const own = tmp('k-ui-held-home-');
  const root = write(tmp('k-ui-held-'), { 'a.txt': 'a\n', 'b.txt': 'b\n', 'logo.bin': Buffer.from([1, 0, 2, 0]) });
  git(root, 'init', '-q');
  git(root, 'add', '.');
  git(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'one');
  openMr(31, 'feat/two', { 'src/mathutil.js': DONE_CLAMP.replace('Math.min(Math.max', 'Math.max(Math.min') }, 'Clamp, two findings');
  const gate = () => { let free; const p = new Promise((r) => (free = r)); return { p, free }; };
  let closing = Promise.resolve();
  let findings = [[2, 'The name is short.'], [3, 'The limits are swapped.']];
  const turn = gate();
  const logo = gate();
  const waiting = gate();
  let hears;
  const find = (line, comment) => ({ content: '', toolCall: { name: 'review_comment', args: { path: 'src/mathutil.js', line, severity: 'minor', comment } } });
  const does = (r) => {
    if (r.messages[0]?.content !== 'You are the test agent.') return undefined;
    const at = r.messages.map((m) => m.role).lastIndexOf('user');
    const user = String(r.messages[at].content);
    const step = r.messages.slice(at + 1).filter((m) => m.role === 'tool').length;
    hears?.(user.split('\n').at(-1));
    if (/You review a merge request/.test(user)) return asAgent([...findings.map((f) => find(...f)), { content: '', toolCall: { name: 'finish', args: { summary: 'Two things.' } }, after: closing }][step]);
    if (/change b$/.test(user)) return [{ content: '', toolCall: { name: 'write_file', args: { path: 'b.txt', content: 'two\n' } } }][step] ?? { content: 'Done.', after: turn.p };
    if (/change a$/.test(user)) return [{ content: '', toolCall: { name: 'write_file', args: { path: 'a.txt', content: 'one\n' } } }][step] ?? { content: 'Done.' };
    if (/the logo$/.test(user)) return { content: 'The logo is new.', after: logo.p };
    if (/wait here$/.test(user)) return { content: 'Here.', after: waiting.p };
    return { content: 'ok' };
  };
  const server = await startMockServer([{ id: 'one', quality: 'good', tools: true, ctx: 65_536, handler: does }]);
  write(own, {
    'config.json': JSON.stringify({ endpoints: [{ name: 'e', baseUrl: server.url, apiKey: '', models: ['one'] }], jira: { url: fake.url, token: 'pat' }, gitlab: { url: fake.url, token: 'glpat-ui', workDir: join(own, 'work') } }),
    'console.json': JSON.stringify({ recent: [{ path: root, lastUsed: new Date().toISOString() }], history: [] }),
  });
  fake.issues.push({ key: 'ABC-91', fields: { summary: 'Said late', description: 'Something.', status: { name: 'To Do' }, updated: '2026-12-20', project: { key: 'ABC' }, comment: { comments: [] } } });
  const silent = gate();
  serverHeld = (m, u) => (u.startsWith('/rest/') ? silent.p : undefined);
  const second = await _electron.launch(launchOptions(own));
  const hung = gate();
  try {
    const w = await second.firstWindow();
    const wrong = [];
    w.on('pageerror', (e) => wrong.push(e.message));
    await w.setViewportSize({ width: 1280, height: 860 });
    const snap = async (name) => shots && w.screenshot({ path: join(shots, `${name}.png`) });
    const core = async (method, params) => {
      const r = await w.evaluate(([m, p]) => window.kurultay.call(m, p), [method, params]);
      assert.ok(r.ok, `${method}: ${r.error}`);
      return r.value;
    };
    const go = (hash) => w.evaluate((h) => (location.hash = h), hash);
    const until = async (is, what) => { for (let i = 0; i < 600; i++) { if (await is()) return; await w.waitForTimeout(50); } throw new Error(what); };
    // Jira is silent: the window is there all the same, and says that Jira is being asked
    await w.getByLabel('Message').waitFor({ timeout: 4000 });
    await go('#/jira');
    await w.getByText('Jira is being asked for your issues …').waitFor({ timeout: 10_000 });
    assert.equal(await w.getByText('No open issue is assigned to you.').count(), 0);
    await w.locator('.sub', { hasText: 'reading …' }).waitFor();
    await snap('stop-7b-silent-jira');
    silent.free();
    serverHeld = undefined;
    await w.locator('.tr', { hasText: 'Said late' }).waitFor({ timeout: 10_000 });
    await until(async () => { const st = await core('status.get'); return !st.testing && st.models.length === 1 && st.models[0].ok; }, 'the model');

    // the comments of a review are sent, and the server does not answer the second one
    const id = '7!31';
    const here = `#/review/${encodeURIComponent(id)}`;
    await core('reviews.start', { id });
    await until(async () => { const d = await core('reviews.get', { id }); return !d.running && d.review?.status === 'draft'; }, 'the draft');
    await go(here);
    const draft = w.locator('.rvsection[aria-label="Kurultay review"]');
    let asked = 0;
    const first = gate();
    serverHeld = (m, u) => (m === 'POST' && /\/31\/(discussions|notes)$/.test(u) && ++asked === 2 ? first.p : undefined);
    const before = mrPosts.length;
    await draft.getByRole('button', { name: 'Publish 2 comments' }).click();
    const run = w.getByRole('status', { name: 'Review progress' });
    await run.locator('.rvphase', { hasText: /Sending the comments · 1 of 2/ }).waitFor({ timeout: 10_000 });
    await w.locator('.issuehead .pill', { hasText: 'Publishing' }).waitFor();
    await draft.getByRole('heading', { name: 'Being published' }).waitFor();
    assert.equal(await draft.getByRole('button', { name: /^(Publish|Discard|Edit)/ }).count(), 0, 'nothing else to press meanwhile');
    assert.equal(await w.locator('.issuehead, main').getByRole('button', { name: /^Review/ }).count(), 0);
    await snap('stop-8-publishing');
    assert.deepEqual(await run.getByRole('button', { name: 'Stop' }).evaluate((b) => { b.click(); return [b.textContent, b.disabled]; }), ['Stopping …', true]);
    await draft.locator('.rverr', { hasText: 'stopped by you – 1 of 2 comments sent, one may have got there; Publish looks first, and sends the rest' }).waitFor({ timeout: 10_000 });
    assert.equal(await run.count(), 0);
    await snap('stop-9-publish-stopped');
    // it had got there: it is not written again
    first.free();
    await until(() => mrPosts.length === before + 2, 'the second comment');
    serverHeld = undefined;
    await draft.getByRole('button', { name: 'Publish 1 comment' }).click();
    await w.locator('.issuehead .pill', { hasText: 'Reviewed' }).waitFor({ timeout: 10_000 });
    assert.deepEqual(mrPosts.slice(before).map((p) => p.kind), ['line', 'line', 'note']);

    // a review runs and the server is silent: opened now, the screen has the progress and its Stop at once
    const last = gate();
    closing = last.p;
    findings = [[4, 'A test is missing.']];
    await core('reviews.start', { id });
    await until(async () => (await core('reviews.get', { id })).review.findings.length === 1, 'the finding');
    await go('#/home');
    serverHeld = (m, u) => (u.startsWith('/api/v4') ? hung.p : undefined);
    await go(here);
    const stop = run.getByRole('button', { name: 'Stop' });
    await stop.waitFor({ timeout: 2500 });
    await snap('stop-10-silent-server');
    assert.deepEqual(await stop.evaluate((b) => { b.click(); return [b.textContent, b.disabled]; }), ['Stopping …', true]);
    await run.waitFor({ state: 'detached', timeout: 10_000 });
    await draft.locator('.rverr', { hasText: 'stopped' }).waitFor({ timeout: 5000 });
    serverHeld = undefined;
    hung.free();
    last.free();

    // a comment open in its editor: Publish waits for it; sent all the same (from the queue, say), the progress and its
    // Stop are there – and after it the editor is open again, with what was typed
    closing = undefined;
    // (what the review published before the stopped one said is on the merge request: it is not taken a second time)
    findings = [[2, 'The name is short.'], [2, 'The name says nothing.'], [3, 'The two limits are swapped.']];
    await go('#/home');
    await core('reviews.start', { id });
    await until(async () => { const d = await core('reviews.get', { id }); return !d.running && d.review?.status === 'draft' && d.review.findings.length === 2; }, 'the draft');
    await go(here);
    const edited = draft.locator('.rvf').nth(1);
    await edited.getByRole('button', { name: 'Edit' }).click();
    const text = edited.getByLabel('Comment', { exact: true });
    await text.fill('The limits are swapped: min and max.');
    const publish = draft.getByRole('button', { name: 'Publish 2 comments' });
    assert.deepEqual([await publish.isDisabled(), await publish.getAttribute('title')], [true, 'A comment is being edited – save it or cancel first']);
    const sent = gate();
    let posts = 0;
    serverHeld = (m, u) => (m === 'POST' && /\/31\/(discussions|notes)$/.test(u) && ++posts === 2 ? sent.p : undefined);
    const publishing = core('reviews.publish', { id });
    // (the text still has the focus: only the progress is drawn)
    const stopIt = run.getByRole('button', { name: 'Stop' });
    await stopIt.waitFor({ timeout: 5000 });
    assert.equal(await text.inputValue(), 'The limits are swapped: min and max.');
    await snap('stop-10b-publishing-edited');
    await stopIt.click();
    await publishing;
    sent.free();
    await until(() => posts === 2, 'the second comment');
    serverHeld = undefined;
    await run.waitFor({ state: 'detached', timeout: 10_000 });
    await draft.locator('.rverr', { hasText: 'stopped by you' }).waitFor({ timeout: 10_000 });
    const again = draft.locator('.rvf', { has: w.getByLabel('Comment', { exact: true }) });
    assert.equal(await again.getByLabel('Comment', { exact: true }).inputValue(), 'The limits are swapped: min and max.');
    if (slow) {
      // Fix with AI begun meanwhile, for another one's comment, and git hangs: what it does and its Stop are there
      mrTalk[31].push({ id: 'y1', notes: [{ id: 731, body: 'Add a unit test too.', author: 'ayse' }] });
      await core('reviews.get', { id, refresh: true });
      const fix = w.locator('[data-fix-ai]');
      await fix.waitFor({ timeout: 10_000 });
      slow.hold('fetch');
      await fix.click();
      await w.locator('[data-fix-phase]').waitFor({ timeout: 10_000 });
      await snap('stop-10c-fix-beside-an-editor');
      await w.locator('.fixstart').getByRole('button', { name: 'Stop' }).click();
      await w.locator('[data-fix-phase]').waitFor({ state: 'detached', timeout: 10_000 });
      slow.free();
      assert.equal(await again.getByLabel('Comment', { exact: true }).inputValue(), 'The limits are swapped: min and max.');
    }
    await again.getByRole('button', { name: 'Cancel' }).click();
    await draft.getByRole('button', { name: 'Publish 1 comment' }).click();
    await w.locator('.issuehead .pill', { hasText: 'Reviewed' }).waitFor({ timeout: 10_000 });

    if (slow) {
      // a stopped turn whose folder git still compares
      const { id: sid } = await core('sessions.start', { project: root, text: 'change a' });
      await until(async () => { const s = await core('sessions.get', { id: sid }); return !s.running && s.turns[0].result?.files?.length === 1; }, 'the first turn');
      await go(`#/s/${sid}`);
      const main = w.locator('main');
      await main.getByRole('button', { name: 'Discard', exact: true }).first().waitFor({ timeout: 10_000 });
      await core('sessions.send', { id: sid, text: 'change b' });
      await until(() => readFileSync(join(root, 'b.txt'), 'utf8') === 'two\n', 'the file');
      writeFileSync(join(root, 'logo.bin'), Buffer.from([1, 0, 3, 0]));
      slow.hold('write-tree');
      await w.getByRole('status', { name: 'What the agent does now' }).getByRole('button', { name: 'Stop' }).click();
      const bar = main.locator('.result[data-comparing]', { hasText: 'is still being compared, and is shown here when it is known.' });
      await bar.waitFor({ timeout: 15_000 });
      await main.locator('aside [data-comparing]', { hasText: 'what the stopped turn changed is still being compared …' }).waitFor();
      await main.locator('[data-earlier]', { hasText: 'Still in your folder from an earlier turn: 1 file' }).waitFor();
      assert.equal(await main.getByRole('button', { name: 'Discard', exact: true }).count(), 0, 'nothing is discarded meanwhile');
      await snap('stop-11-comparing');
      slow.free();
      await main.locator('[data-unkept]', { hasText: 'Discard cannot put 1 file back (binary, or too large to keep): logo.bin' }).waitFor({ timeout: 20_000 });
      assert.equal(await main.locator('[data-comparing]').count(), 0);
      await snap('stop-12-compared');
      await main.getByRole('button', { name: 'Discard', exact: true }).first().click();
      const dialog = w.getByRole('alertdialog');
      await dialog.getByText('1 file is put back as it was before the task; files the task made are removed. 1 file cannot be put back: what was in it is not kept (binary, or too large).').waitFor();
      await dialog.getByRole('button', { name: 'Discard', exact: true }).click();
      await w.locator('.toast', { hasText: 'Discarded: 1 file put back; 1 file could not be put back (binary, or too large).' }).waitFor({ timeout: 10_000 });
      assert.deepEqual([readFileSync(join(root, 'a.txt'), 'utf8'), readFileSync(join(root, 'b.txt'), 'utf8'), readFileSync(join(root, 'logo.bin'))[2]], ['one\n', 'b\n', 3]);
      await main.locator('.result', { hasText: /^Discarded – 1 file put back as it was before this task; 1 file could not be put back/ }).waitFor();

      // a turn that changed only what cannot be put back is not in the way of the one before it
      const now = async (what) => { const s = await core('sessions.get', { id: sid }); return what(s, s.turns.at(-1)); };
      const heard = [];
      hears = (text) => heard.push(text);
      const asks = async (text) => { await core('sessions.send', { id: sid, text }); await until(() => heard.includes(text), `${text}: the model`); };
      await asks('the logo');
      writeFileSync(join(root, 'logo.bin'), Buffer.from([1, 0, 4, 0]));
      logo.free();
      await until(() => now((s, t) => !s.running && t.result?.files?.length === 1), 'the logo');
      const only = main.locator('.result', { has: w.locator('[data-unkept]', { hasText: 'Discard cannot put it back (binary, or too large to keep): logo.bin' }) });
      await only.waitFor({ timeout: 10_000 });
      assert.equal(await only.getByRole('button', { name: 'Discard', exact: true }).count(), 0);
      assert.equal(await main.locator('aside').getByRole('button', { name: 'Discard', exact: true }).count(), 0, 'what the side lists is of the last one');
      await snap('stop-13-only-unkept');
      await main.locator('.result').getByRole('button', { name: 'Discard', exact: true }).click();
      await dialog.getByRole('button', { name: 'Discard', exact: true }).click();
      await until(() => readFileSync(join(root, 'a.txt'), 'utf8') === 'a\n', 'a.txt put back');

      // written while the agent works, and stopped before it was sent: it stays in the box – on another screen and back, changed, until it is sent
      const box = w.getByLabel('Message');
      const back = async () => { await go('#/home'); await main.locator('.turn').first().waitFor({ state: 'detached' }); await go(`#/s/${sid}`); await main.locator('.turn').first().waitFor(); };
      const holds = (text) => until(async () => (await box.inputValue()) === text, `the box: ${text}`);
      const keeps = (text) => until(async () => (await core('sessions.takeUnsent', { id: sid, all: true })).text === text, `kept: ${text}`);
      await asks('wait here');
      await core('sessions.send', { id: sid, text: 'and then this' });
      await w.getByRole('status', { name: 'What the agent does now' }).getByRole('button', { name: 'Stop' }).click();
      await holds('and then this');
      await back();
      await holds('and then this');
      await box.pressSequentially(', too');
      await keeps('and then this, too');
      await back();
      await holds('and then this, too');
      await until(() => now((s) => !s.running), 'the end of the stopped turn');
      await w.getByRole('button', { name: 'Send' }).click();
      await main.locator('.turn', { hasText: 'and then this, too' }).waitFor({ timeout: 10_000 });
      await until(() => now((s) => !s.running), 'its answer');
      await keeps('');
      await back();
      await w.waitForTimeout(500);
      await holds('');

      // an issue worked on In project, the folder on another branch: git, which brings it back, hangs. Stop, and the
      // message that came back is sent again while that ends: the work that runs then has a Stop of its own
      const dir = join(tmp('k-ui-held-shop-'), 'shop');
      git(tmpdir(), 'clone', '-q', '-b', 'main', pathToFileURL(bare).href, dir);
      fake.issues.push({ key: 'ABC-92', fields: { summary: 'Switched back', description: 'Look at it.', status: { name: 'To Do' }, updated: '2026-12-21', project: { key: 'ABC' }, comment: { comments: [] } } });
      await core('jira.list', { refresh: true });
      await core('jira.run', { key: 'ABC-92', source: { kind: 'local', dir, inPlace: true }, mode: 'manual' });
      let talk;
      const its = async (what) => what(await core('sessions.get', { id: talk }));
      await until(async () => (talk = (await core('jira.issue', { key: 'ABC-92' })).session), 'its conversation');
      await until(() => its((s) => !s.running && s.turns.length === 1), 'the first turn');
      await core('jira.stop', { key: 'ABC-92' });
      await until(async () => (await core('jira.issue', { key: 'ABC-92' })).row.state === 'paused', 'the end of it');
      git(dir, 'checkout', '-q', '-b', 'feature/other');
      await go('#/jira/ABC-92');
      const issueBox = w.locator('.composer textarea');
      await issueBox.waitFor();
      slow.hold('checkout');
      await issueBox.fill('make it blue');
      await issueBox.press('Enter');
      await until(() => slow.waits(), 'git');
      const does = w.getByRole('status', { name: 'What the agent does now' });
      await does.getByRole('button', { name: 'Stop' }).click();
      await until(async () => (await issueBox.inputValue()) === 'make it blue', 'the message comes back');
      assert.equal(await its((s) => s.stopping), true);
      await issueBox.press('Enter');
      await until(() => its((s) => !!s.doing && !s.stopping), 'the next work');
      await does.getByText('Getting your folder ready …').waitFor({ timeout: 3000 });
      assert.equal(await does.getByRole('button', { name: 'Stop' }).isEnabled(), true);
      await snap('stop-17-stopped-and-sent-again');
      await does.getByRole('button', { name: 'Stop' }).click();
      await until(async () => (await issueBox.inputValue()) === 'make it blue', 'the message comes back again');
      slow.free();
      await until(() => its((s) => !s.doing && !s.running), 'the end');
      await issueBox.press('Enter');
      await until(() => its((s) => !s.running && s.turns.length === 2), 'the message');
      assert.equal(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main');
      await core('jira.stop', { key: 'ABC-92' });
    }
    assert.deepEqual(wrong, []);
  } finally {
    serverHeld = undefined;
    silent.free();
    hung.free();
    turn.free();
    logo.free();
    waiting.free();
    slow?.close();
    await second.close().catch(() => undefined);
    await server.close();
    delete MRS[31];
  }
});
