/**
 * The bundled agents as Kurultay runs them (the desktop app, the command line): one LLM gateway and one network fence for the
 * whole app, and a pool of agent processes – one per agent and scope (a project's sessions, a Jira
 * issue, a review), so different agents work at the same time (a Jira issue on one agent while a
 * session runs on another). Every run gets its own gateway key naming what it is for; the gateway's
 * events carry that name, which is how the usage bars know whose request a model works on.
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AgentRuntime, agentsInstallRoot, missingAgentText, type PermissionAnswer, type PermissionAsk } from './driver.js';
import { NetworkFence, agentEnv } from './fence.js';
import { abortable } from '../util/async.js';
import { agentsUnpacking, packHas, packInfo, unpackedDir } from './pack.js';
import type { AcpMcpServerStdio } from './acp.js';
import { LlmGateway, windowOf, type GatewayKey, type GatewayPurpose, type KurultayTool } from './gateway.js';
import { AGENT_IDS, AGENTS, DEFAULT_AGENT, isAgentId, removeNamed, type AgentId, type AgentSpec, type PermissionPolicy } from './specs.js';
import type { TextCall } from './text-call.js';
import { leastWindow } from './window.js';
import { kurultayHome, projectSlug, projectStateDir } from '../config.js';
import type { Router } from '../llm/router.js';
import type { EventBus } from '../util/events.js';

export interface AgentHostOptions {
  /** the router the gateway picks models with (rebuilt when the settings or the measurements change) */
  router: () => Router;
  bus: EventBus;
  clientVersion: string;
  /** the agent's own settings from Settings › Agent Core */
  settings?: (agent: AgentId) => Record<string, unknown> | undefined;
  /** who decides on agent actions in sessions */
  permissions?: () => PermissionPolicy;
  /** a turn showing no sign of work this long is stopped (default: STUCK_MS; tests set it short) */
  stuckMs?: number;
  /** a running step with no end or word of the agent this long is taken for hung (default 30 min) */
  commandMs?: number;
  /** how long an agent has to end a stopped turn before its process is ended (default STOP_MS; tests set it short) */
  stopMs?: number;
  /** a working run idle this long lets another run use its model (the gateway's holdIdleMs; tests set it short) */
  holdIdleMs?: number;
  /** how long a model may say nothing, and the person's time to answer (the gateway's; tests set them short) */
  slowMs?: number;
  retryMs?: number;
}

export interface RunOptions {
  cwd: string;
  purpose: GatewayPurpose;
  /** names the run in the gateway's events */
  label: string;
  /** a run nobody watches: edits in this folder and commands are allowed, anything else refused, nothing asked */
  unattendedRoot?: string;
  askPermission?: (a: PermissionAsk) => Promise<PermissionAnswer>;
  permissions?: PermissionPolicy;
  /** who is asked when the run's model does not answer (see GatewayKey); none: the next model takes over */
  onStuck?: GatewayKey['onStuck'];
  onAnswer?: GatewayKey['onAnswer'];
  /** tools of Kurultay's own MCP server for this run (a review's findings): never asked about */
  tools?: KurultayTool[];
  /** the user's own MCP servers (Settings › Agents), given to the agent next to Kurultay's */
  mcpServers?: McpStdio[];
  /** the agent's folder, when it is not the project's (the Check of Settings › Agents) */
  home?: string;
  /** the person's Stop while the agent still starts: the run is not waited for any longer, and its process is ended */
  signal?: AbortSignal;
}

/** an agent process from the moment it is asked for: `end` reaches it while it still starts */
interface Slot { rt?: AgentRuntime; ended?: boolean }

/**
 * The agent's own folder for a project – its settings, sessions, caches, logs: in Kurultay's folder of
 * the project (~/.kurultay/projects/<project>/agents/<agent>), never in the project itself – for a folder
 * that keeps Kurultay's state inside it (a Jira issue's work tree), ~/.kurultay/agent-homes/<tree>/<agent>.
 */
export function agentHomeFor(root: string, agent: AgentId): string {
  const state = projectStateDir(root);
  // a folder of Kurultay's own (a Jira issue's work tree) keeps its state inside it: the agent's folder – its
  // database, logs, caches – must not be part of the project it works on. In it, the agent's own record of the
  // project before every step took its own record in too, grew with every step and took minutes a step (an
  // OpenCode that "did nothing" for 10 minutes); its file watcher saw its own writes; and Clean took its log away.
  if (isInside(state, root)) return join(kurultayHome(), 'agent-homes', projectSlug(root), agent);
  return join(state, 'agents', agent);
}

const isInside = (p: string, dir: string) => {
  const r = relative(resolve(dir), resolve(p));
  return r === '' || (!!r && !r.startsWith('..') && !isAbsolute(r));
};

/** an MCP server the agent starts (stdio) */
export interface McpStdio { name: string; command: string; args: string[]; env: Record<string, string> }

/** the user's MCP servers of settings.json (mcp.servers) as the agents take them; switched-off ones are left out */
export function userMcpServers(servers: Record<string, { command?: string; args?: string[]; env?: Record<string, string>; enabled?: boolean }> | undefined): McpStdio[] {
  return Object.entries(servers ?? {})
    .filter(([name, s]) => name !== 'kurultay' && s && typeof s.command === 'string' && s.command.trim() && s.enabled !== false)
    .map(([name, s]) => ({ name, command: s.command!.trim(), args: Array.isArray(s.args) ? s.args.map(String) : [], env: Object.fromEntries(Object.entries(s.env ?? {}).map(([k, v]) => [k, String(v)])) }));
}

export interface RunHandle {
  rt: AgentRuntime;
  key: string;
  agent: AgentId;
  /** the MCP servers of this run (Kurultay's, the user's), to give each new or resumed session */
  mcp: AcpMcpServerStdio[];
}

export const PKG_ROOT = fileURLToPath(new URL('../../..', import.meta.url));
/** Kurultay's MCP server (compiled next to this file's folder: dist/src/agents/kurultay-mcp.js) */
export const KURULTAY_MCP = fileURLToPath(new URL('./kurultay-mcp.js', import.meta.url));

/** how an agent starts Kurultay's MCP server for a run: the app's own Node, the gateway's address and the run's key */
export function kurultayMcpServer(toolsUrl: string, key: string): McpStdio {
  return {
    name: 'kurultay',
    command: process.execPath,
    args: [KURULTAY_MCP],
    env: { KURULTAY_TOOLS_URL: toolsUrl, KURULTAY_TOOLS_KEY: key, ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) },
  };
}

/**
 * Tests run the app with KURULTAY_TEST_AGENT=<script>: every agent id is then that scripted ACP
 * agent (test/scripted-acp-agent.ts), started with the app's own Node.
 */
export function testAgentSpec(id: AgentId, script: string): AgentSpec {
  return {
    id, title: `Test agent (${AGENTS[id].title})`, version: '1.0.0', acpMcp: true,
    bin: () => script,
    modelValue: (m) => m,
    prepare: (ctx) => ({
      command: process.execPath,
      args: [script],
      env: { ...ctx.fenceEnv, ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}), TEST_AGENT_BASE_URL: ctx.baseUrl, TEST_AGENT_KEY: ctx.apiKey, TEST_AGENT_HOME: join(ctx.home, 'test-agent'), TEST_AGENT_MODEL: 'auto' },
    }),
    interactive: (args) => [...args, '--interactive'],
    losesPictures: AGENTS[id].losesPictures,
    anew: AGENTS[id].anew,
    folder: AGENTS[id].folder,
    tellsFolder: AGENTS[id].tellsFolder,
    unixShell: AGENTS[id].unixShell,
    path: AGENTS[id].path,
    askPersonTool: AGENTS[id].askPersonTool,
    // what it says before it can start, and of earlier conversations it could not take over
    ready: async ({ home, say }) => {
      const at = join(home, 'test-agent', 'ready.json');
      const { says, left } = (existsSync(at) ? JSON.parse(readFileSync(at, 'utf8')) : {}) as { says?: string[]; left?: string };
      for (const x of says ?? []) say?.(x);
      return left ? { left } : {};
    },
    forget: ({ home, id: conversation }) => removeNamed(join(home, 'test-agent', 'sessions'), conversation, 1),
  };
}

/** A conversation that is over goes from the agent's own records (its folder for `cwd`): what was said in it, and the files that were attached */
export async function forgetConversation(agent: AgentId, cwd: string, id: string): Promise<void> {
  const home = agentHomeFor(cwd, agent);
  if (/^[\w-]{6,}$/.test(id) && existsSync(home)) await specFor(agent).forget?.({ home, installDir: join(agentsInstallRoot(PKG_ROOT), agent), id });
}

/** the spec of an agent as the app runs it (the tests' stand-in under KURULTAY_TEST_AGENT) */
export function specFor(agent: AgentId): AgentSpec {
  const script = process.env.KURULTAY_TEST_AGENT;
  return script ? testAgentSpec(agent, script) : AGENTS[agent];
}

/** is the agent's program there: in the package (vendor/agents, or the app's resources), or – one that is not in it – on this computer? */
export function agentInstalled(agent: AgentId): boolean {
  if (process.env.KURULTAY_TEST_AGENT) return true;
  const { program } = AGENTS[agent];
  if (program) return !!program();
  try {
    return existsSync(join(agentsInstallRoot(PKG_ROOT), agent, AGENTS[agent].bin()));
  } catch {
    return false;
  }
}

/**
 * The agent can take work: its program is in place, or the package's pack that has it is being unpacked now (the
 * first start of these agents – the work waits for it). The window offers what this says (the agents list).
 */
export function agentAvailable(agent: AgentId, pkgRoot = PKG_ROOT, home = kurultayHome()): boolean {
  if (process.env.KURULTAY_TEST_AGENT || AGENTS[agent].program) return agentInstalled(agent);
  try {
    // where the app runs it from: the pack's folder in this Kurultay home (see agentsInstallRoot)
    const pack = process.env.KURULTAY_AGENTS_DIR ? undefined : packInfo(pkgRoot);
    if (existsSync(join(pack ? unpackedDir(home, pack) : agentsInstallRoot(pkgRoot), agent, AGENTS[agent].bin()))) return true;
  } catch {
    /* not in place */
  }
  return agentsUnpacking(pkgRoot, home) && packHas(pkgRoot, agent);
}

/** where an agent's program is in the package */
export function agentPath(agent: AgentId): string {
  return join(agentsInstallRoot(PKG_ROOT), agent, AGENTS[agent].bin());
}

/**
 * The agent a piece of work runs on: the one chosen, or – when its program is not on this computer
 * (an antivirus removed it, or nobody installed it) – another one that is, so the work goes on. `missing`: why the
 * chosen one could not run, to be said where the work is shown.
 */
export function runnableAgent(wanted: AgentId): { agent: AgentId; missing?: string } {
  if (agentInstalled(wanted)) return { agent: wanted };
  const why = AGENTS[wanted].missing?.() ?? missingAgentText(AGENTS[wanted].title, agentPath(wanted));
  const other = AGENT_IDS.find((id) => id !== wanted && agentInstalled(id));
  return { agent: other ?? wanted, missing: why };
}

/** an agent that is not in the package is asked whether it starts here, before what runnableAgent says of it counts (`agents`: these, else all) */
export async function agentsAsked(agents: AgentId[] = AGENT_IDS, again = false): Promise<void> {
  if (!process.env.KURULTAY_TEST_AGENT) await Promise.all(agents.map(async (id) => AGENTS[id].asked?.(again)));
}

/** … the line that says it; `what`: "this session" */
export const otherAgent = (wanted: AgentId, agent: AgentId, what: string): string => `${AGENTS[wanted].title} cannot be used on this computer – ${what} goes on with ${AGENTS[agent].title}`;

/** how long the tools just read take to reach the agent (see toolsReady) */
const TOOLS_SETTLE_MS = 300;

export class AgentHost {
  readonly fence = new NetworkFence();
  private gateway?: LlmGateway;
  private readonly pool = new Map<string, Promise<RunHandle>>();
  /** the processes that started, by scope: whether the next run has to start one */
  private readonly started = new Map<string, RunHandle>();
  /** the starts by scope, and all that are not over yet */
  private readonly slots = new Map<string, Slot>();
  /** agent processes being ended (`end` is not waited for by the work it ended) */
  private readonly ending = new Map<Promise<void>, string>();
  private routerRef?: Router;
  /** the gateway's and the fence's start, once: every run that asks for the gateway meanwhile waits for it */
  private gatewayUp?: Promise<void>;

  constructor(readonly opts: AgentHostOptions) {}

  /**
   * The gateway, started on first use; its router follows the app's current one. Two runs that start at the same
   * moment (two reviews, a review and the queue) both wait for it to listen: one handed it before had port 0 – its
   * agent reached neither the models nor Kurultay's tools.
   */
  async gw(): Promise<LlmGateway> {
    const r = this.opts.router();
    if (!this.gateway) {
      const g = new LlmGateway(r, this.opts.bus, { ...(this.opts.holdIdleMs !== undefined ? { holdIdleMs: this.opts.holdIdleMs } : {}), ...(this.opts.slowMs !== undefined ? { firstByteMs: this.opts.slowMs, idleMs: this.opts.slowMs } : {}), ...(this.opts.retryMs !== undefined ? { retryMs: this.opts.retryMs } : {}) });
      this.gateway = g;
      const up = (async () => {
        await g.start();
        await this.fence.start();
      })();
      this.gatewayUp = up;
      // a start that failed is tried again by the next run
      up.catch(() => {
        if (this.gatewayUp !== up) return;
        this.gateway = undefined;
        this.gatewayUp = undefined;
      });
    } else if (r !== this.routerRef) this.gateway.setRouter(r);
    this.routerRef = r;
    const g = this.gateway;
    await this.gatewayUp;
    return g;
  }

  /**
   * The settings were saved or the models tested: the works that go on use the models as they are now from their next
   * request on, not only those that start later. (Settings that cannot be read change nothing for them.)
   */
  async follow(): Promise<void> {
    if (this.gateway) await this.gw().catch(() => undefined);
  }

  spec(agent: AgentId): AgentSpec {
    return specFor(agent);
  }

  /**
   * The agent process for a scope, started when needed (and again after it died). `label` names the
   * run in the gateway's events (the usage bars), `unattendedRoot` makes it a run nobody watches.
   */
  async run(agent: AgentId, scope: string, o: RunOptions): Promise<RunHandle> {
    o.signal?.throwIfAborted();
    try {
      return await abortable(this.ready(agent, scope, o), o.signal);
    } catch (e) {
      // (up already – the stop came in the same moment –: it serves the next message)
      if (o.signal?.aborted && !this.alive(agent, scope)) void this.end(agent, scope).catch(() => undefined);
      throw e;
    }
  }

  private async ready(agent: AgentId, scope: string, o: RunOptions): Promise<RunHandle> {
    const id = `${agent}|${scope}`;
    const have = this.pool.get(id);
    if (have) {
      const h = await have.catch(() => undefined);
      if (h?.rt.alive) {
        // (it was started a while ago: the models and what is known of them may be others by now)
        await this.follow();
        // the same process serves the next turn: its questions go to whoever asks now
        h.rt.opts.askPermission = o.askPermission;
        this.gateway?.setStuck(h.key, o.onStuck, o.onAnswer);
        return h;
      }
      if (h) this.opts.bus.info?.('agents', `${h.rt.spec.title} had stopped – starting it again`);
      this.pool.delete(id);
    }
    this.started.delete(id);
    const slot: Slot = {};
    const p = this.start(agent, o, slot);
    this.pool.set(id, p);
    this.slots.set(id, slot);
    p.then((h) => this.pool.get(id) === p && this.started.set(id, h), () => this.pool.get(id) === p && this.pool.delete(id));
    return p;
  }

  /** an agent process for the scope runs now: run() hands it over at once, nothing has to start */
  alive(agent: AgentId, scope: string): boolean {
    return this.started.get(`${agent}|${scope}`)?.rt.alive === true;
  }

  private async start(agent: AgentId, o: RunOptions, slot: Slot): Promise<RunHandle> {
    const g = await this.gw();
    if (slot.ended) throw new Error(`${this.spec(agent).title} was stopped before it started`);
    const spec = this.spec(agent);
    const alone = !!o.unattendedRoot || o.permissions === 'read-only';
    const key = g.issueKey({ purpose: o.purpose, label: o.label, cwd: o.cwd, ...(alone ? { alone } : {}), ...(o.tools?.length ? { tools: o.tools } : {}), ...(o.onStuck ? { onStuck: o.onStuck } : {}), ...(o.onAnswer ? { onAnswer: o.onAnswer } : {}) });
    // somebody watches: a sub-agent's questions reach them too, with Kurultay's tool where the agent has none for it
    const asks = !!spec.askPersonTool && !!o.askPermission && !o.unattendedRoot && o.permissions !== 'read-only';
    const mcp = [...(o.tools?.length || asks ? [kurultayMcpServer(g.toolsUrl, key)] : []), ...(o.mcpServers ?? [])];
    const rt = new AgentRuntime({
      agent, spec, cwd: o.cwd, clientVersion: this.opts.clientVersion,
      installDir: join(agentsInstallRoot(PKG_ROOT), agent),
      home: o.home ?? agentHomeFor(o.cwd, agent),
      baseUrl: g.baseUrl, apiKey: key, models: g.models(leastWindow(agent, o.permissions === 'read-only' ? 'review' : 'session')), fenceEnv: this.fence.env(),
      permissions: o.unattendedRoot ? 'auto' : (o.permissions ?? this.opts.permissions?.() ?? 'ask-commands'),
      unattendedRoot: o.unattendedRoot,
      unattended: alone,
      askPermission: o.askPermission,
      onMessage: (session, more) => g.messageGoes(key, session, more),
      onDone: (session, step) => g.stepDone(key, session, step),
      activity: () => g.activity(key),
      tooLong: (since) => g.tooLong(key, since),
      say: (text) => this.opts.bus.info?.('agents', text, { label: o.label }),
      window: () => g.windowFor(key),
      ...(this.opts.stuckMs !== undefined ? { stuckMs: this.opts.stuckMs } : {}),
      ...(this.opts.commandMs !== undefined ? { commandMs: this.opts.commandMs } : {}),
      ...(this.opts.stopMs !== undefined ? { stopMs: this.opts.stopMs } : {}),
      settings: this.opts.settings?.(agent),
      // agents that take MCP servers only from their settings file find Kurultay's there
      ...(mcp.length ? { mcpServers: mcp } : {}),
      ...(process.versions.electron ? { node: { command: process.execPath, env: { ELECTRON_RUN_AS_NODE: '1' } } } : {}),
    });
    slot.rt = rt;
    g.setAsked(key, (session) => rt.askedIn(session));
    g.setTurns(key, () => rt.running());
    if (asks) g.setTools(key, [...(o.tools ?? []), rt.askPersonTool()]);
    rt.on('exit', () => g.revokeKey(key));
    try {
      await rt.start();
    } catch (e) {
      g.revokeKey(key);
      await rt.close().catch(() => {});
      // (it did start when it was asked: the next work goes by what it says now)
      if (!slot.ended && !o.signal?.aborted) void agentsAsked([agent], true).catch(() => undefined);
      throw e;
    }
    return { rt, key, agent, mcp: mcp.map((m) => ({ name: m.name, command: m.command, args: m.args, env: Object.entries(m.env).map(([name, value]) => ({ name, value })) })) };
  }

  /**
   * The agent's own terminal interface in the terminal Kurultay runs in (kurultay tui): on
   * Kurultay's gateway and behind its network fence, with the user's Agent Core settings; the
   * agent asks its own questions. Resolves with its exit code.
   */
  async interactive(agent: AgentId, cwd: string, mcpServers: McpStdio[] = []): Promise<number> {
    const g = await this.gw();
    const spec = this.spec(agent);
    if (!spec.interactive) throw new Error(`${spec.title} has no terminal interface Kurultay can open`);
    const key = g.issueKey({ purpose: 'session', label: 'tui', cwd, ownScreen: true });
    const home = agentHomeFor(cwd, agent);
    const installDir = join(agentsInstallRoot(PKG_ROOT), agent);
    try {
      if (agentInstalled(agent)) await spec.ready?.({ home, installDir, say: (text) => this.opts.bus.info?.('agents', text) });
      const l = spec.prepare({
        installDir, home, cwd, baseUrl: g.baseUrl, apiKey: key, models: g.models().filter((m) => !windowOf(m.id)), fenceEnv: this.fence.env(),
        permissions: this.opts.permissions?.() ?? 'ask-commands', ownScreen: true, settings: this.opts.settings?.(agent), ...(mcpServers.length ? { mcpServers } : {}),
      });
      if (!existsSync(l.command)) throw new Error(missingAgentText(spec.title, l.command));
      const env: NodeJS.ProcessEnv = { ...agentEnv(process.env), npm_config_cache: join(home, 'npm-cache'), BUN_INSTALL_CACHE_DIR: join(home, 'bun-cache'), ...l.env };
      return await new Promise<number>((resolve, reject) => {
        const p = spawn(l.command, spec.interactive!(l.args), { cwd, env, stdio: 'inherit' });
        p.on('error', reject);
        p.on('exit', (code) => resolve(code ?? 1));
      });
    } finally {
      g.revokeKey(key);
    }
  }

  /** the label of a run's key changes (a session renamed, the issue of a run) */
  pin(h: RunHandle, model: string | undefined): void {
    this.gateway?.pin(h.key, model);
  }

  /** the run's next request to a model waits, and `onHeld` is told when it comes: its turn can stop between two steps */
  holdNext(h: RunHandle, onHeld: () => void): void {
    if (this.gateway) this.gateway.holdNext(h.key, onHeld);
    else onHeld();
  }

  /** the run's last answer was nothing but a tool call written as text (text-call.ts): its turn did not end with it */
  textCall(h: RunHandle): TextCall | undefined {
    return this.gateway?.textCall(h.key);
  }

  /** the run's last turn ended because its agent did the same steps again and again (Qwen Code takes its tools away then) */
  repeated(h: RunHandle): boolean {
    return !!this.gateway?.repeated(h.key);
  }

  /** how often a conversation of the run may use the agent's own tools (search, read) for one message; 0: it has none */
  limitLooks(h: RunHandle, session: string, most: number): void {
    this.gateway?.limitLooks(h.key, session, most);
    if (!most) h.rt.withoutTools.add(session);
  }

  /** the run's requests go on again (one that waited is answered that its turn was stopped) */
  releaseHeld(h: RunHandle): void {
    this.gateway?.releaseHeld(h.key);
  }

  /**
   * The run's agent has Kurultay's tools (a review's review_comment): waited for before its first message – an agent
   * that connects its MCP servers in the background (Qwen Code) sent its first request to the model without them.
   * At most `ms`; true when it has them.
   */
  async toolsReady(h: RunHandle, ms = 15_000): Promise<boolean> {
    if (!this.gateway) return true;
    const t0 = Date.now();
    const had = this.gateway.wasListed(h.key);
    const ok = await this.gateway.toolsListed(h.key, ms);
    // read just now: their answer is still on its way to the agent (through its MCP server) – a moment for it to
    // arrive before the message does (they come on two different pipes to the agent)
    if (ok && !had) await new Promise((r) => setTimeout(r, Math.min(TOOLS_SETTLE_MS, Math.max(0, ms - (Date.now() - t0)))));
    return ok;
  }

  /** before another session of the run opens: `toolsReady` waits for that session's reading of the tools, not the first one's */
  toolsAgain(h: RunHandle): void {
    this.gateway?.expectTools(h.key);
  }

  /** a run starts or ends its work: while it works, it is shown on its model (works share models) */
  active(h: RunHandle, on: boolean): void {
    this.gateway?.setActive(h.key, on);
  }

  /** the models working runs use now (router key → the labels of the runs on it); `except`: not this run's own */
  held(except?: RunHandle): Map<string, string[]> {
    return this.gateway?.held(except?.key) ?? new Map();
  }

  /**
   * Stop the agent process of a scope (a Jira issue done, a review done, a project closed). It is out of the pool at
   * once – a new run of the scope starts its own –, so its end need not be waited for (an agent that does not end by
   * itself is given up to 1.5 s): `close` waits for the ends still going on. One that still starts is ended too, not
   * waited for until it is up (an agent that hangs in its start took a minute). An end of the scope that goes on already
   * (its start was stopped) is waited for, too.
   */
  end(agent: AgentId, scope: string): Promise<void> {
    const id = `${agent}|${scope}`;
    const p = this.pool.get(id);
    this.pool.delete(id);
    this.started.delete(id);
    const slot = this.drop(id);
    const before = [...this.ending].filter(([, of]) => of === id).map(([x]) => x.catch(() => undefined));
    const done = (async () => {
      await slot?.rt?.close();
      await p?.catch(() => undefined);
      await Promise.all(before);
    })();
    this.ending.set(done, id);
    void done.catch(() => undefined).finally(() => this.ending.delete(done));
    return done;
  }

  private drop(id: string): Slot | undefined {
    const slot = this.slots.get(id);
    this.slots.delete(id);
    if (slot) slot.ended = true;
    return slot;
  }

  async close(): Promise<void> {
    const ids = [...this.slots.keys()];
    const all = [...this.pool.values()];
    this.pool.clear();
    this.started.clear();
    await Promise.all(ids.map(async (id) => this.drop(id)?.rt?.close()));
    await Promise.all(all.map((p) => p.catch(() => undefined)));
    await Promise.all([...this.ending.keys()].map((p) => p.catch(() => undefined)));
    // one still starting is closed once it listens (closed before, it would listen after the app closed)
    await this.gatewayUp?.catch(() => undefined);
    await this.gateway?.close();
    await this.fence.close();
  }
}

/** the agent chosen for a kind of work (Settings › Agent), OpenCode when none or an unknown one is set */
export function agentFor(choice: unknown): AgentId {
  return isAgentId(choice) ? choice : DEFAULT_AGENT;
}
