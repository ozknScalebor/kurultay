import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { readCheckpoint, rewindCheckpoint } from '../../src/agent/checkpoint.js';
import { Materializer } from '../../src/agent/workspace.js';
import { ProjectIndex } from '../../src/index/project-index.js';
import { startMockServer, type MockReply, type MockRequest, type MockServerHandle } from '../../src/mock/server.js';
import { Orchestrator, type RunOptions, type RunReport } from '../../src/orchestrator/orchestrator.js';
import { caps, config, isAgent, lastUser, recordingBus, routerFor, tmpProject, toolResults } from '../helpers.js';

/**
 * A whole task that works directly in the project folder: the agent's edits are in the folder
 * as it goes, its commands – git among them – run there, what the commands change counts, and
 * however the task ends the folder can be put back as it was before.
 */

const servers: MockServerHandle[] = [];
after(async () => {
  await Promise.all(servers.map((s) => s.close()));
});

type Agent = (step: number, q: MockRequest, lastResult: string) => MockReply | undefined;
const call = (name: string, args: Record<string, unknown>): MockReply => ({ toolCall: { name, args } });
const node = (js: string) => `node -e "${js.replace(/"/g, '\\"')}"`;
const git = (root: string, ...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const read = (root: string, p: string) => (existsSync(join(root, p)) ? readFileSync(join(root, p), 'utf8') : undefined);

async function setup(agent: Agent, files: Record<string, string>, cfgOver: Record<string, unknown> = {}) {
  const prompts: string[] = [];
  const s = await startMockServer([
    {
      id: 'm1',
      quality: 'good' as const,
      tools: true,
      ctx: 65536,
      handler: (q: MockRequest): MockReply | undefined => {
        if (isAgent(q.messages)) {
          const step = toolResults(q.messages);
          if (step === 0) prompts.push(q.messages.map((m) => m.content ?? '').join('\n'));
          const last = [...q.messages].reverse().find((m) => m.role === 'tool' || (m.role === 'user' && (m.content ?? '').startsWith('<tool_result')))?.content ?? '';
          return agent(step, q, last) ?? call('finish', { summary: 'done' });
        }
        if (/You are the planner of a team/.test(lastUser(q.messages))) return { content: JSON.stringify({ subtasks: [{ id: 'T1', title: 'the work', description: 'do it' }] }) };
        return undefined;
      },
    },
  ]);
  servers.push(s);
  const root = tmpProject({ '.gitignore': '.kurultay/\nbuild/\n', ...files }, { prefix: 'k-direct-run-' });
  git(root, 'init', '-q');
  git(root, 'config', 'core.autocrlf', 'false');
  git(root, 'add', '-A');
  git(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  const cfg = config({ endpoints: [{ name: 'e', baseUrl: s.url }], ...cfgOver });
  const bus = recordingBus();
  const router = routerFor(cfg, [caps('m1', 'e', { maxConcurrency: 4 })], bus);
  const index = new ProjectIndex(root, join(root, cfg.stateDir));
  index.build();
  const run = (task: string, o: RunOptions = {}) => new Orchestrator(root, cfg, router, new Materializer(root, join(root, cfg.stateDir)), index, bus).run(task, { ...o });
  return { root, bus, run, cfg, prompts };
}
const sessionDirs = (root: string) => readdirSync(join(root, '.kurultay', 'sessions')).sort().map((d) => join(root, '.kurultay', 'sessions', d));

describe('a task in the project folder itself', () => {
  it('the agent\'s edit is in the folder while it works, its git commands see it (also with a path), and the result can be undone', async () => {
    const seen: Array<string | undefined> = [];
    const results: string[] = [];
    const { root, run } = await setup(
      (step, _q, last) => {
        if (step > 0) results.push(last);
        return [
          call('edit_file', { path: 'src/a.txt', old_text: 'one', new_text: 'ONE' }),
          call('run_command', { command: 'git diff -- src/a.txt' }),
          call('run_command', { command: 'git --no-pager diff --stat -- src' }),
          call('run_command', { command: 'mkdir .kurultay-scratch && git diff > .kurultay-scratch/all.diff' }),
          call('read_file', { path: '.kurultay-scratch/all.diff' }),
        ][step];
      },
      { 'src/a.txt': 'one\n', 'src/b.txt': 'two\n' },
    );
    writeFileSync(join(root, 'src/b.txt'), 'two – the user is working here\n');
    const report = await run('change a', {
      inbox: undefined,
      onCheckpoint: () => void seen.push(read(root, 'src/a.txt')),
    });
    assert.equal(report.status, 'completed');
    // the commands that printed nothing from a copy of the project
    assert.match(results[1], /diff --git a\/src\/a\.txt b\/src\/a\.txt[\s\S]*-one\n\+ONE/);
    assert.ok(!results[1].includes('src/b.txt'));
    assert.match(results[2], /src\/a\.txt \| 2 \+-\n src\/b\.txt \| 2 \+-/);
    // a file a command wrote is read by the next tool
    assert.match(results[4], /\+ONE[\s\S]*\+two – the user is working here/);
    assert.equal(read(root, 'src/a.txt'), 'ONE\n');
    assert.deepEqual(report.changedFiles, ['src/a.txt'], 'the user\'s own uncommitted work is not the task\'s change');
    assert.deepEqual([report.merge?.written, report.merge?.deleted], [['src/a.txt'], []]);
    assert.ok(!existsSync(join(root, '.kurultay-scratch')), 'the agent\'s scratch files do not stay');
    assert.ok(!existsSync(join(root, '.kurultay', 'sandboxes')), 'no copies of the project');
    assert.ok(!existsSync(join(report.sessionDir, 'live.json')), 'a task that ended needs no journal');
    const cp = readCheckpoint(report.checkpointPath!)!;
    assert.deepEqual(Object.entries(cp.files).map(([p, f]) => [p, f.before]), [['src/a.txt', 'one\n']]);
    assert.deepEqual(rewindCheckpoint(root, report.checkpointPath!), { restored: ['src/a.txt'], skipped: [] });
    assert.equal(git(root, 'status', '--porcelain'), ' M src/b.txt\n', 'only the user\'s own change is left');
    assert.equal(read(root, 'src/b.txt'), 'two – the user is working here\n');
  });

  it('files a command of the agent changed, made or deleted are in the diff and in what is undone', async () => {
    const { root, run } = await setup(
      (step) =>
        [
          call('run_command', { command: node("const fs=require('fs');fs.writeFileSync('b.txt','TWO\\n');fs.mkdirSync('gen');fs.writeFileSync('gen/out.txt','made\\n');fs.unlinkSync('c.txt')") }),
          call('edit_file', { path: 'a.txt', old_text: 'one', new_text: 'ONE' }),
        ][step],
      { 'a.txt': 'one\n', 'b.txt': 'two\n', 'c.txt': 'three\n' },
    );
    const report = await run('change things');
    assert.equal(report.status, 'completed');
    assert.deepEqual(report.changedFiles, ['a.txt', 'b.txt', 'c.txt', 'gen/out.txt']);
    const diff = readFileSync(report.diffPath, 'utf8');
    assert.match(diff, /-two\n\+TWO/);
    assert.match(diff, /\+\+\+ b\/gen\/out\.txt/);
    assert.match(diff, /-three/);
    assert.equal(report.unrestorable, undefined);
    assert.deepEqual(rewindCheckpoint(root, report.checkpointPath!).restored.sort(), ['a.txt', 'b.txt', 'c.txt', 'gen/out.txt']);
    assert.equal(git(root, 'status', '--porcelain'), '');
    assert.ok(!existsSync(join(root, 'gen')));
  });

  it('a dry run and "do not keep it": the commands saw the change, the folder is as before when the run ends', async () => {
    const during: Array<string | undefined> = [];
    const agent: Agent = (step, _q, last) => {
      if (step === 2) during.push(last);
      return [call('edit_file', { path: 'a.txt', old_text: 'one', new_text: 'ONE' }), call('run_command', { command: node("console.log('file:'+require('fs').readFileSync('a.txt','utf8').trim())") }), call('write_file', { path: 'new/b.txt', content: 'b\n' })][step];
    };
    const dry = await setup(agent, { 'a.txt': 'one\n' });
    const r1 = await dry.run('change a', { dryRun: true });
    assert.equal(r1.status, 'dry-run');
    assert.match(during[0] ?? '', /file:ONE/);
    assert.deepEqual([read(dry.root, 'a.txt'), existsSync(join(dry.root, 'new'))], ['one\n', false]);
    assert.deepEqual(r1.changedFiles, ['a.txt', 'new/b.txt'], 'the report still says what would change');
    assert.match(readFileSync(r1.diffPath, 'utf8'), /\+ONE/);
    assert.ok(!existsSync(join(r1.sessionDir, 'checkpoint.json')), 'nothing to undo');
    assert.equal(git(dry.root, 'status', '--porcelain'), '');
    // asked whether to keep it: no
    const asked: string[] = [];
    const no = await setup(agent, { 'a.txt': 'one\n' }, { orchestrator: { confirmMerge: true } });
    const r2 = await no.run('change a', { confirm: async (q) => (asked.push(q), false) });
    assert.deepEqual([r2.status, read(no.root, 'a.txt'), existsSync(join(no.root, 'new/b.txt'))], ['dry-run', 'one\n', false]);
    assert.match(asked[0], /^2 files, \+2\/-1 lines\. Keep the changes\?$/);
    // yes
    const yes = await setup(agent, { 'a.txt': 'one\n' }, { orchestrator: { confirmMerge: true } });
    const r3 = await yes.run('change a', { confirm: async () => true });
    assert.deepEqual([r3.status, read(yes.root, 'a.txt'), read(yes.root, 'new/b.txt')], ['completed', 'ONE\n', 'b\n']);
    assert.deepEqual(readCheckpoint(r3.checkpointPath!)!.dirs, ['new']);
  });

  it('a build that fails also without the changes: it is tried on the untouched project in the same folder, and the work is there again afterwards', async () => {
    const log = join(tmpdir(), `k-direct-build-${process.pid}-${Date.now()}.log`);
    const build = `const fs=require('fs');fs.appendFileSync(${JSON.stringify(log)},fs.readFileSync('a.txt','utf8').trim()+(fs.existsSync('new.txt')?'+new':'')+'\\n');console.error('error: SDK 9 not found');process.exit(1)`;
    const { root, run, bus } = await setup(
      (step) => [call('edit_file', { path: 'a.txt', old_text: 'one', new_text: 'ONE' }), call('write_file', { path: 'new.txt', content: 'n\n' }), call('run_command', { command: 'node build.js' })][step],
      { 'a.txt': 'one\n', 'build.js': build },
      { verify: { build: 'node build.js' } },
    );
    const report = await run('change a');
    const lines = readFileSync(log, 'utf8').trim().split('\n');
    // the agent's build saw the work, the build without the changes saw the project as it was, the build after the work saw the work
    assert.deepEqual([lines[0], lines.filter((l) => l === 'one').length, lines.at(-1), [...new Set(lines)].sort()], ['ONE+new', 1, 'ONE+new', ['ONE+new', 'one']], lines.join(' | '));
    assert.ok(bus.ofType('log.warn').some((e) => /does not build the project here, also without the changes/.test(e.message ?? '')));
    assert.equal(report.finalVerify?.skipped, true);
    assert.equal(report.status, 'completed');
    assert.deepEqual([read(root, 'a.txt'), read(root, 'new.txt')], ['ONE\n', 'n\n']);
    assert.deepEqual(report.changedFiles, ['a.txt', 'new.txt'], 'the flip to the untouched project and back is no change');
    appendFileSync(log, '');
  });

  it('the person edits a file of the task between two steps of the agent: the agent is told, sees the edit and builds on it', async () => {
    const results: string[] = [];
    let root_ = '';
    const { root, run } = await setup(
      (step, _q, last) => {
        if (step > 0) results.push(last);
        // the person saves the file in the editor while the model thinks
        if (step === 1) writeFileSync(join(root_, 'a.txt'), 'line 1 by the person\nline 2 by the agent\n');
        return [
          call('edit_file', { path: 'a.txt', old_text: 'line 2', new_text: 'line 2 by the agent' }),
          call('read_file', { path: 'a.txt' }),
          call('edit_file', { path: 'a.txt', old_text: 'line 2 by the agent', new_text: 'line 2, done' }),
        ][step];
      },
      { 'a.txt': 'line 1\nline 2\n' },
    );
    root_ = root;
    const report = await run('change a');
    assert.equal(report.status, 'completed');
    assert.match(results[1], /line 1 by the person/);
    assert.match(results[1], /\[a\.txt changed on disk since you last wrote it \(not by you\): read it again before you edit/);
    assert.equal(read(root, 'a.txt'), 'line 1 by the person\nline 2, done\n', 'the person\'s edit is kept, the agent\'s is on top');
    // undone: back to before the task (the person's edit was made into the task's file, so it goes with it)
    rewindCheckpoint(root, report.checkpointPath!);
    assert.equal(read(root, 'a.txt'), 'line 1\nline 2\n');
  });

  it('two tasks for one folder: the second starts when the first is done, and its "before" is what the first left', async () => {
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    const order: string[] = [];
    const { root, run, bus } = await setup(
      (step, q) => {
        const second = /second task/.test(q.messages.map((m) => m.content ?? '').join('\n'));
        order.push(`${second ? 'second' : 'first'}:${step}`);
        if (second) return [call('edit_file', { path: 'a.txt', old_text: 'first', new_text: 'second' })][step];
        return [call('edit_file', { path: 'a.txt', old_text: 'one', new_text: 'first' }), { toolCall: { name: 'finish', args: { summary: 'ok' } }, after: held } as MockReply][step];
      },
      { 'a.txt': 'one\n' },
    );
    const first = run('first task');
    while (!order.includes('first:1')) await new Promise((r) => setTimeout(r, 10));
    const second = run('second task', { sessionId: 'second' });
    while (!bus.history.some((e) => /another task is working in this folder/.test(e.message ?? ''))) await new Promise((r) => setTimeout(r, 10));
    assert.ok(!order.some((o) => o.startsWith('second')), 'the second agent has not started');
    assert.equal(read(root, 'a.txt'), 'first\n');
    release();
    const [r1, r2]: RunReport[] = await Promise.all([first, second]);
    assert.deepEqual([r1.status, r2.status, read(root, 'a.txt')], ['completed', 'completed', 'second\n']);
    assert.match(readFileSync(r2.diffPath, 'utf8'), /-first\n\+second/);
    assert.deepEqual(readCheckpoint(r2.checkpointPath!)!.files['a.txt'].before, 'first\n');
    // undone in the order they were made
    rewindCheckpoint(root, r2.checkpointPath!);
    rewindCheckpoint(root, r1.checkpointPath!);
    assert.equal(read(root, 'a.txt'), 'one\n');
    assert.equal(sessionDirs(root).length, 2);
  });

  it('the build and tests run once for the agent\'s work – not a second time for "the whole result", which is the same files', async () => {
    const log = join(tmpdir(), `k-direct-once-${process.pid}-${Date.now()}.log`);
    const check = `const fs=require('fs');const t=fs.readFileSync('a.txt','utf8').trim();fs.appendFileSync(${JSON.stringify(log)},t+'\\n');process.exit(t==='broken'?1:0)`;
    const ok = await setup((step) => [call('edit_file', { path: 'a.txt', old_text: 'one', new_text: 'ONE' })][step], { 'a.txt': 'one\n', 'check.js': check }, { verify: { test: 'node check.js' } });
    const r1 = await ok.run('change a');
    assert.deepEqual([r1.status, r1.finalVerify?.ok, r1.subtasks[0].candidates[0].verify], ['completed', true, 'passed']);
    assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), ['ONE'], 'one run of the tests');
    assert.equal(ok.bus.ofType('run.verify').length, 1, 'and the result is still reported once');
    // tests that fail: the fix round's tests are the last ones run; the green result is not built again
    writeFileSync(log, '');
    const fixed = await setup(
      (step, q) => {
        const fixing = /Your implementation is already applied, but it has problems/.test(q.messages.map((m) => m.content ?? '').join('\n'));
        return fixing ? [call('edit_file', { path: 'a.txt', old_text: 'broken', new_text: 'fixed' })][step] : [call('edit_file', { path: 'a.txt', old_text: 'one', new_text: 'broken' })][step];
      },
      { 'a.txt': 'one\n', 'check.js': check },
      { verify: { test: 'node check.js' } },
    );
    const r2 = await fixed.run('change a');
    assert.deepEqual([r2.status, r2.finalVerify?.ok, r2.subtasks[0].fixes, read(fixed.root, 'a.txt')], ['completed', true, 1, 'fixed\n']);
    // the agent's work, the same without the changes (is the failure the work's?), the fix – and no fourth run
    assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), ['broken', 'one', 'fixed']);
  });

  it('a fix round that makes things worse (the build no longer passes) is not taken: the folder keeps the agent\'s work as it was before that round', async () => {
    const script = (bad: string) => `const t=require('fs').readFileSync('a.txt','utf8').trim();process.exit(t==='${bad}'?1:0)`;
    const { root, run } = await setup(
      (step, q) => {
        const fixing = /Your implementation is already applied, but it has problems/.test(q.messages.map((m) => m.content ?? '').join('\n'));
        return fixing ? [call('edit_file', { path: 'a.txt', old_text: 'half', new_text: 'nobuild' })][step] : [call('edit_file', { path: 'a.txt', old_text: 'good', new_text: 'half' })][step];
      },
      // the build fails on "nobuild", the tests on "half" and "nobuild"
      { 'a.txt': 'good\n', 'build.js': script('nobuild'), 'test.js': "const t=require('fs').readFileSync('a.txt','utf8').trim();process.exit(t==='good'?0:1)" },
      { verify: { build: 'node build.js', test: 'node test.js' }, orchestrator: { maxIterations: 1 } },
    );
    const report = await run('change a');
    assert.equal(report.subtasks[0].fixes, 1, 'one fix round was tried');
    assert.equal(read(root, 'a.txt'), 'half\n', 'the round that broke the build is not in the folder');
    assert.deepEqual(report.changedFiles, ['a.txt']);
    assert.match(readFileSync(report.diffPath, 'utf8'), /-good\n\+half/);
    assert.equal(report.finalVerify?.ok, false);
    assert.equal(report.status, 'incomplete');
    rewindCheckpoint(root, report.checkpointPath!);
    assert.equal(read(root, 'a.txt'), 'good\n');
  });

  it('two runs started in the same moment have a session folder each: neither writes over the other\'s record', async () => {
    const { root, run } = await setup(
      (step, q) => {
        const b = /task B/.test(q.messages.map((m) => m.content ?? '').join('\n'));
        return [call('write_file', { path: b ? 'b.txt' : 'a.txt', content: b ? 'B\n' : 'A\n' })][step];
      },
      { 'README.md': 'x\n' },
    );
    const [ra, rb] = await Promise.all([run('task A'), run('task B')]);
    assert.notEqual(ra.sessionId, rb.sessionId);
    assert.equal(sessionDirs(root).length, 2);
    assert.deepEqual([Object.keys(readCheckpoint(ra.checkpointPath!)!.files), Object.keys(readCheckpoint(rb.checkpointPath!)!.files)], [['a.txt'], ['b.txt']]);
    assert.match(readFileSync(ra.reportPath, 'utf8'), /task A/);
    assert.match(readFileSync(rb.reportPath, 'utf8'), /task B/);
    rewindCheckpoint(root, rb.checkpointPath!);
    rewindCheckpoint(root, ra.checkpointPath!);
    assert.equal(git(root, 'status', '--porcelain'), '');
  });

  it('files checked out with Windows line ends (core.autocrlf): what a command changed is put back exactly, git sees no change', async () => {
    const { root, run } = await setup(
      (step) => [call('run_command', { command: node("const fs=require('fs');fs.writeFileSync('b.txt',fs.readFileSync('b.txt','utf8').replace('two','TWO'))") }), call('edit_file', { path: 'a.txt', old_text: 'one', new_text: 'ONE' })][step],
      { 'README.md': 'x\n' },
    );
    // as a Windows checkout: LF in the repository, CR LF in the folder
    git(root, 'config', 'core.autocrlf', 'true');
    writeFileSync(join(root, 'a.txt'), 'one\r\nmore\r\n');
    writeFileSync(join(root, 'b.txt'), 'two\r\nmore\r\n');
    execFileSync('git', ['add', '-A'], { cwd: root, stdio: 'ignore' });
    git(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'crlf');
    assert.equal(git(root, 'cat-file', '-p', 'HEAD:a.txt'), 'one\nmore\n', 'LF in the repository');
    assert.equal(git(root, 'status', '--porcelain'), '');
    const report = await run('change things');
    assert.deepEqual(report.changedFiles, ['a.txt', 'b.txt']);
    assert.equal(read(root, 'b.txt'), 'TWO\r\nmore\r\n');
    rewindCheckpoint(root, report.checkpointPath!);
    assert.deepEqual([read(root, 'a.txt'), read(root, 'b.txt')], ['one\r\nmore\r\n', 'two\r\nmore\r\n']);
    assert.equal(git(root, 'status', '--porcelain'), '');
  });
});
