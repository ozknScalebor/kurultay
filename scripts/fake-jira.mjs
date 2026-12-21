/**
 * A Jira and GitLab stand-in for the scenario harness (scripts/scenarios.mjs): the issues of a scenario,
 * the comments Kurultay writes on them, their transitions, and the merge requests it opens – everything
 * on 127.0.0.1, the repository itself a local bare one (file://).
 */
import { Buffer } from 'node:buffer';
import { createServer } from 'node:http';

export async function startFakeJira({ issues, route }) {
  const calls = [];
  const mrs = [];
  let nextComment = 100;
  let nextNote = 500;
  /** what a reviewer writes on a merge request: its discussions, answered and resolved by Kurultay */
  const discussions = new Map();
  const replies = [];
  const resolved = [];
  const raw = (i) => ({
    key: i.key,
    fields: {
      summary: i.summary ?? 'x',
      description: i.description ?? '',
      status: { name: i.status ?? 'To Do' },
      updated: i.updated ?? '2026-12-13',
      project: { key: i.key.split('-')[0] },
      comment: { comments: (i.comments ?? []).map((c) => ({ id: c.id, body: c.body, created: c.created ?? '', author: { displayName: c.author ?? 'Dev' } })) },
    },
  });
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const text = Buffer.concat(chunks).toString('utf8');
    let body;
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      body = text;
    }
    const url = req.url ?? '';
    calls.push({ method: req.method, url, body });
    const json = (code, v, headers = {}) => res.writeHead(code, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(v));
    // another stand-in behind the same address (the reviews' GitLab): it answers what it takes
    const routed = await route?.(req.method ?? 'GET', url, body);
    if (routed) return json(routed.status, routed.json, routed.headers);
    if (url.startsWith('/rest/api/2/search')) return json(200, { issues: issues.map(raw) });
    if (url.includes('/transitions') && req.method === 'GET') return json(200, { transitions: [{ id: '31', name: 'Start review', to: { name: 'In Review' } }] });
    if (url.includes('/transitions')) return json(204, {});
    const m = /^\/rest\/api\/2\/issue\/([^/?]+)(\/comment)?/.exec(url);
    if (m) {
      const issue = issues.find((i) => i.key === decodeURIComponent(m[1]));
      if (!issue) return json(404, {});
      if (m[2] && req.method === 'POST') {
        const id = String(nextComment++);
        (issue.comments ??= []).push({ id, body: body?.body ?? '', author: 'Dev' });
        return json(201, { id });
      }
      return json(200, raw(issue));
    }
    if (url === '/rest/api/2/serverInfo') return json(200, { version: '8.20.4', deploymentType: 'Server' });
    if (url === '/rest/api/2/myself') return json(200, { name: 'dev', displayName: 'Dev' });
    if (url === '/api/v4/version') return json(200, { version: '17.5.0-ee' });
    const d = /\/merge_requests\/(\d+)(\/discussions)?(?:\/([^/?]+))?(\/notes)?(?:\?(.*))?$/.exec(url.split('&per_page')[0].replace(/\?per_page=[^&]*(&page=\d+)?$/, ''));
    if (d) {
      const iid = Number(d[1]);
      const list = discussions.get(iid) ?? [];
      if (!d[2]) return json(200, { iid, project_id: 1, state: mrs.find((m) => m.iid === iid)?.state ?? 'opened', web_url: `http://gitlab.local/team/app/-/merge_requests/${iid}` });
      if (!d[3] && req.method === 'GET') return json(200, list);
      const t = list.find((x) => x.id === decodeURIComponent(d[3] ?? ''));
      if (!t) return json(404, {});
      if (d[4] && req.method === 'POST') {
        const n = { id: nextNote++, body: body?.body ?? '', author: { username: 'dev', name: 'Dev' }, created_at: new Date().toISOString(), resolvable: t.notes[0].resolvable, resolved: t.notes.every((x) => !x.resolvable || x.resolved) };
        t.notes.push(n);
        replies.push({ discussion: t.id, body: n.body });
        return json(201, { id: n.id });
      }
      if (req.method === 'PUT' && /resolved=true/.test(d[5] ?? '')) {
        for (const n of t.notes) if (n.resolvable) n.resolved = true;
        resolved.push(t.id);
        return json(200, {});
      }
      return json(404, {});
    }
    if (url.includes('/merge_requests')) {
      // a merge request of the branch is open already: GitLab answers 409, and the list by branch finds it
      const q = new URL(url, 'http://x').searchParams;
      if (req.method === 'GET' && q.get('source_branch')) return json(200, mrs.filter((m) => m.source_branch === q.get('source_branch') && (m.state ?? 'opened') === 'opened').map((m) => ({ iid: m.iid, web_url: `http://gitlab.local/team/app/-/merge_requests/${m.iid}` })));
      if (req.method === 'POST' && mrs.some((m) => m.source_branch === body?.source_branch && (m.state ?? 'opened') === 'opened')) return json(409, { message: ['Another open merge request already exists for this source branch'] });
      if (req.method === 'POST') {
        const iid = mrs.length + 1;
        mrs.push({ iid, ...body });
        return json(201, { iid, web_url: `http://gitlab.local/team/app/-/merge_requests/${iid}` });
      }
      return json(200, []);
    }
    if (/\/api\/v4\/projects\/[^/]+$/.test(url.split('?')[0])) return json(200, { id: 1, default_branch: 'main', path_with_namespace: 'team/app' });
    return json(404, {});
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', () => r()));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    calls,
    mrs,
    comments: (key) => (issues.find((i) => i.key === key)?.comments ?? []).map((c) => c.body),
    /** a reviewer's comment on a merge request: on a line of the change (path, line) or on the whole of it */
    review: (iid, { path, line, body, thread = true }) => {
      const id = `d${(discussions.get(iid) ?? []).length + 1}`;
      const note = { id: nextNote++, body, author: { username: 'reviewer', name: 'Reviewer' }, created_at: new Date().toISOString(), resolvable: thread, resolved: false, ...(path ? { position: { new_path: path, old_path: path, new_line: line ?? null } } : {}) };
      discussions.set(iid, [...(discussions.get(iid) ?? []), { id, notes: [note] }]);
      return id;
    },
    discussions,
    replies,
    resolved,
    close: () => new Promise((r) => server.close(() => r())),
  };
}
