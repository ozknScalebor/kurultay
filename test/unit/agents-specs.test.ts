import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { withoutProxies } from '../../src/agents/fence.js';
import { AGENTS, AGENT_IDS, DEFAULT_AGENT, agentLock, isAgentId, merge, type LaunchContext } from '../../src/agents/specs.js';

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
  it('five agents, OpenCode by default, each pinned in agents.lock.json for Linux and Windows', () => {
    assert.deepEqual(AGENT_IDS, ['opencode', 'qwen', 'goose', 'cline', 'omp']);
    assert.equal(DEFAULT_AGENT, 'opencode');
    for (const id of AGENT_IDS) {
      assert.match(AGENTS[id].version, /^\d+\.\d+\.\d+$/);
      assert.equal(AGENTS[id].version, agentLock()[id].version);
      assert.ok(AGENTS[id].bin('linux-x64'));
      assert.ok(AGENTS[id].bin('win32-x64'));
    }
    assert.throws(() => AGENTS.goose.bin('darwin-arm64'), /not available for darwin-arm64/);
    assert.equal(isAgentId('cline'), true);
    assert.equal(isAgentId('openhands'), false);
  });

  it('OpenCode: one provider (the gateway), the local key, auto and fast models with their windows, commands asked, no web fetch', () => {
    const c = ctx({ settings: { provider: { kurultay: { options: { apiKey: 'REAL-SECRET' } } }, autoupdate: true, theme: 'tokyonight' } });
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
    assert.equal(cfg.autoupdate, false, 'locked');
    assert.equal(cfg.share, 'disabled');
    assert.equal(cfg.theme, 'tokyonight', 'other settings pass through');
    assert.deepEqual(cfg.permission, { edit: 'allow', bash: 'ask', webfetch: 'deny', task: 'deny' });
    assert.equal(l.env.HTTPS_PROXY, 'http://127.0.0.1:9');
    for (const k of ['OPENCODE_DISABLE_AUTOUPDATE', 'OPENCODE_DISABLE_LSP_DOWNLOAD', 'OPENCODE_DISABLE_MODELS_FETCH']) assert.equal(l.env[k], '1');
    assert.ok(l.env.XDG_DATA_HOME.startsWith(c.home), 'sessions stay in the agent folder');
    assert.deepEqual(json(AGENTS.opencode.prepare(ctx({ permissions: 'ask-all' })).env.OPENCODE_CONFIG).permission, { edit: 'ask', bash: 'ask', webfetch: 'deny', task: 'deny' });
    assert.deepEqual(json(AGENTS.opencode.prepare(ctx({ permissions: 'auto' })).env.OPENCODE_CONFIG).permission, { edit: 'allow', bash: 'allow', webfetch: 'deny', task: 'deny' });
    assert.deepEqual(json(AGENTS.opencode.prepare(ctx({ permissions: 'read-only' })).env.OPENCODE_CONFIG).permission, { edit: 'deny', bash: 'deny', webfetch: 'deny', task: 'deny' }, 'a review cannot edit or run');
    assert.equal(AGENTS.opencode.modelValue('fast'), 'kurultay/fast');
  });

  it('Qwen Code: runs on the given Node, its home in the agent folder, every gateway model offered with its window, no telemetry or updates', () => {
    const c = ctx({ node: { command: '/app/electron', env: { ELECTRON_RUN_AS_NODE: '1' } } });
    const l = AGENTS.qwen.prepare(c);
    assert.equal(l.command, '/app/electron');
    assert.equal(l.env.ELECTRON_RUN_AS_NODE, '1');
    assert.deepEqual(l.args.slice(1), ['--acp']);
    assert.equal(l.env.OPENAI_API_KEY, 'local-123');
    const s = json(join(l.env.QWEN_HOME, 'settings.json'));
    assert.deepEqual(s.modelProviders.openai.map((m: { id: string }) => m.id), ['auto', 'fast']);
    assert.equal(s.modelProviders.openai[1].generationConfig.contextWindowSize, 16384);
    assert.equal(s.tools.approvalMode, 'auto-edit');
    // read only: every edit and command is asked (and refused by Kurultay); plan mode would refuse Kurultay's MCP tool too
    assert.equal(json(join(AGENTS.qwen.prepare(ctx({ permissions: 'read-only' })).env.QWEN_HOME, 'settings.json')).tools.approvalMode, 'default');
    assert.equal(s.tools.toolSearch.enabled, false, 'MCP tools go to the model directly');
    assert.equal(s.permissions, undefined, 'a watched session keeps its question tool');
    assert.deepEqual(json(join(AGENTS.qwen.prepare(ctx({ permissions: 'auto', unattended: true })).env.QWEN_HOME, 'settings.json')).permissions.deny, ['AskUserQuestionTool', 'ask_user_question'], 'nobody watches: no question tool');
    assert.equal(s.privacy.usageStatisticsEnabled, false);
    assert.equal(s.general.enableAutoUpdate, false);
  });

  it('Goose: provider and model by environment, its files under its own root, approval mode unless "never ask"', () => {
    const l = AGENTS.goose.prepare(ctx({ settings: { GOOSE_MAX_TURNS: 50, GOOSE_PROVIDER: 'anthropic', not_a_goose_key: 1 } }));
    assert.equal(l.env.GOOSE_PROVIDER, 'openai', 'locked');
    assert.equal(l.env.OPENAI_HOST, 'http://127.0.0.1:4100');
    assert.equal(l.env.OPENAI_BASE_PATH, 'v1/chat/completions');
    assert.equal(l.env.GOOSE_CONTEXT_LIMIT, '32768');
    assert.equal(l.env.GOOSE_MAX_TURNS, '50', 'Agent Core settings become its variables');
    assert.equal(l.env.not_a_goose_key, undefined);
    assert.equal(l.env.GOOSE_MODE, 'approve');
    assert.equal(AGENTS.goose.prepare(ctx({ permissions: 'auto' })).env.GOOSE_MODE, 'auto');
    assert.equal(AGENTS.goose.prepare(ctx({ permissions: 'read-only' })).env.GOOSE_MODE, 'approve');
    assert.ok(l.env.GOOSE_PATH_ROOT.includes('goose'));
  });

  it('Oh My Pi: the gateway its only provider (every built-in one off), its own folders in the agent\'s, what is asked over ACP, nothing reaching out', () => {
    const c = ctx({ settings: { modelRoles: { default: 'openai/gpt' }, 'tools.approvalMode': 'yolo', 'compaction.enabled': false, 'theme.dark': 'red' } });
    const l = AGENTS.omp.prepare(c);
    assert.equal(l.command, join('/opt/agent', AGENTS.omp.bin()));
    assert.deepEqual(l.args, [join('/opt/agent', 'node_modules/@oh-my-pi/pi-coding-agent/dist/cli.js'), 'acp', '--offline']);
    const dir = join(c.home, 'omp', 'agent');
    assert.equal(l.env.PI_CODING_AGENT_DIR, dir);
    const models = json(join(dir, 'models.yml'));
    assert.deepEqual(models.providers.kurultay, { baseUrl: 'http://127.0.0.1:4100/v1', api: 'openai-completions', apiKey: 'local-123', models: [{ id: 'auto', name: 'auto', contextWindow: 32768, maxTokens: 4096 }, { id: 'fast', name: 'fast', contextWindow: 16384, maxTokens: 2048 }] });
    const cfg = json(join(dir, 'config.yml'));
    assert.equal(cfg.modelRoles.default, 'kurultay/auto', 'a user setting cannot replace the gateway');
    assert.equal(cfg.modelRoles.smol, 'kurultay/fast');
    assert.ok(cfg.disabledProviders.length > 50 && cfg.disabledProviders.includes('openai') && !cfg.disabledProviders.includes('kurultay'), 'every built-in provider is off');
    assert.equal(cfg.tools.approvalMode, 'write', 'bash, edit, delete and move are asked over ACP; Ask before decides');
    assert.equal(cfg.tools.commands, false, 'MCP tools are tools of their own');
    assert.equal(cfg.task.maxRecursionDepth, 0, 'no sub-agents');
    assert.equal(cfg.mcp.startupTimeoutMs, 0);
    for (const k of ['fetch', 'browser', 'web_search', 'computer']) assert.equal(cfg[k].enabled, false, k);
    assert.equal(cfg.update.auto, false);
    assert.equal(cfg.compaction.enabled, false, 'other settings pass through');
    assert.equal(cfg.ask, undefined, 'its question tool stays while someone watches');
    assert.equal(l.env.HTTPS_PROXY, 'http://127.0.0.1:9');
    assert.ok(l.env.BUN_RUNTIME_TRANSPILER_CACHE_PATH.startsWith(c.home) && l.env.PI_NATIVES_DIR.startsWith(c.home), 'its caches stay in the agent folder');
    // its config root is a name under the home folder: the agent folder relative to it (HOME itself stays for the commands it runs)
    assert.equal(resolve(homedir(), l.env.PI_CONFIG_DIR), join(c.home, 'omp'));
    assert.equal(l.env.HOME, undefined);
    assert.equal(json(join(dir, 'config.yml')).tools.approval.web_search, 'deny');
    assert.equal(json(join(AGENTS.omp.prepare(ctx({ permissions: 'auto' })).env.PI_CODING_AGENT_DIR, 'config.yml')).tools.approvalMode, 'yolo');
    const unattended = json(join(AGENTS.omp.prepare(ctx({ unattended: true })).env.PI_CODING_AGENT_DIR, 'config.yml'));
    assert.deepEqual([unattended.ask, unattended.tools.approval.ask], [{ enabled: false }, 'deny'], 'nobody watches: no question tool');
    const review = json(join(AGENTS.omp.prepare(ctx({ permissions: 'read-only', unattended: true })).env.PI_CODING_AGENT_DIR, 'config.yml'));
    for (const t of ['write', 'edit', 'bash', 'delete', 'move']) assert.equal(review.tools.approval[t], 'deny', `a review: ${t}`);
    assert.equal(review.tools.approvalMode, 'write', 'Kurultay\'s own MCP tools still work');
    assert.deepEqual(AGENTS.omp.interactive!(l.args), [join('/opt/agent', 'node_modules/@oh-my-pi/pi-coding-agent/dist/cli.js'), '--offline']);
    assert.equal(AGENTS.omp.unixShell, true, 'its commands run in its own bash with the Unix tools (the Windows note says so)');
    assert.equal(AGENTS.opencode.unixShell, undefined);
  });

  it('Cline: provider file with the gateway, MCP servers in its own settings file (it ignores the ones ACP passes)', () => {
    const c = ctx({ mcpServers: [{ name: 'kurultay', command: '/bin/node', args: ['mcp.js'], env: { A: '1' } }] });
    const l = AGENTS.cline.prepare(c);
    assert.equal(AGENTS.cline.acpMcp, false);
    const p = json(l.env.CLINE_PROVIDER_SETTINGS_PATH);
    assert.equal(p.providers['openai-compatible'].settings.baseUrl, 'http://127.0.0.1:4100/v1');
    assert.equal(p.providers['openai-compatible'].settings.apiKey, 'local-123');
    assert.deepEqual(json(l.env.CLINE_MCP_SETTINGS_PATH), { mcpServers: { kurultay: { command: '/bin/node', args: ['mcp.js'], env: { A: '1' } } } });
    assert.equal(l.env.CLINE_TELEMETRY_DISABLED, '1');
    assert.equal(l.env.CLINE_SESSION_BACKEND_MODE, 'local', 'no background hub that outlives it');
    assert.ok(!l.args.includes('--auto-approve'));
    assert.ok(AGENTS.cline.prepare(ctx({ permissions: 'auto' })).args.includes('--auto-approve'));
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
    assert.deepEqual(args('goose'), ['session', '--with-builtin', 'developer']);
    assert.ok(args('cline').includes('--tui') && !args('cline').includes('--acp'));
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
      assert.equal(agentInstalled('goose'), true, 'the tests\' stand-in is always there');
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
    assert.deepEqual(AGENT_IDS.map((id) => AGENTS[id].modelValue('m1')), ['kurultay/m1', 'm1', 'm1', 'm1', 'kurultay/m1']);
    const t = testAgentSpec('goose', '/x/agent.js');
    assert.equal(t.modelValue('m1'), 'm1');
    assert.equal(t.bin(), '/x/agent.js');
    assert.deepEqual(t.interactive!(['a']), ['a', '--interactive']);
  });

  it('a Cline hub left running is ended when the agent closes; no hub, nothing happens', async () => {
    const { spawn } = await import('node:child_process');
    const { mkdirSync, writeFileSync } = await import('node:fs');
    const home = mkdtempSync(join(tmpdir(), 'k-cline-home-'));
    AGENTS.cline.stopHelpers!(home);
    const hub = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
    const exited = new Promise<void>((r) => hub.on('exit', () => r()));
    const dir = join(home, 'cline', 'data', 'locks', 'hub');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'production.json'), JSON.stringify({ pid: hub.pid }));
    AGENTS.cline.stopHelpers!(home);
    await exited;
    assert.ok(hub.exitCode !== null || hub.signalCode !== null);
  });
});
