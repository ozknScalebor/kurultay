import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { DesktopService } from '../../src/desktop/service.js';
import { tmpProject } from '../helpers.js';

/**
 * GitLab set up with its address and a token only – no repository: the review needs no more
 * (it reads the merge requests of every project the token sees), so the connection test and
 * the test at the start of the app must work the same way.
 */

const home = tmpProject({}, { prefix: 'k-desktop-gitlab-address-home-' });
process.env.KURULTAY_HOME = home;

type Row = { st: string; label: string; detail: string };

describe('desktop service: GitLab by its address alone', () => {
  const seen: string[] = [];
  let srv: Server;
  let base = '';
  const config = (gitlab: Record<string, unknown>) => writeFileSync(join(home, 'config.json'), JSON.stringify({ baseUrl: 'http://127.0.0.1:9/v1', endpointName: 'e', models: ['m'], gitlab }));
  before(async () => {
    srv = createServer((req, res) => {
      seen.push(`${req.url} ${req.headers['private-token'] ?? '-'}`);
      const json = (body: unknown, headers: Record<string, string> = {}) => void res.writeHead(200, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body));
      if (req.url === '/gitlab/api/v4/version') return json({ version: '19.2.7-ee' });
      if (req.url === '/gitlab/api/v4/personal_access_tokens/self') return json({ scopes: ['api'], expires_at: null });
      if (req.url?.startsWith('/gitlab/api/v4/merge_requests?')) return json([1, 2, 3].map((iid) => ({ iid, project_id: 1 })));
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/gitlab`;
  });
  after(() => new Promise<void>((r) => srv.close(() => r())));

  it('"Test GitLab" checks the server, the token and the merge requests, and asks for no repository', async () => {
    config({ url: base, token: 'tok' });
    const svc = new DesktopService({ startupRetryMs: 1, updateExe: null });
    try {
      seen.length = 0;
      const r = (await svc.call('test.gitlab')) as { rows: Row[]; version: string };
      assert.deepEqual(r.rows.map((x) => [x.label, x.st]), [['GitLab answers', 'ok'], ['Token', 'ok'], ['Merge requests', 'ok']]);
      assert.match(r.rows[2].detail, /3 open merge requests in your projects/);
      assert.ok(seen.length >= 3 && seen.every((s) => s.endsWith(' tok')), seen.join(', '));
      assert.ok(!seen.some((s) => s.includes('/projects/')), 'no project is asked about');
      const st = (await svc.call('status.get')) as { git: string; gitOk: boolean; gitKind: string };
      assert.deepEqual([st.git, st.gitOk, st.gitKind], ['GitLab 19.2', true, 'gitlab']);
    } finally {
      await svc.dispose();
    }
  });

  it('a test repository of an earlier version is not tested: its server is the address, and no project is asked about', async () => {
    config({ repo: `${base.replace('/gitlab', '')}/team/app.git`, url: base, targetBranch: 'dev', token: 'tok' });
    const svc = new DesktopService({ startupRetryMs: 1, updateExe: null });
    try {
      seen.length = 0;
      const r = (await svc.call('test.gitlab')) as { rows: Row[] };
      assert.deepEqual(r.rows.map((x) => [x.label, x.st]), [['GitLab answers', 'ok'], ['Token', 'ok'], ['Merge requests', 'ok']]);
      assert.ok(!seen.some((s) => s.includes('/projects/') || s.includes('/branches/')), seen.join(', '));
    } finally {
      await svc.dispose();
    }
  });

  it('the start of the app tests GitLab when only its address is set', async () => {
    config({ url: base, token: 'tok' });
    const svc = new DesktopService({ startupRetryMs: 1, updateExe: null });
    try {
      seen.length = 0;
      await svc.startupChecks();
      assert.ok(seen.some((s) => s.startsWith('/gitlab/api/v4/version')), `GitLab was not asked: ${seen.join(', ')}`);
      const st = (await svc.call('status.get')) as { git: string; gitOk: boolean; gitKind: string };
      assert.deepEqual([st.git, st.gitOk, st.gitKind], ['GitLab 19.2', true, 'gitlab']);
    } finally {
      await svc.dispose();
    }
  });

  it('with neither an address nor a repository nothing is asked at the start, and the test says what is missing', async () => {
    config({ token: 'tok' });
    const svc = new DesktopService({ startupRetryMs: 1, updateExe: null });
    try {
      seen.length = 0;
      await svc.startupChecks();
      assert.deepEqual(seen, []);
      const r = (await svc.call('test.gitlab')) as { rows: Row[] };
      assert.deepEqual(r.rows.map((x) => [x.label, x.st]), [['GitLab address', 'warn']]);
      assert.deepEqual(seen, []);
    } finally {
      await svc.dispose();
    }
  });
});
