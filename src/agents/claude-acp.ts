/**
 * Claude Code as an agent Kurultay can speak with: this program is the agent's side of ACP (JSON-RPC over stdio, one message
 * a line), and behind each of its sessions works one Claude Code (claude-session.ts). Started by specs.ts with the app's
 * own Node, as Kurultay's MCP server is; what it has to know comes in KURULTAY_CLAUDE.
 */
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import type { AcpMcpServerStdio, AcpPermissionReply } from './acp.js';
import { usableVersion } from './claude-find.js';
import { ClaudeSession, TurnError } from './claude-session.js';
import { CLAUDE_WAY, RUN_KEY, type ClaudeWay } from './claude-settings.js';
import { hasConversation, saidIn } from './claude-store.js';
import { terminal } from './claude-terminal.js';

type Json = Record<string, unknown>;
interface Rpc { id?: number | string; method?: string; params?: Json; result?: Json; error?: Json }

const way = JSON.parse(process.env[CLAUDE_WAY] ?? '{}') as ClaudeWay;
const sessions = new Map<string, ClaudeSession>();
const waiting = new Map<number, (m: Rpc | undefined) => void>();
let next = 1;

/** what does not end by itself Kurultay ends after 1.5 s, with everything below it (acp.ts). When Kurultay is gone, this does */
const LAST_MS = 10_000;

const out = (m: Json): void => void process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);

/** ask Kurultay; none: the agent took the question back */
function request(method: string, params: Json, gone: AbortSignal): Promise<Rpc | undefined> {
  const id = next++;
  return new Promise((resolve) => {
    const back = (): void => {
      if (!waiting.delete(id)) return;
      out({ method: '$/cancel_request', params: { requestId: id } });
      resolve(undefined);
    };
    waiting.set(id, (m) => {
      gone.removeEventListener('abort', back);
      resolve(m);
    });
    gone.addEventListener('abort', back, { once: true });
    out({ id, method, params });
  });
}

function open(id: string, p: Json): ClaudeSession {
  const s = new ClaudeSession(way, id, String(p.cwd), (p.mcpServers as AcpMcpServerStdio[] | undefined) ?? [], {
    tell: (update) => out({ method: 'session/update', params: { sessionId: id, update } }),
    ask: async (req, gone): Promise<AcpPermissionReply> => {
      const r = (await request('session/request_permission', { sessionId: id, ...req }, gone))?.result as { outcome?: AcpPermissionReply; answers?: Record<string, string> } | undefined;
      return r?.outcome ? { ...r.outcome, ...(r.answers ? { answers: r.answers } : {}) } : { outcome: 'cancelled' };
    },
    log: (text) => void process.stderr.write(text),
  });
  sessions.set(id, s);
  return s;
}

const need = (p: Json): ClaudeSession => {
  const s = sessions.get(String(p.sessionId));
  if (!s) throw new Error(`no such session: ${String(p.sessionId)}`);
  return s;
};
const about = (s: ClaudeSession): Json => ({ configOptions: [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: s.modelId, options: way.models.map((m) => ({ value: m.id, name: m.id })) }] });

async function answer(method: string, p: Json): Promise<Json> {
  switch (method) {
    case 'initialize': {
      const version = await usableVersion(way.bin);
      return {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, promptCapabilities: { image: true }, mcpCapabilities: { http: false, sse: false } },
        agentInfo: { name: 'claude-code', title: 'Claude Code', version },
        authMethods: [],
      };
    }
    case 'session/new': {
      const s = open(randomUUID(), p);
      try {
        await s.up();
      } catch (e) {
        sessions.delete(s.id);
        throw e;
      }
      return { sessionId: s.id, ...about(s) };
    }
    case 'session/load': {
      const id = String(p.sessionId);
      if (!/^[\w-]{6,80}$/.test(id) || !hasConversation(way.home, id)) throw new Error(`Session not found: ${id}`);
      await sessions.get(id)?.close();
      const s = open(id, p);
      // what was asked in it, so that it is not lost when the conversation is shortened (driver.ts)
      for (const text of saidIn(way.home, id)) out({ method: 'session/update', params: { sessionId: id, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text } } } });
      try {
        await s.up();
      } catch (e) {
        sessions.delete(id);
        throw e;
      }
      return about(s);
    }
    case 'session/set_config_option': {
      const s = need(p);
      if (p.configId === 'model') await s.setModel(String(p.value));
      return about(s);
    }
    case 'session/prompt': {
      const parts = (p.prompt as Json[] | undefined) ?? [];
      const text = parts.filter((x) => x.type === 'text').map((x) => String(x.text)).join('\n');
      return { ...(await need(p).prompt(text, parts.filter((x) => x.type === 'image').map((x) => ({ mimeType: String(x.mimeType), data: String(x.data) })))) };
    }
    default: throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
  }
}

function serve(): void {
  const lines = createInterface({ input: process.stdin });
  lines.on('line', (line) => {
    let m: Rpc;
    try {
      m = JSON.parse(line) as Rpc;
    } catch {
      return;
    }
    if (!m.method) {
      const w = waiting.get(Number(m.id));
      waiting.delete(Number(m.id));
      w?.(m);
      return;
    }
    const p = m.params ?? {};
    if (m.method === 'session/cancel') return void sessions.get(String(p.sessionId))?.cancel();
    if (m.id === undefined) return;
    answer(m.method, p).then((result) => out({ id: m.id, result }), (e: Error & { code?: number }) => {
      const t = e instanceof TurnError ? e : undefined;
      // (one whose program ended may never have read the message: no answer of the agent, which has a number – driver.ts)
      out({ id: m.id, error: { ...(t?.gone ? {} : { code: e.code ?? -32603 }), message: e.message, ...(t?.data ? { data: t.data } : {}) } });
    });
  });
  // Kurultay closes it, or is gone: nothing it started stays
  lines.on('close', () => void Promise.all([...sessions.values()].map((s) => s.close(LAST_MS).catch(() => undefined))).then(() => process.exit(0)));
  // (nobody reads any more: it still has to end what it started)
  for (const s of [process.stdout, process.stderr]) s.on('error', () => undefined);
}

if (process.argv.includes('--terminal')) {
  terminal(way, process.env[RUN_KEY]).then((code) => process.exit(code), (e: Error) => {
    process.stderr.write(`${e.message}\n`);
    process.exit(1);
  });
} else serve();
