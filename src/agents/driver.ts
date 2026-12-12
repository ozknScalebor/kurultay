/**
 * AgentRuntime: one running ready-made agent (an ACP process) and its sessions.
 * Turns ACP notifications into a small set of agent events the desktop service and the CLI draw:
 * message text, thoughts, tool steps, plan/todo, usage, permission requests.
 */
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { AcpClient, contentText, type AcpInitResult, type AcpMcpServerStdio, type AcpPermissionOutcome, type AcpPermissionRequest, type AcpSessionInfo, type AcpStopReason, type AcpUpdate } from './acp.js';
import { withoutProxies } from './fence.js';
import { AGENTS, type AgentId, type AgentSpec, type LaunchContext, type PermissionPolicy } from './specs.js';

export type ToolKind = 'read' | 'edit' | 'delete' | 'move' | 'search' | 'execute' | 'think' | 'fetch' | 'other';

export interface ToolStep {
  id: string;
  title: string;
  kind: ToolKind;
  status: 'pending' | 'in_progress' | 'completed' | 'failed';
  /** files the step touches, when the agent says so */
  paths: string[];
  input?: unknown;
  output?: string;
  /** file changes the agent reported with the step (ACP diff content) */
  diffs?: Array<{ path: string; oldText?: string | null; newText: string }>;
}

export type AgentEvent =
  | { type: 'text'; text: string }
  | { type: 'thought'; text: string }
  | { type: 'tool'; step: ToolStep }
  | { type: 'plan'; entries: Array<{ content: string; status: string }> }
  | { type: 'usage'; used?: number; size?: number }
  | { type: 'user'; text: string }
  | { type: 'other'; update: AcpUpdate };

/** a permission request as Kurultay shows it: the step and what the user may answer */
export interface PermissionAsk {
  sessionId: string;
  step: ToolStep;
  options: Array<{ id: string; label: string; kind: string }>;
}
/** 'allow' | 'always' | 'reject', or a specific option id */
export type PermissionAnswer = 'allow' | 'always' | 'reject' | { optionId: string };

export interface RuntimeOptions extends LaunchContext {
  agent: AgentId;
  /** tests: a spec of their own instead of the bundled agent's */
  spec?: AgentSpec;
  /** working folder of the agent process (each session names its own folder) */
  cwd: string;
  clientVersion: string;
  /** asks the user; default: reject. Not called for actions the policy already allows. */
  askPermission?: (ask: PermissionAsk) => Promise<PermissionAnswer>;
  /** folders the agent may read without asking (Kurultay's skills for the project) */
  readRoots?: string[];
  /** a folder an unattended run may write in: edits inside it are allowed, anything else is refused without asking */
  unattendedRoot?: string;
}

const KINDS: ToolKind[] = ['read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch', 'other'];

/** best-effort tool kind: ACP `kind`, else from the title (Goose reports writes as `other`) */
export function toolKind(u: Pick<AcpUpdate, 'kind' | 'title'>): ToolKind {
  if (u.kind && KINDS.includes(u.kind as ToolKind) && u.kind !== 'other') return u.kind as ToolKind;
  const t = (u.title ?? '').toLowerCase();
  if (/^(write|edit|apply_patch|patch|str_replace|create|writefile|text_editor)\b/.test(t)) return 'edit';
  if (/^(shell|bash|run_commands?|run_shell_command|execute|terminal)\b/.test(t)) return 'execute';
  if (/^(read|read_files?|view|cat)\b/.test(t)) return 'read';
  // looking around (Goose's tree and analyze, a directory listing): read-only, like a search
  if (/^(grep|glob|search|find|list|list_dir|ls|tree|analyze)\b/.test(t)) return 'search';
  return 'other';
}

export function stepPaths(u: AcpUpdate): string[] {
  const out = new Set<string>();
  for (const l of u.locations ?? []) if (l?.path) out.add(l.path);
  const content = Array.isArray(u.content) ? u.content : u.content ? [u.content] : [];
  for (const c of content) if (c?.type === 'diff' && typeof c.path === 'string') out.add(c.path);
  const raw = u.rawInput as Record<string, unknown> | undefined;
  if (raw && typeof raw === 'object') {
    for (const k of ['filePath', 'file_path', 'path', 'absolute_path']) if (typeof raw[k] === 'string') out.add(raw[k] as string);
    // several files at once (Cline's read_files {files: [{path}]}, a list of paths)
    for (const k of ['files', 'paths', 'file_paths']) {
      const list = raw[k];
      if (Array.isArray(list)) for (const f of list) {
        const p = typeof f === 'string' ? f : f && typeof f === 'object' ? (f as Record<string, unknown>).path : undefined;
        if (typeof p === 'string' && p) out.add(p);
      }
    }
    // a patch names its files: "*** Update File: <path>" (apply_patch), "+++ b/<path>" (a unified diff)
    for (const k of ['input', 'patch', 'diff']) {
      const t = raw[k];
      if (typeof t !== 'string') continue;
      for (const m of t.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+?)\s*$/gm)) out.add(m[1]);
      for (const m of t.matchAll(/^\+\+\+ (?:b\/)?(.+?)\s*$/gm)) if (m[1] !== '/dev/null') out.add(m[1]);
    }
  }
  return [...out];
}

function stepDiffs(u: AcpUpdate): ToolStep['diffs'] {
  const content = Array.isArray(u.content) ? u.content : u.content ? [u.content] : [];
  const d = content.filter((c) => c?.type === 'diff' && typeof c.path === 'string' && typeof c.newText === 'string').map((c) => ({ path: c.path as string, oldText: (c.oldText as string | null | undefined) ?? null, newText: c.newText as string }));
  return d.length ? d : undefined;
}

export class AgentRuntime extends EventEmitter<{ event: [sessionId: string, ev: AgentEvent]; exit: [code: number | null]; stderr: [string] }> {
  readonly spec: AgentSpec;
  private client?: AcpClient;
  private steps = new Map<string, ToolStep>();
  private turnsRunning = new Set<string>();
  /** the folder each session works in (permissions are judged against it) */
  private cwds = new Map<string, string>();
  init?: AcpInitResult;

  constructor(readonly opts: RuntimeOptions) {
    super();
    this.spec = opts.spec ?? AGENTS[opts.agent];
  }

  get alive(): boolean {
    return !!this.client?.alive;
  }

  get policy(): PermissionPolicy {
    return this.opts.permissions;
  }

  /** start the agent process and run the ACP handshake */
  async start(): Promise<AcpInitResult> {
    const launch = this.spec.prepare(this.opts);
    if (!existsSync(launch.command)) throw new Error(`${this.spec.title} is not installed (${launch.command})`);
    // the machine's proxy settings are dropped (the fence's take their place); package managers an agent
    // may start on its own keep their caches in the agent's folder, not in the user's home
    const env: NodeJS.ProcessEnv = { ...withoutProxies(process.env), npm_config_cache: join(this.opts.home, 'npm-cache'), BUN_INSTALL_CACHE_DIR: join(this.opts.home, 'bun-cache'), ...launch.env };
    const c = new AcpClient({ command: launch.command, args: launch.args, cwd: this.opts.cwd, env });
    c.onPermission = (req) => this.onPermission(req);
    c.on('update', (sid, u) => this.onUpdate(sid, u));
    c.on('stderr', (d) => this.emit('stderr', d));
    c.on('exit', (code) => this.emit('exit', code));
    c.start();
    this.client = c;
    this.init = await c.initialize(this.opts.clientVersion);
    return this.init;
  }

  private need(): AcpClient {
    if (!this.client?.alive) throw new Error(`${this.spec.title} is not running`);
    return this.client;
  }

  private mcp(servers: AcpMcpServerStdio[]): AcpMcpServerStdio[] {
    return this.spec.acpMcp ? servers : [];
  }

  async newSession(cwd: string, mcpServers: AcpMcpServerStdio[] = []): Promise<AcpSessionInfo> {
    const s = await this.need().newSession(cwd, this.mcp(mcpServers));
    this.cwds.set(s.sessionId, cwd);
    return s;
  }

  /** a session this process opened or resumed */
  has(sessionId: string): boolean {
    return this.cwds.has(sessionId);
  }

  get canLoad(): boolean {
    return !!this.init?.agentCapabilities?.loadSession;
  }

  /** resume an earlier agent session (its history is replayed as `user`/`text`/`tool` events) */
  async loadSession(sessionId: string, cwd: string, mcpServers: AcpMcpServerStdio[] = []): Promise<void> {
    if (!this.canLoad) throw new Error(`${this.spec.title} cannot resume sessions`);
    this.cwds.set(sessionId, cwd);
    await this.need().loadSession(sessionId, cwd, this.mcp(mcpServers));
  }

  /** one turn; events arrive on 'event' while it runs */
  async prompt(sessionId: string, text: string): Promise<AcpStopReason> {
    this.turnsRunning.add(sessionId);
    try {
      const r = await this.need().prompt(sessionId, text);
      return r.stopReason;
    } finally {
      this.turnsRunning.delete(sessionId);
    }
  }

  cancel(sessionId: string): void {
    this.client?.cancel(sessionId);
  }

  /** pin the session to a gateway model (`auto`, `fast` or a model id) */
  async setModel(sessionId: string, modelId: string): Promise<void> {
    await this.need().setConfigOption(sessionId, 'model', this.spec.modelValue(modelId));
  }

  async close(): Promise<void> {
    await this.client?.close();
    this.spec.stopHelpers?.(this.opts.home);
  }

  private onUpdate(sid: string, u: AcpUpdate): void {
    const emit = (ev: AgentEvent): boolean => this.emit('event', sid, ev);
    switch (u.sessionUpdate) {
      case 'agent_message_chunk': { const t = contentText(u.content); if (t) emit({ type: 'text', text: t }); return; }
      case 'agent_thought_chunk': { const t = contentText(u.content); if (t) emit({ type: 'thought', text: t }); return; }
      case 'user_message_chunk': { const t = contentText(u.content); if (t) emit({ type: 'user', text: t }); return; }
      case 'tool_call':
      case 'tool_call_update': {
        const id = u.toolCallId ?? `t${this.steps.size}`;
        const prev = this.steps.get(id);
        const step: ToolStep = {
          id,
          title: u.title ?? prev?.title ?? 'tool',
          kind: u.kind || u.title ? toolKind({ kind: u.kind ?? prev?.kind, title: u.title ?? prev?.title }) : prev?.kind ?? 'other',
          status: (u.status as ToolStep['status']) ?? prev?.status ?? 'pending',
          paths: [...new Set([...(prev?.paths ?? []), ...stepPaths(u)])],
          input: u.rawInput ?? prev?.input,
          output: u.content ? contentText(u.content) || prev?.output : prev?.output,
          diffs: stepDiffs(u) ?? prev?.diffs,
        };
        this.steps.set(id, step);
        emit({ type: 'tool', step });
        return;
      }
      case 'plan': emit({ type: 'plan', entries: (u.entries ?? []).map((e) => ({ content: e.content, status: e.status })) }); return;
      case 'usage_update': emit({ type: 'usage', used: Number(u.used ?? NaN) || undefined, size: Number(u.size ?? NaN) || undefined }); return;
      default: emit({ type: 'other', update: u });
    }
  }

  private async onPermission(req: AcpPermissionRequest): Promise<AcpPermissionOutcome> {
    // the step the request is about, as the agent reported it (Qwen Code titles the request with the arguments only)
    const known = req.toolCall.toolCallId ? this.steps.get(req.toolCall.toolCallId) : undefined;
    const step: ToolStep = { id: req.toolCall.toolCallId ?? 'perm', title: req.toolCall.title ?? known?.title ?? 'tool', kind: req.toolCall.kind || !known ? toolKind(req.toolCall) : known.kind, status: 'pending', paths: [...new Set([...stepPaths(req.toolCall), ...(known?.paths ?? [])])], input: req.toolCall.rawInput ?? known?.input };
    const pick = (kind: string): AcpPermissionOutcome => {
      const o = req.options.find((x) => x.kind === kind) ?? (kind.startsWith('allow') ? req.options.find((x) => x.kind.startsWith('allow')) : req.options.find((x) => x.kind.startsWith('reject')));
      return o ? { outcome: 'selected', optionId: o.optionId } : { outcome: 'cancelled' };
    };
    if (!this.turnsRunning.has(req.sessionId)) return { outcome: 'cancelled' };
    // Kurultay's own MCP tools (review findings, Jira) only record things in Kurultay: never asked
    if (isKurultayTool(step.title) || (known && isKurultayTool(known.title))) return pick('allow_once');
    // reading the skills Kurultay pointed the agent at
    if ((step.kind === 'read' || step.kind === 'search') && step.paths.length && step.paths.every((p) => (this.opts.readRoots ?? []).some((r) => isInside(p, r)))) return pick('allow_once');
    // read only (a review): reading in the session's folder, nothing else – and nobody is asked
    if (this.opts.permissions === 'read-only') {
      const inside = step.paths.every((p) => isInside(p, this.cwds.get(req.sessionId) ?? this.opts.cwd));
      return pick((step.kind === 'read' || step.kind === 'search' || step.kind === 'think') && inside ? 'allow_once' : 'reject_once');
    }
    // unattended runs (Jira): edits inside the work folder and its commands are allowed, nothing else
    if (this.opts.unattendedRoot) {
      const inside = step.paths.every((p) => isInside(p, this.opts.unattendedRoot!));
      if ((step.kind === 'edit' || step.kind === 'delete' || step.kind === 'move' || step.kind === 'read' || step.kind === 'search') && inside) return pick('allow_once');
      if (step.kind === 'execute') return pick('allow_once');
      return pick('reject_once');
    }
    if (this.opts.permissions === 'auto') return pick('allow_once');
    if (this.opts.permissions === 'ask-commands' && (step.kind === 'edit' || step.kind === 'read' || step.kind === 'search') && step.paths.every((p) => isInside(p, this.cwds.get(req.sessionId) ?? this.opts.cwd))) return pick('allow_once');
    const ask = this.opts.askPermission;
    if (!ask) return pick('reject_once');
    const answer = await ask({ sessionId: req.sessionId, step, options: req.options.map((o) => ({ id: o.optionId, label: o.name, kind: o.kind })) });
    if (typeof answer === 'object') return { outcome: 'selected', optionId: answer.optionId };
    return pick(answer === 'allow' ? 'allow_once' : answer === 'always' ? 'allow_always' : 'reject_once');
  }
}

/** a step that calls a tool of the Kurultay MCP server (agents name it kurultay_x, kurultay__x, "kurultay: x" or "x (kurultay MCP Server)") */
export function isKurultayTool(title: string): boolean {
  return /^kurultay(_|:|\s|-)/i.test(title.trim()) || /\(kurultay mcp server\)$/i.test(title.trim());
}

/** is p (absolute, or relative to root) inside root? */
export function isInside(p: string, root: string): boolean {
  const norm = (x: string): string => { const s = x.replace(/\\/g, '/').replace(/\/+$/, ''); return process.platform === 'win32' ? s.toLowerCase() : s; };
  const abs = /^([a-zA-Z]:)?[\\/]/.test(p) ? p : join(root, p);
  const a = norm(abs);
  const r = norm(root);
  return a === r || a.startsWith(r + '/');
}

/** where the bundled agents are installed: KURULTAY_AGENTS_DIR (the desktop app sets it), else vendor/agents next to the package */
export function agentsInstallRoot(pkgRoot: string): string {
  return process.env.KURULTAY_AGENTS_DIR || join(pkgRoot, 'vendor', 'agents');
}
