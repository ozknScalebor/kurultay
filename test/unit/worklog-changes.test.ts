import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { WorkLog, type LogStep, type WorkLogChanges } from '../../src/desktop/worklog.js';

/** What the window does with the answers: the steps it knows by their numbers, the stages as they are now. */
class Reader {
  known = new Map<number, LogStep>();
  at?: { uid: string; rev: number };
  read(log: WorkLog): WorkLogChanges {
    const c = log.changes(this.at);
    for (const [n, s] of c.steps) this.known.set(n, s);
    this.at = { uid: c.uid, rev: c.rev };
    return c;
  }
  shown(c: WorkLogChanges) {
    return c.stages.map(({ ids, ...st }) => ({ ...st, lines: ids.map((n) => this.known.get(n)) }));
  }
}

describe('work log: what is new since it was last read', () => {
  it('all of it first, then only the steps that are new or changed; put together it is the log', () => {
    const log = new WorkLog('session', () => 1000);
    log.begin('agent');
    const one = log.step('run', 'running a', ['$ a']);
    for (let i = 0; i < 50; i++) log.step('read', `reading ${i}`, ['x'.repeat(300)]);
    const r = new Reader();
    assert.equal(r.read(log).steps.length, 51);
    assert.equal(r.read(log).steps.length, 0, 'nothing changed: nothing is sent');
    // more output of an earlier step, another title, a new step
    log.add(one, ['done']);
    assert.deepEqual(r.read(log).steps.map(([, s]) => s.what), ['running a']);
    log.retitle(one, 'running a, again');
    log.step('edit', 'editing b', ['+b']);
    const c = r.read(log);
    assert.deepEqual(c.steps.map(([, s]) => s.what), ['running a, again', 'editing b']);
    assert.deepEqual(r.shown(c), log.snapshot().stages);
  });

  it('steps dropped from the front of a very long log go; another log is read from its start', () => {
    const log = new WorkLog('session', () => 1000);
    log.begin('agent');
    const r = new Reader();
    for (let i = 0; i < 400; i++) log.step('read', `reading ${i}`);
    r.read(log);
    for (let i = 0; i < 5; i++) log.step('read', `later ${i}`);
    const c = r.read(log);
    assert.equal(c.steps.length, 5);
    assert.deepEqual(r.shown(c), log.snapshot().stages);
    const next = new WorkLog('session', () => 1000);
    next.step('info', 'another turn');
    assert.deepEqual(next.changes(r.at).steps.map(([, s]) => s.what), ['another turn']);
  });
});

describe('work log: what an agent\'s program says beside the work', () => {
  it('is a line of its own; what is not as the person set it up is a warning', () => {
    const log = new WorkLog('session', () => 1000);
    log.onAgentEvent({ type: 'note', text: 'Background shell "npm test" completed.\nmore' }, 'Claude Code');
    log.onAgentEvent({ type: 'note', text: ' The MCP server wiki did not answer. ', warn: true }, 'Claude Code');
    assert.deepEqual(log.snapshot().stages.flatMap((s) => s.lines).map((l) => [l.k, l.what]), [['info', 'Background shell "npm test" completed.'], ['warn', 'The MCP server wiki did not answer.']]);
  });
});
