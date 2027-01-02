import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { AGENTS, removeNamed } from '../../src/agents/specs.js';
import { ForgetTalks, type OverTalk } from '../../src/desktop/forget.js';

/** Conversations that are over leave the agents' own records: one after another, never while a folder goes, and again at a later start when it did not work. */
const dir = mkdtempSync(join(tmpdir(), 'k-unit-forget-'));
let n = 0;
const at = (): string => join(dir, `${++n}`, 'forget.json');
const talk = (id: string): OverTalk => ({ agent: 'opencode', root: '/p', id });
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean): Promise<void> => { for (let i = 0; i < 200 && !f(); i++) await wait(10); assert.ok(f()); };
const written = (f: string): string[] => (existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as OverTalk[]).map((t) => t.id) : []);

describe('conversations on their way out', () => {
  it('written down first, deleted one after another, and nothing is left written', async () => {
    const file = at();
    const did: string[] = [];
    let now = 0;
    const f = new ForgetTalks(file, async (t) => { assert.equal(++now, 1, 'one at a time'); await wait(5); did.push(t.id); now--; });
    f.add([talk('a'), talk('b')]);
    assert.deepEqual(written(file), ['a', 'b']);
    f.run();
    f.add([talk('c')]);
    f.run();
    await until(() => f.idle);
    assert.deepEqual(did, ['a', 'b', 'c']);
    assert.ok(!existsSync(file));
    f.add([]);
    assert.ok(!existsSync(file));
  });

  it('one that fails does not hold the others; it is tried at the next start, ten times at most', async () => {
    const file = at();
    const did: string[] = [];
    const start = (): ForgetTalks => { const f = new ForgetTalks(file, async (t) => { did.push(t.id); if (t.id === 'bad') throw new Error('held'); }); return f; };
    const f = start();
    f.add([talk('bad'), talk('ok')]);
    f.run();
    await until(() => f.idle);
    assert.deepEqual(did, ['bad', 'ok']);
    f.run();
    await wait(20);
    assert.deepEqual(did, ['bad', 'ok'], 'not again in this run of the app');
    assert.deepEqual(written(file), ['bad']);
    for (let i = 0; i < 12; i++) { const g = start(); g.run(); await until(() => g.idle); }
    assert.equal(did.filter((x) => x === 'bad').length, 11);
    const last = start();
    last.add([]);
    assert.ok(last.idle);
  });

  it('nothing is deleted while a folder goes; what is left is looked at after', async () => {
    const did: string[] = [];
    const f = new ForgetTalks(at(), async (t) => { await wait(20); did.push(t.id); });
    f.add([talk('a')]);
    f.run();
    const r = await f.hold(async () => {
      assert.deepEqual(did, ['a'], 'the one being deleted is waited for');
      f.add([talk('b')]);
      f.run();
      await f.hold(async () => wait(10));
      await wait(40);
      assert.deepEqual(did, ['a']);
      return 7;
    });
    assert.equal(r, 7);
    await until(() => did.length === 2);
    await assert.rejects(f.hold(async () => { throw new Error('x'); }), /x/);
    f.add([talk('c')]);
    f.run();
    await until(() => did.length === 3);
  });

  it('the app closes: what is being deleted is waited for, the rest is left to the next start', async () => {
    const file = at();
    const did: string[] = [];
    const f = new ForgetTalks(file, async (t) => { await wait(30); did.push(t.id); });
    f.add([talk('a'), talk('b')]);
    f.run();
    await f.close();
    assert.deepEqual(did, ['a']);
    assert.deepEqual(written(file), ['b']);
    f.run();
    await wait(40);
    assert.deepEqual(did, ['a']);
    const g = new ForgetTalks(file, async (t) => { did.push(t.id); });
    g.run();
    await g.close(true);
    assert.deepEqual(did, ['a', 'b']);
  });

  it('one that is over when its run ends: written down while it goes on, deleted when it ended – at the next start when the app did not live to see that', async () => {
    const file = at();
    const did: string[] = [];
    const f = new ForgetTalks(file, async (t) => { did.push(t.id); });
    f.begin(talk('review'));
    f.begin(talk('review'));
    f.begin(talk('second'));
    assert.deepEqual(written(file), ['review', 'second'], 'once each');
    f.add([talk('session')]);
    f.run();
    await until(() => f.idle);
    assert.deepEqual(did, ['session'], 'those that go on are left');
    assert.deepEqual(written(file), ['review', 'second']);
    f.ended({ ...talk('review'), agent: 'qwen' });
    await wait(20);
    assert.deepEqual(did, ['session'], 'another agent\'s conversation of that name is another one');
    f.ended(talk('review'));
    await until(() => f.idle);
    assert.deepEqual(did, ['session', 'review']);
    // the app died: nobody said that the second one ended
    assert.deepEqual(written(file), ['second']);
    const g = new ForgetTalks(file, async (t) => { did.push(t.id); });
    g.run();
    await until(() => g.idle);
    assert.deepEqual(did, ['session', 'review', 'second']);
    assert.ok(!existsSync(file));
  });

  it('a broken list is begun again', () => {
    const file = at();
    mkdirSync(join(file, '..'), { recursive: true });
    for (const s of ['{', '{}', '[1,null,{"id":"x"}]']) { writeFileSync(file, s); assert.ok(new ForgetTalks(file, async () => undefined).idle); }
  });
});

it('the files of a conversation: named after it, wherever they are, and no other', async () => {
  const p = join(dir, 'projects');
  const id = 'abc-123';
  for (const f of [`x/chats/${id}.jsonl`, `x/chats/${id}.title.json`, `x/chats/${id}.recency.json`, `x/chats/${id}4.jsonl`, `x/chats/other.jsonl`, `y/${id}/part.json`, `x/a/b/${id}.deep`]) { mkdirSync(join(p, f, '..'), { recursive: true }); writeFileSync(join(p, f), ''); }
  await removeNamed(p, id, 3);
  assert.deepEqual(readdirSync(join(p, 'x', 'chats')).sort(), [`${id}4.jsonl`, 'other.jsonl']);
  assert.deepEqual(readdirSync(join(p, 'y')), []);
  assert.deepEqual(readdirSync(join(p, 'x', 'a', 'b')), [`${id}.deep`], 'no deeper than asked');
  await removeNamed(join(dir, 'nowhere'), id, 3);
});

it('Qwen Code: what a deleted conversation left beside its record goes too – files before an edit, plans, commands in the background', async () => {
  const home = join(dir, 'qwen-home');
  const id = '6f1f6a8e-0000-4000-8000-000000000001';
  const its = [`projects/x/chats/${id}.jsonl`, `projects/x/chats/${id}.cwd.json`, `file-history/${id}/ab@v2`, `plans/${id}.md`, `tmp/hash/background-shells/${id}/shell-1.output`];
  const others = ['file-history/other/ab@v2', 'plans/other.md', 'tmp/hash/background-shells/other/shell-1.output'];
  for (const f of [...its, ...others]) { mkdirSync(join(home, 'qwen', f, '..'), { recursive: true }); writeFileSync(join(home, 'qwen', f), 'text'); }
  await AGENTS.qwen.forget!({ home, installDir: '', id });
  assert.deepEqual([...its, ...others].filter((f) => existsSync(join(home, 'qwen', f))), others);
});
