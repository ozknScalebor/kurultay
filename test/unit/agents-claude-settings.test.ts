import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { addedPrompt, CLAUDE_WAY, claudeArgs, claudeEnv, claudeSettings, claudeTools, claudeWindow, ENDS, fitting, mcpConfig, ofTheComputer, quiet, realTokens, rulesOf, SETS_CLAUDE, settingSources, terminalArgs, toldTokens, windowEnv, type ClaudeWay } from '../../src/agents/claude-settings.js';
import { AGENTS, lockOf } from '../../src/agents/specs.js';
import { coreSchema } from '../../src/agents/core.js';
import { estimateTokens } from '../../src/util/text.js';

/** How Claude Code is started: its sizes for a window, its tools, its settings, its variables. */

const way = (over: Partial<ClaudeWay> = {}): ClaudeWay => ({
  bin: '/opt/claude', home: '/home/me/.kurultay/x/claude', url: 'http://127.0.0.1:4100', permissions: 'ask-commands', unattended: false,
  models: [{ id: 'auto', context: 65_536, output: 8192 }], ...over,
});
const work = way({ unattended: true });
const review = way({ permissions: 'read-only' });
const KINDS = { session: way(), jira: work, review };
const model = (context: number, output = Math.min(8192, context / 4)) => ({ id: 'auto', context, output });

describe('Claude Code: the window it is told', () => {
  const WINDOWS = [8192, 16_384, 24_576, 32_768, 65_536, 131_072, 200_000, 262_144, 1_000_000];

  it('it shortens its conversation where there is room left in the model\'s own window, and not before some of it was used', () => {
    for (const w of WINDOWS) for (const output of [1024, 4096, 8192, 32_000]) {
      const m = model(w, output);
      // (its own rule: the window less the longest answer and 13,000 tokens)
      const shortens = claudeWindow(m) - output - 13_000;
      const told = toldTokens(m, Math.floor(w * 0.95));
      assert.ok(told > shortens, `${w}/${output}: a conversation that fills 95% is shortened (${told} of ${shortens})`);
      assert.ok(toldTokens(m, Math.floor(w / 2)) < shortens, `${w}/${output}: one that fills half of it is not`);
    }
  });

  it('what is told and what is shown are the same number, whatever it is', () => {
    for (const w of WINDOWS) {
      const m = model(w);
      let before = -1;
      for (let t = 0; t <= w; t += Math.ceil(w / 300)) {
        assert.equal(realTokens(m, toldTokens(m, t)), t, `${w}: ${t}`);
        assert.ok(toldTokens(m, t) > before, 'more tokens are never told as fewer');
        before = toldTokens(m, t);
      }
    }
  });

  it('what one tool gives at once leaves room: several parts of a file fit beside what it begins with', () => {
    for (const w of WINDOWS) for (const isReview of [false, true]) {
      const e = windowEnv(model(w), isReview);
      const read = Number(e.CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS);
      assert.ok(read >= 1000 && read <= 25_000 && read <= Math.max(1000, w / 5), `${w}: ${read}`);
      assert.ok(Number(e.BASH_MAX_OUTPUT_LENGTH) <= Math.min(30_000, w * 0.6));
      assert.ok(Number(e.MAX_MCP_OUTPUT_TOKENS) <= Math.min(25_000, w / 5));
      assert.ok(Object.values(e).every((v) => /^\d+$/.test(v)), JSON.stringify(e));
    }
  });
});

describe('Claude Code: a message longer than the window', () => {
  it('is whole where it has room; else its beginning and its end stand, and it says what is missing', () => {
    const m = model(32_768);
    for (const text of ['', 'Hi', 'word '.repeat(2000)]) assert.equal(fitting(text, m, false), text);
    const long = `The task: ${'many words here '.repeat(20_000)}the end.`;
    const cut = fitting(long, m, false);
    assert.match(cut, /^\[Kurultay\] The message that follows is longer .*:\n\nThe task: many words[\s\S]*…\[\d+ characters cut\]…[\s\S]*the end\.$/);
    assert.ok(estimateTokens(cut) < 32_768 * 0.6, `${estimateTokens(cut)}`);
    // a review begins with less: more has room; pictures take some of it
    assert.ok(fitting(long, m, true).length > cut.length);
    assert.ok(fitting(long, m, false, 3).length < cut.length);
    // … and in the smallest window something is left of it
    assert.ok(fitting(long, model(8192), false).length > 1000);
  });
});

describe('Claude Code: what it may use', () => {
  it('a closed list for each kind of work', () => {
    assert.deepEqual(claudeTools(review), ['Read', 'Glob', 'Grep']);
    const [session, jira] = [claudeTools(way(), 'linux'), claudeTools(work, 'linux')];
    for (const t of ['Bash', 'Read', 'Glob', 'Grep', 'Edit', 'Write', 'NotebookEdit', 'Agent', 'TodoWrite']) assert.ok(session.includes(t) && jira.includes(t), t);
    // nobody watches: nobody to ask, no plan to approve, nothing the project defines
    for (const t of ['AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode', 'Skill']) assert.ok(session.includes(t) && !jira.includes(t), t);
    assert.ok(!claudeTools(way({ permissions: 'auto' })).includes('EnterPlanMode'), 'nothing is asked: a plan would never end');
    // on Windows its commands go to the bash of Git, else to PowerShell
    assert.ok(claudeTools(way(), 'win32', 'C:\\Git\\bin\\bash.exe').includes('Bash'));
    assert.deepEqual(claudeTools(way(), 'win32').filter((t) => /Bash|PowerShell/.test(t)), ['PowerShell']);
  });

  it('what reaches outside or goes on after the turn is taken away by name, too – in its own terminal as well', () => {
    for (const args of [claudeArgs(way(), { settings: 's', mcp: 'm', prompt: 'p' }, { id: 'x', resume: false }), terminalArgs(way(), { settings: 's', mcp: 'm', prompt: 'p' }, 'x')]) {
      const off = args[args.indexOf('--disallowedTools') + 1]!.split(',');
      for (const t of ['WebFetch', 'WebSearch', 'Artifact', 'CronCreate', 'ScheduleWakeup', 'Monitor', 'EnterWorktree', 'RemoteTrigger', 'PushNotification', 'SendMessage', 'TaskOutput']) assert.ok(off.includes(t), t);
      assert.ok(args.includes('--strict-mcp-config'), 'only the MCP servers Kurultay gives');
      assert.ok(!args.includes('--dangerously-skip-permissions') && !args.join(' ').includes('bypass'));
    }
  });

  it('it asks Kurultay, goes on with its conversation, and reads the project\'s settings only where somebody watches', () => {
    const args = (w: ClaudeWay, resume = false) => claudeArgs(w, { settings: 's.json', mcp: 'm.json', prompt: 'p.md' }, { id: 'id-1', resume });
    const after = (a: string[], name: string) => a[a.indexOf(name) + 1];
    assert.equal(after(args(way()), '--permission-prompt-tool'), 'stdio');
    assert.equal(after(args(way()), '--permission-mode'), 'default');
    assert.equal(after(args(way()), '--session-id'), 'id-1');
    assert.equal(after(args(way(), true), '--resume'), 'id-1');
    assert.equal(args(way(), true).includes('--session-id'), false);
    assert.equal(after(args(way()), '--append-system-prompt-file'), 'p.md');
    assert.deepEqual(Object.fromEntries(Object.entries(KINDS).map(([k, w]) => [k, after(args(w), '--setting-sources')])), { session: 'project,local', jira: '', review: '' });
    assert.deepEqual(Object.values(KINDS).map((w) => [quiet(w), settingSources(w)]), [[false, 'project,local'], [true, ''], [true, '']]);
    // (never the person's own: their folder is not even its)
    assert.ok(!Object.values(KINDS).some((w) => settingSources(w).includes('user')));
    // (the interactive ones have no protocol)
    assert.ok(!terminalArgs(way(), { settings: 's', mcp: 'm', prompt: 'p' }, 'x').some((a) => a === '-p' || a === 'stream-json'));
  });
});

describe('Claude Code: its settings', () => {
  /** the settings of a start, as the whole way from Settings › Agents gives them */
  const given = (settings: Record<string, unknown>): Record<string, unknown> => {
    const dir = mkdtempSync(join(tmpdir(), 'k-claude-given-'));
    const kept = process.env.KURULTAY_CLAUDE_PATH;
    process.env.KURULTAY_CLAUDE_PATH = fileURLToPath(new URL('../fake-claude.js', import.meta.url));
    try {
      const l = AGENTS.claude.prepare({ installDir: '', home: dir, cwd: dir, baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'k', models: [{ id: 'auto', context: 65_536, output: 8192, tools: true }], fenceEnv: {}, permissions: 'auto', settings });
      return claudeSettings(JSON.parse(l.env[CLAUDE_WAY]!) as ClaudeWay, { A: '1' });
    } finally {
      if (kept === undefined) delete process.env.KURULTAY_CLAUDE_PATH;
      else process.env.KURULTAY_CLAUDE_PATH = kept;
    }
  };

  it('Kurultay\'s stand above the person\'s, and the variables stand in them, too', () => {
    const s = given({ env: { ANTHROPIC_BASE_URL: 'http://other' }, permissions: { allow: ['Bash'] }, 'permissions.allow': ['Bash'], model: 'opus', apiKeyHelper: 'x', sandbox: { enabled: true }, disableAllHooks: true, cleanupPeriodDays: 1, attribution: { commit: 'me' }, language: 'Turkish', enabledPlugins: { a: true } });
    assert.deepEqual(s.env, { A: '1' });
    assert.deepEqual(s.permissions, { disableBypassPermissionsMode: 'disable' });
    assert.equal(s.language, 'Turkish', 'what is free is the person\'s');
    for (const k of ['model', 'apiKeyHelper', 'sandbox', 'enabledPlugins']) assert.equal(k in s, false, k);
    assert.deepEqual([s.disableAllHooks, s.cleanupPeriodDays, s.attribution, s.disableDeepLinkRegistration], [false, 36_500, { commit: '', pr: '' }, 'disable']);
  });

  it('what is set here is locked on the screen, with its reason – and what is locked there does not come through', () => {
    // (each of its own a value of the person's would count for)
    for (const k of Object.keys(claudeSettings(way(), {})).filter((x) => !['env', 'permissions', 'skillOverrides'].includes(x))) assert.ok(lockOf(AGENTS.claude, k), `${k} is locked on the screen`);
    const keys = coreSchema('claude').settings.map((d) => d.key);
    const s = given(Object.fromEntries(keys.map((k) => [k, 'theirs'])));
    for (const k of keys.filter((x) => x !== 'skillOverrides')) assert.equal(s[k] === 'theirs', !lockOf(AGENTS.claude, k), k);
  });

  it('the skill for its own interface is not offered, unless the person says so; what they say of other skills counts', () => {
    assert.deepEqual(given({}).skillOverrides, { 'plugin-authoring': 'off' });
    assert.deepEqual(given({ skillOverrides: { deploy: 'name-only' } }).skillOverrides, { 'plugin-authoring': 'off', deploy: 'name-only' });
    assert.deepEqual(given({ skillOverrides: { 'plugin-authoring': 'on' } }).skillOverrides, { 'plugin-authoring': 'on' });
  });

  it('the variables: the gateway and nobody else, one model for everything, nothing outside, and no key in them', () => {
    const w = way({ models: [model(65_536)], gitBash: 'C:\\Git\\bin\\bash.exe' });
    const e = claudeEnv(w, w.models[0]!);
    assert.equal(e.ANTHROPIC_BASE_URL, 'http://127.0.0.1:4100');
    assert.deepEqual([...new Set(Object.entries(e).filter(([k]) => /^ANTHROPIC_(DEFAULT_\w+|SMALL_FAST)?_?MODEL$/.test(k) || k === 'CLAUDE_CODE_SUBAGENT_MODEL').map(([, v]) => v))], ['auto']);
    assert.deepEqual(JSON.parse(claudeEnv(w, { id: 'auto-32768', context: 32_768, output: 4096 }).CLAUDE_CODE_EXTRA_BODY!), { model: 'auto-32768' });
    for (const k of ['CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'DISABLE_TELEMETRY', 'DISABLE_AUTOUPDATER', 'CLAUDE_CODE_DISABLE_BACKGROUND_TASKS', 'CLAUDE_CODE_DISABLE_CRON', 'CLAUDE_CODE_DISABLE_FILE_MENTIONS']) assert.equal(e[k], '1', k);
    for (const k of ['API_TIMEOUT_MS', 'API_FORCE_IDLE_TIMEOUT', 'MCP_CONNECTION_NONBLOCKING']) assert.equal(e[k], '0', k);
    assert.equal(e.CLAUDE_CODE_GIT_BASH_PATH, 'C:\\Git\\bin\\bash.exe');
    // (it asks at 0, 12, 24, 54 and 114 seconds and later, as the other two agents do: with three it gave up after 54)
    assert.ok(Number(e.CLAUDE_CODE_MAX_RETRIES) >= 10);
    assert.ok(!('CLAUDE_CODE_GIT_BASH_PATH' in claudeEnv(way(), w.models[0]!)));
    assert.ok(!Object.keys(e).some((k) => /KEY|TOKEN$|SECRET/.test(k) && !/MAX|TOKENS/.test(k)), Object.keys(e).join());
    assert.ok(Object.values(e).every((v) => typeof v === 'string'));
  });

  it('what the person, a company or another Claude set on the computer does not count', () => {
    const theirs = ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDECODE', 'AWS_BEARER_TOKEN_BEDROCK', 'MAX_THINKING_TOKENS', 'DISABLE_COMPACT', 'DISABLE_BUG_COMMAND', 'MCP_TIMEOUT', 'BASH_MAX_OUTPUT_LENGTH', 'API_TIMEOUT_MS', 'IS_SANDBOX', 'KURULTAY_CLAUDE', 'KURULTAY_RUN_KEY', 'ELECTRON_RUN_AS_NODE', 'CLOUD_ML_REGION'.replace('CLOUD_ML', 'VERTEX')];
    const others = ['PATH', 'HOME', 'LANG', 'JAVA_HOME', 'BASH_ENV', 'DISABLE_THIS_OF_MINE', 'ENABLE_FEATURE', 'AWS_REGION', 'MY_CLAUDE_X', 'KURULTAY_HOME'];
    assert.deepEqual(Object.keys(ofTheComputer(Object.fromEntries([...theirs, ...others].map((k) => [k, 'x'])))), others);
  });

  it('a file of the project it takes its settings from, and the commands that end a conversation', () => {
    for (const f of ['/p/.claude/settings.json', '.claude/settings.local.json', 'C:\\p\\.claude\\hooks\\x.sh', '/p/.claude/agents/a.md', '/p/.mcp.json', '/p/.claude/skills/x/SKILL.md']) assert.match(f, SETS_CLAUDE);
    for (const f of ['/p/CLAUDE.md', '/p/claude/settings.json', '/p/src/settings.json', '/p/.claude/notes.txt', '/p/x.mcp.json']) assert.doesNotMatch(f, SETS_CLAUDE);
    for (const t of ['/clear', '/reset ', '/new\n', '/clear\r\nand now the tests']) assert.match(t, ENDS);
    for (const t of ['/clear the cache', 'please /clear', '/newer', 'clear', ' /clear', 'Look:\n/clear']) assert.doesNotMatch(t, ENDS);
  });
});

describe('Claude Code: the rules of a project where it does not read them itself', () => {
  const project = (files: Record<string, string>): string => {
    const d = mkdtempSync(join(tmpdir(), 'k-claude-rules-'));
    for (const [f, t] of Object.entries(files)) {
      mkdirSync(dirname(join(d, f)), { recursive: true });
      writeFileSync(join(d, f), t);
    }
    return d;
  };
  const prompt = (w: ClaudeWay, cwd: string): string => addedPrompt(rulesOf(w, cwd));
  it('as far up as the repository goes, the outermost first; a session reads them itself', () => {
    const d = project({ '.git/HEAD': '', 'CLAUDE.md': 'outer rule', 'sub/CLAUDE.md': 'inner rule', 'sub/.claude/CLAUDE.md': 'hidden rule', 'sub/CLAUDE.local.md': 'my rule' });
    // (whose model it is it is told everywhere)
    const who = prompt(way(), join(d, 'sub'));
    assert.match(who, /^# The model\n[^]*Kurultay[^]*\.\n$/);
    assert.doesNotMatch(who, /rule/);
    for (const w of [work, review]) assert.match(prompt(w, join(d, 'sub')), /^# The model\n[^#]*\n\n# Rules of this project\n\nFrom [\s\S]*outer rule[\s\S]*inner rule[\s\S]*hidden rule[\s\S]*my rule\n$/);
  });
  it('AGENTS.md counts where there is no CLAUDE.md, and where that one names it – once', () => {
    assert.match(prompt(work, project({ '.git/HEAD': '', 'AGENTS.md': 'shared rule' })), /shared rule/);
    assert.doesNotMatch(prompt(work, project({ '.git/HEAD': '', 'CLAUDE.md': 'own rule', 'AGENTS.md': 'shared rule' })), /shared rule/);
    const both = prompt(work, project({ '.git/HEAD': '', 'CLAUDE.md': '@AGENTS.md\nown rule', 'AGENTS.md': 'shared rule' }));
    assert.match(both, /@AGENTS\.md\nown rule[\s\S]*shared rule/);
    assert.equal(both.split('shared rule').length, 2);
  });
  it('a folder in no repository has only its own; none: nothing is added', () => {
    const d = project({ 'CLAUDE.md': 'not of this project', 'sub/x': '' });
    assert.equal(prompt(work, join(d, 'sub')), prompt(way(), d));
    assert.match(prompt(work, d), /not of this project/);
  });
});

describe('Claude Code: the MCP servers it is given', () => {
  const names = (...list: string[]): string[] => Object.keys(mcpConfig(list.map((name) => ({ name, command: 'node', args: [], env: {} }))).mcpServers);
  it('their names can stand in the name of a tool, and the person still knows them', () => {
    assert.deepEqual(mcpConfig([{ name: 'kurultay', command: 'node', args: ['a.js'], env: { KEY: 'x' } }]), { mcpServers: { kurultay: { type: 'stdio', command: 'node', args: ['a.js'], env: { KEY: 'x' } } } });
    assert.deepEqual(names('İş takip', 'ığüşöç', 'a.b/c', 'a__b', '服务', 'x-1'), ['Is_takip', 'igusoc', 'a_b_c', 'a_b', 'server', 'x-1']);
  });
  it('two never become one, and none becomes Kurultay\'s own', () => {
    assert.deepEqual(names('a b', 'a_b', 'a.b', 'kurultay ', 'kurultay'), ['a_b', 'a_b_2', 'a_b_3', 'kurultay_2', 'kurultay']);
    assert.deepEqual(names('kurultay', '_kurultay_'), ['kurultay', 'kurultay_2']);
    assert.ok(names('x'.repeat(100))[0]!.length <= 40);
  });
});
