import assert from 'node:assert/strict';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { DesktopService } from '../../src/desktop/service.js';
import type { Blindness } from '../../src/llm/images.js';
import type { MockReply } from '../../src/mock/server.js';
import { TEST_PICTURE } from '../../src/probe/test-picture.js';
import { bytesOf, file } from '../attachment-files.js';
import { desktopAgentKit, nodeCmd, runCmd, say, until, type DesktopAgentKit, type Session } from '../desktop-agent.js';

/**
 * Whether the model of a session sees the picture it was sent, while things change around an open conversation: another
 * model in Settings, a test, its server started anew. And when it does not, the person sees that, and why.
 */
type Row = { key: string; images?: boolean; blind?: Blindness };
type Shown = { name: string; images?: boolean; unseeing?: { why: string; tried?: boolean } };
const url = (name: string, mime: string): string => `data:${mime};base64,${bytesOf(name).toString('base64')}`;
const PNG = url('picture.png', 'image/png');
const JPG = url('photo.jpg', 'image/jpeg');
const SAID = 'image input is not supported - hint: if this is unexpected, you may need to provide the mmproj';
const WHY = `its server refused one: “${SAID}”`;

describe('a picture in an open session', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  let root: string;
  const asked: Array<{ model: string; images: string[] }> = [];
  before(async () => {
    kit = await desktopAgentKit('k-int-sight', [{ id: 'old', ctx: 65_536 }, { id: 'new', ctx: 65_536, images: true }, { id: 'local', ctx: 65_536, images: 'mmproj' }, { id: 'one', ctx: 65_536, images: 1 }, { id: 'small', ctx: 32_768, images: 'mmproj' }]);
    // the script speaks to the agent; the models' test is answered as a good model does
    for (const m of kit.models) {
      const script = m.handler!;
      m.handler = (r) => (r.messages[0]?.content === 'You are the test agent.' || r.images.at(-1) === TEST_PICTURE ? script(r) : undefined);
    }
    svc = kit.service();
    root = kit.project({ 'a.txt': 'a\n' });
  });
  after(async () => kit?.close());
  beforeEach(() => { kit.script = seen(() => say('Tamam.')); });
  /** what each model was asked, and with which pictures */
  const seen = (answer: (step: number) => MockReply): DesktopAgentKit['script'] => ({ req, step }) => {
    asked.push({ model: req.model, images: req.images });
    return answer(step);
  };

  const mark = async (name: string): Promise<string> => ((await svc.call('files.add', { name, path: file(name) })) as { mark: string }).mark;
  const models = async (...names: string[]): Promise<void> => {
    await svc.call('settings.save', { access: { models: names, aliases: {} } });
    await svc.call('test.models', { kind: 'quick' });
  };
  const start = async (text: string): Promise<Session> => {
    asked.length = 0;
    return kit.ended(svc, ((await svc.call('sessions.start', { project: root, text })) as { id: string }).id);
  };
  const send = async (s: Session, text: string): Promise<Session> => {
    asked.length = 0;
    await svc.call('sessions.send', { id: s.id, text });
    return kit.ended(svc, s.id);
  };
  const last = (s: Session) => s.turns.at(-1)!;
  const lines = (s: Session): string[] => last(s).log.stages.flatMap((x) => x.lines).filter((l) => l.k === 'warn').map((l) => l.what);
  const shown = async (name: string): Promise<Shown> => ((await svc.call('models.list')) as { models: Shown[] }).models.find((m) => m.name === name)!;
  const row = (key: string): Row => (JSON.parse(readFileSync(join(kit.home, 'checks.json'), 'utf8')) as { models: { rows: Row[] } }).models.rows.find((r) => r.key === key)!;

  it('the model that sees none is replaced in Settings by one that sees: the next message of the same session goes to it, with its pictures', async () => {
    await models('old');
    let s = await start(`Bu ne?\n\n${await mark('picture.png')}`);
    assert.deepEqual(asked, [{ model: 'old', images: [] }]);
    assert.deepEqual(last(s).unseen, { model: 'old', n: 1, of: 1, why: 'it did not read the number in the test\'s picture – it answered “mock(old) reply”', blind: true });
    await models('new');
    s = await send(s, `Ya bu?\n\n${await mark('photo.jpg')}`);
    assert.deepEqual(asked, [{ model: 'new', images: [PNG, JPG] }], 'the one sent before, too');
    assert.deepEqual([last(s).model, last(s).unseen, lines(s)], ['new', undefined, []]);
  });

  it('its server refuses pictures: said under the message and in the log, once, and why; it is started anew with what the model needs: the next message of the session is seen, without a test', async () => {
    await models('local');
    assert.deepEqual(row('local@e').blind, { why: 'refused', said: SAID });
    assert.deepEqual([(await shown('local')).images, (await shown('local')).unseeing], [false, { why: WHY, tried: true }]);
    const table = (await svc.call('models.rows')) as { rows: Shown[] };
    assert.deepEqual([table.rows[0].images, table.rows[0].unseeing], [false, { why: WHY, tried: true }]);
    const { models: side } = (await svc.call('status.get')) as { models: Shown[] };
    assert.deepEqual([side[0].images, side[0].unseeing], [false, { why: WHY, tried: true }]);

    asked.length = 0;
    kit.script = seen((step) => (step === 0 ? runCmd(nodeCmd('1')) : say('Tamam.')));
    const { id } = (await svc.call('sessions.start', { project: root, text: `Bu ne?\n\n${await mark('picture.png')} ${await mark('photo.jpg')}` })) as { id: string };
    const open = await until(async () => { const x = await kit.session(svc, id); return x.ask ? x : undefined; }, 20_000, 'the question');
    assert.deepEqual(last(open).unseen, { model: 'local', n: 2, of: 2, why: WHY, blind: true }, 'while it works, too');
    await svc.call('sessions.reply', { id, answers: ['Allow'] });
    let s = await kit.ended(svc, id);
    assert.deepEqual(asked.map((a) => a.images), [[], []]);
    assert.deepEqual(last(s).unseen, { model: 'local', n: 2, of: 2, why: WHY, blind: true });
    assert.deepEqual(lines(s), [`local does not see pictures (${WHY}): it is told that they are there, not what is on them`]);

    kit.script = seen(() => say('Tamam.'));
    s = await send(s, 'Yalnız yazı.');
    assert.deepEqual([asked.at(-1)!.images, last(s).unseen], [[], undefined], 'under the message that has them');
    kit.models.find((m) => m.id === 'local')!.images = true;
    s = await send(s, 'Şimdi bak.');
    assert.deepEqual(asked, [{ model: 'local', images: [PNG, JPG] }]);
    assert.deepEqual([last(s).unseen, lines(s)], [undefined, []]);
    assert.deepEqual([row('local@e').images, row('local@e').blind], [true, undefined], 'kept for the next start of the app');
    assert.deepEqual([(await shown('local')).images, (await shown('local')).unseeing], [true, undefined]);
  });

  it('the test found that it sees, and then its server was started without what it needs: the other one that sees goes on; when it is as before, the same pictures reach it in the same session', async () => {
    const local = kit.models.find((m) => m.id === 'local')!;
    local.images = true;
    await models('local', 'new');
    assert.equal(row('local@e').images, true);
    local.images = 'mmproj';
    let s = await start(`Bu ne?\n\n${await mark('picture.png')}`);
    assert.deepEqual([asked, last(s).model, last(s).unseen], [[{ model: 'new', images: [PNG] }], 'new', undefined]);
    assert.deepEqual([row('local@e').images, row('local@e').blind], [false, { why: 'refused', said: SAID }]);

    local.images = true;
    await models('local');
    local.images = 'mmproj';
    s = await start(`Bu ne?\n\n${await mark('picture.png')}`);
    assert.deepEqual([asked, last(s).unseen], [[{ model: 'local', images: [] }], { model: 'local', n: 1, of: 1, why: WHY, blind: true }]);
    local.images = true;
    s = await send(s, 'Şimdi?');
    assert.deepEqual([asked, last(s).unseen], [[{ model: 'local', images: [PNG] }], undefined]);
  });

  it('a small window: pictures its server does not take shorten nothing, message after message; of many in one message none is said to be seen', async () => {
    await models('small');
    let s = await start(`${'kelime '.repeat(4_000)}\n\n${await mark('picture.png')} ${await mark('photo.jpg')}`);
    for (let i = 0; i < 6; i++) {
      s = await send(s, `Ya bu?\n\n${await mark('picture.png')} ${await mark('photo.jpg')}`);
      assert.deepEqual([s.status, asked], ['done', [{ model: 'small', images: [] }]], `message ${i + 2}: ${JSON.stringify(last(s)).slice(0, 1500)}`);
    }
    const six = (await Promise.all(Array.from({ length: 6 }, () => mark('picture.png')))).join(' ');
    s = await start(`Karşılaştır\n\n${six}`);
    assert.deepEqual([last(s).unseen?.n, last(s).unseen?.of], [6, 6]);
  });

  /** a turn on the model `old`, which sees none: it waits for the person's answer, `change` is done, and it goes on */
  const during = async (change: () => Promise<unknown>): Promise<Session> => {
    kit.script = seen((step) => (step === 0 ? runCmd(nodeCmd('1')) : say('Tamam.')));
    asked.length = 0;
    const { id } = (await svc.call('sessions.start', { project: root, text: `Bu ne?\n\n${await mark('picture.png')}` })) as { id: string };
    await until(async () => (await kit.session(svc, id)).ask, 20_000, 'the question');
    assert.deepEqual(asked, [{ model: 'old', images: [] }]);
    asked.length = 0;
    await change();
    await svc.call('sessions.reply', { id, answers: ['Allow'] });
    return kit.ended(svc, id);
  };

  it('a turn that waits for the person while the models are changed or tested: its next request goes to the model as it is now', async () => {
    const access = { baseUrl: kit.mock.url, apiKey: '', models: ['new'], helper: { baseUrl: '', models: [] }, jira: { url: '', token: '', username: '', mention: '' }, gitlab: { url: '', token: '' } };
    for (const [what, change] of [['the models', () => svc.call('settings.save', { access: { models: ['new'], aliases: {} } })], ['every part', () => svc.call('settings.save', { access })]] as const) {
      await models('old');
      const s = await during(change);
      assert.deepEqual([asked, last(s).unseen], [[{ model: 'new', images: [PNG] }], undefined], what);
    }
    await models('old');
    const old = kit.models.find((m) => m.id === 'old')!;
    old.images = true;
    try {
      const s = await during(() => svc.call('test.models', { kind: 'quick' }));
      assert.deepEqual([asked, last(s).unseen], [[{ model: 'old', images: [PNG] }], undefined], 'the end of a test');
    } finally {
      delete old.images;
    }
  });

  it('its server, started anew, takes the picture while something is saved in Settings: the rest of the turn has it, too', async () => {
    const local = kit.models.find((m) => m.id === 'local')!;
    local.images = 'mmproj';
    await models('local');
    local.images = true;
    let answer!: () => void;
    const held = new Promise<void>((resolve) => { answer = resolve; });
    kit.script = seen((step) => (step === 0 ? { ...runCmd(nodeCmd('1')), after: held } as MockReply : say('Tamam.')));
    asked.length = 0;
    const { id } = (await svc.call('sessions.start', { project: root, text: `Bu ne?\n\n${await mark('picture.png')}` })) as { id: string };
    await until(() => asked.length > 0, 20_000, 'the request');
    await svc.call('settings.save', { access: { models: ['local'], aliases: { local: 'yerel' } } });
    answer();
    await until(async () => (await kit.session(svc, id)).ask, 20_000, 'the question');
    await svc.call('sessions.reply', { id, answers: ['Allow'] });
    const s = await kit.ended(svc, id);
    assert.deepEqual([asked.map((x) => x.images), last(s).unseen, lines(s)], [[[PNG], [PNG]], undefined, []]);
  });

  it('a picture its server cannot read, and then one the agent opens that it can: the one of the message is still said', async () => {
    await models('new');
    const m = kit.models.find((x) => x.id === 'new')!;
    const was = m.handler!;
    m.handler = (r) => (r.images.includes(PNG) ? { status: 400, error: 'cannot identify image file' } : was(r));
    try {
      const other = kit.project({}, { git: false });
      copyFileSync(file('photo.jpg'), join(other, 'photo.jpg'));
      kit.script = seen((step) => (step === 0 ? { toolCall: { name: 'read_file', args: { path: 'photo.jpg' } } } : say('Tamam.')));
      asked.length = 0;
      const { id } = (await svc.call('sessions.start', { project: other, text: `Bu ne?\n\n${await mark('picture.png')}` })) as { id: string };
      const s = await kit.ended(svc, id);
      assert.deepEqual(asked.map((a) => a.images), [[], [JPG]]);
      assert.deepEqual(last(s).unseen, { model: 'new', n: 1, of: 1, why: 'its server did not take it: “cannot identify image file”' });
      assert.deepEqual(lines(s), ['new did not get one of the pictures (its server did not take it: “cannot identify image file”)']);
    } finally {
      m.handler = was;
    }
  });

  it('a server that takes one picture: how many of the message it did not get; not one it got before the agent opened another', async () => {
    await models('one');
    kit.script = seen(() => say('Tamam.'));
    let s = await start(`Karşılaştır\n\n${await mark('picture.png')} ${await mark('photo.jpg')}`);
    assert.deepEqual(asked, [{ model: 'one', images: [JPG] }]);
    assert.deepEqual(last(s).unseen, { model: 'one', n: 1, of: 2, why: 'its server takes 1 in one request' });
    assert.deepEqual(lines(s), ['one did not get one of the pictures (its server takes 1 in one request)']);
    const other = kit.project({}, { git: false });
    copyFileSync(file('photo.jpg'), join(other, 'photo.jpg'));
    kit.script = seen((step) => (step === 0 ? { toolCall: { name: 'read_file', args: { path: 'photo.jpg' } } } : say('Tamam.')));
    asked.length = 0;
    const { id } = (await svc.call('sessions.start', { project: other, text: `Bu ne?\n\n${await mark('picture.png')}` })) as { id: string };
    s = await kit.ended(svc, id);
    assert.deepEqual(asked.map((a) => a.images), [[PNG], [JPG]]);
    assert.equal(last(s).unseen, undefined);
  });

  it('the settings say that it sees none: said so, and no picture is tried', async () => {
    const cfg = join(kit.home, 'config.json');
    const was = readFileSync(cfg, 'utf8');
    try {
      await models('new');
      writeFileSync(cfg, JSON.stringify({ ...JSON.parse(readFileSync(cfg, 'utf8')) as object, models: { 'new@e': { images: false } } }));
      kit.script = seen(() => say('Tamam.'));
      const s = await start(`Bu ne?\n\n${await mark('picture.png')}`);
      assert.deepEqual(asked, [{ model: 'new', images: [] }]);
      assert.deepEqual(last(s).unseen, { model: 'new', n: 1, of: 1, blind: true });
      assert.deepEqual((await shown('new')).unseeing, { why: 'the settings say so (images)' });
    } finally {
      writeFileSync(cfg, was);
    }
  });
});
