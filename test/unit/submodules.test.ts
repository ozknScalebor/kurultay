import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, it } from 'node:test';
import { findSubmodules, gitReason, missingCodeNote, parseGitmodules, prepareSubmodules, readSubmoduleState, runGit, stripArchitectureNote, syncArchitectureNote } from '../../src/analyze/submodules.js';
import { tmpProject } from '../helpers.js';

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const commit = (cwd: string, msg: string) => git(cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', msg);

/** git refuses file:// submodules unless allowed (https ones need nothing) */
async function allowFile<T>(fn: () => Promise<T>): Promise<T> {
  const prev = { c: process.env.GIT_CONFIG_COUNT, k: process.env.GIT_CONFIG_KEY_0, v: process.env.GIT_CONFIG_VALUE_0 };
  Object.assign(process.env, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'protocol.file.allow', GIT_CONFIG_VALUE_0: 'always' });
  try {
    return await fn();
  } finally {
    for (const [k, v] of [['GIT_CONFIG_COUNT', prev.c], ['GIT_CONFIG_KEY_0', prev.k], ['GIT_CONFIG_VALUE_0', prev.v]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

describe('submodules', () => {
  it('reads .gitmodules: paths, urls, comments, CRLF, quotes and Windows separators', () => {
    const mods = parseGitmodules('# deps\r\n[submodule "ext/glfw"]\r\n\tpath = ext/glfw\r\n\turl = https://github.com/glfw/glfw.git\r\n[submodule "eigen"]\n  path = "ext\\eigen/"\n  url=https://gitlab.com/libeigen/eigen.git\n; a comment\n[core]\n\tpath = not-a-submodule\n[submodule "bad"]\n\tpath = ../outside\n');
    assert.deepEqual(mods, [
      { name: 'ext/glfw', path: 'ext/glfw', url: 'https://github.com/glfw/glfw.git' },
      { name: 'eigen', path: 'ext/eigen', url: 'https://gitlab.com/libeigen/eigen.git' },
    ]);
  });

  it('a folder that is missing, empty or holds only .git is not checked out; nested ones are found', () => {
    const root = tmpProject({
      '.gitmodules': '[submodule "a"]\n\tpath = ext/a\n\turl = u/a\n[submodule "b"]\n\tpath = ext/b\n[submodule "c"]\n\tpath = ext/c\n[submodule "d"]\n\tpath = ext/d\n',
      'ext/b/.git': 'gitdir: ../../.git/modules/b\n',
      'ext/c/src/c.c': 'int c;\n',
      'ext/c/.gitmodules': '[submodule "inner"]\n\tpath = third/inner\n',
    });
    mkdirSync(join(root, 'ext', 'd'));
    const r = findSubmodules(root);
    assert.deepEqual(r.all.map((m) => m.path), ['ext/a', 'ext/b', 'ext/c', 'ext/c/third/inner', 'ext/d']);
    assert.deepEqual(r.missing.map((m) => m.path), ['ext/a', 'ext/b', 'ext/c/third/inner', 'ext/d']);
    assert.deepEqual(findSubmodules(tmpProject({ 'a.c': '' })), { all: [], missing: [] });
  });

  it('fetches the missing ones with git; the ones that are here keep their commit', async () => {
    await allowFile(async () => {
      const base = tmpProject({});
      const lib = join(base, 'lib');
      mkdirSync(lib);
      git(lib, 'init', '-q', '-b', 'main');
      writeFileSync(join(lib, 'util.c'), 'int util(void) { return 1; }\n');
      git(lib, 'add', '.');
      commit(lib, 'lib');
      const app = join(base, 'app');
      mkdirSync(app);
      git(app, 'init', '-q', '-b', 'main');
      writeFileSync(join(app, 'main.c'), 'int main(void) { return 0; }\n');
      git(app, 'submodule', 'add', '-q', pathToFileURL(lib).href, 'ext/lib');
      commit(app, 'app');
      // a fresh clone without --recursive: the submodule's folder is empty
      const copy = join(base, 'copy');
      git(base, 'clone', '-q', app, copy);
      assert.deepEqual(findSubmodules(copy).missing.map((m) => m.path), ['ext/lib']);
      const state = join(copy, '.kurultay');
      mkdirSync(state);
      const s = await prepareSubmodules(copy, state, { fetch: true });
      assert.deepEqual(s?.missing, []);
      assert.equal(s?.error, undefined);
      assert.equal(readFileSync(join(copy, 'ext', 'lib', 'util.c'), 'utf8').replace(/\r\n/g, '\n'), 'int util(void) { return 1; }\n');
      assert.equal(missingCodeNote(state), '', 'nothing to tell when every submodule is here');
    });
  });

  it('a submodule that cannot be fetched: the reason is kept and told to the analysis and the agent', async () => {
    const root = tmpProject({ '.gitmodules': '[submodule "gone"]\n\tpath = ext/gone\n\turl = file:///nowhere/gone.git\n', 'main.c': 'int main;\n' }, { git: true });
    const state = join(root, '.kurultay');
    mkdirSync(state);
    writeFileSync(join(state, 'ARCHITECTURE.md'), '# Architecture\n\nA program.\n');
    const s = await prepareSubmodules(root, state, { fetch: true });
    assert.deepEqual(s?.missing.map((m) => m.path), ['ext/gone']);
    assert.ok(s?.error && s.error.length > 3, s?.error);
    assert.deepEqual(readSubmoduleState(state)?.missing, s?.missing);
    const note = missingCodeNote(state);
    assert.match(note, /^These git submodules are not checked out/);
    assert.match(note, /- ext\/gone \(file:\/\/\/nowhere\/gone\.git\)/);
    assert.match(note, /Do not try to fetch, download or recreate them/);
    // the analysis says it, once, at the end; the agent gets the architecture without it (and the note on its own)
    const arch = readFileSync(join(state, 'ARCHITECTURE.md'), 'utf8');
    assert.match(arch, /## Code Not Present Here[\s\S]*ext\/gone/);
    syncArchitectureNote(state);
    assert.equal(readFileSync(join(state, 'ARCHITECTURE.md'), 'utf8'), arch, 'written once');
    assert.equal(stripArchitectureNote(arch).trim(), '# Architecture\n\nA program.');
    // the code arrives: the section and the note go
    mkdirSync(join(root, 'ext', 'gone'), { recursive: true });
    writeFileSync(join(root, 'ext', 'gone', 'g.c'), 'int g;\n');
    await prepareSubmodules(root, state);
    assert.equal(missingCodeNote(state), '');
    assert.equal(readFileSync(join(state, 'ARCHITECTURE.md'), 'utf8'), '# Architecture\n\nA program.\n');
    // no .gitmodules: no state at all
    const plain = tmpProject({ 'a.c': '' });
    mkdirSync(join(plain, '.kurultay'));
    assert.equal(await prepareSubmodules(plain, join(plain, '.kurultay'), { fetch: true }), undefined);
    assert.equal(existsSync(join(plain, '.kurultay', 'submodules.json')), false);
  });

  it('a folder that is not a git clone (a zip) cannot fetch: it says so', async () => {
    const root = tmpProject({ '.gitmodules': '[submodule "x"]\n\tpath = x\n\turl = https://example.invalid/x.git\n' });
    const state = join(root, '.kurultay');
    mkdirSync(state);
    const s = await prepareSubmodules(root, state, { fetch: true });
    assert.deepEqual(s?.missing.map((m) => m.path), ['x']);
    assert.match(s?.error ?? '', /not a git repository/i);
    assert.equal(gitReason('Cloning into x...\nfatal: unable to access x\nfatal: clone of x failed'), 'fatal: unable to access x fatal: clone of x failed');
  });

  it('a git that takes too long is ended at its time limit, a stopped one at once: each says why', async () => {
    const root = tmpProject({});
    const slow = ['-c', 'alias.slow=!sleep 3', 'slow'];
    const t0 = Date.now();
    const [late, stopped, never] = await Promise.all([
      runGit(root, slow, { timeoutMs: 300 }),
      runGit(root, slow, { signal: AbortSignal.timeout(300) }),
      runGit(root, slow, { signal: AbortSignal.abort() }),
    ]);
    assert.ok(Date.now() - t0 < 2500, 'none was waited for');
    assert.deepEqual([late.code, stopped.code, never.code], [-1, -1, -1]);
    assert.match(late.out, /no answer in/);
    assert.deepEqual([stopped.out, never.out], ['stopped', 'stopped']);
  });
});
