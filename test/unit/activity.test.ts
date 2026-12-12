import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { describePurpose, describeTool } from '../../src/ui/activity.js';
import { attachTerminal, fmtSeconds } from '../../src/ui/terminal.js';
import { EventBus } from '../../src/util/events.js';
import { stripAnsi } from '../../src/ui/keys.js';

describe('live activity: what each model is doing', () => {
  it('describes tool calls and request purposes in plain words', () => {
    assert.equal(describeTool('read_file', { path: 'src/a/Foo.java' }), 'reading Foo.java');
    assert.equal(describeTool('edit_file', { path: 'b\\c.cpp' }), 'editing c.cpp');
    assert.equal(describeTool('write_file', {}), 'writing a file');
    assert.equal(describeTool('delete_file', { path: 'x' }), 'deleting x');
    assert.equal(describeTool('list_dir', { path: 'src' }), 'browsing src');
    assert.equal(describeTool('grep', { pattern: 'parseLine' }), 'searching "parseLine"');
    assert.equal(describeTool('search_code', { query: 'a'.repeat(50) }).length, 'searching ""'.length + 30);
    assert.equal(describeTool('run_command', { command: 'ctest --test-dir build' }), 'running `ctest --test-dir build`');
    assert.equal(describeTool('repo_map'), 'looking at the repository map');
    assert.equal(describeTool('skill', { name: 'cmake' }), 'loading skill cmake');
    assert.equal(describeTool('run_tests'), 'running the tests');
    assert.equal(describeTool('build'), 'building');
    assert.equal(describeTool('finish'), 'finishing up');
    assert.equal(describeTool('some_mcp_tool'), 'some mcp tool');
    assert.equal(describePurpose('council.review'), 'reviewing the candidates');
    assert.equal(describePurpose('summary.architecture.draft'), 'writing the architecture document');
    assert.equal(describePurpose('custom'), 'custom');
  });

});

describe('terminal lines of a command', () => {
  it('warnings, errors and models measured; a retried request is quiet; requests and answers only with --verbose', () => {
    const bus = new EventBus();
    const out: string[] = [];
    const stop = attachTerminal(bus, { write: (l) => out.push(stripAnsi(l)) });
    bus.info('probe', 'starting');
    bus.debug('probe', 'hidden detail');
    bus.warn('router', 'slow');
    bus.error('router', 'broken');
    bus.emitEvent('llm.request', { source: 'a@main', data: { purpose: 'probe' } });
    bus.emitEvent('llm.error', { source: 'a@main', message: 'connection error (a@main): fetch failed [ECONNRESET]', data: { kind: 'network', attempt: 1, retry: true } });
    bus.emitEvent('llm.error', { source: 'a@main', message: 'x', data: { kind: 'timeout', attempt: 1, retry: true } });
    bus.emitEvent('llm.error', { source: 'a@main', message: 'x', data: { kind: 'server', attempt: 1, retry: true } });
    bus.emitEvent('llm.error', { source: 'a@main', message: 'x', data: { kind: 'server', attempt: 3, retry: false } });
    bus.emitEvent('llm.error', { source: 'a@main', message: 'x', data: { kind: 'timeout', attempt: 3, retry: false } });
    bus.emitEvent('model.quarantine', { source: 'a@main', data: { ms: 30_000 } });
    bus.emitEvent('probe.model', { source: 'a@main', data: { reachable: true, seconds: 12 } });
    bus.emitEvent('probe.model', { source: 'b@main', data: { reachable: false } });
    bus.emitEvent('run.start', { data: {} });
    stop();
    bus.warn('router', 'after the end');
    assert.deepEqual(out, [
      '  probe: starting',
      '  ⚠ router: slow',
      '  ✖ router: broken',
      '  ↻ a@main: connection dropped, retrying',
      '  ↻ a@main: no answer (timeout), retrying',
      '  ↻ a@main: request failed (server), retrying',
      '  ⚠ a@main: request failed (server)',
      '  ⚠ a@main: no answer (timeout)',
      '  ⚠ a@main: paused for 30 s after a timeout',
      `  ✓ a@main (${stripAnsi(fmtSeconds(12))})`,
      '  ✗ b@main unreachable',
    ]);
    const verbose: string[] = [];
    const v = attachTerminal(bus, { verbose: true, write: (l) => verbose.push(stripAnsi(l)) });
    bus.debug('probe', 'detail');
    bus.emitEvent('llm.request', { source: 'a@main', data: { purpose: 'probe', attempt: 2 } });
    bus.emitEvent('llm.response', { source: 'a@main', data: { purpose: 'probe', ms: 120, in: 10, out: 5 } });
    bus.emitEvent('llm.error', { source: 'a@main', message: 'boom', data: { kind: 'server' } });
    bus.emitEvent('probe.step', { source: 'a@main', data: { index: 1, total: 8, step: 'chat' } });
    v();
    const text = verbose.join('\n');
    for (const want of ['probe: detail', '→ probe (attempt 2)', '← probe 120 ms, 10 in / 5 out tokens', 'LLM error [server] boom', '[1/8] chat']) assert.ok(text.includes(want), `${want}\n${text}`);
    assert.match(verbose[0], /^\d\d:\d\d:\d\d /, 'with the time');
  });
});

