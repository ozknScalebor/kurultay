import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { currentRow, gitFailure, modelRole, modelRows, testGitLab, testJira, type ModelRow } from '../../src/desktop/checks.js';
import { defaultCapabilities } from '../../src/llm/models.js';
import { Router } from '../../src/llm/router.js';
import { longPaths, windowsTls, schannelRetry } from '../../src/integrations/gitlab.js';
import { applyAccess, applyGeneral, readAgentCore, readSettingsView, saveSettings, writeAgentCore, type AccessForm, type AccessPatch } from '../../src/desktop/settings.js';
import { adoptAgentSkills, agentSkillsBefore, deleteSkill, importSkills, listSkills, readSkillDir, saveSkill, setFrontmatter, skillName, skillProjects } from '../../src/desktop/skills.js';
import { diffFiles } from '../../src/desktop/service.js';
import { toolKind, WorkLog } from '../../src/desktop/worklog.js';
import { activeGit, loadConfig, normalizeRawConfig, parseConfig } from '../../src/config.js';
import { tmpProject } from '../helpers.js';

const ev = (type: string, data: Record<string, unknown> = {}, extra: { source?: string; message?: string } = {}) => ({ ts: 0, type, data, ...extra });

describe('the model state shown', () => {
  const row = (reachable: boolean, at: string, extra: Partial<ModelRow> = {}): ModelRow => ({ name: 'glm', key: 'glm@z', role: 'primary', reachable, notes: [], at, ...extra });
  it('a quick test newer than the probe says whether the model answers', () => {
    const probe = [row(false, '2026-12-01T10:00:00Z', { error: 'timed out' })];
    const r = currentRow('glm@z', probe, { at: '2026-12-09T08:00:00Z', rows: [row(true, '', { tokensPerSec: 40 })] });
    assert.equal(r?.reachable, true);
    assert.equal(r?.error, undefined);
    assert.equal(r?.tokensPerSec, 40, 'the probe could not measure it: the quick test\'s speed');
  });
  it('a probe newer than the quick test wins; the probe\'s measurements stay', () => {
    const probe = [row(true, '2026-12-09T09:00:00Z', { tokensPerSec: 55 })];
    assert.equal(currentRow('glm@z', probe, { at: '2026-12-09T08:00:00Z', rows: [row(false, '')] })?.reachable, true);
    const r = currentRow('glm@z', probe, { at: '2026-12-09T10:00:00Z', rows: [row(false, '', { error: 'refused' })] });
    assert.deepEqual([r?.reachable, r?.error, r?.tokensPerSec], [false, 'refused', 55]);
    assert.equal(currentRow('other@z', probe, undefined), undefined);
  });
  it('whether it sees pictures, and why not: from the newest of the probe, the quick test and what the work found since', () => {
    const [no, other] = [{ why: 'refused' as const, said: 'no mmproj' }, { why: 'unread' as const, said: 'a cat' }];
    const probed = (o: Partial<ModelRow>) => [row(true, '2026-12-09T09:00:00Z', o)];
    const quick = (at: string, o: Partial<ModelRow>) => ({ at: `2026-12-09T${at}:00Z`, rows: [row(true, '', o)] });
    const eyes = (p: ModelRow[], q: ReturnType<typeof quick>) => { const r = currentRow('glm@z', p, q)!; return [r.images, r.blind]; };
    assert.deepEqual(eyes(probed({ images: false, blind: no }), quick('08:00', { images: true })), [false, no], 'the probe is newer');
    assert.deepEqual(eyes(probed({ images: false, blind: no }), quick('10:00', { images: true })), [true, undefined], 'its reason goes with it');
    assert.deepEqual(eyes(probed({ images: true }), quick('10:00', { images: false, blind: other })), [false, other]);
    assert.deepEqual(eyes(probed({ images: false, blind: no }), quick('10:00', { sightOpen: true })), [false, no], 'the quick test left it open');
    // the work found it after the probe, though the quick test was before
    assert.deepEqual(eyes(probed({ images: false, blind: no }), quick('08:00', { images: true, sightAt: '2026-12-09T09:30:00Z' })), [true, undefined]);
    assert.deepEqual(eyes(probed({}), quick('08:00', { images: false, blind: no, sightAt: '2026-12-09T09:30:00Z' })), [false, no]);
    assert.deepEqual(eyes(probed({ images: true }), quick('07:00', { images: false, blind: no, sightAt: '2026-12-09T08:30:00Z' })), [true, undefined]);
    assert.equal(currentRow('glm@z', probed({ tokensPerSec: 55 }), quick('08:00', { tokensPerSec: 1 }))!.tokensPerSec, 55);
  });
});

describe('desktop: work log', () => {
  it('tells a session turn as one list of steps as they come – no stages set out before – with detail lines', () => {
    let now = 1000;
    const log = new WorkLog('session', () => now);
    let changes = 0;
    log.onChange = () => changes++;
    const snap0 = log.snapshot();
    assert.deepEqual(snap0.stages.map((s) => [s.id, s.name, s.lines.length]), [['agent', '', 0]], 'nothing is shown before it happens');
    log.begin('project');
    log.step('info', 'folder /p');
    log.onEvent(ev('log.info', { source: '.gitlab-ci.yml', build: 'make', test: 'make test' }, { source: 'verify', message: 'x' }));
    log.onEvent(ev('analyze.start', { files: 3 }, { message: '3 files to summarise' }));
    log.onEvent(ev('analyze.progress', { phase: 'files', done: 2, total: 3 }));
    log.onEvent(ev('analyze.progress', { phase: 'modules', module: 'src' }));
    log.onEvent(ev('analyze.done', { failures: 1 }));
    log.onEvent(ev('analyze.progress', { phase: 'files', done: 1, total: 1 }));
    now += 5000;
    log.onEvent(ev('run.start', { models: 2 }));
    log.onEvent(ev('run.plan', { mode: 'split', subtasks: ['A', 'B'], acceptance: ['works'], round: 1 }));
    log.onEvent(ev('run.plan', { mode: 'single', subtasks: ['A'], round: 1 }));
    log.onEvent(ev('subtask.start', { title: 'A', models: ['m1@e'] }, { source: 'T1' }));
    log.onEvent(ev('worker.start', { model: 'm1@e' }, { source: 'T1-1' }));
    log.onEvent(ev('worker.start', { model: 'm2@e' }, { source: 'T1-2' }));
    log.onEvent(ev('worker.tool', { tool: 'grep', args: { pattern: 'clamp' } }, { source: 'T1-1' }));
    log.onEvent(ev('worker.tool.done', { tool: 'grep', output: 'a.js:1: clamp\nb.js:2: clamp' }, { source: 'T1-1' }));
    log.onEvent(ev('worker.tool', { tool: 'run_command', args: { command: 'node t.js' } }, { source: 'T1-1' }));
    log.onEvent(ev('worker.tool.done', { tool: 'run_command', error: true, output: 'boom' }, { source: 'T1-1' }));
    log.onEvent(ev('worker.tool', { tool: 'todo_write', args: { todos: [{ content: 'one', status: 'completed' }, { content: 'two', status: 'in_progress' }, { content: 'three' }] } }, { source: 'T1-1' }));
    log.onEvent(ev('worker.tool.done', { tool: 'todo_write', output: 'ok' }, { source: 'T1-1' }));
    log.onEvent(ev('worker.todos', { todos: [{ content: 'one', status: 'completed' }, { content: 'two', status: 'in_progress' }, { content: 'three', status: 'pending' }] }, { source: 'T1-1' }));
    log.onEvent(ev('worker.tool', { tool: 'edit_file', args: { path: 'src/a.js' } }, { source: 'T1-1' }));
    log.onEvent(ev('tool.edit', { path: 'src/a.js', diff: '@@ -1 +1 @@\n-a\n+b' }, { source: 'T1-1' }));
    log.onEvent(ev('worker.tool.done', { tool: 'edit_file', output: 'Edited' }, { source: 'T1-1' }));
    log.onEvent(ev('worker.tool.done', { tool: 'grep', output: 'x' }, { source: 'nobody' }));
    log.onEvent(ev('tool.write', { path: 'x', diff: '' }, { source: 'T1-1' }));
    log.onEvent(ev('skill.load', { name: 'retry', how: 'preload' }));
    log.onEvent(ev('skill.load', { name: 'other', how: 'tool' }));
    log.onEvent(ev('worker.failover', { from: 'm1@e', to: 'm2@e' }));
    log.onEvent(ev('worker.inbox'));
    log.onEvent(ev('worker.guard', {}, { source: 'T1-1', message: 'same call again' }));
    log.onEvent(ev('worker.end', { status: 'done', files: 1 }, { source: 'T1-1' }));
    log.onEvent(ev('worker.end', { status: 'max_steps', files: 0 }, { source: 'T1-2' }));
    log.onEvent(ev('log.warn', {}, { message: 'm1 stopped answering' }));
    log.onEvent(ev('log.warn', {}, { message: 'something odd\nmore' }));
    log.onEvent(ev('log.error', {}, { message: 'bad' }));
    log.onEvent(ev('run.verify', { ok: false, skipped: false, steps: [{ name: 'test', command: 'node t.js', ok: false, ms: 1234, tail: 'AssertionError' }] }));
    log.onEvent(ev('run.verify', { ok: true, skipped: false, steps: [{ name: 'test', command: 'node t.js', ok: true, ms: 800 }] }));
    log.onEvent(ev('run.merge', { written: ['src/a.js'], deleted: ['old.js'], root: '/p' }));
    log.onEvent(ev('run.end', { status: 'completed' }));
    log.onEvent(ev('llm.request', {}, { source: 'm1@e' }));
    log.onEvent(ev('llm.response', {}, { source: 'm1@e' }));
    log.onEvent(ev('nothing.known'));
    log.finish('done');
    const s = log.snapshot();
    assert.equal(s.stages.length, 1, 'the project, the build and the changes are steps of the one list');
    const all = s.stages[0];
    const [project, agent, verify] = [all, all, all];
    assert.equal(all.st, 'done');
    assert.equal(all.summary, `${all.lines.length} steps`);
    // the steps are in the order they came: the project's, the agent's, the build's, the changes
    const at = (k: string, re: RegExp) => all.lines.findIndex((l) => l.k === k && re.test(l.what));
    assert.ok(at('analysis', /files summarised/) < at('search', /clamp/) && at('search', /clamp/) < at('run', /passed/));
    // what changed in the folder is told by the session at the turn's end (with + and − lines), not by the merge event
    assert.ok(!all.lines.some((l) => l.logs.includes('- old.js')));
    assert.ok(project.lines.some((l) => l.k === 'run' && /from \.gitlab-ci\.yml/.test(l.what) && l.logs.includes('test: make test')));
    const analysis = project.lines.find((l) => l.k === 'analysis')!;
    assert.equal(analysis.what, '2/3 files summarised');
    assert.deepEqual(analysis.logs, ['module src', 'done – 1 failure']);
    assert.ok(agent.lines.some((l) => l.k === 'plan' && l.logs.includes('1. A') && l.logs.includes('✓ works')));
    assert.equal(agent.lines.filter((l) => l.k === 'plan').length, 1, 'a one-step plan is not shown');
    const grep = agent.lines.find((l) => l.k === 'search')!;
    assert.match(grep.what, /^T1-1 · searching "clamp"/, 'several agents: each step says whose it is');
    assert.deepEqual(grep.logs, ['a.js:1: clamp', 'b.js:2: clamp']);
    const run = agent.lines.find((l) => l.k === 'run' && l.what.includes('node t.js') && l.logs.includes('! boom'))!;
    assert.deepEqual(run.logs, ['$ node t.js', '! boom']);
    const todo = agent.lines.find((l) => l.k === 'todo')!;
    assert.deepEqual(todo.logs, ['[x] one', '[>] two', '[ ] three']);
    assert.deepEqual(log.todos.map((t) => t.status), ['completed', 'completed', 'completed'], 'the agent finished: its list is not left half done');
    const edit = agent.lines.find((l) => l.k === 'edit')!;
    assert.deepEqual(edit.logs, ['@@ -1 +1 @@', '-a', '+b'], 'an edit shows its diff, not the tool answer');
    assert.ok(agent.lines.some((l) => l.k === 'skill' && /retry \(loaded for the task\)/.test(l.what)));
    assert.ok(agent.lines.some((l) => l.k === 'warn' && /continuing on m2/.test(l.what)));
    assert.ok(agent.lines.some((l) => l.k === 'change'));
    assert.ok(agent.lines.some((l) => l.k === 'ok' && /is done – 1 file changed/.test(l.what)));
    assert.ok(agent.lines.some((l) => l.k === 'warn' && /stopped \(max_steps\)/.test(l.what)));
    assert.equal(agent.lines.filter((l) => /stopped answering/.test(l.what)).length, 1, 'failover warnings are told once (worker.failover)');
    assert.ok(verify.lines.some((l) => l.k === 'fail' && l.logs.includes('AssertionError')));
    assert.ok(verify.lines.some((l) => l.k === 'run' && /passed/.test(l.what)));
    assert.ok(changes > 10);
    const text = WorkLog.text(s);
    assert.match(text, /^## Work – \d+ steps .*\[done\]$/m);
    assert.match(text, /^ {4}\$ node t\.js$/m);
    // a saved log is shown again as it was
    assert.deepEqual(WorkLog.from(s).snapshot().stages, s.stages);
  });

  it('a skipped verification, the "still working" heartbeat and long logs', () => {
    let now = 0;
    const log = new WorkLog('session', () => now);
    log.heartbeat(10);
    log.begin('agent');
    log.onEvent(ev('llm.request', {}, { source: 'big@e' }));
    now = 40_000;
    log.heartbeat(30_000, 'plan.draft');
    const agent = () => log.snapshot().stages[0];
    assert.match(agent().lines[0].what, /waiting for big for 40 s \(drafting a plan\)/);
    now = 100_000;
    log.heartbeat(30_000);
    assert.equal(agent().lines.length, 1, 'the wait step is updated, not repeated');
    assert.match(agent().lines[0].what, /1m 40s/);
    log.onEvent(ev('llm.error', {}, { source: 'big@e' }));
    log.step('info', 'x');
    now = 200_000;
    log.heartbeat(30_000);
    assert.equal(agent().lines[2].what, 'still working');
    const step = log.step('read', 'big', Array.from({ length: 250 }, (_, i) => `line ${i} ${'x'.repeat(i === 3 ? 500 : 1)}`));
    assert.equal(step.logs.length, 201);
    assert.ok(step.logs[3].length <= 400);
    assert.match(step.logs[200], /^…/);
    log.add(step, ['more']);
    assert.equal(step.logs.length, 201);
    for (let i = 0; i < 405; i++) log.step('info', `s${i}`);
    assert.equal(agent().lines.length, 400);
    log.onEvent(ev('run.verify', { ok: true, skipped: true, steps: [] }));
    // the end of a part of the work does not end the list: it ends with the turn
    log.end('apply', 'done', 'nothing');
    log.summary('agent', 'sum');
    log.onEvent(ev('run.end'));
    assert.equal(agent().st, 'running');
    // the summary counts every step taken (the list keeps the last 400), whatever a part of the work says
    assert.ok(Number(/^(\d+) steps$/.exec(agent().summary)?.[1]) > agent().lines.length, agent().summary);
    log.finish('done');
    assert.equal(agent().st, 'done');
    // a session's log of an earlier version keeps its stages and their summaries
    const old = WorkLog.from({ kind: 'session', startedAt: 0, endedAt: 1, stages: [{ id: 'project', name: 'Project', st: 'done', summary: 'p', time: '0:01', lines: [] }, { id: 'apply', name: 'Changes', st: 'done', summary: '1 file changed', time: '0:01', lines: [] }] });
    old.step('warn', 'discarded', [], { stage: 'apply' });
    old.end('apply', 'done', 'discarded');
    assert.deepEqual(old.snapshot().stages.map((x) => [x.id, x.summary, x.lines.length]), [['project', 'p', 0], ['apply', 'discarded', 1]]);
    assert.equal(toolKind('read_file'), 'read');
    assert.equal(toolKind('write_file'), 'write');
    assert.equal(toolKind('skill'), 'skill');
    assert.equal(toolKind('finish'), 'ok');
    assert.equal(toolKind('mcp_call'), 'tool');
  });

  it('a command given as a list of {command} (Cline) is shown as written, not as [object Object]', () => {
    const log = new WorkLog('session', () => 0);
    log.onAgentEvent({ type: 'tool', step: { id: 'c1', title: 'run_commands', kind: 'execute', status: 'pending', paths: [], input: { commands: [{ command: 'javac -d out src/*.java', requires_approval: true }] } } }, 'Cline');
    const line = log.snapshot().stages.flatMap((st) => st.lines).find((l) => l.k === 'run');
    assert.deepEqual([line?.what, line?.logs[0]], ['running `javac -d out src/*.java`', '$ javac -d out src/*.java']);
  });

  it('an edit is shown at the lines of the file: the agents give its text before and after', () => {
    const logs = (diff: { oldText: string; newText: string }) => {
      const log = new WorkLog('session', () => 0);
      log.onAgentEvent({ type: 'tool', step: { id: 'e1', title: 'a.sql', kind: 'edit', status: 'completed', paths: ['/p/a.sql'], diffs: [{ path: '/p/a.sql', ...diff }], output: 'Edit applied successfully.' } }, 'OpenCode', '/p');
      return log.snapshot().stages.flatMap((st) => st.lines).find((l) => l.k === 'edit')!.logs.slice(2);
    };
    assert.deepEqual(logs({ oldText: 'a\nb\nc\n', newText: 'a\nB\nc\n' }), ['@@ -2,1 +2,1 @@', '-b', '+B']);
    // a long one says that there is more of it – also one of so many lines that a list of them is no argument of a call any more
    for (const length of [300, 200_000]) {
      const long = logs({ oldText: '', newText: Array.from({ length }, (_, n) => `line ${n}`).join('\n') });
      assert.deepEqual([long.length, long[1], long.at(-1)], [199, '+line 0', '… (more in the session folder)']);
    }
  });

  it('a command that is said after the step began (OpenCode, Qwen Code) is in its detail all the same, every line of it – once, above what it printed', () => {
    const log = new WorkLog('session', () => 0);
    const step = { id: 'c1', title: 'shell', kind: 'execute' as const, paths: [] };
    const line = () => log.snapshot().stages.flatMap((st) => st.lines).find((l) => l.k === 'run');
    log.onAgentEvent({ type: 'tool', step: { ...step, status: 'pending', input: {} } }, 'OpenCode');
    assert.deepEqual([line()?.what, line()?.logs], ['running `shell`', []]);
    // (also one that comes in pieces)
    for (const command of ['npm ci', 'npm ci\nnpm run build\nnpm test']) log.onAgentEvent({ type: 'tool', step: { ...step, status: 'in_progress', input: { command } } }, 'OpenCode');
    assert.deepEqual(line()?.logs, ['$ npm ci', 'npm run build', 'npm test']);
    for (let i = 0; i < 2; i++) log.onAgentEvent({ type: 'tool', step: { ...step, status: 'completed', input: { command: 'npm ci\nnpm run build\nnpm test' }, output: '3 passed' } }, 'OpenCode');
    assert.deepEqual(line()?.logs, ['$ npm ci', 'npm run build', 'npm test', '3 passed']);
    // (told with its end only)
    log.onAgentEvent({ type: 'tool', step: { ...step, id: 'c2', status: 'pending' } }, 'Qwen Code');
    log.onAgentEvent({ type: 'tool', step: { ...step, id: 'c2', status: 'failed', input: { command: 'make' }, output: 'no rule' } }, 'Qwen Code');
    assert.deepEqual(log.snapshot().stages.flatMap((st) => st.lines).at(-1)?.logs, ['$ make', 'no rule', '! failed']);
  });

  it('an edit that was refused or failed says so, and why – it shows no change as if it were made', () => {
    const log = new WorkLog('session', () => 0);
    const diffs = [{ path: '/p/a.js', oldText: 'a\n', newText: 'b\n' }];
    log.onAgentEvent({ type: 'tool', step: { id: 'e1', title: 'edit', kind: 'edit', status: 'pending', paths: ['/p/a.js'], diffs } }, 'OpenCode', '/p');
    for (let i = 0; i < 2; i++) log.onAgentEvent({ type: 'tool', step: { id: 'e1', title: 'edit', kind: 'edit', status: 'failed', paths: ['/p/a.js'], diffs, output: 'File has not been read yet.\nRead it first.\n' } }, 'OpenCode', '/p');
    log.onAgentEvent({ type: 'tool', step: { id: 'e2', title: 'write', kind: 'edit', status: 'failed', paths: ['/p/new.js'] } }, 'OpenCode', '/p');
    assert.deepEqual(log.snapshot().stages.flatMap((st) => st.lines).map((l) => [l.k, l.what, l.logs]), [
      ['edit', 'editing a.js – not done', ['! File has not been read yet.', '! Read it first.']],
      ['write', 'writing new.js – not done', ['! failed']],
    ]);
  });

  it('a step Kurultay refused without asking anyone is in the log as a warning, with why and the command', () => {
    const log = new WorkLog('session', () => 0);
    log.onAgentEvent({ type: 'refused', step: { id: 'c9', title: 'shell', kind: 'execute', status: 'pending', paths: [], input: { command: 'rm -rf ~/projects' } }, why: 'not run – nobody watches this work and the command rm on something outside the work folder' }, 'OpenCode');
    const line = log.snapshot().stages.flatMap((st) => st.lines).find((l) => l.k === 'warn');
    assert.deepEqual([line?.what, line?.logs], ['not run – nobody watches this work and the command rm on something outside the work folder', ['$ rm -rf ~/projects']]);
  });

  it('the log says that the agent shortens the conversation: nothing else shows for the time that takes', () => {
    const log = new WorkLog('session', () => 0);
    log.onAgentEvent({ type: 'shortened' }, 'OpenCode');
    assert.deepEqual(log.snapshot().stages.flatMap((st) => st.lines).map((l) => [l.k, l.what]), [['info', 'OpenCode shortens the conversation: it became too long for the model\'s window']]);
  });

  it('what the agent\'s program says beside the work is a line of the log', () => {
    const log = new WorkLog('session', () => 0);
    log.onAgentEvent({ type: 'note', text: 'Background shell "npm test" completed.\n' }, 'Qwen Code');
    assert.deepEqual(log.snapshot().stages.flatMap((st) => st.lines).map((l) => [l.k, l.what]), [['info', 'Background shell "npm test" completed.']]);
  });

  it('an agent that writes its todo list with a tool (OpenCode todowrite, no ACP plan) shows that list, once the tool took it', () => {
    const log = new WorkLog('session', () => 0);
    const todos = [{ content: 'read src/cart.js', status: 'completed', priority: 'high' }, { content: 'fix total()', status: 'in_progress', priority: 'high' }];
    log.onAgentEvent({ type: 'tool', step: { id: 't1', title: 'todowrite', kind: 'other', status: 'pending', paths: [], input: { todos } } }, 'OpenCode');
    assert.equal(log.todos.length, 0);
    log.onAgentEvent({ type: 'tool', step: { id: 't1', title: '2 todos', kind: 'other', status: 'completed', paths: [], input: { todos } } }, 'OpenCode');
    assert.deepEqual([log.todos, log.todoOwner], [[{ content: 'read src/cart.js', status: 'completed' }, { content: 'fix total()', status: 'in_progress' }], 'OpenCode']);
    // a refused one changes nothing; a tool with some other "todos" is not a list
    log.onAgentEvent({ type: 'tool', step: { id: 't2', title: 'todowrite', kind: 'other', status: 'failed', paths: [], input: { todos: [{ content: 'bogus', status: 'pending' }] } } }, 'OpenCode');
    log.onAgentEvent({ type: 'tool', step: { id: 't3', title: 'x', kind: 'other', status: 'completed', paths: [], input: { todos: 3 } } }, 'OpenCode');
    assert.deepEqual(log.todos.map((x) => x.content), ['read src/cart.js', 'fix total()']);
  });

  it('… and its step says how many there are and which, not the name of the tool', () => {
    const log = new WorkLog('session', () => 0);
    const input = { todos: [{ content: 'read it', status: 'completed' }, { content: 'fix it', status: 'in_progress' }, { content: 'test it', status: 'pending' }] };
    const lines = () => log.snapshot().stages.flatMap((st) => st.lines).map((l) => [l.k, l.what, l.logs]);
    // (OpenCode 2 names the tool to the end)
    log.onAgentEvent({ type: 'tool', step: { id: 't1', title: 'todowrite', kind: 'other', status: 'pending', paths: [], input: {} } }, 'OpenCode');
    assert.deepEqual(lines(), [['todo', 'todos', []]]);
    log.onAgentEvent({ type: 'tool', step: { id: 't1', title: 'todowrite', kind: 'other', status: 'completed', paths: [], input, output: JSON.stringify(input.todos) } }, 'OpenCode');
    assert.deepEqual(lines(), [['todo', '3 todos', ['[x] read it', '[>] fix it', '[ ] test it']]]);
  });

  it('the agent\'s own question tool is a step that says what it asked, not the tool\'s name (Qwen Code: AskUserQuestion)', () => {
    const log = new WorkLog('session', () => 0);
    log.onAgentEvent({ type: 'tool', step: { id: 'q1', title: 'AskUserQuestion', kind: 'other', status: 'pending', paths: [], input: { questions: [{ question: 'Should total() count the quantity?\nMore text', header: 'Soru', options: [] }] } } }, 'Qwen Code');
    assert.deepEqual(log.snapshot().stages.flatMap((st) => st.lines).map((l) => l.what), ['asked you: Should total() count the quantity?']);
  });

  it('the todo list belongs to one agent: its own list, only once the tool took it', () => {
    const log = new WorkLog('session', () => 0);
    const ev = (type: string, source: string, data: Record<string, unknown> = {}) => log.onEvent({ type, source, data, ts: 0 } as never);
    ev('worker.start', 'T1-1', { model: 'a@e' });
    assert.deepEqual([log.todos, log.todoOwner], [[], undefined]);
    ev('worker.todos', 'T1-1', { todos: [{ content: 'read', status: 'completed' }, { content: 'fix', status: 'in_progress' }] });
    // a rejected todo_write (no worker.todos after it) changes nothing
    ev('worker.tool', 'T1-1', { tool: 'todo_write', args: { todos: [{ content: 'bogus', status: 'wrong' }] } });
    assert.deepEqual(log.todos.map((t) => t.content), ['read', 'fix']);
    assert.equal(log.todoOwner, 'T1-1');
    // a retry on another model: the last list stays until the new agent writes its own
    ev('worker.start', 'T1r-1', { model: 'b@e' });
    assert.deepEqual([log.todos.map((t) => t.content), log.todoOwner], [['read', 'fix'], 'T1-1']);
    ev('worker.todos', 'T1r-1', { todos: [{ content: 'fix again', status: 'pending' }] });
    assert.deepEqual([log.todos.map((t) => t.content), log.todoOwner], [['fix again'], 'T1r-1']);
    // an agent that stops without finishing keeps its list as it is; one that finishes, done
    ev('worker.end', 'T1r-1', { status: 'max_steps' });
    assert.deepEqual(log.todos.map((t) => t.status), ['pending']);
    ev('worker.start', 'T1r-2', { model: 'b@e' });
    ev('worker.todos', 'T1r-2', { todos: [{ content: 'fix', status: 'completed' }, { content: 'Add self-check test and run it', status: 'in_progress' }] });
    ev('worker.end', 'T1r-2', { status: 'done' });
    assert.deepEqual(log.todos.map((t) => t.status), ['completed', 'completed']);
    // a fix round's agent with no list of its own keeps showing the last one; the finished run ticks every list
    ev('worker.start', 'V1-1', { model: 'b@e' });
    assert.equal(log.todoOwner, 'T1r-2');
    ev('worker.todos', 'V1-1', { todos: [{ content: 'fix the build', status: 'pending' }] });
    ev('worker.end', 'V1-1', { status: 'max_steps' });
    ev('run.end', '', { status: 'completed' });
    assert.deepEqual(log.todos.map((t) => t.status), ['completed'], 'also a list whose agent stopped early');
  });

  it('tells Jira work from the worker lines and the run events', () => {
    const log = new WorkLog('jira', () => 0);
    log.onJiraLine('ABC-1\tFix it', 'issue');
    log.onJiraLine('2 issues to do', 'pass');
    log.onJiraLine('0:01\tstep 1 · reading a.c', 'step');
    log.onJiraLine('repo\tfile:///r.git', 'info');
    log.onJiraLine('branch\tkurultay/ABC-1 → main (new)', 'info');
    log.onJiraLine('submods\tlib', 'info');
    log.onJiraLine('request\tThe description changed', 'info');
    log.onJiraLine('plain info line', 'info');
    log.onJiraLine('project\t/home/p', 'info');
    log.onJiraLine('skills\tui-rules', 'info');
    log.onJiraLine('analysis\tup to date', 'info');
    log.onJiraLine('test\tmake test (from .gitlab-ci.yml)', 'info');
    log.onJiraLine('models\t1 model measured once', 'info');
    log.onJiraLine('the issue changed while working – x', 'change');
    log.onJiraLine('the agent went quiet', 'warn');
    log.onJiraLine('merge request opened: https://gitlab.local/a/-/merge_requests/7', 'ok');
    log.onJiraLine('odd', 'plain');
    const s = log.snapshot();
    const [prepare, project, agent, deliver] = s.stages;
    assert.deepEqual(prepare.lines.map((l) => l.what), ['repo: file:///r.git', 'branch: kurultay/ABC-1 → main (new)', 'submodules: lib', 'request: The description changed', 'plain info line']);
    assert.deepEqual(project.lines.map((l) => l.k), ['info', 'skill', 'analysis', 'run', 'model']);
    assert.equal(prepare.st, 'done', 'the next stage ends the one before');
    assert.ok(agent.lines.some((l) => l.k === 'change'));
    assert.equal(deliver.st, 'done');
    assert.equal(deliver.lines[0].what, 'merge request opened');
    assert.deepEqual(deliver.lines[0].logs, ['https://gitlab.local/a/-/merge_requests/7']);
    assert.equal(deliver.lines[0].link, 'https://gitlab.local/a/-/merge_requests/7', 'the merge request gets an Open button');
    assert.equal(agent.lines.at(-1)?.what, 'odd', 'after the end a line goes to the agent stage');

    const quiet = new WorkLog('jira', () => 0);
    quiet.begin('agent');
    quiet.onJiraLine('no change (status failed) – nothing to commit', 'warn');
    assert.equal(quiet.snapshot().stages[3].summary, 'no change – nothing to commit');
    const paused = new WorkLog('jira', () => 0);
    paused.begin('agent');
    paused.onJiraLine('no model answered for 2 hours – paused; the next issue goes on', 'warn');
    assert.equal(paused.snapshot().stages[2].st, 'waiting');
    const failed = new WorkLog('jira', () => 0);
    failed.begin('prepare');
    failed.onJiraLine('failed – git clone failed', 'fail');
    assert.equal(failed.snapshot().stages[0].st, 'failed');
    const merged = new WorkLog('jira', () => 0);
    merged.onEvent(ev('run.merge', { written: ['a.c'], deleted: [] }));
    assert.equal(merged.snapshot().stages[3].lines[0].what, 'changes written to the work tree');
  });

  it('counts the lines of every file of a diff', () => {
    const diff = ['--- a/src/a.js', '+++ b/src/a.js', '@@ -1,2 +1,2 @@', ' x', '-y', '+z', '+w', '--- /dev/null', '+++ b/new.js', '@@ -0,0 +1 @@', '+n', '--- a/old.js', '+++ /dev/null', '@@ -1 +0,0 @@', '-o', 'stray'].join('\n');
    assert.deepEqual(diffFiles(diff), [
      { path: 'src/a.js', added: 2, removed: 1 },
      { path: 'new.js', added: 1, removed: 0 },
      { path: 'old.js', added: 0, removed: 1 },
    ]);
    assert.deepEqual(diffFiles(''), []);
  });
});

describe('desktop: settings', () => {
  const blank: AccessForm = { baseUrl: '', apiKey: '', models: [], helper: { baseUrl: '', models: [] }, jira: { url: '', token: '', username: '', mention: '' }, gitlab: { url: '', token: '' } };

  it('reads and writes config.json and settings.json', () => {
    process.env.KURULTAY_HOME = tmpProject({});
    const empty = readSettingsView();
    assert.equal(empty.configured, false);
    assert.equal(empty.theme, 'dark');
    assert.equal(empty.general.firstTokenSeconds, 180);
    const r = saveSettings({ access: { ...blank, baseUrl: 'http://10.0.0.5:8000/v1', apiKey: 'k', models: ['a', ' b ', ''], helper: { baseUrl: 'http://127.0.0.1:8080/v1', models: ['small'] }, jira: { url: 'https://jira.local', token: 't', username: '', mention: '' }, gitlab: { url: 'https://g.local/gitlab/', token: 'gt' } }, general: { firstTokenSeconds: 60, jiraEveryMinutes: 2, waitForModelsMinutes: 30 }, theme: 'light' });
    assert.deepEqual(r.problems, []);
    const raw = JSON.parse(readFileSync(r.view.configPath, 'utf8'));
    assert.deepEqual(raw.models, ['a', 'b']);
    assert.equal(raw.helper.models[0], 'small');
    assert.deepEqual(raw.jira, { url: 'https://jira.local', token: 't' });
    // the GitLab address (without the slash at the end) and the token: no test repository, no target branch
    assert.deepEqual(raw.gitlab, { url: 'https://g.local/gitlab', token: 'gt' });
    const set = JSON.parse(readFileSync(r.view.settingsPath, 'utf8'));
    assert.equal(set.llm.firstTokenTimeoutMs, 60_000);
    assert.equal(set.jira.intervalMinutes, 2);
    assert.equal(set.jira.maxWaitMinutes, 30);
    assert.equal(set.tools, undefined, 'the settings of Kurultay\'s own agent are not written any more');
    assert.equal(set.ui.theme, 'light');
    const v = readSettingsView();
    assert.equal(v.configured, true);
    assert.equal(v.theme, 'light');
    assert.equal(v.general.jiraEveryMinutes, 2);
    assert.equal(v.access.helper.baseUrl, 'http://127.0.0.1:8080/v1');
    assert.deepEqual(v.access.gitlab, { url: 'https://g.local/gitlab', token: 'gt' });
    // a configuration of an earlier version (a test repository and target branch, no address): the address
    // shown is the repository's server, and a save keeps the repository and branch where they were
    writeFileSync(v.configPath, JSON.stringify({ baseUrl: 'http://10.0.0.5:8000/v1', models: ['a'], gitlab: { repo: 'https://old.local/t/app.git', token: 'gt', targetBranch: 'dev' } }));
    const old = readSettingsView();
    assert.deepEqual(old.access.gitlab, { url: 'https://old.local', token: 'gt' });
    saveSettings({ access: old.access });
    assert.deepEqual(JSON.parse(readFileSync(v.configPath, 'utf8')).gitlab, { repo: 'https://old.local/t/app.git', token: 'gt', targetBranch: 'dev', url: 'https://old.local' });
    // the address of settings.json (the expert setting) is shown when config.json has none
    writeFileSync(v.configPath, JSON.stringify({ baseUrl: 'http://10.0.0.5:8000/v1', models: ['a'] }));
    const setNow = JSON.parse(readFileSync(r.view.settingsPath, 'utf8'));
    writeFileSync(r.view.settingsPath, JSON.stringify({ ...setNow, gitlab: { ...setNow.gitlab, url: 'https://set.local/gl' } }));
    assert.equal(readSettingsView().access.gitlab.url, 'https://set.local/gl');
    writeFileSync(r.view.settingsPath, JSON.stringify(setNow));
    // the template's <...> values are shown empty and named
    writeFileSync(v.configPath, JSON.stringify({ baseUrl: '<address>', models: ['<model>'], jira: { url: '<jira>' } }));
    const t = readSettingsView();
    assert.equal(t.access.baseUrl, '');
    assert.deepEqual(t.access.models, []);
    assert.deepEqual(t.unfilled, ['baseUrl', 'models[0]', 'jira.url']);
    // a broken file is reported, and starts anew with the next save: what it held is kept beside it, and where is said
    writeFileSync(v.configPath, '{ broken');
    assert.match(readSettingsView().error ?? '', /could not|JSON|Unexpected|Expected/i);
    const missing = saveSettings({ access: blank });
    const kept = readdirSync(dirname(v.configPath)).filter((f) => f.startsWith('config.json.unreadable-'));
    assert.deepEqual(kept.map((f) => readFileSync(join(dirname(v.configPath), f), 'utf8')), ['{ broken']);
    assert.deepEqual([missing.said, missing.problems], [[`config.json could not be read, so it starts anew: what it held is kept in ${join(dirname(v.configPath), kept[0]!)}`], ['the model server address is missing']]);
    const invalid = saveSettings({ access: { ...blank, baseUrl: 'not a url' } });
    assert.match(invalid.problems[0], /Invalid baseUrl/);
    // … and is said with every save as long as it is so
    assert.deepEqual(saveSettings({ values: { 'jira.comment': false } }).problems, invalid.problems);
    assert.deepEqual(saveSettings({ theme: 'light' }).problems, invalid.problems);
    writeFileSync(r.view.settingsPath, '[1]');
    assert.match(readSettingsView().error ?? '', /not a JSON object/);
    // (whatever is changed first says where the old one is)
    const anew = saveSettings({ theme: 'dark' });
    assert.equal(readSettingsView().theme, 'dark');
    const old2 = readdirSync(dirname(v.configPath)).filter((f) => f.startsWith('settings.json.unreadable-'));
    assert.deepEqual([old2.length, anew.said.map((x) => x.includes(old2[0]!))], [1, [true]]);
    writeFileSync(r.view.settingsPath, '{ "llm": ');
    assert.match(writeAgentCore('opencode', { share: 'disabled' }).join(), /settings\.json could not be read, so it starts anew: what it held is kept in .*settings\.json\.unreadable-/);
    assert.deepEqual(readAgentCore('opencode'), { share: 'disabled' });
    // a file that cannot be read at all (here: a folder in its place) is not replaced: the save fails
    rmSync(v.configPath);
    mkdirSync(v.configPath);
    assert.throws(() => saveSettings({ access: { baseUrl: 'http://10.0.0.5:8000/v1' } }), /EISDIR|EPERM|EACCES/);
  });

  it('a field at a time: only what is given is written, whatever is there or not there yet', () => {
    process.env.KURULTAY_HOME = tmpProject({});
    const file = join(process.env.KURULTAY_HOME, 'config.json');
    const now = () => JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    const save = (access: AccessPatch) => { const r = saveSettings({ access }); return [now(), r.problems]; };
    // in any order: a token before its address, the helper's models before its server, Jira before the model server
    assert.deepEqual(save({ jira: { token: 't' } }), [{ jira: { token: 't' } }, ['the model server address is missing']]);
    assert.deepEqual(save({ jira: { url: ' https://jira.local ' } })[0], { jira: { url: 'https://jira.local', token: 't' } });
    assert.deepEqual(save({ models: ['a', 'b', 'a'] })[0], { jira: { url: 'https://jira.local', token: 't' }, models: ['a', 'b'] });
    assert.deepEqual(save({ baseUrl: 'http://10.0.0.5:8000/v1' })[1], []);
    assert.deepEqual(save({ helper: { models: ['small'] } }), [{ jira: { url: 'https://jira.local', token: 't' }, models: ['a', 'b'], baseUrl: 'http://10.0.0.5:8000/v1', helper: { baseUrl: '', models: ['small'] } }, []], 'the rest works while the helper has no address');
    assert.deepEqual(parseConfig(now()).endpoints.map((e) => e.name), ['main']);
    save({ helper: { baseUrl: 'http://127.0.0.1:8080/v1' } });
    assert.deepEqual(parseConfig(now()).endpoints.map((e) => [e.name, e.models]), [['main', ['a', 'b']], ['helper', ['small']]]);
    // taken away: the address only – its token stays for the next one
    assert.deepEqual((save({ jira: { url: '' } })[0] as { jira: object }).jira, { token: 't' });
    assert.deepEqual((save({ jira: { token: '' } })[0] as { jira?: object }).jira, undefined);
    assert.deepEqual(save({ aliases: { b: 'Bee' } })[0]!, { ...now(), models: ['a', { id: 'b', alias: 'Bee' }] });
    // nothing given: nothing changed
    const before = now();
    assert.deepEqual(save({})[0], before);
    // a server's address taken away: its models stay, and the next address is again the one of this server – not of another one of the file
    writeFileSync(file, JSON.stringify({ baseUrl: 'http://a/v1', models: ['m'], endpoints: [{ name: 'two', baseUrl: 'http://b/v1', models: ['n'] }] }));
    assert.match((save({ baseUrl: '' })[1] as string[])[0]!, /address is missing/);
    assert.deepEqual([readSettingsView().access.baseUrl, readSettingsView().access.models], ['', ['m']]);
    save({ baseUrl: 'http://c/v1' });
    assert.deepEqual(now(), { baseUrl: 'http://c/v1', models: ['m'], endpoints: [{ name: 'two', baseUrl: 'http://b/v1', models: ['n'] }] });
    // the values of the template that are still <...> are shown empty: the first field that is filled in is not held up by them
    writeFileSync(file, JSON.stringify({ baseUrl: '<address>', apiKey: '<key>', models: ['<model>'], helper: { baseUrl: '<small>', models: ['<x>'] }, jira: { url: '<jira>', token: '<token>' }, gitlab: { url: '<git>', token: '<t>', targetBranch: 'dev' } }));
    assert.deepEqual(save({ baseUrl: 'http://10.0.0.5:8000/v1' }), [{ baseUrl: 'http://10.0.0.5:8000/v1', models: [], gitlab: { targetBranch: 'dev' } }, []]);
    // a file with a token for both git servers (the screen closes the one for the other): GitLab's is the one that is
    // used, and a new token for it is saved like everything else
    save({ gitlab: { url: 'https://g.local/', token: 'g' } });
    assert.deepEqual(now().gitlab, { targetBranch: 'dev', url: 'https://g.local', token: 'g' });
    writeFileSync(file, JSON.stringify({ ...now(), azure: { token: 'by hand' } }));
    assert.deepEqual(save({ gitlab: { token: 'new' } })[1], []);
    assert.deepEqual([(now().gitlab as { token: string }).token, activeGit(parseConfig(normalizeRawConfig(now()))).kind], ['new', 'gitlab']);
    // an address taken away does not come back from settings.json (an earlier version kept it there)
    const set = readSettingsView().settingsPath;
    writeFileSync(set, JSON.stringify({ ...JSON.parse(readFileSync(set, 'utf8')), gitlab: { url: 'https://old.local' } }));
    save({ gitlab: { url: '' } });
    assert.equal(readSettingsView().access.gitlab.url, '');
    // … nor from the repository an earlier version was tried with
    writeFileSync(file, JSON.stringify({ gitlab: { url: 'https://g.local', repo: 'https://g.local/t/app.git', token: 'g' }, azure: { repo: 'https://tfs.local/tfs/C/P/_git/App' } }));
    save({ gitlab: { url: '' }, azure: { url: ' ' } });
    assert.deepEqual([now(), readSettingsView().access.gitlab.url, readSettingsView().access.azure?.url], [{ gitlab: { token: 'g' } }, '', '']);
    // the helper's address taken away to write another one: its key and what it is for are the person's own, and wait
    const small = { baseUrl: 'http://h/v1', apiKey: 'HK', roles: ['fast'] };
    writeFileSync(file, JSON.stringify({ baseUrl: 'http://a/v1', helper: small }));
    assert.deepEqual(save({ helper: { baseUrl: '' } }), [{ baseUrl: 'http://a/v1', helper: { ...small, baseUrl: '', models: [] } }, []]);
    assert.deepEqual(save({ helper: { baseUrl: 'http://h2/v1' } })[0], { baseUrl: 'http://a/v1', helper: { ...small, baseUrl: 'http://h2/v1', models: [] } });
  });

  it('the list of models written beside the one server of "endpoints" is the one shown and changed', () => {
    process.env.KURULTAY_HOME = tmpProject({});
    const file = join(process.env.KURULTAY_HOME, 'config.json');
    writeFileSync(file, JSON.stringify({ endpoints: [{ name: 'gpu', baseUrl: 'http://a/v1' }], models: ['a', { id: 'b', alias: 'Bee' }] }));
    const used = () => parseConfig(normalizeRawConfig(JSON.parse(readFileSync(file, 'utf8')))).endpoints.map((e) => e.models);
    assert.deepEqual([readSettingsView().access.models, readSettingsView().access.aliases, used()], [['a', 'b'], { b: 'Bee' }, [['a', 'b']]]);
    saveSettings({ access: { models: ['a', 'c'] } });
    assert.deepEqual([readSettingsView().access.models, used()], [['a', 'c'], [['a', 'c']]]);
  });

  it('a config.json made from the template is complete once the fields of the screen are filled in', () => {
    process.env.KURULTAY_HOME = tmpProject({});
    const file = join(process.env.KURULTAY_HOME, 'config.json');
    writeFileSync(file, readFileSync('config_template.json', 'utf8'));
    const r = saveSettings({ access: { baseUrl: 'http://10.0.0.5:8000/v1', models: ['a'] } });
    assert.deepEqual([r.view.unfilled, r.problems], [[], []]);
    assert.equal(loadConfig(process.env.KURULTAY_HOME, file).config.endpoints[0]!.baseUrl, 'http://10.0.0.5:8000/v1');
  });

  it('the language of the review is a choice of Turkish and English; the GitLab address is asked on its tab only; the send key and Model info are kept', () => {
    process.env.KURULTAY_HOME = tmpProject({});
    saveSettings({ access: { ...blank, baseUrl: 'http://10.0.0.5:8000/v1', models: ['a'] } });
    const field = (path: string) => readSettingsView().fields.find((f) => f.path === path)!;
    const lang = field('review.language');
    assert.equal(lang.type, 'enum');
    assert.deepEqual(lang.options?.map((o) => o.value), ['Turkish', 'English']);
    assert.deepEqual([lang.value, lang.advanced], ['Turkish', undefined]);
    // a language written by hand in another case is the option it names; another language is "custom"
    const file = readSettingsView().settingsPath;
    const put = (v: unknown) => writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), review: { language: v } }));
    put('english');
    assert.equal(field('review.language').value, 'English');
    put('Klingon');
    assert.equal(field('review.language').value, 'custom');
    // the GitLab address is on the GitLab tab's own card: not among the settings below it
    assert.equal(field('gitlab.url').advanced, true);
    // the key that sends: Ctrl+Enter until Enter is chosen; Model info closed until opened – both kept in settings.json "ui"
    const v0 = readSettingsView();
    assert.deepEqual([v0.sendKey, v0.modelInfo], ['enter', false], 'Enter sends by default');
    saveSettings({ ui: { sendKey: 'enter', modelInfo: true } });
    assert.deepEqual([readSettingsView().sendKey, readSettingsView().modelInfo], ['enter', true]);
    saveSettings({ theme: 'light' });
    assert.deepEqual([readSettingsView().sendKey, readSettingsView().modelInfo], ['enter', true], 'another save keeps them');
    saveSettings({ ui: { sendKey: 'ctrl-enter' } });
    assert.deepEqual([readSettingsView().sendKey, readSettingsView().modelInfo], ['ctrl-enter', true]);
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).ui, { theme: 'light', sendKey: 'ctrl-enter', modelInfo: true });
    // a diff window's text size (10–24 px, 13 by default) and its size (at least 480 × 320, none by default)
    assert.deepEqual([readSettingsView().diffText, readSettingsView().diffBox], [13, undefined]);
    saveSettings({ ui: { diffText: 16, diffBox: { w: 900.4, h: 600 } } });
    assert.deepEqual([readSettingsView().diffText, readSettingsView().diffBox], [16, { w: 900, h: 600 }]);
    saveSettings({ ui: { diffText: 99, diffBox: { w: 100, h: 100 } } });
    assert.deepEqual([readSettingsView().diffText, readSettingsView().diffBox], [24, { w: 480, h: 320 }]);
    saveSettings({ ui: { diffText: 2, diffBox: null as never } });
    assert.deepEqual([readSettingsView().diffText, readSettingsView().diffBox], [10, undefined], 'null: the usual size again');
    saveSettings({ theme: 'dark' });
    assert.equal(readSettingsView().diffText, 10, 'another save keeps it');
  });

  it('the settings of Kurultay\'s own agent (an earlier version): named once, then taken out of settings.json by the next save', () => {
    process.env.KURULTAY_HOME = tmpProject({});
    const file = join(process.env.KURULTAY_HOME, 'settings.json');
    writeFileSync(file, JSON.stringify({ orchestrator: { maxIterations: 6 }, tools: { allowCommands: false }, llm: { idleTimeoutMs: 5000, compactAt: 0.9 }, verify: { build: 'make', timeoutMs: 1 }, jira: { analyze: false, intervalMinutes: 9 } }));
    const v = readSettingsView();
    assert.deepEqual(v.obsolete, ['orchestrator', 'tools', 'llm.compactAt', 'jira.analyze', 'verify.timeoutMs']);
    saveSettings({ theme: 'light' });
    const s = JSON.parse(readFileSync(file, 'utf8'));
    assert.deepEqual([s.orchestrator, s.tools, s.llm.compactAt, s.jira.analyze, s.verify.timeoutMs], [undefined, undefined, undefined, undefined, undefined]);
    assert.deepEqual([s.llm.idleTimeoutMs, s.verify.build, s.jira.intervalMinutes, s.ui.theme], [5000, 'make', 9, 'light'], 'everything else stays');
    assert.deepEqual(readSettingsView().obsolete, []);
  });

  it('keeps what the screen does not show', () => {
    const raw = { endpoints: [{ name: 'gpu', baseUrl: 'http://a/v1', apiKey: 'x', models: [{ id: 'big', contextWindow: 9 }, 'other'] }, { name: 'two', baseUrl: 'http://b/v1' }], mcp: { servers: {} }, jira: { url: 'https://j', repos: { ABC: 'r' } } };
    const out = applyAccess(raw, { ...blank, baseUrl: 'http://c/v1', models: ['big', 'new'], jira: { url: 'https://j2', token: '', username: '', mention: '' } });
    const eps = out.endpoints as Array<Record<string, unknown>>;
    assert.equal(eps[0].baseUrl, 'http://c/v1');
    assert.equal(eps[0].apiKey, undefined);
    assert.deepEqual(eps[0].models, [{ id: 'big', contextWindow: 9 }, 'new']);
    assert.equal(eps[1].name, 'two');
    assert.deepEqual(out.mcp, { servers: {} });
    assert.deepEqual(out.jira, { url: 'https://j2', repos: { ABC: 'r' } });
    assert.equal(out.gitlab, undefined);
    assert.equal(out.helper, undefined);
    const withKey = applyAccess(raw, { ...blank, baseUrl: 'http://c/v1', apiKey: 'k2', models: [] });
    assert.equal((withKey.endpoints as Array<Record<string, unknown>>)[0].apiKey, 'k2');
    const g = applyGeneral({}, { totalMinutes: 2, jiraEveryMinutes: -1, waitForModelsMinutes: Number.NaN });
    assert.equal((g.llm as Record<string, number>).timeoutMs, 120_000);
    assert.equal((g.jira as Record<string, number>).intervalMinutes, 5, 'negative or missing numbers keep the old value');
    assert.equal((g.jira as Record<string, number>).maxWaitMinutes, 120);
  });
});

describe('desktop: skills', () => {
  it('lists, writes, renames, deletes and imports skills', () => {
    const home = tmpProject({});
    const proj = tmpProject({ '.agents/skills/repo-skill/SKILL.md': '---\nname: repo-skill\ndescription: from the repo\n---\nbody', 'README.md': 'x' });
    mkdirSync(join(home, 'projects', 'team_app', 'skills'), { recursive: true });
    mkdirSync(join(home, 'jira-work', 'gitlab.local_team_app', '.claude', 'skills', 'cloned'), { recursive: true });
    writeFileSync(join(home, 'jira-work', 'gitlab.local_team_app', '.claude', 'skills', 'cloned', 'SKILL.md'), '---\nname: cloned\ndescription: in the clone\n---\n');
    writeFileSync(join(home, 'projects', 'not-a-dir'), '');
    const projects = skillProjects([proj], home);
    assert.deepEqual(projects.map((p) => [p.name, p.kind]), [[proj.split(/[\\/]/).pop(), 'local'], ['team_app', 'jira']]);
    const local = projects[0];
    assert.deepEqual(listSkills('global', undefined, home), []);
    assert.deepEqual(listSkills('project', undefined, home), []);
    const repo = listSkills('project', local, home);
    assert.equal(repo[0].name, 'repo-skill');
    assert.equal(repo[0].editable, false);
    assert.match(repo[0].src, /from the repository · \.agents\/skills/);
    assert.equal(listSkills('project', projects[1], home)[0].name, 'cloned');
    renameSync(join(home, 'jira-work', 'gitlab.local_team_app'), join(home, 'jira-work', 'gitlab.local_team_app-0a1b2c3d4e'));
    assert.equal(listSkills('project', projects[1], home)[0]?.name, 'cloned', 'a clone folder with a mark');
    // write a project skill with its flags in the frontmatter
    const body = '---\nname: x\ndescription: Steps for drivers\nkeywords:\n  - old\n---\n# Driver\n1. do\n';
    const file = saveSkill({ dir: local.skillsDir, name: 'add-driver', body, enabled: false, always: true, keywords: ['Driver', ' uart '] });
    const text = readFileSync(file, 'utf8');
    assert.match(text, /^name: add-driver$/m);
    assert.match(text, /^enabled: false$/m);
    assert.match(text, /^always: true$/m);
    assert.match(text, /^keywords: \[driver, uart\]$/m);
    assert.doesNotMatch(text, /old/);
    const mine = listSkills('project', local, home).find((s) => s.name === 'add-driver')!;
    assert.equal(mine.editable, true);
    assert.equal(mine.enabled, false);
    assert.equal(mine.how, 'always');
    // rename moves the folder; names and descriptions are checked
    saveSkill({ dir: local.skillsDir, name: 'uart-driver', previous: 'add-driver', body: text, enabled: true, always: false, keywords: [] });
    assert.ok(!existsSync(join(local.skillsDir, 'add-driver')));
    const renamed = readSkillDir(local.skillsDir, 'mine', true)[0];
    assert.equal(renamed.how, 'on demand');
    assert.throws(() => saveSkill({ dir: local.skillsDir, name: 'Bad Name', body, enabled: true, always: false, keywords: [] }), /not a valid skill name/);
    assert.throws(() => saveSkill({ dir: local.skillsDir, name: 'nodesc', body: '# only a body', enabled: true, always: false, keywords: [] }), /needs a description/);
    saveSkill({ dir: local.skillsDir, name: 'second', body, enabled: true, always: false, keywords: ['k'] });
    assert.throws(() => saveSkill({ dir: local.skillsDir, name: 'second', previous: 'uart-driver', body, enabled: true, always: false, keywords: [] }), /already a skill/);
    // legacy single-file skills are listed, files without a description are not
    writeFileSync(join(local.skillsDir, 'legacy.md'), '---\ndescription: one file\n---\n');
    writeFileSync(join(local.skillsDir, 'notes.md'), 'no frontmatter');
    writeFileSync(join(local.skillsDir, 'README.md'), '---\ndescription: readme\n---\n');
    mkdirSync(join(local.skillsDir, 'empty-folder'));
    assert.deepEqual(readSkillDir(local.skillsDir, 'x', true).map((s) => s.name), ['legacy', 'second', 'uart-driver']);
    deleteSkill(local.skillsDir, 'legacy');
    deleteSkill(local.skillsDir, 'second');
    assert.deepEqual(readSkillDir(local.skillsDir, 'x', true).map((s) => s.name), ['uart-driver']);
    assert.throws(() => deleteSkill(local.skillsDir, '../etc'), /not a skill name/);
    // import: one skill folder, or a folder of skill folders
    const src = tmpProject({ 'a/SKILL.md': '---\nname: a\ndescription: A\n---\n', 'a/references/r.md': 'r', 'a/node_modules/x.js': 'x', 'b/SKILL.md': '---\nname: b\ndescription: B\n---\n', 'c/readme.txt': 'not a skill' });
    assert.deepEqual(importSkills(src, globalDir(home)), ['a', 'b']);
    assert.ok(existsSync(join(globalDir(home), 'a', 'references', 'r.md')));
    assert.ok(!existsSync(join(globalDir(home), 'a', 'node_modules')));
    assert.deepEqual(importSkills(join(src, 'a'), local.skillsDir), ['a']);
    assert.deepEqual(importSkills(join(globalDir(home), 'a'), globalDir(home)), [], 'a skill is not copied onto itself');
    assert.throws(() => importSkills(join(src, 'c'), globalDir(home)), /no skill in/);
    assert.throws(() => importSkills(join(src, 'none'), globalDir(home)), /no such folder/);
    assert.deepEqual(listSkills('global', undefined, home).map((s) => s.name), ['a', 'b']);
    // names with capitals, spaces or Turkish letters get the valid form: folder and SKILL.md name
    const odd = tmpProject({
      'Build-Rules/SKILL.md': '---\ndescription: no name, the folder gives it\n---\n',
      'kurallar/SKILL.md': '---\nname: Build Kuralları\ndescription: declared name\nkeywords: [x]\n---\n# Body\n',
      'ok-name/SKILL.md': '---\nname: ok-name\ndescription: already valid\n---\n',
    });
    const odir = join(home, 'odd-skills');
    assert.deepEqual(importSkills(odd, odir).sort(), ['build-kurallari', 'build-rules', 'ok-name']);
    assert.deepEqual(readdirSync(odir).sort(), ['build-kurallari', 'build-rules', 'ok-name'], 'folder names as on disk (Windows and macOS ignore case)');
    // imported before under its capitals: the same folder, renamed, gets the new files
    const before = join(home, 'before-skills');
    mkdirSync(join(before, 'Build-Rules'), { recursive: true });
    writeFileSync(join(before, 'Build-Rules', 'SKILL.md'), '---\ndescription: old\n---\n');
    writeFileSync(join(before, 'Build-Rules', 'old.md'), 'kept');
    assert.deepEqual(importSkills(join(odd, 'Build-Rules'), before), ['build-rules']);
    assert.deepEqual(readdirSync(before), ['build-rules']);
    assert.match(readFileSync(join(before, 'build-rules', 'SKILL.md'), 'utf8'), /no name, the folder gives it/);
    assert.ok(existsSync(join(before, 'build-rules', 'old.md')));
    const declared = readFileSync(join(odir, 'build-kurallari', 'SKILL.md'), 'utf8');
    assert.match(declared, /^name: build-kurallari$/m);
    assert.match(declared, /keywords: \[x\]/, 'the rest of the frontmatter stays');
    assert.match(declared, /# Body/);
    assert.equal(readFileSync(join(odir, 'ok-name', 'SKILL.md'), 'utf8'), '---\nname: ok-name\ndescription: already valid\n---\n', 'a valid skill is copied untouched');
    assert.equal(readFileSync(join(odir, 'build-rules', 'SKILL.md'), 'utf8'), '---\ndescription: no name, the folder gives it\n---\n');
    // the screen can edit and delete them now
    assert.deepEqual(readSkillDir(odir, 'x', true).map((s) => s.name), ['build-kurallari', 'build-rules', 'ok-name']);
    deleteSkill(odir, 'build-rules');
    assert.ok(!existsSync(join(odir, 'build-rules')));
    // two skills that would get one name: an error, nothing copied
    const clash = tmpProject({ 'My Skill/SKILL.md': '---\ndescription: one\n---\n', 'my_skill/SKILL.md': '---\ndescription: two\n---\n' });
    const cdir = join(home, 'clash-skills');
    assert.throws(() => importSkills(clash, cdir), /would both be imported as my-skill/);
    assert.ok(!existsSync(join(cdir, 'my-skill')));
    // nothing valid in the name: falls back to the folder, then to "skill"
    assert.equal(skillName('Build Kuralları'), 'build-kurallari');
    assert.equal(skillName('İŞLEM__Adımları  v2'), 'islem-adimlari-v2');
    assert.equal(skillName('---'), '');
    assert.equal(skillName('a'.repeat(63) + '-b'), 'a'.repeat(63));
    assert.deepEqual(importSkills(tmpProject({ 'Çalışma/SKILL.md': '---\nname: "!!!"\ndescription: d\n---\n' }), join(home, 'fb')), ['calisma']);
  });

  it('skills an agent wrote into its own place of the project are moved whole into Kurultay\'s skills: new, untracked ones only, named validly; the places it made go when empty', () => {
    const root = tmpProject({
      // there before the turn: the person's, untouched
      '.opencode/skills/theirs/SKILL.md': '---\nname: theirs\ndescription: T\n---\n',
      '.qwen/settings.json': '{}',
    });
    const before = agentSkillsBefore(root);
    assert.deepEqual([...before.skills], ['.opencode/skills/theirs']);
    assert.deepEqual([...before.places].sort(), ['.opencode', '.opencode/skills', '.qwen']);
    // the turn: OpenCode writes two skills with their files, Qwen Code one with an odd name, one is tracked by git, one folder has no SKILL.md
    const write = (rel: string, body: string) => {
      mkdirSync(join(root, rel, '..'), { recursive: true });
      writeFileSync(join(root, rel), body);
    };
    write('.opencode/skills/build-and-test/SKILL.md', '---\nname: build-and-test\ndescription: Build\n---\n# Build\n');
    write('.opencode/skills/build-and-test/scripts/build.sh', 'mvn -q package\n');
    write('.opencode/skills/build-and-test/references/layout.md', 'layout');
    write('.opencode/skills/api/SKILL.md', '---\nname: api\ndescription: API\n---\n');
    write('.opencode/skills/notes/readme.txt', 'not a skill');
    write('.qwen/skills/Kod Kuralları/SKILL.md', '---\ndescription: rules\n---\nbody\n');
    write('.qwen/skills/Kod Kuralları/assets/a.txt', 'a');
    write('.claude/skills/committed/SKILL.md', '---\nname: committed\ndescription: C\n---\n');
    write('.agents/skills/x/SKILL.md', '---\nname: x\ndescription: X\n---\n');
    write('.agents/other.txt', 'stays');
    const dest = join(root, '..', `${root.split(/[\\/]/).pop()}-state`, 'skills');
    const moved = adoptAgentSkills(root, dest, before, (p) => p.includes('committed'));
    assert.deepEqual(moved.map((m) => [m.from, m.name]), [
      ['.agents/skills/x', 'x'],
      ['.qwen/skills/Kod Kuralları', 'kod-kurallari'],
      ['.opencode/skills/api', 'api'],
      ['.opencode/skills/build-and-test', 'build-and-test'],
    ]);
    // moved whole: SKILL.md with its scripts, references and assets
    assert.equal(readFileSync(join(dest, 'build-and-test', 'scripts', 'build.sh'), 'utf8'), 'mvn -q package\n');
    assert.equal(readFileSync(join(dest, 'build-and-test', 'references', 'layout.md'), 'utf8'), 'layout');
    assert.equal(readFileSync(join(dest, 'build-and-test', 'SKILL.md'), 'utf8'), '---\nname: build-and-test\ndescription: Build\n---\n# Build\n', 'a valid one is untouched');
    assert.equal(readFileSync(join(dest, 'kod-kurallari', 'assets', 'a.txt'), 'utf8'), 'a');
    assert.equal(readFileSync(join(dest, 'kod-kurallari', 'SKILL.md'), 'utf8'), '---\ndescription: rules\nname: kod-kurallari\n---\nbody\n');
    assert.deepEqual(readSkillDir(dest, 'x', true).map((s) => s.name), ['api', 'build-and-test', 'kod-kurallari', 'x']);
    // nothing of them stays in the project
    for (const m of moved) assert.ok(!existsSync(join(root, m.from)), m.from);
    // the person's, the tracked one and the folder that is no skill stay
    assert.ok(existsSync(join(root, '.opencode/skills/theirs/SKILL.md')));
    assert.ok(existsSync(join(root, '.claude/skills/committed/SKILL.md')));
    assert.ok(existsSync(join(root, '.opencode/skills/notes/readme.txt')));
    // places made in the turn go when empty (.qwen/skills; .qwen was there before), others stay
    assert.ok(!existsSync(join(root, '.qwen/skills')));
    assert.ok(existsSync(join(root, '.qwen/settings.json')));
    assert.ok(!existsSync(join(root, '.agents/skills')));
    assert.ok(existsSync(join(root, '.agents/other.txt')), 'a place with other things in it stays');
    assert.ok(existsSync(join(root, '.claude/skills/committed')));
    // written again in a later turn: the newer one counts; a place there before the turn stays even when empty
    const again = agentSkillsBefore(root);
    write('.opencode/skills/api/SKILL.md', '---\nname: api\ndescription: API v2\n---\n');
    assert.deepEqual(adoptAgentSkills(root, dest, again, () => false).map((m) => m.name), ['api']);
    assert.match(readFileSync(join(dest, 'api', 'SKILL.md'), 'utf8'), /API v2/);
    // nothing new: nothing moved, nothing removed
    const empty = tmpProject({ '.opencode/skills/.keep': '' });
    rmSync(join(empty, '.opencode/skills/.keep'));
    assert.deepEqual(adoptAgentSkills(empty, dest, agentSkillsBefore(empty), () => false), []);
    assert.ok(existsSync(join(empty, '.opencode/skills')), 'an empty place that was there stays');
    for (const d of [root, empty, join(dest, '..')]) rmSync(d, { recursive: true, force: true });
  });

  it('sets frontmatter values and keeps the rest', () => {
    assert.equal(setFrontmatter('# body only\n', { name: 'x', always: true }), '---\nname: x\nalways: true\n---\n# body only\n');
    const t = setFrontmatter('---\nname: a\nkeywords: [x]\npaths:\n  - "src/**"\n---\n\nbody', { keywords: ['b c', 'd'], name: undefined });
    assert.equal(t, '---\nkeywords: ["b c", d]\npaths:\n  - "src/**"\n---\nbody');
    assert.equal(setFrontmatter('﻿---\nname: a\n---\nx', { enabled: false }), '---\nname: a\nenabled: false\n---\nx');
  });
});

const globalDir = (home: string) => join(home, 'skills');

describe('desktop: checks', () => {
  type Route = (url: string, init?: RequestInit) => { status: number; body?: unknown; text?: string };
  const fakeFetch = (route: Route): typeof fetch =>
    (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const r = route(url, init);
      if (r.status === -1) throw new Error('The operation was aborted due to timeout');
      return new Response(r.text ?? (r.body === undefined ? '' : JSON.stringify(r.body)), { status: r.status });
    }) as typeof fetch;

  it('tests Jira step by step', async () => {
    assert.equal((await testJira(undefined)).rows[0].st, 'fail');
    const full = await testJira({ url: 'https://jira.local', token: 't', transition: 'In Review' }, {
      fetch: fakeFetch((u) => {
        if (u.endsWith('/serverInfo')) return { status: 200, body: { version: '8.20.4', deploymentType: 'Server' } };
        if (u.endsWith('/myself')) return { status: 200, body: { displayName: 'Oz' } };
        if (u.includes('/search')) return { status: 200, body: { issues: [{ key: 'A-1', fields: { summary: 's', description: 'do it @kurultay' } }] } };
        if (u.includes('/mypermissions')) return { status: 200, body: { permissions: { ADD_COMMENTS: { havePermission: true } } } };
        return { status: 404 };
      }),
    });
    assert.equal(full.version, 'Jira 8.20');
    assert.deepEqual(full.rows.map((r) => r.st), ['ok', 'ok', 'ok', 'ok', 'ok']);
    assert.match(full.rows[2].detail, /1 issue assigned to you that mention @kurultay/);
    assert.match(full.rows[4].detail, /In Review/);
    const partly = await testJira({ url: 'https://jira.local', username: 'oz', password: 'pw' }, {
      fetch: fakeFetch((u) => {
        if (u.endsWith('/serverInfo')) return { status: 200, body: {} };
        if (u.endsWith('/myself')) return { status: 200, body: {} };
        if (u.includes('/search')) return { status: 500, text: 'down' };
        if (u.includes('/mypermissions')) return { status: 200, body: { permissions: { ADD_COMMENTS: { havePermission: false } } } };
        return { status: 404 };
      }),
    });
    assert.deepEqual(partly.rows.map((r) => r.st), ['ok', 'ok', 'fail', 'warn', 'warn']);
    assert.match(partly.rows[1].detail, /the password is valid/);
    const perm = await testJira({ url: 'https://jira.local', token: 't' }, { fetch: fakeFetch((u) => (u.includes('/mypermissions') ? { status: 404 } : u.endsWith('/myself') ? { status: 200, body: { name: 'oz' } } : u.includes('search') ? { status: 200, body: { issues: [] } } : { status: 200, body: {} })) });
    assert.match(perm.rows[3].detail, /could not be checked/);
    const badLogin = await testJira({ url: 'https://jira.local', token: 'bad' }, { fetch: fakeFetch((u) => (u.endsWith('/serverInfo') ? { status: 200, body: { version: '9' } } : { status: 401, text: 'no' })) });
    assert.deepEqual(badLogin.rows.map((r) => r.st), ['ok', 'fail']);
    const down = await testJira({ url: 'https://jira.local', token: 't' }, { fetch: fakeFetch(() => ({ status: -1 })), timeoutMs: 1000 });
    assert.match(down.rows[0].detail, /no answer within 1 s/);
  });

  it('tests GitLab with the address alone: the server, the token and the merge requests – no repository is asked for', async () => {
    const seen: string[] = [];
    const server = (over: Record<string, number> = {}): typeof fetch =>
      (async (input: string | URL | Request) => {
        const u = String(input instanceof Request ? input.url : input);
        seen.push(u);
        for (const [k, st] of Object.entries(over)) if (u.includes(k)) return new Response('', { status: st });
        if (u.endsWith('/api/v4/version')) return Response.json({ version: '19.2.7-ee' });
        if (u.endsWith('/personal_access_tokens/self')) return Response.json({ scopes: ['api'], expires_at: null });
        if (u.includes('/api/v4/merge_requests?')) return Response.json(Array.from({ length: 7 }, (_, i) => ({ iid: i + 1, project_id: 1 })));
        return new Response('', { status: 404 });
      }) as typeof fetch;
    const git = async () => {
      throw new Error('git must not run without a repository');
    };
    // the address under a path of its own, with a slash at the end
    const r = await testGitLab({ url: 'https://gitlab.local/gitlab/', token: 'x' }, { fetch: server(), git });
    assert.equal(r.version, 'GitLab 19.2');
    assert.deepEqual(r.rows.map((x) => [x.label, x.st]), [['GitLab answers', 'ok'], ['Token', 'ok'], ['Merge requests', 'ok']]);
    assert.match(r.rows[2].detail, /7 open merge requests in your projects/);
    assert.ok(seen.every((u) => u.startsWith('https://gitlab.local/gitlab/api/v4/')), seen.join(' '));
    // the very list Review reads: a smaller question – one merge request of it – was answered by a server that gave the list up
    assert.deepEqual(seen.filter((u) => u.includes('/merge_requests?')).map((u) => u.split('?')[1]), ['state=opened&scope=all&order_by=updated_at&sort=desc&per_page=100&page=1']);
    assert.ok(!seen.some((u) => u.includes('/projects/')), 'no project is asked about');
    // more than Review reads
    const many = (async (input: string | URL | Request) => (String(input).includes('/merge_requests?') ? Response.json([{ iid: 1, project_id: 1 }], { headers: { 'x-next-page': String(Number(new URL(String(input)).searchParams.get('page')) + 1) } }) : server()(input))) as typeof fetch;
    assert.match((await testGitLab({ url: 'https://gitlab.local/gitlab/', token: 'x' }, { fetch: many, git })).rows[2].detail, /^more than \d+ open merge requests in your projects – the Review screen shows them/);
    // gitlab.com, one of whose projects does not answer: it works, and what is missing is said
    const part = (async (input: string | URL | Request) => {
      const u = String(input);
      if (u.endsWith('/user')) return Response.json({ username: 'oz' });
      if (u.includes('/projects?')) return Response.json([{ id: 1 }, { id: 2 }]);
      if (u.includes('/projects/2/')) return Response.json({ message: 'busy' }, { status: 500 });
      if (u.includes('/projects/1/')) return Response.json([{ iid: 1, project_id: 1 }]);
      if (u.includes('/merge_requests?')) return Response.json([]);
      return server()(input);
    }) as typeof fetch;
    assert.deepEqual((await testGitLab({ url: 'https://gitlab.com', token: 'x' }, { fetch: part, git })).rows[2], { st: 'warn', label: 'Merge requests', detail: '1 open merge request; 1 project could not be read – GitLab: HTTP 500 for /projects/2/merge_requests – busy' });
    // a token that may not read them: said as a failure
    const denied = await testGitLab({ url: 'https://gitlab.local', token: 'x' }, { fetch: server({ '/merge_requests?': 403 }), git });
    assert.deepEqual(denied.rows.find((x) => x.label === 'Merge requests')?.st, 'fail');
    assert.match(denied.rows.find((x) => x.label === 'Merge requests')?.detail ?? '', /HTTP 403.*scope api/);
    // without a token the merge requests are not asked for
    seen.length = 0;
    const noToken = await testGitLab({ url: 'https://gitlab.local' }, { fetch: server(), git });
    assert.deepEqual(noToken.rows.map((x) => x.label), ['GitLab answers', 'Token']);
    assert.ok(!seen.some((u) => u.includes('merge_requests')));
    // a server that does not answer: said at once, nothing else is tried
    const down = await testGitLab({ url: 'https://gitlab.local', token: 'x' }, { fetch: (async () => { throw new Error('connect ECONNREFUSED'); }) as typeof fetch, git });
    assert.deepEqual(down.rows.map((x) => [x.label, x.st]), [['GitLab answers', 'fail']]);
  });

  it('tests GitLab step by step', async () => {
    const noRepo = await testGitLab({});
    assert.deepEqual(noRepo.rows.map((r) => [r.label, r.st]), [['GitLab address', 'fail']]);
    assert.match(noRepo.rows[0].detail, /not set – enter the GitLab address$/);
    const badUrl = await testGitLab({ repo: '::nonsense' });
    assert.equal(badUrl.rows[0].st, 'fail');
    const routes = (over: Record<string, { status: number; body?: unknown; text?: string }> = {}) =>
      fakeFetch((u) => {
        for (const [k, v] of Object.entries(over)) if (u.includes(k)) return v;
        if (u.endsWith('/api/v4/version')) return { status: 200, body: { version: '19.2.7-ee' } };
        if (u.includes('/api/v4/merge_requests?')) return { status: 200, body: [] };
        if (u.endsWith('/personal_access_tokens/self')) return { status: 200, body: { scopes: ['api'], expires_at: new Date(Date.now() + 41 * 86_400_000).toISOString() } };
        if (u.includes('/repository/branches/')) return { status: 200, body: {} };
        if (u.includes('/repository/files/.gitmodules')) return { status: 200, text: '[submodule "lib"]\n  path = lib\n  url = ../lib.git\n[submodule "ext"]\n  url = https://github.com/x/ext.git\n' };
        if (u.includes('/api/v4/projects/')) return { status: 200, body: { default_branch: 'main', permissions: { project_access: { access_level: 30 }, group_access: null } } };
        return { status: 404 };
      });
    const git = async (args: string[]) => (args[2]?.includes('github.com') ? { code: 128, stderr: 'fatal: unable to access' } : { code: 0, stderr: '' });
    const r = await testGitLab({ repo: 'https://gitlab.local/team/app.git', token: 'x' }, { fetch: routes(), git });
    assert.equal(r.version, 'GitLab 19.2');
    assert.deepEqual(r.rows.map((x) => [x.label, x.st]), [
      ['GitLab answers', 'ok'],
      ['Token', 'ok'],
      ['Repository access', 'ok'],
      ['git over HTTPS', 'ok'],
      ['Target branch', 'ok'],
      ['Submodules', 'warn'],
      ['Merge requests', 'ok'],
    ]);
    assert.match(r.rows[1].detail, /scope api · expires in 4\d days/);
    assert.match(r.rows[2].detail, /team\/app · Developer: may push/);
    assert.match(r.rows[4].detail, /main exists \(the default branch\)/);
    assert.match(r.rows[5].detail, /1 of 2 reachable: x\/ext\.git cannot be fetched/);
    const weak = await testGitLab({ repo: 'https://gitlab.local/team/app.git', token: 'x', targetBranch: 'dev' }, {
      fetch: routes({
        '/personal_access_tokens/self': { status: 200, body: { scopes: ['read_repository'], expires_at: null } },
        '/repository/branches/': { status: 404 },
        '/repository/files/.gitmodules': { status: 404 },
        '/api/v4/projects/': { status: 200, body: { permissions: { project_access: null, group_access: { access_level: 20 } } } },
      }),
      git: async () => ({ code: 128, stderr: 'fatal: Authentication failed\n' }),
    });
    assert.deepEqual(weak.rows.map((x) => x.st), ['ok', 'warn', 'fail', 'fail', 'fail', 'ok', 'ok']);
    assert.match(weak.rows[1].detail, /does not expire – without "api"/);
    assert.match(weak.rows[2].detail, /Reporter – Developer is needed/);
    assert.match(weak.rows[3].detail, /Authentication failed – check the token/);
    // git's whole error, with what usually causes it
    assert.equal(gitFailure("Cloning…\nfatal: unable to access 'https://g/a.git/': SSL peer certificate or SSH remote key was not OK\n", 128), "Cloning… · fatal: unable to access 'https://g/a.git/': SSL peer certificate or SSH remote key was not OK – git does not trust the server certificate (an SSL-inspecting proxy or antivirus?): git config --global http.sslBackend schannel makes git use the Windows certificate store, like the browser");
    assert.match(gitFailure('schannel: next InitializeSecurityContext failed: CRYPT_E_NO_REVOCATION_CHECK', 128), /http\.schannelCheckRevoke false/);
    assert.match(gitFailure('fatal: Could not resolve host: g', 128), /cannot be resolved/);
    assert.equal(gitFailure('', 5), 'exit code 5');
    // Windows: git uses the Windows certificate store unless the user chose a backend
    // paths over 260 characters on Windows (deep Java packages): every git command allows them
    assert.deepEqual(longPaths('win32'), ['-c', 'core.longpaths=true']);
    assert.deepEqual(longPaths('linux'), []);
    assert.deepEqual(await windowsTls('linux'), []);
    assert.deepEqual(await windowsTls('win32', async () => 1), ['-c', 'http.sslBackend=schannel']);
    assert.deepEqual(await windowsTls('win32', async () => 0), []);
    // a backend the user chose (Git for Windows with OpenSSL) refused the company's certificate: once more with the Windows store
    const certFail = "fatal: unable to access 'https://dev.azure/Coll/_git/app/': SSL certificate problem: unable to get local issuer certificate";
    assert.equal(schannelRetry(['fetch', 'origin'], certFail, 'linux'), undefined, 'only on Windows');
    assert.equal(schannelRetry(['fetch', 'origin'], 'fatal: Could not resolve host: g', 'win32'), undefined, 'only a certificate trouble');
    assert.equal(schannelRetry(['-c', 'http.sslBackend=schannel', 'fetch'], certFail, 'win32'), undefined, 'not when the store was asked already');
    assert.deepEqual(schannelRetry(['fetch', 'origin'], certFail, 'win32'), ['-c', 'http.sslBackend=schannel', 'fetch', 'origin']);
    assert.deepEqual(await windowsTls('win32', async () => 0), [], 'a test run of its own is not changed');
    assert.match(weak.rows[4].detail, /dev: HTTP 404 – no such branch/);
    const expired = await testGitLab({ repo: 'https://gitlab.local/team/app.git', token: 'x' }, {
      fetch: routes({ '/personal_access_tokens/self': { status: 200, body: { scopes: ['api'], expires_at: '2020-01-01' } }, '/api/v4/projects/': { status: 404 }, '/repository/files/.gitmodules': { status: 500 } }),
      git: async () => {
        throw new Error('spawn git ENOENT');
      },
    });
    assert.equal(expired.rows[1].st, 'fail');
    assert.match(expired.rows[2].detail, /no such project/);
    assert.match(expired.rows[3].detail, /is git installed/);
    assert.equal(expired.rows.find((x) => x.label === 'Target branch'), undefined, 'no target branch known: not checked');
    const soon = await testGitLab({ repo: 'https://gitlab.local/team/app.git', token: 'x', targetBranch: 'main' }, {
      fetch: routes({ '/personal_access_tokens/self': { status: 403 }, '/repository/files/.gitmodules': { status: 500 } }),
      git: async () => ({ code: 0, stderr: '' }),
    });
    assert.match(soon.rows[1].detail, /could not be read \(HTTP 403\)/);
    assert.match(soon.rows.find((x) => x.label === 'Submodules')!.detail, /HTTP 500/);
    const near = await testGitLab({ repo: 'https://gitlab.local/team/app.git', token: 'x' }, { fetch: routes({ '/personal_access_tokens/self': { status: 200, body: { scopes: ['api'], expires_at: new Date(Date.now() + 3 * 86_400_000).toISOString() } } }), git });
    assert.equal(near.rows[1].st, 'warn');
    const noToken = await testGitLab({ repo: 'https://gitlab.local/team/app.git' }, { fetch: routes({ '/api/v4/version': { status: 401 } }), git });
    assert.deepEqual(noToken.rows.slice(0, 2).map((x) => x.st), ['fail', 'warn']);
    const v404 = await testGitLab({ repo: 'https://gitlab.local/team/app.git' }, { fetch: routes({ '/api/v4/version': { status: 404 } }), git });
    assert.equal(v404.rows[0].st, 'warn');
    const offline = await testGitLab({ repo: 'https://gitlab.local/team/app.git' }, { fetch: fakeFetch(() => ({ status: -1 })), timeoutMs: 2000 });
    assert.match(offline.rows[0].detail, /no answer within 2 s/);
    const errs = await testGitLab({ repo: 'https://gitlab.local/team/app.git', token: 'x', targetBranch: 'main' }, {
      fetch: fakeFetch((u) => (u.endsWith('/version') ? { status: 200, body: {} } : { status: -1 })),
      git,
      timeoutMs: 1000,
    });
    assert.deepEqual(errs.rows.map((x) => x.st), ['ok', 'warn', 'fail', 'ok', 'fail', 'warn', 'fail']);
    assert.match(errs.rows[6].detail, /^cannot be read: /);
  });

  it('names the role of every model', () => {
    const cfg = parseConfig({ baseUrl: 'http://a/v1', models: ['big', 'small'], helper: { baseUrl: 'http://h/v1', models: ['tiny'] } });
    assert.equal(modelRole(cfg, 'big@main'), 'primary');
    assert.equal(modelRole(cfg, 'small@main'), 'backup');
    assert.equal(modelRole(cfg, 'tiny@helper'), 'helper');
    const pinned = parseConfig({ baseUrl: 'http://a/v1', models: ['big', { id: 'small', primary: true }] });
    assert.equal(modelRole(pinned, 'small@main'), 'primary');
    assert.equal(modelRole(pinned, 'big@main'), 'backup');
    // the router prefers the same model the screen calls primary (a list saved by the screens marks none)
    for (const c of [cfg, pinned]) {
      const r = new Router(c);
      r.register(['big', 'small'].map((m) => ({ ...defaultCapabilities(m, 'main'), notes: [], probedAt: 'test' })));
      for (const k of ['big@main', 'small@main']) assert.equal(r.isPrimary(r.get(k)!), modelRole(c, k) === 'primary', k);
    }
    const rows = modelRows(cfg, [{ key: 'big@main', model: 'big', reachable: false, notes: ['down'] } as never]);
    assert.deepEqual(rows[0], { name: 'big', key: 'big@main', role: 'primary', reachable: false, notes: ['down'] });
  });
});

describe('Jira: branch words and the Conventional Commits header', () => {
  it('turns a model answer into a type and branch words', async () => {
    const { branchName, commitHeader, describeWork } = await import('../../src/integrations/gitlab.js');
    assert.deepEqual(describeWork('feat/show-threat-id-column'), { type: 'feat', words: 'show-threat-id-column' });
    assert.deepEqual(describeWork('Fix: Login Timeout!'), { type: 'fix', words: 'login-timeout' });
    assert.deepEqual(describeWork('refactor(ui): Table Model'), { type: 'refactor', words: 'table-model' });
    assert.deepEqual(describeWork('<think>hmm</think>\nBranch name:\n`fix-crash-on-empty-name`'), { type: 'fix', words: 'fix-crash-on-empty-name' }, 'no type given: fix when the words say so');
    assert.deepEqual(describeWork('It is about names.\n</think>\nfeat/show-names'), { type: 'feat', words: 'show-names' }, 'the start of the thought is not marked');
    assert.deepEqual(describeWork('Göster Çizelge Sütunu'), { type: 'feat', words: 'goster-cizelge-sutunu' });
    assert.equal(describeWork('one two three four five six seven eight')!.words, 'one-two-three-four-five-six');
    assert.equal(describeWork('averyveryverylongwordthatgoeson-andanotherlongwordhere')!.words, 'averyveryverylongwordthatgoeson');
    assert.equal(describeWork('  \n***\n'), undefined);
    assert.equal(describeWork('feat/!!!'), undefined);
    assert.equal(branchName('ABC-12', 'kurultay/', 'show-threat-id'), 'kurultay/ABC-12-show-threat-id');
    assert.equal(branchName('ABC-12', 'feature/{key}/x', 'w'), 'feature/ABC-12/x-w');
    // no scope: "type: words" (the issue key goes in the commit body)
    assert.equal(commitHeader('Tehdit ID göster', { type: 'feat', words: 'show-threat-id-column' }), 'feat: show threat id column');
    assert.equal(commitHeader('Kayıt butonu hatası düzelt.'), 'fix: Kayıt butonu hatası düzelt');
    assert.equal(commitHeader('Add CSV export'), 'feat: Add CSV export');
    // a long summary is shortened at a word: the title stays short
    const long = commitHeader('When the operator opens the threat list after a reconnect the identifiers of the tracks are shown twice and the export fails');
    assert.ok(long.length <= 72, long);
    assert.match(long, /^feat: When the operator opens the threat list after a reconnect\b/);
  });
});

describe('connection errors say why', () => {
  it('names the cause of "fetch failed" and what it usually means', async () => {
    const { errorMessage, networkHint } = await import('../../src/util/async.js');
    const tlsErr = Object.assign(new Error('unable to get local issuer certificate'), { code: 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY' });
    const failed = new TypeError('fetch failed', { cause: tlsErr });
    assert.equal(errorMessage(failed), 'fetch failed (UNABLE_TO_GET_ISSUER_CERT_LOCALLY: unable to get local issuer certificate)');
    assert.match(networkHint(errorMessage(failed))!, /company certificate/);
    const refused = new TypeError('fetch failed', { cause: new AggregateError([Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:8000'), { code: 'ECONNREFUSED' })]) });
    assert.equal(errorMessage(refused), 'fetch failed (connect ECONNREFUSED 10.0.0.5:8000)');
    assert.match(networkHint(errorMessage(refused))!, /nothing answers/);
    assert.equal(errorMessage(new Error('outer', { cause: new Error('inner', { cause: 'root' }) })), 'outer (inner – root)');
    assert.equal(errorMessage(new Error('same', { cause: new Error('same') })), 'same');
    assert.equal(errorMessage(new Error('x', { cause: 42 })), 'x');
    assert.equal(errorMessage('plain'), 'plain');
    assert.match(networkHint('net::ERR_NAME_NOT_RESOLVED')!, /name is not found/);
    assert.match(networkHint('net::ERR_PROXY_CONNECTION_FAILED')!, /proxy/);
    assert.match(networkHint('net::ERR_CONNECTION_TIMED_OUT')!, /firewall/);
    assert.match(networkHint('net::ERR_CERT_AUTHORITY_INVALID')!, /certificate/);
    assert.equal(networkHint('HTTP 401'), undefined);
  });

  it('says "Not connected" in plain words instead of net::ERR_… codes', async () => {
    const { connectionText } = await import('../../src/util/async.js');
    assert.equal(connectionText('net::ERR_INTERNET_DISCONNECTED'), 'Not connected – this computer has no network connection');
    assert.match(connectionText('jira GET https://jira.local/rest/api/2/search: net::ERR_NAME_NOT_RESOLVED'), /^Not connected – the server name is not found/);
    assert.match(connectionText('net::ERR_NETWORK_CHANGED'), /^Not connected – the network changed/);
    assert.doesNotMatch(connectionText('net::ERR_CONNECTION_TIMED_OUT'), /ERR_/);
    for (const m of ['EMPTY_RESPONSE', 'INCOMPLETE_CHUNKED_ENCODING', 'CONTENT_LENGTH_MISMATCH', 'HTTP2_PING_FAILED']) assert.match(connectionText(`net::ERR_${m}`), /^Not connected – the connection was closed before the whole answer came/);
    assert.match(connectionText('net::ERR_NO_BUFFER_SPACE'), /^Not connected – this computer had no free port/);
    for (const m of ['TIMED_OUT', 'CONNECTION_ABORTED']) assert.match(connectionText(`net::ERR_${m}`), /^Not connected – no connection – a firewall/);
    assert.equal(connectionText('HTTP 401: unauthorised'), 'HTTP 401: unauthorised', 'other errors stay as they are');
  });

  it('says what an HTTP error of a model server means', async () => {
    const { httpText } = await import('../../src/util/async.js');
    assert.match(httpText('HTTP 503 (kimi@nvidia): {"message":"router policy queue max_wait_ms limit reached","type":"Overloaded"}'), /^Busy \(HTTP 503\) – the provider is overloaded/);
    assert.match(httpText('HTTP 401 (m@x): invalid key'), /^Refused \(HTTP 401\) – the API key/);
    assert.match(httpText('HTTP 429 (m@x): slow down'), /^Rate limited/);
    assert.match(httpText('HTTP 404 (m@x): no such model'), /model name and the address/);
    assert.equal(httpText('something else'), 'something else');
  });

  it('a stage opened again keeps its first start: its time is the whole stage', () => {
    let now = 0;
    const log = new WorkLog('session', () => now);
    log.begin('agent');
    now = 22 * 60_000;
    log.end('agent', 'done');
    log.begin('verify');
    now += 3000;
    log.begin('agent');
    log.end('agent', 'done');
    assert.equal(log.snapshot().stages.find((s) => s.id === 'agent')!.time, '22:03');
  });

  it('a test row and an unreachable model carry the hint', async () => {
    const { testJira, modelRows } = await import('../../src/desktop/checks.js');
    const { parseConfig } = await import('../../src/config.js');
    const cert = (async () => {
      throw new TypeError('fetch failed', { cause: Object.assign(new Error('self-signed certificate in certificate chain'), { code: 'SELF_SIGNED_CERT_IN_CHAIN' }) });
    }) as unknown as typeof fetch;
    const r = await testJira({ url: 'https://jira.local', token: 't' }, { fetch: cert });
    assert.match(r.rows[0].detail, /SELF_SIGNED_CERT_IN_CHAIN.*– the server's certificate is not trusted/);
    const quiet = (async () => {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    }) as unknown as typeof fetch;
    assert.match((await testJira({ url: 'https://jira.local', token: 't' }, { fetch: quiet, timeoutMs: 1000 })).rows[0].detail, /no answer within 1 s – no connection – a firewall/);
    const cfg = parseConfig({ baseUrl: 'http://a/v1', models: ['m'] });
    const rows = modelRows(cfg, [{ key: 'm@main', model: 'm', reachable: false, notes: ['unreachable: connection error (m@main): fetch failed (connect ECONNREFUSED 10.0.0.5:8000)'] } as never, { key: 'n@main', model: 'n', reachable: false, notes: ['unreachable: HTTP 401'] } as never, { key: 'o@main', model: 'o', reachable: false, notes: [] } as never]);
    assert.equal(rows[0].error, 'Not connected – nothing answers at this address and port – is the server running, is the port right?');
    assert.match(rows[0].detail!, /ECONNREFUSED 10\.0\.0\.5:8000/, 'the error as it came stays as the detail');
    assert.match(rows[1].error!, /^Refused \(HTTP 401\) – the API key/, 'an HTTP error in plain words');
    assert.equal(rows[1].detail, 'HTTP 401', 'the status as it came stays as the detail');
    assert.equal(rows[2].error, undefined);
  });
});

describe('desktop: one layout with the console', () => {
  it('moves the files of ~/.kurultay/desktop (up to 0.2.4) to the common places', async () => {
    const { migrateDesktopFolder } = await import('../../src/desktop/service.js');
    const home = tmpProject({
      'desktop/sessions/s1.json': '{"id":"s1"}',
      'desktop/jira/ABC-1.json': '{}',
      'desktop/checks.json': '{"jira":{}}',
      'desktop/state.json': '{"jiraWatch":true}',
      'jira-state.json': '{"issues":{"ABC-1":{"status":"merge-request"}}}',
      'sessions/kept.json': '{}',
    });
    migrateDesktopFolder(home);
    assert.ok(!existsSync(join(home, 'desktop')));
    assert.ok(existsSync(join(home, 'sessions', 's1.json')) && existsSync(join(home, 'sessions', 'kept.json')));
    assert.ok(existsSync(join(home, 'jira-logs', 'ABC-1.json')));
    assert.ok(existsSync(join(home, 'checks.json')));
    const js = JSON.parse(readFileSync(join(home, 'jira-state.json'), 'utf8'));
    assert.deepEqual([js.watch, js.issues['ABC-1'].status], [true, 'merge-request']);
    migrateDesktopFolder(home); // nothing left to move
    migrateDesktopFolder(tmpProject({}));
  });
});
