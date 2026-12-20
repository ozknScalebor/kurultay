/** A minimal stdio MCP server with one tool, review_comment; every call is appended to MCP_LOG, each listing of its tools to the file named third (if any). */
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const LOG = process.argv[2] || process.env.MCP_LOG || '';
const LISTED = process.argv[3] || '';
const send = (m: unknown): void => { process.stdout.write(JSON.stringify(m) + '\n'); };
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line) as { id?: number; method: string; params?: Record<string, unknown> };
  if (m.method === 'initialize') send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: (m.params?.protocolVersion as string) ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'kurultay', version: 'test' } } });
  else if (m.method === 'tools/list') {
    if (LISTED) appendFileSync(LISTED, `${Date.now()}\n`);
    send({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'review_comment', description: 'Record a review finding on a file and line', inputSchema: { type: 'object', properties: { file: { type: 'string' }, line: { type: 'number' }, body: { type: 'string' } }, required: ['file', 'body'] } }] } });
  }
  else if (m.method === 'tools/call') { if (LOG) appendFileSync(LOG, JSON.stringify(m.params) + '\n'); send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'recorded' }] } }); }
  else if (m.method === 'ping') send({ jsonrpc: '2.0', id: m.id, result: {} });
  else if (m.id !== undefined) send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } });
});
