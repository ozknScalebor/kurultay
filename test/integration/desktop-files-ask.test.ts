import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { attachmentsDir } from '../../src/attachments/store.js';
import type { DesktopService } from '../../src/desktop/service.js';
import type { MockRequest } from '../../src/mock/server.js';
import { bytesOf, file } from '../attachment-files.js';
import { desktopAgentKit, say, until, type DesktopAgentKit } from '../desktop-agent.js';

/**
 * Files with a question (Ask): the model has no tools there, so the texts stand in the question, as much as fits, and
 * the person is told what did not; a picture goes to a model that sees – one that does not is told what stood there.
 */
type File = { id: string; mark: string };
type Thread = { id: string; title: string; running: boolean; model?: string; turns: Array<{ q: string; a?: string; error?: string; note?: string; model?: string }> };
const PICTURE = `data:image/png;base64,${bytesOf('picture.png').toString('base64')}`;

describe('files in a question', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  const seen: Array<{ model: string; req: MockRequest }> = [];
  before(async () => {
    kit = await desktopAgentKit('k-int-files-ask', [{ id: 'blind', ctx: 65_536 }, { id: 'eyes', ctx: 65_536, images: true }, { id: 'small', ctx: 8_192, images: true }]);
    kit.script = ({ req }) => { seen.push({ model: req.model, req }); return say('Cevap.'); };
    svc = kit.service();
    await svc.call('test.models', { kind: 'quick' });
  });
  after(async () => kit?.close());
  const add = async (name: string, data?: string): Promise<File> => (await svc.call('files.add', data === undefined ? { name, path: file(name) } : { name, data: Buffer.from(data) })) as File;
  const there = (f: File): boolean => existsSync(join(attachmentsDir(), f.id));
  const ask = async (text: string, o: { id?: string; model?: string } = {}): Promise<Thread> => {
    seen.length = 0;
    const { id } = (await svc.call('ask.send', { text, ...o })) as { id: string };
    return until(async () => {
      const t = (await svc.call('ask.get', { id })) as Thread;
      return t.running ? undefined : t;
    }, 60_000, 'the answer');
  };
  const last = (r: MockRequest): string => String(r.messages.at(-1)!.content);

  it('a picture and a document: a model that sees is asked, the document stands in the question; the next question still has both', async () => {
    const [p, w] = [await add('picture.png'), await add('word.docx')];
    const t = await ask(`Bunlar ne?\n\n${p.mark} ${w.mark}`);
    assert.equal(t.turns[0].a, 'Cevap.', JSON.stringify(t));
    assert.equal(t.title, 'Bunlar ne?');
    assert.equal(seen[0].model, 'eyes');
    assert.deepEqual(seen[0].req.images, [PICTURE]);
    assert.ok(last(seen[0].req).includes('<file name="word.docx" kind="Word document">') && last(seen[0].req).includes('1.250,00 TL'), last(seen[0].req).slice(0, 600));
    assert.ok(!JSON.stringify(seen[0].req.messages).includes('[[file:'));
    const t2 = await ask('Peki altındaki?', { id: t.id });
    assert.equal(t2.turns[1].a, 'Cevap.');
    assert.equal(seen[0].model, 'eyes', 'the picture of the question before is still looked at');
    assert.deepEqual(seen[0].req.images, [PICTURE]);
    assert.ok(there(p) && there(w));
    await svc.call('ask.remove', { id: t.id });
    assert.ok(!there(p) && !there(w), 'the question deleted: its files too');
  });

  it('a model picked by hand that does not see: asked all the same, with words where the picture stood', async () => {
    const p = await add('picture.png');
    const t = await ask(p.mark, { model: 'blind' });
    assert.equal(t.turns[0].a, 'Cevap.', JSON.stringify(t));
    assert.equal(t.title, 'picture.png');
    assert.deepEqual([seen[0].model, seen[0].req.images], ['blind', []]);
    // … and the person is told so beside the answer, with why
    assert.equal(t.turns[0].note, 'blind does not see pictures (it did not read the number in the test\'s picture – it answered “Cevap.”): it is told that they are there, not what is on them');
    const t2 = await ask('Peki?', { id: t.id });
    assert.deepEqual([t2.turns[1].a, t2.turns[1].note], ['Cevap.', undefined], 'said of the question that has it');
    assert.match(JSON.stringify(seen[0].req.messages), /picture/i);
    await svc.call('ask.remove', { id: t.id });
  });

  it('one of several pictures that its server cannot read: the next question brings the others', async () => {
    const all = [await add('photo.jpg'), await add('cmyk.jpg'), await add('photo.webp'), await add('dot.png')];
    const was = kit.script;
    let bad = '';
    kit.script = (o) => {
      seen.push({ model: o.req.model, req: o.req });
      bad ||= o.req.images.at(-1) ?? '';
      return o.req.images.includes(bad) ? { status: 400, error: 'cannot identify image file' } : say(`${o.req.images.length} resim`);
    };
    try {
      const t = await ask(`Ne var? ${all.map((f) => f.mark).join(' ')}`, { model: 'eyes' });
      const asked = (): number[] => seen.map((x) => x.req.images.length);
      assert.deepEqual(asked(), [4, 2]);
      assert.equal(t.turns[0].note, 'eyes did not get 2 of the pictures (its server did not take them: “cannot identify image file”)');
      for (const text of ['Peki şimdi?', 'Bir daha?']) {
        await ask(text, { id: t.id });
        assert.deepEqual(asked(), [4, 3], 'what the question before found is known');
      }
      await svc.call('ask.remove', { id: t.id });
    } finally {
      kit.script = was;
    }
  });

  it('a document longer than the model takes: the beginning goes, the person and the model are told how much', async () => {
    const d = await add('uzun.txt', `BAS\n${'bir satır daha metin\n'.repeat(20_000)}SON\n`);
    const t = await ask(`Özetle ${d.mark}`, { model: 'small' });
    assert.equal(t.turns[0].a, 'Cevap.', JSON.stringify(t));
    const said = last(seen[0].req);
    assert.match(t.turns[0].note ?? '', /^uzun\.txt: only the first \d+% was read – the rest is too long for this model$/);
    assert.match(said, /only the first \d+% of it is here, the rest did not fit/);
    assert.ok(said.includes('BAS') && !said.includes('SON'));
    assert.ok(said.length < 8_192 * 3, `${said.length} characters fit the window`);
    // the larger one takes more of the same document
    const t2 = await ask('Daha büyükle', { id: t.id, model: 'eyes' });
    assert.ok(JSON.stringify(seen[0].req.messages).length > said.length * 3, `${JSON.stringify(seen[0].req.messages).length} against ${said.length}`);
    assert.equal(t2.turns[1].a, 'Cevap.');
    await svc.call('ask.remove', { id: t.id });
  });

  it('a table of numbers: as much of it goes as the model takes, although every digit is a token – and the thread goes on after it', async () => {
    const rows = Array.from({ length: 12_000 }, (_, i) => `${i};${20_000 + i};${(i * 7919) % 100_000};2026-12-${10 + (i % 20)}`).join('\n');
    const d = await add('siparisler.csv', rows);
    const was = kit.script;
    const least = (r: MockRequest): number => (JSON.stringify(r.messages).match(/\d|[^\d\s]+/g) ?? []).length;
    const asked: number[] = [];
    kit.script = (o) => { asked.push(least(o.req)); return least(o.req) > 65_536 ? { status: 400, error: `This model's maximum context length is 65536 tokens. However, you requested ${least(o.req)} tokens` } : was(o); };
    try {
      const t = await ask(`Toplam ne? ${d.mark}`, { model: 'eyes' });
      assert.equal(t.turns[0].a, 'Cevap.', JSON.stringify(t.turns[0]));
      assert.equal(asked.length, 1, `at once: ${asked}`);
      assert.ok(asked[0] > 40_000, `what there is room for: ${asked}`);
      assert.match(t.turns[0].note ?? '', /^siparisler\.csv: only the first \d+% was read/);
      const t2 = await ask('Pivot tablo nedir?', { id: t.id });
      assert.equal(t2.turns[1].a, 'Cevap.', JSON.stringify(t2.turns[1]));
      await svc.call('ask.remove', { id: t.id });
    } finally {
      kit.script = was;
    }
  });

  it('a model that counts more tokens than thought: asked once more with half of the file; without a file nothing is asked again', async () => {
    const d = await add('garip.txt', 'bir satır metin daha\n'.repeat(20_000));
    const was = kit.script;
    let first = 0;
    kit.script = (o) => {
      const n = JSON.stringify(o.req.messages).length;
      first ||= n;
      return n > first * 0.8 ? { status: 400, error: "This model's maximum context length is 8192 tokens" } : was(o);
    };
    try {
      const t = await ask(`Özetle ${d.mark}`, { model: 'small' });
      assert.equal(t.turns[0].a, 'Cevap.', JSON.stringify(t.turns[0]));
      first = 1;
      let n = 0;
      kit.script = () => { n++; return { status: 400, error: "This model's maximum context length is 8192 tokens" }; };
      const plain = await ask('dosyasız', { model: 'small' });
      assert.match(plain.turns[0].error ?? '', /maximum context length/);
      const plainAsked = n;
      n = 0;
      const again = await ask(`yine ${d.mark}`, { model: 'small' });
      assert.match(again.turns[0].error ?? '', /maximum context length/);
      assert.equal(n, plainAsked * 2, 'twice, and no more');
      for (const x of [t, plain, again]) await svc.call('ask.remove', { id: x.id });
    } finally {
      kit.script = was;
    }
  });

  it('models measured by a version that knew nothing of pictures: shown one at the first start, and Auto takes the one that sees', async () => {
    await svc.dispose();
    const at = join(kit.home, 'checks.json');
    const checks = JSON.parse(readFileSync(at, 'utf8')) as { models: { rows: Array<{ images?: boolean }> } };
    for (const r of checks.models.rows) { assert.equal(typeof r.images, 'boolean'); delete r.images; }
    writeFileSync(at, JSON.stringify(checks));
    svc = kit.service();
    const images = async (): Promise<unknown[]> => ((await svc.call('models.list')) as { models: Array<{ images?: boolean }> }).models.map((m) => m.images);
    assert.deepEqual(await images(), [undefined, undefined, undefined]);
    await svc.startupChecks();
    assert.deepEqual(await images(), [false, true, true]);
    const p = await add('picture.png');
    const t = await ask(`Ne görüyorsun? ${p.mark}`);
    assert.notEqual(seen[0].model, 'blind');
    await svc.call('ask.remove', { id: t.id });
    // known now: the next start asks nothing
    await svc.dispose();
    svc = kit.service();
    const n = kit.mock.requests();
    await svc.startupChecks();
    assert.equal(kit.mock.requests(), n);
  });

  it('eleven files are refused; a question deleted while its answer comes takes its files with it', async () => {
    const l = await Promise.all(Array.from({ length: 11 }, (_x, i) => add(`${i}.txt`, `${i}`)));
    await assert.rejects(svc.call('ask.send', { text: l.map((f) => f.mark).join(' ') }), /11 files are attached, and a message takes 10 at most – remove 1$/);
    let open = (): void => undefined;
    const held = new Promise<void>((r) => (open = r));
    const was = kit.script;
    let came = false;
    kit.script = () => { came = true; return { content: 'geç', after: held }; };
    const { id } = (await svc.call('ask.send', { text: l[0].mark })) as { id: string };
    await until(() => came, 30_000, 'the question asked');
    await svc.call('ask.remove', { id });
    open();
    kit.script = was;
    assert.ok(!there(l[0]) && there(l[1]));
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(((await svc.call('ask.list')) as { threads: unknown[] }).threads, []);
  });
});
