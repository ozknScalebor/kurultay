import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { withoutProxies } from '../../src/agents/fence.js';
import { AGENTS, AGENT_IDS, DEFAULT_AGENT, agentLock, isAgentId, merge, qwenWindow, type LaunchContext } from '../../src/agents/specs.js';

/** How each bundled agent is pointed at the gateway and kept offline – the files and environment Kurultay gives it. */

function ctx(over: Partial<LaunchContext> = {}): LaunchContext {
  return {
    installDir: '/opt/agent', home: mkdtempSync(join(tmpdir(), 'k-spec-')), baseUrl: 'http://127.0.0.1:4100/v1', apiKey: 'local-123',
    models: [{ id: 'auto', context: 32768, output: 4096, tools: true }, { id: 'fast', context: 16384, output: 2048, tools: true }],
    fenceEnv: { HTTPS_PROXY: 'http://127.0.0.1:9' }, permissions: 'ask-commands', ...over,
  };
}
const json = (f: string): Record<string, any> => JSON.parse(readFileSync(f, 'utf8')); // eslint-disable-line @typescript-eslint/no-explicit-any

describe('bundled agents', () => {
  it('two agents, OpenCode by default, each pinned in agents.lock.json for Linux and Windows', () => {
    assert.deepEqual(AGENT_IDS, ['opencode', 'qwen']);
    assert.equal(DEFAULT_AGENT, 'opencode');
    for (const id of AGENT_IDS) {
      assert.match(AGENTS[id].version, /^\d+\.\d+\.\d+$/);
      assert.equal(AGENTS[id].version, agentLock()[id].version);
      assert.ok(AGENTS[id].bin('linux-x64'));
      assert.ok(AGENTS[id].bin('win32-x64'));
    }
    assert.throws(() => AGENTS.opencode.bin('darwin-arm64'), /not available for darwin-arm64/);
    assert.equal(isAgentId('qwen'), true);
    for (const gone of ['goose', 'cline', 'omp']) assert.equal(isAgentId(gone), false, gone);
    assert.equal(isAgentId('openhands'), false);
  });

  it('OpenCode: one provider (the gateway), the local key, auto and fast models with their windows, commands asked, no web fetch', () => {
    const c = ctx({ settings: { provider: { kurultay: { options: { apiKey: 'REAL-SECRET' } } }, autoupdate: true, snapshot: true, theme: 'tokyonight' } });
    const l = AGENTS.opencode.prepare(c);
    assert.equal(l.command, join('/opt/agent', AGENTS.opencode.bin()));
    assert.deepEqual(l.args, ['acp']);
    const cfg = json(l.env.OPENCODE_CONFIG);
    assert.equal(cfg.provider.kurultay.options.apiKey, 'local-123', 'a user setting cannot replace the gateway key');
    assert.equal(cfg.provider.kurultay.options.baseURL, 'http://127.0.0.1:4100/v1');
    assert.deepEqual(cfg.enabled_providers, ['kurultay']);
    assert.equal(cfg.model, 'kurultay/auto');
    assert.equal(cfg.small_model, 'kurultay/fast');
    assert.deepEqual(cfg.provider.kurultay.models.fast.limit, { context: 16384, output: 2048 });
    // (nor OpenCode's five minutes for an answer to begin, or between two pieces of one)
    assert.deepEqual([cfg.provider.kurultay.options.headerTimeout, cfg.provider.kurultay.options.chunkTimeout], [false, false]);
    assert.equal(cfg.autoupdate, false, 'locked');
    assert.equal(cfg.share, 'disabled');
    // Kurultay records the changes: OpenCode's own record before every step is off (it took seconds a step in a big project)
    assert.equal(cfg.snapshot, false, 'locked');
    assert.equal(cfg.theme, 'tokyonight', 'other settings pass through');
    assert.deepEqual(cfg.permission, { edit: 'allow', bash: 'ask', webfetch: 'deny', task: 'deny' });
    assert.equal(l.env.HTTPS_PROXY, 'http://127.0.0.1:9');
    for (const k of ['OPENCODE_DISABLE_AUTOUPDATE', 'OPENCODE_DISABLE_LSP_DOWNLOAD', 'OPENCODE_DISABLE_MODELS_FETCH']) assert.equal(l.env[k], '1');
    assert.ok(l.env.XDG_DATA_HOME.startsWith(c.home), 'sessions stay in the agent folder');
    assert.deepEqual(json(AGENTS.opencode.prepare(ctx({ permissions: 'ask-all' })).env.OPENCODE_CONFIG).permission, { edit: 'ask', bash: 'ask', webfetch: 'deny', task: 'deny' });
    assert.deepEqual(json(AGENTS.opencode.prepare(ctx({ permissions: 'auto' })).env.OPENCODE_CONFIG).permission, { edit: 'allow', bash: 'allow', webfetch: 'deny', task: 'deny' });
    assert.deepEqual(json(AGENTS.opencode.prepare(ctx({ permissions: 'read-only' })).env.OPENCODE_CONFIG).permission, { edit: 'deny', bash: 'deny', webfetch: 'deny', task: 'deny' }, 'a review cannot edit or run');
    // where Kurultay hears its sub-agents (its own interface, with a password of this run): they are on, also in a review
    const side = AGENTS.opencode.prepare(ctx({ permissions: 'read-only', side: { port: 4567, password: 'pw-1' } }));
    assert.deepEqual(side.args, ['acp', '--port', '4567', '--hostname', '127.0.0.1']);
    assert.equal(side.env.OPENCODE_SERVER_PASSWORD, 'pw-1');
    assert.ok(!readFileSync(side.env.OPENCODE_CONFIG, 'utf8').includes('pw-1'), 'the password is in no file');
    const on = json(side.env.OPENCODE_CONFIG);
    assert.deepEqual(on.permission, { edit: 'deny', bash: 'deny', webfetch: 'deny', task: 'allow', question: 'deny' });
    assert.equal(side.env.OPENCODE_ENABLE_QUESTION_TOOL, undefined, 'a review asks nobody');
    const watched = AGENTS.opencode.prepare(ctx({ side: { port: 1, password: 'p' } }));
    assert.equal(json(watched.env.OPENCODE_CONFIG).permission.question, 'allow');
    assert.equal(watched.env.OPENCODE_ENABLE_QUESTION_TOOL, '1');
    assert.deepEqual(on.agent, { general: { permission: { task: 'deny' } }, explore: { permission: { task: 'deny', edit: 'deny' } } });
    // nobody watches (Jira): every command is asked – Kurultay refuses what reaches outside – and the project's own settings do not change that
    const jira = AGENTS.opencode.prepare(ctx({ permissions: 'auto', unattended: true, side: { port: 1, password: 'p' } }));
    assert.deepEqual([json(jira.env.OPENCODE_CONFIG).permission.bash, json(jira.env.OPENCODE_CONFIG).permission.edit], ['ask', 'allow']);
    const last = JSON.parse(jira.env.OPENCODE_CONFIG_CONTENT);
    assert.deepEqual(last.permission, { edit: 'allow', bash: 'ask', webfetch: 'deny', question: 'deny', external_directory: 'ask', task: { '*': 'deny', general: 'allow', explore: 'allow' } });
    for (const a of ['build', 'general', 'explore']) assert.deepEqual([last.agent[a].permission.bash, last.agent[a].permission.external_directory], ['ask', 'ask'], a);
    assert.equal(watched.env.OPENCODE_CONFIG_CONTENT, undefined);
    assert.equal(json(AGENTS.opencode.prepare(ctx({ permissions: 'auto' })).env.OPENCODE_CONFIG).permission.bash, 'allow', '"never ask" in a session stays that');
    assert.equal(AGENTS.opencode.modelValue('fast'), 'kurultay/fast');
  });

  it('Qwen Code: runs on the given Node, its home in the agent folder, every gateway model offered with its window, no telemetry or updates', () => {
    const c = ctx({ node: { command: '/app/electron', env: { ELECTRON_RUN_AS_NODE: '1' } } });
    const l = AGENTS.qwen.prepare(c);
    assert.equal(l.command, '/app/electron');
    assert.equal(l.env.ELECTRON_RUN_AS_NODE, '1');
    assert.deepEqual(l.args.slice(1), ['--acp']);
    assert.equal(l.env.KURULTAY_RUN_KEY, 'local-123');
    const s = json(join(l.env.QWEN_HOME, 'settings.json'));
    assert.deepEqual(s.modelProviders.openai.map((m: { id: string }) => m.id), ['auto', 'fast']);
    assert.equal(s.modelProviders.openai[1].generationConfig.contextWindowSize, 16384);
    // no time limits of its own: Kurultay's gateway decides when a model is late (asked, or the next model takes over)
    // (in the configuration of each model: Qwen Code reads its variables only for a model that is not of modelProviders)
    assert.equal(l.env.QWEN_CODE_API_TIMEOUT_MS, '0');
    for (const m of s.modelProviders.openai) assert.deepEqual([m.generationConfig.timeout, m.generationConfig.streamIdleTimeoutMs, m.generationConfig.streamMaxLifetimeMs], [0, 0, 0], m.id);
    // every edit is asked and Kurultay answers: its own auto-edit also wrote outside the project without asking
    assert.equal(s.tools.approvalMode, 'default');
    assert.equal(json(join(AGENTS.qwen.prepare(ctx({ permissions: 'auto', unattended: true })).env.QWEN_HOME, 'settings.json')).tools.approvalMode, 'default', 'nobody watches (Jira): asked, and Kurultay refuses what reaches outside – yolo asked nothing');
    assert.equal(json(join(AGENTS.qwen.prepare(ctx({ permissions: 'auto' })).env.QWEN_HOME, 'settings.json')).tools.approvalMode, 'default', 'watched: Kurultay allows it all, so that a question still comes');
    // read only: every edit and command is asked (and refused by Kurultay); plan mode would refuse Kurultay's MCP tool too
    assert.equal(json(join(AGENTS.qwen.prepare(ctx({ permissions: 'read-only' })).env.QWEN_HOME, 'settings.json')).tools.approvalMode, 'default');
    // a session and the Jira work send the model the tools it seldom needs only when it looks for them (all of them made
    // every request nearly twice as long); a review has every tool at hand: its findings come with Kurultay's own
    const shell = () => json(join(AGENTS.qwen.prepare(ctx({})).env.QWEN_HOME, 'settings.json')).tools.shell;
    assert.deepEqual(shell(), process.platform === 'win32' ? { enableInteractiveShell: false } : undefined);
    assert.equal(AGENTS.qwen.prepare(ctx({})).env.QWEN_SERVE_NO_MCP_POOL, process.platform === 'win32' ? '1' : undefined, 'on Windows no pool of MCP servers: closing it ended other programs');
    const search = (o: Partial<LaunchContext>): unknown => json(join(AGENTS.qwen.prepare(ctx(o)).env.QWEN_HOME, 'settings.json')).tools.toolSearch;
    for (const o of [{}, { permissions: 'ask-all' }, { permissions: 'auto' }, { permissions: 'auto', unattended: true }] as Array<Partial<LaunchContext>>) assert.deepEqual(search(o), { enabled: true }, JSON.stringify(o));
    for (const o of [{ permissions: 'read-only' }, { permissions: 'read-only', unattended: true }] as Array<Partial<LaunchContext>>) assert.deepEqual(search(o), { enabled: false }, JSON.stringify(o));
    const programs = ['Agent(claude-code)', 'Agent(codex)'];
    assert.deepEqual(s.permissions, { ask: ['edit', 'write_file', 'notebook_edit', 'run_shell_command', 'monitor'], deny: programs }, 'edits and commands asked by rule (a sub-agent\'s too); a watched session keeps its question tool');
    // a sub-agent's work ends within the turn, also with the person's own hooks and settings
    assert.equal(s.agents.defaultBackground, false);
    const hooked = json(join(AGENTS.qwen.prepare(ctx({ permissions: 'auto', settings: { hooks: { PreToolUse: [{ matcher: 'x', hooks: [] }], Stop: [{ hooks: [] }] }, disableAllHooks: true, 'agents.defaultBackground': true } })).env.QWEN_HOME, 'settings.json'));
    assert.deepEqual([hooked.permissions, hooked.agents.defaultBackground, hooked.disableAllHooks, hooked.hooks.Stop.length], [{ deny: [...programs, 'enter_plan_mode'] }, false, false, 1], 'never ask: no plan that waits for the person');
    assert.deepEqual(hooked.hooks.PreToolUse.map((h: { matcher: string }) => h.matcher), ['x', '^(agent|edit|write_file|notebook_edit|run_shell_command|monitor)$']);
    assert.equal(hooked.hooks.PreToolUse[1].hooks[0].url, 'http://127.0.0.1:4100/kurultay/sub-agent');
    assert.equal(hooked.hooks.PreToolUse[1].hooks[0].onFailure, 'block', 'no answer: the sub-agent, the command is not started');
    const off = json(join(AGENTS.qwen.prepare(ctx({ settings: { hooks: { disabled: ['mine', 'kurultay', 'v1:PreToolUse:^(agent|edit)$:http:abc', 'v1:PreToolUse:x:command:abc'] } } })).env.QWEN_HOME, 'settings.json'));
    assert.deepEqual(off.hooks.disabled, ['mine', 'v1:PreToolUse:x:command:abc'], 'hooks of the person\'s own are switched off by name, Kurultay\'s is not');
    assert.equal(off.hooks.PreToolUse[0].hooks[0].name, 'kurultay');
    const jira = AGENTS.qwen.prepare(ctx({ permissions: 'auto', unattended: true })).env;
    const rules = { ask: ['edit', 'write_file', 'notebook_edit', 'run_shell_command', 'monitor'], deny: [...programs, 'AskUserQuestionTool', 'ask_user_question', 'ask_user_question_async', 'wait_for_user_input', 'subscribe_mcp_event', 'enter_plan_mode'] };
    assert.deepEqual(json(join(jira.QWEN_HOME, 'settings.json')).permissions, rules, 'nobody watches: edits and commands asked, no question tool, no plan to approve');
    const [fixed, watched] = [jira, l.env].map((e) => json(e.QWEN_CODE_SYSTEM_SETTINGS_PATH));
    assert.deepEqual([fixed.tools, fixed.permissions], [{ approvalMode: 'default' }, rules], 'the project\'s own settings do not change that');
    assert.deepEqual([watched.tools, watched.permissions], [undefined, undefined], 'watched: the project\'s settings count');
    assert.notEqual(jira.QWEN_CODE_SYSTEM_SETTINGS_PATH, l.env.QWEN_CODE_SYSTEM_SETTINGS_PATH, 'both may work in one folder: neither changes the other\'s');
    // … but in neither the model's server, the network fence, the hook of Kurultay and where a sub-agent runs
    for (const [e, is] of [[jira, fixed], [l.env, watched]] as const) {
      assert.deepEqual([is.modelProviders, is.security, is.disableAllHooks, is.agents], [s.modelProviders, s.security, false, s.agents]);
      assert.equal(s.modelProviders.openai[0].envKey, 'KURULTAY_RUN_KEY', 'a project\'s .env has another OPENAI_API_KEY');
      assert.equal(is.env.QWEN_STREAM_IDLE_TIMEOUT_MS, '0');
      for (const k of Object.keys(e)) if (k !== 'QWEN_CODE_SYSTEM_SETTINGS_PATH') assert.ok(is.advanced.excludedEnvVars.includes(k), k);
      assert.ok(!readFileSync(e.QWEN_CODE_SYSTEM_SETTINGS_PATH, 'utf8').includes('local-123'), 'the key is in no file');
    }
    const fenced = json(AGENTS.qwen.prepare(ctx({ fenceEnv: { HTTPS_PROXY: 'http://127.0.0.1:5', NO_PROXY: 'localhost' } })).env.QWEN_CODE_SYSTEM_SETTINGS_PATH);
    assert.deepEqual([fenced.proxy, fenced.env.HTTPS_PROXY, fenced.env.NO_PROXY], ['http://127.0.0.1:5', 'http://127.0.0.1:5', 'localhost']);
    // it takes its steps as long as the work needs, and keeps the conversation in hand between two messages
    assert.equal(s.model.maxToolCallsPerTurn, 0);
    assert.equal(json(join(AGENTS.qwen.prepare(ctx({ settings: { 'model.maxToolCallsPerTurn': 50 } })).env.QWEN_HOME, 'settings.json')).model.maxToolCallsPerTurn, 50, 'unless the person sets a limit');
    assert.equal(l.env.QWEN_ACP_HIBERNATE_IDLE_MS, '0');
    // a small window: its skills by their names only
    const listing = (context: number): unknown => json(join(AGENTS.qwen.prepare(ctx({ models: [{ id: 'auto', context, output: 2048, tools: true }] })).env.QWEN_HOME, 'settings.json')).skills;
    assert.deepEqual([16_384, 32_768, 65_536].map(listing), [{ listing: 'names' }, { listing: 'names' }, undefined]);
    // … as much of a file at once as it holds several of, unless the person says how much
    const atOnce = (context: number, settings = {}): unknown => json(join(AGENTS.qwen.prepare(ctx({ models: [{ id: 'auto', context, output: 2048, tools: true }], settings })).env.QWEN_HOME, 'settings.json')).tools.truncateToolOutputThreshold;
    assert.deepEqual([atOnce(16_384), atOnce(32_768), atOnce(131_072), atOnce(16_384, { 'tools.truncateToolOutputThreshold': 9000 })], [12_288, 24_576, 25_000, 9000]);
    // … and no files put back into a conversation it has just shortened
    const files = (context: number): unknown => AGENTS.qwen.prepare(ctx({ models: [{ id: 'auto', context, output: 2048, tools: true }] })).env.QWEN_COMPACT_MAX_RECENT_FILES;
    assert.deepEqual([16_384, 65_536, 131_072].map(files), ['0', '0', undefined]);
    // a review is given only the tools it can use: with all of them its first request did not fit a window of 16K
    for (const unattended of [false, true]) {
      const review = AGENTS.qwen.prepare(ctx({ permissions: 'read-only', unattended })).env;
      const { deny } = json(join(review.QWEN_HOME, 'settings.json')).permissions as { deny: string[] };
      for (const name of ['edit', 'write_file', 'run_shell_command', 'agent', 'skill', 'web_fetch']) assert.ok(deny.includes(name), name);
      for (const name of ['read_file', 'grep_search', 'glob', 'zoom_image', 'read_mcp_resource']) assert.ok(!deny.includes(name), name);
      assert.ok(!deny.some((d) => /mcp__|kurultay|\*/.test(d)), 'no tool of an MCP server: review_comment is one');
      assert.equal(deny.includes('enter_plan_mode'), unattended);
      if (unattended) assert.deepEqual(json(review.QWEN_CODE_SYSTEM_SETTINGS_PATH).permissions.deny, deny);
    }
    assert.equal(s.privacy.usageStatisticsEnabled, false);
    assert.equal(s.general.enableAutoUpdate, false);
    // no requests to the model beside the work: its follow-up suggestions, its auto memory and its "dream" – also
    // when the person's Agent Core settings turn them on
    assert.deepEqual([s.ui.enableFollowupSuggestions, s.memory.enableManagedAutoMemory, s.memory.enableManagedAutoDream], [false, false, false]);
    const on = json(join(AGENTS.qwen.prepare(ctx({ settings: { 'ui.enableFollowupSuggestions': true, 'ui.theme': 'x', 'memory.enableManagedAutoMemory': true, 'memory.enableManagedAutoDream': true, 'memory.enableAutoSkill': true } })).env.QWEN_HOME, 'settings.json'));
    assert.deepEqual([on.ui.enableFollowupSuggestions, on.ui.theme, on.memory.enableManagedAutoMemory, on.memory.enableManagedAutoDream, on.memory.enableAutoSkill], [false, 'x', false, false, true], 'the other settings of the same groups stay');
  });

  it('Qwen Code is told a window in which its rule for shortening leaves it room, where it left none; OpenCode the one there is', () => {
    // how much of a window it uses before it shortens the conversation (its computeThresholds: 85%, or all but 33,000)
    const uses = (window: number): number => Math.min(0.85 * window, window > 33_000 ? window - 33_000 : Infinity);
    for (const w of [8192, 16_384, 24_576, 32_768, 33_000, 66_001, 131_072, 262_144]) assert.equal(qwenWindow(w), w);
    for (const w of [33_001, 36_000, 40_960, 41_000, 49_152, 57_344, 65_536, 66_000]) {
      assert.ok(uses(qwenWindow(w)) >= 0.68 * w, `${w}: ${uses(qwenWindow(w))} (told the window itself: ${uses(w)})`);
      // (and what is left holds the summary it writes then)
      assert.ok(w - uses(qwenWindow(w)) >= 4900, `${w}: ${w - uses(qwenWindow(w))} left`);
    }
    const models = [{ id: 'auto', context: 40_960, output: 4096, tools: true }, { id: 'auto-49152', context: 49_152, output: 4096, tools: true }];
    const told = json(join(AGENTS.qwen.prepare(ctx({ models })).env.QWEN_HOME, 'settings.json')).modelProviders.openai as Array<{ generationConfig: { contextWindowSize: number } }>;
    assert.deepEqual(told.map((m) => m.generationConfig.contextWindowSize), [33_000, 69_152]);
    assert.deepEqual(Object.values(json(AGENTS.opencode.prepare(ctx({ models })).env.OPENCODE_CONFIG).provider.kurultay.models as Record<string, { limit: { context: number } }>).map((m) => m.limit.context), [40_960, 49_152]);
  });

  it('no agent gets the machine\'s proxy settings, and nothing is written outside the agent folder', () => {
    const env = withoutProxies({ PATH: '/bin', HTTPS_PROXY: 'http://corp:8080', npm_config_https_proxy: 'x', GLOBAL_AGENT_HTTP_PROXY: 'y', no_proxy: 'z' });
    assert.deepEqual(env, { PATH: '/bin' });
    const c = ctx();
    for (const id of AGENT_IDS) AGENTS[id].prepare(c);
    assert.ok(existsSync(c.home));
  });

  it('kurultay tui: each agent\'s own terminal interface instead of its ACP mode, with the same settings', () => {
    const args = (id: (typeof AGENT_IDS)[number]) => AGENTS[id].interactive!(AGENTS[id].prepare(ctx({ node: { command: '/n' } })).args);
    assert.deepEqual(args('opencode'), []);
    assert.equal(args('qwen').includes('--acp'), false);
  });

  it('merge: nested objects merge, the second wins, arrays are replaced', () => {
    assert.deepEqual(merge({ a: { b: 1, c: [1, 2] }, d: 1 }, { a: { c: [3] }, e: 2 }), { a: { b: 1, c: [3] }, d: 1, e: 2 });
  });
});

describe('is an agent in the package?', () => {
  it('looks for its program where the agents are installed', async () => {
    const { mkdirSync, writeFileSync } = await import('node:fs');
    const { agentInstalled } = await import('../../src/agents/host.js');
    const prev = { dir: process.env.KURULTAY_AGENTS_DIR, test: process.env.KURULTAY_TEST_AGENT };
    delete process.env.KURULTAY_TEST_AGENT;
    try {
      const dir = mkdtempSync(join(tmpdir(), 'k-agents-'));
      process.env.KURULTAY_AGENTS_DIR = dir;
      assert.equal(agentInstalled('opencode'), false);
      const bin = join(dir, 'opencode', AGENTS.opencode.bin());
      mkdirSync(join(bin, '..'), { recursive: true });
      writeFileSync(bin, '');
      assert.equal(agentInstalled('opencode'), true);
      process.env.KURULTAY_TEST_AGENT = 'x.js';
      assert.equal(agentInstalled('qwen'), true, 'the tests\' stand-in is always there');
    } finally {
      for (const [k, v] of [['KURULTAY_AGENTS_DIR', prev.dir], ['KURULTAY_TEST_AGENT', prev.test]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});

describe('what each agent is told about a model, and what it leaves behind', () => {
  it('the model names each agent takes; the tests\' stand-in takes them as they are', async () => {
    const { testAgentSpec } = await import('../../src/agents/host.js');
    assert.deepEqual(AGENT_IDS.map((id) => AGENTS[id].modelValue('m1')), ['kurultay/m1', 'm1']);
    const t = testAgentSpec('qwen', '/x/agent.js');
    assert.equal(t.modelValue('m1'), 'm1');
    assert.equal(t.bin(), '/x/agent.js');
    assert.deepEqual(t.interactive!(['a']), ['a', '--interactive']);
  });
});
