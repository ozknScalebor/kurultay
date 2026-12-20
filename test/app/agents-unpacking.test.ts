import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { agentAvailable } from '../../src/agents/host.js';
import { agentsUnpacking, packAgents, packHas } from '../../src/agents/pack.js';
import { AGENTS } from '../../src/agents/specs.js';
import { kurultayHome } from '../../src/config.js';
import type { DesktopService } from '../../src/desktop/service.js';
import { desktopAgentKit, say, until, type DesktopAgentKit } from '../desktop-agent.js';
import { tmpProject } from '../helpers.js';

/**
 * The first start after an install: the package's agents are unpacked (seconds). A message sent then is taken – its
 * work waits for them –, not turned away with "not in the package" (it stayed in the box and had to be sent again).
 * An agent the pack does not have is still refused.
 */
describe('a message sent while the bundled agents are unpacked', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  let pkg = '';
  let testAgent = '';
  before(async () => {
    kit = await desktopAgentKit('k-app-unpack');
    testAgent = process.env.KURULTAY_TEST_AGENT!;
    kit.script = () => say('ok');
    // a package whose pack has OpenCode (its program and enough bytes that unpacking takes a moment) and not the other agent
    const dir = tmpProject({}, { prefix: 'k-app-unpack-pkg-' });
    const src = join(dir, 'src');
    const bin = join(src, 'opencode', AGENTS.opencode.bin());
    mkdirSync(dirname(bin), { recursive: true });
    writeFileSync(bin, '#!/bin/sh\n');
    chmodSync(bin, 0o755);
    // a program the pack looks at on Windows too (there it goes by the name)
    writeFileSync(join(src, 'opencode', 'native.node'), Buffer.from([0, 1, 2, 3]));
    for (let i = 0; i < 12; i++) writeFileSync(join(src, 'opencode', `blob-${i}.bin`), randomBytes(4 * 1024 * 1024));
    pkg = join(dir, 'pkg');
    await packAgents(src, ['opencode'], join(pkg, 'vendor', 'agents.pack'), 1);
    assert.equal(packHas(pkg, 'opencode'), true);
    assert.equal(packHas(pkg, 'qwen'), false);
  });
  after(async () => {
    process.env.KURULTAY_TEST_AGENT = testAgent;
    await kit?.close();
  });

  /** the window's call, with the real check of the agents (no test stand-in) */
  async function real<T>(fn: () => Promise<T>): Promise<T> {
    delete process.env.KURULTAY_TEST_AGENT;
    try {
      return await fn();
    } finally {
      process.env.KURULTAY_TEST_AGENT = testAgent;
    }
  }

  it('while unpacking: the agent of the pack takes the message (and is listed); one the pack does not have is refused', async () => {
    svc = kit.service({ agentsPackage: pkg });
    // the service begins unpacking when it starts
    assert.equal(agentsUnpacking(pkg, kurultayHome()), true, 'unpacking');
    const project = kit.project({ 'a.txt': 'a\n' });
    const missing = await real(() => svc.call('sessions.start', { project, text: 'other', agent: 'qwen' }).then(() => 'taken', (e: Error) => e.message));
    const listed = await real(() => svc.call('agents.list')) as { agents: Array<{ id: string; installed: boolean }>; preparing?: boolean };
    // the last of the real checks: its turn starts the agent after the unpacking (the test stand-in by then)
    const started = await real(() => svc.call('sessions.start', { project, text: 'first message', agent: 'opencode' }));
    assert.equal(agentsUnpacking(pkg, kurultayHome()), true, 'still unpacking during the calls');
    const id = (started as { id: string }).id;
    assert.ok(id, 'taken');
    assert.match(missing, /Qwen Code is not in the package/);
    assert.deepEqual([listed.preparing, listed.agents.find((a) => a.id === 'opencode')?.installed, listed.agents.find((a) => a.id === 'qwen')?.installed], [true, true, false]);
    // its turn goes on (here on the test agent) once the agents are there
    const s = await kit.ended(svc, id);
    assert.match(s.turns[0].result?.status ?? '', /^(answered|done)$/, s.turns[0].result?.error);
  });

  it('unpacked: the same – in place now; the other agent still refused; with no pack and no program, refused', async () => {
    await until(() => !agentsUnpacking(pkg, kurultayHome()), 60_000, 'the end of unpacking');
    await real(async () => {
      assert.equal(agentAvailable('opencode', pkg), true);
      assert.equal(agentAvailable('qwen', pkg), false);
      assert.equal(agentAvailable('opencode', join(pkg, 'none'), join(kurultayHome(), 'none')), false);
    });
    const project = kit.project({ 'a.txt': 'a\n' });
    const id = ((await real(() => svc.call('sessions.start', { project, text: 'second', agent: 'opencode' }))) as { id: string }).id;
    await kit.ended(svc, id);
    await assert.rejects(real(() => svc.call('sessions.start', { project, text: 'x', agent: 'qwen' })), /not in the package/);
  });
});
