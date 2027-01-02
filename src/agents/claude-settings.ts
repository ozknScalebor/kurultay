/**
 * How Kurultay starts the Claude Code of this computer: on the local gateway, for a closed network, with a folder of its own
 * (CLAUDE_CONFIG_DIR: nothing of the person's own ~/.claude is read or written) and with what it may do by itself taken
 * away – the questions go to Kurultay (claude-acp.ts). Only what its makers documented is used: options, variables, settings.
 */
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { IMAGE_TOKENS } from '../llm/images.js';
import { tokensAtMost, truncateMiddle } from '../util/text.js';
import { ProjectRules, rulesText } from './claude-rules.js';
import type { GatewayModel, PermissionPolicy } from './specs.js';

export interface McpServer { name: string; command: string; args: string[]; env: Record<string, string> }

/** what Kurultay tells the bridge (specs.ts → claude-acp.ts), in the variable KURULTAY_CLAUDE */
export interface ClaudeWay {
  /** the program */
  bin: string;
  /** the agent's own folder */
  home: string;
  /** the gateway, without "/v1" */
  url: string;
  permissions: PermissionPolicy;
  /** nobody watches: the Jira work, a review */
  unattended: boolean;
  models: Array<Pick<GatewayModel, 'id' | 'context' | 'output' | 'name'>>;
  /** the person's settings for it (Settings › Agents › Agent Core), without those Kurultay decides */
  settings?: Record<string, unknown>;
  gitBash?: string;
  /** for its own terminal: a session of ACP brings its servers itself */
  mcpServers?: McpServer[];
  /** the servers that did not answer a moment ago (serverKey), until when they are left out where nobody watches */
  silent?: Record<string, number>;
}

/** … as they are kept between two runs, each of which has a bridge of its own */
const silent = new Map<string, number>();
const SILENT_MS = 600_000;
/** (a hash: the variables of a server may be keys) */
export const serverKey = (m: McpServer): string => createHash('sha256').update(JSON.stringify([m.command, m.args, m.env])).digest('hex').slice(0, 32);
/** the bridge says that one did not answer, or that it does (again) */
export function claudeNoticed(what: unknown): void {
  const { silent: gone, answers } = what as { silent?: unknown; answers?: unknown };
  if (typeof gone === 'string') silent.set(gone, Date.now() + SILENT_MS);
  if (typeof answers === 'string') silent.delete(answers);
}
export function silentServers(now = Date.now()): Record<string, number> {
  for (const [key, until] of silent) if (until <= now) silent.delete(key);
  return Object.fromEntries(silent);
}
export const CLAUDE_WAY = 'KURULTAY_CLAUDE';
/** the variable the run's key comes in: Claude Code gets it as its own, no file and no argument has it */
export const RUN_KEY = 'KURULTAY_RUN_KEY';

/** what Claude Code takes from the variables of the computer (the person's own use of it, or a company's): none of it counts here */
const ITS_OWN = /^(CLAUDE|ANTHROPIC|CCR|VERTEX|MCP)_|^CLAUDECODE$|^(API_TIMEOUT_MS|API_FORCE_IDLE_TIMEOUT|AWS_BEARER_TOKEN_BEDROCK|BASH_(DEFAULT_TIMEOUT_MS|MAX_TIMEOUT_MS|MAX_OUTPUT_LENGTH)|DISABLE_(AUTOUPDATER|AUTO_COMPACT|COMPACT|COST_WARNINGS|ERROR_REPORTING|GROWTHBOOK|INSTALLATION_CHECKS|INTERLEAVED_THINKING|PROMPT_CACHING\w*|TELEMETRY|UPDATES|\w+_COMMAND)|DO_NOT_TRACK|ENABLE_(BETA_TRACING_DETAILED|CLAUDEAI_MCP_SERVERS|PROMPT_CACHING\w*|TOOL_SEARCH)|BETA_TRACING_ENDPOINT|FORCE_(AUTOUPDATE_PLUGINS|PROMPT_CACHING_5M)|IS_DEMO|IS_SANDBOX|MAX_(MCP_OUTPUT_TOKENS|STRUCTURED_OUTPUT_RETRIES|THINKING_TOKENS)|SLASH_COMMAND_TOOL_CHAR_BUDGET|TASK_MAX_OUTPUT_LENGTH|USE_BUILTIN_RIPGREP)$/;
/** … and what Kurultay told the bridge itself */
const BRIDGE = new Set([CLAUDE_WAY, RUN_KEY, 'ELECTRON_RUN_AS_NODE']);
/** the variables of the computer it is started with */
export const ofTheComputer = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(env).filter(([k]) => !ITS_OWN.test(k) && !BRIDGE.has(k)));

/** the commands that end the conversation, as Claude Code has them, alone in their line ("/clear the cache" is the person's text) */
export const ENDS = /^\/(clear|reset|new)[^\S\n]*(?:\n|$)/;
/** … and what the person reads then */
export const ENDED = 'Context cleared. Previous messages are no longer in context.';

/** the files of a project it takes settings from, each from the moment it is written: an edit of one is asked wherever commands are */
export const SETS_CLAUDE = /(^|[\\/])(\.claude[\\/](settings[^\\/]*\.json$|(agents|commands|skills|hooks|plugins|output-styles)[\\/])|\.mcp\.json$)/i;

/** the folder Claude Code keeps everything of its own in */
export const configDir = (home: string): string => join(home, 'claude');
export const tempDir = (home: string): string => join(home, 'tmp');

const readOnly = (w: Pick<ClaudeWay, 'permissions'>): boolean => w.permissions === 'read-only';
/** nobody asks the person anything in it */
export const quiet = (w: Pick<ClaudeWay, 'permissions' | 'unattended'>): boolean => w.unattended || readOnly(w);

/**
 * The tools the model is given: a closed list, for a new version may bring others (one that sends files somewhere, one that
 * goes on in the background). Each goes to the model with every request, so a review gets the three it reads with.
 */
export function claudeTools(w: Pick<ClaudeWay, 'permissions' | 'unattended'>, platform = process.platform, gitBash?: string): string[] {
  const reads = ['Read', 'Glob', 'Grep'];
  if (readOnly(w)) return reads;
  return [
    // (on Windows its Bash is the one of Git; without it the commands go to PowerShell)
    ...(platform === 'win32' && !gitBash ? ['PowerShell'] : ['Bash']),
    ...reads, 'Edit', 'Write', 'NotebookEdit', 'Agent', 'TodoWrite',
    // (what the project itself defines: where nobody watches its settings are not read)
    ...(w.unattended ? [] : ['Skill', 'AskUserQuestion']),
    // a plan ends when the person approves it: not where nobody watches, nor where it is never to ask
    ...(w.unattended || w.permissions === 'auto' ? [] : ['EnterPlanMode', 'ExitPlanMode']),
  ];
}

/** … and, by name, those it has beside that list, whatever brings them: they reach the internet, or go on after the turn */
const OFF = [
  'WebFetch', 'WebSearch', 'Artifact', 'RemoteTrigger', 'PushNotification', 'SendUserFile', 'ShareOnboardingGuide', 'ReportFindings',
  'CronCreate', 'CronDelete', 'CronList', 'ScheduleWakeup', 'Monitor', 'Workflow', 'SendMessage', 'ListAgents', 'TaskStop', 'TaskOutput',
  'EnterWorktree', 'ExitWorktree', 'EndConversation', 'McpEvents', 'ReadNotifications', 'Agent(statusline-setup)', 'Agent(claude-code-guide)',
];

type Size = Pick<GatewayModel, 'context' | 'output'>;

/** what of a window a conversation may fill before it is shortened: the rest is for an answer (and the summary), and for what an estimate misses */
const working = (window: number, answer: number): number => Math.floor(window - Math.max(1024, Math.min(answer, window / 8)) - window / 16);

/**
 * The window it is told for a model's. It shortens its conversation at that window less the longest answer and 13,000
 * tokens – fixed numbers made for 200,000: of 32K it used less than it begins with, and shortened at every step. Told that
 * much more, it shortens where there is still room in the model's own window; Kurultay's gateway keeps each answer to the
 * room there is. (Measured with 16K to 200K.) And `beyond` more than that: see there.
 */
export const claudeWindow = (m: Size): number => working(m.context, m.output) + beyond(m) + m.output + 13_000;

/**
 * What its tools gave at once may come to more than there is room for: it shortened the conversation then before the model
 * had seen any of it, and the model asked for the same once more, without end (three files read at once, in 32K). So it
 * may go this much beyond: the gateway cuts what came at once to the room there is, and once the model has answered it
 * tells Claude Code of this much more than there is (toldTokens) – the conversation is shortened then, before the next step.
 */
const beyond = (m: Size): number => Math.floor(working(m.context, m.output) / 2);

/**
 * A message as it has room in a model's window beside what Claude Code says itself: shortened as far as it goes, one that
 * is longer only ends the turn ("compacted as far as it can go"). Its beginning and its end are what it is about.
 */
export function fitting(text: string, m: Size, review: boolean, pictures = 0): string {
  const room = Math.floor((working(m.context, m.output) - (review ? FIRST.review : FIRST.session)) * 0.8) - pictures * IMAGE_TOKENS;
  const { end } = tokensAtMost(text, Math.max(500, room));
  return end === text.length ? text : `[Kurultay] The message that follows is longer than the context window of the model has room for. Here it is as far as there was room for it; if what is missing may matter, say so at the end:\n\n${truncateMiddle(text, end)}`;
}

/** how long a conversation is, as Claude Code is told it … */
export const toldTokens = (m: Size, tokens: number): number => tokens + (tokens > working(m.context, m.output) ? beyond(m) : 0);
/** … and as it is, by what it was told */
export const realTokens = (m: Size, told: number): number => told - (told > working(m.context, m.output) + beyond(m) ? beyond(m) : 0);

/** what its first request takes, in tokens: its own words and its tools (a review has three) */
const FIRST = { session: 10_000, review: 3500 };

/**
 * … with the other sizes that follow the window: what one tool gives at once, about a fifth of it, as for the other
 * agents – and no more than a quarter of what is free, or the conversation would be shortened with every part or two of a file.
 */
export function windowEnv(m: Size, review = false): Record<string, string> {
  const free = working(m.context, m.output) - (review ? FIRST.review : FIRST.session);
  return {
    CLAUDE_CODE_MAX_CONTEXT_TOKENS: String(claudeWindow(m)),
    CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(m.output),
    CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS: String(Math.max(1000, Math.min(25_000, Math.floor(m.context / 5), Math.floor(free / 4)))),
    BASH_MAX_OUTPUT_LENGTH: String(Math.min(30_000, Math.floor(m.context * 0.6))),
    MAX_MCP_OUTPUT_TOKENS: String(Math.min(25_000, Math.floor(m.context / 5))),
  };
}

/** how long it waits for its MCP servers before its first request: Kurultay's own is there in a moment, on a slow computer later … */
const MCP_MS = 120_000;
/** … and the person's have this long: one that waits for a host that is not there would stop each conversation for two minutes */
export const THEIR_MCP_MS = 60_000;

const on = (...names: string[]): Record<string, string> => Object.fromEntries(names.map((n) => [n, '1']));
const off = (...names: string[]): Record<string, string> => Object.fromEntries(names.map((n) => [n, '0']));

/** the variables it is started with, beside those of the fence (the run's key comes with the start, and stands nowhere else) */
export function claudeEnv(w: ClaudeWay, m: ClaudeWay['models'][number]): Record<string, string> {
  const model = 'auto';
  return {
    CLAUDE_CONFIG_DIR: configDir(w.home),
    CLAUDE_CODE_TMPDIR: tempDir(w.home),
    // (profiles of its maker's other programs, with a login in them)
    ANTHROPIC_CONFIG_DIR: join(w.home, 'none'),
    ANTHROPIC_BASE_URL: w.url,
    // one model for everything, also for a sub-agent and for what it would give to a smaller one: the gateway picks it
    ANTHROPIC_MODEL: model,
    ...Object.fromEntries(['HAIKU', 'SONNET', 'OPUS', 'FABLE'].map((x) => [`ANTHROPIC_DEFAULT_${x}_MODEL`, model])),
    ANTHROPIC_SMALL_FAST_MODEL: model,
    CLAUDE_CODE_SUBAGENT_MODEL: model,
    ...on('CLAUDE_CODE_SUBAGENT_MODEL_FORCE', 'CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST', 'CLAUDE_CODE_GATEWAY_HINT_HEADERS'),
    ...windowEnv(m, readOnly(w)),
    // which of the gateway's models it is, and with it the window it was told. (Switched as its own model it would try the
    // new one with a request beside the work, "Hi", and write the change into the conversation)
    CLAUDE_CODE_EXTRA_BODY: JSON.stringify({ model: m.id }),
    // a closed network: it asks for nothing outside (the fence would refuse it, and some of it waits for an answer)
    ...on(
      'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'DISABLE_TELEMETRY', 'DISABLE_ERROR_REPORTING', 'DO_NOT_TRACK', 'DISABLE_GROWTHBOOK', 'CLAUDE_CODE_DISABLE_FEATURE_FLAGS',
      'DISABLE_AUTOUPDATER', 'DISABLE_UPDATES', 'DISABLE_INSTALLATION_CHECKS', 'DISABLE_FEEDBACK_COMMAND', 'CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY',
      'CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL', 'CLAUDE_CODE_DISABLE_POLICY_SKILLS', 'CLAUDE_CODE_DISABLE_ARTIFACT', 'CLAUDE_CODE_DISABLE_WEB_FETCH',
      'CLAUDE_CODE_DISABLE_ADVISOR_TOOL', 'CLAUDE_CODE_DISABLE_FAST_MODE', 'CLAUDE_CODE_DISABLE_SHIP', 'CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL',
    ),
    ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
    CLAUDE_CODE_AUTO_CONNECT_IDE: 'false',
    ...off('CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY', 'CLAUDE_CODE_ENABLE_CFC'),
    // what only its maker's own models know in a request
    ...on('CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS', 'DISABLE_PROMPT_CACHING', 'CLAUDE_CODE_DISABLE_REPLAYED_THINKING_PROBE', 'CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK', 'CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK'),
    ...off('CLAUDE_CODE_ATTRIBUTION_HEADER'),
    ENABLE_TOOL_SEARCH: 'false',
    // no request to the model beside the work, and nothing that goes on after the turn (a local model is kept busy by each)
    ...on('CLAUDE_CODE_DISABLE_AUTO_MEMORY', 'CLAUDE_CODE_DISABLE_BACKGROUND_TASKS', 'CLAUDE_CODE_DISABLE_CRON', 'CLAUDE_CODE_DISABLE_WORKFLOWS', 'CLAUDE_CODE_DISABLE_TERMINAL_TITLE', 'CLAUDE_CODE_DISABLE_AGENT_VIEW', 'CLAUDE_CODE_DISABLE_AGENT_PROGRESS_SUMMARIES'),
    CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: 'false',
    ...off('CLAUDE_CODE_ENABLE_AWAY_SUMMARY', 'CLAUDE_CODE_FORK_SUBAGENT', 'CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS', 'CLAUDE_CODE_GOAL_CHECKIN_MINUTES'),
    // the gateway decides when a model is late, and goes on with the next one: its own limits gave up first (after five
    // minutes without a word) and asked the same silent model again
    ...off('API_TIMEOUT_MS', 'API_FORCE_IDLE_TIMEOUT', 'CLAUDE_ENABLE_STREAM_WATCHDOG', 'CLAUDE_ENABLE_BYTE_WATCHDOG', 'CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT', 'CLAUDE_CODE_NONSTREAMING_TIMEOUT_RETRIES'),
    CLAUDE_ASYNC_AGENT_STALL_TIMEOUT_MS: '2147483647',
    ...on('CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK'),
    // (asked again as long as the other two agents do: a server that is started anew, or loads its model, is away for minutes)
    CLAUDE_CODE_MAX_RETRIES: '10',
    // Kurultay's tools are there before the first request (a server of the person's may take its time)
    ...off('MCP_CONNECTION_NONBLOCKING'),
    MCP_CONNECT_TIMEOUT_MS: String(THEIR_MCP_MS),
    MCP_TIMEOUT: String(MCP_MS),
    // … and looking through a big project on a slow disk longer than twenty seconds
    CLAUDE_CODE_GLOB_TIMEOUT_SECONDS: '180',
    // a build takes longer than its ten minutes (Kurultay ends one that hangs, driver.ts)
    BASH_MAX_TIMEOUT_MS: '7200000',
    // every command begins in the project's folder: where it runs is what Kurultay judges it by
    ...on('CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR'),
    // Kurultay records what it changes, names its commits, tells it the state of git, its rules and its skills
    ...on('CLAUDE_CODE_DISABLE_FILE_CHECKPOINTING', 'CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS', 'CLAUDE_CODE_DISABLE_BUNDLED_SKILLS'),
    // "@name" in a text (an issue's) is that text, not a file to send with it
    ...on('CLAUDE_CODE_DISABLE_FILE_MENTIONS'),
    // one list of what is to do, as the other agents have it
    ...off('CLAUDE_CODE_ENABLE_TASKS'),
    GIT_OPTIONAL_LOCKS: '0',
    ...(w.gitBash ? { CLAUDE_CODE_GIT_BASH_PATH: w.gitBash } : {}),
  };
}

/** where nobody watches, and in a review, nothing of the project's own settings is read: they start programs and allow things */
export const settingSources = (w: Pick<ClaudeWay, 'permissions' | 'unattended'>): string => (quiet(w) ? '' : 'project,local');

/**
 * Its settings file (`--settings`): above the person's and the project's (only what a company sets for the computer stands
 * above it). The variables stand in it, too: those of a project's settings would take their place otherwise, and name
 * another server.
 */
export function claudeSettings(w: ClaudeWay, env: Record<string, string>): Record<string, unknown> {
  // (a skill for changes to its own interface, which nobody sees here: it is not among those that can be turned off together)
  const skillOverrides = { 'plugin-authoring': 'off', ...(w.settings?.skillOverrides as Record<string, string> | undefined) };
  return { ...w.settings, skillOverrides, ...LOCKED, permissions: { disableBypassPermissionsMode: 'disable' }, env };
}

const LOCKED: Record<string, unknown> = {
  // (Kurultay's own hook stands among them)
  disableAllHooks: false,
  includeCoAuthoredBy: false,
  attribution: { commit: '', pr: '' },
  includeGitInstructions: false,
  // a conversation stays as long as Kurultay has it: it would delete it after 30 days
  cleanupPeriodDays: 36_500,
  idleCompaction: false,
  precomputeCompactionEnabled: false,
  autoMemoryEnabled: false,
  crossSessionInbound: 'refuse',
  enableAllProjectMcpServers: false,
  disableAutoMode: 'disable',
  disableSkillShellExecution: true,
  disableClaudeAiConnectors: true,
  disableRemoteControl: true,
  // (it put a program for its links into the person's desktop)
  disableDeepLinkRegistration: 'disable',
  disableWorkflows: true,
  workflowKeywordTriggerEnabled: false,
  skipWebFetchPreflight: true,
};

/**
 * The names its MCP servers have there, one its tools can have ("mcp__<server>__<tool>"): of every letter that is none of
 * ASCII it makes a "_" by itself, and the person could not read which server a step is of.
 */
export function mcpNames(servers: Array<{ name: string }>): string[] {
  const out = new Set<string>();
  for (const { name } of servers) {
    const plain = name.replaceAll('ı', 'i').normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^a-zA-Z0-9-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'server';
    let free = name === 'kurultay' ? name : plain;
    for (let i = 2; out.has(free) || (free === 'kurultay' && name !== free); i++) free = `${plain}_${i}`;
    out.add(free);
  }
  return [...out];
}
/** … and the servers as it reads them (`--mcp-config`) */
export function mcpConfig(servers: McpServer[]): { mcpServers: Record<string, unknown> } {
  const names = mcpNames(servers);
  return { mcpServers: Object.fromEntries(servers.map(({ name: _, ...m }, i) => [names[i], { type: 'stdio', ...m }])) };
}

/** it tells every model that it is one of its maker's: a local one said so to the person, who would think their code goes there */
const WHO = `# The model
The model that answers here is one the person has set up in Kurultay. What is said above about which model you are, or who made it, does not hold. Asked about it, say that it is the model chosen in Kurultay, and do not guess.
`;

/** the project's rules, where it does not read the project's files itself */
export const rulesOf = (w: Pick<ClaudeWay, 'permissions' | 'unattended' | 'settings'>, cwd: string): ProjectRules | undefined => (quiet(w) ? new ProjectRules(cwd, w.settings) : undefined);

/** What is added to its system prompt, and stays when the conversation is shortened: who it is not, and those rules, as far as they hold for every file. */
export function addedPrompt(rules?: ProjectRules): string {
  const all = rules?.atStart() ?? [];
  return [WHO, ...(all.length ? [`# Rules of this project\n\n${rulesText(all)}\n`] : [])].join('\n');
}

/** what it reads at the start, written for it */
interface Files { settings: string; mcp: string; prompt: string }
/** the options of every start: Kurultay's settings, servers and tools, and nobody else's */
const options = (w: ClaudeWay, files: Files): string[] => [
  '--model', 'auto',
  '--setting-sources', settingSources(w),
  '--settings', files.settings,
  '--strict-mcp-config', '--mcp-config', files.mcp,
  '--tools', claudeTools(w, process.platform, w.gitBash).join(','),
  '--disallowedTools', OFF.join(','),
  // (kept as it was at the first request otherwise: rules changed since then did not count in a conversation that goes on)
  '--append-system-prompt-file', files.prompt, '--system-prompt-snapshot', 'off',
];

/** … of its own terminal interface */
export const terminalArgs = (w: ClaudeWay, files: Files, id: string): string[] => [...options(w, files), '--session-id', id];

/** … where Kurultay speaks with it */
export function claudeArgs(w: ClaudeWay, files: Files, session: { id: string; resume: boolean }): string[] {
  return [
    '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--replay-user-messages',
    '--permission-prompt-tool', 'stdio', '--permission-mode', 'default',
    ...options(w, files),
    session.resume ? '--resume' : '--session-id', session.id,
  ];
}
