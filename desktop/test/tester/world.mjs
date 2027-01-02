// The tester's world: stand-ins for the servers a developer's Kurultay talks to – Jira, Confluence, GitLab
// (one HTTP server: they share an address, as the tests of the app do) and Azure DevOps (its own server, with
// git over HTTP). Every request is written down with its time, so a report can say what the app asked of
// whom while a prompt ran, and how long each answer took.
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { Buffer } from 'node:buffer';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const tmp = (p) => mkdtempSync(join(tmpdir(), p));
export const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim();
export const write = (root, files) => {
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), c);
  }
  return root;
};
const commitAs = (cwd, msg) => git(cwd, '-c', 'user.name=Ayşe Dev', '-c', 'user.email=ayse@corp.local', 'commit', '-qm', msg);

/**
 * The project every scenario works on: a small shop module with real bugs and real tests (node test.js).
 *   - total() ignores the quantity                       → the project session fixes it
 *   - applyDiscount() takes 10 for 10 % as 10 %, but 0.1 → the Jira Auto issue fixes it
 *   - formatPrice() does not exist yet                   → the Jira Manual issue writes it
 */
export const SHOP = {
  'package.json': JSON.stringify({ name: 'shop', type: 'module', scripts: { test: 'node test.js' } }, null, 2) + '\n',
  'kurultay.config.json': JSON.stringify({ verify: { test: 'node test.js' } }),
  'README.md': '# shop\n\nSepet hesapları.\n',
  'src/cart.js': "// the cart: items are { name, price, qty }\nexport function total(items) {\n  return items.reduce((sum, it) => sum + it.price, 0);\n}\n",
  'src/discount.js': "// percent: 10 means 10 %\nexport function applyDiscount(amount, percent) {\n  return amount - amount * percent;\n}\n",
  'test.js': "import assert from 'node:assert';\nimport { total } from './src/cart.js';\nassert.strictEqual(total([{ name: 'a', price: 5, qty: 2 }, { name: 'b', price: 1, qty: 3 }]), 13);\nconsole.log('cart ok');\n",
};
export const FIXED = {
  cart: "// the cart: items are { name, price, qty }\nexport function total(items) {\n  return items.reduce((sum, it) => sum + it.price * it.qty, 0);\n}\n",
  discount: "// percent: 10 means 10 %\nexport function applyDiscount(amount, percent) {\n  return amount - (amount * percent) / 100;\n}\n",
  discountTest: "import assert from 'node:assert';\nimport { applyDiscount } from './src/discount.js';\nassert.strictEqual(applyDiscount(200, 10), 180);\nconsole.log('discount ok');\n",
  format: "export const formatPrice = (n) => `${n.toFixed(2)} TL`;\n",
};

/** a bare repository with SHOP on main and a dev branch; served as a file URL (GitLab) */
function shopRepo(seedFiles = SHOP) {
  const root = tmp('tester-gitlab-');
  const bare = join(root, 'team', 'shop.git');
  mkdirSync(bare, { recursive: true });
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  git(bare, 'config', 'http.receivepack', 'true');
  const seed = write(tmp('tester-seed-'), seedFiles);
  git(seed, 'init', '-q', '-b', 'main');
  git(seed, 'add', '.');
  commitAs(seed, 'init: shop');
  git(seed, 'push', '-q', bare, 'main');
  return { root, bare, seed };
}

/**
 * git's own server behind a sign-in, as GitLab's: `/team/shop.git` with the access token as the password.
 * (https://git-scm.com/docs/git-http-backend)
 */
function serveGit(req, res, projectRoot, token) {
  const pass = Buffer.from(String(req.headers.authorization ?? '').replace(/^Basic /, ''), 'base64').toString().split(':').slice(1).join(':');
  if (pass !== token) return void res.writeHead(401, { 'www-authenticate': 'Basic realm="GitLab"' }).end('HTTP Basic: Access denied');
  const u = new URL(req.url, 'http://x');
  const cgi = spawn('git', ['http-backend'], { env: { ...process.env, GIT_PROJECT_ROOT: projectRoot, GIT_HTTP_EXPORT_ALL: '1', REQUEST_METHOD: req.method, PATH_INFO: decodeURIComponent(u.pathname), QUERY_STRING: u.search.slice(1), CONTENT_TYPE: String(req.headers['content-type'] ?? ''), REMOTE_USER: 'oauth2', REMOTE_ADDR: '127.0.0.1', ...(req.headers['content-encoding'] ? { HTTP_CONTENT_ENCODING: String(req.headers['content-encoding']) } : {}) } });
  req.pipe(cgi.stdin);
  const chunks = [];
  cgi.stdout.on('data', (c) => chunks.push(c));
  cgi.on('close', () => {
    const all = Buffer.concat(chunks);
    const at = all.indexOf('\r\n\r\n');
    const head = Object.fromEntries(all.subarray(0, at).toString().split('\r\n').map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 1).trim()]));
    const status = Number(head.Status?.split(' ')[0]) || 200;
    delete head.Status;
    res.writeHead(status, head).end(all.subarray(at + 4));
  });
}

/** `token`: git over HTTP with this access token, and the API takes no other one (without: a file address and any token) */
export async function startWorld({ log, now = Date.now, appVersion = '0.0.0', files, token }) {
  // files attached to an issue: jira.files.attach(issue, name, data, { type, how })
  const { jiraFiles } = await import(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'dist', 'test', 'jira-attachments.js')).href);
  const rec = (svc, req, status, t0, extra = {}) => log({ t: t0, end: now(), src: svc, method: req.method, path: (req.url ?? '').slice(0, 200), status, ...extra });
  const gl = shopRepo(files);
  /** a merge request of a colleague, open for the review: total() fixed the wrong way */
  const branch = (name, files, message) => {
    git(gl.seed, 'checkout', '-q', '-B', name, 'main');
    write(gl.seed, files);
    git(gl.seed, 'add', '.');
    commitAs(gl.seed, message);
    git(gl.seed, 'push', '-q', '-f', gl.bare, name);
    const sha = git(gl.seed, 'rev-parse', 'HEAD');
    git(gl.seed, 'checkout', '-q', 'main');
    return sha;
  };
  const base = git(gl.seed, 'rev-parse', 'main');
  const MRS = {};
  const openMr = (iid, name, files, title, author = 'ali') => {
    const sha = branch(name, files, title);
    git(gl.bare, 'update-ref', `refs/merge-requests/${iid}/head`, sha);
    MRS[iid] = { iid, sha, base, branch: name, title, author, target: 'main', description: `About: ${title}` };
  };
  openMr(1, 'fix/cart-qty', { 'src/cart.js': "export function total(items) {\n  return items.reduce((sum, it) => sum + it.price + it.qty, 0);\n}\n" }, 'fix: total counts the quantity');

  let repoUrl = pathToFileURL(gl.bare).href;
  /** Jira: the issues assigned to the developer; their comments; their status, moved by transitions */
  const jira = {
    files: jiraFiles(),
    issues: [],
    comments: [],
    transitions: [],
    add(key, summary, description, extra = {}) {
      const it = { key, fields: { summary, description, status: { name: 'To Do' }, updated: new Date().toISOString().slice(0, 10), project: { key: key.split('-')[0] }, issuetype: { name: 'Bug' }, priority: { name: 'High' }, comment: { comments: [] }, ...extra } };
      this.issues.push(it);
      return it;
    },
    /** a colleague writes on the issue in Jira (not Kurultay) */
    say(key, body, author = 'Ayşe') {
      const it = this.issues.find((i) => i.key === key);
      it.fields.comment.comments.push({ id: String(9000 + it.fields.comment.comments.length), body, author: { displayName: author, name: author.toLowerCase() }, created: new Date().toISOString() });
      it.fields.updated = new Date().toISOString();
    },
  };
  const confl = { pages: new Map([['1', { id: '1', title: 'Kurultay downloads', version: 1, body: '<p>Download</p>' }]]), refuse: false };
  const gitlab = { mrs: MRS, created: [], posts: [], replies: [], resolved: [], pipelines: new Map(), down: false };

  /** what a cell makes of a request before the stand-in answers it: answer({method, url, raw}), git(req) – both may wait */
  const hooks = { answer: undefined, git: undefined };
  const server = createServer(async (req, res) => {
    const t0 = now();
    if (token && req.url.startsWith('/team/')) { await hooks.git?.(req); return serveGit(req, res, gl.root, token); }
    if (jira.files.answer(req, res)) return;
    let raw = '';
    for await (const c of req) raw += c;
    const url = req.url ?? '';
    // (a cell's own answer: {status, json} or {status, type, bytes} – undefined: as always)
    const own = await hooks.answer?.({ method: req.method, url, raw });
    if (own) return own.bytes ? void res.writeHead(own.status ?? 200, { 'content-type': own.type ?? 'application/octet-stream' }).end(own.bytes) : void res.writeHead(own.status ?? 200, { 'content-type': 'application/json' }).end(JSON.stringify(own.json ?? {}));
    const u = new URL(url, 'http://x');
    const svc = url.startsWith('/rest/api/2') ? 'jira' : url.startsWith('/rest/api/content') || url.startsWith('/rest/api/user') || url.startsWith('/download') ? 'confluence' : url.startsWith('/api/v4') ? 'gitlab' : 'other';
    const json = (code, v) => {
      rec(svc, req, code, t0);
      res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(v));
    };
    const body = () => (raw ? JSON.parse(raw) : {});
    // ---- Jira
    if (u.pathname.startsWith('/rest/api/2/search')) { /* (unlisted: the query no longer returns it – its page still does) */ const l = jira.issues.filter((i) => !i.unlisted); return json(200, { issues: l, total: l.length }); }
    if (url === '/rest/api/2/serverInfo') return json(200, { version: '9.12.2', deploymentType: 'Server' });
    if (url === '/rest/api/2/myself') return json(200, { name: 'deniz', displayName: 'Deniz Test' });
    if (u.pathname === '/rest/api/2/mypermissions') return json(200, { permissions: { ADD_COMMENTS: { havePermission: true }, TRANSITION_ISSUES: { havePermission: true } } });
    const im = /^\/rest\/api\/2\/issue\/([^/?]+)(\/comment|\/transitions)?/.exec(u.pathname);
    if (im) {
      const it = jira.issues.find((i) => i.key === decodeURIComponent(im[1]));
      if (!it) return json(404, { errorMessages: ['Issue does not exist'] });
      if (im[2] === '/comment' && req.method === 'POST') {
        const b = String(body().body ?? '');
        jira.comments.push({ key: it.key, body: b, t: now() });
        it.fields.comment.comments.push({ id: String(100 + jira.comments.length), body: b, author: { displayName: 'Deniz Test', name: 'deniz' }, created: new Date().toISOString() });
        return json(201, { id: String(100 + jira.comments.length) });
      }
      if (im[2] === '/transitions') {
        if (req.method === 'GET') return json(200, { transitions: [{ id: '21', name: 'In Progress', to: { name: 'In Progress' } }, { id: '31', name: 'In Review', to: { name: 'In Review' } }, { id: '41', name: 'Done', to: { name: 'Done' } }] });
        const id = body().transition?.id;
        const name = { 21: 'In Progress', 31: 'In Review', 41: 'Done' }[id];
        jira.transitions.push({ key: it.key, to: name, t: now() });
        if (name) it.fields.status = { name };
        return json(204, {});
      }
      return json(200, it);
    }
    // ---- Confluence (bug reports, the update's download)
    if (url.startsWith('/download/')) {
      if (req.headers.authorization !== 'Bearer conf-token') return json(401, { message: 'not signed in' });
      return url.endsWith('/Kurultay.json') ? json(200, { version: appVersion, exe: 'Kurultay.exe', sha256: '0'.repeat(64), size: 1, notes: '' }) : json(404, {});
    }
    if (u.pathname.startsWith('/rest/api/content') || u.pathname === '/rest/api/user/current') {
      if (req.headers.authorization !== 'Bearer conf-token') return json(401, { message: 'not signed in' });
      const view = (pg, withBody) => ({ id: pg.id, title: pg.title, space: { key: 'KUR' }, version: { number: pg.version }, ...(withBody ? { body: { storage: { value: pg.body } } } : {}), _links: { webui: `/pages/viewpage.action?pageId=${pg.id}` } });
      const withBody = (u.searchParams.get('expand') ?? '').includes('body.storage');
      if (u.pathname === '/rest/api/user/current') return json(200, { displayName: 'Deniz Test' });
      const one = /^\/rest\/api\/content\/(\d+)$/.exec(u.pathname);
      if (one && req.method === 'GET') return confl.pages.has(one[1]) ? json(200, view(confl.pages.get(one[1]), withBody)) : json(404, { message: 'No content found' });
      if (u.pathname === '/rest/api/content' && req.method === 'GET') return json(200, { results: [...confl.pages.values()].filter((pg) => pg.title === u.searchParams.get('title')).map((pg) => view(pg, withBody)) });
      const b = body();
      if (u.pathname === '/rest/api/content' && req.method === 'POST') {
        const pg = { id: String(500 + confl.pages.size), title: b.title, parent: b.ancestors?.[0]?.id, version: 1, body: b.body.storage.value };
        confl.pages.set(pg.id, pg);
        return json(200, view(pg, false));
      }
      if (one && req.method === 'PUT') {
        if (confl.refuse) return json(403, { message: 'Not permitted' });
        const pg = confl.pages.get(one[1]);
        pg.version = b.version.number;
        pg.body = b.body.storage.value;
        return json(200, view(pg, false));
      }
    }
    // ---- GitLab
    const person = (n) => ({ username: n, name: { deniz: 'Deniz Test', ayse: 'Ayşe', ali: 'Ali' }[n] ?? n });
    const mrView = (m) => ({ iid: m.iid, id: 1000 + m.iid, project_id: 7, title: m.title, description: m.description, author: person(m.author), source_branch: m.branch, target_branch: m.target, web_url: `https://gitlab.local/team/shop/-/merge_requests/${m.iid}`, updated_at: new Date().toISOString(), sha: m.sha, draft: false, state: m.state ?? 'opened', user_notes_count: (m.talk ?? []).reduce((n, d) => n + d.notes.length, 0), reviewers: [person('deniz')], assignees: [], labels: [], references: { full: `team/shop!${m.iid}` }, diff_refs: { base_sha: m.base, start_sha: m.base, head_sha: m.sha } });
    if (svc === 'gitlab' && token && req.headers['private-token'] !== token) return json(401, { message: '401 Unauthorized' });
    if (svc === 'gitlab' && gitlab.down) return json(503, { message: '503 Service Unavailable' });
    if (url === '/api/v4/version') return json(200, { version: '17.5.1-ee' });
    if (url === '/api/v4/user') return json(200, person('deniz'));
    if (url === '/api/v4/personal_access_tokens/self') return json(200, { scopes: ['api'], expires_at: null });
    if (u.pathname === '/api/v4/merge_requests') return json(200, Object.values(MRS).filter((m) => (m.state ?? 'opened') === 'opened').map(mrView));
    if (u.pathname === '/api/v4/projects') return json(200, [{ id: 7, path_with_namespace: 'team/shop', http_url_to_repo: repoUrl, default_branch: 'main' }].filter((p) => p.path_with_namespace.includes(u.searchParams.get('search') ?? '')));
    const pm = /^\/api\/v4\/projects\/([^/]+)(\/.*)?$/.exec(u.pathname);
    if (pm) {
      const rest = pm[2] ?? '';
      if (!rest) return json(200, { id: 7, path_with_namespace: 'team/shop', http_url_to_repo: repoUrl, default_branch: 'main', permissions: { project_access: { access_level: 40 } } });
      if (rest === '/merge_requests' && req.method === 'GET') {
        const b = u.searchParams.get('source_branch');
        return json(200, Object.values(MRS).filter((m) => !b || m.branch === b).map(mrView));
      }
      if (rest === '/merge_requests' && req.method === 'POST') {
        const b = body();
        gitlab.created.push({ ...b, t: now() });
        if (Object.values(MRS).some((m) => m.branch === b.source_branch && (m.state ?? 'opened') === 'opened')) return json(409, { message: ['Another open merge request already exists for this source branch'] });
        const iid = 10 + gitlab.created.length;
        const sha = git(gl.bare, 'rev-parse', b.source_branch);
        git(gl.bare, 'update-ref', `refs/merge-requests/${iid}/head`, sha);
        MRS[iid] = { iid, sha, base: git(gl.bare, 'merge-base', b.target_branch, b.source_branch), branch: b.source_branch, target: b.target_branch, title: b.title, description: b.description, author: 'deniz' };
        return json(201, mrView(MRS[iid]));
      }
      const mm = /^\/merge_requests\/(\d+)(\/[a-z]+)?(?:\/([^/]+))?(\/notes)?$/.exec(rest);
      if (mm) {
        const m = MRS[mm[1]];
        if (!m) return json(404, { message: '404 Not found' });
        const talk = (m.talk ??= []);
        if (!mm[2]) return json(200, mrView(m));
        if (mm[2] === '/versions') return json(200, []);
        if (mm[2] === '/diffs' || mm[2] === '/changes') {
          const files = git(gl.bare, 'diff', '--no-color', m.base, m.sha).split(/^diff --git /m).filter(Boolean).map((part) => {
            const to = /^\+\+\+ b\/(.+)$/m.exec(part)?.[1] ?? '';
            const at = part.indexOf('\n@@ ');
            return { old_path: /^--- a\/(.+)$/m.exec(part)?.[1] ?? to, new_path: to, new_file: /^--- \/dev\/null/m.test(part), diff: at < 0 ? '' : part.slice(at + 1) };
          });
          return json(200, mm[2] === '/changes' ? { ...mrView(m), changes: files } : files);
        }
        if (mm[2] === '/discussions' && !mm[3]) {
          if (req.method === 'GET') return json(200, talk.map((d) => ({ id: d.id, notes: d.notes.map((n) => ({ id: n.id, body: n.body, author: person(n.author), created_at: new Date().toISOString(), system: false, resolvable: true, resolved: !!d.resolved, ...(n.position ? { position: { head_sha: m.sha, base_sha: m.base, start_sha: m.base, ...n.position } } : {}) })) })));
          const b = body();
          gitlab.posts.push({ iid: m.iid, kind: b.position ? 'line' : 'note', ...b, t: now() });
          const d = { id: `p${gitlab.posts.length}`, notes: [{ id: 700 + gitlab.posts.length, body: b.body, author: 'deniz', position: b.position }] };
          talk.push(d);
          return json(201, { id: d.id, notes: [{ id: d.notes[0].id }] });
        }
        if (mm[2] === '/notes' && req.method === 'POST') {
          const b = body();
          gitlab.posts.push({ iid: m.iid, kind: 'note', ...b, t: now() });
          talk.push({ id: `n${gitlab.posts.length}`, notes: [{ id: 800 + gitlab.posts.length, body: b.body, author: 'deniz' }] });
          return json(201, { id: 800 + gitlab.posts.length });
        }
        if (mm[2] === '/discussions' && mm[3]) {
          const d = talk.find((x) => x.id === decodeURIComponent(mm[3]));
          if (!d) return json(404, { message: '404 Not found' });
          if (mm[4] && req.method === 'POST') {
            const b = body();
            gitlab.replies.push({ iid: m.iid, discussion: d.id, body: b.body, t: now() });
            d.notes.push({ id: 900 + gitlab.replies.length, body: b.body, author: 'deniz' });
            return json(201, { id: 900 + gitlab.replies.length });
          }
          if (req.method === 'PUT') {
            d.resolved = true;
            gitlab.resolved.push({ iid: m.iid, discussion: d.id });
            return json(200, {});
          }
        }
        return json(404, { message: '404 Not found' });
      }
      if (rest === '/pipelines') {
        const sha = u.searchParams.get('sha');
        const p = sha && gitlab.pipelines.get(sha);
        return json(200, p ? [p] : []);
      }
      if (/^\/repository\/branches\//.test(rest)) return json(200, { name: decodeURIComponent(rest.split('/').pop()) });
      if (/^\/repository\/files\//.test(rest)) return json(404, { message: '404 File Not Found' });
      return json(200, {});
    }
    json(404, { message: 'not here' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  if (token) repoUrl = `${url}/team/shop.git`;

  /** a reviewer (Ali) comments on Kurultay's merge request: a line and the whole */
  const reviewerSays = (iid, text, at) => {
    const m = MRS[iid];
    (m.talk ??= []).push({ id: `r${m.talk.length + 1}`, notes: [{ id: 600 + m.talk.length, body: text, author: 'ali', ...(at ? { position: { new_path: at.path, old_path: at.path, new_line: at.line, position_type: 'text' } } : {}) }] });
  };

  // ---- Azure DevOps: the repository's own stand-in (dist/test/fake-azure.js), with git over HTTP
  let azure;
  try {
    const { fakeAzure } = await import(pathToFileURL(join(dirname(new URL(import.meta.url).pathname), '..', '..', '..', 'dist', 'test', 'fake-azure.js')).href);
    azure = await fakeAzure({ project: 'Shop', repo: 'shop', token: 'az-token', me: 'CORP\\deniz', files: SHOP });
  } catch (e) {
    azure = { error: e.message };
  }

  return {
    url,
    repoUrl,
    bare: gl.bare,
    jira,
    confl,
    gitlab,
    azure,
    hooks,
    openMr,
    reviewerSays,
    branchFiles(branch, target = 'main') {
      return git(gl.bare, 'diff', '--name-only', `${target}...${branch}`).split('\n').filter(Boolean).sort();
    },
    branches: () => git(gl.bare, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').filter(Boolean),
    show: (ref) => git(gl.bare, 'show', ref),
    log: (ref, n = 5) => git(gl.bare, 'log', '--format=%s%n%b%n--', `-${n}`, ref),
    close: async () => {
      server.closeAllConnections?.();
      server.close();
      await azure?.close?.().catch(() => undefined);
    },
  };
}
