import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, it } from 'node:test';
import { JiraWorker } from '../../src/integrations/jira-worker.js';
import { tmpProject } from '../helpers.js';
import { configFile, fakeServers, git, ok, remote } from './jira-fixtures.js';

describe('Jira: the merge request pipeline is followed, without waiting', () => {
  /** A fake GitLab CI: the first commit's pipeline runs, then ends as `first`; later commits pass. */
  function ci(first: { status: string; jobs?: Array<Record<string, unknown>>; trace?: string; target?: { status: string; jobs?: string[] } }) {
    const shas: string[] = [];
    const seen = new Map<string, number>();
    const handler = (method: string, url: string) => {
      const m = /\/pipelines\?sha=([0-9a-f]+)/.exec(url);
      if (m) {
        if (!shas.includes(m[1])) shas.push(m[1]);
        const n = (seen.get(m[1]) ?? 0) + 1;
        seen.set(m[1], n);
        const id = 10 + shas.indexOf(m[1]);
        const status = shas.indexOf(m[1]) === 0 ? (n === 1 ? 'running' : first.status) : 'success';
        return { code: 200, body: [{ id, status, web_url: `https://gitlab.local/team/app/-/pipelines/${id}` }] };
      }
      if (/\/pipelines\?ref=main/.test(url)) return { code: 200, body: first.target ? [{ id: 3, status: first.target.status }] : [] };
      if (/\/pipelines\/3\/jobs/.test(url)) return { code: 200, body: (first.target?.jobs ?? []).map((name, i) => ({ id: 90 + i, name })) };
      if (/\/pipelines\/10\/jobs/.test(url)) return { code: 200, body: first.jobs ?? [] };
      if (/\/jobs\/\d+\/trace/.test(url)) return { code: 200, body: first.trace ?? '' };
      return undefined;
    };
    return { handler, shas };
  }

  async function setup(first: Parameters<typeof ci>[0], gitlab: Record<string, unknown> = {}) {
    const bare = remote();
    const c = ci(first);
    const fake = await fakeServers([{ key: 'CI-1', summary: 'add() subtracts', description: '@kurultay fix add' }], c.handler);
    const home = tmpProject({});
    const cfgFile = join(home, 'config.json');
    writeFileSync(cfgFile, JSON.stringify({ endpoints: [{ name: 'e', baseUrl: 'http://127.0.0.1:1/v1' }], jira: { url: fake.url, token: 'jira-pat' }, gitlab: { repo: pathToFileURL(bare).href, url: fake.url, token: 'gl-token', workDir: join(home, 'work'), ...gitlab } }));
    const tasks: string[] = [];
    const worker = new JiraWorker({
      config: cfgFile,
      home,
      run: async (root, task) => {
        tasks.push(task);
        writeFileSync(join(root, 'calc.c'), `int add(int a, int b) { return a + b; }\nint round = ${tasks.length};\n`);
        return ok(['calc.c']);
      },
    });
    const state = () => JSON.parse(readFileSync(join(home, 'jira-state.json'), 'utf8')).issues['CI-1'];
    return { bare, fake, worker, tasks, state, c };
  }

  it('a failure caused by the change gets a fix round on the same branch; the next pipeline passes', async () => {
    const trace = '\x1b[32msection_start:1:build\r\x1b[0mRunning make\ncalc.c:1:40: error: expected \';\' before \'}\' token\nmake: *** [all] Error 1\nERROR: Job failed: exit code 1\n';
    const { worker, tasks, state, fake, bare, c } = await setup({ status: 'failed', jobs: [{ id: 5, name: 'build', stage: 'build', failure_reason: 'script_failure' }], trace, target: { status: 'success' } });
    const p1 = await worker.pass();
    assert.equal(p1.done[0].status, 'merge-request');
    assert.equal(state().ci.round, 0);
    assert.equal(c.shas.length, 0, 'looked at from the next pass on; nothing waits');
    await worker.pass();
    assert.equal(state().ci.status, 'running');
    const p2 = await worker.pass();
    assert.equal(tasks.length, 2, 'one fix round');
    assert.match(tasks[1], /CI pipeline of the merge request failed \(pipeline #10[\s\S]*Job "build" \(stage build\)[\s\S]*expected ';' before '}' token/);
    assert.doesNotMatch(tasks[1], /\x1b|section_start/, 'colour codes and section markers are removed');
    assert.equal(p2.done[0].status, 'merge-request');
    assert.equal(state().ci.round, 1);
    assert.equal(c.shas.length, 1, 'the new commit\'s pipeline: from the next pass on');
    assert.match(git(bare, 'show', `${state().ci.sha}:calc.c`), /round = 2;/, 'the fix is pushed on the branch');
    await worker.pass();
    assert.equal(c.shas.length, 2);
    assert.equal(state().ci, undefined, 'done following');
    assert.equal(tasks.length, 2);
    const comments = fake.comments('CI-1').join('\n---\n');
    assert.match(comments, /pipeline \[#11\|https:\/\/gitlab\.local\/team\/app\/-\/pipelines\/11\] of the merge request passed/);
  });

  it('a failure of the environment is reported, the code is not changed', async () => {
    const { worker, tasks, state, fake } = await setup({ status: 'failed', jobs: [{ id: 5, name: 'build', failure_reason: 'script_failure' }], trace: '[ERROR] Failed to execute goal on project app: Could not resolve dependencies for project com.acme:app:jar:1.0: Could not transfer artifact x from nexus\n', target: { status: 'success' } });
    for (let i = 0; i < 3; i++) await worker.pass();
    assert.equal(tasks.length, 1);
    assert.equal(state().ci, undefined);
    assert.match(fake.comments('CI-1').join('\n'), /failed, but not because of the change \(outside the change: build \(Could not resolve dependencies/);
  });

  it('a runner failure (GitLab\'s own reason) is the environment too', async () => {
    const { worker, tasks, fake } = await setup({ status: 'failed', jobs: [{ id: 5, name: 'test', failure_reason: 'runner_system_failure' }], trace: 'boom' });
    for (let i = 0; i < 3; i++) await worker.pass();
    assert.equal(tasks.length, 1);
    assert.match(fake.comments('CI-1').join('\n'), /runner system failure/);
  });

  it('a job that fails on the target branch too is not the change\'s', async () => {
    const { worker, tasks, fake } = await setup({ status: 'failed', jobs: [{ id: 5, name: 'unit-tests', failure_reason: 'script_failure' }], trace: 'Tests run: 10, Failures: 2\nBUILD FAILURE', target: { status: 'failed', jobs: ['unit-tests'] } });
    for (let i = 0; i < 3; i++) await worker.pass();
    assert.equal(tasks.length, 1);
    assert.match(fake.comments('CI-1').join('\n'), /failing on main too: unit-tests/);
  });

  it('no fix rounds left: left to a person, with the log excerpt', async () => {
    const { worker, tasks, state, fake } = await setup({ status: 'failed', jobs: [{ id: 5, name: 'build', failure_reason: 'script_failure' }], trace: 'Main.java:3: error: cannot find symbol\nBUILD FAILURE' }, { pipelineFixRounds: 0 });
    for (let i = 0; i < 3; i++) await worker.pass();
    assert.equal(tasks.length, 1);
    assert.equal(state().ci, undefined);
    assert.match(fake.comments('CI-1').join('\n'), /still fails: build \(script failure\)\. A person needs to look at it\.[\s\S]*cannot find symbol/);
  });

  it('GitLab errors only skip a look; canceled and missing pipelines end the following; an interrupted fix round goes on', async () => {
    const bare = remote();
    let mode: 'error' | 'canceled' | 'none' = 'error';
    const fake = await fakeServers([{ key: 'CI-2', summary: 's', description: '@kurultay x' }], (_m, url) => {
      if (!/\/pipelines\?sha=/.test(url)) return undefined;
      if (mode === 'error') return { code: 500, body: { message: 'boom' } };
      return { code: 200, body: mode === 'canceled' ? [{ id: 20, status: 'canceled' }] : [] };
    });
    const home = tmpProject({});
    const cfgFile = join(home, 'config.json');
    writeFileSync(cfgFile, JSON.stringify({ endpoints: [{ name: 'e', baseUrl: 'http://127.0.0.1:1/v1' }], jira: { url: fake.url, token: 'jira-pat' }, gitlab: { repo: pathToFileURL(bare).href, url: fake.url, token: 'gl-token', workDir: join(home, 'work') } }));
    const tasks: string[] = [];
    const worker = new JiraWorker({ config: cfgFile, home, run: async (root, task) => (tasks.push(task), writeFileSync(join(root, 'calc.c'), `int round = ${tasks.length};\n`), ok(['calc.c'])) });
    const statePath = join(home, 'jira-state.json');
    const state = () => JSON.parse(readFileSync(statePath, 'utf8')).issues['CI-2'];
    const patch = (f: (st: Record<string, unknown>) => void) => {
      const all = JSON.parse(readFileSync(statePath, 'utf8'));
      f(all.issues['CI-2']);
      writeFileSync(statePath, JSON.stringify(all));
    };
    await worker.pass();
    await worker.pass();
    assert.ok(state().ci, 'a server error keeps following');
    assert.match(readFileSync(join(home, 'jira.log'), 'utf8'), /pipeline\s+could not be read \(GitLab: HTTP 500/);
    mode = 'canceled';
    await worker.pass();
    assert.equal(state().ci, undefined);
    // no pipeline at all for a quarter of an hour: not followed
    patch((st) => (st.ci = { sha: 'abc', repo: pathToFileURL(bare).href, target: 'main', since: new Date(Date.now() - 20 * 60_000).toISOString(), round: 0 }));
    mode = 'none';
    await worker.pass();
    assert.equal(state().ci, undefined);
    assert.match(readFileSync(join(home, 'jira.log'), 'utf8'), /none was started for the merge request/);
    // a fix round that was stopped (the issue may have left the query): the next pass goes on with it
    patch((st) => Object.assign(st, { status: 'working', ciFixRound: 1, requests: ['The CI pipeline of the merge request failed (pipeline #9). Fix it.'] }));
    const r = await worker.pass();
    assert.equal(r.done.find((d) => d.key === 'CI-2')?.status, 'merge-request');
    assert.match(tasks.at(-1)!, /The CI pipeline of the merge request failed \(pipeline #9\)/);
    assert.equal(state().ci.round, 1);
    assert.equal(state().ciFixRound, undefined);
  });

  it('a pipeline that does not finish in time is no longer followed; followPipeline false turns it off', async () => {
    const slow = await setup({ status: 'running' }, { pipelineWaitMinutes: 0 });
    await slow.worker.pass();
    await slow.worker.pass();
    assert.equal(slow.state().ci, undefined);
    assert.match(slow.fake.comments('CI-1').join('\n'), /has not finished after/);
    const off = await setup({ status: 'failed' }, { followPipeline: false });
    await off.worker.pass();
    assert.equal(off.state().ci, undefined);
    assert.equal(off.c.shas.length, 0, 'GitLab is not asked');
  });
});

describe('Jira: the comments on the merge request are followed and closed', () => {
  interface Note { id: number; body: string; author: { username: string; name: string }; created_at: string; resolvable: boolean; resolved?: boolean; position?: Record<string, unknown> }
  /** A fake GitLab merge request (iid 7) with discussions: comments, replies and resolving. */
  function mrServer() {
    const g = { state: 'opened', discussions: [] as Array<{ id: string; notes: Note[] }>, next: 500, broken: false, replies: [] as Array<{ discussion: string; body: string }>, resolved: [] as string[], reads: 0 };
    const person = { username: 'oz', name: 'Ozkan' };
    const add = (body: string, o: { path?: string; line?: number; resolvable?: boolean; to?: string } = {}) => {
      const n: Note = { id: g.next++, body, author: person, created_at: new Date().toISOString(), resolvable: o.resolvable ?? true, ...(o.path ? { position: { new_path: o.path, old_path: o.path, new_line: o.line ?? null, head_sha: 'abc1234def' } } : {}) };
      const d = o.to ? g.discussions.find((x) => x.id === o.to)! : { id: `d${g.discussions.length + 1}`, notes: [] };
      if (!o.to) g.discussions.push(d);
      // a reply in a resolved thread leaves it resolved (as GitLab does)
      if (d.notes.length && d.notes.every((x) => !x.resolvable || x.resolved)) n.resolved = true;
      d.notes.push(n);
      return d.id;
    };
    const handler = (method: string, url: string, body?: unknown) => {
      const m = /\/api\/v4\/projects\/[^/]+\/merge_requests\/7(\/discussions)?(?:\/(d\d+))?(\/notes)?(?:\?(.*))?$/.exec(url.split('&per_page')[0]);
      if (!m) return undefined;
      if (g.broken) return { code: 500, body: 'down' };
      if (!m[1]) return { code: 200, body: { iid: 7, project_id: 1, state: g.state, web_url: 'https://gitlab.local/team/app/-/merge_requests/7' } };
      if (!m[2] && method === 'GET') {
        g.reads++;
        return { code: 200, body: g.discussions };
      }
      const d = g.discussions.find((x) => x.id === m[2]);
      if (!d) return { code: 404, body: {} };
      if (m[3] && method === 'POST') {
        const n: Note = { id: g.next++, body: (body as { body: string }).body, author: person, created_at: new Date().toISOString(), resolvable: d.notes[0].resolvable };
        d.notes.push(n);
        g.replies.push({ discussion: d.id, body: n.body });
        return { code: 201, body: { id: n.id } };
      }
      if (method === 'PUT' && /resolved=true/.test(m[4] ?? '')) {
        for (const n of d.notes) if (n.resolvable) n.resolved = true;
        g.resolved.push(d.id);
        return { code: 200, body: {} };
      }
      return undefined;
    };
    return { g, add, handler };
  }

  async function setup(gitlab: Record<string, unknown> = {}, act?: (root: string, task: string, n: number) => ReturnType<typeof ok> | { status: 'completed'; changedFiles: string[]; reportPath: string; noChange: string } | undefined) {
    const bare = remote();
    const mr = mrServer();
    const fake = await fakeServers([{ key: 'MR-1', summary: 'add() subtracts', description: '@kurultay fix add' }], mr.handler);
    const home = tmpProject({});
    const cfgFile = join(home, 'config.json');
    writeFileSync(cfgFile, JSON.stringify({ endpoints: [{ name: 'e', baseUrl: 'http://127.0.0.1:1/v1' }], jira: { url: fake.url, token: 'jira-pat' }, gitlab: { repo: pathToFileURL(bare).href, url: fake.url, token: 'gl-token', workDir: join(home, 'work'), followPipeline: false, ...gitlab } }));
    const tasks: string[] = [];
    const worker = new JiraWorker({
      config: cfgFile,
      home,
      run: async (root, task) => {
        tasks.push(task);
        const r = act?.(root, task, tasks.length);
        if (r) return r;
        writeFileSync(join(root, 'calc.c'), `int add(int a, int b) { return a + b; }\nint round = ${tasks.length};\n`);
        return ok(['calc.c']);
      },
    });
    const state = () => JSON.parse(readFileSync(join(home, 'jira-state.json'), 'utf8')).issues['MR-1'];
    return { bare, fake, worker, tasks, state, mr };
  }

  it('an unresolved thread on a line is handed over, fixed on the same branch, answered with the commit and resolved – once', async () => {
    const { worker, tasks, state, mr, bare, fake } = await setup();
    await worker.pass();
    assert.equal(tasks.length, 1);
    assert.deepEqual(state().mrNotes, { repo: state().mrNotes.repo, iid: 7, seen: {}, mine: [] });
    await worker.pass();
    assert.equal(tasks.length, 1, 'no comment yet: no run');
    const d1 = mr.add('Bu fonksiyonun adı sum olmalı, add değil.', { path: 'calc.c', line: 1 });
    const r = await worker.pass();
    assert.equal(tasks.length, 2, 'one round for the comment');
    assert.match(tasks[1], /# Follow-up[\s\S]*Review comment on calc\.c line 1 \(line numbers as of commit abc1234d\)\nOzkan: Bu fonksiyonun adı sum olmalı, add değil\.\n\nMake the change it asks for on this branch\. If no change is needed[\s\S]*goes back to the reviewer/);
    assert.equal(r.done[0].status, 'merge-request');
    const head = git(bare, 'rev-parse', '--short=8', 'kurultay/MR-1').trim();
    assert.match(git(bare, 'show', 'kurultay/MR-1:calc.c'), /round = 2;/, 'the change is pushed on the same branch');
    assert.equal(mr.g.replies.length, 1);
    assert.equal(mr.g.replies[0].discussion, d1);
    assert.equal(mr.g.replies[0].body, `Done in ${head}: \`calc.c\`.\n\n— Kurultay`);
    assert.deepEqual(mr.g.resolved, [d1]);
    assert.equal(state().mrRound, undefined);
    assert.ok(state().mrNotes.mine.length === 1, 'its own reply is remembered');
    assert.match(fake.comments('MR-1').join('\n'), /merge request[^\n]*\nDone on request: Review comment on calc\.c line 1 /);
    // its own reply is not read as a request; nothing new: no run
    await worker.pass();
    await worker.pass();
    assert.equal(tasks.length, 2);
  });

  it('a reply after Kurultay – in a resolved thread too – hands it over again; "no change" is answered and left open, and Jira hears nothing', async () => {
    const { worker, tasks, mr, fake } = await setup({}, (_root, _task, n) => (n === 3 ? { status: 'completed', changedFiles: [], reportPath: '', noChange: 'add() zaten a + b döndürüyor; isim değişikliği çağıranları bozar.' } : undefined));
    await worker.pass();
    const d1 = mr.add('a - b olmamalı', { path: 'calc.c', line: 1 });
    await worker.pass();
    assert.deepEqual(mr.g.resolved, [d1]);
    const jiraBefore = fake.comments('MR-1').length;
    mr.add('İsmini de sum yap lütfen', { to: d1 });
    await worker.pass();
    assert.equal(tasks.length, 3, 'the reply in the resolved thread is a new request');
    assert.match(tasks[2], /Ozkan: a - b olmamalı[\s\S]*Kurultay: Done in [0-9a-f]+[\s\S]*Ozkan: İsmini de sum yap lütfen/, 'the whole thread, Kurultay\'s part named');
    assert.equal(mr.g.replies.length, 2);
    assert.equal(mr.g.replies[1].body, 'No change was made: add() zaten a + b döndürüyor; isim değişikliği çağıranları bozar.\n\n— Kurultay');
    assert.deepEqual(mr.g.resolved, [d1], 'not resolved again for "no change"');
    assert.equal(fake.comments('MR-1').length, jiraBefore, 'the answer is on the merge request, not on the issue');
    await worker.pass();
    assert.equal(tasks.length, 3);
  });

  it('a plain comment is taken only with the mention; several comments go in one round, each answered', async () => {
    const { worker, tasks, mr } = await setup();
    await worker.pass();
    mr.add('Güzel olmuş', { resolvable: false });
    await worker.pass();
    assert.equal(tasks.length, 1, 'a plain comment without the mention is not a request');
    const general = mr.add('@kurultay bir de birim testi ekle', { resolvable: false });
    const line = mr.add('Burada taşma olabilir', { path: 'calc.c', line: 1 });
    await worker.pass();
    assert.equal(tasks.length, 2, 'one round for both');
    assert.match(tasks[1], /Review comment on the merge request\nOzkan: bir de birim testi ekle\n/);
    assert.doesNotMatch(tasks[1], /Güzel olmuş|@kurultay/);
    assert.match(tasks[1], /Review comment on calc\.c line 1 /);
    assert.deepEqual(mr.g.replies.map((x) => x.discussion).sort(), [general, line].sort());
    assert.deepEqual(mr.g.resolved, [line], 'the single comment cannot be resolved; the thread is');
  });

  it('a merged merge request is no longer followed; GitLab errors only skip a look; a failed round is answered and not repeated', async () => {
    const { worker, tasks, mr, state } = await setup({}, (_root, _task, n) => {
      if (n === 2) throw new Error('the agent crashed');
      return undefined;
    });
    await worker.pass();
    mr.g.broken = true;
    mr.add('Değişken adını düzelt', { path: 'calc.c', line: 1 });
    await worker.pass();
    assert.equal(tasks.length, 1, 'GitLab down: nothing is started');
    assert.ok(state().mrNotes, 'still followed');
    mr.g.broken = false;
    await worker.pass();
    assert.equal(tasks.length, 2);
    assert.match(mr.g.replies[0].body, /^Kurultay could not finish this: the agent crashed\. Reply here to hand it over again\./);
    assert.deepEqual(mr.g.resolved, []);
    await worker.pass();
    assert.equal(tasks.length, 2, 'not started again on every look');
    mr.g.state = 'merged';
    const reads = mr.g.reads;
    await worker.pass();
    assert.equal(state().mrNotes, undefined, 'merged: done following');
    mr.add('Merge sonrası yorum', { path: 'calc.c', line: 1 });
    await worker.pass();
    assert.equal(mr.g.reads, reads, 'its discussions are not read any more');
    assert.equal(tasks.length, 2);
  });

  it('off, or without a token: the merge request\'s comments are not read', async () => {
    for (const gitlab of [{ followMrComments: false }]) {
      const { worker, tasks, mr, state } = await setup(gitlab);
      await worker.pass();
      mr.add('Bunu düzelt', { path: 'calc.c', line: 1 });
      await worker.pass();
      assert.equal(tasks.length, 1);
      assert.equal(mr.g.reads, 0);
      assert.equal(state().mrNotes, undefined);
    }
  });
});

describe('Jira: the agent\'s own commits', () => {
  it('are kept on the branch; a header that is not Conventional Commits is renamed, one that is stays; nothing left: no commit of Kurultay', async () => {
    const bare = remote();
    const fake = await fakeServers([{ key: 'CC-1', summary: 'add() subtracts', description: '@kurultay fix add' }]);
    const home = tmpProject({});
    const cfgFile = configFile(home, fake.url, bare);
    const worker = new JiraWorker({
      config: cfgFile,
      home,
      run: async (root) => {
        const commit = (msg: string) => git(root, '-c', 'user.name=agent', '-c', 'user.email=agent@x', 'commit', '-qam', msg);
        writeFileSync(join(root, 'calc.c'), 'int add(int a, int b) { return a + b; }\n');
        commit('CC-1: add returned a-b');
        writeFileSync(join(root, 'calc.c'), 'int add(int a, int b) { return a + b; } /* fixed */\n');
        commit('fix: note the fix');
        return ok(['calc.c']);
      },
    });
    const r = await worker.pass();
    assert.equal(r.done[0].status, 'merge-request');
    const log = git(bare, 'log', '--format=%s|%an', 'main..kurultay/CC-1').trim().split('\n');
    assert.deepEqual(log, ['fix: note the fix|agent', 'feat: add returned a-b|agent'], 'two commits of the agent, no third one; the first renamed (the type of the work: feat, as Kurultay names this issue)');
    assert.match(git(bare, 'log', '-1', '--format=%B', 'kurultay/CC-1~1'), /^feat: add returned a-b\n\nRefs: CC-1\s*$/);
    assert.match(git(bare, 'show', 'kurultay/CC-1:calc.c'), /fixed/);
  });
});

describe('Jira: a Turkish (Windows-1254) file the agent writes back as UTF-8', () => {
  it('is committed in its own encoding, with its letters', async () => {
    const { encodeText } = await import('../../src/util/encoding.js');
    const cp = (t: string) => encodeText(t, 'windows-1254');
    const base = tmpProject({}, { prefix: 'k-jira-cp-' });
    const bare = join(base, 'app.git');
    mkdirSync(bare);
    git(bare, 'init', '-q', '--bare', '-b', 'main');
    const seed = join(base, 'seed');
    mkdirSync(seed);
    git(seed, 'init', '-q', '-b', 'main');
    const text = '// Ödenecek tutar: ışık\r\nint oran = 1000;\r\n';
    writeFileSync(join(seed, 'Fatura.java'), cp(text));
    git(seed, 'add', '.');
    git(seed, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', 'commit', '-qm', 'init');
    git(seed, 'push', '-q', bare, 'main');
    const fake = await fakeServers([{ key: 'TR-1', summary: 'Oran yanlış', description: '@kurultay oranı düzelt' }]);
    const home = tmpProject({});
    const worker = new JiraWorker({
      config: configFile(home, fake.url, bare),
      home,
      run: async (root) => {
        const t = readFileSync(join(root, 'Fatura.java'), 'utf8');
        writeFileSync(join(root, 'Fatura.java'), t.replace('1000', '100'), 'utf8');
        return ok(['Fatura.java']);
      },
    });
    const r = await worker.pass();
    assert.equal(r.done[0].status, 'merge-request');
    const branch = git(bare, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/kurultay/').trim();
    const committed = execFileSync('git', ['cat-file', 'blob', `${branch}:Fatura.java`], { cwd: bare });
    // its letters in Windows-1254 (the line ends are git's to choose: core.autocrlf on a Windows machine stores LF)
    const { decodeText } = await import('../../src/util/encoding.js');
    const d = decodeText(committed);
    assert.equal(d.encoding, 'windows-1254');
    assert.equal(d.text.replace(/\r/g, ''), text.replace('1000', '100').replace(/\r/g, ''));
  });
});
