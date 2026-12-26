import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { cliRun } from '../../src/agents/cli.js';
import { AgentHost } from '../../src/agents/host.js';
import { jiraAgentRun, jiraModel } from '../../src/agents/jira-run.js';
import { createApp } from '../../src/app.js';
import type { DesktopService } from '../../src/desktop/service.js';
import { desktopAgentKit, say, write, type DesktopAgentKit } from '../desktop-agent.js';

/**
 * A model that writes its tool call as text (seen with a 4-bit model: `[read{filePath: "…"}]` was its whole answer):
 * nothing was run, and the turn ended with ✓. It is asked once more; when it does so again, the turn failed and says why.
 */
describe('a tool call the model wrote as text', () => {
  const CALL = '[write_file{path: "new.txt", content: "x"}]';
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  before(async () => {
    kit = await desktopAgentKit('k-desktop-textcall');
    svc = kit.service();
  });
  after(async () => kit?.close());

  it('is asked for once more, and the turn goes on with the call itself', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    kit.script = ({ user, step }) => (step ? say('new.txt is there now.') : /^\[Kurultay\] That was the call of the tool write_file written as text/.test(user) ? write('new.txt', 'x\n') : say(CALL));
    const { id } = (await svc.call('sessions.start', { project: root, text: 'make new.txt' })) as { id: string };
    const s = await kit.ended(svc, id);
    assert.equal(s.status, 'done', JSON.stringify(s.turns[0].result));
    assert.equal(s.turns[0].answer, 'new.txt is there now.', 'the call written as text is no part of the answer');
    assert.deepEqual(s.turns[0].result?.files.map((f) => f.path), ['new.txt']);
    assert.ok(JSON.stringify(s.turns[0].log).includes('the model wrote its tool call as text (write_file, m1): nothing was run – it is asked once more'), JSON.stringify(s.turns[0].log));
  });

  it('written again: the turn failed and says so, and nothing of it was run', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    let asked = 0;
    kit.script = ({ req }) => {
      if (req.tools?.length) asked++;
      return say(CALL);
    };
    const { id } = (await svc.call('sessions.start', { project: root, text: 'make new.txt' })) as { id: string };
    const s = await kit.ended(svc, id);
    assert.equal(s.status, 'failed');
    assert.equal(s.turns[0].result?.status, 'failed');
    assert.equal(s.turns[0].result?.error, 'the model wrote its tool call as text (write_file, m1): nothing was run. Send the message again, or choose another model.');
    assert.equal(s.turns[0].answer, undefined, 'the text of the call is no answer');
    assert.ok(JSON.stringify(s.turns[0].log).includes('[write_file{path:'), 'the log shows what it wrote');
    assert.equal(asked, 2, 'asked once more, not without end');
    assert.ok(!existsSync(join(root, 'new.txt')), 'a call that was only read is never run');
    // the next message works as ever
    kit.script = () => say('here I am');
    await svc.call('sessions.send', { id, text: 'and now?' });
    const next = await kit.ended(svc, id);
    assert.equal(next.status, 'done', JSON.stringify(next.turns[1].result));
    assert.equal(next.turns[1].answer, 'here I am');
  });

  it('a Jira issue and the command line say the same: the work did not end', async () => {
    kit.script = () => say(CALL);
    const root = kit.project({ 'a.txt': 'a\n' });
    const app = await createApp({ root, config: join(kit.home, 'config.json'), requireModels: true });
    const host = new AgentHost({ router: () => app.router, bus: app.bus, clientVersion: 'test' });
    const error = /^the model wrote its tool call as text \(write_file, m1\): nothing was run\./;
    try {
      const r = await jiraAgentRun({ host, agent: 'opencode', root, task: 'make new.txt', label: 'jira', model: jiraModel(app.router, undefined)!, signal: new AbortController().signal, guidance: { text: '', readRoots: [] } as never });
      assert.equal(r.status, 'failed');
      assert.match((r as { error?: string }).error ?? '', error);
    } finally {
      await host.close().catch(() => undefined);
    }
    assert.match((await cliRun(app, 'make new.txt', { agent: 'opencode', permissions: 'auto', write: () => undefined, note: () => undefined })).stop, error);
    assert.ok(!existsSync(join(root, 'new.txt')));
  });
});
