/**
 * The ready-made agents (two come in the package, one is the person's own): how each is started over ACP, pointed at the Kurultay
 * gateway and kept offline. Everything an agent writes (settings, sessions, caches) lives under
 * its own folder in ~/.kurultay/agents/<id>; nothing is written into the project.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { claudeAsked, claudeHere, claudeProgram, claudeWhy, gitBash } from './claude-find.js';
import { CLAUDE_WAY, claudeNoticed, ENDED, ENDS, SETS_CLAUDE, silentServers, type ClaudeWay } from './claude-settings.js';
import { claudeForget } from './claude-store.js';
import { partOf } from './long-read.js';
import { atHome, OPENCODE_CAPABILITIES } from './opencode-acp.js';
import { opencodePlugin, opencodeSettings, outputs, SETS_OPENCODE, withoutRules } from './opencode-settings.js';
import { opencodeFolders, opencodeForget, opencodeMissed, opencodeReady, opencodeTerminals } from './opencode-store.js';
import { asQwenReads } from './places.js';
import { qwenOutputs, qwenPrograms, removeFiles } from './records.js';

export type AgentId = 'opencode' | 'qwen' | 'claude';
export const AGENT_IDS: AgentId[] = ['opencode', 'qwen', 'claude'];
export const DEFAULT_AGENT: AgentId = 'opencode';

/**
 * who decides on agent actions: ask before commands (edits in the folder are fine), ask before
 * everything, never ask, or read only (a review: no edits and no commands, nothing asked)
 */
export type PermissionPolicy = 'ask-commands' | 'ask-all' | 'auto' | 'read-only';

/** a model the gateway serves to agents (`auto` = the router's pick, `fast` = the fastest model, or a pinned model id) */
export interface GatewayModel { id: string; name?: string; context: number; output: number; tools: boolean }

export interface LaunchContext {
  /** where the agent's binaries are installed (vendor/agents/<id> or the app's resources) */
  installDir: string;
  /** the agent's own folder for settings, sessions and caches */
  home: string;
  /** OpenAI-compatible gateway, e.g. http://127.0.0.1:41234/v1 */
  baseUrl: string;
  /** the per-run local key for the gateway (never the real API key) */
  apiKey: string;
  models: GatewayModel[];
  /** environment for the network fence (proxy variables) */
  fenceEnv: Record<string, string>;
  permissions: PermissionPolicy;
  /** a Node.js runtime for agents shipped as Node packages (the app passes Electron + ELECTRON_RUN_AS_NODE) */
  node?: { command: string; env?: Record<string, string> };
  /** the agent's own settings from Settings → Agent Core (merged under the locked ones) */
  settings?: Record<string, unknown>;
  /** extra MCP servers the agent can only take from its settings file (agents that ignore ACP mcpServers) */
  mcpServers?: Array<{ name: string; command: string; args: string[]; env: Record<string, string> }>;
  /** Windows: Git Bash for agents whose shell tool needs bash */
  gitBash?: string;
  /** nobody watches the run (the Jira work, a review): the agent's own tools that ask the user are taken away */
  unattended?: boolean;
  /** it runs in its own terminal interface (kurultay tui), where the person sees what it does after a turn */
  ownScreen?: boolean;
  /** the folder it works in */
  cwd?: string;
  /** the file in which Kurultay's part in the agent says that it is there, with the id of its process (AgentSpec.part) */
  mark?: string;
}

export interface AgentLaunch { command: string; args: string[]; env: Record<string, string> }

export interface AgentSpec {
  id: AgentId;
  title: string;
  version: string;
  /** binary (or script, for Node agents) relative to the install dir for this platform */
  bin(platform?: string): string;
  /** it is not in the package: where the one of this computer is (none: the person has not installed it), and what they read then */
  program?(): string | undefined;
  missing?: () => string;
  /** … and the program itself is asked whether it starts and which version it is (once; `again`: also when it just did not): `program` and `missing` go by that then */
  asked?(again?: boolean): Promise<void>;
  /** write the agent's settings into ctx.home and return how to start it in ACP mode */
  prepare(ctx: LaunchContext): AgentLaunch;
  /** the ACP config option value that selects a gateway model (e.g. `kurultay/fast`) */
  modelValue(id: string): string;
  /** the agent takes MCP servers from session/new (false: Kurultay writes them into its settings) */
  acpMcp: boolean;
  /**
   * the agent's own settings Kurultay decides (a key, or a key with everything under it): shown
   * locked in Settings › Agents › Agent Core with the reason, and never taken from the user
   */
  locked?: Array<{ key: string; why: string }>;
  /** what the agent left running on its own when it closes (a background process outside its tree): stopped */
  stopHelpers?(home: string): void;
  /** the options that open the agent's own terminal interface instead of its ACP mode (kurultay tui) */
  interactive?(args: string[]): string[];
  /** what Kurultay tells it at the start that it can do (ACP clientCapabilities) */
  capabilities?: Record<string, unknown>;
  /** it takes the question tool away from its sub-agents: they ask with Kurultay's (AgentRuntime.askPersonTool) */
  askPersonTool?: boolean;
  /** do its commands run in a bash on Windows, too (with the Unix tools beside it)? As it chooses its shell itself, from its settings and from what Kurultay was started in */
  unixShell?(settings?: Record<string, unknown>): boolean;
  /** its records have no picture of a message in them: started again, it knows only that there was one */
  losesPictures?: boolean;
  /** what Kurultay's own program for it says beside the work (`_meta.kurultayNotice`), where the next run has to know it */
  noticed?(what: unknown): void;
  /** a part of Kurultay runs in it: it says in the file `LaunchContext.mark` that it is there */
  part?: boolean;
  /** the programs that run the commands of the agents in this home, by their ids: each ends a moment after its agent, and is in the folder until then */
  terminals?(home: string): number[];
  /** the files of a project it takes settings from while it works: an edit of one is asked wherever commands are */
  sets?: RegExp;
  /**
   * Its records are ready before anything of it starts in its folder: once for each version (it may take over those of an
   * earlier one). What it says of earlier conversations it could not take over – they are kept then.
   */
  ready?(o: { home: string; installDir: string; say?: (text: string) => void }): Promise<{ left?: string }>;
  /** a conversation went on in an earlier version of the agent after this one took it over: this one would go on without what was said there */
  behind?(o: { home: string; id: string }): Promise<boolean>;
  /**
   * The command of the agent that ends its conversation ("/clear"): what follows is kept under an id it does not tell, so
   * Kurultay opens a new one. `command`: a message that is one; `name`: the name it has in the agent's list of commands;
   * `said`: its answer, when it did so – it does not while something runs in the background, and a command of the
   * project with that name runs instead of it (see `endedTalk`).
   */
  anew?: { command: RegExp; name: string; said: RegExp };
  /** the folders outside the project it reads by itself: what it keeps of long outputs and tells the model of, its skills, folders the person added in its settings. Nobody is asked about a reading there */
  reads?(o: { home: string; installDir: string; project: string; settings?: Record<string, unknown> }): string[];
  /** the arguments with which its command tool is told the folder to run in, the first one named counts (any other it leaves out, and runs in the project) */
  folder: string[];
  /** does it tell the shell of this command that folder by the name the step gave it? Then "cd .." goes up by the words of that name, also behind a link */
  tellsFolder?(tool: string | undefined, input: Record<string, unknown>): boolean;
  /** a path as it takes it from the model, where that is not the path as it was written */
  path?(written: string): string;
  /** delete a conversation from the agent's own records (its messages, and the files that were in them) */
  forget?(o: { home: string; installDir: string; id: string }): Promise<void>;
}

/** Is this message a command that ends the agent's conversation – or one of the project with that name? */
export const mayEndTalk = (spec: AgentSpec, message: string): boolean => !!spec.anew?.command.test(message);

/** Did this message end the agent's conversation? Known by its answer: the files of a project's commands come and go while the agent runs, and it goes by its own rules for them */
export const endedTalk = (spec: AgentSpec, message: string, answer: string): boolean => mayEndTalk(spec, message) && spec.anew!.said.test(answer);

/**
 * "/clear" with more behind it, in other lines: to the agent all of it is the command, and what was to be done then was lost.
 * The command, and what is the message after it. (Words in its own line stay with it when nothing follows: "/new let us begin".)
 */
export function behindCommand(message: string): { command: string; rest: string } | undefined {
  const [, command, rest] = /^(\/\S+)([^\n]*\n[\s\S]*\S)/.exec(message) ?? [];
  return command && rest ? { command, rest: rest.trim() } : undefined;
}

/** where an agent's hook asks Kurultay's gateway about a sub-agent it is about to start, an edit or a command */
export const SUB_AGENT_HOOK = '/kurultay/sub-agent';
/** the variable Qwen Code finds the gateway's key in: a project's own .env often has an OPENAI_API_KEY, which it takes instead */
const RUN_KEY = 'KURULTAY_RUN_KEY';

/** why a setting of an agent is not the user's to change */
export const WHY = {
  gateway: 'Kurultay connects the agent to its own local gateway: the models, their addresses and keys come from Settings › Models.',
  offline: 'Closed network: this would reach the internet, and the code must not leave this computer.',
  telemetry: 'No telemetry: nothing about the work is sent anywhere.',
  update: 'The agent comes with Kurultay at a fixed version: it does not update itself.',
  permissions: 'Kurultay decides what the agent asks before it acts (Settings › Agents › Ask before; the Jira work never asks, a review only reads).',
  mcp: 'Kurultay gives the agent its MCP servers: its own and those of Settings › Agents › MCP servers.',
  acp: 'Kurultay runs the agent over ACP, in its own folder: this is part of how it is started.',
  side: 'Requests to the model beside the work (suggestions of what to write next, notes for its memory): on a local model they keep the model the work waits for busy.',
  terminal: 'On Windows the agent runs its commands without a terminal of its own: with one, it ended other programs now and then once a command was done.',
  turn: 'What a sub-agent does belongs to the turn that started it: in the background the turn would end before its work does.',
  later: 'A turn is over when it ends: nobody follows what the agent would do later by itself, and a question it asks then is never answered.',
  artifacts: 'Kurultay shows what a turn changed itself: the agent would enter every file it writes in a list nobody sees, a step of the work for each.',
  git: 'The commits of a work are the person\'s: Kurultay tells the agent how they are named, and nothing is added to them.',
  records: 'Kurultay keeps and deletes the conversations itself: a session of last month goes on.',
  changes: 'Kurultay records what the agent changes itself (View diff, Discard): the agent\'s own record of the folder before every step only made each step slower.',
} as const;

/** is the setting key locked for this agent (the key itself or one under a locked key)? */
export function lockOf(spec: Pick<AgentSpec, 'locked'>, key: string): string | undefined {
  return spec.locked?.find((l) => key === l.key || key.startsWith(`${l.key}.`) || l.key.startsWith(`${key}.`))?.why;
}

/**
 * The user's Agent Core settings as an agent takes them: keys written with dots ("compaction.auto")
 * become nested objects, and what Kurultay locks is left out.
 */
export function userSettings(spec: Pick<AgentSpec, 'locked'>, settings: Record<string, unknown> | undefined, nest = true): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(settings ?? {})) {
    if (v === undefined || lockOf(spec, k)) continue;
    if (!nest || !k.includes('.')) {
      out[k] = v && typeof v === 'object' && !Array.isArray(v) && nest ? merge((out[k] as Record<string, unknown>) ?? {}, v as Record<string, unknown>) : v;
      continue;
    }
    const keys = k.split('.');
    let cur = out;
    for (const part of keys.slice(0, -1)) cur = (cur[part] = cur[part] && typeof cur[part] === 'object' && !Array.isArray(cur[part]) ? cur[part] : {}) as Record<string, unknown>;
    cur[keys[keys.length - 1]] = v;
  }
  return out;
}

interface LockEntry { title: string; version: string; npm?: Record<string, { bin: string }>; download?: Record<string, { bin: string }>; npmLock?: { dir: string; script: string; licenses?: string[]; platforms: Record<string, { bin: string }> }; node?: boolean; extras?: Array<{ name: string; download: Record<string, { bin: string }> }> }
let lockCache: Record<string, LockEntry> | undefined;
/** agents.lock.json (shipped next to package.json) */
export function agentLock(): Record<string, LockEntry> {
  if (!lockCache) {
    const here = dirname(fileURLToPath(import.meta.url));
    const candidates = [join(here, '..', '..', '..', 'agents.lock.json'), join(here, '..', '..', 'agents.lock.json')];
    const file = candidates.find((f) => existsSync(f));
    if (!file) throw new Error('agents.lock.json is missing');
    lockCache = (JSON.parse(readFileSync(file, 'utf8')) as { agents: Record<string, LockEntry> }).agents;
  }
  return lockCache;
}

const platformKey = (p = `${process.platform}-${process.arch}`): string => p;
function lockBin(id: AgentId, platform?: string): string {
  const e = agentLock()[id];
  const art = (e.npm ?? e.download ?? e.npmLock?.platforms)?.[platformKey(platform)];
  if (!art) throw new Error(`${e.title} is not available for ${platformKey(platform)}`);
  return art.bin;
}

/** folders of the helper programs shipped with an agent (put first on its PATH) */
export function extraBinDirs(id: AgentId, installDir: string, platform?: string): string[] {
  return (agentLock()[id].extras ?? []).map((x) => x.download[platformKey(platform)]?.bin).filter((b): b is string => !!b).map((b) => dirname(join(installDir, b)));
}

/** PATH with the given folders first (the right spelling of the variable on Windows) */
export function pathWith(dirs: string[], env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  if (!dirs.length) return {};
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  const sep = process.platform === 'win32' ? ';' : ':';
  return { [key]: [...dirs, env[key] ?? ''].filter(Boolean).join(sep) };
}

function ensure(dir: string): string {
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** deep merge of plain objects: b wins, arrays are replaced */
export function merge(a: Record<string, unknown>, b: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...a };
  for (const [k, v] of Object.entries(b)) {
    const cur = out[k];
    if (v && typeof v === 'object' && !Array.isArray(v) && cur && typeof cur === 'object' && !Array.isArray(cur)) out[k] = merge(cur as Record<string, unknown>, v as Record<string, unknown>);
    else out[k] = v;
  }
  return out;
}

const autoOf = (ctx: LaunchContext): GatewayModel => ctx.models.find((m) => m.id === 'auto') ?? ctx.models[0];

function nodeLaunch(ctx: LaunchContext, script: string, args: string[], env: Record<string, string>): AgentLaunch {
  const node = ctx.node ?? { command: process.execPath };
  return { command: node.command, args: [script, ...args], env: { ...env, ...(node.env ?? {}) } };
}

/** the settings OpenCode 2 has (and those of OpenCode 1, which it still reads) that Kurultay decides */
const lockedIn = (why: string, keys: string[]): Array<{ key: string; why: string }> => keys.map((key) => ({ key, why }));

export const opencode: AgentSpec = {
  id: 'opencode',
  title: 'OpenCode',
  get version() { return agentLock().opencode.version; },
  bin: (p) => lockBin('opencode', p),
  acpMcp: true,
  modelValue: (id) => `kurultay/${id}`,
  // (alone: without it OpenCode starts a server for all of its windows, which stays when Kurultay is closed)
  interactive: (args) => [...args.filter((a) => a !== 'acp'), '--standalone'],
  capabilities: OPENCODE_CAPABILITIES,
  part: true,
  sets: SETS_OPENCODE,
  // (asked about all the same where the folder of a person is a repository: agents/opencode/server.js)
  reads: ({ home }) => outputs(home),
  folder: ['workdir', 'cwd'],
  // (the shell of its settings, or the one of $SHELL; with neither it takes PowerShell)
  unixShell: (settings) => /(^|[\\/])(ba|da|k|z)?sh(\.exe)?$/i.test(String(settings?.shell || process.env.SHELL || '').trim()),
  locked: [
    ...lockedIn(WHY.gateway, ['providers', 'provider', 'enabled_providers', 'disabled_providers', 'model', 'small_model', 'default_agent']),
    ...lockedIn(WHY.update, ['update', 'autoupdate']),
    ...lockedIn(WHY.offline, ['share', 'autoshare', 'enterprise', 'websearch', 'identities', 'references', 'reference', 'plugins', 'plugin', 'skills.urls', 'experimental']),
    ...lockedIn(WHY.permissions, ['permissions', 'permission', 'policies', 'tools']),
    ...lockedIn(WHY.mcp, ['mcp']),
    ...lockedIn(WHY.acp, ['server']),
    ...lockedIn(WHY.changes, ['snapshots', 'snapshot', 'worktree']),
    ...lockedIn(WHY.side, ['warming', 'compaction.background']),
    ...lockedIn(WHY.later, ['automations']),
  ],
  prepare(ctx) {
    ensure(ctx.home);
    const { file: settings, env: said } = opencodeSettings({
      home: ctx.home, baseUrl: ctx.baseUrl, apiKey: ctx.apiKey, models: ctx.models, auto: autoOf(ctx), permissions: ctx.permissions, unattended: !!ctx.unattended, cwd: ctx.cwd ?? process.cwd(),
    }, withoutRules(userSettings(opencode, ctx.settings)), opencodePlugin(ctx.home));
    // (a file for each way it runs, as for Qwen Code: it is read again when it changes, also in a turn)
    const file = join(ctx.home, `opencode-${ctx.unattended ? 'unattended-' : ''}${ctx.permissions}.json`);
    writeFileSync(file, JSON.stringify(settings, null, 2));
    return {
      command: join(ctx.installDir, opencode.bin()),
      args: ['acp'],
      env: {
        ...opencodeFolders(ctx.home),
        ...ctx.fenceEnv,
        ...pathWith(extraBinDirs('opencode', ctx.installDir)),
        OPENCODE_CONFIG: file,
        ...said,
        ...(ctx.mark ? { KURULTAY_MARK: ctx.mark } : {}),
        ...(ctx.gitBash ? { OPENCODE_GIT_BASH_PATH: ctx.gitBash } : {}),
      },
    };
  },
  ready: ({ home, installDir, say }) => opencodeReady({ home, bin: join(installDir, opencode.bin()), version: opencode.version, ...(say ? { say } : {}) }),
  behind: ({ home, id }) => opencodeMissed(home, id),
  terminals: opencodeTerminals,
  forget: ({ home, installDir, id }) => opencodeForget({ home, bin: join(installDir, opencode.bin()), version: opencode.version }, id),
};

/** Qwen Code's own time limits, off: Kurultay's gateway decides when a model is late (120 s for an answer to begin, 240 s between two pieces, 30 min in all) */
const NO_LIMITS = { timeout: 0, streamIdleTimeoutMs: 0, streamMaxLifetimeMs: 0 };

/**
 * The tools of Qwen Code a review has no use for: it reads and answers, alone, and every change and command would be
 * refused. In a review each tool goes to the model with every request (tool_search is off there): with all of them the
 * first request was 23,000 tokens, more than a window of 16K or 24K holds, before a line of the change was read. What
 * is left reads, searches and looks at pictures; the tools of MCP servers are never among these. (Its skills go with
 * `skill`: Kurultay gives a review its rules in full.) A new version of the agent may bring others: test/agents says so.
 */
const NOT_IN_A_REVIEW = [
  'edit', 'write_file', 'notebook_edit', 'run_shell_command', 'monitor',
  'agent', 'list_agents', 'send_message', 'task_stop', 'workflow', 'skill', 'exit_plan_mode',
  'cron_create', 'cron_list', 'cron_delete', 'loop_wakeup', 'get_goal', 'update_goal',
  'web_fetch', 'report_findings', 'record_artifact', 'get_context_remaining', 'prune_tool_result',
  // (off unless a setting of the person's turns them on)
  'mcp_events', 'subscribe_mcp_event', 'video_gen', 'list_sub_sessions', 'wait_sub_sessions',
];
/** … and never the sub-agents that are other programs on this computer: the agent names them to the model first of all (since 0.31) */
const OTHER_PROGRAMS = ['Agent(claude-code)', 'Agent(codex)'];
/**
 * … and none that makes a work tree: in the project's own folder (.qwen/worktrees), with a branch of its own and nobody
 * asked. What is written there Kurultay does not see – no change shown, nothing to commit, and a Jira work was done
 * beside its merge request. (A sub-agent asks for one with a word of its call: the gateway takes it out, subAgentHook)
 */
const WORK_TREES = ['enter_worktree', 'exit_worktree'];
/** … and the ones that wait for the person or for something that comes later: not where nobody watches */
const NOBODY_THERE = ['AskUserQuestionTool', 'ask_user_question', 'ask_user_question_async', 'wait_for_user_input', 'subscribe_mcp_event'];

/**
 * The window Qwen Code is told for a model's. It shortens its conversation at 85% of a window – but from 33,000 tokens on
 * at the window less 33,000 (20,000 for the summary it writes then, 13,000 to spare), when that is less: of 40K it used
 * 8,000 tokens, less than an agent begins with. It shortened at every step and forgot what it was asked, or gave up; of
 * 32K it uses 28,000. Told 20,000 more, it shortens at the window less 13,000, which hold its summary as well: Kurultay's
 * gateway keeps every answer to the room there is. (Measured with 40K, 48K, 56K and 64K; above that its rule is fine.)
 */
export function qwenWindow(window: number): number {
  if (window <= 33_000 || window > 66_000) return window;
  // (up to 41,000 a window of 33,000 leaves it more)
  return window < 41_000 ? 33_000 : window + 20_000;
}

export const qwen: AgentSpec = {
  id: 'qwen',
  title: 'Qwen Code',
  get version() { return agentLock().qwen.version; },
  bin: (p) => lockBin('qwen', p),
  acpMcp: true,
  modelValue: (id) => id,
  interactive: (args) => args.filter((a) => a !== '--acp'),
  askPersonTool: true,
  // (as it takes them over ACP: small letters, nothing before the slash, words behind them change nothing)
  anew: { command: /^\/(clear|reset|new)(\s|$)/, name: 'clear', said: /^Context cleared\. Previous messages are no longer in context\.$/m },
  // (Storage.getProjectTempDir, getUserSkillsDirs, … of its own: a sub-agent's reading outside the project comes to Kurultay, see subAgentHook)
  reads({ home, installDir, project, settings }) {
    const own = userSettings(qwen, settings) as { context?: { includeDirectories?: unknown }; advanced?: { runtimeOutputDir?: unknown } };
    const at = (d: unknown): string[] => (typeof d === 'string' && d.trim() ? [resolve(project, atHome(d.replace(/^%userprofile%/i, '~')))] : []);
    const added = own.context?.includeDirectories;
    return [
      ...[join(home, 'qwen'), ...at(own.advanced?.runtimeOutputDir)].flatMap((dir) => [...['tmp', 'skills', 'extensions', 'workflows', 'plans'].map((d) => join(dir, d)), ...foldersIn(join(dir, 'projects')).flatMap((p) => [join(p, 'subagents'), join(p, 'workflows')])]),
      join(homedir(), '.agents', 'skills'),
      // (the skills it comes with: each says that its files are read there)
      join(installDir, dirname(qwen.bin()), 'bundled'),
      ...(Array.isArray(added) ? added.flatMap(at) : []),
    ];
  },
  folder: ['directory'],
  // (only the shell in its terminal: what runs in the background, or for `monitor`, stands in the folder itself)
  tellsFolder: (tool, input) => tool === 'run_shell_command' && /^false$/i.test(String(input.is_background ?? false)),
  path: asQwenReads,
  // (started from a Git Bash it runs its commands in that, else in cmd.exe or PowerShell)
  unixShell: () => /^(MINGW|MSYS)/.test(process.env.MSYSTEM ?? '') || /msys|cygwin/.test(process.env.TERM ?? ''),
  // (its questions with their options, not as text)
  capabilities: { _meta: { 'qwen.structuredQuestions': true } },
  locked: [
    ...['security.auth', 'model.name', 'model.baseUrl', 'model.generationConfig', 'modelProviders', 'providerProtocol', 'batch.authType', 'batch.baseUrl', 'env'].map((key) => ({ key, why: WHY.gateway })),
    ...['privacy', 'telemetry'].map((key) => ({ key, why: WHY.telemetry })),
    { key: 'general.enableAutoUpdate', why: WHY.update },
    ...['proxy', 'tools.webSearch', 'channels', 'serve', 'artifact', 'omni.delivery', 'experimental.liveVoice', 'experimental.swarm', 'experimental.swarmKvCacheWarming', 'experimental.swarmDreamConsolidation', 'security.allowedHttpHookUrls', 'videoModel', 'managed', 'autofixPr'].map((key) => ({ key, why: WHY.offline })),
    ...['tools.approvalMode', 'permissions'].map((key) => ({ key, why: WHY.permissions })),
    ...['mcpServers', 'mcp'].map((key) => ({ key, why: WHY.mcp })),
    ...['ui.enableFollowupSuggestions', 'memory.enableManagedAutoMemory', 'memory.enableManagedAutoDream'].map((key) => ({ key, why: WHY.side })),
    ...['agents.defaultBackground', 'disableAllHooks'].map((key) => ({ key, why: WHY.turn })),
    ...['experimental.mcpEvents', 'experimental.cron'].map((key) => ({ key, why: WHY.later })),
    { key: 'experimental.artifact', why: WHY.artifacts },
    ...(process.platform === 'win32' ? [{ key: 'tools.shell.enableInteractiveShell', why: WHY.terminal }] : []),
  ],
  prepare(ctx) {
    const qhome = ensure(join(ctx.home, 'qwen'));
    // read only: every edit and command is asked, and Kurultay refuses them (its plan mode would refuse the MCP tools too).
    // Before commands: every edit is asked too, and Kurultay allows the ones in the project by itself – Qwen Code's own
    // auto-edit also wrote outside the project without asking
    // also "never ask" goes through Kurultay, never yolo, which asks nothing: where somebody watches, Kurultay allows
    // all of it, and a sub-agent's question to the person comes the same way; where nobody does (the Jira work), it
    // refuses what reaches outside the work folder – in yolo that guard never saw a command
    const approval = 'default';
    const allows = ctx.permissions === 'auto' && !ctx.unattended;
    // plan mode ends when the person approves the plan: not where nobody watches, nor where the agent is never to ask
    // (it is told to plan by itself before a larger change, since 0.31)
    const denied = [...OTHER_PROGRAMS, ...(ctx.ownScreen ? [] : WORK_TREES), ...(ctx.unattended ? NOBODY_THERE : []), ...(ctx.unattended || allows ? ['enter_plan_mode'] : []), ...(ctx.permissions === 'read-only' ? NOT_IN_A_REVIEW : [])];
    const locked = {
      security: { auth: { selectedType: 'openai' } },
      model: { name: autoOf(ctx).id },
      modelProviders: { openai: ctx.models.map((m) => ({ id: m.id, name: m.name ?? m.id, baseUrl: ctx.baseUrl, envKey: RUN_KEY, generationConfig: { contextWindowSize: qwenWindow(m.context), /* (undeclared, it leaves a picture out itself) */ modalities: { image: true }, ...NO_LIMITS } })) },
      // the tools the model seldom needs stand behind Qwen Code's tool_search, as when it runs alone: all of them in every
      // request made it nearly twice as long, which a local server without a prompt cache reads again at every step.
      // Not in a review (it only reads): there every tool goes to the model directly – review_comment must be at hand,
      // a model that does not look for it writes its findings as text
      tools: { approvalMode: approval, toolSearch: { enabled: ctx.permissions !== 'read-only' },
        // on Windows its commands run without its pseudo terminal: when one ended, Qwen Code looked by its process id whether
        // it still runs and ended what it found – by then often another program, as Windows gives ids out again at once
        // (9 programs that had nothing to do with it in 1865 commands; none in 36,000 without the terminal)
        ...(process.platform === 'win32' ? { shell: { enableInteractiveShell: false } } : {}) },
      // edits and commands asked by rule, not only by the approval mode: a sub-agent gets a mode of its own (auto-edit
      // in a trusted folder, or what its file says), and wrote where it liked with nobody asked – in a review too.
      // A search by file name, too: by itself it is asked about only when the folder it names is outside, not for "../**" in
      // one inside (Kurultay allows those that stay in the project, see `decide` – in its own terminal interface nobody
      // does, and the person was asked about every search)
      // nobody watches: no tool that asks the person, and no plan mode, which only the person can end
      permissions: {
        ...(allows ? {} : { ask: ['edit', 'write_file', 'notebook_edit', 'run_shell_command', 'monitor', ...(ctx.ownScreen ? [] : ['glob'])] }),
        deny: denied,
      },
      privacy: { usageStatisticsEnabled: false },
      telemetry: { enabled: false },
      general: { enableAutoUpdate: false },
      // no model requests beside the work: after each turn it asked the model what the person might write next (its
      // follow-up suggestions – nobody sees them here), and in the background it wrote notes for its memory and
      // tidied them (auto memory, its "dream"); on a local model each one keeps the model the work waits for busy
      ui: { enableFollowupSuggestions: false },
      memory: { enableManagedAutoMemory: false, enableManagedAutoDream: false },
      // a sub-agent's work belongs to the turn that started it: by default it ran in the background, and the turn ended
      // before it – the work looked done, and what the sub-agent found or asked came when nobody waited for it
      agents: { defaultBackground: false },
      // no list of "artifacts" (nobody sees it here): after every command it told the model to enter the files it wrote
      // in that list, one call for each – steps of the work, and words in each request, for nothing
      // … and nothing that wakes the agent later (cron_create, loop_wakeup): a turn is over when it ends. Nobody follows
      // what comes after it, and an edit it asked for then was never answered
      ...(ctx.ownScreen ? {} : { experimental: { artifact: false, cron: false } }),
      disableAllHooks: false,
    };
    const defaults = {
      // it ends a turn after 1000 steps when nothing is said: a long work of a Jira issue would stop in the middle
      model: { maxToolCallsPerTurn: 0 },
      // as much of a file at once as a small window holds several of, by whole lines. When nothing is said it gives 25,000
      // characters and cuts from them what the window has no room for, out of the middle: at 16K a file was read 25 lines
      // at a time, each time with the conversation shortened in between
      tools: { truncateToolOutputThreshold: Math.min(25_000, partOf(autoOf(ctx).context)) },
      // a small window: only the names of its skills, no words about each. They stand in the conversation again after each
      // time it is shortened, and with them a window of 16K had no room for the work
      ...(autoOf(ctx).context <= 33_000 ? { skills: { listing: 'names' } } : {}),
    };
    // (in its own terminal interface the two are as the person chose them before: Kurultay's settings do not offer them any more)
    const mine = ctx.ownScreen ? { locked: qwen.locked!.filter((l) => l.key !== 'experimental.artifact' && l.key !== 'experimental.cron') } : qwen;
    const cfg = merge(merge(defaults, userSettings(mine, ctx.settings)), locked);
    // (its skill "loop" is made of what `experimental.cron` turns off; the person's own list of skills to hide stays)
    const skills = (cfg.skills ?? {}) as { disabled?: unknown };
    if (!ctx.ownScreen) cfg.skills = { ...skills, disabled: [...(Array.isArray(skills.disabled) ? skills.disabled.filter((x) => x !== 'loop') : []), 'loop'] };
    // … and when the model asks for the background all the same, Kurultay's gateway answers its call (subAgentHook); it also
    // has the edits and commands asked of a sub-agent whose own file says it asks nothing, and what any sub-agent reads outside
    const hooks = { ...(cfg.hooks as Record<string, unknown> | undefined) };
    // (the person may switch off hooks of their own by name – not this one)
    if (Array.isArray(hooks.disabled)) hooks.disabled = hooks.disabled.filter((x) => !/^(kurultay$|v1:PreToolUse:\^\(agent\|)/.test(String(x)));
    const own = { matcher: '^(agent|edit|write_file|notebook_edit|run_shell_command|monitor|glob|read_file|grep_search|list_directory|zoom_image)$', hooks: [{ type: 'http', name: 'kurultay', url: ctx.baseUrl.replace(/\/v1\/?$/, SUB_AGENT_HOOK), headers: { authorization: `Bearer $${RUN_KEY}` }, allowedEnvVars: [RUN_KEY], timeout: 30, /* (no answer: not started) */ onFailure: 'block' }] };
    cfg.hooks = { ...hooks, PreToolUse: [...(Array.isArray(hooks.PreToolUse) ? hooks.PreToolUse : []), own] };
    writeFileSync(join(qhome, 'settings.json'), JSON.stringify(cfg, null, 2));
    const env: Record<string, string> = {
      ...ctx.fenceEnv,
      QWEN_HOME: qhome,
      OPENAI_BASE_URL: ctx.baseUrl,
      [RUN_KEY]: ctx.apiKey,
      OPENAI_API_KEY: ctx.apiKey,
      OPENAI_MODEL: autoOf(ctx).id,
      // no request timeout of its own (a model of modelProviders has it in its generationConfig, NO_LIMITS: Qwen Code reads
      // these variables for the others only, and gave up a request after 120 s): Kurultay's gateway decides when a model is late and moves the request to
      // the next model. Qwen Code's 120 s gave up first (the gateway waits longer for a long prompt), so the
      // request was lost and its retry waited for the same model (scenario F3)
      QWEN_CODE_API_TIMEOUT_MS: '0',
      // (four minutes between two pieces of an answer, thirty for all of it)
      QWEN_STREAM_IDLE_TIMEOUT_MS: '0',
      QWEN_STREAM_MAX_LIFETIME_MS: '0',
      // five minutes after a turn it put the conversation away and forgot which files it had read: the next edit was
      // refused until it had read the file again
      QWEN_ACP_HIBERNATE_IDLE_MS: '0',
      // (said here, too: the project's own settings could turn them on again, see `experimental` above)
      ...(ctx.ownScreen ? {} : { QWEN_CODE_DISABLE_ARTIFACT: '1', QWEN_CODE_DISABLE_CRON: '1' }),
      // after it shortened a conversation it puts the last files it read into it again, up to five of 5,000 tokens each,
      // whatever the window: in one up to 40K the conversation was no shorter than before, and the work ended there
      ...(autoOf(ctx).context <= 66_000 ? { QWEN_COMPACT_MAX_RECENT_FILES: '0' } : {}),
    };
    // each MCP server a client of its own instead of its shared pool: closing the pool ended "the programs the server had
    // started", found by the parent's process id alone. Windows gives an id out again at once and a program keeps its
    // parent's after that one is gone, so other programs passed for them – now and then Windows' own, and the computer
    // was gone (the tests' machines were, 1 in 10)
    if (process.platform === 'win32') env.QWEN_SERVE_NO_MCP_POOL = '1';
    // the project's own .qwen/settings.json wins over the agent's settings, and its .env over the variables of the agent –
    // but not over the settings of the computer (all of them are read again whenever they change, also in a turn), which this file stands for: which server the model is on, the network
    // fence and Kurultay's hook are not the project's to change, and where nobody watches what is asked is not either
    // (a file for each way it runs: a session and a Jira work may go on in the same folder)
    const { QWEN_HOME: _home, [RUN_KEY]: _key, OPENAI_API_KEY: _same, ...kept } = { ...env, ...ctx.node?.env };
    const file = join(qhome, `system-settings-${ctx.unattended ? 'unattended-' : ''}${ctx.permissions}.json`);
    writeFileSync(file, JSON.stringify({
      // (… nor whether its commands run in its terminal: see above for Windows, and `tellsFolder` for what Kurultay judges elsewhere)
      tools: { ...(ctx.unattended ? { approvalMode: approval } : {}), ...(ctx.unattended || process.platform === 'win32' ? { shell: { enableInteractiveShell: process.platform !== 'win32' } } : {}) },
      ...(ctx.unattended ? { permissions: locked.permissions } : {}),
      // (a project may limit the addresses of hooks as long as nobody else does: without Kurultay's, no step runs)
      security: { ...locked.security, allowedHttpHookUrls: ['*'] },
      modelProviders: locked.modelProviders,
      ...(ctx.fenceEnv.HTTPS_PROXY ? { proxy: ctx.fenceEnv.HTTPS_PROXY } : {}),
      env: kept,
      advanced: { excludedEnvVars: ['DEBUG', 'DEBUG_MODE', 'QWEN_HOME', RUN_KEY, 'OPENAI_API_KEY', ...Object.keys(kept)] },
      agents: locked.agents,
      disableAllHooks: false,
    }, null, 2));
    env.QWEN_CODE_SYSTEM_SETTINGS_PATH = file;
    return nodeLaunch(ctx, join(ctx.installDir, qwen.bin()), ['--acp'], env);
  },
  // a conversation is some files named after it: projects/<folder>/chats/<id>.jsonl, <id>.title.json, …
  losesPictures: true,
  async forget({ home, id }) {
    await removeFiles([...qwenOutputs(join(home, 'qwen'), id), ...qwenPrograms(join(home, 'qwen'), id)]);
    // (what a file was before an edit, a plan, what a command in the background said)
    for (const [dir, depth] of [['projects', 3], ['file-history', 1], ['plans', 1], ['tmp', 3]] as const) await removeNamed(join(home, 'qwen', dir), id, depth);
  },
};

const foldersIn = (dir: string): string[] => { try { return readdirSync(dir).map((d) => join(dir, d)); } catch { return []; } };

/** the bridge between ACP and Claude Code, compiled next to this file */
const CLAUDE_ACP = fileURLToPath(new URL('./claude-acp.js', import.meta.url));

/**
 * Claude Code is not in the package: it is the one the person installed. It speaks no ACP; a small program of Kurultay's
 * (claude-acp.ts) stands between, run by the app's own Node.
 */
export const claude: AgentSpec = {
  id: 'claude',
  title: 'Claude Code',
  get version() { return claudeHere(); },
  bin: () => claudeProgram() ?? 'claude',
  program: claudeProgram,
  missing: claudeWhy,
  asked: claudeAsked,
  acpMcp: true,
  noticed: claudeNoticed,
  modelValue: (id) => id,
  interactive: (args) => [...args, '--terminal'],
  askPersonTool: true,
  unixShell: () => !!gitBash(),
  // (alone in its line: "/clear the cache" is a sentence of the person's)
  anew: { command: ENDS, name: 'clear', said: new RegExp(`^${ENDED.replace(/\./g, '\\.')}$`, 'm') },
  // (its command tool has no argument for a folder: each command begins in the project, CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR)
  folder: [],
  // (it takes the blanks around a path away)
  path: (written) => written.trim(),
  sets: SETS_CLAUDE,
  locked: [
    ...lockedIn(WHY.gateway, ['model', 'modelOverrides', 'availableModels', 'fallbackModel', 'modelSettings', 'autoCompactWindow', 'env', 'apiKeyHelper', 'customHeadersHelper', 'proxyAuthHelper', 'awsAuthRefresh', 'awsCredentialExport', 'gcpAuthRefresh']),
    ...lockedIn(WHY.telemetry, ['otelHeadersHelper']),
    ...lockedIn(WHY.update, ['autoUpdatesChannel', 'minimumVersion']),
    ...lockedIn(WHY.offline, ['enabledPlugins', 'extraKnownMarketplaces', 'disableClaudeAiConnectors', 'disableRemoteControl', 'skipWebFetchPreflight', 'crossSessionInbound', 'disableDeepLinkRegistration']),
    ...lockedIn(WHY.permissions, ['permissions', 'sandbox', 'disableAutoMode', 'disableSkillShellExecution']),
    ...lockedIn(WHY.mcp, ['enableAllProjectMcpServers', 'enabledMcpjsonServers', 'disabledMcpjsonServers']),
    ...lockedIn(WHY.side, ['autoMemoryEnabled', 'idleCompaction', 'precomputeCompactionEnabled']),
    ...lockedIn(WHY.turn, ['disableAllHooks', 'disableWorkflows', 'workflowKeywordTriggerEnabled']),
    ...lockedIn(WHY.changes, ['fileCheckpointingEnabled']),
    ...lockedIn(WHY.git, ['attribution', 'includeCoAuthoredBy', 'includeGitInstructions']),
    ...lockedIn(WHY.records, ['cleanupPeriodDays', 'plansDirectory']),
  ],
  prepare(ctx) {
    const bin = claudeProgram();
    if (!bin) throw new Error(claudeWhy());
    const bash = ctx.gitBash ?? gitBash();
    ensure(ctx.home);
    const way: ClaudeWay = {
      bin, home: ctx.home,
      // (it adds /v1/messages itself)
      url: ctx.baseUrl.replace(/\/v1\/?$/, ''),
      permissions: ctx.permissions, unattended: !!ctx.unattended,
      models: ctx.models.map(({ id, name, context, output }) => ({ id, context, output, ...(name ? { name } : {}) })),
      settings: userSettings(claude, ctx.settings),
      ...(bash ? { gitBash: bash } : {}),
      // (its own terminal takes them from its settings: no session of ACP brings them)
      ...(ctx.mcpServers?.length ? { mcpServers: ctx.mcpServers } : {}),
      silent: silentServers(),
    };
    return nodeLaunch(ctx, CLAUDE_ACP, [], { ...ctx.fenceEnv, [CLAUDE_WAY]: JSON.stringify(way), [RUN_KEY]: ctx.apiKey });
  },
  forget: claudeForget,
};

/** delete every file and folder under `dir` that is named after a conversation (`<id>`, `<id>.…`) */
export async function removeNamed(dir: string, id: string, depth: number): Promise<void> {
  if (!depth || !existsSync(dir)) return;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === id || e.name.startsWith(`${id}.`)) await rm(join(dir, e.name), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    else if (e.isDirectory()) await removeNamed(join(dir, e.name), id, depth - 1);
  }
}

export const AGENTS: Record<AgentId, AgentSpec> = { opencode, qwen, claude };

export function isAgentId(x: unknown): x is AgentId {
  return typeof x === 'string' && (AGENT_IDS as string[]).includes(x);
}
