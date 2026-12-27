/** The fakes the Jira tests share: a bare repository as the GitLab remote, fake Jira and GitLab servers, a config file. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after } from 'node:test';
import type { JiraIssue } from '../../src/integrations/jira.js';
import { tmpProject } from '../helpers.js';
import type { jiraFiles } from '../jira-attachments.js';
export const closers: Array<() => void> = [];
after(() => closers.forEach((c) => c()));

export const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/** A bare repository with one commit on main, as the "GitLab" remote. */
export function remote(): string {
  const base = tmpProject({});
  const bare = join(base, 'app.git');
  mkdirSync(bare);
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  const seed = join(base, 'seed');
  mkdirSync(seed);
  git(seed, 'init', '-q', '-b', 'main');
  writeFileSync(join(seed, 'calc.c'), 'int add(int a, int b) { return a - b; }\n');
  git(seed, 'add', '.');
  git(seed, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  git(seed, 'push', '-q', bare, 'main');
  return bare;
}

export interface Call {
  method: string;
  url: string;
  auth?: string;
  body?: unknown;
}

export type FakeIssue = Partial<JiraIssue> & { key: string; broken?: boolean; /** what is attached to it (jiraFiles) */ attachment?: unknown[] };

/** Fake Jira (search, issue, comment, transitions) and GitLab merge request API on one port. The issues can be changed while it runs. */
export async function fakeServers(issues: FakeIssue[], gitlab?: (method: string, url: string, body?: unknown) => { code: number; body: unknown } | undefined, files?: ReturnType<typeof jiraFiles>) {
  const calls: Call[] = [];
  let nextComment = 100;
  const body = async (req: IncomingMessage) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const t = Buffer.concat(chunks).toString('utf8');
    return t ? (JSON.parse(t) as unknown) : undefined;
  };
  const raw = (i: FakeIssue) => ({
    key: i.key,
    fields: {
      summary: i.summary ?? 'x',
      description: i.description ?? '',
      status: { name: 'To Do' },
      updated: '2026-11-24',
      project: { key: i.key.split('-')[0] },
      comment: { comments: (i.comments ?? []).map((c) => ({ id: c.id, body: c.body, created: c.created, author: { displayName: c.author ?? 'Oz' } })) },
      ...(i.attachment ? { attachment: i.attachment } : {}),
    },
  });
  const server = createServer(async (req, res) => {
    if (files?.answer(req, res)) return;
    const b = await body(req);
    calls.push({ method: req.method ?? '', url: req.url ?? '', auth: (req.headers.authorization as string) ?? (req.headers['private-token'] as string), body: b });
    const json = (code: number, v: unknown) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(v));
    if (req.url?.startsWith('/rest/api/2/search')) return json(200, { issues: issues.map(raw) });
    if (req.url?.includes('/transitions') && req.method === 'GET') return json(200, { transitions: [{ id: '31', name: 'Start review', to: { name: 'In Review' } }] });
    if (req.url?.includes('/transitions')) return json(204, {});
    const m = /^\/rest\/api\/2\/issue\/([^/?]+)(\/comment)?/.exec(req.url ?? '');
    if (m) {
      const issue = issues.find((i) => i.key === decodeURIComponent(m[1]));
      if (!issue) return json(404, {});
      if (issue.broken && req.method === 'GET') return json(500, { errorMessages: ['down for maintenance'] });
      if (m[2] && req.method === 'POST') {
        const id = String(nextComment++);
        // Kurultay writes with the user's token: its comments look like the user's
        (issue.comments ??= []).push({ id, body: (b as { body: string }).body, created: '', author: 'Oz' });
        return json(201, { id });
      }
      return json(200, raw(issue));
    }
    if (req.url === '/rest/api/2/serverInfo') return json(200, { version: '8.20.4', deploymentType: 'Server' });
    if (req.url === '/rest/api/2/myself') return req.headers.authorization === 'Bearer bad' ? json(401, { errorMessages: ['no'] }) : json(200, { name: 'oz', displayName: 'Ozkan E' });
    if (req.url === '/api/v4/version') return json(200, { version: '19.2.7-ee' });
    const gl = gitlab?.(req.method ?? '', req.url ?? '', b);
    if (gl) return typeof gl.body === 'string' ? res.writeHead(gl.code, { 'content-type': 'text/plain' }).end(gl.body) : json(gl.code, gl.body);
    // (one is opened, whatever is asked for; the lists – the open ones of a branch, what was said on one – are empty)
    if (req.url?.includes('/merge_requests')) return req.method === 'POST' ? json(201, { web_url: 'https://gitlab.local/team/app/-/merge_requests/7', iid: 7 }) : json(200, []);
    return json(404, {});
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  closers.push(() => server.close());
  const addr = server.address() as { port: number };
  return { url: `http://127.0.0.1:${addr.port}`, calls, comments: (key: string) => (issues.find((i) => i.key === key)?.comments ?? []).map((c) => c.body) };
}

/** A config file for the fake servers and a local bare repository. */
export function configFile(home: string, url: string, bare: string, jira: Record<string, unknown> = {}): string {
  const file = join(home, 'config.json');
  writeFileSync(file, JSON.stringify({ endpoints: [{ name: 'e', baseUrl: 'http://127.0.0.1:1/v1' }], jira: { url, token: 'jira-pat', pollSeconds: 0.05, ...jira }, gitlab: { repo: pathToFileURL(bare).href, url, token: 'gl-token', workDir: join(home, 'work') } }));
  return file;
}

export const ok = (files: string[]) => ({ status: 'completed' as const, changedFiles: files, finalVerify: { ok: true, skipped: false, score: 1, steps: [] } as never, reportPath: '' });
export const until = async (cond: () => boolean, ms = 5000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
};
