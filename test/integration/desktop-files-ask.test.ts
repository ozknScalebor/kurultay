import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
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
    assert.match(JSON.stringify(seen[0].req.messages), /picture/i);
    await svc.call('ask.remove', { id: t.id });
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
