import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { projectSlug } from '../../src/config.js';
import type { DesktopService } from '../../src/desktop/service.js';
import { desktopAgentKit, git, say, until, write, type DesktopAgentKit, type Session } from '../desktop-agent.js';

/**
 * Nothing of Kurultay is written into a project the user opens: the record of the folder before a
 * turn, the turn's diff and checkpoint, a skill written for the project and Discard all keep their
 * files in Kurultay's own folder (~/.kurultay/projects/<project>); the bundled agent keeps its own in
 * ~/.kurultay/agents. git sees the task's changes and nothing else. A project of an earlier version
 * (with a .kurultay folder) goes on with its skills and rules from the new place.
 */

/** every file of a folder but git's own */
const tree = (dir: string, at = ''): string[] =>
  readdirSync(join(dir, at), { withFileTypes: true }).flatMap((e) => (e.name === '.git' && !at ? [] : e.isDirectory() ? tree(dir, join(at, e.name)) : [join(at, e.name).split(sep).join('/')])).sort();

describe('desktop: nothing of Kurultay in the project folder', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  before(async () => {
    kit = await desktopAgentKit('k-desktop-nofolder');
    svc = kit.service();
  });
  after(async () => kit?.close());
  const ended = (id: string) => until(async () => {
    const s = await kit.session(svc, id);
    return s.running ? undefined : s;
  }, 120_000, 'the end of the turn');
  const start = async (root: string, text: string) => ((await svc.call('sessions.start', { project: root, text, mode: 'task' })) as { id: string }).id;
  const stateOf = (root: string) => join(kit.home, 'projects', projectSlug(root));
  const firstMessage = () => String(kit.turns.at(-1)!.messages.find((m) => m.role === 'user')?.content ?? '');

  it('a task and Discard: the project has the task\'s changes only, git has nothing to ignore', async () => {
    const root = kit.project({ 'a.txt': 'one\n' });
    const exclude = existsSync(join(root, '.git', 'info', 'exclude')) ? readFileSync(join(root, '.git', 'info', 'exclude'), 'utf8') : '';
    kit.script = ({ step }) => [write('a.txt', 'ONE\n')][step];
    const id = await start(root, 'Change a.txt');
    const done = await ended(id);
    assert.equal(done.status, 'done');
    assert.deepEqual(tree(root), ['a.txt']);
    assert.equal(git(root, 'status', '--porcelain', '--ignored').trim(), 'M a.txt');
    assert.equal(existsSync(join(root, '.git', 'info', 'exclude')) ? readFileSync(join(root, '.git', 'info', 'exclude'), 'utf8') : '', exclude, 'git\'s exclude file is not touched');
    // Kurultay's own folder for the project: the record of the folder, the turn's checkpoint and diff
    const state = stateOf(root);
    const files = tree(state);
    assert.ok(files.some((f) => /^sessions\/desktop-[^/]+\/checkpoint\.json$/.test(f)), files.join(' '));
    assert.ok(files.some((f) => f.startsWith('snapshot.git/')), files.join(' '));
    assert.equal(done.turns[0].work?.startsWith(state), true);
    // the agent's own files (its settings, its sessions) are in Kurultay's folder of the project, per agent
    assert.ok(files.some((f) => f.startsWith('agents/opencode/test-agent/sessions/')), files.join(' '));
    assert.ok(!existsSync(join(kit.home, 'agents', 'opencode')), 'not one folder for every project');
    const d = (await svc.call('sessions.discard', { id })) as { ok: boolean; restored: string[] };
    assert.deepEqual([d.ok, d.restored], [true, ['a.txt']]);
    assert.equal(git(root, 'status', '--porcelain', '--ignored').trim(), '');
    assert.deepEqual(tree(root), ['a.txt']);
  });

  it('a skill written for the project is kept in Kurultay\'s folder and given to the agent; the project is not listed twice', async () => {
    const root = kit.project({ 'a.txt': 'one\n' });
    await svc.call('projects.add', { path: root });
    await svc.call('skills.save', { target: root, name: 'house-rules', body: '---\nname: house-rules\ndescription: The rules of this house\n---\nHOUSE-RULE-4711: write numbers in capitals.\n', enabled: true, always: true, keywords: [] });
    await svc.call('skills.save', { target: root, name: 'release-notes', body: '---\nname: release-notes\ndescription: How release notes are written here\n---\nRELEASE-NOTES-BODY\n', enabled: true, always: false, keywords: [] });
    assert.deepEqual(tree(root), ['a.txt'], 'the skill is not in the project');
    assert.ok(existsSync(join(stateOf(root), 'skills', 'house-rules', 'SKILL.md')));
    const all = (await svc.call('skills.all')) as { targets: Array<{ id: string; name: string; kind: string }>; skills: Array<{ name: string; target: string }> };
    assert.deepEqual(all.targets.filter((t) => t.kind !== 'global' && t.kind !== 'local'), [], 'the state folders under ~/.kurultay/projects are not projects of their own');
    assert.equal(all.targets.filter((t) => t.id === root).length, 1);
    kit.script = () => say('OK');
    const id = await start(root, 'Say the numbers');
    await ended(id);
    const told = firstMessage();
    assert.match(told, /^\[Kurultay\] Instructions for this project – the user wrote them in Kurultay/);
    assert.match(told, /## Skill: house-rules\nHOUSE-RULE-4711/, 'an "always" skill in full');
    assert.match(told, /- release-notes: How release notes are written here \(.*release-notes[\\/]SKILL\.md\)/, 'the others by name, with the file');
    assert.ok(!told.includes('RELEASE-NOTES-BODY'));
    assert.match(told, /Say the numbers$/);
    // imported skills (global and for the project) and the skills the repository carries reach a new session too
    const from = kit.project({ 'imp-global/SKILL.md': '---\nname: imp-global\ndescription: Imported for every project\nalways: true\n---\nIMPORTED-GLOBAL-BODY\n', 'imp-project/SKILL.md': '---\nname: imp-project\ndescription: Imported for this project\n---\nIMPORTED-PROJECT-BODY\n' });
    assert.deepEqual(await svc.call('skills.import', { scope: 'global', project: '', folder: join(from, 'imp-global') }), { imported: ['imp-global'] });
    assert.deepEqual(await svc.call('skills.import', { scope: 'project', project: root, folder: join(from, 'imp-project') }), { imported: ['imp-project'] });
    mkdirSync(join(root, '.agents', 'skills', 'repo-carried'), { recursive: true });
    writeFileSync(join(root, '.agents', 'skills', 'repo-carried', 'SKILL.md'), '---\nname: repo-carried\ndescription: Comes with the repository\n---\nREPO-BODY\n');
    const id2 = await start(root, 'Once more');
    await ended(id2);
    const told2 = firstMessage();
    assert.match(told2, /## Skill: imp-global\nIMPORTED-GLOBAL-BODY/);
    assert.match(told2, /- imp-project: Imported for this project \(/);
    assert.match(told2, /- repo-carried: Comes with the repository \(.*\.agents[\\/]skills[\\/]repo-carried[\\/]SKILL\.md\)/);
    rmSync(join(root, '.agents'), { recursive: true, force: true });
    rmSync(join(kit.home, 'skills', 'imp-global'), { recursive: true, force: true });
    // the next message of the same session does not repeat them: the agent has them
    await svc.call('sessions.send', { id, text: 'Again' });
    await until(async () => ((await kit.session(svc, id)).running ? undefined : true), 60_000, 'the second turn');
    assert.equal(kit.turns.at(-1)!.messages.filter((m) => String(m.content ?? '').includes('HOUSE-RULE-4711')).length, 1);
    assert.deepEqual(tree(root), ['a.txt']);
  });

  it('a project of an earlier version: its .kurultay folder moves on the first use – skills and rules go on working', async () => {
    const root = kit.project({
      'a.txt': 'one\n',
      '.gitignore': '.kurultay/\n',
      '.kurultay/skills/old-rules/SKILL.md': '---\nname: old-rules\ndescription: Rules of the old folder\nalways: true\n---\nOLD-RULE-0815: keep it short.\n',
      '.kurultay/rules/general.md': '# General\nGENERAL-RULE-2222\n',
    });
    kit.script = ({ step }) => [write('a.txt', 'ONE\n')][step];
    const done = await ended(await start(root, 'Change a.txt'));
    assert.equal(done.status, 'done');
    assert.deepEqual(tree(root), ['.gitignore', 'a.txt'], 'the old folder left the project');
    const state = stateOf(root);
    for (const f of ['skills/old-rules/SKILL.md', 'rules/general.md']) assert.ok(existsSync(join(state, f)), f);
    assert.match(firstMessage(), /OLD-RULE-0815/);
    assert.match(firstMessage(), /## Rule: general\n# General\nGENERAL-RULE-2222/);
    assert.equal(git(root, 'status', '--porcelain').trim(), 'M a.txt');
  });

  it('a session of an earlier version still shows its changes: the files it names in the old folder are found in the new place', async () => {
    const root = kit.project({ 'a.txt': 'one\n', '.kurultay/sessions/desktop-old-1/changes.diff': '--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-zero\n+one\n', '.kurultay/sessions/desktop-old-1/checkpoint.json': '{"files":[]}' });
    const old = join(root, '.kurultay', 'sessions', 'desktop-old-1');
    mkdirSync(join(kit.home, 'sessions'), { recursive: true });
    const stored = { id: 'old-session', project: root, title: 'An old session', status: 'done', createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z', turns: [{ id: 'old-1', n: 1, text: 'Change a.txt', mode: 'task', at: '2026-12-01T10:00:00.000Z', work: old, result: { status: 'completed', files: [{ path: 'a.txt', added: 1, removed: 1 }], applied: true, diffPath: join(old, 'changes.diff') } }] };
    writeFileSync(join(kit.home, 'sessions', 'old-session.json'), JSON.stringify(stored));
    const again = kit.service();
    const s = (await again.call('sessions.get', { id: 'old-session' })) as Session;
    const state = stateOf(root);
    assert.equal(s.turns[0].work, join(state, 'sessions', 'desktop-old-1'));
    assert.equal(s.turns[0].result?.diffPath, join(state, 'sessions', 'desktop-old-1', 'changes.diff'));
    assert.match(((await again.call('sessions.diff', { id: 'old-session' })) as { diff: string }).diff, /-zero\n\+one/);
    assert.deepEqual(tree(root), ['a.txt'], 'the old folder left the project');
  });

  it('removing a project from Kurultay removes what Kurultay kept about it, and nothing of the project', async () => {
    const root = kit.project({ 'a.txt': 'one\n' });
    kit.script = ({ step }) => [write('a.txt', 'ONE\n')][step];
    await ended(await start(root, 'Change a.txt'));
    const state = stateOf(root);
    assert.ok(existsSync(join(state, 'sessions')));
    await svc.call('projects.remove', { path: root });
    assert.ok(!existsSync(state), 'the state folder is gone');
    assert.deepEqual(tree(root), ['a.txt']);
    assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'ONE\n', 'the project keeps its files as they are');
  });
});
