import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { DesktopService } from '../../src/desktop/service.js';
import type { ReviewState } from '../../src/desktop/reviews.js';
import { startMockServer, type MockReply, type MockRequest, type MockServerHandle } from '../../src/mock/server.js';
import { fakeHost, type FakeHost } from '../fake-git-host.js';
import { reviewerTurn, TEST_AGENT } from '../desktop-agent.js';
import { tmpProject } from '../helpers.js';

/**
 * What stays of a merge request's review: what the second look took out, and – when it is reviewed again – what the
 * reviewer is given of the new commits, and what becomes of the review before when the new one does not come to its end.
 */

const home = tmpProject({}, { prefix: 'k-desktop-review-again-home-' });
process.env.KURULTAY_HOME = home;
process.env.KURULTAY_TEST_AGENT = TEST_AGENT;
mkdirSync(home, { recursive: true });

const MEAN = `"""Marks of a student."""


def mean(marks):
    if not marks:
        return 0
    return sum(marks) / len(marks)


def best(marks):
    return max(marks)
`;

type Detail = { group: string; running: boolean; review?: ReviewState };

describe('desktop service: a review, and the one after it', () => {
  let gl: FakeHost;
  let mock: MockServerHandle;
  /** the reviewer's script: what it does at each step of a turn; `said`: what it was asked last */
  let script: (step: number, said: string) => MockReply | undefined;
  /** the second look's answer (none: every finding is right) */
  let second: ((brief: string) => MockReply | undefined) | undefined;
  const briefs: string[] = [];
  const svcs: DesktopService[] = [];
  const service = async () => {
    const s = new DesktopService({ heartbeatMs: 20, quietMs: 30, reviewListTtlMs: 0, reviewLateMs: 500 });
    svcs.push(s);
    await s.call('settings.save', { access: { baseUrl: mock.url, apiKey: '', models: ['reviewer'], helper: { baseUrl: '', models: [] }, jira: { url: '', token: '', username: '', mention: '' }, ...gl.access(gl.token) } });
    return s;
  };
  const get = (svc: DesktopService, iid: number) => svc.call('reviews.get', { id: gl.id(iid), refresh: true }) as Promise<Detail>;
  const until = async <T>(fn: () => Promise<T | undefined | false>, what: string): Promise<T> => {
    for (const end = Date.now() + 90_000; ;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      await new Promise((r) => setTimeout(r, 25));
    }
  };
  const ended = (svc: DesktopService, iid: number) => until(async () => { const d = await get(svc, iid); return !d.running && d; }, 'the end of the review');
  const review = async (svc: DesktopService, iid: number): Promise<ReviewState> => {
    await svc.call('reviews.start', { id: gl.id(iid) });
    return (await ended(svc, iid)).review!;
  };
  const finding = (path: string, line: number, severity: string, comment: string): MockReply => ({ content: '', toolCall: { name: 'review_comment', args: { path, line, severity, comment } } });
  const finish = (summary: string): MockReply => ({ content: '', toolCall: { name: 'finish', args: { summary } } });
  const json = (v: unknown): MockReply => ({ content: `\`\`\`json\n${JSON.stringify(v)}\n\`\`\`` });

  before(async () => {
    gl = await fakeHost('gitlab', { files: { 'README.md': '# app\n\nTools.\n', 'other.txt': 'one\n' }, me: 'ozkan' });
    mock = await startMockServer([{ id: 'reviewer', quality: 'good' as const, tools: true, ctx: 65_536, handler: (r: MockRequest) => {
      const said = String(r.messages[r.messages.map((m) => m.role).lastIndexOf('user')]?.content ?? '');
      const looked = said.startsWith('You check the findings') ? second?.(said) : undefined;
      return looked ?? reviewerTurn(r, /You review a merge request/, (step) => script(step, said), (b) => briefs.push(b));
    } }]);
  });
  after(async () => {
    for (const s of svcs) await s.dispose();
    await mock?.close();
    await gl?.close();
  });

  it('what the second look took out is kept with its reason and never published; the closing word is written again without it', async () => {
    const svc = await service();
    gl.commit('feat/mean', { 'tools/mean.py': MEAN }, 'Mean');
    gl.open({ iid: 1, title: 'Mean', author: 'ali', branch: 'feat/mean' });
    script = (step, said) => (said.startsWith('[Kurultay] The findings were checked once more')
      ? finish('Ortalama ekleniyor.')
      : [finding('tools/mean.py', 7, 'blocker', 'Boş listede sıfıra bölünür.'), finding('tools/mean.py', 11, 'major', 'max() boş listede hata verir.'), finish('Ortalama ekleniyor, 2 ciddi sorun var.')][step]);
    second = () => json({ findings: [{ id: 'F1', verdict: 'wrong', why: '`marks` boşsa bölmeden önce 0 döner', proof: { path: 'tools/mean.py', line: 5, code: 'if not marks:' } }, { id: 'F2', verdict: 'right' }] });
    const st = await review(svc, 1);
    second = undefined;
    assert.equal(st.error, undefined);
    assert.deepEqual(st.findings.map((f) => f.line), [11]);
    assert.deepEqual(st.leftOut, [{ path: 'tools/mean.py', line: 7, severity: 'blocker', body: 'Boş listede sıfıra bölünür.', why: '`marks` boşsa bölmeden önce 0 döner' }]);
    assert.match(st.summary!, /^Ortalama ekleniyor\.(?:\n|$)/);
    assert.equal(((await svc.call('reviews.publish', { id: gl.id(1) })) as ReviewState).status, 'published');
    const sent = gl.posts().map((p) => p.body).join('\n');
    assert.match(sent, /max\(\) boş listede hata verir/);
    assert.doesNotMatch(sent, /sıfıra bölünür|bölmeden önce|2 ciddi/);
  });
});
