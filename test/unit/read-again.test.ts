import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, describe, it } from 'node:test';
import { AzureDevOps } from '../../src/integrations/azure.js';
import { GitLabMrs, readAgain } from '../../src/integrations/gitlab-mr.js';
import { JiraClient } from '../../src/integrations/jira.js';

/**
 * A read of the git server whose connection broke before the answer (a kept-alive connection the
 * server or a proxy closed as it was used again – seen as "fetch failed" on Windows) is asked once
 * more; a write, a stop and any other error are not.
 */

const servers: Server[] = [];
after(() => servers.forEach((s) => s.close()));

/** a server that drops the first connection of every path without an answer, then answers */
async function dropsFirst(): Promise<{ url: string; hits: string[] }> {
  const seen = new Set<string>();
  const hits: string[] = [];
  const s = createServer((req, res) => {
    const k = `${req.method} ${req.url?.split('?')[0]}`;
    hits.push(k);
    if (!seen.has(k)) {
      seen.add(k);
      req.socket.destroy();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(/projects|repositories/.test(k) ? JSON.stringify(k.includes('_apis') ? { value: [{ name: 'app', project: { name: 'Proj' }, remoteUrl: 'https://x/Coll/Proj/_git/app', defaultBranch: 'refs/heads/main' }] } : [{ path_with_namespace: 'team/app', http_url_to_repo: 'https://x/team/app.git' }]) : '{}');
  });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
  return { url: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, hits };
}

describe('a read of the git server is asked again once when its connection breaks', () => {
  it('readAgain: a GET that broke – once more; a write, a stop or another error – not', async () => {
    const ok = new Response('{}');
    let n = 0;
    const flaky = async () => (n++ === 0 ? Promise.reject(new TypeError('fetch failed')) : ok);
    assert.equal(await readAgain('GET', new AbortController().signal, flaky), ok);
    assert.equal(n, 2);
    n = 0;
    await assert.rejects(() => readAgain('POST', new AbortController().signal, flaky), /fetch failed/, 'a write may have been done');
    assert.equal(n, 1);
    n = 0;
    const stopped = new AbortController();
    stopped.abort();
    await assert.rejects(() => readAgain('GET', stopped.signal, flaky), /fetch failed/);
    assert.equal(n, 1);
    n = 0;
    await assert.rejects(() => readAgain(undefined, new AbortController().signal, async () => { n++; throw new Error('HTTP 500'); }), /HTTP 500/);
    assert.equal(n, 1);
    // twice broken: said
    n = 0;
    await assert.rejects(() => readAgain('GET', new AbortController().signal, async () => { n++; throw new TypeError('fetch failed'); }), /fetch failed/);
    assert.equal(n, 2);
  });

  it('GitLab and Azure DevOps: the list of repositories comes although the first connection was dropped', async () => {
    const gl = await dropsFirst();
    assert.deepEqual(await new GitLabMrs({ url: gl.url, token: 't' }).repos(), [{ path: 'team/app', url: 'https://x/team/app.git' }]);
    assert.equal(gl.hits.filter((h) => h.startsWith('GET /api/v4/projects')).length, 2);
    const az = await dropsFirst();
    // (the server names it on another host: the same repository on the collection set up here – AzureDevOps.reachable)
    assert.deepEqual(await new AzureDevOps({ url: `${az.url}/Coll`, token: 't' }).repos(), [{ path: 'Proj/app', url: `${az.url}/Coll/Proj/_git/app`, defaultBranch: 'main' }]);
    assert.equal(az.hits.filter((h) => h.startsWith('GET /Coll/_apis/git/repositories')).length, 2);
  });

  it('Jira: an issue is read although the first connection was dropped; a comment (a write) is not sent twice', async () => {
    const j = await dropsFirst();
    const jira = new JiraClient({ url: j.url, token: 't' } as never);
    await jira.issue('ABC-1').catch(() => undefined);
    assert.equal(j.hits.filter((h) => h === 'GET /rest/api/2/issue/ABC-1').length, 2, j.hits.join(', '));
    await assert.rejects(() => jira.comment('ABC-1', 'hello'));
    assert.equal(j.hits.filter((h) => h.startsWith('POST')).length, 1, 'not sent again');
  });
});
