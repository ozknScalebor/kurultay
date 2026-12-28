import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { DesktopService } from '../../src/desktop/service.js';
import type { ReviewState } from '../../src/desktop/reviews.js';
import { startMockServer, type MockReply, type MockRequest, type MockServerHandle } from '../../src/mock/server.js';
import { fakeAzure, type FakeAzure } from '../fake-azure.js';
import { reviewerTurn, TEST_AGENT } from '../desktop-agent.js';
import { tmpProject } from '../helpers.js';

/**
 * The review of the desktop app with Azure DevOps Server as the git server: its active pull
 * requests in the list, what people said on one, a review by hand of a pull request's branch (its
 * clone fetched by the pull request's ref) and its draft published as threads – each finding on
 * its line with Azure's own suggestion block, the closing word closed at once.
 */

const home = tmpProject({}, { prefix: 'k-desktop-review-azure-home-' });
process.env.KURULTAY_HOME = home;
process.env.KURULTAY_TEST_AGENT = TEST_AGENT;

type Item = { id: string; iid: number; title: string; group: string; mine: boolean; forMe: boolean; userNotes: number; review?: { status: string } };
type List = { configured: boolean; error?: string; me?: string; items: Item[] };
type Detail = { mr: { id: string; title: string; sha: string; webUrl: string }; group: string; running: boolean; review?: ReviewState; discussions: Array<{ path?: string; line?: number; kurultay: boolean; resolved: boolean; notes: Array<{ author: { name: string }; body: string }> }> };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => T | Promise<T>, ms: number, what: string): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(25);
  }
}

const CALC = 'export function add(a, b) {\n  return a + b;\n}\n';

describe('desktop service: pull request reviews on Azure DevOps Server', () => {
  let az: FakeAzure;
  let mock: MockServerHandle;
  let script: (step: number, req: MockRequest) => MockReply | undefined = () => undefined;
  const svcs: DesktopService[] = [];
  const call = (name: string, args: Record<string, unknown>): MockReply => ({ content: '', toolCall: { name, args } });
  before(async () => {
    az = await fakeAzure({ files: { 'src/calc.js': CALC, 'README.md': '# app\n' } });
    az.commit('feature/sub', { 'src/calc.js': `${CALC}\nexport function sub(a, b) {\n  return a + b;\n}\n` }, 'feat: sub');
    az.open({ id: 4, title: 'Add sub', author: 'CORP\\ali', branch: 'feature/sub', description: 'Subtraction.' });
    az.commit('docs/readme', { 'README.md': '# app\n\nAdds numbers.\n' }, 'docs: say it');
    az.open({ id: 5, title: 'Say what it is', author: 'CORP\\ozkan', branch: 'docs/readme' });
    az.say(5, 'CORP\\ayse', 'Bir cümle daha iyi olur.', { path: 'README.md', line: 3 }, [['CORP\\ozkan', 'Ekledim.']]);
    az.say(5, 'CORP\\ali', 'Genel olarak tamam.', undefined, [], 'closed');
    mock = await startMockServer([{ id: 'reviewer', quality: 'good' as const, tools: true, ctx: 65_536, handler: (r: MockRequest) => reviewerTurn(r, /You review a merge request/, script) }]);
  });
  after(async () => {
    for (const s of svcs) await s.dispose();
    await mock?.close();
    await az?.close();
  });
  const service = () => {
    const s = new DesktopService({ heartbeatMs: 20, quietMs: 30, reviewListTtlMs: 0 });
    svcs.push(s);
    return s;
  };
  const setup = (svc: DesktopService, token = az.token) => svc.call('settings.save', { access: { baseUrl: mock.url, apiKey: '', models: ['reviewer'], helper: { baseUrl: '', models: [] }, jira: { url: '', token: '', username: '', mention: '' }, gitlab: { url: '', token: '' }, azure: { url: az.collection, token } } });
  const list = (svc: DesktopService) => svc.call('reviews.list', { refresh: true }) as Promise<List>;
  const get = (svc: DesktopService, id: string) => svc.call('reviews.get', { id, refresh: true }) as Promise<Detail>;
  const id = (n: number) => `${az.repoId}!${n}`;

  it('the server with a token is the one the status names; with a token for both it is GitLab', async () => {
    const svc = service();
    await setup(svc);
    await svc.call('settings.save', { access: { gitlab: { url: 'https://gl', token: 'g' } } });
    assert.equal(((await svc.call('status.get', {})) as { gitKind: string }).gitKind, 'gitlab');
    await svc.call('settings.save', { access: { gitlab: { url: '', token: '' } } });
    assert.equal(((await svc.call('status.get', {})) as { gitKind: string }).gitKind, 'azure');
    const r = (await svc.call('test.azure', {})) as { rows: Array<{ label: string; st: string }>; version?: string };
    assert.deepEqual(r.rows.map((x) => x.st), ['ok', 'ok', 'ok']);
    const st = (await svc.call('status.get', {})) as { gitKind: string; git?: string; gitOk?: boolean };
    assert.deepEqual([st.gitKind, st.git, st.gitOk], ['azure', 'Azure DevOps Server', true]);
  });

  it('the mark at the foot: set up is named before any test; lit by a read that worked, also over a failed test, and out when the server stops answering', async () => {
    const svc = service();
    await setup(svc);
    type St = { gitKind: string; git?: string; gitOk?: boolean };
    const status = () => svc.call('status.get', {}) as Promise<St>;
    // no test yet (the token may also come from AZURE_TOKEN): set up, not known to answer
    rmSync(join(home, 'checks.json'), { force: true });
    assert.deepEqual([(await status()).git, (await status()).gitOk], ['Azure DevOps', undefined]);
    // a read of the pull requests that worked: lit
    assert.equal((await list(svc)).error, undefined);
    assert.deepEqual([(await status()).git, (await status()).gitOk], ['Azure DevOps', true]);
    // a test that failed, then a read that worked: the newer one counts
    writeFileSync(join(home, 'checks.json'), JSON.stringify({ azure: { at: new Date().toISOString(), rows: [{ st: 'fail', label: 'Token', detail: 'x' }], version: 'Azure DevOps Server' } }));
    assert.equal((await status()).gitOk, false);
    await new Promise((r) => setTimeout(r, 5));
    await list(svc);
    assert.deepEqual([(await status()).git, (await status()).gitOk], ['Azure DevOps Server', true]);
    // the server stops answering: out
    az.fail = () => 503;
    try {
      assert.ok((await list(svc)).error);
      assert.equal((await status()).gitOk, false);
    } finally {
      az.fail = undefined;
    }
    // the app reads the server in the background (soon after its start): lit without the Review screen
    rmSync(join(home, 'checks.json'), { force: true });
    const app = new DesktopService({ reviewListTtlMs: 0, gitLookMs: 60_000 });
    svcs.push(app);
    assert.equal(((await app.call('status.get', {})) as St).gitOk, undefined);
    let lit = 0;
    app.on('change', (e: { topic: string }) => void (e.topic === 'status' && lit++));
    await until(async () => ((await app.call('status.get', {})) as St).gitOk === true, 10_000, 'the look in the background');
    await until(() => lit > 0, 10_000, 'the screen to hear of it');
    // nothing set up: no mark name
    await svc.call('settings.save', { access: { baseUrl: mock.url, apiKey: '', models: ['reviewer'], helper: { baseUrl: '', models: [] }, jira: { url: '', token: '', username: '', mention: '' }, gitlab: { url: '', token: '' }, azure: { url: az.collection, token: '' } } });
    rmSync(join(home, 'checks.json'), { force: true });
    const none = await status();
    assert.deepEqual([none.git, none.gitOk], [undefined, undefined]);
  });

  it('the active pull requests in their groups, by their repository and number; a wrong token: what the server answered', async () => {
    const svc = service();
    await setup(svc);
    const l = await list(svc);
    assert.equal(l.error, undefined);
    assert.equal(l.me, 'ozkan');
    assert.deepEqual(l.items.map((m) => [m.id, m.title, m.group, m.userNotes, m.mine]).sort(), [
      [id(4), 'Add sub', 'unreviewed', 0, false],
      [id(5), 'Say what it is', 'reviewed', 3, true],
    ]);
    await setup(svc, 'wrong');
    assert.match((await list(svc)).error ?? '', /did not accept the token \(HTTP 401\)/);
  });

  it('what was said on one: its threads with their replies and places, the resolved one marked', async () => {
    const svc = service();
    await setup(svc);
    const d = await get(svc, id(5));
    assert.equal(d.mr.webUrl, `${az.collection}/Proj/_git/app/pullrequest/5`);
    assert.deepEqual(d.discussions.map((x) => [x.path, x.line, x.resolved, x.notes.map((n) => `${n.author.name}: ${n.body}`)]), [
      ['README.md', 3, false, ['Ayse: Bir cümle daha iyi olur.', 'Ozkan: Ekledim.']],
      [undefined, undefined, true, ['Ali: Genel olarak tamam.']],
    ]);
  });

  it('a review by hand reads the pull request\'s branch; published: each finding a thread on its line with Azure\'s suggestion block, the closing word closed', async () => {
    const svc = service();
    await setup(svc);
    await list(svc);
    let read = '';
    script = (step) => {
      read ||= readFileSync(join(home, 'reviews', 'trees', 'Proj_app-4', 'src', 'calc.js'), 'utf8');
      return [
        call('review_comment', { path: 'src/calc.js', line: 6, severity: 'major', comment: '`sub` toplıyor: `a - b` olmalı.', suggestion: '  return a - b;' }),
        call('review_comment', { path: 'src/calc.js', line: 5, severity: 'minor', comment: 'JSDoc yok.' }),
        call('finish', { summary: 'sub yanlış hesaplıyor.' }),
      ][step];
    };
    await svc.call('reviews.start', { id: id(4) });
    const d = await until(async () => {
      const x = await get(svc, id(4));
      return x.running ? undefined : x;
    }, 120_000, 'the end of the review');
    const st = d.review!;
    assert.equal(st.error, undefined);
    assert.equal(st.status, 'draft');
    assert.deepEqual([st.sha, st.files, st.added], [az.prs[0]!.sha, 1, 4]);
    assert.equal(st.refs?.base_sha, az.prs[0]!.base, 'where the branches met: from the clone');
    assert.deepEqual(st.findings.map((f) => [f.path, f.line, f.severity]), [['src/calc.js', 6, 'major'], ['src/calc.js', 5, 'minor']]);
    // the branch was fetched by the pull request's ref (refs/pull/4/merge: its merge, the head is its second parent) and checked out
    assert.match(read, /export function sub/);
    assert.equal(execFileSync('git', ['rev-parse', 'refs/kurultay/mr/4^2'], { cwd: join(home, 'reviews', 'repos', 'Proj_app'), encoding: 'utf8' }).trim(), az.prs[0]!.sha);
    // line 5 is refused by the server: that finding still reaches the author as a comment on the whole
    az.refuseLines.add(5);
    const before = az.posts.length;
    const pub = (await svc.call('reviews.publish', { id: id(4) })) as ReviewState;
    assert.deepEqual([pub.status, pub.error, pub.findings.map((f) => [f.state, f.general === true])], ['published', undefined, [['published', false], ['published', true]]]);
    const sent = az.posts.slice(before).map((p) => p.body as { status: number; threadContext?: { filePath: string; rightFileStart: { line: number } }; comments: Array<{ content: string }> });
    assert.deepEqual(sent.map((t) => [t.threadContext?.filePath, t.threadContext?.rightFileStart.line, t.status]), [['/src/calc.js', 6, 1], [undefined, undefined, 4], [undefined, undefined, 4]]);
    assert.match(sent[0]!.comments[0]!.content, /^\*\*Major:\*\* `sub` toplıyor: `a - b` olmalı\.\n\n```suggestion\n {2}return a - b;\n```\n\n<sub>— Kurultay<\/sub>$/);
    assert.match(sent[1]!.comments[0]!.content, /^`src\/calc\.js:5` – \*\*[^*]+:\*\* JSDoc yok\./);
    assert.match(sent[2]!.comments[0]!.content, /sub yanlış hesaplıyor\./);
    // in the conversation now, marked as Kurultay's
    // (a server slow to answer: the screen shows what is known first)
    const own = async () => (await get(svc, id(4))).discussions.filter((x) => x.kurultay).length;
    await until(own, 20_000, 'what was published');
    assert.equal(await own(), 3);
  });

  it('the server names its repository by another address (Azure DevOps Server\'s public URL – one this computer does not reach): cloned from the address set up here', async () => {
    const svc = service();
    await setup(svc);
    await list(svc);
    const was = az.repoUrl;
    // the server's own name for itself: not reachable from here
    az.repoUrl = 'http://tfs-public.invalid:8080/Coll/Proj/_git/app';
    rmSync(join(home, 'reviews', 'repos', 'Proj_app'), { recursive: true, force: true });
    rmSync(join(home, 'reviews', 'trees'), { recursive: true, force: true });
    script = (step) => [call('finish', { summary: 'Tamam.' })][step];
    try {
      await svc.call('reviews.start', { id: id(5) });
      const d = await until(async () => {
        const x = await get(svc, id(5));
        return x.running ? undefined : x;
      }, 120_000, 'the end of the review');
      assert.equal(d.review!.error, undefined);
      assert.equal(d.review!.status, 'draft');
      const origin = execFileSync('git', ['config', '--get', 'remote.origin.url'], { cwd: join(home, 'reviews', 'repos', 'Proj_app'), encoding: 'utf8' }).trim();
      assert.equal(origin, `${az.collection}/Proj/_git/app`, 'the address set up here');
    } finally {
      az.repoUrl = was;
    }
  });

  it('the server offers git only Windows sign-in (IIS: Negotiate, NTLM – git cannot sign in so with a token): the clone sends the token with its first request', async () => {
    const svc = service();
    await setup(svc);
    await list(svc);
    az.challenge = ['Negotiate', 'NTLM'];
    rmSync(join(home, 'reviews', 'repos', 'Proj_app'), { recursive: true, force: true });
    rmSync(join(home, 'reviews', 'trees'), { recursive: true, force: true });
    script = (step) => [call('finish', { summary: 'Tamam.' })][step];
    try {
      await svc.call('reviews.start', { id: id(5) });
      const d = await until(async () => {
        const x = await get(svc, id(5));
        return x.running ? undefined : x;
      }, 120_000, 'the end of the review');
      assert.equal(d.review!.error, undefined);
      assert.equal(d.review!.status, 'draft');
      // nothing of the token in the clone's settings
      assert.doesNotMatch(readFileSync(join(home, 'reviews', 'repos', 'Proj_app', '.git', 'config'), 'utf8'), new RegExp(`${az.token}|extraheader|authorization`, 'i'));
    } finally {
      az.challenge = undefined;
    }
  });
});
