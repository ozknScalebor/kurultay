import assert from 'node:assert/strict';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { bare, ctl, fake, git, list, localProject, prompts, svc, until, useJiraKit, view } from '../jira-modes-kit.js';
import { agent, changes, kurultayClone, next, ok, onServer, PLACES, push, run, sourceOf, subjects, treeOf, write } from './jira-branch-kit.js';

/**
 * Run on an issue whose folder has something from before that run: what an earlier run of the work wrote is the work's,
 * what the person changed or committed there stays, and a note nobody did is given to the agent.
 */
useJiraKit();

describe('what a Run finds', () => {
  for (const end of ['stopped', 'its agent died', 'cut off'] as const) it(`In project, ${end}: Run again ${end === 'cut off' ? 'does not know what it had written, and leaves it out, named' : 'hands on what it had written, too'}; what the person changed – before, between, staged, in a file the agent wrote into – stays theirs`, async () => {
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
    }
    writeFileSync(join(local, 'between.txt'), 'mine too\n');
    agent(w.key, ['src/b.js', 'export const b = 1;\n']);
    const r = await run(w.key, sourceOf('In project', local));
    ok(r);
    const half = end === 'cut off' ? ['src/half.js'] : [];
    assert.deepEqual(git(bare, 'diff', '--name-only', `dev...${w.branch}`).split('\n'), ['src/b.js', 'src/half.js'].filter((f) => !half.includes(f)));
    assert.equal(r.log.find((l) => /^not committed/.test(l))?.trim(), `not committed – changed before this run began, they stay in your folder: ${['DEV.md', 'mine.txt', 'between.txt', ...half].join(', ')}`);
    assert.deepEqual(changes(local), ['?? between.txt', ...half.map((f) => `?? ${f}`), 'A  mine.txt', 'M DEV.md']);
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

  for (const place of ['Work tree', 'Git'] as const) it(`${place}: the person wrote a comment into a file there, and the next Run finds nothing to change – the comment stays`, async () => {
    const w = next();
    const [local, own] = [localProject(bare), `src/${w.key}.js`];
    const at = () => join(place === 'Git' ? treeOf(w.key) : git(local, 'worktree', 'list').split('\n').map((l) => l.split(' ')[0]!).find((x) => x.endsWith(w.key))!, own);
    agent(w.key, [own, 'export const a = 1;\n']);
    ok(await run(w.key, sourceOf(place, local)));
    writeFileSync(at(), '// why it is one\nexport const a = 1;\n');
    fake.issues.find((i) => i.key === w.key)!.fields.description += '\nSee my comment in the file.';
    agent(w.key);
    assert.equal((await run(w.key, sourceOf(place, local))).state, 'nochange');
    assert.equal(readFileSync(at(), 'utf8'), '// why it is one\nexport const a = 1;\n');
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
    // (what is not committed goes along to what the server has; commits it does not have keep the tree where it is)
    const from = how !== 'not committed' ? '(goes on from its work tree: it has changes that are only there)' : merged ? '→ dev (new)' : '(goes on from the server)';
    assert.ok(r.log.some((l) => l.trim() === `branch: ${w.branch} ${from}`), r.log.join('\n'));
    if (!merged) assert.equal(onServer(w.branch, `${w.key}-mate.txt`), 'mate');
  });

  it('Git, a follow-up: what is not committed is in a file that others changed on the server – it stays, and the run says which file and where', async () => {
    const w = next();
    const own = `src/${w.key}.js`;
    agent(w.key, [own, 'export const a = 1;\n']);
    ok(await run(w.key, sourceOf('Git', '')));
    const tree = treeOf(w.key);
    writeFileSync(join(tree, own), 'export const a = 2;\n');
    push(w.branch, 'fix: of the mate', { [own]: 'export const a = 3;\n' });
    fake.issues.find((i) => i.key === w.key)!.fields.description += '\nCount them, too.';
    const r = await run(w.key, sourceOf('Git', ''));
    assert.match(`${r.state} ${r.detail}`, new RegExp(`^failed ${w.branch} has new commits on the server that change files with changes of yours in \\S+${w.key} \\(${own}\\) – commit or put aside your changes there first`));
    assert.equal(readFileSync(join(tree, own), 'utf8'), 'export const a = 2;\n');
  });

  it('Git, a follow-up: git cannot write a file that others changed on the server – the run says so, and their change is not taken back there; Run again has it', async () => {
    const w = next();
    const [own, fixed] = [`src/${w.key}.js`, `export const a = 2; // ${w.key}`];
    agent(w.key, [own, 'export const a = 1;\n']);
    ok(await run(w.key, sourceOf('Git', '')));
    push(w.branch, 'fix: of the mate', { [own]: `${fixed}\n` });
    // (as when another program has the file open, on Windows – here what git is to write is not there)
    const clone = kurultayClone();
    git(clone, 'fetch', '-q');
    const id = git(clone, 'rev-parse', `origin/${w.branch}:${own}`);
    const at = join(clone, '.git', 'objects', id.slice(0, 2), id.slice(2));
    renameSync(at, `${at}.away`);
    fake.issues.find((i) => i.key === w.key)!.fields.description += '\nCount them, too.';
    agent(w.key, ['src/b.js', 'export const b = 1;\n']);
    const r = await run(w.key, sourceOf('Git', ''));
    assert.equal(git(bare, 'log', '-1', '--format=%s', w.branch), 'fix: of the mate', r.log.join('\n'));
    assert.match(`${r.state} ${r.detail}`, /^failed \S+ has new commits on the server, and git could not write all of them in /);
    renameSync(`${at}.away`, at);
    git(treeOf(w.key), 'checkout', '-q', '--', own);
    ok(await run(w.key, sourceOf('Git', '')));
    assert.deepEqual([own, 'src/b.js'].map((f) => onServer(w.branch, f)), [fixed, 'export const b = 1;']);
  });

  it('Git, a follow-up: the work tree was set back behind the merge request – the next Run goes on from the server, and nothing of it is lost there', async () => {
    const w = next();
    for (const f of ['one', 'two', 'three']) {
      if (f === 'three') git(treeOf(w.key), 'reset', '-q', '--hard', 'HEAD~1');
      agent(w.key, [`src/${f}.js`, `export const ${f} = 1;\n`]);
      fake.issues.find((i) => i.key === w.key)!.fields.description += `\nThen ${f}.`;
      ok(await run(w.key, sourceOf('Git', '')));
    }
    assert.deepEqual(subjects(w.branch), ['feat: Add numbers', 'feat: Then two', 'feat: Then three']);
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

  for (const how of ['written again on the server', 'merged by squash'] as const) it(`Git: a throwaway check the agent left in the work tree does not keep it on the old commits when they were ${how}`, async () => {
    const w = next();
    const own = `src/${w.key}.js`;
    agent(w.key, [own, 'export const a = 1;\n'], () => writeFileSync(join(treeOf(w.key), 'repro.js'), 'a check\n'));
    ok(await run(w.key, sourceOf('Git', '')));
    assert.deepEqual(changes(treeOf(w.key)), ['?? repro.js']);
    if (how === 'merged by squash') {
      const iid = fake.mrs.findIndex((m) => m.source_branch === w.branch) + 1;
      fake.review.shas.set(iid, git(bare, 'rev-parse', w.branch));
      fake.review.merged.add(iid);
      push('dev', `feat: squash of ${w.key}`, { [own]: 'export const a = 2;\n' });
      await list(true);
      await until(async () => (await view(w.key)).row.state === 'merged' || undefined, 20_000, 'the merge');
    } else {
      git(bare, 'update-ref', `refs/heads/${w.branch}`, 'dev');
      push(w.branch, 'feat: of the mate', { [own]: 'export const a = 2;\n' });
    }
    fake.issues.find((i) => i.key === w.key)!.fields.description += '\nCount them, too.';
    agent(w.key, ['src/b.js', 'export const b = 1;\n']);
    ok(await run(w.key, sourceOf('Git', '')));
    const merged = how === 'merged by squash';
    assert.deepEqual([git(bare, 'rev-list', '--count', `dev..${w.branch}`), git(bare, 'diff', '--name-only', `dev...${w.branch}`).split('\n'), onServer(w.branch, own)], [merged ? '1' : '2', [...(merged ? [] : [own]), 'src/b.js'].sort(), 'export const a = 2;']);
  });

  for (const staged of [false, true]) it(`Git: stopped, and after Resume there is only a comment${staged ? ' (with git add)' : ''}: it is said not to be handed on, and no later Run does`, async () => {
    const w = next();
    const file = 'src/mathutil.js';
    ctl.script = (_user, step) => {
      if (step === 1) void svc.call('jira.stop', { key: w.key });
      return [write(file, `// a word\n${onServer('dev', file)}\n`), { content: '', toolCall: { name: 'crash', args: {} } }][step];
    };
    assert.equal((await run(w.key, sourceOf('Git', ''))).state, 'paused');
    if (staged) git(treeOf(w.key), 'add', '-A');
    agent(w.key);
    const r = await run(w.key, sourceOf('Git', ''));
    assert.equal(r.state, 'nochange', r.log.join('\n'));
    assert.ok(r.log.some((l) => /the change touched only comments \(src\/mathutil\.js\)/.test(l)), r.log.join('\n'));
    assert.deepEqual(changes(treeOf(w.key)), []);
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
