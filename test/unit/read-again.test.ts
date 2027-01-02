import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, describe, it } from 'node:test';
import { AzureDevOps, openPullRequest } from '../../src/integrations/azure.js';
import { openMergeRequest, type GitRepo } from '../../src/integrations/gitlab.js';
import { GitLabCi } from '../../src/integrations/gitlab-ci.js';
import { GitLabMrs } from '../../src/integrations/gitlab-mr.js';
import { JiraClient } from '../../src/integrations/jira.js';
import { brokeOff, readAgain } from '../../src/util/read-again.js';

/**
 * A read whose connection broke – before the answer (a kept-alive connection the server or a proxy closed as it was used
 * again, a network of the computer that came or went) or in the middle of it – is asked again; a write, a stop and any other
 * error are not. Kurultay's core asks through Chromium in the app, whose errors are plain ones ("net::ERR_…") and no
 * TypeError: no read was asked again there (v0.6.7), and a Run whose one request broke ended at once.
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
    // broken again and again: said, after a last try a moment later
    n = 0;
    const t = Date.now();
    await assert.rejects(() => readAgain('GET', new AbortController().signal, async () => { n++; throw new TypeError('fetch failed'); }, 60), /fetch failed/);
    assert.equal(n, 3);
    assert.ok(Date.now() - t >= 55, 'the last one waits');
    // … and a stop ends that wait
    n = 0;
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 20);
    await assert.rejects(() => readAgain('GET', stop.signal, async () => { n++; throw new TypeError('fetch failed'); }, 60_000), /fetch failed/);
    assert.equal(n, 2);
  });

  it('a broken connection as Chromium says it (the app) and as Node does; one that was never there, a stop and a time-out are none', () => {
    const broke = ['net::ERR_NO_BUFFER_SPACE', 'net::ERR_ADDRESS_IN_USE', 'net::ERR_NETWORK_CHANGED', 'net::ERR_CONNECTION_RESET', 'net::ERR_CONNECTION_CLOSED', 'net::ERR_CONNECTION_ABORTED', 'net::ERR_EMPTY_RESPONSE', 'net::ERR_INCOMPLETE_CHUNKED_ENCODING', 'net::ERR_CONTENT_LENGTH_MISMATCH', 'net::ERR_NETWORK_IO_SUSPENDED', 'net::ERR_HTTP2_PROTOCOL_ERROR', 'connection error (m@x): net::ERR_NETWORK_CHANGED', 'read ECONNRESET', 'socket hang up'];
    assert.deepEqual(broke.filter((m) => !brokeOff(new Error(m))), []);
    const cause = (code: string, m: string) => new TypeError('fetch failed', { cause: Object.assign(new Error(m), { code }) });
    assert.deepEqual([cause('UND_ERR_SOCKET', 'other side closed'), cause('ECONNRESET', 'read ECONNRESET'), new TypeError('terminated'), new TypeError('fetch failed')].map(brokeOff), [true, true, true, true]);
    const other = ['net::ERR_CONNECTION_REFUSED', 'net::ERR_NAME_NOT_RESOLVED', 'net::ERR_CERT_AUTHORITY_INVALID', 'net::ERR_PROXY_CONNECTION_FAILED', 'net::ERR_INTERNET_DISCONNECTED', 'net::ERR_CONNECTION_TIMED_OUT', 'HTTP 502', 'the agent was terminated by a signal'];
    assert.deepEqual(other.filter((m) => brokeOff(new Error(m))), []);
    assert.deepEqual([cause('ECONNREFUSED', 'connect ECONNREFUSED 10.0.0.5:443'), new TypeError("Cannot read properties of undefined (reading 'x')"), new DOMException('This operation was aborted', 'AbortError'), new DOMException('The operation was aborted due to timeout', 'TimeoutError')].map(brokeOff), [false, false, false, false]);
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

  it('in the app, where the error is Chromium\'s: GitLab, Azure DevOps, its pipelines and Jira are asked again all the same', async () => {
    const asked: string[] = [];
    /** the next `n` requests break as they do there when a VPN connects */
    const chromium = (n: number, answer: unknown) => (async (u: unknown, o?: RequestInit) => {
      asked.push(o?.method ?? 'GET');
      if (n-- > 0) throw new Error('net::ERR_NETWORK_CHANGED');
      return new Response(JSON.stringify(answer), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    assert.deepEqual(await new GitLabMrs({ url: 'https://g.local', token: 't' }, chromium(1, [{ path_with_namespace: 'team/app', http_url_to_repo: 'https://x/team/app.git' }])).repos(), [{ path: 'team/app', url: 'https://x/team/app.git' }]);
    assert.equal((await new AzureDevOps({ url: 'https://tfs.local/Coll', token: 't' }, chromium(1, { value: [{ name: 'app', project: { name: 'Proj' }, remoteUrl: 'https://x/Coll/Proj/_git/app' }] })).repos()).length, 1);
    assert.deepEqual(await new GitLabCi('https://g.local/team/app.git', { url: 'https://g.local', token: 't' }, chromium(1, [{ id: 7, status: 'success' }])).pipelineFor('abc'), { id: 7, status: 'success' });
    assert.deepEqual(await new JiraClient({ url: 'https://jira.local', token: 't' } as never, chromium(1, { issues: [] })).pending(), []);
    asked.length = 0;
    // (the network goes on changing for a moment)
    assert.deepEqual(await new JiraClient({ url: 'https://jira.local', token: 't' } as never, chromium(2, { issues: [] })).pending(), []);
    assert.equal(asked.length, 3);
    asked.length = 0;
    await assert.rejects(() => new JiraClient({ url: 'https://jira.local', token: 't' } as never, chromium(1, {})).comment('ABC-1', 'hello'), /ERR_NETWORK_CHANGED/);
    assert.deepEqual(asked, ['POST'], 'a comment is not sent again');
  });

  it('the app\'s fetch (desktop/network.mjs): a request Windows has no port for is asked again at once, a write, too; another error is not its business', async () => {
    const { browserNetwork } = (await import(new URL('../../../desktop/network.mjs', import.meta.url).href)) as { browserNetwork: (net: unknown) => string };
    const real = globalThis.fetch;
    const asked: Array<[string, string | undefined]> = [];
    let errors: string[] = [];
    const net = {
      fetch: async (u: string, o?: RequestInit) => {
        asked.push([o?.method ?? 'GET', o?.body as string | undefined]);
        const e = errors.shift();
        if (e) throw new Error(e);
        return new Response('ok');
      },
    };
    const ask = async (wrong: string[], o?: RequestInit) => {
      asked.length = 0;
      errors = [...wrong];
      return fetch(new URL('http://127.0.0.1:1/x'), o).then((r) => r.text(), (e: Error) => e.message);
    };
    const none = 'net::ERR_NO_BUFFER_SPACE';
    const off = process.env.KURULTAY_NODE_FETCH;
    delete process.env.KURULTAY_NODE_FETCH;
    try {
      assert.equal(browserNetwork(net), 'browser');
      assert.equal(await ask([]), 'ok');
      assert.equal(asked.length, 1);
      assert.equal(await ask([none], { method: 'POST', body: '{"body":"hello"}' }), 'ok');
      assert.deepEqual(asked, [['POST', '{"body":"hello"}'], ['POST', '{"body":"hello"}']]);
      assert.equal(await ask([none, 'net::ERR_ADDRESS_IN_USE', none]), 'ok');
      assert.equal(await ask([none, none, none, none, none]), none, 'not for ever');
      assert.equal(asked.length, 4);
      for (const e of ['net::ERR_CONNECTION_RESET', 'net::ERR_NETWORK_CHANGED', 'net::ERR_CONNECTION_REFUSED']) assert.deepEqual([await ask([e], { method: 'POST', body: '{}' }), asked.length], [e, 1], 'it may have been done');
      const stopped = new AbortController();
      stopped.abort();
      assert.deepEqual([await ask([none], { signal: stopped.signal }), asked.length], [none, 1]);
    } finally {
      globalThis.fetch = real;
      if (off !== undefined) process.env.KURULTAY_NODE_FETCH = off;
    }
  });

  it('a connection that breaks in the middle of the answer: asked again', async () => {
    const hits: string[] = [];
    const list = JSON.stringify([{ path_with_namespace: 'team/app', http_url_to_repo: 'https://x/team/app.git' }]);
    const s = createServer((req, res) => {
      const k = req.url?.split('?')[0] ?? '';
      hits.push(k);
      const all = k.startsWith('/rest') ? JSON.stringify({ issues: [] }) : k.includes('_apis') ? JSON.stringify({ value: [] }) : list;
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(all)) });
      if (hits.filter((h) => h === k).length > 1) return void res.end(all);
      res.write(all.slice(0, 5));
      setTimeout(() => req.socket.destroy(), 20);
    });
    servers.push(s);
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
    const url = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
    assert.deepEqual(await new GitLabMrs({ url, token: 't' }).repos(), [{ path: 'team/app', url: 'https://x/team/app.git' }]);
    assert.deepEqual(await new AzureDevOps({ url: `${url}/Coll`, token: 't' }).repos(), []);
    assert.deepEqual(await new JiraClient({ url, token: 't' } as never).pending(), []);
    assert.deepEqual([...new Set(hits)].map((h) => hits.filter((x) => x === h).length), [2, 2, 2], hits.join(', '));
  });

  it('opening a merge request or a pull request: the connection breaks – asked once more; one that was opened all the same is found, not opened twice', async () => {
    const repo = { push: async () => ({ stdout: '', stderr: '' }) } as unknown as GitRepo;
    const mr = { branch: 'kurultay/E-1', target: 'main', title: 't', description: 'd', pushed: true };
    /** a server that opens the request and then loses the connection (done), or loses it before (not done) */
    const server = (done: boolean, hostIsAzure: boolean) => {
      const posts: number[] = [];
      let open = false;
      const answer = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
      const f = (async (u: unknown, o?: RequestInit) => {
        if (o?.method !== 'POST') {
          if (/repositories\/App/.test(String(u))) return answer({ id: 'r1' });
          return answer(hostIsAzure ? { value: open ? [{ pullRequestId: 9, targetRefName: 'refs/heads/main' }] : [] } : open ? [{ web_url: 'https://g/mr/9', iid: 9, target_branch: 'main' }] : []);
        }
        posts.push(1);
        if (posts.length === 1) {
          open = done;
          throw new Error('net::ERR_CONNECTION_RESET');
        }
        if (open) return answer({ message: 'exists' }, 409);
        open = true;
        return answer(hostIsAzure ? { pullRequestId: 9 } : { web_url: 'https://g/mr/9', iid: 9 }, 201);
      }) as unknown as typeof fetch;
      return { f, posts };
    };
    for (const done of [true, false]) {
      const gl = server(done, false);
      const a = await openMergeRequest(repo, 'https://g/team/app.git', { token: 't' }, mr, gl.f);
      assert.deepEqual([a?.iid, a?.url, !!a?.existed, gl.posts.length], [9, 'https://g/mr/9', false, 2], `GitLab, ${done ? 'opened all the same' : 'not opened'}`);
      const az = server(done, true);
      const b = await openPullRequest(repo, 'https://tfs.local/Coll/Team/_git/App', { url: 'https://tfs.local/Coll', token: 't' }, mr, az.f);
      assert.deepEqual([b?.iid, !!b?.existed, az.posts.length], [9, false, 2], `Azure DevOps, ${done ? 'opened all the same' : 'not opened'}`);
    }
    // another error is no broken connection
    let n = 0;
    const refused = (async (_u: unknown, o?: RequestInit) => { if (o?.method !== 'POST') return new Response('[]', { status: 200 }); n++; throw new Error('net::ERR_CONNECTION_REFUSED'); }) as unknown as typeof fetch;
    await assert.rejects(openMergeRequest(repo, 'https://g/team/app.git', { token: 't' }, mr, refused), /ERR_CONNECTION_REFUSED/);
    assert.equal(n, 1);
  });
});
