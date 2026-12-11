import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { projectSlug } from '../../src/config.js';
import { DesktopService, type SessionData } from '../../src/desktop/service.js';
import { startMockServer, type MockReply, type MockRequest, type MockServerHandle } from '../../src/mock/server.js';
import { isAgent, lastUser, tmpProject, toolResults } from '../helpers.js';

/**
 * Nothing of Kurultay is written into a project the user opens: a task, its long tool output,
 * the analysis, a skill written for the project and Discard all keep their files in Kurultay's
 * own folder (~/.kurultay/projects/<project>). git sees the task's changes and nothing else – no
 * .gitignore line and no entry in .git/info/exclude is needed. A project of an earlier version
 * (with a .kurultay folder) goes on with its skills and sessions from the new place.
 */

const home = tmpProject({}, { prefix: 'k-desktop-nofolder-home-' });
process.env.KURULTAY_HOME = home;

type Session = SessionData & { running: boolean };
type Agent = (step: number, q: MockRequest, last: string) => MockReply | undefined;

async function until<T>(fn: () => T | Promise<T>, ms: number, what: string): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}
const call = (name: string, args: Record<string, unknown>): MockReply => ({ toolCall: { name, args } });
const git = (root: string, ...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
/** every file of a folder but git's own */
const tree = (dir: string, at = ''): string[] =>
  readdirSync(join(dir, at), { withFileTypes: true }).flatMap((e) => (e.name === '.git' && !at ? [] : e.isDirectory() ? tree(dir, join(at, e.name)) : [join(at, e.name).split(sep).join('/')])).sort();

describe('desktop: nothing of Kurultay in the project folder', () => {
  let mock: MockServerHandle;
  let svc: DesktopService;
  let agent: Agent = () => undefined;
  const prompts: string[] = [];
  const results: string[] = [];

  before(async () => {
    mock = await startMockServer([
      {
        id: 'm1',
        quality: 'good',
        tools: true,
        ctx: 65_536,
        handler: (q) => {
          if (isAgent(q.messages)) {
            const step = toolResults(q.messages);
            if (step === 0) prompts.push(q.messages.map((m) => m.content ?? '').join('\n'));
            const last = [...q.messages].reverse().find((m) => m.role === 'tool' || (m.role === 'user' && (m.content ?? '').startsWith('<tool_result')))?.content ?? '';
            if (step > 0) results.push(last);
            return agent(step, q, last) ?? call('finish', { summary: 'The work is done.' });
          }
          if (/You are the planner of a team/.test(lastUser(q.messages))) return { content: JSON.stringify({ subtasks: [{ id: 'T1', title: 'the work', description: 'do it' }] }) };
          return undefined;
        },
      },
    ]);
    // the models for every project: in the home, as on a user's machine (the projects carry no configuration)
    writeFileSync(join(home, 'config.json'), JSON.stringify({ baseUrl: mock.url, endpointName: 'e', models: ['m1'], skills: { includeUser: false }, tools: { maxToolOutputChars: 600, toolOutputPreviewChars: 400 } }));
    svc = new DesktopService({ heartbeatMs: 20, quietMs: 30 });
  });
  after(async () => {
    await svc?.dispose();
    await mock?.close();
  });

  const project = (files: Record<string, string>) => {
    const root = tmpProject(files, { prefix: 'k-desktop-nofolder-' });
    git(root, 'init', '-q');
    git(root, 'config', 'core.autocrlf', 'false');
    git(root, 'add', '-A');
    git(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
    return root;
  };
  const session = (id: string) => svc.call('sessions.get', { id }) as Promise<Session>;
  const ended = (id: string) => until(async () => ((await session(id)).running ? undefined : session(id)), 120_000, 'the end of the turn');
  const start = async (root: string, text: string) => ((await svc.call('sessions.start', { project: root, text, mode: 'task' })) as { id: string }).id;
  const stateOf = (root: string) => join(home, 'projects', projectSlug(root));

  it('a task, its long output and Discard: the project has the task\'s changes only, git has nothing to ignore', async () => {
    const root = project({ 'a.txt': 'one\n', 'big.txt': `${Array.from({ length: 400 }, (_, i) => `row ${i} of the big file`).join('\n')}\n` });
    const exclude = existsSync(join(root, '.git', 'info', 'exclude')) ? readFileSync(join(root, '.git', 'info', 'exclude'), 'utf8') : '';
    let saved = '';
    agent = (step, _q, last) => {
      if (step === 0) return call('run_command', { command: process.platform === 'win32' ? 'type big.txt' : 'cat big.txt' });
      if (step === 1) {
        // the long output went to a file the agent can read by the name it was given
        saved = /saved in (\S+\.txt)/.exec(last)?.[1] ?? '';
        return call('read_file', { path: saved, start_line: 390, end_line: 392 });
      }
      if (step === 2) return call('edit_file', { path: 'a.txt', old_text: 'one', new_text: 'ONE' });
      return undefined;
    };
    results.length = 0;
    const id = await start(root, 'Change a.txt');
    const done = await ended(id);
    assert.equal(done.status, 'done');
    assert.match(saved, /^\.kurultay\/tool-output\/[\w.-]+\.txt$/, `the name of the saved output: ${saved}`);
    assert.match(results[1] ?? '', /row 38\d of the big file/, 'the saved output was read');
    // the project: its own files and the task's change
    assert.deepEqual(tree(root), ['a.txt', 'big.txt']);
    assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'ONE\n');
    assert.equal(git(root, 'status', '--porcelain', '--ignored').trim(), 'M a.txt');
    assert.equal(existsSync(join(root, '.git', 'info', 'exclude')) ? readFileSync(join(root, '.git', 'info', 'exclude'), 'utf8') : '', exclude, 'git\'s exclude file is not touched');
    assert.ok(!existsSync(join(root, '.gitignore')));
    // Kurultay's own folder for the project: says whose it is, holds the run and the saved output
    const state = stateOf(root);
    assert.deepEqual(JSON.parse(readFileSync(join(state, 'project.json'), 'utf8')), { root });
    const files = tree(state);
    assert.ok(files.some((f) => /^sessions\/desktop-[^/]+\/checkpoint\.json$/.test(f)), files.join(' '));
    assert.ok(files.some((f) => f.startsWith('tool-output/')), files.join(' '));
    assert.equal(done.turns[0].work && done.turns[0].work.startsWith(state), true, 'the turn\'s folder is in the state folder');
    // Discard works from there
    const d = (await svc.call('sessions.discard', { id })) as { ok: boolean; restored: string[] };
    assert.deepEqual([d.ok, d.restored], [true, ['a.txt']]);
    assert.equal(git(root, 'status', '--porcelain', '--ignored').trim(), '');
    assert.deepEqual(tree(root), ['a.txt', 'big.txt']);
  });

  it('a skill written for the project is kept in Kurultay\'s folder, used by the next task, and the project is not listed twice', async () => {
    const root = project({ 'a.txt': 'one\n' });
    await svc.call('projects.add', { path: root });
    await svc.call('skills.save', { target: root, name: 'house-rules', body: '---\nname: house-rules\ndescription: The rules of this house\n---\nHOUSE-RULE-4711: write numbers in capitals.\n', enabled: true, always: true, keywords: [] });
    assert.deepEqual(tree(root), ['a.txt'], 'the skill is not in the project');
    assert.ok(existsSync(join(stateOf(root), 'skills', 'house-rules', 'SKILL.md')));
    const all = (await svc.call('skills.all')) as { targets: Array<{ id: string; name: string; kind: string }>; skills: Array<{ name: string; target: string }> };
    assert.deepEqual(all.targets.filter((t) => t.kind !== 'global' && t.kind !== 'local'), [], 'the state folders under ~/.kurultay/projects are not projects of their own');
    assert.equal(all.targets.filter((t) => t.id === root).length, 1);
    assert.ok(readdirSync(join(home, 'projects')).length >= 2, 'there are state folders that could have been listed');
    assert.deepEqual(all.skills.filter((k) => k.name === 'house-rules').map((k) => k.target), [root]);
    agent = () => undefined;
    prompts.length = 0;
    await ended(await start(root, 'Say the numbers'));
    assert.match(prompts[0] ?? '', /HOUSE-RULE-4711/, 'the agent was given the project\'s skill');
    assert.deepEqual(tree(root), ['a.txt']);
  });

  it('a project of an earlier version: its .kurultay folder moves on the first use – skills, rules and settings go on working', async () => {
    const root = project({
      'a.txt': 'one\n',
      '.gitignore': '.kurultay/\n',
      '.kurultay/skills/old-rules/SKILL.md': '---\nname: old-rules\ndescription: Rules of the old folder\nalways: true\n---\nOLD-RULE-0815: keep it short.\n',
      '.kurultay/rules/general.md': '# General\nGENERAL-RULE-2222\n',
      '.kurultay/config.json': JSON.stringify({ verify: { test: 'node -e "process.exit(0)"' } }),
      '.kurultay/ARCHITECTURE.md': '# Architecture\nOLD-ARCHITECTURE-NOTE\n',
    });
    agent = (step) => (step === 0 ? call('edit_file', { path: 'a.txt', old_text: 'one', new_text: 'ONE' }) : undefined);
    prompts.length = 0;
    const done = await ended(await start(root, 'Change a.txt'));
    assert.equal(done.status, 'done');
    assert.deepEqual(tree(root), ['.gitignore', 'a.txt'], 'the old folder left the project');
    const state = stateOf(root);
    for (const f of ['skills/old-rules/SKILL.md', 'rules/general.md', 'config.json']) assert.ok(existsSync(join(state, f)), f);
    assert.match(prompts[0] ?? '', /OLD-RULE-0815/);
    assert.match(prompts[0] ?? '', /GENERAL-RULE-2222/);
    // the project's own settings (its test command) were used for this very run
    assert.equal(done.turns[0].result?.verify, 'passed');
    assert.equal(git(root, 'status', '--porcelain').trim(), 'M a.txt');
  });

  it('a session of an earlier version still shows its changes: the files it names in the old folder are found in the new place', async () => {
    const root = project({ 'a.txt': 'one\n', '.kurultay/sessions/desktop-old-1/changes.diff': '--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-zero\n+one\n', '.kurultay/sessions/desktop-old-1/checkpoint.json': '{"files":[]}' });
    const old = join(root, '.kurultay', 'sessions', 'desktop-old-1');
    mkdirSync(join(home, 'sessions'), { recursive: true });
    const stored = { id: 'old-session', project: root, title: 'An old session', status: 'done', createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z', turns: [{ id: 'old-1', n: 1, text: 'Change a.txt', mode: 'task', at: '2026-12-01T10:00:00.000Z', work: old, result: { status: 'completed', files: [{ path: 'a.txt', added: 1, removed: 1 }], applied: true, diffPath: join(old, 'changes.diff') } }] };
    writeFileSync(join(home, 'sessions', 'old-session.json'), JSON.stringify(stored));
    // the app starts again and reads its sessions
    const again = new DesktopService({ heartbeatMs: 20, quietMs: 30 });
    try {
      const s = (await again.call('sessions.get', { id: 'old-session' })) as Session;
      const state = stateOf(root);
      assert.equal(s.turns[0].work, join(state, 'sessions', 'desktop-old-1'));
      assert.equal(s.turns[0].result?.diffPath, join(state, 'sessions', 'desktop-old-1', 'changes.diff'));
      assert.match(((await again.call('sessions.diff', { id: 'old-session' })) as { diff: string }).diff, /-zero\n\+one/);
      assert.deepEqual(tree(root), ['a.txt'], 'the old folder left the project');
    } finally {
      await again.dispose();
    }
  });

  it('removing a project from Kurultay removes what Kurultay kept about it, and nothing of the project', async () => {
    const root = project({ 'a.txt': 'one\n' });
    agent = (step) => (step === 0 ? call('edit_file', { path: 'a.txt', old_text: 'one', new_text: 'ONE' }) : undefined);
    await ended(await start(root, 'Change a.txt'));
    const state = stateOf(root);
    assert.ok(existsSync(join(state, 'sessions')));
    await svc.call('projects.remove', { path: root });
    assert.ok(!existsSync(state), 'the state folder is gone');
    assert.deepEqual(tree(root), ['a.txt']);
    assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'ONE\n', 'the project keeps its files as they are');
    assert.ok(existsSync(join(home, 'projects')), 'the folders of the other projects stay');
  });
});
