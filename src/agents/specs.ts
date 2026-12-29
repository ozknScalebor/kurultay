/**
 * The bundled ready-made agents: how each is started over ACP, pointed at the Kurultay
 * gateway and kept offline. Everything an agent writes (settings, sessions, caches) lives under
 * its own folder in ~/.kurultay/agents/<id>; nothing is written into the project.
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { partOf } from './long-read.js';
import { opencodeOutputs, opencodeRewrite, qwenOutputs, qwenPrograms, removeFiles } from './records.js';
import type { SideChannel } from './sub-agents.js';

export type AgentId = 'opencode' | 'qwen';
export const AGENT_IDS: AgentId[] = ['opencode', 'qwen'];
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
  /** the agent serves its own interface here, and Kurultay reads its sub-agents there (see sub-agents.ts); none: no sub-agents */
  side?: SideChannel;
}

export interface AgentLaunch { command: string; args: string[]; env: Record<string, string> }

export interface AgentSpec {
  id: AgentId;
  title: string;
  version: string;
  /** binary (or script, for Node agents) relative to the install dir for this platform */
  bin(platform?: string): string;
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
  /** its sub-agents reach Kurultay only over its own interface, not over ACP (LaunchContext.side) */
  sideChannel?: boolean;
  /** it takes the question tool away from its sub-agents: they ask with Kurultay's (AgentRuntime.askPersonTool) */
  askPersonTool?: boolean;
  /** its commands run in a shell of its own with the Unix tools built in, on Windows too */
  unixShell?: boolean;
  /** its records have no picture of a message in them: started again, it knows only that there was one */
  losesPictures?: boolean;
  /** delete a conversation from the agent's own records (its messages, and the files that were in them) */
  forget?(o: { home: string; installDir: string; id: string }): Promise<void>;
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

const xdg = (home: string): Record<string, string> => ({
  XDG_CONFIG_HOME: ensure(join(home, 'config')),
  XDG_DATA_HOME: ensure(join(home, 'data')),
  XDG_CACHE_HOME: ensure(join(home, 'cache')),
  XDG_STATE_HOME: ensure(join(home, 'state')),
});

const fastOf = (ctx: LaunchContext): GatewayModel => ctx.models.find((m) => m.id === 'fast') ?? ctx.models[0];
const autoOf = (ctx: LaunchContext): GatewayModel => ctx.models.find((m) => m.id === 'auto') ?? ctx.models[0];

function nodeLaunch(ctx: LaunchContext, script: string, args: string[], env: Record<string, string>): AgentLaunch {
  const node = ctx.node ?? { command: process.execPath };
  return { command: node.command, args: [script, ...args], env: { ...env, ...(node.env ?? {}) } };
}

export const opencode: AgentSpec = {
  id: 'opencode',
  title: 'OpenCode',
  get version() { return agentLock().opencode.version; },
  bin: (p) => lockBin('opencode', p),
  acpMcp: true,
  modelValue: (id) => `kurultay/${id}`,
  interactive: (args) => args.filter((a) => a !== 'acp'),
  sideChannel: true,
  locked: [
    ...['provider', 'enabled_providers', 'disabled_providers', 'model', 'small_model'].map((key) => ({ key, why: WHY.gateway })),
    { key: 'autoupdate', why: WHY.update },
    ...['share', 'autoshare', 'enterprise', 'skills.urls', 'references', 'reference', 'plugin'].map((key) => ({ key, why: WHY.offline })),
    { key: 'experimental.openTelemetry', why: WHY.telemetry },
    ...['permission', 'tools'].map((key) => ({ key, why: WHY.permissions })),
    { key: 'mcp', why: WHY.mcp },
    { key: 'server', why: WHY.acp },
    { key: 'snapshot', why: WHY.changes },
  ],
  prepare(ctx) {
    // a run nobody watches (the Jira work): its commands are asked, and Kurultay refuses the ones that reach outside the
    // work folder (OpenCode itself asks about some of them only: not a redirection, curl or git push)
    const perm = ctx.permissions === 'auto' ? { edit: 'allow', bash: ctx.unattended ? 'ask' : 'allow' } : ctx.permissions === 'read-only' ? { edit: 'deny', bash: 'deny' } : ctx.permissions === 'ask-all' ? { edit: 'ask', bash: 'ask' } : { edit: 'allow', bash: 'ask' };
    const sub = !!ctx.side;
    const asks = sub && !ctx.unattended && ctx.permissions !== 'read-only';
    // pictures go to the gateway as they are, which knows which model sees (undeclared, OpenCode leaves them out itself)
    const models = Object.fromEntries(ctx.models.map((m) => [m.id, { name: m.name ?? m.id, tool_call: m.tools, attachment: true, modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: m.context, output: m.output } }]));
    const locked = {
      $schema: 'https://opencode.ai/config.json',
      autoupdate: false,
      share: 'disabled',
      // Kurultay records the folder before a turn and shows what changed: OpenCode's own record of it before every
      // step (a git store of the whole project) took seconds a step in a big project, for nothing Kurultay uses
      snapshot: false,
      enabled_providers: ['kurultay'],
      provider: { kurultay: { npm: '@ai-sdk/openai-compatible', name: 'Kurultay', // (its own five minutes without an answer: Kurultay's gateway decides when a model is late)
        options: { baseURL: ctx.baseUrl, apiKey: ctx.apiKey, headerTimeout: false, chunkTimeout: false }, models } },
      model: `kurultay/${autoOf(ctx).id}`,
      small_model: `kurultay/${fastOf(ctx).id}`,
      // sub-agents (the task tool) only where Kurultay hears them: what one asks never comes over ACP, so it waited
      // for an answer for ever – and the turn with it (OpenCode 1.19.6)
      // the question tool reaches the person the same way, the agent's and its sub-agents'; a run nobody watches has none
      permission: { ...perm, webfetch: 'deny', task: sub ? 'allow' : 'deny', ...(sub ? { question: asks ? 'allow' : 'deny' } : {}) },
      // a sub-agent starts none of its own; the one that explores only reads (the permissions above would let it edit)
      ...(sub ? { agent: { general: { permission: { task: 'deny' } }, explore: { permission: { task: 'deny', edit: 'deny' } } } } : {}),
    };
    const cfg = merge(userSettings(opencode, ctx.settings), locked);
    const file = join(ensure(ctx.home), 'opencode.json');
    writeFileSync(file, JSON.stringify(cfg, null, 2));
    const env: Record<string, string> = {
      ...xdg(ctx.home),
      ...ctx.fenceEnv,
      ...pathWith(extraBinDirs('opencode', ctx.installDir)),
      OPENCODE_CONFIG: file,
      OPENCODE_DISABLE_AUTOUPDATE: '1',
      OPENCODE_DISABLE_LSP_DOWNLOAD: '1',
      OPENCODE_DISABLE_MODELS_FETCH: '1',
      OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
      OPENCODE_DISABLE_CLAUDE_CODE: '1',
      OPENCODE_DISABLE_EXTERNAL_SKILLS: '1',
    };
    // what is asked is not the project's to change where nobody watches: its own opencode.json wins over the file above,
    // but not over this
    if (ctx.unattended) {
      const asked = { ...perm, external_directory: 'ask', webfetch: 'deny' };
      env.OPENCODE_CONFIG_CONTENT = JSON.stringify({
        // an agent the project defines has permissions of its own: as a sub-agent only OpenCode's own two are started
        permission: { ...locked.permission, ...asked, task: sub ? { '*': 'deny', general: 'allow', explore: 'allow' } : 'deny' },
        agent: { build: { permission: asked }, general: { permission: { ...asked, task: 'deny' } }, explore: { permission: { ...asked, task: 'deny', edit: 'deny' } } },
      });
    }
    if (ctx.gitBash) env.OPENCODE_GIT_BASH_PATH = ctx.gitBash;
    if (ctx.side) env.OPENCODE_SERVER_PASSWORD = ctx.side.password;
    if (asks) env.OPENCODE_ENABLE_QUESTION_TOOL = '1';
    return { command: join(ctx.installDir, opencode.bin()), args: ['acp', ...(ctx.side ? ['--port', String(ctx.side.port), '--hostname', '127.0.0.1'] : [])], env };
  },
  async forget({ home, installDir, id }) {
    const data = join(home, 'data', 'opencode');
    if (!existsSync(data)) return;
    // (first: when it does not work it is tried again, and only the conversation says which they are)
    await removeFiles(await opencodeOutputs(data, id));
    // its records are a database: its own command deletes from it (nothing is fetched: no way out of the computer)
    const nowhere = 'http://127.0.0.1:9';
    await new Promise<void>((resolve, reject) => {
      execFile(join(installDir, opencode.bin()), ['session', 'delete', id], {
        cwd: home, timeout: 60_000, windowsHide: true,
        env: { ...process.env, ...xdg(home), HTTP_PROXY: nowhere, HTTPS_PROXY: nowhere, ALL_PROXY: nowhere, OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_LSP_DOWNLOAD: '1', OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1' },
      }, (e) => (e ? reject(e) : resolve()));
    });
    await opencodeRewrite(data);
  },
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
  'edit', 'write_file', 'notebook_edit', 'run_shell_command', 'monitor', 'enter_worktree', 'exit_worktree',
  'agent', 'list_agents', 'send_message', 'task_stop', 'workflow', 'skill', 'exit_plan_mode',
  'cron_create', 'cron_list', 'cron_delete', 'loop_wakeup', 'get_goal', 'update_goal',
  'web_fetch', 'report_findings', 'record_artifact', 'get_context_remaining', 'prune_tool_result',
  // (off unless a setting of the person's turns them on)
  'mcp_events', 'subscribe_mcp_event', 'video_gen', 'list_sub_sessions', 'wait_sub_sessions',
];
/** … and never the sub-agents that are other programs on this computer: the agent names them to the model first of all (since 0.31) */
const OTHER_PROGRAMS = ['Agent(claude-code)', 'Agent(codex)'];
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
  locked: [
    ...['security.auth', 'model.name', 'model.baseUrl', 'model.generationConfig', 'modelProviders', 'providerProtocol', 'batch.authType', 'batch.baseUrl', 'env'].map((key) => ({ key, why: WHY.gateway })),
    ...['privacy', 'telemetry'].map((key) => ({ key, why: WHY.telemetry })),
    { key: 'general.enableAutoUpdate', why: WHY.update },
    ...['proxy', 'tools.webSearch', 'channels', 'serve', 'artifact', 'omni.delivery', 'experimental.liveVoice', 'security.allowedHttpHookUrls', 'videoModel', 'managed', 'autofixPr'].map((key) => ({ key, why: WHY.offline })),
    ...['tools.approvalMode', 'permissions'].map((key) => ({ key, why: WHY.permissions })),
    ...['mcpServers', 'mcp'].map((key) => ({ key, why: WHY.mcp })),
    ...['ui.enableFollowupSuggestions', 'memory.enableManagedAutoMemory', 'memory.enableManagedAutoDream'].map((key) => ({ key, why: WHY.side })),
    ...['agents.defaultBackground', 'disableAllHooks', 'experimental.mcpEvents'].map((key) => ({ key, why: WHY.turn })),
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
    const denied = [...OTHER_PROGRAMS, ...(ctx.unattended ? NOBODY_THERE : []), ...(ctx.unattended || allows ? ['enter_plan_mode'] : []), ...(ctx.permissions === 'read-only' ? NOT_IN_A_REVIEW : [])];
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
      // in a trusted folder, or what its file says), and wrote where it liked with nobody asked – in a review too
      // nobody watches: no tool that asks the person, and no plan mode, which only the person can end
      permissions: {
        ...(allows ? {} : { ask: ['edit', 'write_file', 'notebook_edit', 'run_shell_command', 'monitor'] }),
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
    const cfg = merge(merge(defaults, userSettings(qwen, ctx.settings)), locked);
    // … and when the model asks for the background all the same, Kurultay's gateway answers its call (subAgentHook); it also
    // has the edits and commands asked of a sub-agent whose own file says it asks nothing
    const hooks = { ...(cfg.hooks as Record<string, unknown> | undefined) };
    // (the person may switch off hooks of their own by name – not this one)
    if (Array.isArray(hooks.disabled)) hooks.disabled = hooks.disabled.filter((x) => !/^(kurultay$|v1:PreToolUse:\^\(agent\|)/.test(String(x)));
    const own = { matcher: '^(agent|edit|write_file|notebook_edit|run_shell_command|monitor)$', hooks: [{ type: 'http', name: 'kurultay', url: ctx.baseUrl.replace(/\/v1\/?$/, SUB_AGENT_HOOK), headers: { authorization: `Bearer $${RUN_KEY}` }, allowedEnvVars: [RUN_KEY], timeout: 30, /* (no answer: not started) */ onFailure: 'block' }] };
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
      ...(ctx.unattended ? { tools: { approvalMode: approval }, permissions: locked.permissions } : {}),
      security: locked.security,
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

/** delete every file and folder under `dir` that is named after a conversation (`<id>`, `<id>.…`) */
export async function removeNamed(dir: string, id: string, depth: number): Promise<void> {
  if (!depth || !existsSync(dir)) return;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === id || e.name.startsWith(`${id}.`)) await rm(join(dir, e.name), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    else if (e.isDirectory()) await removeNamed(join(dir, e.name), id, depth - 1);
  }
}

export const AGENTS: Record<AgentId, AgentSpec> = { opencode, qwen };

export function isAgentId(x: unknown): x is AgentId {
  return typeof x === 'string' && (AGENT_IDS as string[]).includes(x);
}
