import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { desktopAgentKit, type DesktopAgentKit } from '../desktop-agent.js';
import { HOLDS, pausedQueue } from '../helpers.js';
import type { DesktopService } from '../../src/desktop/service.js';

/**
 * Every call the desktop window makes to Kurultay, with nothing given, with names of things that are not there,
 * and with every wrong kind of value: each one answers, or says in words what is missing or wrong – never
 * a programming error, never "[object Object]" or "undefined", never something done on the wrong thing (a review of
 * the folder the app runs in, a Jira run left behind by one that could not start).
 */

const OK = 'ok';
const SKIP = 'skip';
type Expect = RegExp | typeof OK | typeof SKIP;
/** the call, what it does with nothing given, what it does with names of things that are not there */
const CALLS: Array<[string, Expect, Expect]> = [
  ['app.info', OK, OK],
  ['status.get', OK, OK],
  ['models.list', OK, OK],
  ['models.rows', OK, OK],
  ['settings.get', OK, OK],
  ['settings.save', OK, OK],
  ['test.jira', OK, OK],
  ['test.gitlab', OK, OK],
  ['test.azure', OK, OK],
  ['test.server', OK, OK],
  ['test.helper', OK, OK],
  ['agents.list', OK, OK],
  ['agents.window', OK, OK],
  ['agents.check', /^which agent\?$/, SKIP],
  ['agents.core', /^which agent\?$/, /^no such agent: nope$/],
  ['agents.core.save', /^which agent\?$/, /^no such agent: nope$/],
  ['agents.core.reset', /^which agent\?$/, /^no such agent: nope$/],
  ['agents.core.launch', /^which agent\?$/, /^no such agent: nope$/],
  ['test.models', OK, SKIP],
  ['test.added', OK, OK],
  ['test.wait', OK, OK],
  ['test.stop', OK, OK],
  ['test.status', OK, OK],
  ['projects.list', OK, OK],
  ['projects.add', /^which folder\?$/, /^not a folder: \/nope$/],
  ['projects.remove', /^which project\?$/, OK],
  ['sessions.start', /^write what to do$/, /^write what to do$/],
  ['sessions.send', /^which session\?$/, /^no such session: nope$/],
  ['sessions.setAgent', /^which session\?$/, /^no such session: nope$/],
  ['sessions.setModel', /^which session\?$/, /^no such session: nope$/],
  ['sessions.get', /^which session\?$/, /^no such session: nope$/],
  ['sessions.stream', /^which session\?$/, /^no such session: nope$/],
  ['sessions.live', /^which session\?$/, /^no such session: nope$/],
  ['sessions.takeUnsent', /^which session\?$/, /^no such session: nope$/],
  ['sessions.box', /^which session\?$/, /^no such session: nope$/],
  ['sessions.stop', /^which session\?$/, OK],
  ['sessions.discard', /^which session\?$/, /^no such session: nope$/],
  ['sessions.answer', /^nothing waits for an answer$/, /^nothing waits for an answer$/],
  ['models.answer', /^the model is not asked about any more$/, /^the model is not asked about any more$/],
  ['sessions.reply', /^nothing waits for an answer$/, /^nothing waits for an answer$/],
  ['sessions.credentials', /^nothing waits for credentials$/, /^nothing waits for credentials$/],
  ['sessions.diff', /^which session\?$/, /^no such session: nope$/],
  ['sessions.diffComment', /^which session\?$/, /^no such session: nope$/],
  ['sessions.diffComments.send', /^which session\?$/, /^no such session: nope$/],
  ['sessions.diffComments.clear', /^which session\?$/, /^no such session: nope$/],
  ['git.status', /^which project\?$/, /^the folder \/nope does not exist$/],
  ['git.diff', /^which project\?$/, /^the folder \/nope does not exist$/],
  ['git.show', /^which project\?$/, /^the folder \/nope does not exist$/],
  ['git.stage', /^which project\?$/, /^the folder \/nope does not exist$/],
  ['git.discard', /^which project\?$/, /^the folder \/nope does not exist$/],
  ['git.commit', /^which project\?$/, /^the folder \/nope does not exist$/],
  ['files.add', /^file: it is empty$/, /^nope: it is not there any more$/],
  ['files.get', OK, OK],
  ['pictures.next', OK, OK],
  ['pictures.seen', OK, OK],
  ['files.remove', OK, OK],
  ['git.branch', /^which project\?$/, /^the folder \/nope does not exist$/],
  ['git.branches', /^which project\?$/, /^the folder \/nope does not exist$/],
  ['git.checkout', /^which project\?$/, /^the folder \/nope does not exist$/],
  ['git.pull', /^which project\?$/, /^the folder \/nope does not exist$/],
  ['git.push', /^which project\?$/, /^the folder \/nope does not exist$/],
  ['git.request', /^which project\?$/, /^the folder \/nope does not exist$/],
  ['git.where', /^which project\?$/, /^the folder \/nope does not exist$/],
  ['git.message', /^which project\?$/, /^the folder \/nope does not exist$/],
  ['sessions.remove', /^which session\?$/, /^no such session: nope$/],
  ['jira.list', OK, OK],
  ['jira.run', /^which issue\?$/, /^choose where the work on NOPE-1 is done/],
  ['jira.setModel', /^which issue\?$/, OK],
  ['jira.place', /^which issue\?$/, OK],
  ['bugs.where', OK, OK],
  // a page of the real server is not written to from here: covered with a stand-in Confluence (bugs.test.ts)
  ['bugs.report', /^write what the bug is \(its title\)$/, SKIP],
  ['jira.openLocal', /^which folder\?$/, /^not a folder: \/nope$/],
  ['jira.request', /^which issue\?$/, OK],
  ['jira.repos', /^GitLab is not set up – its address and token are in Settings › Git$/, /^GitLab is not set up – its address and token are in Settings › Git$/],
  ['jira.branches', /^which repository\?$/, /^the branches of nope could not be read: 'nope' does not appear to be a git repository$/],
  ['jira.finish', /^which issue\?$/, /^NOPE-1 is not being worked on with you – Run it \(manual\) first$/],
  ['jira.stop', OK, OK],
  ['jira.issue', /^Jira is not configured$/, /^Jira is not configured$/],
  ['jira.file', /^Jira is not configured$/, /^Jira is not configured$/],
  ['ask.list', OK, OK],
  ['ask.get', /^no such question$/, /^no such question$/],
  ['ask.send', /^write the question first$/, /^write the question first$/],
  ['ask.stream', /^no such question$/, OK],
  ['ask.stop', /^which question\?$/, OK],
  ['ask.remove', /^no such question$/, OK],
  ['goals.list', OK, OK],
  ['goals.add', /^which issue\?$/, /^write the note first$/],
  ['goals.remove', /^no such note$/, /^no such note$/],
  ['jira.queue', OK, OK],
  ['jira.queue.add', /^which issue\?$/, /^choose where the work on NOPE-1 is done/],
  ['jira.queue.remove', OK, OK],
  ['jira.queue.move', OK, OK],
  ['jira.queue.pause', OK, OK],
  ['jira.queue.clearHistory', OK, OK],
  ['jira.clean', /^which issue\?$/, /^no repository is known for NOPE-1$/],
  ['reviews.now', OK, OK],
  ['reviews.list', OK, OK],
  ['reviews.get', /^which merge request\?$/, /^not a merge request: nope$/],
  ['reviews.fix', /^which merge request\?$/, /^not a merge request: nope$/],
  ['reviews.fixChoose', /^which merge request\?$/, /^which comment\?$/],
  ['reviews.fixDo', /^which merge request\?$/, /^nobody works on the comments of this merge request – Fix with AI starts it$/],
  ['reviews.fixCancel', /^which merge request\?$/, OK],
  ['reviews.fixStop', /^which merge request\?$/, /^nobody works on these comments$/],
  ['reviews.start', /^which merge request\?$/, /^not a merge request: nope$/],
  ['reviews.stop', /^which merge request\?$/, OK],
  ['reviews.publish', /^no review of this merge request$/, /^no review of this merge request$/],
  ['reviews.edit', /^no review of this merge request$/, /^no review of this merge request$/],
  ['reviews.summary', /^no review of this merge request$/, /^no review of this merge request$/],
  ['reviews.byHandDone', /^no review of this merge request$/, /^no review of this merge request$/],
  ['reviews.discard', /^no review of this merge request$/, /^no review of this merge request$/],
  ['reviews.notes', /^a review is named by its merge request \(id\) or its project folder \(root\)$/, OK],
  ['reviews.addNote', /^a review is named by its merge request \(id\) or its project folder \(root\)$/, /^the note is empty$/],
  ['reviews.removeNote', /^a review is named by its merge request \(id\) or its project folder \(root\)$/, OK],
  ['local.list', OK, OK],
  ['local.get', /^which project\?$/, /^the folder \/nope does not exist$/],
  ['local.start', /^which project\?$/, /^the folder \/nope does not exist$/],
  ['local.stop', /^which project\?$/, OK],
  ['local.apply', /^which project\?$/, /^no review of this project$/],
  ['local.applyAll', /^which project\?$/, /^no review of this project$/],
  ['local.discard', /^which project\?$/, /^no review of this project$/],
  ['local.toAgent', /^which project\?$/, /^no review of this project$/],
  ['local.skip', /^which project\?$/, /^no review of this project$/],
  ['local.remove', /^which project\?$/, /^no review of this project$/],
  ['reviews.queue', /^which merge request\?$/, /^not a merge request: nope$/],
  ['skills.list', OK, OK],
  ['skills.all', OK, OK],
  ['skills.issue', OK, OK],
  ['skills.save', /^which project\?$/, /^no such project: \/nope$/],
  ['skills.new', OK, OK],
  ['skills.delete', /^which project\?$/, /^no such project: nope$/],
  ['skills.import', /^which project\?$/, /^no such project: \/nope$/],
  ['log.text', /^no log to copy$/, /^no log to copy$/],
  ['update.status', OK, OK],
  // (update.check asks the download server: its paths are the update's own tests)
  ['update.check', SKIP, SKIP],
  ['update.applied', OK, OK],
];
const UNKNOWN = { id: 'nope', key: 'NOPE-1', root: '/nope', project: '/nope', path: '/nope', name: 'nope', scope: 'nope', finding: 'nope', branch: 'nope', repo: 'nope', note: 'nope', turn: 'nope' };
const KEYS = ['id', 'key', 'root', 'project', 'path', 'name', 'scope', 'finding', 'branch', 'repo', 'note', 'turn', 'text', 'paths', 'files', 'message', 'source', 'mode', 'values', 'answers', 'log', 'by', 'step', 'line', 'yes', 'on', 'refresh', 'kind', 'agent', 'model', 'summary', 'body', 'severity', 'suggestion', 'folder', 'title', 'label', 'search', 'pass', 'user', 'action', 'side', 'code', 'stepText', 'paused', 'skip', 'force', 'anyway', 'remove', 'target', 'previousTarget', 'tag', 'keywords', 'enabled', 'always', 'previous', 'access', 'general', 'git', 'issue', 'session', 'sha', 'comment', 'do', 'why', 'stay', 'into'];
const every = (v: unknown) => Object.fromEntries(KEYS.map((k) => [k, v]));
/** a message as on Linux: /nope is D:\\nope on Windows once resolved */
const norm = (m: string) => m.replace(/[A-Za-z]:\\nope/g, '/nope');

describe('every call of the window', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  before(async () => {
    kit = await desktopAgentKit('k-app-calls');
    svc = kit.service();
  });
  after(async () => kit?.close());

  const outcome = async (method: string, params: Record<string, unknown>) => {
    try {
      return { ok: true as const, value: await svc.call(method, params) };
    } catch (e) {
      return { ok: false as const, error: e as Error };
    }
  };

  it('the table covers every call the service answers – a new one is added here too', () => {
    const src = readFileSync(join(process.cwd(), 'src', 'desktop', 'service.ts'), 'utf8');
    const body = src.slice(src.indexOf('async call(method'), src.indexOf('default:\n        throw new Error(`unknown request'));
    const cases = [...body.matchAll(/case '([^']+)'/g)].map((m) => m[1]);
    assert.deepEqual(CALLS.map((c) => c[0]).sort(), [...new Set(cases)].sort());
  });

  it('nothing given: each call answers, or says what is missing', async () => {
    for (const [method, empty] of CALLS) {
      if (empty === SKIP) continue;
      const r = await outcome(method, {});
      if (empty === OK) assert.ok(r.ok, `${method}: ${r.ok ? '' : r.error.message}`);
      else {
        assert.ok(!r.ok, `${method} should refuse: ${JSON.stringify(r.ok && r.value).slice(0, 200)}`);
        assert.match(norm(r.error.message), empty, method);
      }
    }
  });

  it('names of things that are not there: each call says so (or there is nothing to do)', async () => {
    for (const [method, , unknown] of CALLS) {
      if (unknown === SKIP) continue;
      const r = await outcome(method, UNKNOWN);
      if (unknown === OK) assert.ok(r.ok, `${method}: ${r.ok ? '' : r.error.message}`);
      else {
        assert.ok(!r.ok, `${method} should refuse: ${JSON.stringify(r.ok && r.value).slice(0, 200)}`);
        assert.match(norm(r.error.message), unknown, method);
      }
    }
  });

  it('every wrong kind of value – numbers, null, lists, objects, true – in every parameter: a clear answer or refusal, never a programming error', async () => {
    const before = (await svc.call('settings.get')) as { access: { models: string[]; baseUrl: string } };
    for (const [label, params] of [['numbers', every(7)], ['null', every(null)], ['lists', every([1, 'x'])], ['objects', every({ a: 1 })], ['true', every(true)]] as const) {
      for (const [method] of CALLS) {
        // the ones that start work or ask a server: their wrong values are covered where they are tested
        if (/^(update\.check|test\.models|agents\.check|jira\.watch)$/.test(method)) continue;
        const r = await outcome(method, params);
        if (r.ok) continue;
        const e = r.error;
        assert.ok(!(e instanceof TypeError || e instanceof ReferenceError || e instanceof RangeError || e instanceof SyntaxError), `${method} with ${label}: ${e.constructor.name}: ${e.message}`);
        assert.ok(e.message.trim().length > 3, `${method} with ${label}: an empty message`);
        assert.doesNotMatch(e.message, /\[object |undefined|NaN/, `${method} with ${label}: ${e.message}`);
      }
    }
    // the settings were not damaged by values that are not settings
    let after = (await svc.call('settings.get')) as typeof before;
    assert.deepEqual([after.access.models, after.access.baseUrl], [before.access.models, before.access.baseUrl]);
    // a part of the servers' form that is left out keeps what is stored; one of another kind is refused, and nothing is written
    for (const access of [{ baseUrl: 7 }, { models: 'm1' }, { jira: { url: null } }, { aliases: ['x'] }, [], 'x']) await assert.rejects(() => svc.call('settings.save', { access: { baseUrl: 'http://elsewhere', ...(typeof access === 'object' && !Array.isArray(access) ? access : { gitlab: access }) } }), /^Error: the form of the servers has a value of another kind \([a-zA-Z]+\) – nothing was saved$/);
    after = (await svc.call('settings.get')) as typeof before;
    assert.deepEqual([after.access.models, after.access.baseUrl], [before.access.models, before.access.baseUrl]);
    await svc.call('settings.save', { access: { jira: { username: 'me' } } });
    after = (await svc.call('settings.get')) as typeof before;
    assert.deepEqual(after.access, { ...before.access, jira: { ...(before.access as unknown as { jira: object }).jira, username: 'me' } });
    await svc.call('settings.save', { access: { jira: { username: '' } } });
  });

  it('a call the service does not know: said so, by its name', async () => {
    await assert.rejects(() => svc.call('nope.nothing'), /^Error: unknown request: nope\.nothing$/);
    await assert.rejects(() => svc.call(''), /^Error: unknown request: $/);
  });

  it('a Run that cannot start (no Jira in the settings) leaves nothing behind: the next Run says the same, not that one is running', async () => {
    for (let i = 0; i < 2; i++) await assert.rejects(() => svc.call('jira.run', { key: 'ABC-1', source: { kind: 'git', repo: 'https://gitlab.local/team/app.git', target: 'main' } }), /no "jira" section in the configuration/);
    assert.equal(((await svc.call('jira.list')) as { busy?: boolean }).busy ?? false, false);
  });

  it('no local review of the folder the app runs in when no project is named: refused, nothing starts', async () => {
    await assert.rejects(() => svc.call('local.start', {}), /^Error: which project\?$/);
    await assert.rejects(() => svc.call('local.get', {}), /^Error: which project\?$/);
    assert.deepEqual(await svc.call('local.list'), []);
    assert.equal(((await svc.call('update.status')) as { busy: boolean }).busy, false, 'nothing runs');
  });
});

describe('the queue: order, pause, history', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  before(async () => {
    kit = await desktopAgentKit('k-app-queue');
    svc = kit.service();
  });
  after(async () => kit?.close());
  type Q = { paused: boolean; items: Array<{ key: string; state: string; position: number }>; history: Array<{ key: string; status: string; error?: string }> };
  const keys = (q: Q) => q.items.map((i) => i.key);

  it('paused: issues wait in the order they were added; Move up / down (jira.queue.move) swap with the next one, not past the ends; Remove takes one off; an issue twice is once', async () => {
    // (with nothing in it there is nothing to pause)
    let q = (await svc.call('jira.queue.pause', { paused: true })) as Q;
    assert.equal(q.paused, false);
    pausedQueue(kit.home);
    for (const k of ['ABC-1', 'ABC-2', 'ABC-3', 'ABC-2']) q = (await svc.call('jira.queue.add', { key: k, source: { kind: 'git', repo: 'https://gitlab.local/team/app.git', target: 'main' } })) as Q;
    q = (await svc.call('jira.queue.remove', { key: HOLDS })) as Q;
    assert.equal(q.paused, true);
    assert.deepEqual(keys(q), ['ABC-1', 'ABC-2', 'ABC-3'], 'ABC-2 once');
    assert.deepEqual(q.items.map((i) => [i.position, i.state]), [[1, 'paused'], [2, 'paused'], [3, 'paused']]);
    q = (await svc.call('jira.queue.move', { key: 'ABC-3', by: -1 })) as Q;
    assert.deepEqual(keys(q), ['ABC-1', 'ABC-3', 'ABC-2']);
    q = (await svc.call('jira.queue.move', { key: 'ABC-1', by: 1 })) as Q;
    assert.deepEqual(keys(q), ['ABC-3', 'ABC-1', 'ABC-2']);
    // the ends: the first does not go up, the last does not go down; one not in the queue changes nothing
    q = (await svc.call('jira.queue.move', { key: 'ABC-3', by: -1 })) as Q;
    q = (await svc.call('jira.queue.move', { key: 'ABC-2', by: 1 })) as Q;
    q = (await svc.call('jira.queue.move', { key: 'ABC-9', by: 1 })) as Q;
    assert.deepEqual(keys(q), ['ABC-3', 'ABC-1', 'ABC-2']);
    q = (await svc.call('jira.queue.remove', { key: 'ABC-1' })) as Q;
    assert.deepEqual(keys(q), ['ABC-3', 'ABC-2']);
    assert.deepEqual(q.items.map((i) => i.position), [1, 2]);
    await assert.rejects(() => svc.call('jira.queue.add', { key: 'abc-1' }), /not a Jira issue key: abc-1/);
  });

  it('going on with no Jira in the settings: the first one is not started, says why in the history, and the queue pauses – nothing is lost; Clear history empties it', async () => {
    let q = (await svc.call('jira.queue.pause', { paused: false })) as Q;
    q = await (async () => {
      for (let i = 0; i < 200; i++) {
        const x = (await svc.call('jira.queue')) as Q;
        if (x.history.length) return x;
        await new Promise((r) => setTimeout(r, 25));
      }
      return (await svc.call('jira.queue')) as Q;
    })();
    assert.equal(q.history[0]?.key, 'ABC-3');
    assert.equal(q.history[0]?.status, 'not started');
    assert.match(q.history[0]?.error ?? '', /no "jira" section/);
    assert.equal(q.paused, true, 'it pauses: the next ones would fail the same way');
    assert.deepEqual(keys(q), ['ABC-3', 'ABC-2'], 'still there, to go on once Jira is set up');
    q = (await svc.call('jira.queue.clearHistory')) as Q;
    assert.deepEqual(q.history, []);
  });
});
