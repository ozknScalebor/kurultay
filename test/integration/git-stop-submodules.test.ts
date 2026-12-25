import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { findSubmodules, prepareSubmodules } from '../../src/analyze/submodules.js';
import { GitRepo } from '../../src/integrations/gitlab.js';
import { tmpProject } from '../helpers.js';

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
  /** files with this in their name are written slowly: git waits in the middle of its checkout as long as `hold` is there */
  before(() => {
    const dir = tmpProject({}, { prefix: 'k-sub-hold-' }).replace(/\\/g, '/');
    hold = `${dir}/hold`;
    writeFileSync(`${dir}/slow.sh`, `cat\nif [ -f '${hold}' ]; then : > '${hold}.waits'; while [ -f '${hold}' ]; do sleep 0.05; done; fi\n`);
    const set = { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'protocol.file.allow', GIT_CONFIG_VALUE_0: 'always', GIT_CONFIG_KEY_1: 'filter.slow.smudge', GIT_CONFIG_VALUE_1: `sh '${dir}/slow.sh'`, KURULTAY_HOME: tmpProject({}, { prefix: 'k-sub-home-' }) };
    for (const [k, v] of Object.entries(set)) { env[k] = process.env[k]; process.env[k] = v; }
  });
  after(() => {
    rmSync(hold, { force: true });
    for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  });
  const slowly = () => { rmSync(`${hold}.waits`, { force: true }); writeFileSync(hold, ''); };
  const waits = () => until(() => existsSync(`${hold}.waits`), 'the checkout');

  /** a program with the library `lib`, which has the library `inner` */
  const program = () => {
    const [inner, lib, app] = ['inner', 'lib', 'app'].map((n) => { const d = tmpProject({}, { prefix: `k-sub-${n}-` }); git(d, 'init', '-q', '-b', 'main'); return d; }) as [string, string, string];
    commit(inner, { 'a.c': 'int a;\n', 'm.slow': 'm\n', 'z.c': 'int z;\n', '.gitattributes': '*.slow filter=slow\n' }, 'inner');
    commit(lib, { 'a.c': 'int a;\n', 'm.slow': 'm\n', 'z.c': 'int z;\n', '.gitattributes': '*.slow filter=slow\n' }, 'lib');
    git(lib, 'submodule', '--quiet', 'add', pathToFileURL(inner).href, 'deps/inner');
    git(lib, 'commit', '-qm', 'inner');
    commit(app, { 'main.c': 'int main;\n' }, 'app');
    git(app, 'submodule', '--quiet', 'add', pathToFileURL(lib).href, 'ext/lib');
    git(app, 'commit', '-qm', 'lib');
    return { inner, lib, app };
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
      assert.ok(Date.now() - t0 < 6000, `${Date.now() - t0} ms`);
      rmSync(hold, { force: true });
    };
    slowly();
    await stopped();
    assert.deepEqual([names(join(mine, 'ext/lib')), existsSync(join(mine, 'ext/lib')), existsSync(join(mine, 'ext/lib/.git')), git(mine, 'status', '--porcelain')], [[], true, false, '']);
    assert.equal(existsSync(join(mine, '.git/modules/ext/lib')), false, 'nor what git keeps of it');
    assert.equal(names(mine).includes('.kurultay-trash'), false);
    // the library is written, the one in it is broken off
    slowly();
    const ctl = new AbortController();
    const run = prepareSubmodules(mine, state, { fetch: true, signal: ctl.signal }).catch((e: Error) => e);
    await waits();
    rmSync(`${hold}.waits`);
    rmSync(hold);
    await until(() => existsSync(join(mine, 'ext/lib/deps/inner/a.c')) || !!slowlyAgain(mine), 'the inner one');
    await waits();
    ctl.abort(new Error('stopped by you'));
    await run;
    rmSync(hold, { force: true });
    assert.deepEqual([names(join(mine, 'ext/lib')), names(join(mine, 'ext/lib/deps/inner')), git(join(mine, 'ext/lib'), 'status', '--porcelain')], [LIB, [], '']);
    const s = await prepareSubmodules(mine, state, { fetch: true });
    assert.deepEqual([s?.missing, s?.error], [[], undefined]);
    whole(mine);
  });
  /** (held again as soon as the first file of the library's checkout is through: the next one held is the inner library's) */
  const slowlyAgain = (mine: string) => {
    if (existsSync(join(mine, 'ext/lib/z.c')) && !existsSync(hold)) writeFileSync(hold, '');
    return false;
  };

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
});
