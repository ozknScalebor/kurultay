import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { ClaudeProcess, type ClaudeHandlers, type ClaudeMessage } from '../../src/agents/claude-control.js';

/** One running program that speaks Claude Code's lines: what is asked in both directions, and its end. */

const open: ClaudeProcess[] = [];
afterEach(() => { for (const p of open.splice(0)) p.kill(); });
const never = new Promise<never>(() => undefined);

/** a program of a few words: `out(message)` says something, `on(m)` gets what it is told */
function program(script: string, on: Partial<ClaudeHandlers> = {}) {
  const p = new ClaudeProcess({
    command: process.execPath, cwd: process.cwd(), env: process.env,
    args: ['-e', `const out = (m) => process.stdout.write(JSON.stringify(m) + '\\n'); let on = () => {}; require('node:readline').createInterface({ input: process.stdin }).on('line', (l) => on(JSON.parse(l))); ${script}`],
  }, { ask: () => never, before: () => ({}), ...on });
  open.push(p);
  const said: ClaudeMessage[] = [];
  let errors = '';
  p.on('message', (m) => said.push(m));
  p.on('stderr', (t) => (errors += t));
  return { p, said, errors: () => errors, gone: new Promise<void>((r) => p.once('exit', () => r())) };
}
const until = async (ready: () => unknown, ms = 10_000): Promise<void> => {
  for (const end = Date.now() + ms; !ready(); await new Promise((r) => setTimeout(r, 10))) if (Date.now() > end) throw new Error('it did not come to that');
};

describe('Claude Code: the lines between it and Kurultay', () => {
  it('the first thing it is told: every call of a tool and every work tree is asked about, for as long as the person needs, and is not made when that fails', async () => {
    const { p } = program("on = (m) => out({ type: 'control_response', response: { request_id: m.request_id, subtype: 'success', response: m.request } });");
    const ask = [{ matcher: null, hookCallbackIds: ['kurultay'], timeout: 2_000_000, onFailure: 'block' }];
    assert.deepEqual(await p.start(), { subtype: 'initialize', hooks: { PreToolUse: ask, WorktreeCreate: ask, SubagentStart: ask, SessionStart: [{ ...ask[0]!, matcher: 'compact' }] } });
  });

  it('every question of it has an answer: one nobody knows here, one whose answer fails', async () => {
    const { said } = program(`on = (m) => out({ type: 'heard', answer: m.response });
      for (const [request_id, request] of [['a', { subtype: 'something_new' }], ['b', { subtype: 'hook_callback', input: {} }], ['c', { subtype: 'can_use_tool' }], ['d', { subtype: 'hook_callback', input: { ok: true } }]]) out({ type: 'control_request', request_id, request });`,
    { before: (c) => { if (c.ok) return { fine: true }; throw new Error('it broke'); }, ask: () => Promise.reject(new Error('nobody is there')) });
    await until(() => said.length === 4);
    assert.deepEqual(Object.fromEntries(said.map((m) => { const { request_id, ...r } = m.answer as { request_id: string }; return [request_id, r]; })), {
      a: { subtype: 'error', error: 'not known here: something_new' }, b: { subtype: 'error', error: 'it broke' },
      c: { subtype: 'error', error: 'nobody is there' }, d: { subtype: 'success', response: { fine: true } },
    });
  });

  it('lines that are none of the protocol, and a line that comes in pieces', async () => {
    const { said } = program(`process.stdout.write('hello\\n\\nnull\\n7\\n{"type":"control_response"}\\n{"type":"a"}\\n{"ty');
      const rest = Buffer.from('pe":"ş"}\\n'), half = rest.indexOf(0xc5) + 1; // (in the middle of a letter)
      setTimeout(() => process.stdout.write(rest.subarray(0, half)), 100); setTimeout(() => process.stdout.write(rest.subarray(half)), 200);`);
    await until(() => said.length === 2);
    assert.deepEqual(said.map((m) => m.type), ['a', 'ş']);
  });

  it('an answer that does not come is not waited for without end; a refusal is said as it is', async () => {
    const { p } = program("on = (m) => { if (m.request.subtype === 'no') out({ type: 'control_response', response: { request_id: m.request_id, subtype: 'error', error: 'not now' } }); };");
    await assert.rejects(p.control({ subtype: 'interrupt' }, 100), /^Error: Claude Code did not answer interrupt in 0 s$/);
    await assert.rejects(p.control({ subtype: 'no' }), /^Error: not now$/);
  });

  it('it ends: what it said last is read first, what was asked of it fails with its last words, what it asked is over', async () => {
    let over = false, ends = 0;
    const { p, said, gone } = program(`on = () => { out({ type: 'control_request', request_id: 'q', request: { subtype: 'can_use_tool' } }); setTimeout(() => {
        for (let i = 0; i < 2000; i++) out({ type: 'line', n: i, text: 'x'.repeat(200) });
        process.stderr.write('[claude-code:unrecognized_model] auto is not known\\nout of memory\\n');
        process.exitCode = 5; process.stdin.destroy();
      }, 200); };`, { ask: (_q, taken) => new Promise((r) => taken.addEventListener('abort', () => { over = true; r({ behavior: 'deny', message: '' }); })) });
    p.on('exit', () => ends++);
    await assert.rejects(p.control({ subtype: 'x' }), /^Error: Claude Code ended \(5\): out of memory$/);
    await gone;
    assert.deepEqual([said.length, over, p.lastWords, p.gone], [2000, true, 'out of memory', true]);
    await assert.rejects(p.control({ subtype: 'x' }), /^Error: Claude Code is not running: out of memory$/);
    p.write({ type: 'user' }); // (to nobody: no failure)
    await p.close();
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(ends, 1, 'told once');
  });

  it('one that cannot be started, and one that does not listen any more: no failure of Kurultay', async () => {
    const p = new ClaudeProcess({ command: join(process.cwd(), 'no-such-program'), args: [], cwd: process.cwd(), env: process.env }, { ask: () => never, before: () => ({}) });
    await assert.rejects(p.start(), /^Error: Claude Code ended \(it could not be started\): .*ENOENT/s);
    const deaf = program("process.stdin.destroy(); out({ type: 'up' }); setTimeout(() => {}, 1000);");
    await until(() => deaf.said.length);
    for (let i = 0; i < 5; i++) {
      deaf.p.write({ text: 'x'.repeat(200_000) });
      await new Promise((r) => setTimeout(r, 20));
    }
    await deaf.gone;
  });

  it('its end is told although a program it started holds its output', async () => {
    const t0 = Date.now();
    const { p, gone } = program("require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 4000)'], { stdio: 'inherit' }); setTimeout(() => process.exit(0), 200);");
    await gone;
    assert.ok(p.gone && Date.now() - t0 < 3000, `${Date.now() - t0} ms`);
  });

  it('closed, it ends by itself; one that does not is ended', async () => {
    const good = program("process.stdin.on('end', () => process.stderr.write('bye'));");
    await until(() => good.p.pid);
    await new Promise((r) => setTimeout(r, 300));
    await good.p.close(5000);
    assert.equal(good.errors(), 'bye');
    const deaf = program("setInterval(() => {}, 1000); out({ type: 'up' });");
    await until(() => deaf.said.length);
    const t0 = Date.now();
    await deaf.p.close(200);
    assert.ok(Date.now() - t0 < 2000, `${Date.now() - t0} ms`);
  });

  it('ended, nothing of it goes on: not a command that does not listen, nor what that one started', async () => {
    const stays = "process.on('SIGTERM', () => {}); process.on('SIGINT', () => {}); setInterval(() => {}, 1000);";
    const { p, said } = program(`${stays} const { spawn } = require('node:child_process');
      const c = spawn(process.execPath, ['-e', \`${stays} const c = require('node:child_process').spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); process.stdout.write(String(process.pid))"]); c.stdout.on('data', (d) => process.stdout.write(process.pid + ' ' + d));\`]);
      c.stdout.on('data', (d) => out({ type: 'up', pids: String(d).split(' ').map(Number) }));`);
    await until(() => said.length);
    const pids = said[0]!.pids as number[];
    const runs = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
    assert.deepEqual([pids.length, pids.every(runs)], [2, true]);
    await p.close(100);
    await until(() => !pids.some(runs), 3000);
    // (a second time there is nothing left to do)
    await p.close(100);
  });
});
