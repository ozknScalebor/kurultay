/**
 * The settings Kurultay starts OpenCode 2 with. They reach it in two pieces, for the order it reads settings in: the
 * person's own → the file Kurultay names (OPENCODE_CONFIG) → the project's opencode.json and .opencode → the text in
 * OPENCODE_CONFIG_CONTENT. What comes later wins, so what a project must not change stands in the text. Only `policies`
 * are the other way round (the first one holds): they stand in the file.
 *
 * What nobody decides is allowed there – also for a rule with a mistake in it, which is left out with a line in
 * OpenCode's log. So every tool that reaches out of the project, off the computer or beyond the turn is taken away by
 * name, and test/agents asks the program itself what it asks about in each mode.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { GatewayModel, PermissionPolicy } from './specs.js';

type Json = Record<string, unknown>;
interface Rule { action: string; resource: string; effect: 'allow' | 'ask' | 'deny' }
const rule = (action: string, effect: Rule['effect'], resource = '*'): Rule => ({ action, resource, effect });

export interface OpencodeOptions {
  home: string;
  baseUrl: string;
  apiKey: string;
  models: GatewayModel[];
  /** the model it begins with, by its window */
  auto: GatewayModel;
  permissions: PermissionPolicy;
  unattended: boolean;
  /** the folder it works in */
  cwd: string;
}

/** where OpenCode keeps what did not fit into the answer of a tool: it tells the model to read on there */
export const outputs = (home: string): string[] => ['shell', 'tool-output'].map((d) => join(home, 'data', 'opencode', d));

/**
 * Tools that are taken from it. Code Mode (`execute`) runs a script that calls the other tools: what it asks then names
 * no command, only "execute" – in a work nobody watches a push went through that way. The others reach the internet,
 * OpenCode's own server (a command file of the project runs a command line there, asked by nobody), another folder of
 * the person (a work tree was deleted with what was not committed in it), or a time after the turn.
 */
const CLOSED = ['execute', 'opencode_api', 'opencode_*', 'webfetch', 'websearch', 'automation*', 'classify', 'cd', 'generate_*', 'browser*', 'machine*', 'artifact*', 'session_*', 'cross_*', 'cancel', 'handoff'].map((a) => rule(a, 'deny'));

/** … and the parts of OpenCode that bring them, look for other model servers on this computer or read other agents' folders */
const OFF = [
  ...['tools', 'tools.*', 'tool.automation', 'tool.cross-session', 'tool.session-interrupt', 'tool.session-search', 'tool.handoff', 'tool.artifact', 'tool.image-generate', 'tool.video-generate', 'tool.classify', 'tool.cd',
    'tool.cancel', 'tool.machine', 'tool.codemode-agents', 'tool.websearch', 'websearch.*', 'goal', 'warming', 'models.dev', 'provider.*', 'browser', 'wellknown', 'home-memory', 'skill', 'config.compatibility'].map((p) => `-opencode.${p}`),
  'opencode.provider.dynamic',
];

/** its experiments, all off (a project may switch them on) but its list of steps, which the log shows */
const FLAGS = ['todo', ...['media_blob', 'session_asset', 'artifacts', 'console_watches', 'model_promotions', 'model_speeds', 'tool_updates', 'full_codemode', 'codemode_repl', 'codemode_agents', 'machines', 'home_memory', 'project_overlay',
  'sqlite_fts', 'portkey', 'bifrost', 'browser_stream_tunnel', 'rich_media', 'mcp_apps', 'sidebar_multi_select', 'side_threads'].map((f) => `-${f}`)].join(',');

/** nothing is fetched, no other program's folders are read */
const ALONE = {
  OPENCODE_FLAGS: FLAGS,
  OPENCODE_DISABLE_AUTOUPDATE: '1',
  OPENCODE_DISABLE_MODELS_FETCH: '1',
  OPENCODE_DISABLE_FREE_MODELS: '1',
  OPENCODE_DISABLE_CLAUDE_CODE: '1',
};

/**
 * Nobody watches it: a Jira work, a review. It does not read the project's OpenCode settings: they start programs (plugins,
 * MCP servers, formatters), name another model server and undo what is asked, they count from any folder above, too – and
 * from the moment they are written: the agent itself could do that. The project's AGENTS.md is read all the same.
 */
const quiet = (o: OpencodeOptions): boolean => o.unattended || o.permissions === 'read-only';

/** the AGENTS.md of the folder it works in, and of those above it as far as the repository goes */
function projectRules(cwd: string): string[] {
  const dirs = [cwd];
  while (!existsSync(join(dirs.at(-1)!, '.git'))) {
    const up = dirname(dirs.at(-1)!);
    if (up === dirs.at(-1)) return [join(cwd, 'AGENTS.md')];
    dirs.push(up);
  }
  return dirs.map((d) => join(d, 'AGENTS.md'));
}

/** edits, commands and what is outside the folder it works in, in each mode (a run nobody watches, the Jira work: its commands are asked, and Kurultay refuses the ones that reach outside) */
const modes = (o: OpencodeOptions) => ({
  'ask-commands': ['allow', 'ask', 'ask'],
  'ask-all': ['ask', 'ask', 'ask'],
  auto: ['allow', o.unattended ? 'ask' : 'allow', o.unattended ? 'ask' : 'allow'],
  'read-only': ['deny', 'deny', 'ask'],
} as const)[o.permissions];

/** what it may do by itself, what it asks, what it never does: the last rule that fits holds */
function rules(o: OpencodeOptions): Rule[] {
  const [edit, shell, outside] = modes(o);
  return [
    rule('edit', edit), rule('shell', shell), rule('external_directory', outside),
    ...outputs(o.home).map((dir) => rule('external_directory', 'allow', `${dir.replace(/\\/g, '/')}/*`)),
    rule('question', quiet(o) ? 'deny' : 'allow'),
    // an agent the project defines has rules of its own: where nobody watches only OpenCode's own two are started
    ...(quiet(o) ? [rule('subagent', 'deny'), rule('subagent', 'allow', 'general'), rule('subagent', 'allow', 'explore')] : [rule('subagent', 'allow')]),
  ];
}

/** its agents: a sub-agent starts none of its own, and the one that explores changes nothing */
const agents: Json = {
  build: { permissions: CLOSED },
  plan: { permissions: CLOSED },
  general: { permissions: [...CLOSED, rule('subagent', 'deny')] },
  explore: { permissions: [...CLOSED, rule('subagent', 'deny'), rule('edit', 'deny')] },
  // (the name it finds for a conversation: Kurultay has its own)
  title: { disabled: true },
};

/** What the person's settings (Agent Core) may say of an agent, without what it may do: that is Kurultay's to decide. */
export function withoutRules(settings: Json): Json {
  const out = { ...settings };
  for (const key of ['agents', 'agent', 'mode']) {
    const all = out[key];
    if (!all || typeof all !== 'object') continue;
    out[key] = Object.fromEntries(Object.entries(all as Json).map(([id, a]) => {
      if (!a || typeof a !== 'object') return [id, a];
      const { permissions: _p, permission: _q, tools: _t, ...kept } = a as Json;
      return [id, kept];
    }));
  }
  return out;
}

/** the folder in the agent's own that has Kurultay's part in it */
export const PLUGIN = 'kurultay-plugin';

/** Kurultay's own part in it (agents/opencode), copied to where the program can read it: in the app it is inside the package. Its folder. */
export function opencodePlugin(home: string): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const from = [join(here, '..', '..', '..', 'agents', 'opencode'), join(here, '..', '..', 'agents', 'opencode')].find((d) => existsSync(join(d, 'server.js')));
  if (!from) throw new Error('agents/opencode is missing');
  const to = join(home, PLUGIN);
  mkdirSync(to, { recursive: true });
  for (const f of ['package.json', 'server.js']) {
    const [is, was] = [readFileSync(join(from, f), 'utf8'), existsSync(join(to, f)) ? readFileSync(join(to, f), 'utf8') : ''];
    // (another process of this agent may run with it, and reads it again once it changes)
    if (is !== was) writeFileSync(join(to, f), is);
  }
  return to;
}

/**
 * What OpenCode is started with for something beside a conversation (its records are made ready, one is deleted): it starts
 * its server for that, too, which looks for model servers and does what is due by its clock when nobody says otherwise.
 */
export const bareSettings = (): Record<string, string> => ({
  OPENCODE_CONFIG_CONTENT: JSON.stringify({ $schema: 'https://opencode.ai/config.json', automations: false, update: 'disable', plugins: ['opencode.*', ...OFF] }),
  ...ALONE,
  OPENCODE_DISABLE_PROJECT_CONFIG: '1',
});

/** what OpenCode reads its settings from in a project – and the programs in .opencode, which it starts, all from the moment they are written */
export const SETS_OPENCODE = /(^|[\\/])(\.opencode([\\/]|$)|opencode\.jsonc?$)/i;

/** the settings by the file and by the text, and the variables that go with them; `own`: what the person set in Agent Core */
export function opencodeSettings(o: OpencodeOptions, own: Json, plugin: string): { file: Json; content: Json; env: Record<string, string> } {
  const w = o.auto.context;
  const kurultay = {
    name: 'Kurultay',
    package: '@opencode/ai/providers/openai-compatible',
    // (its own limits for an answer that does not come: Kurultay's gateway decides when a model is late)
    settings: { baseURL: o.baseUrl, apiKey: o.apiKey, headerTimeout: false, chunkTimeout: false },
    // (small servers end an answer without a reason, and know the older name of the limit)
    compatibility: { maxTokensField: 'max_tokens', requireFinishReason: false },
    // pictures go to the gateway as they are, which knows which model sees (undeclared, OpenCode leaves them out itself)
    models: Object.fromEntries(o.models.map((m) => [m.id, { name: m.name ?? m.id, capabilities: { tools: m.tools, input: ['text', 'image'], output: ['text'] }, limit: { context: m.context, output: m.output } }])),
  };
  // (it wakes a conversation that is over)
  const never = { automations: false };
  const $schema = 'https://opencode.ai/config.json';
  const compaction = { ...(own.compaction as Json | undefined) };
  // (a share, or a number of tokens: the screen has a text for both)
  if (/^\s*\d+\s*$/.test(String(compaction.buffer))) compaction.buffer = Number(compaction.buffer);
  const file: Json = {
    ...own,
    $schema,
    model: `kurultay/${o.auto.id}`,
    providers: { kurultay },
    ...never,
    update: 'disable',
    share: 'disabled',
    // Kurultay records the folder before a turn and shows what changed: OpenCode's own record of it before every
    // step (a git store of the whole project) took seconds a step in a big project, for nothing Kurultay uses
    snapshots: false,
    warming: false,
    websearch: false,
    default_agent: 'build',
    compaction: {
      // it shortened a conversation of 32K when half of the window was used, and kept nearly all of a small one: as much
      // room for an answer as Kurultay's gateway leaves, and an eighth of the window for the last steps as they were
      ...(compaction.reserved === undefined ? { buffer: w <= 24_000 ? '35%' : '25%' } : {}),
      keep: { tokens: Math.max(2000, Math.min(15_000, Math.floor(w / 8))) },
      ...compaction,
      // (a summary beside the work keeps the model busy the work waits for)
      background: false,
    },
    ...(quiet(o) ? { instructions: [...(Array.isArray(own.instructions) ? own.instructions : []), ...projectRules(o.cwd)] } : {}),
    permissions: rules(o),
    plugins: OFF,
    policies: [
      rule('provider.use', 'deny'), rule('provider.use', 'allow', 'kurultay'),
      rule('integration.connect', 'deny'), rule('websearch.use', 'deny'), rule('experimental.server.pair', 'deny'),
      ...['webfetch:*', 'websearch:*', 'opencode_api:*'].map((what) => rule('tool.use', 'deny', what)),
      // "always" would be kept for the project for ever, also for a work nobody watches: Kurultay remembers it for its session
      rule('experimental.permission.save', 'deny'),
    ],
  };
  const content: Json = {
    $schema,
    ...never,
    // (a line "-opencode.config.agent" in the project's settings switched all of the rules off, also in the middle of a turn)
    plugins: ['opencode.*', ...OFF, { package: plugin, options: { windows: Object.fromEntries(o.models.map((m) => [m.id, m.context])), outside: modes(o)[2], ...(o.permissions === 'ask-commands' ? { sets: SETS_OPENCODE.source } : {}) } }],
    permissions: CLOSED,
    // (an agent has rules of its own, which come after those for all: also one the project calls "build")
    agents: { ...agents, ...(quiet(o) ? { plan: { disabled: true } } : {}) },
  };
  return {
    file,
    content,
    env: {
      OPENCODE_CONFIG_CONTENT: JSON.stringify(content),
      ...ALONE,
      ...(quiet(o) ? { OPENCODE_DISABLE_PROJECT_CONFIG: '1' } : {}),
    },
  };
}
