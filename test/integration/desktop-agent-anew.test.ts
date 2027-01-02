import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { cliRun } from '../../src/agents/cli.js';
import { agentHomeFor } from '../../src/agents/host.js';
import { createApp } from '../../src/app.js';
import { wordsOf } from '../../src/attachments/store.js';
import type { DesktopService } from '../../src/desktop/service.js';
import { file } from '../attachment-files.js';
import { desktopAgentKit, say, told, until, write, type DesktopAgentKit } from '../desktop-agent.js';

/**
 * "/clear" (or /reset, /new) in a session with Qwen Code: the agent forgets what was said and keeps what follows under
 * an id it tells nobody. Kurultay went on with the old one: once the agent's process had ended, the conversation from
 * before the command was back and the one after it was lost – and deleting the session left its files behind.
 */
describe('a message that begins the agent\'s conversation anew', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  /** what the model got last, from the person's side */
  let heard: string[] = [];
  before(async () => {
    kit = await desktopAgentKit('k-int-anew', [{ id: 'm1', ctx: 65_536, images: true }]);
    svc = kit.service();
    kit.script = ({ req, user }) => { heard = req.messages.filter((m) => m.role === 'user').map((m) => String(m.content)); return say(`heard: ${user.split('\n').at(-1)}`); };
  });
  after(async () => kit?.close());
  const send = async (id: string, text: string) => { await svc.call('sessions.send', { id, text }); return kit.ended(svc, id); };
  const again = async () => { await svc.dispose(); svc = kit.service(); };
  const start = async (project: string, text: string, agent = 'qwen') => ((await svc.call('sessions.start', { project, text, agent })) as { id: string }).id;
  const kept = (project: string): string => { const d = join(agentHomeFor(project, 'qwen'), 'test-agent', 'sessions'); return existsSync(d) ? readdirSync(d).map((f) => readFileSync(join(d, f), 'utf8')).join('\n') : ''; };

  it('what was said before is gone and what is said after stays – in the same process, after a restart, with the other agent', async () => {
    for (const command of ['/clear', '/new let us begin again']) {
      const project = kit.project({ 'a.txt': 'a\n' });
      const id = await start(project, 'The word is ANANAS');
      await kit.ended(svc, id);
      heard = [];
      const cleared = (await send(id, command)).turns[1];
      assert.deepEqual([cleared.result?.status, cleared.answer, heard], ['answered', 'Context cleared. Previous messages are no longer in context.', []], 'the command stands alone: no model is asked');
      assert.ok(cleared.log.stages.flatMap((s) => s.lines).some((l) => l.what === 'the conversation starts anew: the agent is told nothing of what was said until here'));
      // the new conversation is told the rules, as any first one, and nothing of what was before
      await send(id, 'The word is KIRAZ');
      assert.deepEqual(heard, [`${told(project)}The word is KIRAZ`]);
      await send(id, 'Which word is it?');
      assert.deepEqual(heard, [`${told(project)}The word is KIRAZ`, 'Which word is it?']);
      // the agent is started again: the conversation after the command is the one that goes on
      await again();
      const s = await send(id, 'And now?');
      assert.deepEqual(heard, [`${told(project)}The word is KIRAZ`, 'Which word is it?', 'And now?']);
      assert.equal(s.turns.length, 5, 'the person still sees all of it');
      // the other agent is told what was said, from the command on
      await svc.call('sessions.setAgent', { id, agent: 'opencode' });
      await send(id, 'Go on');
      assert.ok(heard.length === 1 && heard[0].includes('KIRAZ') && !heard[0].includes('ANANAS') && !heard[0].includes(command), heard.join('\n---\n'));
    }
  });

  it('as the first message, and twice: nothing but the command goes to the agent', async () => {
    const project = kit.project({ 'a.txt': 'a\n' });
    const id = await start(project, '/reset');
    assert.equal((await kit.ended(svc, id)).turns[0].answer, 'Context cleared. Previous messages are no longer in context.');
    await send(id, '/clear');
    heard = [];
    await send(id, 'Hello');
    assert.deepEqual(heard, [`${told(project)}Hello`]);
    // a path or a word that only begins like one is a message
    for (const text of ['/newsletter is broken', '/clear/all returns 500', 'say /clear']) {
      await send(id, text);
      assert.equal(heard.at(-1), text);
    }
    assert.equal(heard.length, 4, 'the conversation went on');
  });

  it('its files: those from before are not given again, and all go with the session', async () => {
    const project = kit.project({ 'a.txt': 'a\n' });
    const add = async (name: string, text?: string) => (await svc.call('files.add', text === undefined ? { name, path: file(name) } : { name, data: Buffer.from(text) })) as { mark: string };
    const [before, pic, later] = [await add('before.txt', 'SECRET-BEFORE'), await add('picture.png'), await add('later.txt', 'SECRET-LATER')];
    const id = await start(project, `look ${before.mark} ${pic.mark}`);
    await kit.ended(svc, id);
    assert.ok(kept(project).includes('SECRET-BEFORE'));
    await send(id, '/clear');
    await send(id, `look ${later.mark}`);
    assert.ok(heard.length === 1 && heard[0].includes('SECRET-LATER') && !heard[0].includes('picture.png'), heard.join('\n---\n'));
    for (let i = 0; i < 100 && kept(project).includes('SECRET-BEFORE'); i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(!kept(project).includes('SECRET-BEFORE'), 'the conversation that is over is gone from the agent\'s records');
    await again();
    await send(id, 'and now?');
    assert.ok(!heard.join('\n').includes('picture.png'), 'after a restart, too');
    await svc.call('sessions.remove', { id });
    for (let i = 0; i < 100 && kept(project).includes('SECRET-LATER'); i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(!kept(project).includes('SECRET-LATER'), 'and so is the one after it, with the session');
  });

  it('written while the agent works, with other messages before and behind it: a turn of its own, and nothing of the others is lost', async () => {
    const project = kit.project({ 'a.txt': 'a\n' });
    const go = join(project, 'go');
    const script = kit.script;
    kit.script = (o) => (o.user.includes('Begin') && !o.step ? { toolCall: { name: 'read_file', args: { path: 'a.txt', until: go } } } : script(o));
    try {
      for (const [written, turns] of [
        [['/clear', 'Now do Y'], ['/clear', 'Now do Y']],
        [['Now do Y', '/clear'], ['Now do Y', '/clear']],
        [['One', 'Two', '/new', '/clear', 'Three', 'Four'], ['One\n\nTwo', '/new', '/clear', 'Three\n\nFour']],
      ]) {
        rmSync(go, { force: true });
        const id = await start(project, 'Begin: the word is ANANAS');
        await until(async () => (await kit.session(svc, id)).turns[0].log.stages.flatMap((s) => s.lines).some((l) => l.what.includes('a.txt')), 30_000, 'the step');
        for (const text of written) await svc.call('sessions.send', { id, text });
        writeFileSync(go, '');
        const s = await until(async () => { const x = await kit.session(svc, id); return !x.running && x.turns.length > turns.length ? x : undefined; }, 60_000, 'the last turn');
        assert.deepEqual(s.turns.slice(1).map((t) => t.text), turns);
        assert.deepEqual(s.turns.slice(1).map((t) => !!t.anew), turns.map((t) => t.startsWith('/')));
        await send(id, 'And now?');
        const after = turns.slice(turns.findLastIndex((t) => t.startsWith('/')) + 1);
        assert.deepEqual(heard, [`${told(project)}${after[0] ?? 'And now?'}`, ...(after.length ? ['And now?'] : [])], written.join(' | '));
      }
      // stopped: all that waited is in the box again, as it was written
      rmSync(go, { force: true });
      const id = await start(project, 'Begin');
      await until(async () => (await kit.session(svc, id)).turns[0].log.stages.flatMap((s) => s.lines).some((l) => l.what.includes('a.txt')), 30_000, 'the step');
      for (const text of ['One', '/clear', 'Two']) await svc.call('sessions.send', { id, text });
      await svc.call('sessions.stop', { id });
      // (… and what is written after Stop makes its own turns, too)
      for (const text of ['/clear', 'Three']) await svc.call('sessions.send', { id, text });
      const s = await until(async () => { const x = await kit.session(svc, id); return !x.running && x.turns.length === 3 ? x : undefined; }, 60_000, 'the turns after Stop');
      assert.deepEqual([s.turns.map((t) => t.text), ((await svc.call('sessions.takeUnsent', { id })) as { text: string }).text], [['Begin', '/clear', 'Three'], 'One\n\n/clear\n\nTwo']);
      assert.ok(!('wrote' in s), 'what the box was made of is Kurultay\'s own');
      // … and sent from there again: three turns, as it was meant – also when the app was closed meanwhile
      const sent = async (text: string, n: number) => {
        const { turns: { length } } = await kit.session(svc, id);
        await svc.call('sessions.send', { id, text });
        const all = await until(async () => { const x = await kit.session(svc, id); return !x.running && x.turns.length >= length + n ? x : undefined; }, 60_000, 'the turns of the text');
        return all.turns.slice(length).map((t) => [t.text, !!t.anew]);
      };
      await again();
      assert.equal(((await svc.call('sessions.takeUnsent', { id })) as { text: string }).text, 'One\n\n/clear\n\nTwo');
      assert.deepEqual(await sent('One\n\n/clear\n\nTwo\n\nand so on', 3), [['One', false], ['/clear', true], ['Two\n\nand so on', false]]);
      assert.deepEqual(heard, [`${told(project)}Two\n\nand so on`]);
      // (a text written as one, with such a line in it, is one message)
      assert.deepEqual(await sent('What does this do?\n\n/clear\n\nTell me', 1), [['What does this do?\n\n/clear\n\nTell me', false]]);
      assert.equal(heard.length, 2);
    } finally { kit.script = script; }
  });

  it('with what is to be done then below it, in one message: that is the next turn, with all of its words and its files', async () => {
    const project = kit.project({ 'a.txt': 'a\n' });
    const pic = (await svc.call('files.add', { name: 'picture.png', path: file('picture.png') })) as { mark: string };
    const id = await start(project, 'The word is ANANAS');
    await kit.ended(svc, id);
    for (const [text, command, rest] of [
      ['/clear\nNow do Y', '/clear', 'Now do Y'],
      ['/clear\n\nNow do Y\n\nand Z', '/clear', 'Now do Y\n\nand Z'],
      ['/new Build the login page\n\nIt has two fields.', '/new', 'Build the login page\n\nIt has two fields.'],
      [`/clear What is in it?\n\n${pic.mark}`, '/clear', `What is in it?\n\n${pic.mark}`],
    ]) {
      const { turns: { length } } = await kit.session(svc, id);
      await svc.call('sessions.send', { id, text });
      const s = await until(async () => { const x = await kit.session(svc, id); return !x.running && x.turns.length === length + 2 ? x : undefined; }, 60_000, 'the turn below the command');
      assert.deepEqual(s.turns.slice(length).map((t) => [t.text, !!t.anew]), [[command, true], [rest, false]]);
      const lines = s.turns[length].log.stages.flatMap((x) => x.lines).map((l) => l.what);
      assert.ok(lines.some((l) => l.startsWith('what stood below the command is the next turn: ')) && !lines.some((l) => l.startsWith('you wrote while')), lines.join('\n'));
      assert.equal(heard.length, 1, 'the conversation is a new one');
      assert.ok(heard[0].startsWith(told(project)) && heard[0].includes(rest.replace(pic.mark, '').trim()), heard[0]);
      if (rest.includes(pic.mark)) assert.match(heard[0], /picture\.png/);
    }
  });

  it('… also when more was written while it ran: that comes after it; and when it is stopped, all of it is in the box', async () => {
    const project = kit.project({ 'a.txt': 'a\n' });
    const go = join(project, 'go');
    const script = kit.script;
    kit.script = (o) => (o.user.includes('Begin') && !o.step ? { toolCall: { name: 'read_file', args: { path: 'a.txt', until: go } } } : script(o));
    try {
      const first = await start(project, 'Begin');
      await until(async () => (await kit.session(svc, first)).turns[0].log.stages.flatMap((s) => s.lines).some((l) => l.what.includes('a.txt')), 30_000, 'the step');
      // (it waits for the folder, so what is written meanwhile waits behind it)
      const id = await start(project, '/clear\n\nNow do Y');
      for (const text of ['and Z', '/new', 'Two']) await svc.call('sessions.send', { id, text });
      writeFileSync(go, '');
      const s = await until(async () => { const x = await kit.session(svc, id); return !x.running && x.turns.length === 4 ? x : undefined; }, 60_000, 'its turns');
      assert.deepEqual(s.turns.map((t) => [t.text, !!t.anew]), [['/clear', true], ['Now do Y\n\nand Z', false], ['/new', true], ['Two', false]]);
    } finally { kit.script = script; }
  });

  it('what was written and stopped, sent from the box: the messages it was, with their files and every word', async () => {
    const project = kit.project({ 'a.txt': 'a\n' });
    const { mark } = (await svc.call('files.add', { name: 'picture.png', path: file('picture.png') })) as { mark: string };
    const go = join(project, 'go');
    const script = kit.script;
    kit.script = (o) => (o.user.includes('Begin') && !o.step ? { toolCall: { name: 'read_file', args: { path: 'a.txt', until: go } } } : script(o));
    const about = 'Add these commands to the help page:\n\n/clear\n\n/export\n\nEach with one line.';
    try {
      for (const [written, turns] of [
        [[about], [about]],
        [[`What is in it?\n\n${mark}`, '/clear', 'Now do Y'], [`What is in it?\n\n${mark}`, '/clear', 'Now do Y']],
        [['/new Build the login page\n\nIt has two fields.'], ['/new', 'Build the login page\n\nIt has two fields.']],
        [['One', `/clear\nNow do Y\n\n${mark}`], ['One', '/clear', `Now do Y\n\n${mark}`]],
      ]) for (const closed of [false, true]) {
        rmSync(go, { force: true });
        const id = await start(project, 'Begin');
        await until(async () => (await kit.session(svc, id)).turns[0].log.stages.flatMap((s) => s.lines).some((l) => l.what.includes('a.txt')), 30_000, 'the step');
        for (const text of written) await svc.call('sessions.send', { id, text });
        if (closed) await again(); else await svc.call('sessions.stop', { id });
        await kit.ended(svc, id);
        const { text } = (await svc.call('sessions.takeUnsent', { id })) as { text: string };
        assert.equal(text, written.join('\n\n'));
        // (the window keeps all files below all words)
        const box = [wordsOf(text), ...(text.includes(mark) ? [mark] : [])].join('\n\n');
        await svc.call('sessions.box', { id, text: box });
        await svc.call('sessions.send', { id, text: box });
        const s = await until(async () => { const x = await kit.session(svc, id); return !x.running && x.turns.length > turns.length ? x : undefined; }, 60_000, 'the turns of the box');
        assert.deepEqual(s.turns.slice(1).map((t) => t.text), turns, String(closed));
        assert.deepEqual(s.turns.slice(1).map((t) => !!t.anew), turns.map((t) => /^\/(clear|new)$/.test(t)));
      }
    } finally { kit.script = script; }
  });

  it('… also when they have more files together than one message may have: each is counted for itself', async () => {
    const project = kit.project({ 'a.txt': 'a\n' });
    const marks: string[] = [];
    for (let i = 0; i < 12; i++) marks.push(((await svc.call('files.add', { name: `n${i}.txt`, data: Buffer.from(`file ${i}\n`) })) as { mark: string }).mark);
    const go = join(project, 'go');
    const script = kit.script;
    kit.script = (o) => (o.user.includes('Begin') && !o.step ? { toolCall: { name: 'read_file', args: { path: 'a.txt', until: go } } } : script(o));
    const written = [`These six\n\n${marks.slice(0, 6).join(' ')}`, '/clear', `And these\n\n${marks.slice(6).join(' ')}`];
    try {
      const id = await start(project, 'Begin');
      await until(async () => (await kit.session(svc, id)).turns[0].log.stages.flatMap((s) => s.lines).some((l) => l.what.includes('a.txt')), 30_000, 'the step');
      for (const text of written) await svc.call('sessions.send', { id, text });
      await svc.call('sessions.stop', { id });
      await kit.ended(svc, id);
      const { text } = (await svc.call('sessions.takeUnsent', { id })) as { text: string };
      const box = `${wordsOf(text)}\n\n${marks.join(' ')}`;
      await assert.rejects(svc.call('sessions.send', { id, text: box.replace('/clear', '') }), /12 files are attached, and a message takes 10 at most – remove 2$/, 'in one message they are too many');
      await svc.call('sessions.send', { id, text: box });
      const s = await until(async () => { const x = await kit.session(svc, id); return !x.running && x.turns.length === 4 ? x : undefined; }, 60_000, 'the turns of the box');
      assert.deepEqual(s.turns.slice(1).map((t) => t.text), written);
    } finally { kit.script = script; }
  });

  it('one the agent refuses – a command still runs in the background – ends nothing, and what was to be told is told with the next message', async () => {
    const project = kit.project({ 'a.txt': 'a\n' });
    const script = kit.script;
    kit.script = (o) => (o.user.includes('change a.txt') && !o.step ? write('a.txt', 'b\n') : o.user.includes('build it') && !o.step ? { toolCall: { name: 'background', args: {} } } : script(o));
    try {
      const id = await start(project, 'The word is ANANAS. change a.txt');
      await kit.ended(svc, id);
      await send(id, 'build it');
      await svc.call('sessions.discard', { id, mode: 'all' });
      await svc.call('skills.save', { target: project, name: 'kod-stili', body: '---\nname: kod-stili\ndescription: style\n---\nSTYLE\n', enabled: true, always: false, keywords: [] });
      const refused = (await send(id, '/clear')).turns[2];
      assert.deepEqual([refused.result?.status, !!refused.anew], ['failed', false]);
      assert.match(refused.result?.error ?? '', /background tasks/);
      await send(id, 'Go on');
      assert.ok(heard.length > 1 && heard[0].includes('ANANAS'), 'the conversation goes on');
      assert.match(heard.at(-1)!, /The instructions changed since the start of this conversation[\s\S]*kod-stili[\s\S]*DISCARDED the changes of message 1/);
      // ended: what was to be told of the conversation before is nothing the new one knows of
      await send(id, 'change a.txt');
      await svc.call('sessions.discard', { id, mode: 'all' });
      assert.equal((await send(id, '/clear')).turns.at(-1)!.anew, true);
      await send(id, 'Hello');
      assert.equal(heard.length, 1);
      assert.doesNotMatch(heard[0], /DISCARDED/);
      assert.ok(heard[0].startsWith('[Kurultay]') && heard[0].endsWith('Hello'), 'the rules again');
    } finally { kit.script = script; }
  });

  it('… and what stood below the refused one is told with the message that waited behind it, once', async () => {
    const script = kit.script;
    kit.script = (o) => (o.user.includes('build it') && !o.step ? { toolCall: { name: 'background', args: {} } } : script(o));
    try {
      const id = await start(kit.project({ 'a.txt': 'a\n' }), 'build it');
      await kit.ended(svc, id);
      for (const text of ['/clear\n\nBuild the login page', 'It has two fields.']) await svc.call('sessions.send', { id, text });
      const { turns } = (await until(async () => { const x = await kit.session(svc, id); return !x.running && x.turns.length === 3 ? x : undefined; }, 30_000, 'both'))!;
      assert.deepEqual(turns.slice(1).map((t) => [t.text, t.result?.status]), [['/clear\n\nBuild the login page', 'failed'], ['It has two fields.', 'answered']]);
      assert.match(heard.at(-1)!, /before it reached you[\s\S]*Build the login page[\s\S]*It has two fields\.$/);
      await send(id, 'And now?');
      assert.equal(heard.at(-1), 'And now?');
      // (the command alone is nothing to tell)
      await send(id, 'build it');
      assert.equal((await send(id, '/clear')).turns.at(-1)!.result?.status, 'failed');
      await send(id, 'Go on');
      assert.equal(heard.at(-1), 'Go on');
    } finally { kit.script = script; }
  });

  it('beside a message the agent is only to weigh: that one still only reads', async () => {
    const script = kit.script;
    const project = kit.project({ 'a.txt': 'a\n' });
    const go = join(project, 'go');
    kit.script = (o) => (o.step ? script(o) : o.user.includes('Begin') ? { toolCall: { name: 'read_file', args: { path: 'a.txt', until: go } } } : o.user.includes('FINDING') ? write('a.txt', 'changed\n') : script(o));
    const weigh = (id: string, text: string) => { const inner = svc as unknown as { sessions: Map<string, object>; weigh(s: object, text: string): string }; inner.weigh(inner.sessions.get(id)!, text); };
    try {
      for (const [written, turns, changed] of [
        [['/clear', '*FINDING'], [['/clear', false], ['FINDING', true]], false],
        [['*FINDING', '/clear'], [['FINDING', true], ['/clear', false]], false],
        [['*FINDING', '*and this'], [['FINDING\n\nand this', true]], false],
        // (with a message of the person's the turn is one like any other)
        [['*FINDING', 'do it'], [['FINDING\n\ndo it', false]], true],
      ] as const) {
        for (const stop of [false, true]) {
          rmSync(go, { force: true });
          writeFileSync(join(project, 'a.txt'), 'a\n');
          const id = await start(project, 'Begin');
          await until(async () => (await kit.session(svc, id)).turns[0].log.stages.flatMap((s) => s.lines).some((l) => l.what.includes('a.txt')), 30_000, 'the step');
          if (stop) await svc.call('sessions.stop', { id });
          for (const text of written) if (text.startsWith('*')) weigh(id, text.slice(1)); else await svc.call('sessions.send', { id, text });
          writeFileSync(go, '');
          const s = await until(async () => { const x = await kit.session(svc, id); return !x.running && x.turns.length > turns.length ? x : undefined; }, 60_000, 'the last turn');
          assert.deepEqual(s.turns.slice(1).map((t) => [t.text, !!(t as { weigh?: boolean }).weigh]), turns, String(stop));
          assert.equal(readFileSync(join(project, 'a.txt'), 'utf8'), changed ? 'changed\n' : 'a\n', written.join(' | '));
        }
      }
    } finally { kit.script = script; }
  });

  it('stopped before the agent is there: it is no message the agent is told of later', async () => {
    const script = kit.script;
    const project = kit.project({ 'a.txt': 'a\n' });
    const go = join(project, 'go');
    kit.script = (o) => (o.user.includes('Begin') && !o.step ? { toolCall: { name: 'read_file', args: { path: 'a.txt', until: go } } } : script(o));
    try {
      const first = await start(project, 'Begin');
      await until(async () => (await kit.session(svc, first)).turns[0].log.stages.flatMap((s) => s.lines).some((l) => l.what.includes('a.txt')), 30_000, 'the step');
      const ids: string[] = [];
      for (const text of ['/clear', 'a message']) {
        const id = await start(project, text);
        await until(async () => (await kit.session(svc, id)).turns[0].log.stages.flatMap((s) => s.lines).some((l) => /another session works in this folder/.test(l.what)), 30_000, 'it waits for the folder');
        await svc.call('sessions.stop', { id });
        await kit.ended(svc, id);
        ids.push(id);
      }
      writeFileSync(go, '');
      await kit.ended(svc, first);
      await send(ids[0], 'Hello');
      assert.deepEqual(heard, [`${told(project)}Hello`]);
      await send(ids[1], 'Hello');
      assert.match(heard[0], /had written this and stopped it[\s\S]*a message[\s\S]*Hello$/, '(any other one is)');
    } finally { kit.script = script; }
  });

  it('a command of the project with such a name is one: the model works at it, and the conversation goes on', async () => {
    for (const name of ['new', 'clear']) {
      const project = kit.project({ 'a.txt': 'a\n', [`.qwen/commands/${name}.md`]: 'Scaffold this: {{args}}\n' });
      const id = await start(project, 'The word is ANANAS');
      await kit.ended(svc, id);
      assert.equal(!!(await send(id, `/${name} component Button`)).turns[1].anew, false);
      assert.match(heard.at(-1)!, new RegExp(`/${name} component Button$`));
      await send(id, 'make it blue');
      assert.equal(heard.length, 3);
      assert.ok(heard[0].includes('ANANAS'), heard.join('\n---\n'));
      // … with all that stands below it
      const long = `/${name} component Button\n\nIt has a label.`;
      const s = await send(id, long);
      assert.deepEqual([s.turns.length, s.turns.at(-1)!.text, heard.at(-1)], [4, long, long]);
      // … also as the first message, and after another agent: the conversation stays, and what stands before a first message
      // (the rules, what was said to the other agent) is told once
      const first = await start(project, `/${name} component Button`);
      await kit.ended(svc, first);
      await send(first, 'make it blue');
      await send(first, 'and now red');
      const mine = heard;
      const other = await start(project, 'The word is KIRAZ', 'opencode');
      await kit.ended(svc, other);
      await svc.call('sessions.setAgent', { id: other, agent: 'qwen' });
      await send(other, `/${name} component Button`);
      await send(other, 'make it blue');
      await send(other, 'and now red');
      for (const [all, words] of [[mine, 'Instructions for this project'], [heard, 'KIRAZ']] as const) {
        assert.deepEqual(all.map((m) => m.split('\n').at(-1)), [`/${name} component Button`, 'make it blue', 'and now red'], 'one conversation');
        assert.equal(all.join('\n').split(words).length, words === 'KIRAZ' ? 3 : 2, all.join('\n---\n'));
        assert.ok(all[0].includes(words), all.join('\n---\n'));
      }
      // (told once, too, when the agent changes again right after it)
      const third = await start(project, 'The word is KIRAZ', 'opencode');
      await kit.ended(svc, third);
      for (const [agent, text] of [['qwen', `/${name} component Button`], ['opencode', 'Go on']] as const) {
        await svc.call('sessions.setAgent', { id: third, agent });
        await send(third, text);
      }
      assert.deepEqual([heard.length, heard[0].split('Earlier in this session').length], [1, 2], heard[0]);
    }
  });

  it('such a command that is written or deleted while the agent runs: what it did counts, not the list it gave at the start', async () => {
    const project = kit.project({ 'a.txt': 'a\n' });
    const id = await start(project, 'The word is ANANAS');
    await kit.ended(svc, id);
    const own = (name: string) => join(project, '.qwen', 'commands', `${name}.md`);
    mkdirSync(dirname(own('clear')), { recursive: true });
    for (const [name, text] of [['clear', '/clear prod'], ['new', '/new component Button\n\nin blue'], ['clear', '/reset returns 500 in our app, why?']]) {
      writeFileSync(own(name), 'Do it: {{args}}\n');
      await svc.call('skills.save', { target: project, name: 'kod-stili', body: `---\nname: kod-stili\ndescription: style\n---\nSTYLE ${text.length}\n`, enabled: true, always: true, keywords: [] });
      const turn = (await send(id, text)).turns.at(-1)!;
      assert.deepEqual([!!turn.anew, turn.text, heard.at(-1)], [false, text, text]);
      // (nothing was told beside it: it is, with the next message, and once)
      await send(id, 'Go on');
      assert.ok(heard[0].includes('ANANAS'), heard.join('\n---\n'));
      assert.match(heard.at(-1)!, new RegExp(`The instructions changed since[\\s\\S]*STYLE ${text.length}[\\s\\S]*Go on$`));
      await send(id, 'And now?');
      assert.equal(heard.at(-1), 'And now?');
      rmSync(own(name));
    }
    // it is gone: "/clear" is the agent's own again, and the conversation after it is the one that goes on
    await again();
    writeFileSync(own('clear'), 'Do it\n');
    await send(id, 'Once more');
    rmSync(own('clear'));
    assert.equal((await send(id, '/clear')).turns.at(-1)!.anew, true);
    await send(id, 'The word is KIRAZ');
    assert.deepEqual([heard.length, heard[0].startsWith('[Kurultay]')], [1, true], heard.join('\n---\n'));
    await again();
    await send(id, 'Which word?');
    assert.deepEqual([heard.length, heard[0].includes('KIRAZ')], [2, true], heard.join('\n---\n'));
  });

  it('… also after a restart, with the pictures of before, and stopped before the agent had it: it is told of it', async () => {
    const script = kit.script;
    const project = kit.project({ 'a.txt': 'a\n', '.qwen/commands/clear.md': 'Clear the cache: {{args}}\n' });
    const pic = (await svc.call('files.add', { name: 'picture.png', path: file('picture.png') })) as { mark: string };
    const id = await start(project, `look ${pic.mark}`);
    await kit.ended(svc, id);
    await again();
    await send(id, '/clear the cache');
    assert.match(heard.at(-1)!, /given again because you do not have it any more[^\n]*picture\.png\]\n\n\/clear the cache\n/);
    const go = join(project, 'go');
    kit.script = (o) => (o.user.includes('Begin') && !o.step ? { toolCall: { name: 'read_file', args: { path: 'a.txt', until: go } } } : script(o));
    try {
      const first = await start(project, 'Begin');
      await until(async () => (await kit.session(svc, first)).turns[0].log.stages.flatMap((s) => s.lines).some((l) => l.what.includes('a.txt')), 30_000, 'the step');
      const second = await start(project, '/clear the cache');
      await until(async () => (await kit.session(svc, second)).turns[0].log.stages.flatMap((s) => s.lines).some((l) => /another session works in this folder/.test(l.what)), 30_000, 'it waits for the folder');
      await svc.call('sessions.stop', { id: second });
      await kit.ended(svc, second);
      writeFileSync(go, '');
      await kit.ended(svc, first);
      await send(second, 'go on with it');
      assert.match(heard[0], /had written this and stopped it[\s\S]*\/clear the cache[\s\S]*go on with it$/);
    } finally { kit.script = script; }
  });

  it('the command line: --continue after it finds no conversation to go on with', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    const app = await createApp({ root, config: join(kit.home, 'config.json'), requireModels: true });
    const run = (text: string, resume = true) => cliRun(app, text, { agent: 'qwen', permissions: 'auto', write: () => undefined, note: () => undefined, resume });
    await run('The word is ANANAS', false);
    await run('Which word?');
    assert.match(heard.join('\n---\n'), /ANANAS[\s\S]*\n---\nWhich word\?$/);
    const before = heard;
    assert.match((await run('/clear')).answer, /^Context cleared/);
    assert.equal(heard, before, 'no model was asked');
    await run('Which word?');
    assert.equal(heard.length, 1);
    assert.doesNotMatch(heard[0], /ANANAS/);
    // (with the next message below it: that one is answered, in a new conversation)
    assert.match((await run('/clear\nThe word is KIRAZ')).answer, /heard: The word is KIRAZ$/);
    assert.equal(heard.length, 1);
    await run('Which word?');
    assert.match(heard.join('\n---\n'), /KIRAZ[\s\S]*\n---\nWhich word\?$/);
  });
});
