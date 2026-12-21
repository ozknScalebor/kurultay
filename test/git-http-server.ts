import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';

/**
 * A git server over HTTP for the tests: git's own smart HTTP (git http-backend) behind a basic
 * sign-in. Every request without the right user and password gets 401, as GitLab answers.
 * `challenge`: the sign-ins the 401 offers (by default Basic; Azure DevOps Server on IIS offers Windows
 * sign-in – Negotiate, NTLM – which git cannot do with a token). `seen`: each request's user agent and
 * whether it came with a sign-in.
 */
export async function gitHttpServer(
  projectRoot: string,
  user: string,
  pass: string,
  challenge: string[] = ['Basic realm="git"'],
): Promise<{ url: string; close: () => Promise<void>; denied: () => number; seen: Array<{ agent: string; auth: boolean }> }> {
  let denied = 0;
  const seen: Array<{ agent: string; auth: boolean }> = [];
  const server: Server = createServer((req, res) => {
    const auth = req.headers.authorization ?? '';
    seen.push({ agent: String(req.headers['user-agent'] ?? ''), auth: !!auth });
    const ok = auth === `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
    if (!ok) {
      denied++;
      res.writeHead(401, { 'WWW-Authenticate': challenge }).end('sign in');
      return;
    }
    const u = new URL(req.url ?? '/', 'http://x');
    const cgi = spawn('git', ['http-backend'], {
      env: {
        ...process.env,
        GIT_PROJECT_ROOT: projectRoot,
        GIT_HTTP_EXPORT_ALL: '1',
        REQUEST_METHOD: req.method ?? 'GET',
        PATH_INFO: decodeURIComponent(u.pathname),
        QUERY_STRING: u.search.slice(1),
        CONTENT_TYPE: String(req.headers['content-type'] ?? ''),
        REMOTE_USER: user,
        REMOTE_ADDR: '127.0.0.1',
        ...(req.headers['content-encoding'] ? { HTTP_CONTENT_ENCODING: String(req.headers['content-encoding']) } : {}),
      },
    });
    req.pipe(cgi.stdin);
    const chunks: Buffer[] = [];
    cgi.stdout.on('data', (c: Buffer) => chunks.push(c));
    cgi.on('close', () => {
      const all = Buffer.concat(chunks);
      const sep = all.indexOf('\r\n\r\n') >= 0 ? all.indexOf('\r\n\r\n') : all.indexOf('\n\n');
      const headLen = all.indexOf('\r\n\r\n') >= 0 ? 4 : 2;
      const head = all.subarray(0, sep).toString('utf8');
      const body = all.subarray(sep + headLen);
      let status = 200;
      const headers: Record<string, string> = {};
      for (const line of head.split(/\r?\n/)) {
        const i = line.indexOf(':');
        if (i < 0) continue;
        const k = line.slice(0, i).trim();
        const v = line.slice(i + 1).trim();
        if (k.toLowerCase() === 'status') status = Number(v.split(' ')[0]) || 200;
        else headers[k] = v;
      }
      res.writeHead(status, headers).end(body);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(() => r())), denied: () => denied, seen };
}
