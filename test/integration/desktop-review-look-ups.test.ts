import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { LocalReviewState } from '../../src/desktop/local-review.js';
import { LOOKS } from '../../src/desktop/review-flow.js';
import type { ReviewState } from '../../src/desktop/reviews.js';
import type { DesktopService } from '../../src/desktop/service.js';
import type { MockReply, MockRequest } from '../../src/mock/server.js';
import { desktopAgentKit, secondLook, until, type DesktopAgentKit } from '../desktop-agent.js';
import { fakeHost, HOST_KINDS } from '../fake-git-host.js';

/**
 * A reviewer that looks things up without end – seen in a big project: over an hour of "search …" for four changed files.
 * The review ends with what it found, on this computer and on each git server; the places that use a changed method are
 * answered for without a tool. (The count itself: agents-look-ups.test.ts, the real agents: test/agents/look-ups.test.ts.)
 */
describe('a review whose model looks things up without end', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  /** each request of the reviewer: what it was asked, the tools it had, how often it had looked */
  const seen: Array<{ brief: string; tools: string[]; looked: number }> = [];

  /** a model that opens a file again and again, whatever it is asked – as long as it has a tool; it hands over what it found once it is told that this is all */
  const searches = (req: MockRequest): MockReply | undefined => {
    if (req.messages[0]?.content !== 'You are the test agent.') return undefined;
    const at = req.messages.map((m) => m.role).lastIndexOf('user');
    const brief = String(req.messages[at]?.content ?? '');
    if (!/You review a|You check the|This change was reviewed in/.test(brief)) return undefined;
    const tools = ((req.tools ?? []) as Array<{ function: { name: string } }>).map((t) => t.function.name);
    const turn = req.messages.slice(at + 1);
    const names = turn.flatMap((m) => m.tool_calls ?? []).map((c) => c.function.name);
    seen.push({ brief, tools, looked: names.filter((n) => n === 'read_file').length });
    const own = tools.find((t) => /review_comment/.test(t));
    if (own && /\[Kurultay\] You have looked things up/.test(String(turn.at(-1)?.content)) && !names.includes(own) && /src\/calc\.js/.test(brief)) return { content: '', toolCall: { name: own, args: { path: 'src/calc.js', line: 2, severity: 'major', comment: 'It multiplies by three.' } } };
    if (tools.includes('read_file')) return { content: '', toolCall: { name: 'read_file', args: { path: 'src/use.js' } } };
    return secondLook(brief) ?? { content: 'It is read.' };
  };
  const of = (re: RegExp) => seen.filter((r) => re.test(r.brief));
  const most = (l: typeof seen) => Math.max(...l.map((r) => r.looked));

  const CALC = 'export function rate(a) {\n  return a * 2;\n}\n';
  const FILES = { 'src/calc.js': CALC, 'src/use.js': "import { rate } from './calc.js';\n\nexport const tax = rate(3);\n" };
  /** enough lines for several parts, and a method whose uses are looked at one by one */
  const BIG = { 'src/calc.js': 'export function rate(a, b) {\n  return a * 3 * b;\n}\n', ...Object.fromEntries([1, 2, 3, 4].map((n) => [`src/m${n}.js`, `export function f${n}(a) {\n${Array.from({ length: 150 }, (_, i) => `  a += ${i};`).join('\n')}\n  return a;\n}\n`])) };

  before(async () => {
    // (the stand-in agent has no end of its own in the way, like the real ones)
    process.env.TEST_AGENT_STEPS = '60';
    kit = await desktopAgentKit('k-look-ups');
    kit.script = ({ req }) => searches(req);
    svc = kit.service();
  });
  after(() => {
    delete process.env.TEST_AGENT_STEPS;
    return kit.close();
  });

  it('a local review in parts: every conversation ends after so many, what was found is kept and said so; no tool goes to the ones that answer for the places', async () => {
    const root = kit.project(FILES);
    for (const [p, text] of Object.entries(BIG)) {
      mkdirSync(join(root, 'src'), { recursive: true });
      writeFileSync(join(root, p), text);
    }
    await svc.call('settings.save', { access: { baseUrl: kit.mock.url, apiKey: '', models: ['m1'], helper: { baseUrl: '', models: [] }, jira: { url: '', token: '', username: '', mention: '' }, gitlab: { url: '', token: '' } } });
    await svc.call('projects.add', { path: root });
    seen.length = 0;
    const told = new Set<string>();
    await svc.call('local.start', { root });
    const r = await until(async () => {
      const { review } = (await svc.call('local.get', { root })) as { review: LocalReviewState | null };
      for (const a of review?.activity ?? []) told.add(a);
      return review && review.status !== 'running' ? review : undefined;
    }, 100_000, 'the end of the review');
    assert.deepEqual([r.status, r.error, r.findings.map((f) => [f.path, f.line, f.body])], ['done', undefined, [['src/calc.js', 2, 'It multiplies by three.']]]);
    assert.ok(told.has(`looked things up ${LOOKS} times – it answers with what it has`), [...told].join('\n'));
    for (const re of [/You review a change in a project/, /This change was reviewed in/, /You check the findings/]) {
      assert.ok(of(re).length > LOOKS, String(re));
      // (one more after it was told: then it has no tools)
      assert.equal(most(of(re)), LOOKS + 1, String(re));
    }
    const places = of(/You check the places/);
    assert.deepEqual(places.map((p) => [p.tools, p.looked]), [[[], 0]]);
    assert.match(places[0]!.brief, /src\/use\.js – U1: line 3/);
  });

  for (const kind of HOST_KINDS) {
    it(`a merge request (${kind}): it ends as a draft with what was found`, async () => {
      const gl = await fakeHost(kind, { files: FILES, me: 'ozkan' });
      try {
        gl.commit('fix/rate', { 'src/calc.js': CALC.replace('* 2', '* 3') }, 'Three');
        gl.open({ iid: 1, title: 'Three', author: 'ali', branch: 'fix/rate' });
        await svc.call('settings.save', { access: { baseUrl: kit.mock.url, apiKey: '', models: ['m1'], helper: { baseUrl: '', models: [] }, jira: { url: '', token: '', username: '', mention: '' }, ...gl.access() } });
        seen.length = 0;
        await svc.call('reviews.start', { id: gl.id(1) });
        const r = await until(async () => {
          const d = (await svc.call('reviews.get', { id: gl.id(1), refresh: true })) as { running: boolean; reading?: true; review?: ReviewState };
          return d.running || d.reading ? undefined : d.review;
        }, 100_000, 'the end of the review');
        assert.deepEqual([r.status, r.error, r.findings.map((f) => [f.path, f.line])], ['draft', undefined, [['src/calc.js', 2]]]);
        assert.equal(most(of(/You review a merge request/)), LOOKS + 1);
        assert.match(of(/You review a merge request/)[0]!.brief, new RegExp(`You can search and open files ${LOOKS} times in all`));
      } finally {
        await gl.close();
      }
    });
  }
});
