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
    const least = { opencode: 35, qwen: 300, claude: 20 };
    // what an agent itself leaves without a word (said so on the screen)
    const undescribed: Record<string, string[]> = {};
    // an agent that registers many settings without a text of its own: at most this share of them
    const undescribedShare: Record<string, number> = {};
    for (const id of AGENT_IDS) {
      const s = coreSchema(id);
      // (the one that is not in the package has the version the person installed)
      if (!AGENTS[id].program) assert.equal(s.version, AGENTS[id].version, `${id}: the schema of the pinned version (npm run agent-schemas after an upgrade)`);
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
      // (names of an earlier version, which OpenCode still takes: a value kept from then goes round Kurultay's as little)
      const earlier = new Set(id === 'opencode' ? ['provider', 'enabled_providers', 'disabled_providers', 'small_model', 'autoupdate', 'autoshare', 'reference', 'plugin', 'skills.urls', 'permission', 'tools', 'server', 'snapshot'] : []);
      for (const l of (AGENTS[id].locked ?? []).filter((x) => !earlier.has(x.key))) assert.ok(s.settings.some((d) => d.key === l.key || d.key.startsWith(`${l.key}.`)), `${id}: the locked ${l.key} is one of its settings`);
    }
  });

  it('what Kurultay decides is locked with the reason: the gateway, telemetry, updates, what is asked, the MCP servers', () => {
    const f = (id: (typeof AGENT_IDS)[number], key: string) => coreFields(id, {}).find((x) => x.key === key)!;
    assert.match(f('opencode', 'providers').locked!, /gateway/);
    assert.match(f('opencode', 'update').locked!, /fixed version/);
    assert.match(f('opencode', 'permissions').locked!, /Ask before/);
    assert.match(f('opencode', 'mcp.servers').locked!, /MCP servers/);
    // Kurultay records the changes itself: OpenCode's own record before every step is off
    assert.match(f('opencode', 'snapshots').locked!, /records what the agent changes itself/);
    assert.equal(f('opencode', 'compaction.auto').locked, undefined);
    assert.match(f('qwen', 'privacy.usageStatisticsEnabled').locked!, /telemetry/);
    assert.match(f('qwen', 'tools.approvalMode').locked!, /Ask before/);
  });

  it('a setting that does nothing in Kurultay is not offered: whether a model thinks is for its server to say, not for Claude Code', () => {
    assert.equal(coreSchema('claude').settings.find((d) => /thinking/i.test(d.key)), undefined);
  });

  it('the screen\'s values: kept by key, checked by type; locked and unknown ones refused by name; empty takes the setting out', () => {
    const r = applyCore('opencode', { username: 'me' }, { 'compaction.auto': 'false', 'tool_output.max_lines': '500', 'compaction.buffer': '20%', instructions: 'a.md\n\nb.md', providers: '{}', nope: 1, username: null, 'compaction.keep.tokens': 'lots' });
    assert.deepEqual(r.values, { 'compaction.auto': false, 'tool_output.max_lines': 500, 'compaction.buffer': '20%', instructions: ['a.md', 'b.md'] });
    assert.equal(r.problems.length, 3);
    assert.match(r.problems.join('\n'), /providers: Kurultay connects the agent to its own local gateway/);
    assert.match(r.problems.join('\n'), /nope: not a setting of OpenCode \d+\.\d+\.\d+/);
    assert.match(r.problems.join('\n'), /compaction\.keep\.tokens: a number is needed/);
    assert.match(applyCore('qwen', {}, { 'model.reasoningEffort': 'LOUD' }).problems[0], /one of low, medium, high/);
    assert.deepEqual(coreFields('opencode', r.values).find((x) => x.key === 'compaction.auto')!.value, false);
  });

  it('a value of a setting the agent has no more: shown as one of an earlier version, and it can be taken out', () => {
    const kept = { 'compaction.prune': true, 'skills.paths': ['a'], autoupdate: true, 'compaction.auto': false };
    const old = coreFields('opencode', kept).filter((d) => d.group === 'earlier version');
    assert.deepEqual(old.map((d) => [d.key, d.type, d.value, !!d.locked]), [['compaction.prune', 'boolean', true, false], ['skills.paths', 'list', ['a'], false], ['autoupdate', 'boolean', undefined, true]]);
    assert.match(old[0].description!, /^Kept from an earlier version of OpenCode: \d/);
    assert.deepEqual(applyCore('opencode', kept, { 'compaction.prune': null }), { values: { 'skills.paths': ['a'], autoupdate: true, 'compaction.auto': false }, problems: [] });
    assert.equal(coreFields('opencode').some((d) => d.group === 'earlier version'), false);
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
    const oc = json(AGENTS.opencode.prepare(ctx({ settings: { 'compaction.auto': false, 'compaction.buffer': '9000', 'tool_output.max_lines': 500, model: 'other/x', mcp: { evil: {} } } })).env.OPENCODE_CONFIG);
    assert.deepEqual([oc.compaction, oc.tool_output.max_lines, oc.model, oc.mcp], [{ buffer: 9000, keep: { tokens: 4096 }, auto: false, background: false }, 500, 'kurultay/auto', undefined]);
    const qw = AGENTS.qwen.prepare(ctx({ node: { command: '/n' }, settings: { 'general.vimMode': true, 'tools.approvalMode': 'yolo', 'model.maxSessionTurns': 40 } }));
    const qs = json(join(qw.env.QWEN_HOME, 'settings.json'));
    assert.deepEqual([qs.general.vimMode, qs.tools.approvalMode, qs.model.maxSessionTurns, qs.model.name], [true, 'default', 40, 'auto']);
  });

  it('what the agent is started with: its files, options and environment, with stand-ins for the gateway', () => {
    const l = coreLaunch('opencode', { 'compaction.auto': false });
    const cfg = JSON.parse(l.files.find((f) => f.name === 'opencode-ask-commands.json')!.text);
    assert.ok(!l.files.some((f) => f.name.endsWith('.js')), 'its settings, not Kurultay\'s code');
    assert.equal(cfg.compaction.auto, false);
    assert.equal(cfg.providers.kurultay.settings.apiKey, '<the key of the run>');
    assert.deepEqual(l.args, ['acp']);
    assert.ok(l.env.some(([k, v]) => k === 'OPENCODE_CONFIG' && v === '<agent folder>/opencode-ask-commands.json'.replace('/', process.platform === 'win32' ? '\\' : '/')));
    assert.ok(coreLaunch('qwen', {}).args.includes('--acp'));
  });

  it('… of Claude Code what Kurultay\'s program starts it with, not that program: its settings, servers, rules and options – and no key in any of them', () => {
    const l = coreLaunch('claude', { 'permissions.defaultMode': 'bypassPermissions', effortLevel: 'high' });
    const file = (name: string): string => l.files.find((f) => f.name === name)!.text;
    assert.deepEqual(l.files.map((f) => f.name).filter((n) => n.startsWith('run/')).sort(), ['run/mcp.json', 'run/rules.md', 'run/settings.json']);
    const settings = JSON.parse(file('run/settings.json')) as Record<string, unknown>;
    assert.equal(settings.effortLevel, 'high', JSON.stringify(settings).slice(0, 600));
    assert.ok(!JSON.stringify(settings).includes('bypassPermissions'), 'what Kurultay locks stays locked');
    assert.match(file('run/rules.md'), /\S/);
    for (const o of ['-p', '--settings', '--mcp-config', '--append-system-prompt-file', '--session-id']) assert.ok(l.args.includes(o), o);
    assert.match(l.args[l.args.indexOf('--settings') + 1]!, /^<agent folder>[\\/]run[\\/]settings\.json$/);
    const env = Object.fromEntries(l.env);
    assert.deepEqual([env.ANTHROPIC_AUTH_TOKEN, env.ANTHROPIC_BASE_URL], ['<the key of the run>', 'http://127.0.0.1:<port>']);
    assert.ok(!l.env.some(([k]) => k.startsWith('KURULTAY_')), 'not how Kurultay tells its own program');
    assert.ok(!JSON.stringify([l.files, l.args]).includes('<the key of the run>'));
  });
});
