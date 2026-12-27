import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FolderSnapshot } from '../../src/agents/snapshot.js';
import { commit, g, project, put, ten, turn } from './snapshot-moves-kit.js';

/** … rebases of another branch, what is taken back, conflicts, files git keeps in another way, what is ignored. */

describe('files git itself brought into the folder while the turn worked are not its changes', () => {
  it('… a rebase of a branch the folder was not on (git rebase upstream branch): its commits are looked for there', async () => {
    const last: Record<string, (root: string) => void> = {
      'nothing more': () => undefined,
      'merged into main': (root) => { g(root, 'checkout', '-q', 'main'); g(root, 'merge', '-q', 'topic'); },
      'its branch deleted': (root) => { g(root, 'checkout', '-q', '--detach'); g(root, 'branch', '-q', '-D', 'topic'); },
      'one more commit, dropped by another rebase': (root) => { commit(root, { 'x.txt': 'x\n' }); g(root, 'rebase', '-q', '--onto', 'HEAD~1', 'HEAD'); },
    };
    for (const [what, then] of Object.entries(last)) {
      const root = project();
      g(root, 'checkout', '-qb', 'feat');
      commit(root, { 'same.txt': 'the person\'s\n', 'feat.txt': 'f\n' });
      const r = await turn(root, () => {
        g(root, 'checkout', '-qb', 'topic', 'main');
        commit(root, { 'mine.txt': 'n\n' });
        g(root, 'checkout', '-q', 'feat');
        g(root, 'rebase', '-q', 'other', 'topic');
        then(root);
      });
      assert.deepEqual([r.files, r.brought, r.status], [['a mine.txt'], 7, 'D mine.txt'], what);
    }
    // stopped at a conflict: what else the commit of the person's had is not the agent's
    const root = project();
    g(root, 'checkout', '-qb', 'topic');
    commit(root, { 'a.txt': 'ours\n', 'n.txt': 'n\n' });
    g(root, 'checkout', '-q', 'main');
    const r = await turn(root, () => {
      assert.throws(() => g(root, 'rebase', '-q', 'other', 'topic'));
      put(root, 'a.txt', 'both\n');
      g(root, 'add', '.');
      g(root, '-c', 'core.editor=true', 'rebase', '--continue');
    });
    assert.deepEqual(r.files, ['m a.txt']);
    // nothing to do: git only goes to the branch, and the next commit is no part of a rebase
    const done = project();
    g(done, 'checkout', '-qb', 'feat');
    commit(done, { 'same.txt': 'the person\'s\n', 'feat.txt': 'f\n' });
    const d = await turn(done, () => { g(done, 'rebase', '-q', 'main~0', 'other'); commit(done, { 'mine.txt': 'n\n' }); });
    assert.deepEqual([d.files, d.brought, d.status], [['a mine.txt'], 7, 'D mine.txt']);
  });

  it('… a merge, a pull or a rebase that is taken back changed nothing; a reset to what the server has brings its files', async () => {
    for (const [act, back] of [[['merge', '-q', '--no-ff', '-m', 'm', 'other'], 'ORIG_HEAD'], [['pull', '-q', '--ff-only', '.', 'other'], 'HEAD~1'], [['rebase', '-q', 'other'], 'ORIG_HEAD']] as const) {
      const root = project();
      if (act[0] === 'rebase') commit(root, { 'same.txt': 'ours\n' });
      for (const files of [[], ['a note.md']]) {
        const r = await turn(root, () => { g(root, ...act); g(root, 'reset', '-q', '--hard', back); if (files.length) put(root, 'note.md', 'n\n'); });
        assert.deepEqual([r.files, r.brought, r.status], [files, 0, ''], act.join(' '));
      }
    }
    const root = project();
    g(root, 'branch', 'dev');
    commit(root, { 'same.txt': 'ours\n' });
    const r = await turn(root, () => { g(root, 'checkout', '-q', 'dev'); g(root, 'reset', '-q', '--hard', 'other'); put(root, 'a.txt', 'a1\nmine\n'); put(root, 'note.md', 'n\n'); });
    assert.deepEqual([r.files, r.brought, r.status], [['m a.txt', 'a note.md'], 5, '']);
  });

  it('… a merge or a rebase that stopped at a conflict: what git merged by itself is not the agent\'s, finished or not', async () => {
    const conflict = () => {
      const root = project({ files: { 'long.txt': ten }, other: { 'long.txt': ten.replace('line 9', 'theirs') } });
      commit(root, { 'a.txt': 'ours\n', 'long.txt': ten.replace('line 0', 'ours'), 'n.txt': 'ours\n' });
      return root;
    };
    const continued = ['-c', 'core.editor=true', 'rebase', '--continue'];
    for (const [act, ...then] of [[['merge', '-q', 'other']], [['pull', '-q', '--no-rebase', '.', 'other']], [['rebase', '-q', 'other']], [['merge', '-q', 'other'], ['commit', '-qm', 'merged']], [['rebase', '-q', 'other'], continued], [['pull', '-q', '--rebase', '.', 'other'], ['commit', '-qm', 'by hand'], continued]]) {
      const root = conflict();
      const r = await turn(root, () => {
        assert.throws(() => g(root, ...act!));
        put(root, 'a.txt', 'both\n');
        if (then.length) g(root, 'add', '.');
        for (const a of then) g(root, ...a);
      });
      assert.deepEqual(r.files, ['m a.txt'], [act, ...then].join(' '));
      assert.ok(r.brought >= 5, `${r.brought} brought`);
      assert.equal(readFileSync(join(root, 'long.txt'), 'utf8'), ten.replace('line 0', 'ours').replace('line 9', 'theirs'));
    }
    // one the person has open already is not what git does in the turn
    for (const end of [[], ['commit', '-qam', 'merged']]) {
      const root = conflict();
      assert.throws(() => g(root, 'merge', '-q', 'other'));
      put(root, 'b.txt', 'b1\n');
      assert.deepEqual((await turn(root, () => { put(root, 'a.txt', 'both\n'); if (end.length) g(root, ...end); })).files, ['m a.txt'], end.join(' '));
    }
  });

  it('… many of them, all changed by the agent: as many git processes as for a few', async () => {
    const processes = async (n: number) => {
      const names = Array.from({ length: n }, (_, i) => `many${i}.txt`);
      const root = project({ files: Object.fromEntries(names.map((f) => [f, 'one\n'])), other: Object.fromEntries(names.map((f) => [f, 'two\n'])) });
      const store = join(root, '..', `${root.split(/[\\/]/).pop()}-store`);
      const before = await new FolderSnapshot(root, store).take();
      g(root, 'checkout', '-q', 'other');
      for (const f of names) put(root, f, 'three\n');
      process.env.GIT_TRACE = `${store}-trace`;
      try {
        const d = await new FolderSnapshot(root, store).since(before);
        assert.deepEqual([d.files.length, d.diff.split('\n').filter((l) => l === '-two').length], [n, n]);
      } finally {
        delete process.env.GIT_TRACE;
      }
      return readFileSync(`${store}-trace`, 'utf8').split('\n').filter((l) => /trace: built-in: git/.test(l)).length;
    };
    const [few, many] = [await processes(2), await processes(150)];
    assert.ok(few > 0 && many <= few + 2, `${few} git processes for 2 files, ${many} for 150`);
  });

  it('… files git writes to the disk in another way than it keeps them ($Id$, another encoding, a filter such as Git LFS): as they stand there', async () => {
    const root = project({ files: { '.gitattributes': '*.h ident\n*.txt16 working-tree-encoding=UTF-16LE\n*.csv filter=pointer\n', 'old.h': '$Id$\n1\n' } });
    // (a filter of its own: what is kept is the text in capitals)
    g(root, 'config', 'filter.pointer.clean', 'tr a-z A-Z');
    g(root, 'config', 'filter.pointer.smudge', 'tr A-Z a-z');
    g(root, 'checkout', '-q', 'other');
    writeFileSync(join(root, 'new.txt16'), Buffer.from('wide\n', 'utf16le'));
    commit(root, { 'old.h': '$Id$\n2\n', 'new.h': '$Id$\n', 'new.csv': 'data\n' });
    g(root, 'checkout', '-q', 'main');
    const r = await turn(root, () => {
      g(root, 'checkout', '-q', 'other');
      // (written in the same second as the index, git has to read a file again to know it: as it is a little later)
      for (const f of ['new.csv', 'new.h', 'old.h', 'new.txt16']) utimesSync(join(root, f), new Date(1e12), new Date(1e12));
      g(root, 'update-index', '--refresh');
      put(root, 'note.md', 'n\n');
    });
    assert.deepEqual([r.files, r.brought], [['a note.md'], 9]);
    assert.deepEqual([readFileSync(join(root, 'new.csv'), 'utf8'), readFileSync(join(root, 'new.txt16')).toString('utf16le')], ['data\n', 'wide\n']);
    assert.match(readFileSync(join(root, 'old.h'), 'utf8'), /^\$Id: \w{40} \$\n2\n$/);
    // one the other branch does not have, written there anew: the agent's
    const back = await turn(root, () => { g(root, 'checkout', '-q', 'main'); put(root, 'new.h', 'mine\n'); });
    assert.deepEqual([back.files, existsSync(join(root, 'new.h'))], [['a new.h'], false]);
  });

  it('… files outside the folders of a sparse checkout, and scripts on a computer that knows no right to run them', async () => {
    const sparse = project({ files: { 'app/x.txt': 'x1\n' }, other: { 'app/x.txt': 'x2\n' } });
    g(sparse, 'sparse-checkout', 'set', 'app');
    const s = await turn(sparse, () => { g(sparse, 'pull', '-q', '--ff-only', '.', 'other'); put(sparse, 'app/n.txt', 'n\n'); });
    assert.deepEqual([s.files, s.status, existsSync(join(sparse, 'd'))], [['a app/n.txt'], '', false]);

    // (Windows: git writes CRLF, and does not see what git has as a file that can be run)
    const root = project({ config: { 'core.autocrlf': 'true', 'core.fileMode': 'false' }, files: { 'run.sh': 'one\n', 'b.sh': 'one\n' } });
    g(root, 'update-index', '--chmod=+x', 'run.sh', 'b.sh');
    g(root, 'commit', '-qm', 'they can be run');
    g(root, 'checkout', '-q', 'other');
    put(root, 'run.sh', 'two\r\n');
    put(root, 'b.sh', 'two\r\n');
    g(root, 'update-index', '--chmod=+x', 'run.sh', 'b.sh');
    commit(root, {});
    g(root, 'checkout', '-q', 'main');
    for (const f of ['run.sh', 'b.sh']) chmodSync(join(root, f), 0o644);
    const w = await turn(root, () => { g(root, 'checkout', '-q', 'other'); for (const f of ['run.sh', 'b.sh']) chmodSync(join(root, f), 0o644); put(root, 'b.sh', 'mine\r\n'); });
    assert.deepEqual([w.files, w.status, readFileSync(join(root, 'b.sh'), 'utf8')], [['m b.sh'], '', 'two\r\n']);
    // (where it is known, it is a change like any other)
    const known = project({ files: { 'run.sh': 'one\n' } });
    const k = await turn(known, () => { chmodSync(join(known, 'run.sh'), 0o755); g(known, 'commit', '-qam', 'it can be run', '--allow-empty'); g(known, 'merge', '-q', '-m', 'm', 'other'); });
    assert.deepEqual([k.files, k.brought], [process.platform === 'win32' ? [] : ['m run.sh'], 5]);
  });

  it('… when git shortened its list of moves at the beginning (gc), and with a record of an older Kurultay', async () => {
    const old = (root: string, lines: number) => {
      const log = join(root, '.git', 'logs', 'HEAD');
      writeFileSync(log, readFileSync(log, 'utf8').split('\n').map((l, i) => (i < lines ? l.replace(/> \d+ /, '> 1500000000 ') : l)).join('\n'));
    };
    // (the last line of the list at the record is one of those that go, or stays)
    for (const lines of [4, 2]) {
      const root = project();
      old(root, lines);
      const r = await turn(root, () => { g(root, 'checkout', '-q', 'other'); g(root, 'reflog', 'expire', '--expire=90.days', '--expire-unreachable=90.days', 'HEAD'); put(root, 'note.md', 'n\n'); });
      assert.deepEqual([r.files, r.brought, r.status], [['a note.md'], 5, ''], `${lines} lines`);
    }
    const root = project();
    const store = join(root, '..', `${root.split(/[\\/]/).pop()}-store`);
    const before = await new FolderSnapshot(root, store).take();
    const file = join(store, 'info', 'stands.json');
    const { head, log, size } = JSON.parse(readFileSync(file, 'utf8'))[before];
    writeFileSync(file, JSON.stringify({ [before]: { head, log, size } }));
    (FolderSnapshot as unknown as { stands: Map<string, unknown> }).stands.clear();
    g(root, 'checkout', '-q', 'other');
    assert.deepEqual((await new FolderSnapshot(root, store).since(before)).brought?.files, 5);
  });

  it('what the project ignored when the turn began is never one of its new files: Discard leaves .env and node_modules, whatever became of the rules', async () => {
    const mine = (root: string) => { mkdirSync(join(root, 'node_modules/x'), { recursive: true }); put(root, 'node_modules/x/i.js', 'x\n'); put(root, '.env', 'secret\n'); };
    const left = (root: string) => ['.env', 'node_modules/x/i.js'].filter((f) => existsSync(join(root, f)));
    const files = { '.gitignore': '.env\nnode_modules/\n' };
    // another branch has no such rules
    const root = project({ files, other: { '.gitignore': '' } });
    mine(root);
    const r = await turn(root, () => { g(root, 'checkout', '-q', 'other'); put(root, 'note.md', 'n\n'); });
    assert.deepEqual([r.files, r.brought, left(root).length], [['a note.md'], 6, 2]);
    // the agent takes them away
    const edited = project({ files });
    mine(edited);
    const e = await turn(edited, () => { put(edited, '.gitignore', '.env2\n'); put(edited, 'note.md', 'n\n'); });
    assert.deepEqual([e.files, e.status, left(edited).length], [['m .gitignore', 'a note.md'], '', 2]);
    assert.doesNotMatch(e.diff, /secret/);
    // the rules are above the folder the agent works in, or the repository's own
    const inner = project({ files: { ...files, 'app/x.txt': 'x\n' }, other: { '.gitignore': '' } });
    mine(join(inner, 'app'));
    const i = await turn(inner, () => { g(inner, 'checkout', '-q', 'other'); put(inner, 'app/n.txt', 'n\n'); }, join(inner, 'app'));
    assert.deepEqual([i.files, left(join(inner, 'app')).length], [['a n.txt'], 2]);
    // the file with the rules is ignored itself
    const own = project();
    put(own, '.git/info/exclude', '.gitignore\n');
    put(own, '.gitignore', files['.gitignore']);
    mine(own);
    const o = await turn(own, () => { put(own, '.gitignore', ''); put(own, 'note.md', 'n\n'); });
    assert.deepEqual([o.files, left(own).length], [['a note.md'], 2]);
  });

  it('… what was not there then is the agent\'s, whatever the rules were; the list of what was there goes with its record', async () => {
    const root = project({ files: { '.gitignore': '*.local\ndist/\n' } });
    mkdirSync(join(root, 'logs'));
    put(root, 'logs/mine.local', 'the person\'s\n');
    const act = () => { put(root, '.gitignore', ''); mkdirSync(join(root, 'dist')); put(root, 'dist/new.html', 'n\n'); put(root, 'conf.local', 'n\n'); put(root, 'logs/new.txt', 'n\n'); g(root, 'add', '-A'); g(root, 'commit', '-qm', 'mine'); };
    const r = await turn(root, act);
    assert.deepEqual(r.files, ['m .gitignore', 'a conf.local', 'a dist/new.html', 'a logs/new.txt']);
    assert.equal(readFileSync(join(root, 'logs/mine.local'), 'utf8'), 'the person\'s\n');

    const info = join(root, '..', `${root.split(/[\\/]/).pop()}-store`, 'info');
    const old = Array.from({ length: 200 }, (_, i) => String(i));
    writeFileSync(join(info, 'stands.json'), JSON.stringify(Object.fromEntries(old.map((t) => [`t${t}`, { head: '', log: '', size: 0 }]))));
    for (const t of old) put(info, `ignored-t${t}`, '');
    await turn(root, () => undefined);
    assert.deepEqual([existsSync(join(info, 'ignored-t0')), existsSync(join(info, 'ignored-t1'))], [false, true]);
  });
});
