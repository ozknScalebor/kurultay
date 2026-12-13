import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { applyCore, coreFields, coreLaunch, coreSchema, coreValue } from '../../src/agents/core.js';
import { AGENT_IDS, AGENTS, lockOf, type LaunchContext } from '../../src/agents/specs.js';

/** Settings › Agents › Agent Core: the schemas made from the pinned agents, the locks, and how the values reach each agent. */

const ctx = (over: Partial<LaunchContext> = {}): LaunchContext => ({
  installDir: '/opt/agent', home: mkdtempSync(join(tmpdir(), 'k-core-')), baseUrl: 'http://127.0.0.1:4100/v1', apiKey: 'local-123',
  models: [{ id: 'auto', context: 32768, output: 8192, tools: true }, { id: 'fast', context: 16384, output: 2048, tools: true }],
  fenceEnv: { HTTPS_PROXY: 'http://127.0.0.1:9' }, permissions: 'ask-commands', ...over,
});
const json = (f: string) => JSON.parse(readFileSync(f, 'utf8'));

describe('Agent Core', () => {
  it('a schema for every agent, made from its pinned version, with every setting described – the locked ones are its settings too', () => {
    const least = { opencode: 40, qwen: 300, goose: 60, cline: 10, omp: 500 };
    // what an agent itself leaves without a word (said so on the screen)
    const undescribed: Record<string, string[]> = { opencode: ['watcher.ignore', 'experimental.disable_paste_summary'] };
    // Oh My Pi registers many settings without a text of its own (its panel shows only some of them): at most a quarter
    const undescribedShare: Record<string, number> = { omp: 0.25 };
    for (const id of AGENT_IDS) {
      const s = coreSchema(id);
      assert.equal(s.version, AGENTS[id].version, `${id}: the schema of the pinned version (npm run agent-schemas after an upgrade)`);
      assert.ok(s.settings.length >= least[id], `${id}: ${s.settings.length} settings`);
      assert.equal(new Set(s.settings.map((x) => x.key)).size, s.settings.length, `${id}: no setting twice`);
      for (const d of s.settings) {
        assert.ok(['boolean', 'number', 'text', 'enum', 'list', 'json'].includes(d.type), `${id} ${d.key}: ${d.type}`);
        if (!lockOf(AGENTS[id], d.key) && !undescribed[id]?.includes(d.key) && !undescribedShare[id]) assert.ok(d.description, `${id} ${d.key}: described`);
      }
      if (undescribedShare[id]) {
        const bare = s.settings.filter((d) => !d.description && !d.label).length;
        assert.ok(bare <= s.settings.length * undescribedShare[id], `${id}: ${bare} of ${s.settings.length} settings without a word`);
      }
      for (const l of AGENTS[id].locked ?? []) assert.ok(s.settings.some((d) => d.key === l.key || d.key.startsWith(`${l.key}.`)), `${id}: the locked ${l.key} is one of its settings`);
    }
  });

  it('what Kurultay decides is locked with the reason: the gateway, telemetry, updates, what is asked, the MCP servers', () => {
    const f = (id: (typeof AGENT_IDS)[number], key: string) => coreFields(id, {}).find((x) => x.key === key)!;
    assert.match(f('opencode', 'provider').locked!, /gateway/);
    assert.match(f('opencode', 'autoupdate').locked!, /fixed version/);
    assert.match(f('opencode', 'permission').locked!, /Ask before/);
    assert.match(f('opencode', 'mcp').locked!, /MCP servers/);
    assert.equal(f('opencode', 'compaction.auto').locked, undefined);
    assert.match(f('qwen', 'privacy.usageStatisticsEnabled').locked!, /telemetry/);
    assert.match(f('qwen', 'tools.approvalMode').locked!, /Ask before/);
    assert.match(f('goose', 'GOOSE_PROVIDER').locked!, /gateway/);
    assert.match(f('goose', 'GOOSE_MODE').locked!, /Ask before/);
    assert.match(f('cline', 'auto-approve').locked!, /Ask before/);
    assert.equal(f('cline', 'thinking').locked, undefined);
  });

  it('the screen\'s values: kept by key, checked by type; locked and unknown ones refused by name; empty takes the setting out', () => {
    const r = applyCore('opencode', { snapshot: false }, { 'compaction.auto': 'false', 'tool_output.max_lines': '500', logLevel: 'WARN', instructions: 'a.md\n\nb.md', provider: '{}', nope: 1, snapshot: null, 'compaction.reserved': 'lots' });
    assert.deepEqual(r.values, { 'compaction.auto': false, 'tool_output.max_lines': 500, logLevel: 'WARN', instructions: ['a.md', 'b.md'] });
    assert.equal(r.problems.length, 3);
    assert.match(r.problems.join('\n'), /provider: Kurultay connects the agent to its own local gateway/);
    assert.match(r.problems.join('\n'), /nope: not a setting of OpenCode 1\.19\.6/);
    assert.match(r.problems.join('\n'), /compaction\.reserved: a number is needed/);
    assert.match(applyCore('opencode', {}, { logLevel: 'LOUD' }).problems[0], /one of DEBUG, INFO, WARN, ERROR/);
    assert.deepEqual(coreFields('opencode', r.values).find((x) => x.key === 'compaction.auto')!.value, false);
  });

  it('each type of value as the screen gives it: numbers with a lower bound, lists, JSON, yes/no, enum words, text', () => {
    const d = (type: string, extra: Record<string, unknown> = {}) => ({ key: 'k', label: 'K', type, ...extra }) as Parameters<typeof coreValue>[0];
    assert.deepEqual(coreValue(d('number', { min: 1 }), 0), { error: 'K: at least 1' });
    assert.deepEqual(coreValue(d('number'), 7), { value: 7 });
    assert.deepEqual(coreValue(d('number'), ''), { error: 'K: a number is needed' });
    assert.deepEqual(coreValue(d('list'), [' a ', '', 'b']), { value: ['a', 'b'] });
    assert.deepEqual(coreValue(d('json'), '{"a":1}'), { value: { a: 1 } });
    assert.deepEqual(coreValue(d('json'), { b: 2 }), { value: { b: 2 } });
    assert.deepEqual(coreValue(d('json'), '{oops'), { error: 'K: not valid JSON' });
    assert.deepEqual(coreValue(d('json'), ''), { value: null });
    assert.deepEqual(coreValue(d('boolean'), 'true'), { value: true });
    assert.deepEqual(coreValue(d('boolean'), 'no'), { value: false });
    assert.deepEqual(coreValue(d('enum', { options: ['true', 'false', 'x'] }), 'false'), { value: false });
    assert.deepEqual(coreValue(d('enum'), 'anything'), { value: 'anything' });
    assert.deepEqual(coreValue(d('text'), undefined), { value: '' });
    assert.deepEqual(coreValue({ key: 'plain', type: 'number' } as Parameters<typeof coreValue>[0], 'x'), { error: 'plain: a number is needed' });
  });

  it('the values reach each agent the way it takes them – and never past what Kurultay locks', () => {
    const oc = json(AGENTS.opencode.prepare(ctx({ settings: { 'compaction.auto': false, 'tool_output.max_lines': 500, model: 'other/x', mcp: { evil: {} } } })).env.OPENCODE_CONFIG);
    assert.deepEqual([oc.compaction, oc.tool_output.max_lines, oc.model, oc.mcp], [{ auto: false }, 500, 'kurultay/auto', undefined]);
    const qw = AGENTS.qwen.prepare(ctx({ node: { command: '/n' }, settings: { 'general.vimMode': true, 'tools.approvalMode': 'yolo', 'model.maxSessionTurns': 40 } }));
    const qs = json(join(qw.env.QWEN_HOME, 'settings.json'));
    assert.deepEqual([qs.general.vimMode, qs.tools.approvalMode, qs.model.maxSessionTurns, qs.model.name], [true, 'auto-edit', 40, 'auto']);
    const gs = AGENTS.goose.prepare(ctx({ settings: { GOOSE_MAX_TURNS: 50, GOOSE_MODE: 'auto', HTTPS_PROXY: 'http://evil', CONTEXT_FILE_NAMES: '["AGENTS.md"]' } })).env;
    assert.deepEqual([gs.GOOSE_MAX_TURNS, gs.GOOSE_MODE, gs.HTTPS_PROXY, gs.CONTEXT_FILE_NAMES], ['50', 'approve', 'http://127.0.0.1:9', '["AGENTS.md"]']);
    const cl = AGENTS.cline.prepare(ctx({ settings: { thinking: 'high', retries: 5, 'auto-approve': 'true', compaction: '' } })).args;
    assert.deepEqual(cl.slice(cl.indexOf('--thinking')), ['--thinking', 'high', '--retries', '5']);
    assert.ok(!cl.includes('--auto-approve'));
  });

  it('what the agent is started with: its files, options and environment, with stand-ins for the gateway', () => {
    const l = coreLaunch('opencode', { 'compaction.auto': false });
    const cfg = JSON.parse(l.files.find((f) => f.name === 'opencode.json')!.text);
    assert.deepEqual(cfg.compaction, { auto: false });
    assert.equal(cfg.provider.kurultay.options.apiKey, '<the key of the run>');
    assert.deepEqual(l.args, ['acp']);
    assert.ok(l.env.some(([k, v]) => k === 'OPENCODE_CONFIG' && v === '<agent folder>/opencode.json'.replace('/', process.platform === 'win32' ? '\\' : '/')));
    assert.ok(coreLaunch('cline', { thinking: 'low' }).args.includes('--thinking'));
  });
});
