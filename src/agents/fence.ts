/**
 * Network fence for agent processes: a local HTTP proxy that refuses every request and
 * remembers which host the agent tried. Agents are started with HTTP(S)_PROXY pointing here
 * and NO_PROXY covering only 127.0.0.1/localhost (the Kurultay gateway), so nothing an agent
 * does – telemetry, update checks, model catalogs, web tools – leaves the machine.
 */
import { createServer, type Server } from 'node:http';
import { type AddressInfo } from 'node:net';
import { EventEmitter } from 'node:events';

export interface FenceHit { at: number; host: string; kind: 'connect' | 'http' }

export class NetworkFence extends EventEmitter<{ blocked: [FenceHit] }> {
  private server?: Server;
  readonly hits: FenceHit[] = [];
  port = 0;

  async start(): Promise<number> {
    if (this.server) return this.port;
    const srv = createServer((req, res) => {
      let host = req.headers.host ?? '';
      try { host = new URL(req.url ?? '').host || host; } catch { /* relative url */ }
      this.hit(host, 'http');
      res.writeHead(403, { 'content-type': 'text/plain' });
      res.end('Blocked by Kurultay: agents work offline.\n');
    });
    srv.on('connect', (req, sock) => {
      this.hit(req.url ?? '', 'connect');
      sock.on('error', () => {});
      sock.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n');
    });
    srv.on('clientError', (_e, sock) => { try { sock.destroy(); } catch { /* gone */ } });
    await new Promise<void>((resolve, reject) => {
      srv.once('error', reject);
      srv.listen(0, '127.0.0.1', () => resolve());
    });
    this.server = srv;
    this.port = (srv.address() as AddressInfo).port;
    return this.port;
  }

  private hit(host: string, kind: FenceHit['kind']): void {
    const h: FenceHit = { at: Date.now(), host, kind };
    this.hits.push(h);
    if (this.hits.length > 500) this.hits.shift();
    this.emit('blocked', h);
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  /** environment for an agent process: every proxy variable → the fence, only loopback bypasses it */
  env(): Record<string, string> {
    const u = this.url;
    const loop = '127.0.0.1,localhost,::1';
    const out: Record<string, string> = { NO_PROXY: loop, no_proxy: loop, npm_config_noproxy: loop, GLOBAL_AGENT_NO_PROXY: loop };
    for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'npm_config_proxy', 'npm_config_https_proxy', 'npm_config_http_proxy', 'GLOBAL_AGENT_HTTP_PROXY', 'GLOBAL_AGENT_HTTPS_PROXY', 'YARN_HTTP_PROXY', 'YARN_HTTPS_PROXY']) out[k] = u;
    return out;
  }

  async close(): Promise<void> {
    const s = this.server;
    this.server = undefined;
    if (!s) return;
    s.closeAllConnections?.();
    await new Promise<void>((r) => s.close(() => r()));
  }
}

/**
 * The environment an agent process inherits: without any proxy setting of the machine (the fence's replace them), and
 * without what the person set for an OpenCode or a Qwen Code of their own (another settings file, a password, where its
 * traces or its conversations go, another engine, which ours does not have).
 */
export function agentEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) if (!/proxy|^(OPENCODE|QWEN|OTEL)_/i.test(k)) out[k] = v;
  return out;
}
