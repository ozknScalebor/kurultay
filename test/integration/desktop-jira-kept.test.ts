import assert from 'node:assert/strict';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { bare, ctl, fake, git, list, localProject, svc, until, useJiraKit, view } from '../jira-modes-kit.js';
import { agent, changes, kurultayClone, next, ok, onServer, push, run, sourceOf, treeOf, write } from './jira-branch-kit.js';

/**
 * Run on an issue whose folder has something from before that run: what an earlier run of the work wrote is the work's,
 * what the person changed or committed there stays.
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
});
