import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { DesktopService } from '../../src/desktop/service.js';
import { Reviews, type ReviewsDeps, type ReviewState } from '../../src/desktop/reviews.js';
import { startMockServer, type MockReply, type MockRequest, type MockServerHandle } from '../../src/mock/server.js';
import { fakeHost, type FakeHost } from '../fake-git-host.js';
import { git, reviewerTurn, TEST_AGENT } from '../desktop-agent.js';
import { tmpProject } from '../helpers.js';

/**
 * A merge request review, the paths around a draft: a finding's comment, fix and severity changed, its fix taken out,
 * an empty comment refused, one already published left alone; a closing word left empty (the summary says there is
 * nothing to add) and one finding counted as one; the agent and the model chosen for one review; a merge request whose
 * head commit never reached the repository.
 */

const home = tmpProject({}, { prefix: 'k-app-rev-home-' });
process.env.KURULTAY_HOME = home;
process.env.KURULTAY_TEST_AGENT = TEST_AGENT;
async function until<T>(fn: () => T | Promise<T>, ms: number, what: string): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}
const CODE = `int total(int a, int b) {\n  return a - b;\n}\n${Array.from({ length: 20 }, (_, i) => `// line ${i + 4}`).join('\n')}\n`;

describe('a merge request review around its draft', () => {
  let gl: FakeHost;
  let mock: MockServerHandle;
  let svc: DesktopService;
  let script: (step: number, req: MockRequest) => MockReply | undefined = () => undefined;
  const asked: string[] = [];
  const call = (name: string, args: Record<string, unknown>): MockReply => ({ content: '', toolCall: { name, args } });
  type Detail = { running: boolean; error?: string; review?: ReviewState };
  const get = (id: string) => svc.call('reviews.get', { id, refresh: true }) as Promise<Detail>;
  const ended = (id: string) => until(async () => {
    const d = await get(id);
    return d.running ? undefined : d;
  }, 120_000, `the end of the review of ${id}`);

  before(async () => {
    gl = await fakeHost('gitlab', { files: { 'src/total.c': CODE.replace('a - b', 'a + b') }, me: 'ozkan' });
    gl.commit('fix/total', { 'src/total.c': CODE }, 'Change total');
    gl.open({ iid: 1, title: 'Change total', author: 'ali', branch: 'fix/total' });
    mock = await startMockServer(['reviewer', 'other'].map((id) => ({
      id, quality: 'good' as const, tools: true, ctx: 65_536,
      handler: (r: MockRequest) => {
        const reply = reviewerTurn(r, /You review a merge request/, script);
        if (reply) asked.push(id);
        return reply;
      },
    })));
    svc = new DesktopService({ heartbeatMs: 20, quietMs: 30, reviewListTtlMs: 0 });
    await svc.call('settings.save', { access: { baseUrl: mock.url, apiKey: '', models: ['reviewer', 'other'], helper: { baseUrl: '', models: [] }, jira: { url: '', token: '', username: '', mention: '' }, ...gl.access(gl.token) } });
  });
  after(async () => {
    await svc?.dispose();
    await mock?.close();
    await gl?.close();
  });

  it('the agent and the model chosen for one review are the ones it runs with; the draft: comment, fix and severity changed, the fix taken out, an empty comment refused; one finding and no closing word published as such', async () => {
    script = (step) => [call('review_comment', { path: 'src/total.c', line: 2, severity: 'minor', comment: 'total subtracts', suggestion: '  return a + b;   ' }), call('finish', { summary: 'Otherwise fine.' })][step];
    asked.length = 0;
    const id = gl.id(1);
    await svc.call('reviews.start', { id, agent: 'opencode', model: 'other' });
    // the list of all work: it runs now, and is gone from there once it ended
    const now = async () => ((await svc.call('reviews.now')) as { merge: Array<{ id: string; iid: number }>; local: unknown[] });
    assert.deepEqual([(await now()).merge.map((m) => [m.id, m.iid]), (await now()).local], [[[id, 1]], []]);
    let d = await ended(id);
    assert.deepEqual((await now()).merge, []);
    assert.equal(d.review!.status, 'draft', d.review!.error);
    assert.deepEqual([d.review!.use, d.review!.useModel], ['opencode', 'other']);
    assert.ok(asked.length && asked.every((m) => m === 'other'), `asked: ${asked.join(', ')}`);
    const f = d.review!.findings[0];
    assert.equal(f.suggestion, '  return a + b;', 'the fix without trailing spaces');
    let st = (await svc.call('reviews.edit', { id, finding: f.id, body: '  total subtracts – it should add  ', severity: 'major', suggestion: '  return a + b; // sum  ' })) as ReviewState;
    assert.deepEqual([st.findings[0].body, st.findings[0].severity, st.findings[0].suggestion], ['total subtracts – it should add', 'major', '  return a + b; // sum']);
    st = (await svc.call('reviews.edit', { id, finding: f.id, suggestion: null })) as ReviewState;
    assert.equal(st.findings[0].suggestion, undefined, 'the fix taken out');
    await assert.rejects(() => svc.call('reviews.edit', { id, finding: f.id, body: '   ' }), /an empty comment – take it out instead/);
    await assert.rejects(() => svc.call('reviews.edit', { id, finding: 'nope' }), /no such finding/);
    await svc.call('reviews.summary', { id, summary: '   ' });
    await svc.call('reviews.publish', { id });
    d = await until(async () => {
      const x = await get(id);
      return x.review?.findings.every((y) => y.state === 'published') && x.review.summaryPublished ? x : undefined;
    }, 60_000, 'published');
    const posts = gl.posts();
    const line = posts.find((p) => p.kind === 'line')!;
    assert.match(line.body, /total subtracts – it should add/);
    const note = posts.find((p) => p.kind === 'note')!;
    // a review in Turkish (the setting's default): one comment counted, no "Satır yorumu yok." above it when the closing word is empty
    assert.match(note.body, /^## Kurultay review\n\n\*\*1 satır yorumu:\*\* 1 major\n/);
    assert.doesNotMatch(note.body, /Satır yorumu yok/);
    // published: left alone
    await assert.rejects(() => svc.call('reviews.edit', { id, finding: f.id, body: 'later' }), /this comment is already on the merge request – change it there/);
    await assert.rejects(() => svc.call('reviews.summary', { id, summary: 'later' }), /the summary is already on the merge request/);
  });

  it('an agent that connects its MCP servers after its session opened (Qwen Code): the review waits for its review_comment – its first request to the model has it, and the finding goes through it', async () => {
    gl.commit('fix/late', { 'src/total.c': CODE.replace('a - b', 'a * b') }, 'Multiply');
    gl.open({ iid: 2, title: 'Multiply', author: 'ali', branch: 'fix/late' });
    const first: string[][] = [];
    script = (step, req) => {
      if (step === 0) first.push(((req.tools ?? []) as Array<{ function?: { name: string } }>).map((t) => t.function?.name ?? ''));
      return [call('review_comment', { path: 'src/total.c', line: 2, severity: 'major', comment: 'multiplies' }), call('finish', { summary: 'One thing.' })][step];
    };
    process.env.TEST_AGENT_MCP_LATE = '600';
    try {
      await svc.call('reviews.start', { id: gl.id(2) });
      const d = await ended(gl.id(2));
      assert.equal(d.review!.status, 'draft', d.review!.error);
      assert.ok(first.length, 'asked');
      assert.ok(first[0].includes('kurultay_review_comment'), `the first request had the tool: ${first[0].join(', ')}`);
      assert.deepEqual(d.review!.findings.map((f) => f.body), ['multiplies']);
    } finally {
      delete process.env.TEST_AGENT_MCP_LATE;
    }
  });

  it('a merge request whose head commit never reached the repository: the review says it cannot be read, nothing is posted', async () => {
    gl.ghost(9, 'Lost head', 'ali', 'f'.repeat(40));
    const before = gl.posts().length;
    script = () => call('finish', { summary: 'should not run' });
    await svc.call('reviews.start', { id: gl.id(9) }).catch(() => undefined);
    const d = await ended(gl.id(9));
    assert.equal(d.review?.status ?? 'failed', 'failed');
    assert.ok(d.review?.error || d.error, JSON.stringify(d.review));
    assert.equal(gl.posts().length, before);
  });

  it('a work tree of another clone in its place (the same project and number on another server): made anew, not checked out there', async () => {
    gl.commit('fix/moved', { 'src/total.c': CODE.replace('a - b', 'a / b') }, 'Divide');
    gl.open({ iid: 7, title: 'Divide', author: 'ali', branch: 'fix/moved' });
    const { reviews } = svc as unknown as { reviews: { treeName(project: string, iid: number): string } };
    const place = join(home, 'reviews', 'trees', reviews.treeName(gl.path, 7));
    const other = tmpProject({ 'other.txt': 'other' }, { git: true });
    git(other, 'add', '-A');
    git(other, 'commit', '-qm', 'other');
    git(other, 'worktree', 'add', '-q', '--detach', place);
    let read: unknown[] | undefined;
    script = () => {
      read ??= [/a \/ b/.test(readFileSync(join(place, 'src', 'total.c'), 'utf8')), existsSync(join(place, 'other.txt'))];
      return call('finish', { summary: 'Fine.' });
    };
    await svc.call('reviews.start', { id: gl.id(7) });
    const d = await ended(gl.id(7));
    assert.equal(d.review?.status, 'draft', d.review?.error ?? d.error);
    assert.deepEqual(read, [true, false]);
  });

  it('the clones of two projects whose names differ in one letter beyond ASCII are two; a clone made under the plain name goes on for the project it is of', async () => {
    const reviews = new Reviews({ config: () => ({ azure: { url: 'https://ado.local/tfs/Def', token: 't' } }), projects: () => [] } as unknown as ReviewsDeps);
    const project = (name: string) => {
      const at = tmpProject({ [`${name}.txt`]: name }, { git: true });
      git(at, 'add', '-A');
      git(at, 'commit', '-qm', name);
      return { path: `${name}/api`, url: pathToFileURL(at).href };
    };
    const [a, b] = [project('Satış'), project('Satıç')];
    const old = join(home, 'reviews', 'repos', 'Sat_api');
    git(home, 'init', '-q', old);
    // (it has the address by SSH; the server gives another one of the same project)
    git(old, 'remote', 'add', 'origin', 'ssh://ado.local:22/tfs/Def/Satış/_git/api');
    const [atA, atB] = [await reviews.clone(a), await reviews.clone(b)];
    assert.equal(atA, old);
    assert.notEqual(atB, old);
    assert.deepEqual([atA, atB].map((x) => git(x, 'remote', 'get-url', 'origin').trim()), [a.url, b.url]);
    assert.deepEqual([await reviews.clone(a), await reviews.clone(b)], [atA, atB], 'found again');
  });

  it('a look at the list while Refresh reads it waits for it: it does not answer with the list from before (the screen put the old list back)', async () => {
    type L = { items: Array<{ id: string }> };
    // the list read a moment ago is kept a minute (as in the app)
    (svc as unknown as { reviews: { deps: { listTtlMs?: number } } }).reviews.deps.listTtlMs = 60_000;
    await svc.call('reviews.list', { refresh: true });
    gl.commit('fix/fresh', { 'src/total.c': CODE.replace('a - b', 'a / b') }, 'Divide');
    gl.open({ iid: 5, title: 'Divide', author: 'ali', branch: 'fix/fresh' });
    // the server is slow: the look comes while the list is being read
    let open = (): void => {};
    gl.hold = new Promise<void>((r) => (open = r));
    const fresh = svc.call('reviews.list', { refresh: true }) as Promise<L>;
    await new Promise((r) => setTimeout(r, 100));
    const look = svc.call('reviews.list', {}) as Promise<L>;
    await new Promise((r) => setTimeout(r, 100));
    gl.hold = undefined;
    open();
    const [a, b] = await Promise.all([fresh, look]);
    assert.ok(a.items.some((m) => m.id === gl.id(5)));
    assert.ok(b.items.some((m) => m.id === gl.id(5)), 'the look waited for the list being read');
    (svc as unknown as { reviews: { deps: { listTtlMs?: number } } }).reviews.deps.listTtlMs = 0;
  });

  it('Refresh while the list is being read: read once more after that – the answer on its way does not know what came since', async () => {
    type L = { items: Array<{ id: string }> };
    const refresh = () => svc.call('reviews.list', { refresh: true }) as Promise<L>;
    // (whose list it is: asked once)
    await refresh();
    // the server's answers from here on; the first one is on its way until it may arrive
    let answers = 0;
    let arrive = (): void => {};
    const late = new Promise<void>((r) => (arrive = r));
    const { deps } = (svc as unknown as { reviews: { deps: { doFetch?: typeof fetch } } }).reviews;
    deps.doFetch = async (...a) => {
      const r = await fetch(...a);
      answers++;
      await late;
      return r;
    };
    const first = refresh();
    await until(() => answers, 10_000, 'the answer of the first look');
    gl.commit('fix/since', { 'src/total.c': CODE.replace('a - b', 'a % b') }, 'Rest');
    gl.open({ iid: 6, title: 'Rest', author: 'ali', branch: 'fix/since' });
    const two = [refresh(), refresh()];
    arrive();
    await first;
    for (const l of await Promise.all(two)) assert.ok(l.items.some((m) => m.id === gl.id(6)));
    assert.equal(answers, 2, 'both had the same second reading');
    delete deps.doFetch;
  });
});
