import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { cliRun } from '../../src/agents/cli.js';
import { AgentHost } from '../../src/agents/host.js';
import { jiraAgentRun, jiraModel } from '../../src/agents/jira-run.js';
import { createApp } from '../../src/app.js';
import type { DesktopService } from '../../src/desktop/service.js';
import { desktopAgentKit, say, type DesktopAgentKit } from '../desktop-agent.js';

/**
 * A model that answers with nothing (a small one does, also after it only thought): the agent ends its turn as if all
 * were said, and the turn stood there as done – "No change (done)." for a question that got no answer.
 */
describe('a model that answers with nothing', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  before(async () => {
    kit = await desktopAgentKit('k-desktop-silent');
    // (as llama.cpp: what a model thinks comes beside its answer)
    kit.models[0].llamacpp = true;
    svc = kit.service();
  });
  after(async () => kit?.close());

  it('no word and no step: the turn failed and says so, not "done" – and says when there was only thinking', async () => {
    kit.script = () => say('');
    for (const [thinks, sent] of [[false, 'an empty answer'], [true, 'only its thinking']] as const) {
      kit.models[0].thinks = thinks;
      const { id } = (await svc.call('sessions.start', { project: kit.project({ 'a.txt': 'a\n' }), text: 'What is in a.txt?' })) as { id: string };
      const s = await kit.ended(svc, id);
      assert.deepEqual([s.status, s.turns[0].result?.status, s.turns[0].result?.error], ['failed', 'failed', `no answer came – m1 sent ${sent}. Send the message again, or choose another model.`]);
    }
    kit.models[0].thinks = false;
  });

  it('a Jira issue and the command line: no work that is done, and nothing "found to change"', async () => {
    kit.script = () => say('');
    const root = kit.project({ 'a.txt': 'a\n' });
    const app = await createApp({ root, config: join(kit.home, 'config.json'), requireModels: true });
    const host = new AgentHost({ router: () => app.router, bus: app.bus, clientVersion: 'test' });
    try {
      const r = await jiraAgentRun({ host, agent: 'opencode', root, task: 'make new.txt', label: 'jira', model: jiraModel(app.router, undefined)!, signal: new AbortController().signal, guidance: { text: '', readRoots: [] } as never });
      assert.deepEqual([r.status, r.error], ['failed', 'no answer came – m1 sent an empty answer. Send the message again, or choose another model.']);
    } finally {
      await host.close().catch(() => undefined);
    }
    assert.match((await cliRun(app, 'make new.txt', { agent: 'opencode', permissions: 'auto', write: () => undefined, note: () => undefined })).stop, /^no answer came – the model sent an empty answer\./);
  });
});
