/**
 * The five bundled ready-made agents: how each is started over ACP, pointed at the Kurultay
 * gateway and kept offline. Everything an agent writes (settings, sessions, caches) lives under
 * its own folder in ~/.kurultay/agents/<id>; nothing is written into the project.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { killTree } from './acp.js';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

export type AgentId = 'opencode' | 'qwen' | 'goose' | 'cline' | 'omp';
export const AGENT_IDS: AgentId[] = ['opencode', 'qwen', 'goose', 'cline', 'omp'];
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
  /** its commands run in a shell of its own with the Unix tools built in, on Windows too (Oh My Pi) */
  unixShell?: boolean;
}

/** why a setting of an agent is not the user's to change */
export const WHY = {
  gateway: 'Kurultay connects the agent to its own local gateway: the models, their addresses and keys come from Settings › Models.',
  offline: 'Closed network: this would reach the internet, and the code must not leave this computer.',
  telemetry: 'No telemetry: nothing about the work is sent anywhere.',
  update: 'The agent comes with Kurultay at a fixed version: it does not update itself.',
  permissions: 'Kurultay decides what the agent asks before it acts (Settings › Agents › Ask before; the Jira work never asks, a review only reads).',
  mcp: 'Kurultay gives the agent its MCP servers: its own and those of Settings › Agents › MCP servers.',
  acp: 'Kurultay runs the agent over ACP, in its own folder: this is part of how it is started.',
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
  locked: [
    ...['provider', 'enabled_providers', 'disabled_providers', 'model', 'small_model'].map((key) => ({ key, why: WHY.gateway })),
    { key: 'autoupdate', why: WHY.update },
    ...['share', 'autoshare', 'enterprise', 'skills.urls', 'references', 'reference', 'plugin'].map((key) => ({ key, why: WHY.offline })),
    { key: 'experimental.openTelemetry', why: WHY.telemetry },
    ...['permission', 'tools'].map((key) => ({ key, why: WHY.permissions })),
    { key: 'mcp', why: WHY.mcp },
    { key: 'server', why: WHY.acp },
  ],
  prepare(ctx) {
    const perm = ctx.permissions === 'auto' ? { edit: 'allow', bash: 'allow' } : ctx.permissions === 'read-only' ? { edit: 'deny', bash: 'deny' } : ctx.permissions === 'ask-all' ? { edit: 'ask', bash: 'ask' } : { edit: 'allow', bash: 'ask' };
    const models = Object.fromEntries(ctx.models.map((m) => [m.id, { name: m.name ?? m.id, tool_call: m.tools, limit: { context: m.context, output: m.output } }]));
    const locked = {
      $schema: 'https://opencode.ai/config.json',
      autoupdate: false,
      share: 'disabled',
      enabled_providers: ['kurultay'],
      provider: { kurultay: { npm: '@ai-sdk/openai-compatible', name: 'Kurultay', options: { baseURL: ctx.baseUrl, apiKey: ctx.apiKey }, models } },
      model: `kurultay/${autoOf(ctx).id}`,
      small_model: `kurultay/${fastOf(ctx).id}`,
      // no sub-agents (the task tool): what a sub-agent asks never reaches Kurultay over ACP, so it waits
      // for an answer for ever – and the turn with it (seen with OpenCode 1.19.6)
      permission: { ...perm, webfetch: 'deny', task: 'deny' },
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
    if (ctx.gitBash) env.OPENCODE_GIT_BASH_PATH = ctx.gitBash;
    return { command: join(ctx.installDir, opencode.bin()), args: ['acp'], env };
  },
};

export const qwen: AgentSpec = {
  id: 'qwen',
  title: 'Qwen Code',
  get version() { return agentLock().qwen.version; },
  bin: (p) => lockBin('qwen', p),
  acpMcp: true,
  modelValue: (id) => id,
  interactive: (args) => args.filter((a) => a !== '--acp'),
  locked: [
    ...['security.auth', 'model.name', 'model.baseUrl', 'model.generationConfig', 'modelProviders', 'providerProtocol', 'batch.authType', 'batch.baseUrl', 'env'].map((key) => ({ key, why: WHY.gateway })),
    ...['privacy', 'telemetry'].map((key) => ({ key, why: WHY.telemetry })),
    { key: 'general.enableAutoUpdate', why: WHY.update },
    ...['proxy', 'tools.webSearch', 'channels', 'serve', 'artifact', 'omni.delivery', 'experimental.liveVoice', 'security.allowedHttpHookUrls'].map((key) => ({ key, why: WHY.offline })),
    ...['tools.approvalMode', 'permissions'].map((key) => ({ key, why: WHY.permissions })),
    ...['mcpServers', 'mcp'].map((key) => ({ key, why: WHY.mcp })),
  ],
  prepare(ctx) {
    const qhome = ensure(join(ctx.home, 'qwen'));
    // read only: every edit and command is asked, and Kurultay refuses them (its plan mode would refuse the MCP tools too)
    const approval = ctx.permissions === 'auto' ? 'yolo' : ctx.permissions === 'ask-all' || ctx.permissions === 'read-only' ? 'default' : 'auto-edit';
    const locked = {
      security: { auth: { selectedType: 'openai' } },
      model: { name: autoOf(ctx).id },
      modelProviders: { openai: ctx.models.map((m) => ({ id: m.id, name: m.name ?? m.id, baseUrl: ctx.baseUrl, envKey: 'OPENAI_API_KEY', generationConfig: { contextWindowSize: m.context } })) },
      // MCP tools go to the model directly, not behind its tool_search (Kurultay's review_comment must be at hand)
      tools: { approvalMode: approval, toolSearch: { enabled: false } },
      ...(ctx.unattended ? { permissions: { deny: ['AskUserQuestionTool', 'ask_user_question'] } } : {}),
      privacy: { usageStatisticsEnabled: false },
      telemetry: { enabled: false },
      general: { enableAutoUpdate: false },
    };
    const cfg = merge(userSettings(qwen, ctx.settings), locked);
    writeFileSync(join(qhome, 'settings.json'), JSON.stringify(cfg, null, 2));
    const env: Record<string, string> = { ...ctx.fenceEnv, QWEN_HOME: qhome, OPENAI_BASE_URL: ctx.baseUrl, OPENAI_API_KEY: ctx.apiKey, OPENAI_MODEL: autoOf(ctx).id };
    return nodeLaunch(ctx, join(ctx.installDir, qwen.bin()), ['--acp'], env);
  },
};

export const goose: AgentSpec = {
  id: 'goose',
  title: 'Goose',
  get version() { return agentLock().goose.version; },
  bin: (p) => lockBin('goose', p),
  acpMcp: true,
  modelValue: (id) => id,
  interactive: (args) => args.map((a) => (a === 'acp' ? 'session' : a)),
  locked: [
    ...['GOOSE_PROVIDER', 'GOOSE_MODEL', 'GOOSE_PROVIDER__TYPE', 'GOOSE_PROVIDER__HOST', 'GOOSE_PROVIDER__API_KEY', 'GOOSE_CONTEXT_LIMIT', 'GOOSE_TOOLSHIM', 'GOOSE_TOOLSHIM_BACKEND', 'GOOSE_TOOLSHIM_OLLAMA_MODEL', 'GOOSE_TOOLSHIM_MODEL'].map((key) => ({ key, why: WHY.gateway })),
    ...['GOOSE_TELEMETRY_ENABLED', 'OTEL_EXPORTER_OTLP_ENDPOINT', 'OTEL_SDK_DISABLED', 'OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT', 'LANGFUSE_PUBLIC_KEY', 'LANGFUSE_SECRET_KEY', 'LANGFUSE_URL', 'LANGFUSE_INIT_PROJECT_PUBLIC_KEY', 'LANGFUSE_INIT_PROJECT_SECRET_KEY'].map((key) => ({ key, why: WHY.telemetry })),
    ...['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY'].map((key) => ({ key, why: WHY.offline })),
    ...['GOOSE_MODE'].map((key) => ({ key, why: WHY.permissions })),
    ...['GOOSE_PATH_ROOT', 'GOOSE_DISABLE_KEYRING', 'GOOSE_TLS_KEY_PATH', 'GOOSE_SERVER__SECRET_KEY'].map((key) => ({ key, why: WHY.acp })),
    ...['GOOSE_ALLOWLIST'].map((key) => ({ key, why: WHY.mcp })),
  ],
  prepare(ctx) {
    const root = ensure(join(ctx.home, 'goose'));
    const settings = userSettings(goose, ctx.settings, false);
    const env: Record<string, string> = {
      ...ctx.fenceEnv,
      GOOSE_PATH_ROOT: root,
      GOOSE_PROVIDER: 'openai',
      GOOSE_MODEL: autoOf(ctx).id,
      GOOSE_CONTEXT_LIMIT: String(autoOf(ctx).context),
      OPENAI_HOST: ctx.baseUrl.replace(/\/v1\/?$/, ''),
      OPENAI_BASE_PATH: 'v1/chat/completions',
      OPENAI_API_KEY: ctx.apiKey,
      GOOSE_DISABLE_KEYRING: '1',
      GOOSE_TELEMETRY_ENABLED: 'false',
      GOOSE_TELEMETRY_OFF: '1',
      GOOSE_DISABLE_SESSION_NAMING: 'true',
      GOOSE_MODE: ctx.permissions === 'auto' ? 'auto' : 'approve',
    };
    // Agent Core settings for Goose are its environment variables (the config.yaml keys)
    for (const [k, v] of Object.entries(settings)) if (/^[A-Z][A-Z0-9_]*$/.test(k) && !(k in env) && v !== undefined && v !== null && v !== '') env[k] = String(v);
    return { command: join(ctx.installDir, goose.bin()), args: ['acp', '--with-builtin', 'developer'], env };
  },
};

export const cline: AgentSpec = {
  id: 'cline',
  title: 'Cline',
  get version() { return agentLock().cline.version; },
  bin: (p) => lockBin('cline', p),
  acpMcp: false,
  modelValue: (id) => id,
  // Cline starts a hub daemon of its own, detached from it: it would outlive the run (and keep its files open)
  stopHelpers(home) {
    const file = join(home, 'cline', 'data', 'locks', 'hub', 'production.json');
    try {
      const pid = Number((JSON.parse(readFileSync(file, 'utf8')) as { pid?: number }).pid);
      if (pid > 0) killTree(pid, true);
    } catch {
      // no hub
    }
  },
  interactive: (args) => args.map((a) => (a === '--acp' ? '--tui' : a)),
  locked: [
    ...['provider', 'key', 'model'].map((key) => ({ key, why: WHY.gateway })),
    { key: 'update', why: WHY.update },
    ...['auto-approve', 'yolo', 'plan'].map((key) => ({ key, why: WHY.permissions })),
    ...['acp', 'config', 'data-dir', 'cwd', 'id', 'json', 'tui', 'zen', 'worktree'].map((key) => ({ key, why: WHY.acp })),
  ],
  prepare(ctx) {
    const dir = ensure(join(ctx.home, 'cline'));
    const data = ensure(join(dir, 'data'));
    ensure(join(data, 'settings'));
    const providers = join(data, 'settings', 'providers.json');
    writeFileSync(providers, JSON.stringify({ version: 1, lastUsedProvider: 'openai-compatible', modes: {}, providers: { 'openai-compatible': { settings: { provider: 'openai-compatible', apiKey: ctx.apiKey, model: autoOf(ctx).id, baseUrl: ctx.baseUrl }, updatedAt: new Date().toISOString(), tokenSource: 'manual' } } }, null, 2));
    const mcpFile = join(dir, 'cline_mcp_settings.json');
    writeFileSync(mcpFile, JSON.stringify({ mcpServers: Object.fromEntries((ctx.mcpServers ?? []).map((s) => [s.name, { command: s.command, args: s.args, env: s.env }])) }, null, 2));
    const env: Record<string, string> = {
      ...ctx.fenceEnv,
      CLINE_DIR: dir,
      CLINE_DATA_DIR: data,
      CLINE_API_KEY: ctx.apiKey,
      CLINE_PROVIDER: 'openai-compatible',
      CLINE_MODEL: autoOf(ctx).id,
      CLINE_MCP_SETTINGS_PATH: mcpFile,
      CLINE_PROVIDER_SETTINGS_PATH: providers,
      CLINE_TELEMETRY_DISABLED: '1',
      CLINE_NO_AUTO_UPDATE: '1',
      // the sessions run in the agent's own process, not in a background hub that outlives it (stopHelpers ends one still left)
      CLINE_SESSION_BACKEND_MODE: 'local',
      CLINE_HUB_PORT: String(40_000 + Math.floor(Math.random() * 20_000)),
    };
    const args = ['--acp', '--config', dir, '--data-dir', data];
    if (ctx.permissions === 'auto') args.push('--auto-approve', 'true');
    // Agent Core settings for Cline are its command-line options
    for (const [k, v] of Object.entries(userSettings(cline, ctx.settings, false))) {
      if (!/^[a-z][\w-]*$/.test(k) || v === undefined || v === null || v === '' || v === false) continue;
      args.push(`--${k}`, ...(v === true ? [] : [String(v)]));
    }
    return { command: join(ctx.installDir, cline.bin()), args, env };
  },
};

/**
 * Oh My Pi's own folders: its config root is a name under the home folder (PI_CONFIG_DIR), so the agent's
 * folder is given relative to it – and HOME itself only when that cannot be (another drive), since the
 * commands the agent runs take HOME too (git's identity, Maven's repository).
 */
/** Oh My Pi's built-in model providers, as its pinned version lists them (agents/schemas/omp.json) */
function ompProviders(): string[] {
  const here = dirname(fileURLToPath(import.meta.url));
  const file = [join(here, '..', '..', '..', 'agents', 'schemas', 'omp.json'), join(here, '..', '..', 'agents', 'schemas', 'omp.json')].find((f) => existsSync(f));
  try {
    return file ? ((JSON.parse(readFileSync(file, 'utf8')) as { providers?: string[] }).providers ?? []) : [];
  } catch {
    return [];
  }
}

function ompHome(dir: string): Record<string, string> {
  const rel = relative(homedir(), dir);
  if (rel && !isAbsolute(rel)) return { PI_CONFIG_DIR: rel };
  return { HOME: dir, USERPROFILE: dir, PI_CONFIG_DIR: '.omp' };
}

export const omp: AgentSpec = {
  id: 'omp',
  title: 'Oh My Pi',
  get version() { return agentLock().omp.version; },
  bin: (p) => lockBin('omp', p),
  acpMcp: true,
  modelValue: (id) => `kurultay/${id}`,
  interactive: (args) => args.filter((a) => a !== 'acp'),
  unixShell: true,
  locked: [
    ...['modelRoles', 'enabledModels', 'disabledProviders', 'modelProviderOrder', 'retry.fallbackChains', 'providers', 'auth'].map((key) => ({ key, why: WHY.gateway })),
    ...['fetch', 'browser', 'web_search', 'computer', 'exa', 'memory', 'collab', 'marketplace', 'spotlight'].map((key) => ({ key, why: WHY.offline })),
    ...['telemetry'].map((key) => ({ key, why: WHY.telemetry })),
    { key: 'update', why: WHY.update },
    ...['share'].map((key) => ({ key, why: WHY.offline })),
    ...['tools.approvalMode', 'tools.approval', 'tools.restrictedFolders'].map((key) => ({ key, why: WHY.permissions })),
    ...['mcp.startupTimeoutMs', 'tools.commands'].map((key) => ({ key, why: WHY.mcp })),
    ...['task.maxRecursionDepth', 'ask.enabled'].map((key) => ({ key, why: WHY.permissions })),
  ],
  prepare(ctx) {
    const root = ensure(join(ctx.home, 'omp'));
    const agentDir = ensure(join(root, 'agent'));
    // Oh My Pi asks over ACP before bash, edit, delete and move (Kurultay answers, as Ask before says); its other
    // questions need a form dialog Kurultay does not offer and would be refused unseen – so the mode is
    // "write" (workspace writes go on, those four are asked) unless nothing is to be asked at all
    const mode = ctx.permissions === 'auto' ? 'yolo' : 'write';
    // what reaches the internet or asks of its own; a review changes and runs nothing (Kurultay's tools still work)
    const deny = ['task', 'browser', 'web_search', 'generate_image', 'tts', 'github', 'gitlab', ...(ctx.unattended ? ['ask'] : []), ...(ctx.permissions === 'read-only' ? ['write', 'edit', 'ast_edit', 'delete', 'move', 'bash', 'eval'] : [])];
    const locked = {
      // only the gateway: the built-in providers (some look for models on the internet when they start) are off
      disabledProviders: ompProviders().filter((p) => p !== 'kurultay'),
      modelRoles: Object.fromEntries(['default', 'slow', 'plan', 'task', 'advisor'].map((r) => [r, `kurultay/${autoOf(ctx).id}`]).concat(['smol', 'commit', 'tiny', 'memory', 'widget'].map((r) => [r, `kurultay/${fastOf(ctx).id}`]))),
      // every tool given to the model as a tool (MCP tools too: not behind a bash command of their own)
      tools: { approvalMode: mode, approval: Object.fromEntries(deny.map((t) => [t, 'deny'])), commands: false },
      fetch: { enabled: false },
      browser: { enabled: false },
      web_search: { enabled: false },
      computer: { enabled: false },
      // no sub-agents (as with OpenCode: their questions and their work stay out of Kurultay's sight)
      task: { maxRecursionDepth: 0 },
      // a run nobody watches: no tool that asks the user (not only refused – not offered)
      ...(ctx.unattended ? { ask: { enabled: false } } : {}),
      memory: { backend: 'off' },
      // Kurultay's MCP tools (a review's review_comment) are there from the first request
      mcp: { startupTimeoutMs: 0 },
      providers: { webKeyless: false },
      telemetry: { otlpExportEnabled: false },
      update: { auto: false },
    };
    const cfg = merge(userSettings(omp, ctx.settings), locked);
    // YAML files: JSON is YAML
    writeFileSync(join(agentDir, 'config.yml'), JSON.stringify(cfg, null, 2));
    const models = ctx.models.map((m) => ({ id: m.id, name: m.name ?? m.id, contextWindow: m.context, maxTokens: m.output }));
    writeFileSync(join(agentDir, 'models.yml'), JSON.stringify({ providers: { kurultay: { baseUrl: ctx.baseUrl, api: 'openai-completions', apiKey: ctx.apiKey, models } } }, null, 2));
    const env: Record<string, string> = {
      ...ctx.fenceEnv,
      ...ompHome(root),
      PI_CODING_AGENT_DIR: agentDir,
      PI_NATIVES_DIR: ensure(join(root, 'natives')),
      // Bun's cache of the transpiled program: in the agent's folder, not in the user's home
      BUN_RUNTIME_TRANSPILER_CACHE_PATH: ensure(join(root, 'bun-transpiler-cache')),
      OMP_SKIP_SETUP: '1',
      PI_NO_TITLE: '1',
      OTEL_SDK_DISABLED: 'true',
    };
    const script = join(ctx.installDir, agentLock().omp.npmLock!.script);
    // the agent's runtime (Bun) is shipped with it; every model call stays on Kurultay's gateway (--offline)
    return { command: join(ctx.installDir, omp.bin()), args: [script, 'acp', '--offline'], env };
  },
};

export const AGENTS: Record<AgentId, AgentSpec> = { opencode, qwen, goose, cline, omp };

export function isAgentId(x: unknown): x is AgentId {
  return typeof x === 'string' && (AGENT_IDS as string[]).includes(x);
}
