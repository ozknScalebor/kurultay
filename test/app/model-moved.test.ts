import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { DesktopService } from '../../src/desktop/service.js';
import { desktopAgentKit, say, until, type DesktopAgentKit } from '../desktop-agent.js';

/**
 * The turn names the model it works on; a request that goes to another one is said in the turn, with why: the model's
 * window is too small for it (an agent's prompts are large – OpenCode's ~30 KB – and the turn named a model that never
 * got them), or the model failed and the next one took it. Once a turn for each move; a turn on its own model says
 * nothing more.
 */

describe('a request on another model than the turn\'s: said, with why', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  before(async () => {
    kit = await desktopAgentKit('k-app-moved', [{ id: 'small', ctx: 20_000 }, { id: 'wide', ctx: 65_536 }]);
    svc = kit.service();
  });
  after(async () => kit?.close());

  const steps = async (id: string, i: number) => (await kit.session(svc, id)).turns[i].log.stages.flatMap((x) => x.lines).map((l) => l.what);
  const big = `Read this and say OK.\n\n${'lorem ipsum dolor sit amet '.repeat(4000)}`;

  it('too big for the model the turn named: the other one takes it, and the turn says so once – with the window and the size; a small turn after it says nothing', async () => {
    kit.script = ({ step }) => [{ toolCall: { name: 'write_file', args: { path: 'a.txt', content: 'a\n' } } }][step] ?? say('OK');
    const root = kit.project({ 'x.txt': 'x\n' });
    const { id } = (await svc.call('sessions.start', { project: root, text: big })) as { id: string };
    const s = await kit.ended(svc, id);
    const first = await steps(id, 0);
    assert.ok(first.includes('works on small (Auto: the best free model)'), first.join(' | '));
    const moved = first.filter((x) => /^works on wide – not on small:/.test(x));
    assert.equal(moved.length, 1, `said once though every step of the turn went there: ${first.join(' | ')}`);
    assert.match(moved[0], /^works on wide – not on small: its window \(20K tokens\) is too small for this request \(about \d+K tokens\)$/);
    assert.equal(s.turns[0].model, 'wide', 'the foot of the turn names the model that worked');
    // a small turn (another session: this conversation stays as big as it is) – on its own model, nothing said
    const { id: other } = (await svc.call('sessions.start', { project: kit.project({ 'x.txt': 'x\n' }), text: 'A small one.', model: 'small' })) as { id: string };
    await kit.ended(svc, other);
    const second = await steps(other, 0);
    assert.deepEqual(second.filter((x) => /not on small/.test(x)), [], second.join(' | '));
    assert.equal((await kit.session(svc, other)).turns[0].model, 'small');
  });

  it('the chosen model fails: the person is asked, with why; the one they pick takes the request – said too', async () => {
    kit.script = ({ req }) => (req.model === 'small' ? { status: 503, error: 'small is overloaded' } : say('OK from wide'));
    const root = kit.project({ 'x.txt': 'x\n' });
    const { id } = (await svc.call('sessions.start', { project: root, text: 'Say OK.', model: 'small' })) as { id: string };
    const stuck = async () => (await svc.call('sessions.get', { id }) as { stuck?: { text: string; others: Array<{ key: string }> } }).stuck;
    const q = await until(stuck, 30_000, 'the question');
    assert.match(q.text, /^small does not answer: Busy \(HTTP 503\) – the provider is overloaded right now$/);
    await svc.call('models.answer', { run: id, model: q.others[0].key });
    await kit.ended(svc, id);
    const what = await steps(id, 0);
    const moved = what.filter((x) => /^works on wide – not on small:/.test(x));
    assert.equal(moved.length, 1, what.join(' | '));
    assert.match(moved[0], /it did not answer, and you chose to go on with another model$/);
    assert.ok(what.includes('works on small (your choice)'), what.join(' | '));
  });
});
