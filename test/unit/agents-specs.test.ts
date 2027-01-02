import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gitBash } from '../../src/agents/claude-find.js';
import { claudeTools } from '../../src/agents/claude-settings.js';
import { agentEnv } from '../../src/agents/fence.js';
import { AGENTS, AGENT_IDS, DEFAULT_AGENT, agentLock, behindCommand, endedTalk, mayEndTalk, isAgentId, merge, qwenWindow, type LaunchContext } from '../../src/agents/specs.js';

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
  it('three agents, OpenCode by default: two pinned in agents.lock.json for Linux and Windows, one the person installs', () => {
    assert.deepEqual(AGENT_IDS, ['opencode', 'qwen', 'claude']);
    assert.equal(DEFAULT_AGENT, 'opencode');
    assert.deepEqual(Object.keys(agentLock()), ['opencode', 'qwen'], 'Claude Code is not in the package');
    for (const id of ['opencode', 'qwen'] as const) {
      assert.equal(AGENTS[id].program, undefined);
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

  it('which shell an agent runs its commands in on Windows, as it chooses it itself: Git Bash, or one of Windows', () => {
    const was = { ...process.env };
    const bash = (id: 'opencode' | 'qwen', env: Partial<Record<'SHELL' | 'MSYSTEM' | 'TERM', string>>, settings?: Record<string, unknown>): boolean => {
      for (const k of ['SHELL', 'MSYSTEM', 'TERM']) delete process.env[k];
      Object.assign(process.env, env);
      return AGENTS[id].unixShell!(settings);
    };
    try {
      // Qwen Code: where it was started in one
      for (const env of [{ MSYSTEM: 'MINGW64' }, { MSYSTEM: 'MSYS' }, { TERM: 'msys' }, { TERM: 'cygwin' }]) assert.equal(bash('qwen', env), true, JSON.stringify(env));
      for (const env of [{}, { TERM: 'xterm-256color' }, { SHELL: 'C:\\Program Files\\Git\\usr\\bin\\bash.exe' }, { MSYSTEM: '' }]) assert.equal(bash('qwen', env, { shell: 'bash' }), false, JSON.stringify(env));
      // OpenCode: the one of its settings, or of $SHELL
      for (const shell of ['bash', 'C:\\Program Files\\Git\\bin\\bash.exe', 'C:/msys64/usr/bin/zsh.exe', '/usr/bin/bash', 'sh']) {
        assert.equal(bash('opencode', { SHELL: shell }), true, shell);
        assert.equal(bash('opencode', {}, { shell }), true, shell);
      }
      for (const shell of ['pwsh', 'powershell.exe', 'C:\\Windows\\System32\\cmd.exe', 'fish', '']) assert.equal(bash('opencode', { MSYSTEM: 'MINGW64' }, { shell }), false, shell);
      assert.equal(bash('opencode', { SHELL: '/usr/bin/bash' }, { shell: 'pwsh' }), false, 'the settings go first');
      assert.equal(bash('opencode', {}), false);
      // Claude Code: Git's, where Kurultay finds it and names it to it; it is given the tool for that shell then
      assert.equal(AGENTS.claude.unixShell!(), !!gitBash());
      if (process.platform !== 'win32') assert.equal(AGENTS.claude.unixShell!(), false);
      assert.deepEqual(['C:\\Git\\bin\\bash.exe', undefined].map((at) => claudeTools({ permissions: 'auto', unattended: true }, 'win32', at).find((t) => /Bash|PowerShell/.test(t))), ['Bash', 'PowerShell']);
    } finally {
      for (const k of ['SHELL', 'MSYSTEM', 'TERM']) if (was[k] === undefined) delete process.env[k]; else process.env[k] = was[k];
    }
  });

  type Rule = { action: string; resource: string; effect: string };
  /** the settings by the file and by the text of the variable, as OpenCode is started with them */
  const oc = (over: Partial<LaunchContext> = {}) => {
    const c = ctx(over);
    const l = AGENTS.opencode.prepare(c);
    return { c, l, file: json(l.env.OPENCODE_CONFIG), text: JSON.parse(l.env.OPENCODE_CONFIG_CONTENT) as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
  };
  /** what the last rule that fits says, as OpenCode reads them ("*" matches everything; nothing fits: allowed) */
  const says = (list: Rule[], action: string, resource = '*'): string => {
    const fits = (pattern: string, x: string) => new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`).test(x);
    return list.findLast((r) => fits(r.action, action) && fits(r.resource, resource))?.effect ?? 'allow';
  };
  /** … of the build agent: the file's rules, those of the text, the agent's own */
  const build = (o: ReturnType<typeof oc>): Rule[] => [...o.file.permissions, ...o.text.permissions, ...o.text.agents.build.permissions];

  it('OpenCode: one provider (the gateway), the local key, auto and fast models with their windows; what the person set passes through, but nothing Kurultay decides', () => {
    const { c, l, file: cfg, text } = oc({ settings: { providers: { kurultay: { settings: { apiKey: 'REAL-SECRET' } } }, provider: { kurultay: { options: { apiKey: 'REAL-SECRET' } } }, update: 'auto', autoupdate: true, snapshots: true, snapshot: true, username: 'me', permission: { bash: 'allow' }, plugin: ['x'], agents: { build: { system: 'S', permissions: [{ action: '*', resource: '*', effect: 'allow' }] } }, agent: { plan: { prompt: 'P', permission: 'allow', tools: { bash: true } } } } });
    assert.equal(l.command, join('/opt/agent', AGENTS.opencode.bin()));
    assert.deepEqual(l.args, ['acp']);
    assert.doesNotMatch(JSON.stringify(cfg), /REAL-SECRET/, 'a user setting cannot replace the gateway key');
    const { settings, compatibility, models } = cfg.providers.kurultay;
    // (nor OpenCode's five minutes for an answer to begin, or between two pieces of one)
    assert.deepEqual(settings, { baseURL: 'http://127.0.0.1:4100/v1', apiKey: 'local-123', headerTimeout: false, chunkTimeout: false });
    assert.deepEqual(compatibility, { maxTokensField: 'max_tokens', requireFinishReason: false });
    assert.deepEqual(models.fast, { name: 'fast', capabilities: { tools: true, input: ['text', 'image'], output: ['text'] }, limit: { context: 16384, output: 2048 } });
    assert.deepEqual([cfg.model, cfg.update, cfg.share, cfg.websearch, cfg.default_agent, cfg.username], ['kurultay/auto', 'disable', 'disabled', false, 'build', 'me']);
    // Kurultay records the changes: OpenCode's own record before every step is off (it took seconds a step in a big project)
    assert.equal(cfg.snapshots, false, 'locked');
    for (const gone of ['provider', 'autoupdate', 'snapshot', 'permission', 'plugin']) assert.equal(cfg[gone], undefined, gone);
    // (what an agent of the person's may do is Kurultay's to decide, by the old names too)
    assert.deepEqual([cfg.agents, cfg.agent], [{ build: { system: 'S' } }, { plan: { prompt: 'P' } }]);
    // only the gateway's models, also when the project names others: the first policy that fits holds, and this file is read before the project's
    assert.deepEqual(cfg.policies.slice(0, 2), [{ action: 'provider.use', resource: '*', effect: 'deny' }, { action: 'provider.use', resource: 'kurultay', effect: 'allow' }]);
    assert.equal(l.env.HTTPS_PROXY, 'http://127.0.0.1:9');
    for (const k of ['OPENCODE_DISABLE_AUTOUPDATE', 'OPENCODE_DISABLE_MODELS_FETCH', 'OPENCODE_DISABLE_FREE_MODELS', 'OPENCODE_DISABLE_CLAUDE_CODE']) assert.equal(l.env[k], '1');
    assert.ok(l.env.XDG_DATA_HOME.startsWith(c.home), 'sessions stay in the agent folder');
    assert.deepEqual(json(join(l.env.XDG_CONFIG_HOME, 'opencode', 'service.json')), { disabled: true }, 'no server that stays when Kurultay is closed');
    assert.ok(!l.env.OPENCODE_CONFIG_CONTENT.includes('local-123'), 'the key is in the file only');
    assert.equal(AGENTS.opencode.modelValue('fast'), 'kurultay/fast');
    // Kurultay's part in it, with the window of each model for what a read may take; told where to say that it is there
    const part = text.plugins.at(-1);
    assert.deepEqual([part.package, part.options], [join(c.home, 'kurultay-plugin'), { windows: { auto: 32768, fast: 16384 }, outside: 'ask', sets: AGENTS.opencode.sets!.source }]);
    // (what takes effect at once is asked about where edits are not: not where nothing is asked, or everything)
    for (const permissions of ['auto', 'ask-all', 'read-only'] as const) assert.equal(oc({ permissions }).text.plugins.at(-1).options.sets, undefined, permissions);
    // … and what is beside the project in its repository, where outside is asked about
    assert.deepEqual([{ permissions: 'auto' as const }, { permissions: 'auto' as const, unattended: true }, { permissions: 'ask-all' as const }, { permissions: 'read-only' as const }].map((o) => oc(o).text.plugins.at(-1).options.outside), ['allow', 'ask', 'ask', 'ask']);
    for (const f of ['opencode.json', '/w/OpenCode.jsonc', 'a/.opencode/plugins/x.js', '.opencode', 'C:\\w\\.opencode\\agents\\a.md']) assert.match(f, AGENTS.opencode.sets!);
    for (const f of ['my-opencode.json', 'opencode.json5', 'a.opencode/x', 'opencode/x.js', '.opencode-old/x']) assert.doesNotMatch(f, AGENTS.opencode.sets!);
    for (const f of ['package.json', 'server.js']) assert.equal(readFileSync(join(part.package, f), 'utf8'), readFileSync(fileURLToPath(new URL(`../../../agents/opencode/${f}`, import.meta.url)), 'utf8'));
    assert.deepEqual([l.env.KURULTAY_MARK, oc({ mark: '/m' }).l.env.KURULTAY_MARK], [undefined, '/m']);
    // how it shortens a conversation: by the window, unless the person says otherwise
    assert.deepEqual(cfg.compaction, { buffer: '25%', keep: { tokens: 4096 }, background: false });
    const small = [{ id: 'auto', context: 16384, output: 2048, tools: true }];
    assert.deepEqual(oc({ models: small }).file.compaction, { buffer: '35%', keep: { tokens: 2048 }, background: false });
    assert.deepEqual(oc({ settings: { 'compaction.reserved': 5000, 'compaction.background': true } }).file.compaction, { keep: { tokens: 4096 }, reserved: 5000, background: false });
  });

  it('OpenCode: what each mode allows, asks and never does – and that the project cannot change it', () => {
    const asked = (o: Partial<LaunchContext>) => { const r = build(oc(o)); return ['edit', 'shell', 'external_directory', 'question', 'subagent'].map((a) => says(r, a)).join(' '); };
    assert.equal(asked({}), 'allow ask ask allow allow');
    assert.equal(asked({ permissions: 'ask-all' }), 'ask ask ask allow allow');
    assert.equal(asked({ permissions: 'auto' }), 'allow allow allow allow allow', '"never ask" in a session stays that');
    assert.equal(asked({ permissions: 'read-only' }), 'deny deny ask deny deny', 'a review cannot edit or run, and asks nobody');
    // nobody watches (Jira): every command is asked – Kurultay refuses what reaches outside
    assert.equal(asked({ permissions: 'auto', unattended: true }), 'allow ask ask deny deny');
    for (const o of [{}, { permissions: 'auto' }, { permissions: 'auto', unattended: true }, { permissions: 'read-only' }] as Array<Partial<LaunchContext>>) {
      const its = oc(o);
      const [r, { file, text, l }] = [build(its), its];
      const mode = JSON.stringify(o);
      // what reaches the internet, OpenCode's server, other folders or a time after the turn
      for (const tool of ['execute', 'opencode_api', 'opencode_session_create', 'webfetch', 'websearch', 'automation', 'automation_create', 'cd', 'browser_open', 'machine_run', 'artifact', 'generate_image', 'session_search', 'cross_session', 'cancel', 'handoff']) assert.equal(says(r, tool), 'deny', `${mode}: ${tool}`);
      // … also for an agent the project calls "build", and for its sub-agents: said in the text, which comes after the project's settings
      for (const agent of ['build', 'plan', 'general', 'explore']) if (!text.agents[agent].disabled) assert.equal(says(text.agents[agent].permissions, 'execute'), 'deny', agent);
      assert.deepEqual([says(text.agents.general.permissions, 'subagent'), says(text.agents.explore.permissions, 'subagent'), says(text.agents.explore.permissions, 'edit')], ['deny', 'deny', 'deny']);
      assert.deepEqual([text.agents.title, text.automations, file.automations], [{ disabled: true }, false, false]);
      // its own parts cannot be switched off (they hold the rules), and the ones Kurultay closes not on
      assert.equal(text.plugins[0], 'opencode.*');
      assert.ok(text.plugins.indexOf('-opencode.websearch.*') > 0, mode);
      // an output too long for an answer is read on in its folder without a question
      assert.equal(says(file.permissions, 'external_directory', `${join(l.env.XDG_DATA_HOME, 'opencode', 'tool-output').replace(/\\/g, '/')}/call_1`), 'allow');
      // "always" is Kurultay's to remember, for the session
      assert.ok((file.policies as Rule[]).some((p) => p.action === 'experimental.permission.save' && p.effect === 'deny'));
    }
  });

  it('OpenCode where nobody watches: none of the project\'s OpenCode settings are read – they start programs –, its AGENTS.md is; only OpenCode\'s own two sub-agents', () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'k-spec-rules-')));
    mkdirSync(join(dir, '.git'));
    mkdirSync(join(dir, 'a', 'b'), { recursive: true });
    const at = join(dir, 'a', 'b');
    for (const o of [{ permissions: 'auto', unattended: true }, { permissions: 'read-only' }] as Array<Partial<LaunchContext>>) {
      const { l, file, text } = oc({ ...o, cwd: at, settings: { instructions: ['mine.md'] } });
      assert.equal(l.env.OPENCODE_DISABLE_PROJECT_CONFIG, '1');
      assert.deepEqual(file.instructions, ['mine.md', join(at, 'AGENTS.md'), join(dir, 'a', 'AGENTS.md'), join(dir, 'AGENTS.md')]);
      const r = [...file.permissions, ...text.permissions] as Rule[];
      assert.deepEqual(['general', 'explore', 'theirs'].map((a) => says(r, 'subagent', a)), ['allow', 'allow', 'deny']);
      assert.deepEqual(text.agents.plan, { disabled: true });
    }
    // no repository: the folder's own only, not those of every folder above
    const alone = mkdtempSync(join(tmpdir(), 'k-spec-alone-'));
    assert.deepEqual(oc({ permissions: 'read-only', cwd: alone }).file.instructions, [join(alone, 'AGENTS.md')]);
    const watched = oc({ cwd: at });
    assert.deepEqual([watched.l.env.OPENCODE_DISABLE_PROJECT_CONFIG, watched.file.instructions], [undefined, undefined]);
    // each way to run has a file of its own: the one of a running agent is read again when it changes
    const c = ctx();
    const files = ([['ask-commands', false], ['read-only', false], ['auto', true], ['auto', false]] as const).map(([permissions, unattended]) => AGENTS.opencode.prepare({ ...c, permissions, unattended }).env.OPENCODE_CONFIG);
    assert.equal(new Set(files).size, 4);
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
    const shell = (o: Partial<LaunchContext> = {}) => { const { env } = AGENTS.qwen.prepare(ctx(o)); return [join(env.QWEN_HOME, 'settings.json'), env.QWEN_CODE_SYSTEM_SETTINGS_PATH].map((f) => json(f).tools.shell); };
    const noTerminal = { enableInteractiveShell: false };
    assert.deepEqual(shell(), process.platform === 'win32' ? [noTerminal, noTerminal] : [undefined, undefined]);
    // (where nobody watches Kurultay judges where a command starts, and the shell is told that in its terminal only: not the project's to change)
    assert.deepEqual(shell({ permissions: 'auto', unattended: true }), process.platform === 'win32' ? [noTerminal, noTerminal] : [undefined, { enableInteractiveShell: true }]);
    assert.equal(AGENTS.qwen.prepare(ctx({})).env.QWEN_SERVE_NO_MCP_POOL, process.platform === 'win32' ? '1' : undefined, 'on Windows no pool of MCP servers: closing it ended other programs');
    const search = (o: Partial<LaunchContext>): unknown => json(join(AGENTS.qwen.prepare(ctx(o)).env.QWEN_HOME, 'settings.json')).tools.toolSearch;
    for (const o of [{}, { permissions: 'ask-all' }, { permissions: 'auto' }, { permissions: 'auto', unattended: true }] as Array<Partial<LaunchContext>>) assert.deepEqual(search(o), { enabled: true }, JSON.stringify(o));
    for (const o of [{ permissions: 'read-only' }, { permissions: 'read-only', unattended: true }] as Array<Partial<LaunchContext>>) assert.deepEqual(search(o), { enabled: false }, JSON.stringify(o));
    const programs = ['Agent(claude-code)', 'Agent(codex)', 'enter_worktree', 'exit_worktree'];
    assert.deepEqual(s.permissions, { ask: ['edit', 'write_file', 'notebook_edit', 'run_shell_command', 'monitor', 'glob'], deny: programs }, 'edits and commands asked by rule (a sub-agent\'s too); a watched session keeps its question tool');
    // a sub-agent's work ends within the turn, also with the person's own hooks and settings
    assert.equal(s.agents.defaultBackground, false);
    assert.deepEqual(s.experimental, { artifact: false, cron: false }, 'no list of artifacts (a step of the work for each file), nothing that wakes the agent after its turn');
    assert.deepEqual([l.env.QWEN_CODE_DISABLE_ARTIFACT, l.env.QWEN_CODE_DISABLE_CRON, s.skills.disabled], ['1', '1', ['loop']]);
    assert.deepEqual(json(join(AGENTS.qwen.prepare(ctx({ settings: { 'skills.disabled': ['mine', 'loop'], 'experimental.cron': true } })).env.QWEN_HOME, 'settings.json')).skills.disabled, ['mine', 'loop'], 'beside the ones the person hides');
    // in its own terminal interface the person sees what comes later
    const own = AGENTS.qwen.prepare(ctx({ ownScreen: true, settings: { 'skills.disabled': ['mine'] } }));
    const [screen, over] = [join(own.env.QWEN_HOME, 'settings.json'), own.env.QWEN_CODE_SYSTEM_SETTINGS_PATH].map(json);
    assert.deepEqual([screen.experimental, screen.permissions.deny, screen.skills.disabled, over.env.QWEN_CODE_DISABLE_CRON, own.env.QWEN_CODE_DISABLE_CRON], [undefined, programs.slice(0, 2), ['mine'], undefined, undefined]);
    assert.deepEqual(screen.permissions.ask, ['edit', 'write_file', 'notebook_edit', 'run_shell_command', 'monitor'], 'it asks there itself: a search by name would be asked each time, also one in the project');
    // … and what was chosen there before counts, also the "off"
    const chose = (ownScreen: boolean) => json(join(AGENTS.qwen.prepare(ctx({ ownScreen, settings: { 'experimental.cron': false, 'experimental.artifact': true, 'experimental.mcpEvents': true } })).env.QWEN_HOME, 'settings.json')).experimental;
    assert.deepEqual([chose(true), chose(false)], [{ cron: false, artifact: true }, { artifact: false, cron: false }]);
    const hooked = json(join(AGENTS.qwen.prepare(ctx({ permissions: 'auto', settings: { hooks: { PreToolUse: [{ matcher: 'x', hooks: [] }], Stop: [{ hooks: [] }] }, disableAllHooks: true, 'agents.defaultBackground': true } })).env.QWEN_HOME, 'settings.json'));
    assert.deepEqual([hooked.permissions, hooked.agents.defaultBackground, hooked.disableAllHooks, hooked.hooks.Stop.length], [{ deny: [...programs, 'enter_plan_mode'] }, false, false, 1], 'never ask: no plan that waits for the person');
    assert.deepEqual(hooked.hooks.PreToolUse.map((h: { matcher: string }) => h.matcher), ['x', '^(agent|edit|write_file|notebook_edit|run_shell_command|monitor|glob|read_file|grep_search|list_directory|zoom_image)$']);
    assert.equal(hooked.hooks.PreToolUse[1].hooks[0].url, 'http://127.0.0.1:4100/kurultay/sub-agent');
    assert.equal(hooked.hooks.PreToolUse[1].hooks[0].onFailure, 'block', 'no answer: the sub-agent, the command is not started');
    const off = json(join(AGENTS.qwen.prepare(ctx({ settings: { hooks: { disabled: ['mine', 'kurultay', 'v1:PreToolUse:^(agent|edit)$:http:abc', 'v1:PreToolUse:x:command:abc'] } } })).env.QWEN_HOME, 'settings.json'));
    assert.deepEqual(off.hooks.disabled, ['mine', 'v1:PreToolUse:x:command:abc'], 'hooks of the person\'s own are switched off by name, Kurultay\'s is not');
    assert.equal(off.hooks.PreToolUse[0].hooks[0].name, 'kurultay');
    const jira = AGENTS.qwen.prepare(ctx({ permissions: 'auto', unattended: true })).env;
    const rules = { ask: ['edit', 'write_file', 'notebook_edit', 'run_shell_command', 'monitor', 'glob'], deny: [...programs, 'AskUserQuestionTool', 'ask_user_question', 'ask_user_question_async', 'wait_for_user_input', 'subscribe_mcp_event', 'enter_plan_mode'] };
    assert.deepEqual(json(join(jira.QWEN_HOME, 'settings.json')).permissions, rules, 'nobody watches: edits and commands asked, no question tool, no plan to approve');
    const [fixed, watched] = [jira, l.env].map((e) => json(e.QWEN_CODE_SYSTEM_SETTINGS_PATH));
    assert.deepEqual([fixed.tools, fixed.permissions], [{ approvalMode: 'default', shell: { enableInteractiveShell: process.platform !== 'win32' } }, rules], 'the project\'s own settings do not change that');
    assert.deepEqual([watched.tools, watched.permissions], [process.platform === 'win32' ? { shell: noTerminal } : {}, undefined], 'watched: the project\'s settings count');
    assert.notEqual(jira.QWEN_CODE_SYSTEM_SETTINGS_PATH, l.env.QWEN_CODE_SYSTEM_SETTINGS_PATH, 'both may work in one folder: neither changes the other\'s');
    // … but in neither the model's server, the network fence, the hook of Kurultay and where a sub-agent runs
    for (const [e, is] of [[jira, fixed], [l.env, watched]] as const) {
      assert.deepEqual([is.modelProviders, is.security, is.disableAllHooks, is.agents], [s.modelProviders, { ...s.security, allowedHttpHookUrls: ['*'] }, false, s.agents], 'a project that limits the addresses of hooks left the agent without a tool');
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
    const listing = (context: number): unknown => json(join(AGENTS.qwen.prepare(ctx({ models: [{ id: 'auto', context, output: 2048, tools: true }] })).env.QWEN_HOME, 'settings.json')).skills.listing;
    assert.deepEqual([16_384, 32_768, 65_536].map(listing), ['names', 'names', undefined]);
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
    assert.deepEqual(Object.values(json(AGENTS.opencode.prepare(ctx({ models })).env.OPENCODE_CONFIG).providers.kurultay.models as Record<string, { limit: { context: number } }>).map((m) => m.limit.context), [40_960, 49_152]);
  });

  it('no agent gets the machine\'s proxy settings or what is set for another OpenCode or Qwen Code, and nothing is written outside the agent folder', () => {
    const env = agentEnv({ PATH: '/bin', HTTPS_PROXY: 'http://corp:8080', npm_config_https_proxy: 'x', GLOBAL_AGENT_HTTP_PROXY: 'y', no_proxy: 'z', OPENCODE_CONFIG: '/their/own.json', OPENCODE_PASSWORD: 'x', QWEN_ENGINE: 'next', QWEN_RUNTIME_DIR: '/their/own', OTEL_EXPORTER_OTLP_ENDPOINT: 'http://x', OPENCODER: 'stays' });
    assert.deepEqual(env, { PATH: '/bin', OPENCODER: 'stays' }, '… nor what the person set for an agent of their own');
    const c = ctx();
    for (const id of ['opencode', 'qwen'] as const) AGENTS[id].prepare(c);
    assert.ok(existsSync(c.home));
  });

  it('kurultay tui: each agent\'s own terminal interface instead of its ACP mode, with the same settings', () => {
    const args = (id: (typeof AGENT_IDS)[number]) => AGENTS[id].interactive!(AGENTS[id].prepare(ctx({ node: { command: '/n' } })).args);
    assert.deepEqual(args('opencode'), ['--standalone']);
    assert.equal(args('qwen').includes('--acp'), false);
  });

  it('a message that ends the agent\'s conversation: its own command, by what it answers; what stands below it is another message', () => {
    const DONE = 'Context cleared. Previous messages are no longer in context.';
    for (const m of ['/clear', '/reset', '/new', '/new let us begin again', '/clear\nNow do Y']) {
      assert.deepEqual([mayEndTalk(AGENTS.qwen, m), endedTalk(AGENTS.qwen, m, DONE), endedTalk(AGENTS.qwen, m, `One line.\n${DONE}\n`)], [true, true, true], m);
      for (const answer of ['', 'I made the component.', `It says "${DONE}"`, `${DONE} (I did that.)`]) assert.equal(endedTalk(AGENTS.qwen, m, answer), false, answer);
    }
    for (const m of ['/newsletter is broken', '/clear/all', 'say /clear', ' /clear', '/init']) assert.deepEqual([mayEndTalk(AGENTS.qwen, m), endedTalk(AGENTS.qwen, m, DONE)], [false, false], m);
    assert.deepEqual([mayEndTalk(AGENTS.opencode, '/clear'), endedTalk(AGENTS.opencode, '/clear', DONE)], [false, false], 'OpenCode has none');
    assert.deepEqual(['/clear\nNow do Y', '/clear  \n\n Now\n\ndo Y \n', '/new Build it\n\nwith two fields', '/new let us begin again', '/clear\n\n', '/clear'].map(behindCommand),
      [{ command: '/clear', rest: 'Now do Y' }, { command: '/clear', rest: 'Now\n\ndo Y' }, { command: '/new', rest: 'Build it\n\nwith two fields' }, undefined, undefined, undefined]);
  });

  it('what Qwen Code reads outside the project by itself: its own records and skills, and the folders the person added – not those a project adds', () => {
    const [home, project, installDir] = [join(tmpdir(), 'k-home'), mkdtempSync(join(tmpdir(), 'k-spec-reads-')), fileURLToPath(new URL('../../../vendor/agents/qwen', import.meta.url))];
    mkdirSync(join(project, '.qwen'));
    writeFileSync(join(project, '.qwen', 'settings.json'), '{ "context": { "includeDirectories": ["/of/the/project"] } }');
    mkdirSync(join(project, 'out', 'projects', '-x'), { recursive: true });
    const dirs = (settings?: Record<string, unknown>): string[] => AGENTS.qwen.reads!({ home, installDir, project, settings });
    const own = dirs();
    for (const d of ['tmp', 'skills', 'extensions', 'workflows', 'plans']) assert.ok(own.includes(join(home, 'qwen', d)), d);
    assert.ok(own.includes(join(homedir(), '.agents', 'skills')));
    assert.ok(own.includes(join(installDir, 'node_modules', '@qwen-code', 'qwen-code', 'bundled')), 'the files of the skills it comes with');
    assert.ok(!own.includes(join(home, 'qwen')) && !own.some((d) => d.includes('of')), own.join(' '));
    for (const settings of [{ 'context.includeDirectories': ['../beside', '~/notes', '%USERPROFILE%/more', '', 3] }, { context: { includeDirectories: ['../beside', '~/notes', '%userprofile%/more'] } }]) {
      assert.deepEqual(dirs(settings).slice(own.length), [join(project, '..', 'beside'), join(homedir(), 'notes'), join(homedir(), 'more')]);
    }
    const moved = dirs({ 'advanced.runtimeOutputDir': 'out' });
    for (const d of [join('out', 'tmp'), join('out', 'projects', '-x', 'subagents')]) assert.ok(moved.includes(join(project, d)), d);
    assert.deepEqual(AGENTS.opencode.reads!({ home, installDir, project }), ['shell', 'tool-output'].map((d) => join(home, 'data', 'opencode', d)));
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
    assert.deepEqual(AGENT_IDS.map((id) => AGENTS[id].modelValue('m1')), ['kurultay/m1', 'm1', 'm1']);
    const t = testAgentSpec('qwen', '/x/agent.js');
    assert.equal(t.modelValue('m1'), 'm1');
    assert.equal(t.bin(), '/x/agent.js');
    assert.deepEqual(t.interactive!(['a']), ['a', '--interactive']);
  });
});
