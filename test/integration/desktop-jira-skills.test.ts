import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { before, describe, it } from 'node:test';
import { stateDirFor } from '../../src/config.js';
import { copySharedState, projectFolder } from '../../src/integrations/jira-worker.js';
import { bare, ctl, fake, home, issue, lines, localProject, prompts, repoUrl, session, settled, svc, until, useJiraKit, view } from '../jira-modes-kit.js';
import { conversationOf, fromServer, say, turnsDone, write } from '../jira/jira-scenario-kit.js';
import { tmpProject } from '../helpers.js';

/**
 * The skills of a Jira issue's work: every skill of its project (and of every project) reaches the agent, in Auto and
 * in Manual – the ones of the steps in full, the ones the issue or a note asks for (its words, $name) in full with it,
 * the others by name – as they are on the Skills screen now; and the + of a note lists them.
 */

type Listed = { skills: Array<{ name: string; tag: string; target: string; targetName: string }> };

function skill(dir: string, name: string, front: string, body: string): void {
  mkdirSync(join(dir, name), { recursive: true });
  writeFileSync(join(dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: about ${name}\n${front}---\n${body}\n`);
}

// the user's own skill folders (~/.claude/skills …) of the test
process.env.HOME = process.env.USERPROFILE = tmpProject({}, { prefix: 'k-jira-user-' });

useJiraKit();

describe('Jira work: the skills of its project', () => {
  let own: string;
  before(() => {
    own = join(projectFolder(repoUrl(), home), 'skills');
    skill(own, 'unit-checks', 'tag: testing\n', 'TESTING-BODY');
    skill(own, 'db-rules', 'keywords: [database]\n', 'DB-BODY');
    skill(own, 'zz-extra', '', 'EXTRA-BODY');
    skill(own, 'zz-old', 'tag: coding\n', 'OLD-BODY');
    skill(own, 'zz-off', 'enabled: false\n', 'OFF-BODY');
    skill(join(home, 'skills'), 'everywhere', 'tag: coding\n', 'GLOBAL-BODY');
  });

  it('Auto: the steps\' skills and the ones the issue and its note ask for in full, the others by name; one written while it works is given with the note that names it; the turns say which', async () => {
    fake.issues.push(issue('ABC-60', 'Read the flag', 'Read the flag from the database.'));
    await svc.call('jira.list', { refresh: true });
    let open!: () => void;
    const held = new Promise<void>((r) => (open = r));
    ctl.script = (user, step) => {
      if (/ABC-60: Read the flag/.test(user)) return step === 0 ? { ...write('flag.txt', 'on\n'), after: held } : say('flag.txt is written.');
      if (/Use \$zz-late/.test(user)) return step === 0 ? write('late.txt', 'late\n') : say('late.txt too.');
      return undefined;
    };
    const mark = prompts.length;
    // the name of a file with a note asks for no skill (its words are not the person's)
    skill(own, 'zz-cards', 'keywords: [invoice]\n', 'CARDS-BODY');
    const plan = (await svc.call('files.add', { name: 'invoice cards.md', data: Buffer.from('the plan') })) as { mark: string };
    await svc.call('jira.run', { key: 'ABC-60', source: fromServer(repoUrl(), 'main'), mode: 'auto', note: `Follow $zz-extra ${plan.mark}` });
    const task = await until(() => prompts.slice(mark).find((p) => /ABC-60/.test(p)), 60_000, 'the task');
    for (const b of ['TESTING-BODY', 'OLD-BODY', 'GLOBAL-BODY', 'DB-BODY', 'EXTRA-BODY']) assert.equal(task.split(b).length, 2, `${b} once, in full`);
    assert.ok(task.includes('invoice cards.md') && !task.includes('CARDS-BODY'), task);
    assert.ok(!task.includes('OFF-BODY') && !task.includes('zz-off'), 'one switched off is not given');
    // written on the Skills screen while the agent works, and named in a note
    skill(own, 'zz-late', '', 'LATE-BODY');
    await svc.call('goals.add', { key: 'ABC-60', text: 'Use $zz-late and $zz-extra' });
    open();
    await settled('ABC-60');
    const v = await view('ABC-60');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    const note = prompts.slice(mark).find((p) => /Use \$zz-late/.test(p))!;
    assert.match(note, /## Skill: zz-late\nLATE-BODY/);
    assert.match(note, /Follow the skill zz-extra given earlier in this conversation/);
    assert.ok(!note.includes('EXTRA-BODY'), 'one it has is not given again');
    const turns = (await session(v.session!)).turns;
    assert.deepEqual([...turns[0].result!.skills!].sort(), ['db-rules', 'everywhere', 'unit-checks', 'zz-extra', 'zz-old']);
    assert.deepEqual([...turns[1].result!.skills!].sort(), ['zz-extra', 'zz-late']);
    assert.ok(lines(v.log).some((l) => /skills for this message: .*db-rules \(its words\)/.test(l)), lines(v.log).join('\n'));
    for (const s of ['zz-late', 'zz-cards']) rmSync(join(own, s), { recursive: true });
  });

  it('Manual: the same skills from the first message on; one written, changed or deleted meanwhile counts from the next message; a new one is written into the project\'s skills, not the work tree', async () => {
    fake.issues.push(issue('ABC-61', 'Store the flag', 'Store the flag in the database.'));
    await svc.call('jira.list', { refresh: true });
    ctl.script = () => undefined;
    const mark = prompts.length;
    await svc.call('jira.run', { key: 'ABC-61', source: fromServer(repoUrl(), 'main'), mode: 'manual' });
    const sid = await conversationOf('ABC-61');
    const one = await turnsDone(sid, 1);
    const task = prompts.slice(mark).find((p) => /ABC-61/.test(p))!;
    for (const b of ['TESTING-BODY', 'OLD-BODY', 'GLOBAL-BODY', 'DB-BODY']) assert.ok(task.includes(b), `${b} in full`);
    assert.match(task, /- zz-extra: about zz-extra/);
    assert.ok(task.includes(`The skills of this project are in ${own};`), 'where a new skill goes');
    // the Skills screen, meanwhile: one deleted, one new – and the agent writes one in its own place of the work tree
    rmSync(join(own, 'zz-old'), { recursive: true });
    skill(own, 'zz-new', 'tag: build\n', 'NEW-BODY');
    ctl.script = (user, step) => (/Go on please/.test(user) && step === 0 ? write('.opencode/skills/zz-made/SKILL.md', '---\nname: zz-made\ndescription: made\n---\nMADE\n') : undefined);
    await svc.call('sessions.send', { id: sid, text: 'Go on please' });
    await turnsDone(sid, 2);
    const next = prompts.at(-1)!;
    assert.match(next, /Go on please/);
    assert.ok(next.includes('NEW-BODY') && !next.includes('OLD-BODY'), next);
    assert.ok(!existsSync(join(one.project, '.kurultay', 'skills', 'zz-old')), 'gone from the work tree\'s copy');
    assert.match(readFileSync(join(own, 'zz-made', 'SKILL.md'), 'utf8'), /MADE/);
    assert.ok(!existsSync(join(one.project, '.opencode')));
    rmSync(join(own, 'zz-made'), { recursive: true });
  });

  it('Local, in a work tree and in the folder itself, Auto and Manual: the skills of the open project reach the agent, and the + of the conversation lists them', async () => {
    const local = localProject(bare);
    skill(join(stateDirFor(local), 'skills'), 'local-tests', 'tag: testing\n', 'LOCAL-TESTING-BODY');
    skill(join(stateDirFor(local), 'skills'), 'local-other', '', 'LOCAL-OTHER-BODY');
    ctl.script = () => undefined;
    let n = 65;
    for (const inPlace of [false, true]) for (const mode of ['auto', 'manual']) {
      const key = `ABC-${n++}`;
      const what = `${key}: ${mode}, ${inPlace ? 'in project' : 'work tree'}`;
      fake.issues.push(issue(key, `Look around ${key}`, 'Say what is there.'));
      const mark = prompts.length;
      await svc.call('jira.run', { key, source: { kind: 'local', dir: local, ...(inPlace ? { inPlace: true } : {}) }, mode, note: 'With $local-other' });
      const sid = await conversationOf(key);
      const s = await turnsDone(sid, 1);
      assert.equal(s.project === local, inPlace, what);
      const task = prompts.slice(mark).find((p) => p.includes(key))!;
      assert.ok(task.includes('LOCAL-TESTING-BODY') && task.includes('LOCAL-OTHER-BODY') && task.includes('GLOBAL-BODY'), `${what}\n${task}`);
      const names = ((await svc.call('skills.issue', { key })) as Listed).skills.map((k) => k.name);
      assert.ok(names.includes('local-tests') && names.includes('local-other') && names.includes('everywhere'), `${what}: ${names.join()}`);
      if (mode === 'manual') await svc.call('jira.stop', { key });
      await settled(key);
    }
  });

  it('the + of a note: the skills of the place Run\'s window shows, of the place chosen before, of the repository the issue names – and only every project\'s without one', async () => {
    const names = async (key: string, source?: unknown) => ((await svc.call('skills.issue', { key, ...(source ? { source } : {}) })) as Listed).skills.map((k) => `${k.name}${k.target === 'global' ? '' : `@${k.targetName}`}`).sort();
    const local = localProject(bare);
    skill(join(stateDirFor(local), 'skills'), 'mine', '', 'MINE');
    const project = own.split(/[\\/]/).at(-2)!;
    const git = ['db-rules', 'unit-checks', 'zz-extra', 'zz-new'].map((n) => `${n}@${project}`);
    assert.deepEqual(await names('ABC-61', { kind: 'local', dir: local }), ['everywhere', `mine@${local.split(/[\\/]/).at(-1)}`]);
    assert.deepEqual(await names('ABC-62', fromServer(repoUrl(), 'main')), [...git, 'everywhere'].sort());
    assert.deepEqual(await names('ABC-61'), [...git, 'everywhere'].sort(), 'the place chosen before');
    fake.issues.push(issue('ABC-63', 'Named', `@kurultay{repo:${repoUrl()},target_branch:main}`), issue('ABC-64', 'Nowhere', 'no repository'));
    await svc.call('jira.list', { refresh: true });
    assert.deepEqual(await names('ABC-63'), [...git, 'everywhere'].sort(), 'the repository of its description');
    assert.deepEqual(await names('ABC-64'), ['everywhere']);
    assert.deepEqual(await names('ABC-64', { kind: 'local', dir: '' }), ['everywhere'], 'no project chosen yet');
    assert.deepEqual(await names('ABC-64', { kind: 'git' }), ['everywhere'], 'no repository chosen yet');
  });

  it('a work tree\'s copy: a skill deleted in the project goes, one that is only in the copy stays', () => {
    const src = tmpProject({ 'skills/a/SKILL.md': 'a\n', 'skills/b/SKILL.md': 'b\n' });
    const dst = tmpProject({ 'skills/own/SKILL.md': 'own\n' });
    copySharedState(src, dst);
    rmSync(join(src, 'skills', 'a'), { recursive: true });
    copySharedState(src, dst);
    const has = (n: string) => existsSync(join(dst, 'skills', n, 'SKILL.md'));
    assert.deepEqual([has('a'), has('b'), has('own')], [false, true, true]);
    // every skill deleted, the folder too
    rmSync(join(src, 'skills'), { recursive: true });
    copySharedState(src, dst);
    assert.deepEqual([has('b'), has('own')], [false, true]);
    // a list that names something outside the folder removes nothing there
    writeFileSync(join(dst, 'keep.txt'), 'x');
    writeFileSync(join(dst, 'skills', '.copied.json'), JSON.stringify(['../keep.txt', '..', '.', '', 7, 'own']));
    copySharedState(src, dst);
    assert.ok(existsSync(join(dst, 'keep.txt')) && existsSync(join(dst, 'skills')) && !has('own'));
  });
});
