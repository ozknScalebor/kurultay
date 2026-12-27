import assert from 'node:assert/strict';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { bare, ctl, fake, git, list, localProject, prompts, svc, until, useJiraKit, view } from '../jira-modes-kit.js';
import { agent, changes, next, ok, onServer, PLACES, push, run, sourceOf, treeOf, write } from './jira-branch-kit.js';

/**
 * Run on an issue whose folder has something from before that run: what an earlier run of the work wrote is the work's,
 * what the person changed or committed there stays, and a note nobody did is given to the agent.
 */
useJiraKit();

describe('what a Run finds', () => {
  for (const end of ['stopped', 'its agent died', 'cut off'] as const) it(`In project, ${end}: Run again hands on what it had written, too; what the person changed – before, between, staged, in a file the agent wrote into – stays theirs`, async () => {
    const w = next();
    const local = localProject(bare);
    git(local, 'add', 'mine.txt');
    const both = write('DEV.md', `${readFileSync(join(local, 'DEV.md'), 'utf8')}the agent's\n`);
    ctl.script = (_user, step) => {
      if (step === 2 && end !== 'its agent died') void svc.call('jira.stop', { key: w.key });
      return [both, write('src/half.js', 'export const half = 1;\n'), { content: '', toolCall: { name: 'crash', args: {} } }][step];
    };
    assert.equal((await run(w.key, sourceOf('In project', local))).state, end === 'its agent died' ? 'failed' : 'paused');
    if (end === 'cut off') {
      // (nobody was there to say how it left the folder)
      const at = join(process.env.KURULTAY_HOME!, 'jira-state.json');
      const st = JSON.parse(readFileSync(at, 'utf8')) as { issues: Record<string, { folder: { wrote?: unknown } }> };
      delete st.issues[w.key]!.folder.wrote;
      writeFileSync(at, JSON.stringify(st));
    } else writeFileSync(join(local, 'between.txt'), 'mine too\n');
    agent(w.key, ['src/b.js', 'export const b = 1;\n']);
    const r = await run(w.key, sourceOf('In project', local));
    ok(r);
    assert.deepEqual(git(bare, 'diff', '--name-only', `dev...${w.branch}`).split('\n'), ['src/b.js', 'src/half.js']);
    assert.equal(r.log.find((l) => /^not committed/.test(l))?.trim(), `not committed – changed before this run began, they stay in your folder: DEV.md, mine.txt${end === 'cut off' ? '' : ', between.txt'}`);
    assert.deepEqual(changes(local), [...(end === 'cut off' ? [] : ['?? between.txt']), 'A  mine.txt', 'M DEV.md']);
  });

  it('In project: the agent only wrote a comment into a file the person had changed – what they had there is not taken back with it', async () => {
    const w = next();
    const local = localProject(bare);
    const at = join(local, 'src', 'mathutil.js');
    writeFileSync(at, `// mine\n${readFileSync(at, 'utf8')}`);
    agent(w.key, ['src/mathutil.js', `// the agent's\n${readFileSync(at, 'utf8')}`]);
    assert.equal((await run(w.key, sourceOf('In project', local))).state, 'nochange');
    assert.match(readFileSync(at, 'utf8'), /^\/\/ mine$/m);
  });

  for (const merged of [false, true]) for (const how of ['not committed', 'committed by hand'] as const) it(`Git, ${merged ? 'its merge request merged and its work tree kept' : 'a follow-up'}: what is ${how} in the work tree is not thrown away by the next Run`, async () => {
    const w = next();
    const own = `src/${w.key}.js`;
    agent(w.key, [own, 'export const a = 1;\n']);
    ok(await run(w.key, sourceOf('Git', '')));
    const tree = treeOf(w.key);
    writeFileSync(join(tree, own), 'export const a = 2;\n');
    writeFileSync(join(tree, 'mine.txt'), 'an hour of work\n');
    if (how !== 'not committed') {
      git(tree, 'add', '-A');
      git(tree, '-c', 'user.name=P', '-c', 'user.email=p@p', 'commit', '-qm', 'fix: by hand');
    }
    if (merged) {
      const iid = fake.mrs.findIndex((m) => m.source_branch === w.branch) + 1;
      fake.review.shas.set(iid, git(bare, 'rev-parse', w.branch));
      fake.review.merged.add(iid);
      git(bare, 'update-ref', 'refs/heads/dev', w.branch);
      await list(true);
      assert.match(await until(async () => { const r = (await view(w.key)).row; return r.state === 'merged' ? r.detail : undefined; }, 20_000, 'the merge'), /its work tree is kept/);
    }
    push(merged ? 'dev' : w.branch, 'fix: of the mate', { [`${w.key}-mate.txt`]: 'mate\n' });
    fake.issues.find((i) => i.key === w.key)!.fields.description += '\nCount them, too.';
    agent(w.key, ['src/b.js', 'export const b = 1;\n']);
    const r = await run(w.key, sourceOf('Git', ''));
    ok(r);
    assert.deepEqual([own, 'src/b.js', 'mine.txt'].map((f) => onServer(w.branch, f)), ['export const a = 2;', 'export const b = 1;', 'an hour of work']);
    assert.ok(r.log.some((l) => /^branch: \S+ \(goes on from its work tree: it has changes that are only there\)/.test(l)), r.log.join('\n'));
    if (!merged) assert.equal(onServer(w.branch, `${w.key}-mate.txt`), 'mate');
  });

  for (const place of PLACES) it(`${place}: a file the agent moved or deleted with git is moved, or gone, in the merge request, too – and the next Run works`, async () => {
    const w = next();
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((x) => `${w.key}-${x}.txt`) as [string, string, string, string];
    push('dev', 'chore: files', Object.fromEntries([a, b, c, d].map((f) => [f, `${f}\none\ntwo\nthree\n`])));
    const local = localProject(bare);
    const dir = () => (place === 'In project' ? local : place === 'Git' ? treeOf(w.key) : git(local, 'worktree', 'list').split('\n').map((l) => l.split(' ')[0]!).find((x) => x.endsWith(w.key))!);
    agent(w.key, ['src/b.js', 'export const b = 1;\n'], () => {
      git(dir(), 'mv', a, `moved-${a}`);
      renameSync(join(dir(), b), join(dir(), `moved-${b}`));
      git(dir(), 'add', '-A');
      git(dir(), 'rm', '-q', c);
      rmSync(join(dir(), d));
    });
    ok(await run(w.key, sourceOf(place, local)));
    const all = [`A\tmoved-${a}`, `A\tmoved-${b}`, 'A\tsrc/b.js', ...[a, b, c, d].map((f) => `D\t${f}`)];
    const there = () => git(bare, 'diff', '--name-status', '--no-renames', `dev...${w.branch}`).split('\n').sort();
    assert.deepEqual(there(), [...all].sort());
    // (what the person had there went into git's index with `git add -A`, and not into the commit)
    assert.deepEqual(changes(dir()), place === 'In project' ? ['A  mine.txt', 'M  DEV.md'] : []);
    fake.issues.find((i) => i.key === w.key)!.fields.description += '\nCount them, too.';
    agent(w.key, ['src/c.js', 'export const c = 1;\n']);
    ok(await run(w.key, sourceOf(place, local)));
    assert.deepEqual(there(), [...all, 'A\tsrc/c.js'].sort());
  });

  for (const cleaned of [false, true]) it(`Git: a note of a run whose agent died ${cleaned ? 'and was cleaned ' : ''}waits, and the next Run gives it to the agent`, async () => {
    const w = next();
    const note = async () => ((await svc.call('goals.list', { key: w.key })) as { goals: Array<{ state: string }> }).goals.map((g) => g.state);
    await svc.call('goals.add', { key: w.key, text: 'Blue, please' });
    ctl.script = (_user, step) => [write('src/a.js', 'export const a = 1;\n'), { content: '', toolCall: { name: 'crash', args: {} } }][step];
    assert.equal((await run(w.key, sourceOf('Git', ''))).state, 'failed');
    if (cleaned) await svc.call('jira.clean', { key: w.key });
    assert.deepEqual(await note(), ['waiting']);
    agent(w.key, ['src/b.js', 'export const b = 1;\n']);
    ok(await run(w.key, sourceOf('Git', '')));
    assert.deepEqual([prompts.at(-1)!.split('Blue, please').length - 1, await note()], [1, ['done']]);
  });
});
