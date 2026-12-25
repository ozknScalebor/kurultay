import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { join } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { findSubmodules, prepareSubmodules } from '../../src/analyze/submodules.js';
import { GitRepo, repoSlug } from '../../src/integrations/gitlab.js';
import { lasting } from '../../src/util/git-process.js';
import { tmpProject, TREE_WAIT } from '../helpers.js';

/**
 * A stop while git checks out submodules: git takes one for complete when its commit is the wanted one, also when half
 * of its files were never written. So none is left like that – in the person's own folder least of all.
 */
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (fn: () => boolean, what: string) => {
  for (const end = Date.now() + 20_000; Date.now() < end; await wait(20)) if (fn()) return;
  throw new Error(`waited too long for ${what}`);
};
const commit = (dir: string, files: Record<string, string>, message: string) => {
  for (const [f, text] of Object.entries(files)) { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), text); }
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', message);
};
const names = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((n) => n !== '.git').sort() : []);

describe('a stop while submodules are checked out', () => {
  let hold: string;
  const env: Record<string, string | undefined> = {};
  /** files with this in their name are written slowly: git waits in the middle of its checkout as long as `hold` is there (with a word in it: of the files that have it) */
  before(() => {
    const dir = tmpProject({}, { prefix: 'k-sub-hold-' }).replace(/\\/g, '/');
    hold = `${dir}/hold`;
    writeFileSync(`${dir}/slow.sh`, `t=$(cat)\nprintf '%s\\n' "$t"\nif [ -f '${hold}' ]; then\nw=$(cat '${hold}')\ncase "$t" in *"$w"*) : > '${hold}.waits'; while [ -f '${hold}' ]; do sleep 0.05; done;; esac\nfi\n`);
    const set = { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'protocol.file.allow', GIT_CONFIG_VALUE_0: 'always', GIT_CONFIG_KEY_1: 'filter.slow.smudge', GIT_CONFIG_VALUE_1: `sh '${dir}/slow.sh'`, KURULTAY_HOME: tmpProject({}, { prefix: 'k-sub-home-' }) };
    for (const [k, v] of Object.entries(set)) { env[k] = process.env[k]; process.env[k] = v; }
  });
  after(() => {
    rmSync(hold, { force: true });
    for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  });
  afterEach(() => rmSync(hold, { force: true }));
  const slowly = (word = '') => { rmSync(`${hold}.waits`, { force: true }); writeFileSync(hold, word); };
  const waits = () => until(() => existsSync(`${hold}.waits`), 'the checkout');

  /** a program with the library `lib`, which has the library `inner` */
  const program = () => {
    const [inner, lib, app] = ['inner', 'lib', 'app'].map((n) => { const d = tmpProject({}, { prefix: `k-sub-${n}-` }); git(d, 'init', '-q', '-b', 'main'); return d; }) as [string, string, string];
    commit(inner, { 'a.c': 'int a;\n', 'm.slow': 'inner\n', 'z.c': 'int z;\n', '.gitattributes': '*.slow filter=slow\n' }, 'inner');
    commit(lib, { 'a.c': 'int a;\n', 'm.slow': 'm\n', 'z.c': 'int z;\n', '.gitattributes': '*.slow filter=slow\n' }, 'lib');
    git(lib, 'submodule', '--quiet', 'add', pathToFileURL(inner).href, 'deps/inner');
    git(lib, 'commit', '-qm', 'inner');
    commit(app, { 'main.c': 'int main;\n' }, 'app');
    git(app, 'submodule', '--quiet', 'add', pathToFileURL(lib).href, 'ext/lib');
    git(app, 'commit', '-qm', 'lib');
    return { inner, lib, app };
  };
  /** a git server that never answers */
  const silentServer = async () => {
    const calls: Socket[] = [];
    let [over, late] = [false, 0];
    const server = createServer((c) => {
      c.on('error', () => undefined);
      if (!over) return void calls.push(c);
      late++;
      c.destroy();
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const end = () => { over = true; for (const c of calls.splice(0)) c.destroy(); };
    return {
      port: (server.address() as AddressInfo).port,
      begin: () => { over = false; },
      asked: () => calls.length > 0,
      end,
      /** the calls that came when all of git had been ended */
      late: () => late,
      close: () => { end(); server.close(); },
    };
  };
  const LIB = ['.gitattributes', '.gitmodules', 'a.c', 'deps', 'm.slow', 'z.c'];
  const INNER = ['.gitattributes', 'a.c', 'm.slow', 'z.c'];
  const whole = (dir: string) => assert.deepEqual([names(join(dir, 'ext/lib')), names(join(dir, 'ext/lib/deps/inner')), git(dir, 'status', '--porcelain'), git(join(dir, 'ext/lib'), 'status', '--porcelain')], [LIB, INNER, '', '']);

  it('in the person\'s folder: the one that was broken off is gone as it was, one that was complete stays, and the next message fetches it', { timeout: 100_000 }, async () => {
    const { app } = program();
    const mine = tmpProject({}, { prefix: 'k-sub-mine-' });
    git(mine, 'clone', '-q', app, '.');
    const state = tmpProject({}, { prefix: 'k-sub-state-' });
    const stopped = async () => {
      const ctl = new AbortController();
      const run = prepareSubmodules(mine, state, { fetch: true, signal: ctl.signal }).catch((e: Error) => e);
      await waits();
      const t0 = Date.now();
      ctl.abort(new Error('stopped by you'));
      await run;
      assert.ok(Date.now() - t0 < 6000 + TREE_WAIT, `${Date.now() - t0} ms`);
      rmSync(hold, { force: true });
    };
    slowly();
    await stopped();
    assert.deepEqual([names(join(mine, 'ext/lib')), existsSync(join(mine, 'ext/lib')), existsSync(join(mine, 'ext/lib/.git')), git(mine, 'status', '--porcelain')], [[], true, false, '']);
    assert.equal(existsSync(join(mine, '.git/modules/ext/lib')), false, 'nor what git keeps of it');
    assert.equal(names(mine).includes('.kurultay-trash'), false);
    // the library is written, the one in it is broken off
    slowly('inner');
    await stopped();
    assert.deepEqual([names(join(mine, 'ext/lib')), names(join(mine, 'ext/lib/deps/inner')), git(join(mine, 'ext/lib'), 'status', '--porcelain')], [LIB, [], '']);
    const s = await prepareSubmodules(mine, state, { fetch: true });
    assert.deepEqual([s?.missing, s?.error], [[], undefined]);
    whole(mine);
  });

  it('one the computer\'s end broke off counts as missing and is made whole; what the person has in one is not touched', { timeout: 60_000 }, async () => {
    const { app } = program();
    const mine = tmpProject({}, { prefix: 'k-sub-mine-' });
    git(mine, 'clone', '-q', '--recurse-submodules', app, '.');
    const state = tmpProject({}, { prefix: 'k-sub-state-' });
    whole(mine);
    // here as they should be: nothing is asked of git
    assert.deepEqual((await prepareSubmodules(mine, state, { fetch: true }))?.missing, []);
    // (git writes the index when every file is there)
    rmSync(join(mine, '.git/modules/ext/lib/index'));
    rmSync(join(mine, 'ext/lib/z.c'));
    writeFileSync(join(mine, 'ext/lib/deps/inner/a.c'), 'int mine;\n');
    writeFileSync(join(mine, 'ext/lib/notes.txt'), 'mine\n');
    assert.deepEqual(findSubmodules(mine).missing.map((m) => m.path), ['ext/lib']);
    const s = await prepareSubmodules(mine, state, { fetch: true });
    assert.deepEqual([s?.missing, s?.error, names(join(mine, 'ext/lib'))], [[], undefined, [...LIB, 'notes.txt'].sort()]);
    assert.equal(readFileSync(join(mine, 'ext/lib/deps/inner/a.c'), 'utf8'), 'int mine;\n');
  });

  it('in a clone of Kurultay\'s: a library goes to its new commit as a whole, or stays – the next run brings it there', { timeout: 100_000 }, async () => {
    const { inner, lib, app } = program();
    const dir = join(process.env.KURULTAY_HOME!, 'repos', 'program');
    const repo = new GitRepo(dir);
    await repo.sync(app);
    // stopped while it is written the first time: nothing of it is left, no lock either
    slowly();
    const first = new AbortController();
    const begun = new GitRepo(dir, {}, first.signal).submodules();
    await waits();
    first.abort(new Error('stopped by you'));
    await assert.rejects(begun, /stopped by you/);
    rmSync(hold, { force: true });
    assert.deepEqual([names(join(dir, 'ext/lib')), existsSync(join(dir, '.git/modules/ext/lib')), readdirSync(join(dir, '.git')).filter((n) => n.endsWith('.lock'))], [[], false, []]);
    assert.deepEqual(await repo.submodules(), { paths: ['ext/lib'] });
    whole(dir);
    const old = git(join(dir, 'ext/lib'), 'rev-parse', 'HEAD');
    // new commits, all the way down
    commit(inner, { 'm.slow': 'm2\n', 'a.c': 'int a2;\n' }, 'inner 2');
    git(join(lib, 'deps/inner'), 'pull', '-q', 'origin', 'main');
    commit(lib, { 'm.slow': 'm2\n', 'z.c': 'int z2;\n' }, 'lib 2');
    git(join(app, 'ext/lib'), 'pull', '-q', '--no-recurse-submodules', 'origin', 'main');
    commit(app, {}, 'app 2');
    await repo.sync(app);
    git(dir, 'checkout', '-q', 'origin/main');
    slowly();
    const ctl = new AbortController();
    const run = new GitRepo(dir, {}, ctl.signal).submodules();
    await waits();
    ctl.abort(new Error('stopped by you'));
    await assert.rejects(run, /stopped by you/);
    // (git was not broken off: the next command there waits for it)
    let next: { paths: string[]; error?: string } | undefined;
    const again = new GitRepo(dir).submodules().then((r) => (next = r));
    await wait(300);
    assert.equal(next, undefined);
    assert.equal(git(join(dir, 'ext/lib'), 'rev-parse', 'HEAD') === old || names(join(dir, 'ext/lib')).length === LIB.length, true);
    rmSync(hold, { force: true });
    assert.deepEqual(await again, { paths: ['ext/lib'] });
    whole(dir);
    const read = (f: string) => readFileSync(join(dir, 'ext/lib', f), 'utf8').trim();
    assert.deepEqual([read('m.slow'), read('z.c'), read('deps/inner/m.slow'), read('deps/inner/a.c')], ['m2', 'int z2;', 'm2', 'int a2;']);
    // a server that has the new commit no more: it is said, and the library stays whole
    commit(lib, { 'z.c': 'int z3;\n' }, 'lib 3');
    git(join(app, 'ext/lib'), 'pull', '-q', '--no-recurse-submodules', 'origin', 'main');
    commit(app, {}, 'app 3');
    rmSync(lib, { recursive: true, force: true });
    await repo.sync(app);
    git(dir, 'checkout', '-q', 'origin/main');
    const r = await repo.submodules();
    assert.match(r.error ?? '', /lib/);
    assert.equal(read('z.c'), 'int z2;');
  });

  /** `git` in a folder, what it reads given */
  const fed = (cwd: string, input: Buffer | string, ...args: string[]) => execFileSync('git', args, { cwd, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  const old = (path: string) => utimesSync(path, new Date(Date.now() - 3_600_000), new Date(Date.now() - 3_600_000));

  it('in a clone in the Clone folder of the settings: locks a crash left in the libraries do not hold them at their old commits', { timeout: 60_000 }, async () => {
    const { inner, lib, app } = program();
    const work = tmpProject({}, { prefix: 'k-sub-work-' });
    const url = pathToFileURL(app).href;
    const dir = join(work, repoSlug(url));
    const repo = new GitRepo(dir, { workDir: work });
    await repo.prepare(url, 'one');
    whole(dir);
    commit(inner, { 'z.c': 'int newer;\n' }, 'newer');
    for (const [d, of] of [[lib, 'deps/inner'], [app, 'ext/lib']] as const) {
      git(join(d, of), 'pull', '-q', 'origin', 'main');
      git(d, 'commit', '-qam', 'newer');
    }
    const locks = ['', '/modules/deps/inner'].map((m) => join(dir, '.git/modules/ext/lib' + m, 'index.lock'));
    for (const lock of locks) {
      writeFileSync(lock, '');
      utimesSync(lock, new Date(Date.now() - 300_000), new Date(Date.now() - 300_000));
    }
    await repo.prepare(url, 'two');
    assert.deepEqual([locks.map((l) => existsSync(l)), readFileSync(join(dir, 'ext/lib/deps/inner/z.c'), 'utf8').trim()], [[false, false], 'int newer;']);
    whole(dir);
  });

  it('a library the person cloned by hand keeps what they changed in it, and nothing of a time limit or a crash stays in the way', { timeout: 100_000 }, async () => {
    const { lib, app } = program();
    const mine = tmpProject({}, { prefix: 'k-sub-mine-' });
    const state = tmpProject({}, { prefix: 'k-sub-state-' });
    const dir = join(mine, 'ext/lib');
    const store = join(mine, '.git/modules/ext/lib');
    const fetch = (timeoutMs?: number) => prepareSubmodules(mine, state, { fetch: true, ...(timeoutMs ? { timeoutMs } : {}) });
    git(mine, 'clone', '-q', app, '.');
    // (git status names it with "-": it is not in the project's settings)
    git(mine, 'clone', '-q', '--recurse-submodules', pathToFileURL(lib).href, 'ext/lib');
    writeFileSync(join(dir, 'a.c'), 'int mine;\n');
    assert.match(git(mine, 'submodule', 'status'), /^-/);
    assert.deepEqual(await new GitRepo(mine).submodules(), { paths: ['ext/lib'] });
    assert.equal(readFileSync(join(dir, 'a.c'), 'utf8'), 'int mine;\n');
    // (one they just began there has no index yet, either: not one that was broken off)
    rmSync(dir, { recursive: true });
    mkdirSync(dir);
    git(dir, 'init', '-q');
    writeFileSync(join(dir, 'a.c'), 'int begun;\n');
    assert.deepEqual((await fetch())?.missing ?? [], []);
    assert.equal(readFileSync(join(dir, 'a.c'), 'utf8'), 'int begun;\n');
    rmSync(dir, { recursive: true });
    mkdirSync(dir);

    // the time limit
    slowly();
    const s = await fetch(1500);
    rmSync(hold, { force: true });
    assert.deepEqual([s?.missing.map((m) => m.path), names(dir), existsSync(join(dir, '.git')), existsSync(store)], [['ext/lib'], [], false, false]);

    // the computer went down in the checkout: no index, git's lock, and files that are half there
    assert.deepEqual((await fetch())?.missing, []);
    whole(mine);
    const broken = () => {
      rmSync(join(store, 'index'));
      rmSync(join(dir, 'z.c'));
      writeFileSync(join(dir, 'a.c'), 'int');
      writeFileSync(join(store, 'index.lock'), '');
    };
    broken();
    assert.match((await fetch())?.error ?? '', /index\.lock/, 'a git that may still be at work is left alone');
    assert.equal(existsSync(join(store, 'index.lock')), true);
    old(join(store, 'index.lock'));
    assert.deepEqual((await fetch())?.error, undefined);
    whole(mine);
    broken();
    old(join(store, 'index.lock'));
    assert.deepEqual(await new GitRepo(mine).submodules(), { paths: ['ext/lib'] });
    whole(mine);

    // … and in the clone: git has a store without one commit
    const cloning = () => {
      rmSync(dir, { recursive: true });
      rmSync(store, { recursive: true });
      mkdirSync(dir);
      git(mine, 'init', '-q', '--bare', store);
      git(store, 'config', 'core.bare', 'false');
      writeFileSync(join(store, 'objects/pack/tmp_pack_1'), 'PACK');
      writeFileSync(join(dir, '.git'), 'gitdir: ../../.git/modules/ext/lib\n');
    };
    const all = () => [store, ...readdirSync(store).map((n) => join(store, n)), join(store, 'objects/pack'), join(store, 'objects/pack/tmp_pack_1')];
    cloning();
    all().slice(0, -1).forEach(old);
    assert.ok((await fetch())?.error);
    assert.equal(existsSync(join(store, 'objects/pack/tmp_pack_1')), true, 'one that still comes is left alone');
    // (`git submodule sync` writes into the store before each update)
    for (const again of [async () => (await fetch())?.error, async () => (await new GitRepo(mine).submodules()).error]) {
      cloning();
      all().forEach(old);
      assert.equal(await again(), undefined);
      whole(mine);
    }
  });

  it('stopped while one that is there in part is made whole: the person\'s files in it stay, and their work in the library inside it', { timeout: 100_000 }, async () => {
    const { app } = program();
    const mine = tmpProject({}, { prefix: 'k-sub-mine-' });
    const state = tmpProject({}, { prefix: 'k-sub-state-' });
    git(mine, 'clone', '-q', '--recurse-submodules', app, '.');
    const [dir, inside] = [join(mine, 'ext/lib'), join(mine, 'ext/lib/deps/inner')];
    commit(inside, { 'm.slow': 'mine\n' }, 'mine');
    const theirs = [join(dir, 'notes.txt'), join(inside, 'notes.txt')];
    theirs.forEach((f) => writeFileSync(f, 'mine\n'));
    old(join(mine, '.git/modules/ext/lib/modules/deps/inner/index'));
    rmSync(join(mine, '.git/modules/ext/lib/index'));
    rmSync(join(dir, 'z.c'));
    // in the library itself, then in the one inside it
    for (const inner of [false, true]) {
      slowly(inner ? 'inner' : '');
      const ctl = new AbortController();
      const run = prepareSubmodules(mine, state, { fetch: true, signal: ctl.signal }).catch((e: Error) => e);
      await waits();
      ctl.abort(new Error('stopped by you'));
      await run;
      rmSync(hold, { force: true });
      assert.deepEqual([theirs.map((f) => existsSync(f) && readFileSync(f, 'utf8')), git(inside, 'log', '-1', '--format=%s'), findSubmodules(mine).missing.map((m) => m.path)], [['mine\n', 'mine\n'], 'mine', inner ? [] : ['ext/lib']]);
    }
  });

  it('a server that is silent, and the person puts the library there themselves: neither Stop nor the time limit takes it away', { timeout: 100_000 }, async () => {
    const { lib, app } = program();
    const silent = await silentServer();
    try {
      // (another copy of the project, where it is all there)
      const other = tmpProject({}, { prefix: 'k-sub-other-' });
      git(other, 'clone', '-q', '--recurse-submodules', app, '.');
      for (const n of names(join(other, 'ext/lib'))) old(join(other, 'ext/lib', n));
      const url = `git://127.0.0.1:${silent.port}/lib`;
      git(app, 'config', '-f', '.gitmodules', 'submodule.ext/lib.url', url);
      commit(app, {}, 'moved to another server');
      const kept = (dir: string) => [git(dir, 'log', '-1', '--format=%s %D'), readFileSync(join(dir, 'a.c'), 'utf8')];
      /** their own clone, with a commit and a change of theirs */
      const own = () => {
        const d = join(tmpProject({}, { prefix: 'k-sub-own-' }), 'lib');
        git(lib, 'clone', '-q', lib, d);
        git(d, 'checkout', '-q', '-b', 'mine');
        commit(d, { 'mine.c': 'int mine;\n' }, 'mine');
        writeFileSync(join(d, 'a.c'), 'int changed;\n');
        for (const n of names(d)) old(join(d, n));
        return d;
      };
      for (const how of ['Stop', 'the time limit']) for (const what of ['moved', 'cloned', 'begun', 'copied', 'emptied'] as const) {
        const mine = tmpProject({}, { prefix: 'k-sub-mine-' });
        git(mine, 'clone', '-q', app, '.');
        const [dir, store] = [join(mine, 'ext/lib'), join(mine, '.git/modules/ext/lib')];
        const theirs = own();
        const put = (from: string) => { rmSync(dir, { recursive: true, force: true }); renameSync(from, dir); };
        // (there before: their repository, and no file of it checked out yet)
        if (what === 'begun') {
          git(theirs, 'stash', '-q');
          names(theirs).forEach((n) => rmSync(join(theirs, n), { recursive: true }));
          put(theirs);
          git(dir, 'remote', 'set-url', 'origin', url);
          git(dir, 'update-ref', '-d', 'refs/remotes/origin/main');
          commit(lib, { 'z.c': `int ${how.length};\n` }, 'newer');
          git(mine, 'update-index', '--cacheinfo', `160000,${git(lib, 'rev-parse', 'HEAD')},ext/lib`);
        }
        // (there before, for long: git's store of it, and the person has emptied its folder)
        if (what === 'emptied') {
          git(mine, 'config', 'submodule.ext/lib.url', pathToFileURL(lib).href);
          git(mine, 'submodule', '--quiet', 'update', '--init', '--recursive');
          names(dir).forEach((n) => rmSync(join(dir, n), { recursive: true }));
          old(join(store, 'index'));
          for (const at of [mine, dir]) git(at, 'config', at === mine ? 'submodule.ext/lib.url' : 'remote.origin.url', url);
          commit(lib, { 'z.c': `int ${how.length}0;\n` }, 'newer');
          git(mine, 'update-index', '--cacheinfo', `160000,${git(lib, 'rev-parse', 'HEAD')},ext/lib`);
        }
        silent.begin();
        const ctl = new AbortController();
        const run = prepareSubmodules(mine, tmpProject({}, { prefix: 'k-sub-state-' }), { fetch: true, signal: ctl.signal, ...(how === 'Stop' ? {} : { timeoutMs: 4000 }) }).catch((e: Error) => e);
        await until(silent.asked, 'the server');
        if (what === 'moved') put(theirs);
        // (git at work there by hand: its lock)
        if (what === 'cloned') { put(theirs); writeFileSync(join(dir, '.git/index.lock'), ''); }
        // (as it is in the other copy: its .git names the store git is just making here. Into the folder as it is: git works in it, and Windows does not let go of it)
        if (what === 'copied' || what === 'emptied') cpSync(join(other, 'ext/lib'), dir, { recursive: true, preserveTimestamps: true });
        if (how === 'Stop') ctl.abort(new Error('stopped by you'));
        await run;
        silent.end();
        const at = `${what}, ${how}`;
        if (what === 'copied') assert.deepEqual([names(dir), existsSync(store), git(mine, 'status', '--porcelain')], [LIB, false, ''], at);
        else if (what === 'emptied') assert.deepEqual([names(dir), existsSync(store), git(dir, 'status', '--porcelain')], [LIB, true, ''], at);
        else if (what === 'begun') assert.deepEqual([names(dir), git(dir, 'log', '-1', '--format=%s', 'mine'), git(dir, 'stash', 'list').length > 0], [[], 'mine', true], at);
        else assert.deepEqual([kept(dir), existsSync(store), existsSync(join(dir, '.git/index.lock'))], [['mine HEAD -> mine', 'int changed;\n'], false, what === 'cloned'], at);
      }
      assert.equal(silent.late(), 0, 'nothing of git goes on after it was stopped');
    } finally {
      silent.close();
    }
  });

  it('the first library is cloned, the server of the second one is silent: what the person puts into the first one stays as they put it, also at the next message', { timeout: 60_000 }, async () => {
    const { lib, app } = program();
    const silent = await silentServer();
    try {
      git(app, 'submodule', '--quiet', 'add', pathToFileURL(lib).href, 'ext/two');
      git(app, 'config', '-f', '.gitmodules', 'submodule.ext/two.url', `git://127.0.0.1:${silent.port}/two`);
      commit(app, {}, 'two');
      // (their own copy, with a change: as old as it is, or written just now)
      for (const keeps of [false, true]) {
        const theirs = tmpProject({ 'a.c': 'int changed;\n', 'mine.c': 'int mine;\n' }, { prefix: 'k-sub-own-' });
        for (const n of names(theirs)) old(join(theirs, n));
        const mine = tmpProject({}, { prefix: 'k-sub-mine-' });
        const state = tmpProject({}, { prefix: 'k-sub-state-' });
        git(mine, 'clone', '-q', app, '.');
        const dir = join(mine, 'ext/lib');
        const has = () => [names(dir), readFileSync(join(dir, 'a.c'), 'utf8')];
        const stopped = async (then = () => {}) => {
          silent.begin();
          const ctl = new AbortController();
          const run = prepareSubmodules(mine, state, { fetch: true, signal: ctl.signal }).catch((e: Error) => e);
          await until(silent.asked, 'the server');
          then();
          ctl.abort(new Error('stopped by you'));
          await run;
          silent.end();
        };
        await stopped(() => {
          assert.ok(existsSync(join(mine, '.git/modules/ext/lib/packed-refs')), 'the first one is cloned');
          cpSync(theirs, dir, { recursive: true, preserveTimestamps: keeps });
        });
        assert.deepEqual(has(), [['a.c', 'mine.c'], 'int changed;\n'], `Stop, ${keeps}`);
        await stopped();
        assert.deepEqual(has(), [['a.c', 'mine.c'], 'int changed;\n'], `the next message, ${keeps}`);
      }
      assert.equal(silent.late(), 0, 'nothing of git goes on after it was stopped');
    } finally {
      silent.close();
    }
  });

  it('a file of the person\'s in a library that is half written stays, and the library is made whole at the next message', { timeout: 60_000 }, async () => {
    const { app } = program();
    const mine = tmpProject({}, { prefix: 'k-sub-mine-' });
    const state = tmpProject({}, { prefix: 'k-sub-state-' });
    git(mine, 'clone', '-q', app, '.');
    const ctl = new AbortController();
    slowly();
    const run = prepareSubmodules(mine, state, { fetch: true, signal: ctl.signal }).catch((e: Error) => e);
    await waits();
    const file = join(mine, 'ext/lib/local.properties');
    writeFileSync(file, 'mine\n');
    old(file);
    ctl.abort(new Error('stopped by you'));
    await run;
    rmSync(hold, { force: true });
    assert.equal(readFileSync(file, 'utf8'), 'mine\n');
    const s = await prepareSubmodules(mine, state, { fetch: true });
    assert.deepEqual([s?.missing, s?.error, names(join(mine, 'ext/lib'))], [[], undefined, [...LIB, 'local.properties'].sort()]);
    assert.equal(readFileSync(file, 'utf8'), 'mine\n');
  });

  it('a library that goes to its new commit in the person\'s folder and takes too long: git gives its lock back', { skip: process.platform === 'win32', timeout: 60_000 }, async () => {
    const { lib, app } = program();
    const mine = tmpProject({}, { prefix: 'k-sub-mine-' });
    git(mine, 'clone', '-q', '--recurse-submodules', app, '.');
    commit(lib, { 'm.slow': 'm2\n' }, 'lib 2');
    const dir = join(mine, 'ext/lib');
    git(dir, 'fetch', '-q', 'origin');
    git(mine, 'update-index', '--cacheinfo', `160000,${git(lib, 'rev-parse', 'HEAD')},ext/lib`);
    slowly();
    const r = await new GitRepo(mine).git(['submodule', 'update', '--init', '--no-fetch', '--quiet', '--', 'ext/lib'], { allowFail: true, timeoutMs: 1500 });
    rmSync(hold, { force: true });
    assert.deepEqual([r.ended, existsSync(join(mine, '.git/modules/ext/lib/index.lock'))], [true, false]);
    assert.equal((await new GitRepo(mine).submodules()).error, undefined);
    assert.equal(git(dir, 'rev-parse', 'HEAD'), git(lib, 'rev-parse', 'HEAD'));
  });

  it('stopped, and what was written of a large library is still taken away: the next message waits for that, then fetches it', { timeout: 60_000 }, async () => {
    const { app } = program();
    const mine = tmpProject({}, { prefix: 'k-sub-mine-' });
    const state = tmpProject({}, { prefix: 'k-sub-state-' });
    git(mine, 'clone', '-q', app, '.');
    // (git in the submodule's own folder that goes on after a stop, as the taking away does)
    let over = () => {};
    const work = new Promise<void>((ok) => (over = ok));
    mkdirSync(join(mine, 'ext/lib'), { recursive: true });
    writeFileSync(join(mine, 'ext/lib/left.c'), 'half\n');
    await assert.rejects(lasting(join(mine, 'ext/lib'), work, AbortSignal.abort(new Error('stopped by you'))), /stopped by you/);
    let next: Awaited<ReturnType<typeof prepareSubmodules>>;
    const run = prepareSubmodules(mine, state, { fetch: true }).then((r) => (next = r));
    await wait(300);
    assert.equal(next, undefined);
    // (git in a folder over it, a repository of its own or Kurultay's home, does not wait for that)
    await new GitRepo(mine).git(['rev-parse', 'HEAD']);
    assert.equal(next, undefined);
    rmSync(join(mine, 'ext/lib/left.c'));
    over();
    await run;
    assert.deepEqual([next!.missing, next!.error], [[], undefined]);
    whole(mine);
    // (no longer than Stop is waited for)
    await assert.rejects(lasting(mine, new Promise(() => {}), AbortSignal.abort(new Error('stopped by you'))), /stopped by you/);
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(new Error('stopped again')), 200);
    await assert.rejects(prepareSubmodules(mine, state, { fetch: true, signal: ctl.signal }), /stopped again/);
  });

  it('a file where .gitmodules names a library: git says so, and the file stays', { timeout: 60_000 }, async () => {
    const mine = tmpProject({}, { prefix: 'k-sub-mine-' });
    git(mine, 'init', '-q', '-b', 'main');
    commit(mine, { 'vendor/lib': '../elsewhere', '.gitmodules': '[submodule "lib"]\n\tpath = vendor/lib\n\turl = https://localhost/lib\n' }, 'a link now');
    for (const signal of [undefined, AbortSignal.abort(new Error('stopped by you'))]) {
      const s = await prepareSubmodules(mine, tmpProject({}, { prefix: 'k-sub-state-' }), { fetch: true, signal }).catch((e: Error) => e.message);
      if (signal) assert.equal(s, 'stopped by you');
      else assert.deepEqual([(s as { error?: string }).error, (s as { missing: unknown[] }).missing.length], ['git checked out nothing for them', 1]);
      assert.equal(readFileSync(join(mine, 'vendor/lib'), 'utf8'), '../elsewhere');
    }
  });

  it('what was fetched in part is fetched again; what a clone leaves out stays out; a folder that is a library no more keeps its files', { timeout: 100_000 }, async () => {
    const { lib, app } = program();
    const dir = join(process.env.KURULTAY_HOME!, 'repos', 'parts');
    const repo = new GitRepo(dir);
    await repo.sync(app);
    await repo.submodules();
    commit(lib, { 'z.c': 'int z2;\n', 'new.c': 'int n;\n' }, 'lib 2');
    const want = git(lib, 'rev-parse', 'HEAD');
    git(join(app, 'ext/lib'), 'pull', '-q', '--no-recurse-submodules', 'origin', 'main');
    commit(app, {}, 'app 2');
    await repo.sync(app);
    git(dir, 'checkout', '-q', 'origin/main');
    // (the connection was lost after the commit itself: git writes down each as it comes)
    const half = execFileSync('git', ['cat-file', 'commit', want], { cwd: lib });
    assert.equal(fed(join(dir, 'ext/lib'), half, 'hash-object', '-t', 'commit', '-w', '--stdin', '--literally'), want);
    const away = `${lib}-away`;
    renameSync(lib, away);
    const r = await repo.submodules();
    assert.match(r.error ?? '', /lib/);
    assert.deepEqual([names(join(dir, 'ext/lib')), git(join(dir, 'ext/lib'), 'status', '--porcelain')], [LIB, '']);
    renameSync(away, lib);
    assert.deepEqual(await repo.submodules(), { paths: ['ext/lib'] });
    assert.deepEqual([git(join(dir, 'ext/lib'), 'rev-parse', 'HEAD'), readFileSync(join(dir, 'ext/lib/new.c'), 'utf8').trim(), git(dir, 'status', '--porcelain')], [want, 'int n;', '']);

    // a second library, left out by `submodule.active`; the first has a .gitmodules that names a folder of its own files
    const [big, main] = ['big', 'main'].map((n) => { const d = tmpProject({}, { prefix: `k-sub-${n}-` }); git(d, 'init', '-q', '-b', 'main'); return d; }) as [string, string];
    commit(big, { 'm.slow': 'big\n', 'b.c': 'int b;\n', '.gitattributes': '*.slow filter=slow\n' }, 'big');
    commit(lib, { 'vendor/x/x.c': 'int x;\n', '.gitmodules': `${readFileSync(join(lib, '.gitmodules'), 'utf8')}[submodule "vendor/x"]\n\tpath = vendor/x\n\turl = ${pathToFileURL(big).href}\n[submodule "gone"]\n\tpath = gone\n\turl = ${pathToFileURL(big).href}\n` }, 'vendor');
    for (const [from, at] of [[lib, 'a'], [big, 'b']] as const) git(main, 'submodule', '--quiet', 'add', pathToFileURL(from).href, at);
    git(main, 'commit', '-qm', 'main');
    const mine = tmpProject({}, { prefix: 'k-sub-mine-' });
    git(mine, 'clone', '-q', '--recurse-submodules=a', '--no-checkout', main, '.');
    git(mine, 'checkout', '-q', 'main');
    renameSync(big, `${big}-away`);
    assert.deepEqual(await new GitRepo(mine).submodules(), { paths: ['a', 'b'] });
    assert.deepEqual([names(join(mine, 'a')).includes('vendor'), names(join(mine, 'b')), readdirSync(join(mine, 'b'))], [true, [], []]);
    renameSync(`${big}-away`, big);

    // stopped in the second one, when the first is there already
    git(mine, 'config', '--unset-all', 'submodule.active');
    rmSync(join(mine, 'a'), { recursive: true });
    rmSync(join(mine, '.git/modules'), { recursive: true });
    mkdirSync(join(mine, 'a'));
    const ctl = new AbortController();
    slowly('big');
    const run = prepareSubmodules(mine, tmpProject({}, { prefix: 'k-sub-state-' }), { fetch: true, signal: ctl.signal }).catch((e: Error) => e);
    await waits();
    ctl.abort(new Error('stopped by you'));
    await run;
    rmSync(hold, { force: true });
    assert.deepEqual([names(join(mine, 'b')), names(join(mine, 'a/vendor/x')), existsSync(join(mine, 'a/gone')), git(join(mine, 'a'), 'status', '--porcelain')], [[], ['x.c'], false, '']);
  });

  it('a clone stays when git cannot be started', async () => {
    const { app } = program();
    const dir = join(process.env.KURULTAY_HOME!, 'repos', 'kept');
    await new GitRepo(dir).sync(app);
    git(dir, 'branch', 'mine');
    const path = process.env.PATH;
    process.env.PATH = tmpProject({}, { prefix: 'k-sub-path-' });
    try {
      await assert.rejects(new GitRepo(dir).sync(app));
    } finally {
      process.env.PATH = path;
    }
    assert.match(git(dir, 'branch', '--list', 'mine'), /mine/);
  });
});
