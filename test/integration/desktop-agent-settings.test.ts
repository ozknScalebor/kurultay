import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { DesktopService } from '../../src/desktop/service.js';
import { desktopAgentKit, say, until, write, type DesktopAgentKit } from '../desktop-agent.js';
import { CLAMP_PROJECT } from '../helpers.js';

/**
 * Settings › Agents as the agent runs feel them: which agent works in a session, what it asks
 * before, the build commands it is told, and the user's own MCP servers it is given.
 */

const FAKE_MCP = fileURLToPath(new URL('../fake-mcp-server.js', import.meta.url));

describe('desktop: Settings › Agents', () => {
  let kit: DesktopAgentKit;
  before(async () => {
    kit = await desktopAgentKit('k-desktop-agent-settings');
  });
  after(async () => kit?.close());

  const settings = (v: Record<string, unknown>) => writeFileSync(join(kit.home, 'settings.json'), JSON.stringify(v));
  const ended = (svc: DesktopService, id: string) => until(async () => {
    const s = await kit.session(svc, id);
    return !s.running && s.turns.length ? s : undefined;
  }, 120_000, 'the end of the turn');

  it('the session agent and "Ask before": Goose for sessions, every edit asked', async () => {
    settings({ agents: { session: 'goose', permissions: 'ask-all' } });
    const svc = kit.service();
    const root = kit.project(CLAMP_PROJECT);
    kit.script = ({ step }) => [write('notes.txt', 'x\n'), say('Written.')][step];
    const { id } = (await svc.call('sessions.start', { project: root, text: 'Write a note' })) as { id: string };
    // the edit inside the project is asked under "Everything"
    const ask = await until(async () => (await kit.session(svc, id)).ask, 60_000, 'the question');
    assert.match(JSON.stringify(ask.questions[0]), /notes\.txt/);
    await svc.call('sessions.reply', { id, answers: ['Allow'] });
    const s = await ended(svc, id);
    assert.equal(s.agent?.id, 'goose');
    assert.ok(existsSync(join(root, 'notes.txt')));
  });

  it('a new agent session is told the build and test commands (the project\'s own win), and gets the user\'s MCP servers', async () => {
    const log = join(kit.home, 'mcp.log');
    settings({ verify: { build: 'make all', lint: 'make lint' }, mcp: { servers: { tracker: { command: process.execPath, args: [FAKE_MCP, log] }, off: { command: process.execPath, args: [FAKE_MCP], enabled: false } } } });
    const svc = kit.service();
    const root = kit.project({ ...CLAMP_PROJECT, 'kurultay.config.json': JSON.stringify({ verify: { test: 'node test.js' } }) });
    let tools: string[] = [];
    kit.script = ({ step, req }) => {
      if (step === 0) tools = ((req.tools as Array<{ function: { name: string } }> | undefined) ?? []).map((t) => t.function.name);
      return [{ toolCall: { name: 'tracker_review_comment', args: { file: 'README.md', line: 1, body: 'from the session' } } }, say('Recorded.')][step];
    };
    const { id } = (await svc.call('sessions.start', { project: root, text: 'Record it' })) as { id: string };
    // a tool of the user's server is asked like any other step (only Kurultay's own are not)
    const ask = await until(async () => (await kit.session(svc, id)).ask, 60_000, 'the question');
    assert.match(JSON.stringify(ask.questions[0]), /tracker_review_comment/);
    await svc.call('sessions.reply', { id, answers: ['Allow'] });
    await ended(svc, id);
    const first = String(kit.turns.at(-1)!.messages.findLast((m) => m.role === 'user')?.content ?? '');
    assert.match(first, /## Build and tests of this project\n.*\n- Build: `make all`\n- Tests: `node test\.js`\n- Lint: `make lint`/);
    assert.ok(tools.includes('tracker_review_comment'), `the user's server is given (${tools.join(', ')})`);
    assert.ok(!tools.some((t) => t.startsWith('off_')), 'a switched-off server is not');
    assert.deepEqual(JSON.parse(readFileSync(log, 'utf8').trim()), { name: 'review_comment', arguments: { file: 'README.md', line: 1, body: 'from the session' } });
  });
});
