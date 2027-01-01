import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { cliRun } from '../../src/agents/cli.js';
import { agentHomeFor } from '../../src/agents/host.js';
import { createApp } from '../../src/app.js';
import type { DesktopService } from '../../src/desktop/service.js';
import { file } from '../attachment-files.js';
import { desktopAgentKit, say, told, type DesktopAgentKit } from '../desktop-agent.js';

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
  });
});
