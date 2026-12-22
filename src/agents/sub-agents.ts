/**
 * OpenCode's sub-agents. OpenCode runs each one in a session of its own, and its ACP side only passes on what
 * belongs to a session the client opened: what a sub-agent asks (a permission) and does (its steps) is dropped –
 * neither passed on nor refused –, so the sub-agent waited for ever and the turn with it (OpenCode 1.19.6).
 * The same process also serves OpenCode's own HTTP interface on 127.0.0.1. Kurultay reads its event stream beside
 * ACP, knows a sub-agent by its parent session, and hands what it asks and does to the session the person sees.
 */
import { randomBytes } from 'node:crypto';
import { createServer, type AddressInfo } from 'node:net';
import type { AcpContent, AcpUpdate } from './acp.js';

/** where an agent process serves its own interface, and the password only this run knows */
export interface SideChannel { port: number; password: string }

/** a free port of this computer and a new password */
export async function newSideChannel(): Promise<SideChannel> {
  const s = createServer();
  const port = await new Promise<number>((resolve, reject) => {
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => resolve((s.address() as AddressInfo).port));
  });
  await new Promise<void>((r) => s.close(() => r()));
  return { port, password: randomBytes(24).toString('hex') };
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x) : []);

export type SubAgentReply = 'once' | 'always' | 'reject';

export interface SubAgentHooks {
  /** a session Kurultay opened with the agent (the one a sub-agent works for) */
  isOwn(sessionId: string): boolean;
  /** a sub-agent did a step: as the agent reports its own */
  onUpdate(own: string, update: AcpUpdate): void;
  /** a sub-agent asks for a step: answered as when the agent asks for it itself */
  onPermission(own: string, toolCall: AcpUpdate): Promise<SubAgentReply>;
  /** the agent or a sub-agent asks the person: an answer per question, or none (nobody to ask, declined) */
  onQuestion(own: string, toolCall: AcpUpdate, questions: Json[]): Promise<string[] | undefined>;
}

const KIND: Record<string, string> = { bash: 'execute', shell: 'execute', webfetch: 'fetch', edit: 'edit', write: 'edit', patch: 'edit', apply_patch: 'edit', read: 'read', grep: 'search', glob: 'search', list: 'search', task: 'think' };
const kindOf = (tool: string): string => KIND[tool.toLowerCase()] ?? 'other';

/** the folder or file a pattern of a permission stands for ("/x/y/*" → "/x/y") */
const patternPath = (p: string): string => p.replace(/[\\/]\*+$/, '') || p;

/**
 * What a permission request of a sub-agent is about, as an ACP tool call. Its files are always named: a rule that
 * allows a step because all its files are in the project must not see a step with none.
 */
export function permissionCall(p: Json, stepId: (session: string, call: string) => string): AcpUpdate {
  const name = str(p.permission) ?? 'other';
  const meta = obj(p.metadata);
  const kind = kindOf(name);
  const files = (Array.isArray(meta.files) ? meta.files : []).map(obj).flatMap((f) => [str(f.filePath), str(f.movePath)]);
  const named = [str(meta.filePath) ?? str(meta.filepath), str(meta.path), str(meta.parentDir), ...strs(meta.directories), ...files].filter((x): x is string => !!x);
  const paths = kind === 'execute' ? [] : named.length ? named : kind === 'search' ? [] : strs(p.patterns).map(patternPath);
  const command = str(meta.command) ?? (kind === 'execute' ? strs(p.patterns)[0] : undefined);
  const call = str(obj(p.tool).callID) ?? String(p.id);
  return {
    sessionUpdate: 'tool_call',
    toolCallId: stepId(String(p.sessionID), call),
    title: command ?? paths[0] ?? str(meta.pattern) ?? str(meta.url) ?? name,
    kind,
    rawInput: command ? { ...meta, command } : meta,
    locations: [...new Set(paths)].map((path) => ({ path })),
  };
}

/** a tool step of a sub-agent (OpenCode's message part) as an ACP update */
export function stepUpdate(part: Json, stepId: (session: string, call: string) => string): AcpUpdate | undefined {
  const tool = str(part.tool);
  const call = str(part.callID);
  if (part.type !== 'tool' || !tool || !call) return undefined;
  const st = obj(part.state);
  const input = obj(st.input);
  const kind = kindOf(tool);
  const status = st.status === 'completed' ? 'completed' : st.status === 'error' ? 'failed' : st.status === 'running' ? 'in_progress' : 'pending';
  const path = str(input.filePath) ?? str(input.filepath) ?? str(input.path);
  const content: AcpContent[] = [];
  const text = status === 'failed' ? str(st.error) : str(st.output);
  if (text) content.push({ type: 'content', content: { type: 'text', text } });
  const now = typeof input.newString === 'string' ? input.newString : input.content;
  if (status === 'completed' && kind === 'edit' && path && typeof now === 'string') content.push({ type: 'diff', path, oldText: typeof input.oldString === 'string' ? input.oldString : null, newText: now });
  return {
    sessionUpdate: 'tool_call_update',
    toolCallId: stepId(String(part.sessionID), call),
    title: (kind === 'execute' ? str(input.command) : undefined) ?? str(st.title) ?? tool,
    kind,
    status,
    rawInput: input,
    ...(path && kind !== 'execute' ? { locations: [{ path }] } : {}),
    ...(content.length ? { content } : {}),
  };
}

const RETRY_MS = 500;

export class SubAgents {
  /** sub-agent session → the session it was started from (another sub-agent's, or one of Kurultay's) */
  private readonly parents = new Map<string, string>();
  /** permission requests and questions being answered (the stream and the look after a reconnect may both name one) */
  private readonly answering = new Set<string>();
  private readonly ctl = new AbortController();

  constructor(private readonly side: SideChannel, private readonly hooks: SubAgentHooks) {}

  /** Reads the events from now on; resolves when they come, throws when they do not within `ms`. */
  async start(ms = 15_000): Promise<void> {
    const end = Date.now() + ms;
    for (;;) {
      this.ctl.signal.throwIfAborted();
      const body = await this.connect(Math.max(1, end - Date.now())).catch(() => undefined);
      if (body) {
        void this.follow(body);
        return;
      }
      if (Date.now() >= end) throw new Error('the agent\'s own interface did not answer');
      await this.pause(100);
    }
  }

  close(): void {
    this.ctl.abort();
  }

  private pause(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms));
  }

  private request(path: string, init: { method?: string; body?: unknown; directory?: string; signal?: AbortSignal } = {}): Promise<Response> {
    const q = init.directory ? `${path.includes('?') ? '&' : '?'}directory=${encodeURIComponent(init.directory)}` : '';
    return fetch(`http://127.0.0.1:${this.side.port}${path}${q}`, {
      method: init.method ?? 'GET',
      headers: { authorization: `Basic ${Buffer.from(`opencode:${this.side.password}`).toString('base64')}`, ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      signal: init.signal ?? this.ctl.signal,
    });
  }

  /** the event stream, once it is open (the time limit is for opening it only) */
  private async connect(ms: number): Promise<ReadableStream<Uint8Array>> {
    const c = new AbortController();
    const stop = () => c.abort();
    this.ctl.signal.addEventListener('abort', stop, { once: true });
    const t = setTimeout(stop, ms);
    try {
      const r = await this.request('/global/event', { signal: c.signal });
      if (!r.ok || !r.body) {
        await r.body?.cancel().catch(() => undefined);
        throw new Error(`HTTP ${r.status}`);
      }
      return r.body;
    } finally {
      clearTimeout(t);
    }
  }

  /** reads the stream; one that ends is opened again, and what was asked meanwhile is looked up */
  private async follow(first: ReadableStream<Uint8Array>): Promise<void> {
    let body: ReadableStream<Uint8Array> | undefined = first;
    while (!this.ctl.signal.aborted) {
      if (body) await this.read(body).catch(() => undefined);
      if (this.ctl.signal.aborted) return;
      await this.pause(RETRY_MS);
      body = await this.connect(5000).catch(() => undefined);
      if (body) void this.catchUp();
    }
  }

  private async read(body: ReadableStream<Uint8Array>): Promise<void> {
    const dec = new TextDecoder();
    let buf = '';
    for await (const c of body as unknown as AsyncIterable<Uint8Array>) {
      buf += dec.decode(c, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const l of lines) {
        if (!l.startsWith('data:')) continue;
        let m: Json;
        try { m = obj(JSON.parse(l.slice(5))); } catch { continue; }
        this.onEvent(obj(m.payload), str(m.directory));
      }
    }
  }

  private readonly directories = new Set<string>();

  private async catchUp(): Promise<void> {
    for (const directory of this.directories) {
      const open = async (path: string): Promise<Json[]> => {
        const list = await this.request(path, { directory }).then((r) => (r.ok ? r.json() : []), () => []) as unknown;
        return (Array.isArray(list) ? list : []).map(obj);
      };
      for (const p of await open('/permission')) void this.asked(p, directory);
      for (const q of await open('/question')) void this.question(q, directory);
    }
  }

  /** the session of Kurultay's a sub-agent works for (undefined: not a sub-agent, or not known) */
  private own(session: string): string | undefined {
    const seen = new Set<string>();
    let at = this.parents.get(session);
    while (at && !seen.has(at)) {
      if (this.hooks.isOwn(at)) return at;
      seen.add(at);
      at = this.parents.get(at);
    }
    return undefined;
  }

  /** as `own`; a session whose start was missed (the stream was away) is looked up */
  private async ownOf(session: string, directory?: string): Promise<string | undefined> {
    for (let at: string | undefined = session, n = 0; at && n < 10 && !this.hooks.isOwn(at); at = this.parents.get(at), n++) {
      if (this.parents.has(at)) continue;
      const info = obj(await this.request(`/session/${encodeURIComponent(at)}`, { directory }).then((r) => (r.ok ? r.json() : {}), () => ({})));
      const parent = str(info.parentID);
      if (parent) this.parents.set(at, parent);
    }
    return this.own(session);
  }

  // a model may number the calls of each conversation from 0: the session makes the id one of its own
  private readonly stepId = (session: string, call: string): string => `${session}:${call}`;

  private onEvent(e: Json, directory?: string): void {
    const p = obj(e.properties);
    if (directory) this.directories.add(directory);
    if (e.type === 'session.created') {
      const info = obj(p.info);
      const id = str(info.id);
      const parent = str(info.parentID);
      if (id && parent) this.parents.set(id, parent);
    } else if (e.type === 'session.deleted') {
      this.parents.delete(str(obj(p.info).id) ?? str(p.sessionID) ?? '');
    } else if (e.type === 'message.part.updated') {
      const part = obj(p.part);
      const own = this.own(str(part.sessionID) ?? '');
      const u = own ? stepUpdate(part, this.stepId) : undefined;
      if (own && u) this.hooks.onUpdate(own, u);
    } else if (e.type === 'permission.asked') {
      void this.asked(p, directory);
    } else if (e.type === 'question.asked') {
      void this.question(p, directory);
    }
  }

  private async asked(p: Json, directory?: string): Promise<void> {
    const id = str(p.id);
    const session = str(p.sessionID);
    // the agent's own requests come over ACP
    if (!id || !session || this.hooks.isOwn(session) || this.answering.has(id)) return;
    this.answering.add(id);
    try {
      const own = await this.ownOf(session, directory);
      // nobody to ask for it: refused, never left open
      const reply = own ? await this.hooks.onPermission(own, permissionCall(p, this.stepId)).catch((): SubAgentReply => 'reject') : 'reject';
      await this.answer(`/permission/${encodeURIComponent(id)}/reply`, { reply }, directory);
    } finally {
      this.answering.delete(id);
    }
  }

  /** a question to the person, a sub-agent's or the agent's own (ACP carries neither): never left open */
  private async question(p: Json, directory?: string): Promise<void> {
    const id = str(p.id);
    const session = str(p.sessionID);
    if (!id || !session || this.answering.has(id)) return;
    this.answering.add(id);
    try {
      const own = this.hooks.isOwn(session) ? session : await this.ownOf(session, directory);
      const questions = (Array.isArray(p.questions) ? p.questions : []).map(obj);
      const call: AcpUpdate = { sessionUpdate: 'tool_call', toolCallId: this.stepId(session, str(obj(p.tool).callID) ?? id), title: str(questions[0]?.question) ?? 'question', kind: 'other', rawInput: { questions } };
      const answers = own && questions.length ? await this.hooks.onQuestion(own, call, questions.map((q) => ({ ...q, multiSelect: q.multiple === true }))).catch(() => undefined) : undefined;
      if (answers) await this.answer(`/question/${encodeURIComponent(id)}/reply`, { answers: answers.map((a) => [a]) }, directory);
      else await this.answer(`/question/${encodeURIComponent(id)}/reject`, {}, directory);
    } finally {
      this.answering.delete(id);
    }
  }

  /** an answer that does not arrive leaves the sub-agent waiting: sent again a few times */
  private async answer(path: string, body: unknown, directory?: string): Promise<void> {
    for (let i = 0; i < 5 && !this.ctl.signal.aborted; i++) {
      const r = await this.request(path, { method: 'POST', body, directory }).catch(() => undefined);
      await r?.body?.cancel().catch(() => undefined);
      // 404: it was answered, or its turn is over
      if (r && (r.ok || r.status === 404)) return;
      await this.pause(200 * (i + 1));
    }
  }
}
