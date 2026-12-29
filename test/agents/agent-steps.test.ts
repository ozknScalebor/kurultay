/**
 * A Jira issue's Manual work: OpenCode "did nothing" for 10 minutes and the turn failed. Its folder (database,
 * logs, its own record of the project) was inside the issue's work tree, and OpenCode recorded the whole project
 * before every step – its own record with it, which grew with every step: seconds, then minutes a step, with no
 * model request and no step to show (a probe: 38 s for six steps, then 316 s for the next six).
 *
 * Two things now: the agent's folder is never inside the project (agentHomeFor), and OpenCode's own record is
 * off (Kurultay records the changes itself). This runs the real OpenCode – and Qwen Code, to be sure of it too –
 * with its folder INSIDE the project (the worst case) and holds every round of six steps to a few seconds.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { AgentRuntime } from '../../src/agents/driver.js';
import { NetworkFence } from '../../src/agents/fence.js';
import { agentHomeFor } from '../../src/agents/host.js';
import { AGENTS } from '../../src/agents/specs.js';
import { LlmGateway } from '../../src/agents/gateway.js';
import { kurultayHome } from '../../src/config.js';
import { startMockServer, type MockServerHandle, type Msg } from '../../src/mock/server.js';
import { caps, config, routerFor } from '../helpers.js';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));

for (const agent of ['opencode', 'qwen'] as const) {
const title = AGENTS[agent].title;
const installDir = join(process.env.KURULTAY_AGENTS_DIR || join(ROOT, 'vendor', 'agents'), agent);
let installed = false;
try { installed = existsSync(join(installDir, AGENTS[agent].bin())); } catch { installed = false; }

describe(`${title} in a Jira work tree: every step stays quick`, { skip: installed ? false : `${title} is not installed – run: node scripts/fetch-agents.mjs ${agent}`, timeout: 110_000 }, () => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'k-oc-steps-')));
  const work = join(base, 'tree');
  const homeBefore = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  let mock: MockServerHandle;
  let gateway: LlmGateway;
  let fence: NetworkFence;
  let rt: AgentRuntime;
  let round = 0;
  before(async () => {
    mkdirSync(work, { recursive: true });
    writeFileSync(join(work, 'README.md'), '# tree\n');
    execFileSync('git', ['init', '-q'], { cwd: work });
    process.env.HOME = join(base, 'user');
    process.env.USERPROFILE = process.env.HOME;
    mkdirSync(process.env.HOME);
    // six shell steps in a turn, then done
    const lastUser = (m: Msg[]) => m.map((x) => x.role).lastIndexOf('user');
    const model = {
      id: 'm-strong', quality: 'good' as const, tools: true, ctx: 200_000,
      handler: (r: { tools?: unknown[]; messages: Msg[] }) => {
        if (!r.tools?.length) return { content: 'Steps' };
        // the agent's own shell tool (bash, run_shell_command)
        const names = (r.tools as Array<{ function?: { name: string }; name?: string }>).map((t) => t.function?.name ?? t.name ?? '');
        const shell = names.find((x) => /^(bash|run_shell_command|shell)$/i.test(x)) ?? 'bash';
        const n = r.messages.slice(lastUser(r.messages) + 1).filter((m) => m.role === 'tool').length;
        return n < 6 ? { toolCall: { name: shell, args: { command: `echo ${round}-${n} > f${round}-${n}.txt`, description: 'write a file', is_background: false } } } : { content: 'DONE' };
      },
    };
    mock = await startMockServer([model, { ...model, id: 'm-quick' }]);
    const cfg = config({ endpoints: [{ name: 'mock', baseUrl: mock.url, apiKey: 'k' }] });
    const router = routerFor(cfg, [caps('m-strong', 'mock', { contextWindow: 200_000, tokensPerSec: 20 }), caps('m-quick', 'mock', { contextWindow: 200_000, tokensPerSec: 200 })]);
    router.speedBand = 0;
    gateway = new LlmGateway(router);
    await gateway.start();
    const key = gateway.issueKey({ purpose: 'test', label: 'steps' });
    fence = new NetworkFence();
    await fence.start();
    // the worst case: the agent's folder inside the project, as it was in a Jira work tree
    rt = new AgentRuntime({
      agent, cwd: work, clientVersion: 'steps', installDir, home: join(work, '.kurultay', 'agents', agent),
      ...(process.env.KURULTAY_AGENT_NODE ? { node: { command: process.env.KURULTAY_AGENT_NODE, env: { ELECTRON_RUN_AS_NODE: '1' } } } : {}),
      baseUrl: gateway.baseUrl, apiKey: key, models: gateway.models(), fenceEnv: fence.env(), permissions: 'auto',
      activity: () => gateway.activity(key),
    });
    await rt.start();
  });
  after(async () => {
    await rt?.close();
    await fence?.close();
    await gateway?.close();
    await mock?.close();
    process.env.HOME = homeBefore.HOME;
    process.env.USERPROFILE = homeBefore.USERPROFILE;
    if (!process.env.KEEP_PROBE) rmSync(base, { recursive: true, force: true, maxRetries: 5 });
  });

  it(`${title} does not record the project before every step: three rounds of six steps, each a few seconds`, async () => {
    if (agent === 'opencode') assert.equal(JSON.parse(readFileSync(join(work, '.kurultay', 'agents', 'opencode', 'opencode-auto.json'), 'utf8')).snapshots, false);
    const sid = (await rt.newSession(work)).sessionId;
    const took: number[] = [];
    for (round = 0; round < 3; round++) {
      const t0 = Date.now();
      assert.equal(await rt.prompt(sid, `round ${round}`), 'end_turn');
      took.push(Date.now() - t0);
      for (let k = 0; k < 6; k++) assert.ok(existsSync(join(work, `f${round}-${k}.txt`)), `round ${round}, step ${k}`);
    }
    // before: 38 s, then 316 s for a round
    assert.ok(Math.max(...took) < 20_000, `rounds took ${took.map((t) => `${Math.round(t / 1000)} s`).join(', ')}`);
    if (agent === 'opencode') assert.ok(!existsSync(join(work, '.kurultay', 'agents', 'opencode', 'data', 'opencode', 'snapshot')), 'no record of its own');
  });

  it('the agent\'s folder is outside a work tree of Kurultay\'s own, inside the state folder of a project of yours', () => {
    const tree = join(kurultayHome(), 'jira-work', 'app.git.issues', 'ABC-1');
    const h = agentHomeFor(tree, agent);
    assert.ok(!h.startsWith(tree), h);
    assert.equal(h, join(kurultayHome(), 'agent-homes', h.split(/[\\/]/).at(-2)!, agent));
    assert.match(agentHomeFor(join(base, 'my-project'), agent), new RegExp(`[\\\\/]projects[\\\\/]my-project-[0-9a-f]{10}[\\\\/]agents[\\\\/]${agent}$`));
  });
});
}
