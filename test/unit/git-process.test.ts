import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { describe, it } from 'node:test';
import { orKnown } from '../../src/util/async.js';
import { pastLocks } from '../../src/util/git-lock.js';
import { clones, gitProcess, gitStillIn, lasting } from '../../src/util/git-process.js';
import { endTree } from '../../src/util/process-tree.js';
import { tmpProject } from '../helpers.js';

const posix = process.platform !== 'win32';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** there, and not only waiting to be looked at by its parent */
const lives = (pid: number) => { try { process.kill(pid, 0); return process.platform !== 'linux' || !/^\d+ \(.*\) Z/s.test(readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return false; } };
const until = async <T>(fn: () => T, what: string): Promise<NonNullable<T>> => {
  for (const end = Date.now() + 10_000; Date.now() < end; await wait(20)) { const v = fn(); if (v) return v as NonNullable<T>; }
  throw new Error(`waited too long for ${what}`);
};

describe('one run of git, stopped', () => {
  /** a git of its own: this shell script */
  const git = (script: string) => {
    const dir = tmpProject({}, { prefix: 'k-git-process-' });
    writeFileSync(join(dir, 'git'), `#!/bin/sh\ncd '${dir}'\n${script}\n`);
    chmodSync(join(dir, 'git'), 0o755);
    return { env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}` }, cwd: dir, file: (f: string) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8').trim() : '') };
  };

  it('what it said, and how it ended', { skip: !posix }, async () => {
    const g = git('cat; echo out; echo err >&2; exit 3');
    const r = await gitProcess(['x'], { ...g, input: 'in\n' });
    assert.deepEqual([r.code, String(r.stdout), String(r.stderr), r.timedOut, r.ended], [3, 'in\nout\n', 'err\n', undefined, undefined]);
    assert.equal((await gitProcess(['x'], git('exit 0'))).err, null);
    assert.equal((await gitProcess(['x'], { cwd: join(g.cwd, 'nowhere') })).code, 1);
  });

  it('a stop ends it with its helpers: git is asked first and cleans up, what does not listen is ended hard, and it is over only then', { skip: !posix, timeout: 30_000 }, async () => {
    // (the helper hears no request to end, as a git-remote-http at a server that is silent)
    const g = git(`trap 'echo cleaned > cleaned; exit 1' TERM\nsh -c 'trap "" TERM; echo $$ > helper; while :; do sleep 0.1; done' &\nwait`);
    const ctl = new AbortController();
    const run = gitProcess(['fetch'], { ...g, signal: ctl.signal });
    const helper = Number(await until(() => g.file('helper'), 'the helper'));
    const t0 = Date.now();
    ctl.abort();
    const r = await run;
    assert.ok(Date.now() - t0 < 3500, `${Date.now() - t0} ms`);
    assert.notEqual(r.code, 0);
    assert.equal(g.file('cleaned'), 'cleaned');
    await until(() => !lives(helper), 'the end of the helper');
  });

  it('one that writes may come to its end by itself after a stop; one that does not is ended after that time', { skip: !posix, timeout: 30_000 }, async () => {
    const quick = git('echo > began; sleep 0.4; echo done > done');
    let ctl = new AbortController();
    let run = gitProcess(['commit'], { ...quick, signal: ctl.signal, graceMs: 5000 });
    await until(() => existsSync(join(quick.cwd, 'began')), 'its begin');
    ctl.abort();
    const whole = await run;
    assert.deepEqual([whole.code, whole.ended], [0, undefined]);
    assert.equal(quick.file('done'), 'done');
    const slow = git('echo > began; sleep 60; echo done > done');
    ctl = new AbortController();
    run = gitProcess(['commit'], { ...slow, signal: ctl.signal, graceMs: 300 });
    await until(() => existsSync(join(slow.cwd, 'began')), 'its begin');
    const t0 = Date.now();
    ctl.abort();
    const r = await run;
    const took = Date.now() - t0;
    assert.ok(took >= 280 && took < 3000, `${took} ms`);
    assert.deepEqual([r.ended, r.timedOut], [true, undefined]);
  });

  it('its time is up: ended the same way, and it says so; a stop before it began', { skip: !posix, timeout: 30_000 }, async () => {
    const r = await gitProcess(['status'], { ...git('sleep 60'), timeoutMs: 200 });
    assert.deepEqual([r.timedOut, r.ended, r.code === 0], [true, true, false]);
    const t0 = Date.now();
    await gitProcess(['status'], { ...git('sleep 60'), signal: AbortSignal.abort() });
    assert.ok(Date.now() - t0 < 3000);
  });

  it('one that was ended is not asked again, whatever it had said: not for a lock, not for the config', { skip: !posix, timeout: 30_000 }, async () => {
    const g = git(`echo x >> asked; echo "warning: unable to access '$PWD/config': Permission denied" >&2; echo "fatal: Unable to create '$PWD/index.lock': File exists." >&2; : > index.lock; sleep 30`);
    const r = await pastLocks(async () => {
      const one = await gitProcess(['fetch'], { ...g, timeoutMs: 700 });
      return { ...one, stderr: String(one.stderr) };
    }, () => [g.cwd], { left: 0 });
    assert.deepEqual([r.ended, g.file('asked')], [true, 'x']);
    assert.match(r.stderr, /index\.lock/);
  });

  it('a command that is never broken off: who waited goes on after a stop, and what comes next in the folder waits for its end', async () => {
    const [up, at, beside] = [join('/k'), join('/k', 'a'), join('/k', 'b')] as const;
    let done!: () => void;
    const work = new Promise<string>((r) => (done = () => r('ok')));
    assert.equal(await lasting(at, Promise.resolve('quick'), undefined), 'quick');
    assert.equal(gitStillIn(at), undefined);
    const ctl = new AbortController();
    const waiting = lasting(at, work, ctl.signal);
    assert.equal(gitStillIn(at), undefined, 'nothing is left behind yet');
    ctl.abort(new Error('stopped by you'));
    await assert.rejects(waiting, /stopped by you/);
    const rest = gitStillIn(at);
    assert.ok(rest);
    assert.equal(gitStillIn(beside), undefined);
    // (a folder it is in is another matter: only who looks at everything below asks for that)
    assert.deepEqual([gitStillIn(up), !!gitStillIn(up, true)], [undefined, true]);
    // a second one in the same folder, that ends first: the folder is free when both have ended
    await assert.rejects(lasting(at, Promise.reject(new Error('git failed')), ctl.signal), /./);
    let free = false;
    void gitStillIn(at)!.then(() => (free = true));
    await wait(30);
    assert.equal(free, false);
    done();
    await wait(10);
    assert.deepEqual([free, gitStillIn(at)], [true, undefined]);
  });

  it('a process and everything below it: over when all of them are ended', { timeout: 60_000 }, async () => {
    const child = "require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'inherit'}).pid";
    const p = spawn(process.execPath, ['-e', `process.on('SIGTERM',()=>{});console.log(${child});setInterval(()=>{},1000)`], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    const at = Date.now();
    const below = await new Promise<number>((r) => p.stdout.once('data', (d) => r(Number(String(d)))));
    await endTree(p.pid!, at);
    await until(() => !lives(below) && !lives(p.pid!), 'the end of both');
    // gone already: nothing to do
    await endTree(p.pid!, at, true);
  });

  it('… also what it, or a child of it, starts while the list of the processes is read', { timeout: 120_000 }, async () => {
    // (on Windows, where such a list takes a second or more: a child that starts one after another)
    const js = "setInterval(()=>require('fs').appendFileSync('pids',require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},60000)'],{stdio:'ignore'}).pid+'\\n'),100)";
    for (const gently of posix ? [false, true] : [false]) {
      const dir = tmpProject({}, { prefix: 'k-git-process-' });
      const at = Date.now();
      const p = posix ? spawn('sh', ['-c', 'while :; do sleep 30.7 & echo $! >> pids; done'], { cwd: dir, stdio: 'ignore' })
        : spawn(process.execPath, ['-e', `require('child_process').spawn(process.execPath,['-e',${JSON.stringify(js)}],{stdio:'ignore'});setInterval(()=>{},1000)`], { cwd: dir, stdio: 'ignore', windowsHide: true });
      const pids = () => (existsSync(join(dir, 'pids')) ? readFileSync(join(dir, 'pids'), 'utf8').trim().split('\n').map(Number) : []);
      await until(() => pids().length > (posix ? 20 : 5), 'its children');
      await endTree(p.pid!, at, gently);
      await wait(300);
      const left = pids().filter(lives);
      for (const pid of left) process.kill(pid, 'SIGKILL');
      assert.deepEqual(left, [], `asked first: ${gently}`);
    }
  });

  it('only what fetches submodules clones', () => {
    assert.deepEqual([['submodule', 'update', '--init'], ['-c', 'a=b', 'submodule', '--quiet', 'update'], ['submodule', 'update', '--init', '--no-fetch'], ['submodule', 'init'], ['fetch']].map(clones), [true, true, false, false, false]);
  });

  it('an update of submodules is ended at once: asked to end, git would empty the folder it clones into', { skip: !posix, timeout: 30_000 }, async () => {
    const g = git("trap 'echo cleaned > cleaned; exit 1' TERM\necho 1 > started\nwhile :; do sleep 0.05; done");
    for (const [args, asked] of [[['submodule', 'update', '--init'], ''], [['submodule', 'init'], 'cleaned']] as const) {
      const ctl = new AbortController();
      const run = gitProcess([...args], { ...g, signal: ctl.signal });
      await until(() => g.file('started'), 'git');
      ctl.abort(new Error('stopped'));
      assert.equal((await run).ended, true);
      assert.equal(g.file('cleaned'), asked);
      writeFileSync(join(g.cwd, 'started'), '');
    }
  });
});

describe('what a screen shows while a server is silent', () => {
  it('the answer when it comes in time, else what is known – and once more when it came and is something else', async () => {
    let later = 0;
    const slow = <T>(v: T, ms: number) => new Promise<T>((r) => setTimeout(() => r(v), ms));
    assert.deepEqual(await orKnown(slow({ n: 2 }, 5), { n: 1 }, 500, () => later++), { n: 2 });
    assert.deepEqual(await orKnown(slow({ n: 2 }, 80), { n: 1 }, 10, () => later++), { n: 1 });
    await wait(120);
    assert.equal(later, 1);
    assert.deepEqual(await orKnown(slow({ n: 1 }, 40), { n: 1 }, 0, () => later++), { n: 1 });
    await wait(80);
    assert.equal(later, 1, 'the same: nothing to draw again');
    await assert.rejects(orKnown(Promise.reject(new Error('no')), { n: 1 }, 500, () => later++), /no/);
    assert.deepEqual(await orKnown(slow(0, 20).then(() => Promise.reject(new Error('no'))), 1, 5, () => later++), 1);
    await wait(40);
    assert.equal(later, 1, 'it failed: what is known stays');
  });
});
