import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { DesktopService } from '../../src/desktop/service.js';
import type { ReviewState } from '../../src/desktop/reviews.js';
import { startMockServer, type MockReply, type MockRequest, type MockServerHandle } from '../../src/mock/server.js';
import { fakeAzure, type FakeAzure } from '../fake-azure.js';
import { reviewerTurn, TEST_AGENT } from '../desktop-agent.js';
import { tmpProject } from '../helpers.js';

/**
 * What Azure DevOps does otherwise than GitLab, in the review of a pull request: a suggestion takes the place of what
 * its comment stands on; a comment follows its line from the push it was made on; a comment is refused ("Won't fix",
 * "By design"); the list says nothing of the comments; a pull request that conflicts has no merge ref, and a fork's
 * commit is only in the fork.
 */

const home = tmpProject({}, { prefix: 'k-desktop-review-azure-2-home-' });
process.env.KURULTAY_HOME = home;
process.env.KURULTAY_TEST_AGENT = TEST_AGENT;

type List = { error?: string; items: Array<{ iid: number; group: string; mine: boolean; forMe: boolean; userNotes: number }> };
type Detail = { running: boolean; review?: ReviewState; discussions: Array<{ line?: number; notes: Array<{ body: string }>; code?: Array<{ text: string }> }> };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => T | Promise<T>, ms: number, what: string): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; ; ) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(25);
  }
}

const CALC = 'export function add(a, b) {\n  return a + b;\n}\n';
const SUB = `${CALC}\nexport function sub(a, b) {\n  return a + b;\n}\n`;

describe('desktop service: reviews on Azure DevOps Server, where it is not as GitLab', () => {
  let az: FakeAzure;
  let mock: MockServerHandle;
  let script: MockReply[] = [];
  const briefs: string[] = [];
  const svcs: DesktopService[] = [];
  const call = (name: string, args: Record<string, unknown>): MockReply => ({ content: '', toolCall: { name, args } });
  const on = (line: number, comment: string, suggestion?: string): MockReply => call('review_comment', { path: 'src/calc.js', line, severity: 'major', comment, ...(suggestion !== undefined ? { suggestion } : {}) });
  before(async () => {
    az = await fakeAzure({ files: { 'src/calc.js': CALC, 'README.md': '# app\n' } });
    mock = await startMockServer([{ id: 'reviewer', quality: 'good' as const, tools: true, ctx: 65_536, handler: (r: MockRequest) => {
      const text = JSON.stringify(r.messages);
      if (/You review a merge request/.test(text) && briefs.at(-1) !== text) briefs.push(text);
      return reviewerTurn(r, /You review a merge request/, (step) => script[step] ?? call('finish', { summary: 'Bitti.' }));
    } }]);
  });
  after(async () => {
    for (const s of svcs) await s.dispose();
    await mock?.close();
    await az?.close();
  });
  const service = async () => {
    const svc = new DesktopService({ heartbeatMs: 20, quietMs: 30, reviewListTtlMs: 0 });
    svcs.push(svc);
    await svc.call('settings.save', { access: { baseUrl: mock.url, apiKey: '', models: ['reviewer'], helper: { baseUrl: '', models: [] }, jira: { url: '', token: '', username: '', mention: '' }, gitlab: { url: '', token: '' }, azure: { url: az.collection, token: az.token } } });
    return svc;
  };
  const list = (svc: DesktopService) => svc.call('reviews.list', { refresh: true }) as Promise<List>;
  const id = (n: number) => `${az.repoId}!${n}`;
  const review = async (svc: DesktopService, n: number, ...what: MockReply[]) => {
    script = what;
    await list(svc);
    await svc.call('reviews.start', { id: id(n) });
    const d = await until(async () => {
      const x = (await svc.call('reviews.get', { id: id(n), refresh: true })) as Detail;
      return x.running ? undefined : x;
    }, 120_000, 'the end of the review');
    return d.review!;
  };
  const publish = async (svc: DesktopService, n: number) => assert.equal(((await svc.call('reviews.publish', { id: id(n) })) as ReviewState).status, 'published');
  const onLine = (n: number) => az.threads.get(n)!.filter((t) => t.threadContext);

  it('a suggestion takes the place of its line when it is applied – also when the author pushed while the draft waited: the comment is made on the commit that was reviewed', async () => {
    const svc = await service();
    az.commit('feature/sub', { 'src/calc.js': SUB }, 'feat: sub');
    az.open({ id: 1, title: 'Add sub', author: 'CORP\\ali', branch: 'feature/sub' });
    const st = await review(svc, 1, on(6, '`sub` topluyor.', '  return a - b;'));
    assert.deepEqual(st.findings.map((f) => [f.line, f.suggestion]), [[6, '  return a - b;']]);
    az.commit('feature/sub', { 'src/calc.js': `// numbers\n// and what is made of them\n${SUB}` }, 'docs: say it');
    await publish(svc, 1);
    const [t] = onLine(1);
    assert.equal(az.prs[0]!.iterations.length, 2);
    assert.deepEqual(t!.pullRequestThreadContext!.iterationContext, { firstComparingIteration: 1, secondComparingIteration: 1 });
    assert.equal(az.applied(1, t!), SUB.replace('sub(a, b) {\n  return a + b;', 'sub(a, b) {\n  return a - b;'));
    // a comment on many lines is shown with all of them
    const many = az.say(1, 'CORP\\ali', 'Bunların hepsi.', { path: 'src/calc.js', line: 1, iteration: 2 });
    many.threadContext!.rightFileEnd = { line: 9, offset: 2 };
    const seen = await until(async () => ((await svc.call('reviews.get', { id: id(1), refresh: true })) as Detail).discussions.find((d) => d.notes[0]!.body === 'Bunların hepsi.'), 20_000, 'the comment on many lines');
    assert.deepEqual([seen.line, seen.code!.length, seen.code![0]!.text], [9, 9, '// numbers']);
  });

  it('a comment the author refused ("Won\'t fix", "By design") is answered, not fixed: not given again, and the next review is told', async () => {
    const svc = await service();
    const long = SUB + Array.from({ length: 24 }, (_, i) => `export const N${i} = ${i};\n`).join('');
    az.commit('feature/refused', { 'src/calc.js': long }, 'feat: sub');
    az.open({ id: 2, title: 'Add sub and more', author: 'CORP\\ali', branch: 'feature/refused' });
    const three = [on(6, 'Sayı olup olmadıklarına bakılmıyor.'), on(8, 'Adı bir şey söylemiyor.'), on(28, 'Kullanılmıyor.')];
    await review(svc, 2, ...three);
    await publish(svc, 2);
    for (const [i, status] of ['wontFix', 'byDesign', 'fixed'].entries()) onLine(2)[i]!.status = status;
    az.commit('feature/refused', { 'README.md': '# app\n\nAdds and subtracts.\n' }, 'docs: say it');
    briefs.length = 0;
    const again = await review(svc, 2, ...three);
    assert.deepEqual([again.findings.map((f) => f.line), again.leftOut?.map((f) => f.line)], [[28], [6, 8]]);
    const said = JSON.parse(briefs[0]!).flatMap((m: { content?: unknown }) => String(m.content ?? '').split('\n')).filter((l: string) => /^- src\/calc\.js:\d+ – /.test(l)) as string[];
    assert.deepEqual(said.map((l) => [/:(\d+)/.exec(l)![1], /\((?:answered: ([^)]*)|(settled since))\)/.exec(l)?.slice(1).find(Boolean)]), [['6', 'Won\'t fix'], ['8', 'By design'], ['28', 'settled since']]);
  });

  it('a pull request from a fork that conflicts with its target: no merge ref is there, and its commit is in the fork only – it is fetched from there', async () => {
    const svc = await service();
    az.commit('release/1', { 'src/calc.js': CALC.replace('a + b', 'b + a') }, 'other way round');
    az.commit('feature/clash', { 'src/calc.js': CALC.replace('a + b', 'Number(a) + Number(b)') }, 'numbers');
    const pr = az.open({ id: 5, title: 'Numbers', author: 'CORP\\ali', branch: 'feature/clash', target: 'release/1' });
    az.fork = { id: 'fork-of-ali', bare: join(`${az.bare}-fork`) };
    az.git(['clone', '--quiet', '--bare', az.bare, az.fork.bare]);
    pr.fork = true;
    az.git(['update-ref', '-d', 'refs/heads/feature/clash'], az.bare);
    az.git(['reflog', 'expire', '--expire=now', '--all'], az.bare);
    az.git(['gc', '--quiet', '--prune=now'], az.bare);
    assert.throws(() => az.git(['cat-file', '-e', `${pr.sha}^{commit}`], az.bare), 'not in the repository itself');
    assert.equal(az.git(['for-each-ref', 'refs/pull/5'], az.bare), '');
    const st = await review(svc, 5, on(2, 'NaN olabilir.'));
    assert.deepEqual([st.error, st.status, st.sha, st.findings.map((f) => f.line)], [undefined, 'draft', pr.sha, [2]]);
  });

  it('the list gives no number of comments: read for the newest with every list, for the others once; one that may not be read does not keep the others back; whose a pull request is and who is to review it goes by the person, not by how their name is written', async () => {
    const svc = await service();
    const main = az.git(['rev-parse', 'refs/heads/main'], az.bare);
    az.prs = Array.from({ length: 90 }, (_, i) => ({ id: 100 + i, title: `No ${i}`, author: i === 1 ? 'CORP\\ozkan' : 'CORP\\ali', ...(i === 2 ? { reviewers: ['CORP\\ozkan'] } : {}), branch: 'lost', target: 'main', status: 'active' as const, sha: main, base: main, iterations: [{ id: 1, head: main, base: main }] }));
    // (newest first is by the date)
    const order = (await list(svc)).items.map((m) => m.iid);
    const [newest, closed, oldest] = [order[0]!, order[1]!, order.at(-1)!];
    az.say(newest, 'CORP\\ali', 'Bir.', undefined, [['CORP\\ozkan', 'İki.']]);
    az.say(oldest, 'CORP\\ali', 'Eskisi.');
    az.fail = (m, p) => (m === 'GET' && p.endsWith(`/pullRequests/${closed}/threads`) ? 403 : undefined);
    const fresh = await service();
    try {
      const numbers = async () => {
        const { items } = await list(fresh);
        return [newest, oldest, closed].map((n) => items.find((m) => m.iid === n)!.userNotes).join();
      };
      await until(async () => (await numbers()) === '2,1,0', 30_000, 'the numbers of all');
      az.say(newest, 'CORP\\ayse', 'Üç.');
      await until(async () => (await numbers()) === '3,1,0', 30_000, 'the new comment');
      const reads = (n: number) => az.hits.filter((x) => new RegExp(`/pullRequests/${n}/threads$`, 'i').test(x)).length;
      assert.ok(reads(newest) > reads(oldest), 'the oldest is not read with every list');
    } finally {
      az.fail = undefined;
    }
    const { items } = await list(fresh);
    assert.deepEqual([items.filter((m) => m.mine).map((m) => m.iid), items.filter((m) => m.forMe).map((m) => m.iid)], [[101], [102]]);
  });
});
