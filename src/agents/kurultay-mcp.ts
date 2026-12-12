/**
 * Kurultay's own MCP server for the bundled agents (stdio, one JSON-RPC message per line).
 * It holds no tools of its own: it asks the Kurultay gateway which tools this agent run has
 * (`GET <url>` with the run's key) and forwards every call there (`POST <url>/call`). The tools
 * only record things in Kurultay (a review finding, …), so the agent is never asked about them.
 *
 * Started by the agent with KURULTAY_TOOLS_URL and KURULTAY_TOOLS_KEY in its environment.
 * Plain `http` (not fetch): it never goes through the proxy variables the network fence sets.
 */
import { request } from 'node:http';
import { createInterface } from 'node:readline';

const URL_ = process.env.KURULTAY_TOOLS_URL ?? '';
const KEY = process.env.KURULTAY_TOOLS_KEY ?? '';

interface Rpc { jsonrpc?: string; id?: number | string; method: string; params?: Record<string, unknown> }

function call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ status: number; data: unknown }> {
  return new Promise((resolve, reject) => {
    const u = new URL(URL_ + path);
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = request(
      { hostname: u.hostname, port: u.port, path: u.pathname, method, headers: { authorization: `Bearer ${KEY}`, ...(payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {}) } },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (c: string) => (raw += c));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode ?? 0, data: raw ? JSON.parse(raw) : {} });
          } catch {
            resolve({ status: res.statusCode ?? 0, data: { error: raw } });
          }
        });
      },
    );
    req.on('error', reject);
    req.end(payload);
  });
}

const send = (m: unknown): void => {
  process.stdout.write(JSON.stringify(m) + '\n');
};

async function handle(m: Rpc): Promise<void> {
  const reply = (result: unknown) => send({ jsonrpc: '2.0', id: m.id, result });
  const fail = (code: number, message: string) => send({ jsonrpc: '2.0', id: m.id, error: { code, message } });
  switch (m.method) {
    case 'initialize':
      return reply({ protocolVersion: (m.params?.protocolVersion as string) ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'kurultay', version: '1' } });
    case 'ping':
      return reply({});
    case 'tools/list': {
      const r = await call('GET', '').catch((e: Error) => ({ status: 0, data: { error: e.message } }));
      const tools = (r.data as { tools?: unknown[] }).tools;
      return Array.isArray(tools) ? reply({ tools }) : fail(-32603, `Kurultay did not give its tools (${r.status})`);
    }
    case 'tools/call': {
      const r = await call('POST', '/call', { name: m.params?.name, arguments: m.params?.arguments ?? {} }).catch((e: Error) => ({ status: 0, data: { text: `Kurultay cannot be reached: ${e.message}`, ok: false } }));
      const d = r.data as { text?: string; ok?: boolean };
      return reply({ content: [{ type: 'text', text: d.text ?? '' }], isError: d.ok === false });
    }
    default:
      // notifications get no answer; any other request is not served
      if (m.id !== undefined) fail(-32601, 'Method not found');
  }
}

createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  let m: Rpc;
  try {
    m = JSON.parse(line) as Rpc;
  } catch {
    return;
  }
  void handle(m);
});
