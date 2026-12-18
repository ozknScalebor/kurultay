import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { tmpProject } from '../helpers.js';
import { bare, ctl, fake, issue, localProject, session, settled, svc, until, useJiraKit, view } from '../jira-modes-kit.js';
import { stateDirFor } from '../../src/config.js';

/**
 * Run's window, Local – Open project…: a folder not among the projects yet. Its repository joins the projects (the
 * window's list, Projects); a folder inside a repository stands for the repository; a folder of no repository and
 * Kurultay's own copies (an issue's work tree) are refused. A project deleted from Projects while an issue is worked
 * on in it (In project) keeps the issue's conversation and what Kurultay keeps about the folder.
 */

useJiraKit();

type Place = { projects: Array<{ path: string; name: string; git: boolean; branch?: string; remote?: string }> };
type Projects = Array<{ path: string; sessions: Array<{ id: string; issue?: string }> }>;
const write = (path: string, content: string) => ({ content: '', toolCall: { name: 'write_file', args: { path, content } } });
const turnDone = (sid: string) => until(async () => {
  const x = await session(sid);
  return !x.running && x.turns.length >= 1 && x.turns[0].result ? x : undefined;
}, 60_000, 'the first turn');

describe('Jira: Run\'s window – Open project… (Local)', () => {
  it('a folder not among the projects: its repository joins them (the window\'s list, Projects) – once; a folder in it stands for it; no repository, no folder and an issue\'s work tree are refused', async () => {
    fake.issues.push(issue('ABC-70', 'Add a bell', 'Write src/bell.js.'));
    const local = localProject(bare);
    const sub = join(local, 'src', 'deep');
    mkdirSync(sub, { recursive: true });
    const before = (await svc.call('jira.place', { key: 'ABC-70' })) as Place;
    assert.equal(before.projects.some((p) => p.path === local), false, 'not among the projects yet');
    // a folder inside the repository: the repository is the project
    const opened = (await svc.call('jira.openLocal', { path: sub })) as Place['projects'][number];
    assert.deepEqual([opened.path, opened.git, opened.branch, opened.remote !== undefined], [local, true, 'dev', true]);
    const after = (await svc.call('jira.place', { key: 'ABC-70' })) as Place;
    assert.deepEqual(after.projects.filter((p) => p.path === local).map((p) => [p.git, p.branch]), [[true, 'dev']], 'in the window\'s list');
    assert.ok(((await svc.call('projects.list')) as Projects).some((p) => p.path === local), 'and in Projects');
    // opened again (the repository itself): still once
    await svc.call('jira.openLocal', { path: local });
    assert.equal(((await svc.call('projects.list')) as Projects).filter((p) => p.path === local).length, 1);
    // refused: no repository, no folder, nothing chosen
    const plain = tmpProject({ 'a.txt': 'x' }, { prefix: 'k-plain-' });
    await assert.rejects(() => svc.call('jira.openLocal', { path: plain }), /is not in a git repository – Local works on a branch of its own/);
    assert.equal(((await svc.call('projects.list')) as Projects).some((p) => p.path === plain), false, 'a refused folder does not join');
    await assert.rejects(() => svc.call('jira.openLocal', { path: join(plain, 'no-such') }), /not a folder/);
    await assert.rejects(() => svc.call('jira.openLocal', { path: '' }), /which folder\?/);
    // the issue's work tree (Local, Work tree): Kurultay's own copy – never a project
    ctl.script = (user, step) => (/ABC-70: Add a bell/.test(user) ? (step === 0 ? write('src/bell.js', 'export const bell = 1;\n') : { content: 'Written.' }) : undefined);
    await svc.call('jira.run', { key: 'ABC-70', source: { kind: 'local', dir: local }, mode: 'manual' });
    const sid = await until(async () => (await view('ABC-70')).session, 60_000, 'the conversation');
    await turnDone(sid);
    const tree = (await session(sid)).project;
    assert.notEqual(tree, local);
    await assert.rejects(() => svc.call('jira.openLocal', { path: tree }), /is Kurultay's own copy \(an issue's work tree or clone\)/);
    await assert.rejects(() => svc.call('jira.openLocal', { path: join(tree, 'src') }), /is Kurultay's own copy/);
    const listed = (await svc.call('projects.list')) as Projects;
    assert.equal(listed.some((p) => p.path === tree), false, 'the work tree is not among the projects');
    await svc.call('jira.stop', { key: 'ABC-70' });
    await settled('ABC-70');
  });

  it('deleting a project an issue is worked on in (In project): the issue\'s conversation and Kurultay\'s records of the folder stay, its other sessions go', async () => {
    fake.issues.push(issue('ABC-71', 'Add a horn', 'Write src/horn.js.'));
    const local = localProject(bare);
    await svc.call('jira.openLocal', { path: local });
    ctl.script = (user, step) => (/ABC-71: Add a horn/.test(user) ? (step === 0 ? write('src/horn.js', 'export const horn = 1;\n') : { content: 'Written.' }) : undefined);
    await svc.call('jira.run', { key: 'ABC-71', source: { kind: 'local', dir: local, inPlace: true }, mode: 'manual' });
    const sid = await until(async () => (await view('ABC-71')).session, 60_000, 'the conversation');
    await turnDone(sid);
    await svc.call('jira.stop', { key: 'ABC-71' });
    await settled('ABC-71');
    // a session of the project's own
    const { id: own } = (await svc.call('sessions.start', { project: local, text: 'Say hello' })) as { id: string };
    await until(async () => (!(await session(own)).running ? true : undefined), 60_000, 'the session');
    const listed = ((await svc.call('projects.list')) as Projects).find((p) => p.path === local)!;
    assert.deepEqual(listed.sessions.filter((x) => x.issue).map((x) => [x.id, x.issue]), [[sid, 'ABC-71']], 'the issue\'s conversation is marked as the issue\'s');
    const state = stateDirFor(local);
    assert.ok(existsSync(state));
    const r = (await svc.call('projects.remove', { path: local })) as { ok: boolean; sessions: number; kept?: string[] };
    assert.deepEqual([r.ok, r.sessions, r.kept], [true, 1, ['ABC-71']]);
    assert.equal(((await svc.call('projects.list')) as Projects).some((p) => p.path === local), false, 'it left the projects');
    await assert.rejects(() => session(own), /no such session|not found/i);
    assert.equal((await session(sid)).turns.length >= 1, true, 'the issue\'s conversation stays');
    assert.ok(existsSync(state), 'Kurultay\'s records of the folder stay with it');
    assert.equal((await view('ABC-71')).session, sid, 'the issue reaches its conversation');
    assert.ok(existsSync(join(local, 'src', 'horn.js')), 'the folder is not touched');
  });
});
