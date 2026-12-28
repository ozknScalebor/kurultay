import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { LocalReviewState } from '../../src/desktop/local-review.js';
import type { ReviewNow } from '../../src/desktop/review-now.js';
import type { ReviewState } from '../../src/desktop/reviews.js';
import type { DesktopService } from '../../src/desktop/service.js';
import type { Router } from '../../src/llm/router.js';
import type { MockReply } from '../../src/mock/server.js';
import { desktopAgentKit, reviewerTurn, until, type DesktopAgentKit } from '../desktop-agent.js';
import { fakeHost, HOST_KINDS } from '../fake-git-host.js';

/**
 * A running review says what it waits for, and since when. Its log has a line only when the agent looks something up:
 * while the agent started, the model read a long request and thought, "Reviewing" stood over nothing for minutes – and
 * for all of a review whose agent opened no file.
 */
describe('what a review waits for is said while it runs', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  /** what the reviewer's model does: request by request */
  let script: (step: number, brief: string) => MockReply | undefined = () => undefined;
  const gate = () => {
    let open!: () => void;
    const shut = new Promise<void>((r) => (open = r));
    return { shut, open };
  };
  const read: MockReply = { content: '', toolCall: { name: 'read_file', args: { path: 'src/use.js' } } };

  const CALC = 'export function rate(a) {\n  return a * 2;\n}\n';
  const FILES = { 'src/calc.js': CALC, 'src/use.js': "import { rate } from './calc.js';\n\nexport const tax = rate(3);\n" };
  type Seen = { status: string; now?: ReviewNow; activity?: string[]; error?: string };
  /** it waits for this now; how long it does already (ms) */
  const waitsFor = async (look: () => Promise<Seen | undefined>, what: string): Promise<Seen> => {
    let last: Seen | undefined;
    const r = await until(async () => {
      // (the review itself is handed over here, it goes on: a copy)
      last = structuredClone(await look());
      return last?.now?.what === what ? last : undefined;
    }, 60_000, `"${what}"`).catch((e: Error) => { throw new Error(`${e.message}: ${JSON.stringify([last?.status, last?.now, last?.activity, last?.error])}`); });
    const ms = Date.now() - Date.parse(r.now!.at);
    assert.ok(ms >= 0 && ms < 60_000, `since ${r.now!.at}`);
    return r;
  };
  const over = (look: () => Promise<Seen | undefined>) => until(async () => {
    const r = await look();
    return r && r.status !== 'running' ? r : undefined;
  }, 60_000, 'the end of the review');

  before(async () => {
    kit = await desktopAgentKit('k-review-now');
    // one request at a time: the second conversation of a review waits for its turn
    const file = join(kit.home, 'config.json');
    const cfg = JSON.parse(readFileSync(file, 'utf8')) as { endpoints: Array<Record<string, unknown>> };
    cfg.endpoints[0]!.maxConcurrency = 1;
    writeFileSync(file, JSON.stringify(cfg));
    kit.script = ({ req }) => reviewerTurn(req, /You review a|This change was reviewed in/, (step) => script(step, req.messages.filter((m) => m.role === 'user').map((m) => String(m.content)).join('\n')));
    svc = kit.service();
  });
  after(() => {
    delete process.env.TEST_AGENT_DEAF;
    delete process.env.TEST_AGENT_MCP_LATE;
    return kit.close();
  });

  const local = async (change: Record<string, string>) => {
    const root = kit.project(FILES);
    for (const [p, text] of Object.entries(change)) writeFileSync(join(root, p), text);
    await svc.call('projects.add', { path: root });
    return { root, look: async () => ((await svc.call('local.get', { root })) as { review: LocalReviewState | null }).review ?? undefined };
  };
  /** the model is asked, thinks, and opens a file; then it is asked again */
  const follow = async (look: () => Promise<Seen | undefined>, start: () => Promise<unknown>, end: string) => {
    const [asked, thought, again] = [gate(), gate(), gate()];
    script = (step) => (step === 0 ? { ...read, after: asked.shut, thinks: thought.shut } as MockReply : { content: 'It is read.', after: again.shut });
    await start();
    const first = await waitsFor(look, 'Waiting for the model');
    assert.deepEqual([first.status, first.activity ?? []], ['running', []], 'the log has nothing yet');
    asked.open();
    const second = await waitsFor(look, 'Thinking');
    assert.deepEqual([second.activity ?? [], second.now!.at > first.now!.at], [[], true]);
    thought.open();
    const third = await until(async () => {
      const r = structuredClone(await look());
      return r?.activity?.length && r.now?.what === 'Waiting for the model' ? r : undefined;
    }, 60_000, 'the next request');
    assert.deepEqual([third.activity, third.now!.at > second.now!.at], [['read src/use.js'], true]);
    again.open();
    const done = await over(look);
    assert.deepEqual([done.status, done.error, done.now, done.activity], [end, undefined, undefined, undefined]);
  };

  it('a local review: the model is asked, it thinks, it is asked again; ended, nothing is left of it', async () => {
    const { root, look } = await local({ 'src/calc.js': CALC.replace('* 2', '* 3') });
    await follow(look, () => svc.call('local.start', { root }), 'done');
  });

  for (const kind of HOST_KINDS) {
    it(`a merge request (${kind}): the same`, async () => {
      const gl = await fakeHost(kind, { files: FILES, me: 'ozkan' });
      try {
        gl.commit('fix/rate', { 'src/calc.js': CALC.replace('* 2', '* 3') }, 'Three');
        gl.open({ iid: 1, title: 'Three', author: 'ali', branch: 'fix/rate' });
        await svc.call('settings.save', { access: { baseUrl: kit.mock.url, apiKey: '', models: ['m1'], helper: { baseUrl: '', models: [] }, jira: { url: '', token: '', username: '', mention: '' }, ...gl.access() } });
        await follow(async () => ((await svc.call('reviews.get', { id: gl.id(1) })) as { review?: ReviewState }).review, () => svc.call('reviews.start', { id: gl.id(1) }), 'draft');
      } finally {
        await gl.close();
      }
    });
  }

  it('it looks something up, it writes – a finding it hands over, too –, and the next conversation is opened; the lists of the window are not read again for that', async () => {
    const { root, look } = await local({ 'src/calc.js': CALC.replace('* 2', '* 3') });
    const [read1, beside, found] = ['read', 'beside', 'found'].map((n) => join(kit.home, `go-on-${n}`)) as [string, string, string];
    // (its MCP servers are there a moment after a conversation opened: it stands open that long before it is asked)
    process.env.TEST_AGENT_MCP_LATE = '1000';
    script = (step) => [
      { ...read, toolCall: { name: 'read_file', args: { path: 'src/use.js', until: read1, beside } } } as MockReply,
      { content: '', toolCall: { name: 'review_comment', args: { path: 'src/calc.js', line: 2, severity: 'major', comment: 'It is three now.', until: found } } } as MockReply,
      { content: 'It multiplies by three now. '.repeat(20), chunkMs: 60 } as MockReply,
    ][step];
    const live: boolean[] = [];
    const hear = (c: { topic: string; live?: true }) => { if (c.topic === 'local-review') live.push(!!c.live); };
    await svc.call('local.start', { root });
    try {
      const first = await waitsFor(look, 'Looking things up');
      await until(() => new Promise((r) => setTimeout(() => r(true), 500)), 1000, 'the changes before');
      svc.on('change', hear);
      writeFileSync(read1, '');
      // (a finding of the same answer was on its way while it read: that goes on)
      const same = await waitsFor(look, 'Writing');
      writeFileSync(beside, '');
      const second = await until(async () => {
        const r = structuredClone(await look());
        return r?.now?.what === 'Writing' && r.now.at > same.now!.at ? r : undefined;
      }, 60_000, 'the next finding');
      assert.deepEqual([second.activity, (second as LocalReviewState).findings, second.now!.at > first.now!.at], [['read src/use.js'], [], true], 'the finding is on its way');
      await until(() => live.length, 10_000, 'the window is told');
      svc.off('change', hear);
      assert.deepEqual([...new Set(live)], [true], 'only of the review itself');
      writeFileSync(found, '');
      await until(async () => ((await look()) as LocalReviewState).findings.length, 60_000, 'the finding');
      await waitsFor(look, 'Writing');
      await waitsFor(look, 'Opening a conversation');
      const done = await over(look) as LocalReviewState;
      assert.deepEqual([done.status, done.now, done.findings.length], ['done', undefined, 1]);
    } finally {
      svc.off('change', hear);
      delete process.env.TEST_AGENT_MCP_LATE;
    }
  });

  it('an agent that does not start: said; stopped, nothing is left of it', async () => {
    const { root, look } = await local({ 'src/calc.js': CALC.replace('* 2', '* 3') });
    process.env.TEST_AGENT_DEAF = 'initialize';
    try {
      await svc.call('local.start', { root });
      await waitsFor(look, 'Starting the agent');
      await svc.call('local.stop', { root });
      const r = await over(look);
      assert.deepEqual([r.status, r.now], ['stopped', undefined]);
    } finally {
      delete process.env.TEST_AGENT_DEAF;
    }
  });

  it('a request that is not with the model yet: its server takes no more at a time, or the model is paused', async () => {
    const many = (n: number) => `export function f${n}(a) {\n${Array.from({ length: 250 }, (_, i) => `  a += ${i};`).join('\n')}\n  return a;\n}\n`;
    const { root, look } = await local({ 'src/m1.js': many(1), 'src/m2.js': many(2) });
    const [asked, thought, last] = [gate(), gate(), gate()];
    script = (_step, brief) => (/This change was reviewed in/.test(brief) ? { content: 'It is read.', after: last.shut } : { content: 'It is read.', after: asked.shut, thinks: thought.shut });
    await svc.call('local.start', { root });
    const router = (svc as unknown as { agentRouter(): Router }).agentRouter();
    // the first part is with the model, the second waits behind it: the one that waits longer is told
    const parts = await waitsFor(look, 'Waiting for the model');
    assert.match(String((parts as LocalReviewState).phase), /^reviewing the change – 0 of \d parts done$/);
    await until(() => router.slotsFor('e').queued === 1, 60_000, 'the second request');
    assert.equal((await look())?.now?.what, 'Waiting for the model');
    asked.open();
    const busy = await waitsFor(look, 'Waiting: the model\'s server has all the requests it takes');
    thought.open();
    // the parts are done: the look over the whole is what goes on now, and nothing is told of them any more
    const whole = await until(async () => {
      const r = structuredClone(await look());
      return (r as LocalReviewState).phase === 'looking over the whole change' && r?.now?.what === 'Waiting for the model' ? r : undefined;
    }, 60_000, 'the look over the whole');
    assert.ok(whole.now!.at > busy.now!.at, 'counted from its own request');
    last.open();
    assert.equal((await over(look)).status, 'done');

    // the model did not answer other work a moment ago: nobody is asked before it is back
    const pause = (until: number) => { for (const h of router.list()) h.health.circuitOpenUntil = until; };
    pause(Date.now() + 60_000);
    const again = gate();
    script = () => ({ content: 'It is read.', after: again.shut });
    await svc.call('local.start', { root });
    const paused = await waitsFor(look, 'Waiting: the model did not answer before and is paused');
    pause(0);
    assert.ok((await waitsFor(look, 'Waiting for the model')).now!.at > paused.now!.at, 'it is with the model now');
    again.open();
    assert.equal((await over(look)).status, 'done');
  });
});
