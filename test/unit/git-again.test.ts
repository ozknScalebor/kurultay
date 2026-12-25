import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { changedWithStatus } from '../../src/agents/jira-run.js';
import { prepareSubmodules } from '../../src/analyze/submodules.js';
import { gitStatus } from '../../src/desktop/git-panel.js';
import { git as reviewGit } from '../../src/desktop/local-review.js';
import { GitRepo, windowsTls } from '../../src/integrations/gitlab.js';
import { codeAt, remoteOf } from '../../src/integrations/jira-worker.js';
import { mapChange } from '../../src/review/change-map.js';
import { parseDiff } from '../../src/review/diff.js';
import { gitAgain, gitNow } from '../../src/util/git-again.js';
import { eachRefusedOnce, refusedText } from '../git-refused.js';
import { tmpProject } from '../helpers.js';

/** Windows refuses a repository's config to git while another git process writes it: such a command is asked again. */

const run = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
/** a repository with one commit */
function repo(files: Record<string, string>): string {
  const root = tmpProject(files, { git: true, prefix: 'k-again-' });
  run(root, 'add', '-A');
  run(root, 'commit', '-qm', 'one');
  return root;
}
/** with these settings in git's environment ("'name'='value'") */
async function withSettings<T>(settings: string, fn: () => Promise<T>): Promise<T> {
  const was = process.env.GIT_CONFIG_PARAMETERS;
  process.env.GIT_CONFIG_PARAMETERS = settings;
  try {
    return await fn();
  } finally {
    if (was === undefined) delete process.env.GIT_CONFIG_PARAMETERS;
    else process.env.GIT_CONFIG_PARAMETERS = was;
  }
}
/** what gitAgain makes of these answers, one after another */
async function answers(...of: Array<[code: number, stderr: string]>) {
  let n = 0;
  const r = await gitAgain(async () => ({ code: of[Math.min(n, of.length - 1)][0], stderr: of[Math.min(n++, of.length - 1)][1] }));
  return { ...r, asked: n };
}

describe('git that could not read the config is asked again', () => {
  it('until it answers; its own answer counts, a failure too', async () => {
    const no: [number, string] = [128, refusedText('C:\\work\\app')];
    assert.deepEqual(await answers(no, no, no, [0, '']), { code: 0, stderr: '', asked: 4 });
    assert.deepEqual(await answers(no, [1, 'fatal: a real one']), { code: 1, stderr: 'fatal: a real one', asked: 2 });
    // (git config --get ends with 1, as for a name that is not there)
    assert.equal((await answers([1, `warning: unable to access 'C:/work/app/.git/config': Permission denied`], [0, ''])).asked, 2);
  });

  it('the config of the person or of a work tree, and git in another language', async () => {
    for (const line of [
      `warning: unable to access 'C:/Users/dev/.gitconfig': Permission denied`,
      `fatal: unable to access 'D:/app/.git/worktrees/x/config.worktree': Permission denied`,
      `uyarı: 'D:/app/.git/config' erişilemiyor: Permission denied`,
      `Warnung: Konnte nicht auf „D:/app/.git/config“ zugreifen: Permission denied`,
      `avertissement : impossible d'accéder à « D:/app/.git/config » : Permission denied`,
    ]) assert.equal((await answers([128, line], [0, ''])).asked, 2, line);
  });

  it('nothing else is: an answer that came with the warning, a file of the project, a key the server refuses', async () => {
    for (const [code, text] of [
      [0, refusedText()],
      [128, `error: open("src/config.ts"): Permission denied\nfatal: adding files failed`],
      [128, `warning: could not open directory 'config/': Permission denied`],
      [128, 'git@git.company.local: Permission denied (publickey).\nfatal: Could not read from remote repository.'],
      [128, 'fatal: not a git repository (or any of the parent directories): .git'],
    ] as Array<[number, string]>) assert.equal((await answers([code, text])).asked, 1, text);
  });

  it('refused for good: said after about a second', async () => {
    const from = Date.now();
    const r = await answers([128, refusedText()]);
    assert.deepEqual([r.code, r.asked, r.stderr], [128, 6, refusedText()]);
    assert.ok(Date.now() - from >= 700, `${Date.now() - from} ms`);
  });
});

describe('every git command of the app is', () => {
  it('the one that asks which certificates the person chose', async () => {
    // (asked once in a run – before a clone in this file does)
    const { r, refused } = await withSettings("'http.sslBackend'='openssl'", () => eachRefusedOnce(() => windowsTls('win32')));
    assert.deepEqual([r, refused], [[], ['config --get http.sslBackend']]);
  });

  it('the Git panel\'s look and the changed files', async () => {
    const root = repo({ 'a.txt': 'one\n' });
    writeFileSync(join(root, 'a.txt'), 'two\n');
    const { r, refused } = await eachRefusedOnce(async () => [await gitStatus(root), await changedWithStatus(root)] as const);
    assert.deepEqual([r[0].repo && r[0].files.map((f) => f.path), r[0].repo && r[0].commits.map((c) => c.subject), r[1]], [['a.txt'], ['one'], [{ path: 'a.txt', status: 'M' }]]);
    assert.equal(refused.length, 8, refused.join('\n'));
  });

  it('those that are waited for on the spot', async () => {
    const root = repo({ 'a.txt': 'one\n' });
    run(root, 'remote', 'add', 'company', 'https://git.company.local/app.git');
    const sha = run(root, 'rev-parse', 'HEAD');
    writeFileSync(join(root, 'a.txt'), 'two\n');
    await eachRefusedOnce(async () => {
      assert.equal(remoteOf(root), 'https://git.company.local/app.git');
      assert.equal(codeAt(root, { path: 'a.txt', line: 1, sha }), '» 1 | one\n  2 | ', 'as it was at the commit');
    });
    assert.deepEqual([gitNow(root, ['rev-parse', 'HEAD']).code, gitNow(root, ['rev-parse', '--verify', '-q', 'nothing']).code, gitNow(join(root, 'gone'), ['status']).code], [0, 1, 1]);
  });

  it('a review\'s', async () => {
    const root = repo({ 'src/Cart.java': 'class Cart {\n  int total() { return 1; }\n}\n', 'src/Shop.java': 'class Shop {\n  int a(Cart c) { return c.total(); }\n}\n' });
    writeFileSync(join(root, 'src/Cart.java'), 'class Cart {\n  int total(int tax) { return 1 + tax; }\n}\n');
    await eachRefusedOnce(async () => {
      const d = await reviewGit(root, ['diff', '--unified=3', 'HEAD']);
      assert.equal(d.code, 0, d.stderr);
      const m = await mapChange({ root, files: parseDiff(d.stdout), before: async (p) => run(root, 'show', `HEAD:${p}`) });
      assert.deepEqual(m.cards.map((c) => [c.name, c.uses.map((u) => u.path)]), [['total', ['src/Shop.java']]]);
    });
  });

  it('the one that reads the contents of many files', async () => {
    const root = repo({ 'a.txt': 'one\n', 'b.txt': 'two\n' });
    const { r, refused } = await eachRefusedOnce(async () => {
      const all: Array<string | undefined> = [];
      for await (const b of new GitRepo(root).contents('HEAD', ['a.txt', 'gone.txt', 'b.txt'])) all.push(b?.toString());
      return all;
    });
    assert.deepEqual([r, refused.map((c) => c.split(' ').slice(-2).join(' '))], [['one\n', undefined, 'two\n'], ['cat-file --batch']]);
  });

  it('the one that brings submodules', () => withSettings("'protocol.file.allow'='always'", async () => {
    const app = repo({ 'main.c': 'int main;\n' });
    run(app, 'submodule', 'add', '-q', pathToFileURL(repo({ 'util.c': 'int util;\n' })).href, 'ext/lib');
    run(app, 'commit', '-qm', 'two');
    const copy = tmpProject({}, { prefix: 'k-again-' });
    run(copy, 'clone', '-q', app, '.');
    const state = tmpProject({}, { prefix: 'k-again-' });
    const { r } = await eachRefusedOnce(() => prepareSubmodules(copy, state, { fetch: true }));
    assert.deepEqual([r?.missing, r?.error], [[], undefined]);
  }));
});

describe('what refuses it to others', () => {
  it('the shared clone\'s config is written only when something in it changes', async () => {
    const [server, moved] = [repo({ 'a.txt': 'one\n' }), repo({ 'a.txt': 'one\n' })].map((d) => pathToFileURL(d).href);
    const dir = join(tmpProject({}, { prefix: 'k-again-' }), 'clone');
    const clone = new GitRepo(dir);
    await clone.sync(server);
    const config = join(dir, '.git', 'config');
    // (git writes a new file and puts it in the place of the old one)
    const file = () => statSync(config).ino;
    const was = file();
    await clone.sync(server);
    assert.equal(file(), was, 'the same file');
    await clone.sync(moved);
    assert.equal(run(dir, 'remote', 'get-url', 'origin'), moved);
    if (process.platform === 'win32') {
      // a clone of an earlier version
      run(dir, 'config', '--unset', 'core.longpaths');
      await clone.sync(moved);
      assert.equal(run(dir, 'config', '--local', 'core.longpaths'), 'true');
    }
  });

  it('on Windows: a look at a repository whose config is held answers once it is free', { skip: process.platform !== 'win32' }, async () => {
    const root = repo({ 'a.txt': 'one\n' });
    const config = join(root, '.git', 'config');
    // open and shared with nobody, until a line comes in
    const holder = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$f = [System.IO.File]::Open('${config.replace(/'/g, "''")}', 'Open', 'Read', 'None'); Write-Output held; [Console]::In.ReadLine() | Out-Null; $f.Close(); Write-Output free; Start-Sleep -Seconds 5`], { stdio: ['pipe', 'pipe', 'inherit'] });
    try {
      await new Promise<void>((resolve, reject) => {
        holder.stdout.on('data', (d: Buffer) => (/held/.test(String(d)) ? resolve() : undefined));
        holder.once('exit', (c) => reject(new Error(`the holder ended (${c})`)));
      });
      assert.throws(() => run(root, 'status'), /unable to access '.*config': Permission denied/, 'what git says');
      const look = gitStatus(root);
      setTimeout(() => holder.stdin.write('now\n'), 50);
      const st = await look;
      assert.deepEqual([st.repo, st.repo ? st.commits.length : st.why], [true, 1]);
    } finally {
      holder.kill();
    }
  });
});

describe('No git here: why', () => {
  it('git\'s own words, when it does not open a folder that has a repository', async () => {
    const root = repo({ 'a.txt': 'one\n' });
    process.env.GIT_TEST_ASSUME_DIFFERENT_OWNER = '1';
    try {
      // (none is trusted: GitHub's machines trust every folder in git's settings of the system)
      const st = await withSettings("'safe.directory'=''", () => gitStatus(root));
      assert.match(st.repo ? '' : st.why, /^detected dubious ownership in repository .*git config --global --add safe\.directory/s);
    } finally {
      delete process.env.GIT_TEST_ASSUME_DIFFERENT_OWNER;
    }
    appendFileSync(join(root, '.git', 'config'), '\n[core\n');
    const st = await gitStatus(root);
    assert.match(st.repo ? '' : st.why, /^bad config line \d+ in file/);
    assert.deepEqual(await gitStatus(tmpProject({ 'x.txt': 'x' })), { repo: false, why: 'not a git repository' });
  });
});
