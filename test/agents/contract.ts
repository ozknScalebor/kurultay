/**
 * The contract every bundled agent is held to, run against the real agent program and a scripted
 * model (no network, no real model). One test file per agent calls `agentContract(id, expect)`.
 * The agents come from `node scripts/fetch-agents.mjs`; without them the tests are skipped.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { AcpMcpServerStdio } from '../../src/agents/acp.js';
import { AgentRuntime, type AgentEvent, type PermissionAnswer, type PermissionAsk, type ToolStep } from '../../src/agents/driver.js';
import { NetworkFence } from '../../src/agents/fence.js';
import { AGENTS, type AgentId, type PermissionPolicy } from '../../src/agents/specs.js';
import { LlmGateway } from '../../src/agents/gateway.js';
import { kurultayMcpServer } from '../../src/agents/host.js';
import { WorkLog } from '../../src/desktop/worklog.js';
import { startMockServer, type MockServerHandle } from '../../src/mock/server.js';
import { SCRIPTED_MODELS } from '../agent-script.js';
import { caps, config, routerFor } from '../helpers.js';

/** the files under a folder an agent still works in: an entry gone between the listing and the look (a lock) is skipped */
function filesUnder(dir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names.flatMap((n) => {
    const p = join(dir, n);
    try {
      return statSync(p).isDirectory() ? filesUnder(p) : [p];
    } catch {
      return [];
    }
  });
}

export interface ContractExpect {
  /** the agent calls an MCP tool Kurultay gives it (true), or why not yet */
  mcp: true | string;
  /** switching the session's model reaches the model server (true), or why not yet */
  modelSwitch: true | string;
  /** what the agent's own requests to the model beside the work look like (suggestions, memory notes): none may be sent */
  sideRequests?: RegExp;
  /** the agent asks the person with a tool of its own (true: its questions reach Kurultay and the answers the agent), or why not */
  questions?: true | string;
  /** the tools the model seldom needs stand behind a search of the agent's own (Qwen Code's tool_search), but not in a review */
  searchedTools?: true;
  /** every tool the model gets in a review (Kurultay's own among them) */
  reviewTools: string[];
  /** hosts the agent tries to reach on its own (all refused by the fence) */
  fenceHosts: string[];
}

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const MCP_SERVER = fileURLToPath(new URL('../fake-mcp-server.js', import.meta.url));

export function agentContract(id: AgentId, expect: ContractExpect): void {
  const spec = AGENTS[id];
  const installDir = join(process.env.KURULTAY_AGENTS_DIR || join(ROOT, 'vendor', 'agents'), id);
  let installed = false;
  try { installed = existsSync(join(installDir, spec.bin())); } catch { installed = false; }
  const skip = installed ? false : `${spec.title} is not installed – run: node scripts/fetch-agents.mjs ${id}`;

  describe(`${spec.title} ${spec.version}: contract`, { skip, timeout: 600_000 }, () => {
    let mock: MockServerHandle;
    let gateway: LlmGateway;
    let localKey = '';
    let fence: NetworkFence;
    // the long form of the path (Windows' temp folder is often an 8.3 short name, which agents see as another folder)
    const base = realpathSync.native(mkdtempSync(join(tmpdir(), `k-agent-${id}-`)));
    const home = join(base, 'agent-home');
    const userHome = join(base, 'user-home');
    const work = join(base, 'project');
    const mcpLog = join(base, 'mcp.log');
    const mcpListed = join(base, 'mcp-listed.log');
    const homeBefore = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
    let rt: AgentRuntime;
    let sessionId = '';
    const answers: PermissionAnswer[] = [];
    const asked: PermissionAsk[] = [];
    const events: AgentEvent[] = [];

    let gitBefore: string[] = [];
    /** the files of the project's .git that are not git's own bookkeeping (the index, objects, logs) */
    const gitFiles = () => filesUnder(join(work, '.git')).map((p) => relative(join(work, '.git'), p).replace(/\\/g, '/')).filter((f) => !/^(index|objects\/|logs\/|ORIG_HEAD|FETCH_HEAD|COMMIT_EDITMSG)/.test(f)).sort();
    const mcpServers: AcpMcpServerStdio[] = [{ name: 'kurultay', command: process.execPath, args: [MCP_SERVER, mcpLog, mcpListed], env: [{ name: 'MCP_LOG', value: mcpLog }] }];
    const make = (permissions: PermissionPolicy = 'ask-commands', unattended = false): AgentRuntime => new AgentRuntime({
      unattended,
      agent: id, cwd: work, clientVersion: 'contract', installDir, home, baseUrl: gateway.baseUrl, apiKey: localKey,
      // the packaged app: agents shipped as Node packages run on its own Electron (KURULTAY_AGENT_NODE=<the app's program>)
      ...(process.env.KURULTAY_AGENT_NODE ? { node: { command: process.env.KURULTAY_AGENT_NODE, env: { ELECTRON_RUN_AS_NODE: '1' } } } : {}),
      models: gateway.models(),
      fenceEnv: fence.env(), permissions,
      mcpServers: mcpServers.map((s) => ({ name: s.name, command: s.command, args: s.args, env: Object.fromEntries(s.env.map((e) => [e.name, e.value])) })),
      askPermission: async (a) => { asked.push(a); return answers.shift() ?? 'reject'; },
    });
    const turn = async (text: string): Promise<{ stop: string; said: string; evs: AgentEvent[] }> => {
      const start = events.length;
      const stop = await rt.prompt(sessionId, text);
      const evs = events.slice(start);
      return { stop, said: evs.filter((e) => e.type === 'text').map((e) => (e as { text: string }).text).join(''), evs };
    };

    before(async () => {
      mkdirSync(work, { recursive: true });
      mkdirSync(userHome, { recursive: true });
      writeFileSync(join(work, 'README.md'), '# contract\n');
      // a git repository, as real projects are: what an agent writes into .git counts too
      execFileSync('git', ['init', '-q'], { cwd: work });
      gitBefore = gitFiles();
      // the agent must not write into the user's home: give the whole test a fresh one and look at it afterwards
      process.env.HOME = userHome;
      process.env.USERPROFILE = userHome;
      // agent → Kurultay's gateway → two scripted "models": m-strong (the primary one, Auto's pick) and m-quick (the fastest)
      mock = await startMockServer(SCRIPTED_MODELS);
      const cfg = config({ endpoints: [{ name: 'mock', baseUrl: mock.url, apiKey: 'REAL-MOCK-KEY' }] });
      const router = routerFor(cfg, [
        caps('m-strong', 'mock', { contextWindow: 200_000, tokensPerSec: 20, roleScores: { planner: 1, coder: 1, summarizer: 1, reviewer: 1, judge: 1, fast: 1 } }),
        caps('m-quick', 'mock', { contextWindow: 200_000, tokensPerSec: 200, roleScores: { planner: 0.5, coder: 0.5, summarizer: 0.5, reviewer: 0.5, judge: 0.5, fast: 0.5 } }),
      ]);
      router.speedBand = 0;
      router.get('m-strong@mock')!.override.primary = true;
      gateway = new LlmGateway(router);
      await gateway.start();
      localKey = gateway.issueKey({ purpose: 'test', label: id });
      fence = new NetworkFence();
      await fence.start();
      rt = make();
      rt.on('event', (_sid, e) => events.push(e));
      await rt.start();
    });
    after(async () => {
      await rt?.close();
      await fence?.close();
      await gateway?.close();
      await mock?.close();
      process.env.HOME = homeBefore.HOME;
      process.env.USERPROFILE = homeBefore.USERPROFILE;
    });

    it('starts over ACP and names itself with the pinned version', () => {
      assert.ok(rt.init, 'initialize answered');
      assert.equal(rt.init!.protocolVersion, 1);
      assert.equal(rt.init!.agentInfo?.version, spec.version);
    });

    it('opens a session in the project folder and answers through the gateway with the local key only', async () => {
      const s = await rt.newSession(work, mcpServers);
      sessionId = s.sessionId;
      const r = await turn('ping');
      assert.equal(r.stop, 'end_turn');
      assert.match(r.said, /PONG/);
      const auths = new Set(mock.log.map((l) => l.auth));
      assert.deepEqual([...auths], ['Bearer REAL-MOCK-KEY'], 'the model server gets the real key from the gateway');
      const used = new Set(mock.log.filter((l) => (l.body.tools as unknown[] | undefined)?.length).map((l) => l.model));
      assert.deepEqual([...used], ['m-strong'], 'Auto takes the primary one');
      // the agent still works in its folder: a lock file may be gone between the listing and the look at it
      const leaked = filesUnder(home).filter((p) => {
        try {
          const st = statSync(p);
          return st.size < 5_000_000 && readFileSync(p, 'utf8').includes('REAL-MOCK-KEY');
        } catch {
          return false;
        }
      }).map((p) => relative(home, p));
      assert.deepEqual(leaked, [], 'the real key is in none of the agent\'s files');
    });

    it('a message that begins with "/" and is none of its commands reaches the model; its own is one', async () => {
      assert.match((await turn('/api/ping fails, look at it')).said, /PONG/);
      // (the other agents give a command they do not know to the model themselves, and one's /init writes a file)
      if (id !== 'opencode') return;
      await turn('/init');
      const said = mock.log.flatMap((l) => (l.body.messages as Array<{ role: string; content: unknown }>).filter((m) => m.role === 'user').map((m) => JSON.stringify(m.content)));
      assert.ok(said.some((x) => /AGENTS\.md/.test(x)) && !said.some((x) => /"\/init/.test(x)), 'the command, not its name');
    });

    it('writes a file with its own tool and reports the step with the file', async () => {
      const target = join(work, 'hello.txt');
      const r = await turn(`WRITE_FILE ${target}`);
      assert.equal(r.stop, 'end_turn');
      assert.ok(existsSync(target), `the file is there (asked: ${JSON.stringify(asked.map((a) => [a.step.kind, a.step.title, a.step.paths]))}; said: ${r.said.slice(0, 300)})`);
      assert.match(readFileSync(target, 'utf8'), /hello from the model/);
      const steps = r.evs.filter((e) => e.type === 'tool').map((e) => (e as Extract<AgentEvent, { type: 'tool' }>).step);
      assert.ok(steps.some((s) => s.kind === 'edit'), `an edit step: ${JSON.stringify(steps.map((s) => [s.title, s.kind]))}`);
      assert.deepEqual(asked.map((a) => `${a.step.kind}: ${a.step.title}`), [], 'an edit in the folder is not asked under "ask before commands"');
    });

    it('an edit in the middle of a file: the work log shows it at the file\'s own lines', async () => {
      const target = join(work, 'long.txt');
      // (indented, as nearly all code is: OpenCode takes what its patch's lines have in front in common off them)
      writeFileSync(target, Array.from({ length: 40 }, (_, i) => (i % 10 === 8 ? '    the same\n' : `    line ${i + 1}\n`)).join(''));
      const call = (name: string, args: Record<string, string>) => turn(`CALL_TOOL ${name} ${JSON.stringify(args)}`);
      const names = id === 'qwen' ? { read: 'read_file', path: 'file_path', old: 'old_string', new: 'new_string' } : { read: 'read', path: 'path', old: 'oldString', new: 'newString' };
      await call(names.read, { [names.path]: target });
      const log = new WorkLog('session');
      for (const e of (await call('edit', { [names.path]: target, [names.old]: '    the same\n    line 30\n    line 31', [names.new]: '    the same\n    line thirty\n    and a half\n    line 31' })).evs) log.onAgentEvent(e, spec.title, work);
      assert.match(readFileSync(target, 'utf8'), / {4}line thirty\n {4}and a half\n {4}line 31\n/);
      const edits = log.snapshot().stages.flatMap((s) => s.lines).filter((l) => l.k === 'edit');
      assert.deepEqual(edits.map((l) => [l.what, l.logs]), [['editing long.txt', ['--- a/long.txt', '+++ b/long.txt', '@@ -30,1 +30,2 @@', '-    line 30', '+    line thirty', '+    and a half']]]);
      rmSync(target);
    });

    it('writes a skill into Kurultay\'s skills of the project, outside the project, without asking; elsewhere outside: asked', async () => {
      const skills = join(base, 'kurultay-state', 'skills');
      mkdirSync(skills, { recursive: true });
      rt.opts.writeRoots = [skills];
      const before = asked.length;
      try {
        const target = join(skills, 'build-rules', 'SKILL.md');
        const r = await turn(`WRITE_FILE ${target}`);
        assert.equal(r.stop, 'end_turn');
        assert.ok(existsSync(target), `the skill is written (asked: ${JSON.stringify(asked.slice(before).map((a) => [a.step.kind, a.step.title, a.step.paths]))}; said: ${r.said.slice(0, 300)})`);
        assert.match(readFileSync(target, 'utf8'), /hello from the model/);
        assert.deepEqual(asked.slice(before).map((a) => a.step.kind), [], 'not asked');
        // a supporting file of the skill, in a folder of its own
        const script = join(skills, 'build-rules', 'scripts', 'build.sh');
        assert.equal((await turn(`WRITE_FILE ${script}`)).stop, 'end_turn');
        assert.ok(existsSync(script), 'its script is written too');
        // outside the project and outside Kurultay's skills: not without the person (refused here)
        const elsewhere = join(base, 'elsewhere', 'x.txt');
        mkdirSync(join(base, 'elsewhere'), { recursive: true });
        await turn(`WRITE_FILE ${elsewhere}`);
        assert.equal(existsSync(elsewhere), false, 'refused');
        assert.ok(asked.length > before, 'the person was asked about it');
      } finally {
        rt.opts.writeRoots = undefined;
        // the next tests count the questions from here
        asked.length = 0;
      }
    });

    it('asks before a command: refused, nothing runs; allowed, it runs', async () => {
      answers.push('reject');
      const r1 = await turn('RUN_CMD now');
      assert.equal(r1.stop, 'end_turn');
      assert.equal(asked.length, 1, 'asked once');
      assert.equal(asked[0].step.kind, 'execute');
      assert.ok(!existsSync(join(work, 'ran.txt')), 'refused: the command did not run');
      answers.push('allow');
      const r2 = await turn('RUN_CMD again');
      assert.equal(r2.stop, 'end_turn');
      assert.equal(asked.length, 2);
      assert.ok(existsSync(join(work, 'ran.txt')), 'allowed: the command ran');
    });

    it('on Windows a command has no pseudo terminal of the agent (Qwen Code ended other programs once one was done)', { skip: id === 'qwen' && process.platform === 'win32' ? false : 'only there' }, async () => {
      const before = asked.length;
      answers.push('allow');
      const r = await turn(`RUN_SH node -e "require('fs').writeFileSync('tty.txt', String(process.stdout.isTTY))"`);
      assert.equal(readFileSync(join(work, 'tty.txt'), 'utf8'), 'undefined', r.said);
      rmSync(join(work, 'tty.txt'));
      // the next tests count the questions from here
      asked.length = before;
    });

    describe('its sub-agents', () => {
      const LIMIT = 60_000;
      /** a runtime of its own, a turn whose model starts a sub-agent with this task; how the turn ended, its steps, what was asked */
      const run = async (policy: PermissionPolicy, task: string, o: { askTool?: boolean; how?: '_BG' | '_FORK'; answer?: PermissionAnswer; unattended?: boolean; stopWhen?: (e: AgentEvent) => boolean; whenAsked?: (r: AgentRuntime, sid: string) => void } = {}) => {
        const r = make(policy, o.unattended);
        if (o.unattended) r.opts.unattendedRoot = work;
        const evs: AgentEvent[] = [];
        const questions: PermissionAsk[] = [];
        let sid = '';
        r.opts.askPermission = async (a) => { questions.push(a); o.whenAsked?.(r, sid); return o.answer ?? 'reject'; };
        r.on('event', (id, e) => { if (id === sid) { evs.push(e); if (o.stopWhen?.(e)) r.cancel(sid); } });
        const n = mock.log.length;
        try {
          await r.start();
          // as AgentHost does for an agent that gives its sub-agents no question tool
          if (o.askTool && spec.askPersonTool) gateway.setTools(localKey, [r.askPersonTool()]);
          const k = kurultayMcpServer(gateway.toolsUrl, localKey);
          const own: AcpMcpServerStdio = { name: k.name, command: k.command, args: k.args, env: Object.entries(k.env).map(([name, value]) => ({ name, value })) };
          sid = (await r.newSession(work, o.askTool && spec.askPersonTool ? [own] : mcpServers)).sessionId;
          // … and waits for its tools before the first message (AgentHost.toolsReady): a sub-agent has those that are there when it starts
          if (o.askTool && spec.askPersonTool) {
            assert.ok(await gateway.toolsListed(localKey, 15_000), 'its MCP server read the tools');
            await new Promise((res) => setTimeout(res, 300));
          }
          let timer: NodeJS.Timeout | undefined;
          const stop = await Promise.race([
            r.prompt(sid, `SUB_AGENT${o.how ?? ''} ${task}`),
            new Promise<string>((res) => { timer = setTimeout(() => res('still running'), LIMIT); }),
          ]).finally(() => clearTimeout(timer));
          const steps = new Map(evs.flatMap((e) => (e.type === 'tool' ? [[e.step.id, e.step] as const] : [])));
          const said = evs.map((e) => (e.type === 'text' ? e.text : '')).join('');
          return { stop, said, steps: [...steps.values()], questions, evs, sid, requests: mock.log.slice(n) };
        } finally {
          await r.close();
        }
      };
      const ran = join(work, 'ran.txt');
      // the file the command of the test before left: the last test looks for it
      after(() => writeFileSync(ran, 'ran\n'));
      const tell = (x: Awaited<ReturnType<typeof run>>) => `stop ${x.stop}; said ${x.said.slice(0, 200)}; asked ${JSON.stringify(x.questions.map((a) => [a.step.kind, a.step.title]))}; steps ${JSON.stringify(x.steps.map((s) => [s.title, s.kind, s.status]))}`;

      it('a command one asks for reaches the person: allowed, it runs; its step is shown and the turn ends', async () => {
        rmSync(ran, { force: true });
        const x = await run('ask-commands', 'RUN_CMD now', { answer: 'allow' });
        assert.equal(x.stop, 'end_turn', tell(x));
        assert.equal(x.questions.length, 1, tell(x));
        assert.equal(x.questions[0].step.kind, 'execute');
        assert.match(JSON.stringify([x.questions[0].step.title, x.questions[0].step.input]), /echo ran > ran\.txt/, 'the person sees the command');
        assert.equal(x.questions[0].sessionId, x.sid, 'in the session the person sees');
        assert.ok(existsSync(ran), 'it ran');
        assert.equal(x.said, 'DONE', 'what the sub-agent says is the agent\'s to use, not a part of the answer');
        assert.ok(x.steps.some((s) => s.kind === 'execute' && s.status === 'completed'), `its step is shown: ${tell(x)}`);
        assert.deepEqual(x.steps.filter((s) => s.status !== 'completed' && s.status !== 'failed'), [], 'no step stays open');
      });

      it('an edit one makes in the middle of a file is shown at the file\'s own lines, too', { skip: id === 'opencode' ? false : 'its edits come with the whole file' }, async () => {
        const target = join(work, 'long.txt');
        writeFileSync(target, Array.from({ length: 40 }, (_, i) => `    line ${i + 1}\n`).join(''));
        const x = await run('ask-commands', `CALL_TOOL edit ${JSON.stringify({ path: target, oldString: '    line 30', newString: '    line thirty' })}`);
        assert.match(readFileSync(target, 'utf8'), /line thirty/, tell(x));
        const log = new WorkLog('session');
        for (const e of x.evs) log.onAgentEvent(e, spec.title, work);
        assert.deepEqual(log.snapshot().stages.flatMap((s) => s.lines).filter((l) => l.k === 'edit').map((l) => l.logs.slice(2)), [['@@ -30,1 +30,1 @@', '-    line 30', '+    line thirty']]);
        rmSync(target);
      });

      it('one the model wants in the background still ends before the turn does, whatever is asked before', async () => {
        for (const policy of ['ask-commands', 'auto'] as const) {
          rmSync(ran, { force: true });
          const x = await run(policy, 'RUN_CMD now', { how: '_BG', answer: 'allow' });
          assert.equal(x.stop, 'end_turn', tell(x));
          assert.ok(existsSync(ran), `${policy}: it ran within the turn: ${tell(x)}`);
          assert.equal(x.questions.length, policy === 'auto' ? 0 : 1, tell(x));
        }
        rmSync(ran, { force: true });
        const y = await run('ask-commands', 'RUN_CMD now', { how: '_FORK', answer: 'allow' });
        assert.equal(y.stop, 'end_turn', tell(y));
        assert.match(y.said, /DONE/, `the agent went on: ${tell(y)}`);
        assert.ok(id !== 'qwen' || !existsSync(ran), 'a fork (only in the background) is not started');
      });

      it('rejected, it does not run and the turn ends', async () => {
        rmSync(ran, { force: true });
        const x = await run('ask-commands', 'RUN_CMD now', { answer: 'reject' });
        assert.equal(x.stop, 'end_turn', tell(x));
        assert.equal(x.questions.length, 1, tell(x));
        assert.ok(!existsSync(ran), 'it did not run');
      });

      it('a file one writes in the project: not asked, shown as an edit of that file; outside the project: asked', async () => {
        const target = join(work, 'sub.txt');
        const x = await run('ask-commands', `WRITE_FILE ${target}`);
        assert.equal(x.stop, 'end_turn', tell(x));
        assert.ok(existsSync(target), `written: ${tell(x)}`);
        assert.deepEqual(x.questions, []);
        assert.ok(x.steps.some((s) => s.kind === 'edit' && s.status === 'completed' && s.paths.some((p) => p.endsWith('sub.txt'))), tell(x));
        rmSync(target);
        const out = join(base, 'elsewhere', 'sub.txt');
        mkdirSync(join(base, 'elsewhere'), { recursive: true });
        // (also by a path that begins in the project)
        for (const path of [out, `${work}/../elsewhere/sub.txt`]) {
          const y = await run('ask-commands', `WRITE_FILE ${path}`);
          assert.equal(y.stop, 'end_turn', tell(y));
          assert.ok(y.questions.length >= 1, `asked: ${tell(y)}`);
          assert.ok(!existsSync(out), 'refused');
        }
      });

      it('a review: one can neither write nor run, nobody is asked, the turn ends', async () => {
        rmSync(ran, { force: true });
        if (!expect.reviewTools.some((t) => /^(?:agent|subagent)$/.test(t))) {
          // it has no tool to start one with: one that is asked for all the same does not work, and the turn ends
          const x = await run('read-only', 'RUN_CMD now');
          assert.equal(x.stop, 'end_turn', tell(x));
          assert.deepEqual([x.questions, existsSync(ran)], [[], false], tell(x));
          assert.ok(!x.requests.some((l) => JSON.stringify(l.body.messages).includes('RUN_CMD now') && !JSON.stringify(l.body.messages).includes('SUB_AGENT')), `no sub-agent worked: ${tell(x)}`);
          return;
        }
        const target = join(work, 'sub-ro.txt');
        for (const task of [`WRITE_FILE ${target}`, 'RUN_CMD now']) {
          const x = await run('read-only', task);
          assert.equal(x.stop, 'end_turn', tell(x));
          assert.ok(x.requests.some((l) => JSON.stringify(l.body.messages).includes(JSON.stringify(task).slice(1, -1)) && !JSON.stringify(l.body.messages).includes('SUB_AGENT')), `a sub-agent worked: ${tell(x)}`);
          assert.deepEqual(x.questions, [], tell(x));
        }
        assert.ok(!existsSync(target), 'nothing written');
        assert.ok(!existsSync(ran), 'nothing run');
      });

      it('a run nobody watches (Jira): its command in the work folder runs, one that reaches outside is refused', async () => {
        rmSync(ran, { force: true });
        const x = await run('auto', 'RUN_CMD now', { unattended: true });
        assert.equal(x.stop, 'end_turn', tell(x));
        assert.ok(existsSync(ran), `it ran: ${tell(x)}`);
        const y = await run('auto', 'RUN_OUTSIDE now', { unattended: true });
        assert.equal(y.stop, 'end_turn', tell(y));
        assert.ok(y.evs.some((e) => e.type === 'refused'), `refused with why: ${tell(y)}`);
        assert.deepEqual([...x.questions, ...y.questions], []);
      });

      it('a question one has for the person reaches them (its words and options), and the answer reaches it – also under "never ask"', async () => {
        for (const policy of ['ask-commands', 'auto'] as const) {
          const x = await run(policy, 'ASK_QUESTION please', { askTool: true, answer: { optionId: 'proceed_once', answers: ['Green'] } });
          assert.equal(x.stop, 'end_turn', tell(x));
          assert.equal(x.questions.length, 1, tell(x));
          assert.deepEqual(x.questions[0].questions?.map((q) => [q.question, q.header, q.options.map((o) => o.label)]), [['Which colour should the button be?', 'Colour', ['Blue', 'Green']]], tell(x));
          const back = x.requests.flatMap((l) => (l.body.messages as Array<{ role: string; content?: unknown }>).filter((m) => m.role === 'tool').map((m) => JSON.stringify(m.content)));
          assert.ok(back.some((t) => /Which colour/.test(t) && /Green/.test(t)), `the sub-agent got it: ${back.join(' | ').slice(0, 600)}`);
        }
        // declined: it goes on without, and the turn ends
        const y = await run('ask-commands', 'ASK_QUESTION please', { askTool: true, answer: 'reject' });
        assert.equal(y.stop, 'end_turn', tell(y));
        assert.equal(y.questions.length, 1, tell(y));
      });

      it('Stop while one waits for an answer, and while one works: the turn ends as cancelled', async () => {
        rmSync(ran, { force: true });
        const x = await run('ask-commands', 'RUN_CMD now', { answer: 'reject', whenAsked: (r, sid) => r.cancel(sid) });
        assert.equal(x.stop, 'cancelled', tell(x));
        assert.ok(!existsSync(ran));
        const t0 = Date.now();
        // the agent may ask its model once more before its own turn stops: that request ends too
        const z = await run('ask-commands', 'RUN_CMD SLOW_AFTER', { answer: 'reject', whenAsked: (r, sid) => r.cancel(sid) });
        assert.equal(z.stop, 'cancelled', tell(z));
        const y = await run('ask-commands', 'SLOW please', { stopWhen: (e) => e.type === 'tool' && e.step.status === 'in_progress' });
        assert.equal(y.stop, 'cancelled', tell(y));
        assert.ok(Date.now() - t0 < 30_000, 'promptly');
      });
    });

    it('Stop ends a running turn as cancelled', async () => {
      const t = rt.prompt(sessionId, 'SLOW please');
      await new Promise((r) => setTimeout(r, 2500));
      rt.cancel(sessionId);
      const t0 = Date.now();
      assert.equal(await t, 'cancelled');
      assert.ok(Date.now() - t0 < 15_000, 'promptly');
    });

    it('the model finds the conversation too long (a context-length 400): the turn ends – the agent neither hangs nor dies', async () => {
      const s = await rt.newSession(work, mcpServers);
      const ended = await Promise.race([
        rt.prompt(s.sessionId, 'TOO_LONG a conversation the model cannot hold').then((stop) => `stop: ${stop}`, (e: unknown) => `error: ${e instanceof Error ? e.message : String(e)}`),
        new Promise<string>((r) => setTimeout(() => r('still running'), 240_000).unref()),
      ]);
      assert.notEqual(ended, 'still running', 'the turn ended');
      assert.equal((await turn('ping after a conversation too long')).stop, 'end_turn', 'the agent still works');
    });

    it('a tool call whose arguments are not JSON (a weak model): the agent goes on and the turn ends', async () => {
      const n = mock.log.length;
      const ended = await Promise.race([
        rt.prompt(sessionId, 'BAD_ARGS write something').then((stop) => `stop: ${stop}`, (e: unknown) => `error: ${e instanceof Error ? e.message : String(e)}`),
        new Promise<string>((r) => setTimeout(() => r('still running'), 180_000).unref()),
      ]);
      assert.notEqual(ended, 'still running', 'the turn ended');
      assert.ok(mock.log.length > n + 1, `the agent went back to the model after the broken call (${ended})`);
      assert.equal((await turn('ping after broken arguments')).stop, 'end_turn', 'the agent still works');
    });

    it('switches the session to another model (the Model button pins one)', { skip: expect.modelSwitch === true ? false : expect.modelSwitch }, async () => {
      await rt.setModel(sessionId, 'm-quick@mock');
      const n = mock.log.length;
      const r = await turn('ping after switch');
      assert.equal(r.stop, 'end_turn');
      // this turn's requests only: a late request of the turn before (an agent that retries after a broken
      // tool call) may come after the switch with the model it had
      const models = new Set(mock.log.slice(n).filter((l) => (l.body.tools as unknown[] | undefined)?.length && JSON.stringify(l.body.messages).includes('ping after switch')).map((l) => l.model));
      assert.deepEqual([...models], ['m-quick'], 'the pinned model');
    });

    it('calls the review_comment tool of the Kurultay MCP server', { skip: expect.mcp === true ? false : expect.mcp }, async () => {
      const r = await turn('MCP_CALL record it');
      assert.equal(r.stop, 'end_turn');
      assert.ok(existsSync(mcpLog), `the MCP server got a call (agent said: ${r.said.slice(0, 200)}; asked: ${JSON.stringify(asked.map((a) => a.step.title))}; steps: ${JSON.stringify(r.evs.filter((e) => e.type === 'tool').map((e) => (e as { step: { title: string; status: string } }).step.title + ':' + (e as { step: { status: string } }).step.status))})`);
      const call = JSON.parse(readFileSync(mcpLog, 'utf8').trim().split('\n')[0]) as { name: string; arguments: Record<string, unknown> };
      assert.equal(call.name, 'review_comment');
      assert.deepEqual(call.arguments, { file: 'README.md', line: 1, body: 'contract finding' });
    });

    it('a run nobody watches (Jira, a review) offers the model no tool that asks the user', async () => {
      for (const policy of ['auto', 'read-only'] as const) {
        const ro = make(policy, true);
        try {
          await ro.start();
          const s = await ro.newSession(work, mcpServers);
          const n = mock.log.length;
          assert.equal(await ro.prompt(s.sessionId, 'ping unattended'), 'end_turn');
          const tools = [...new Set(mock.log.slice(n).flatMap((l) => ((l.body.tools as Array<{ function?: { name?: string } }> | undefined) ?? []).map((t) => t.function?.name ?? '')))];
          assert.ok(tools.length > 0, `${policy}: the model got the agent's tools`);
          const asking = tools.filter((t) => /question|ask_?user|follow_?up|clarif/i.test(t));
          assert.deepEqual(asking, [], `${policy}: no tool that asks (${tools.join(', ')})`);
        } finally {
          await ro.close();
        }
      }
    });

    it('read only (a review): an edit is refused without asking anyone; Kurultay\'s tool still works', async () => {
      const ro = make('read-only');
      const evs: AgentEvent[] = [];
      ro.on('event', (_sid, e) => evs.push(e));
      const n = asked.length;
      const calls = existsSync(mcpLog) ? readFileSync(mcpLog, 'utf8').trim().split('\n').length : 0;
      try {
        await ro.start();
        const s = await ro.newSession(work, mcpServers);
        const target = join(work, 'readonly.txt');
        assert.equal(await ro.prompt(s.sessionId, `WRITE_FILE ${target}`), 'end_turn');
        assert.ok(!existsSync(target), 'the file was not written');
        if (expect.mcp === true) {
          assert.equal(await ro.prompt(s.sessionId, 'MCP_CALL record it'), 'end_turn');
          assert.equal(readFileSync(mcpLog, 'utf8').trim().split('\n').length, calls + 1, 'the finding was recorded');
        }
        assert.equal(asked.length, n, `nobody was asked (${JSON.stringify(asked.slice(n).map((a) => a.step.title))})`);
      } finally {
        await ro.close();
      }
    });

    it('commands are asked: one that only looks at the project runs without a question, one that writes is asked', async () => {
      for (const policy of ['ask-commands', 'ask-all'] as const) {
        const r = make(policy);
        const questions: PermissionAsk[] = [];
        const steps: ToolStep[] = [];
        r.opts.askPermission = async (a) => { questions.push(a); return 'allow'; };
        r.on('event', (_s, e) => { if (e.type === 'tool') steps.push(e.step); });
        try {
          await r.start();
          const sid = (await r.newSession(work)).sessionId;
          assert.equal(await r.prompt(sid, 'RUN_SH ls'), 'end_turn');
          assert.ok(steps.some((s) => s.kind === 'execute' && s.status === 'completed'), 'it ran');
          assert.equal(questions.length, policy === 'ask-commands' ? 0 : 1, `${policy}: ${questions.map((q) => q.step.title).join()}`);
          const n = questions.length;
          assert.equal(await r.prompt(sid, 'RUN_SH ls && echo looked > looked.txt'), 'end_turn');
          assert.equal(questions.length, n + 1, 'a command that writes is asked');
        } finally {
          await r.close();
          rmSync(join(work, 'looked.txt'), { force: true });
        }
      }
    });

    it('a new agent (each review has its own): once its MCP server has given its tools (and a moment for them to arrive), the first request to the model has them', async () => {
      const listings = () => (existsSync(mcpListed) ? readFileSync(mcpListed, 'utf8').trim().split('\n').filter(Boolean).length : 0);
      const n = listings();
      const fresh = make('read-only', true);
      fresh.on('event', (_sid, e) => events.push(e));
      try {
      await fresh.start();
      const s = await fresh.newSession(work, mcpServers);
      const end = Date.now() + 30_000;
      while (listings() === n && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
      assert.ok(listings() > n, 'its MCP server was asked for its tools');
      // as Kurultay does before a review's first message (AgentHost.toolsReady)
      await new Promise((r) => setTimeout(r, 300));
      const before = mock.log.length;
      const start = events.length;
      assert.equal(await fresh.prompt(s.sessionId, 'MCP_CALL first thing'), 'end_turn');
      const first = mock.log.slice(before).find((l) => (l.body.tools as unknown[] | undefined)?.length);
      const names = ((first?.body.tools ?? []) as Array<{ function?: { name?: string } }>).map((t) => t.function?.name ?? '');
      // every tool of a review goes with each request, and a small model's window has to hold them: a new version of the
      // agent that brings another one is looked at here – a review uses it (reviewTools), or it is left out (specs.ts)
      assert.deepEqual([...names].sort(), [...expect.reviewTools].sort());
      assert.ok(names.some((x) => /review_comment/.test(x)), `the first request had the tool: ${names.join(', ')} (${events.slice(start).filter((e) => e.type === 'text').map((e) => (e as { text: string }).text).join('').slice(0, 200)})`);
      } finally {
        await fresh.close();
      }
    });

    it('a session and the Jira work: the model gets the tools it seldom needs when it looks for them, the list it has stays the same, and the person reads which tool is asked', { skip: expect.searchedTools ? false : 'every tool goes to the model' }, async () => {
      const names = (l: { body: Record<string, unknown> }) => ((l.body.tools ?? []) as Array<{ function?: { name?: string } }>).map((t) => t.function?.name ?? '');
      const lines = () => (existsSync(mcpLog) ? readFileSync(mcpLog, 'utf8').trim().split('\n').length : 0);
      for (const unattended of [false, true]) {
        const r = make(unattended ? 'auto' : 'ask-commands', unattended);
        if (unattended) r.opts.unattendedRoot = work;
        const questions: PermissionAsk[] = [];
        r.opts.askPermission = async (a) => { questions.push(a); return 'allow'; };
        try {
          await r.start();
          // a server of the person's own (Settings › Agents), and Kurultay's
          const sid = (await r.newSession(work, [mcpServers[0], { ...mcpServers[0], name: 'notes' }])).sessionId;
          const n = mock.log.length;
          const calls = lines();
          // the first request goes out before the MCP servers have given their tools; they come while the turn runs
          assert.equal(await r.prompt(sid, 'ping at once'), 'end_turn');
          await new Promise((res) => setTimeout(res, 2000));
          assert.equal(await r.prompt(sid, 'CALL_TOOL mcp__notes__review_comment {"file":"README.md","line":1,"body":"a note"}'), 'end_turn');
          assert.equal(lines(), calls + 1, 'the tool of the person\'s server was called');
          assert.deepEqual(questions.map((q) => q.step.title), unattended ? [] : ['review_comment (notes MCP Server): {"file":"README.md","line":1,"body":"a note"}'], 'asked by its name');
          assert.equal(await r.prompt(sid, 'MCP_CALL record it'), 'end_turn');
          assert.equal(lines(), calls + 2, 'Kurultay\'s own tool was called');
          assert.equal(questions.length, unattended ? 0 : 1, 'and is never asked about');
          const lists = mock.log.slice(n).map(names).filter((l) => l.length);
          assert.ok(lists.length >= 6, `requests: ${lists.length}`);
          assert.ok(lists[0].includes('tool_search') && !lists[0].includes('cron_create') && !lists[0].some((t) => t.startsWith('mcp__')), `short: ${lists[0].join(', ')}`);
          for (const l of lists) assert.deepEqual(l, lists[0], 'the same tools in every request (a server\'s prompt cache holds)');
        } finally {
          await r.close();
        }
      }
    });

    it('several conversations of one agent (a review in parts): two answer at the same time, each has the tool in its first request, one knows nothing of the other', { skip: expect.mcp === true ? false : expect.mcp }, async () => {
      const ro = make('read-only', true);
      const calls = () => (existsSync(mcpLog) ? readFileSync(mcpLog, 'utf8').trim().split('\n').length : 0);
      const said = new Map<string, string>();
      ro.on('event', (sid, e) => { if (e.type === 'text') said.set(sid, (said.get(sid) ?? '') + e.text); });
      try {
        await ro.start();
        const ids: string[] = [];
        for (let i = 0; i < 3; i++) {
          ids.push((await ro.newSession(work, mcpServers)).sessionId);
          await new Promise((r) => setTimeout(r, 2000));
        }
        assert.equal(new Set(ids).size, 3);
        const before = calls();
        const n = mock.log.length;
        assert.deepEqual(await Promise.all(ids.slice(0, 2).map((id, i) => ro.prompt(id, `MCP_CALL conversation-${i}`))), ['end_turn', 'end_turn']);
        assert.equal(await ro.prompt(ids[2]!, 'ping conversation-2'), 'end_turn');
        assert.equal(calls(), before + 2, `each recorded its finding: ${JSON.stringify([...said])}`);
        for (const i of [0, 1, 2]) {
          const mine = mock.log.slice(n).filter((l) => (l.body.tools as unknown[] | undefined)?.length && JSON.stringify(l.body.messages).includes(`conversation-${i}`));
          assert.ok(mine.length, `conversation ${i} asked its model`);
          assert.ok(((mine[0]!.body.tools ?? []) as Array<{ function?: { name?: string } }>).some((t) => /review_comment/.test(t.function?.name ?? '')), `conversation ${i} had the tool from its first request`);
          for (const other of [0, 1, 2].filter((x) => x !== i)) assert.ok(!mine.some((l) => JSON.stringify(l.body.messages).includes(`conversation-${other}`)), `conversation ${i} has nothing of ${other}`);
        }
        assert.match(said.get(ids[2]!) ?? '', /PONG/);
      } finally {
        await ro.close();
      }
    });

    it('its own question to the person comes as questions (their words and options), and the answer reaches it', { skip: expect.questions === true ? false : expect.questions ?? 'it has no question tool of its own' }, async () => {
      const n = asked.length;
      answers.push({ optionId: 'proceed_once', answers: ['Green'] });
      const r = await turn('ASK_QUESTION please');
      assert.equal(r.stop, 'end_turn');
      const q = asked.slice(n).find((a) => a.questions);
      assert.ok(q, `asked as questions: ${JSON.stringify(asked.slice(n).map((a) => a.step.title))}`);
      assert.deepEqual(q.questions!.map((x) => [x.question, x.header, x.options.map((o) => o.label)]), [['Which colour should the button be?', 'Colour', ['Blue', 'Green']]]);
      assert.match(r.said, /GOT BACK: [\s\S]*colour[\s\S]*Green/i, r.said);
      assert.doesNotMatch(r.said, /No valid answers|declined/);
    });

    it('after a restart it resumes the session and remembers the earlier messages', async () => {
      await rt.close();
      rt = make();
      const replay: AgentEvent[] = [];
      rt.on('event', (_sid, e) => { events.push(e); replay.push(e); });
      await rt.start();
      assert.equal(rt.canLoad, true);
      await rt.loadSession(sessionId, work, mcpServers);
      assert.ok(replay.some((e) => e.type === 'user' && /ping/.test(e.text)), 'the history is replayed');
      const r = await turn('RECALL what I said first');
      assert.match(r.said, /I REMEMBER ping/);
    });

    it('asks the model nothing beside the work (no suggestions of what to write next, no notes for a memory of its own)', { skip: expect.sideRequests ? false : 'nothing known to look for' }, async () => {
      // what runs in the background after a turn has had the time of the tests since
      await new Promise((r) => setTimeout(r, 1500));
      const side = mock.log.filter((r) => expect.sideRequests!.test(JSON.stringify(r.body.messages ?? '')));
      assert.equal(mock.log.length > 5, true, 'the work asked the model');
      assert.deepEqual(side.map((r) => JSON.stringify(r.body.messages).match(expect.sideRequests!)?.[0]), [], `${side.length} requests beside the work`);
    });

    it('writes nothing of its own into the project (its .git included) or the user\'s home', () => {
      const proj = readdirSync(work).sort();
      assert.deepEqual(proj, ['.git', 'README.md', 'hello.txt', 'ran.txt']);
      const added = gitFiles().filter((f) => !gitBefore.includes(f));
      assert.deepEqual(added, [], `the agent wrote into .git: ${added.join(', ')}`);
      // empty folders do not count (a runtime may create %APPDATA% under the home it is given); files do
      const homeFiles = readdirSync(userHome, { recursive: true }).map(String).filter((f) => statSync(join(userHome, f)).isFile())
        // PowerShell's own caches when the agent's command runs in it on Windows: the command's, not the agent's
        .filter((f) => !/^AppData[\\/]Local[\\/]Microsoft[\\/](Windows[\\/])?PowerShell[\\/]/.test(f));
      assert.deepEqual(homeFiles, [], `the user's home got: ${homeFiles.slice(0, 10).join(', ')}`);
    });

    it('reaches nothing outside the machine: every attempt is refused by the fence', () => {
      const hosts = [...new Set(fence.hits.map((h) => h.host))].sort();
      assert.deepEqual(hosts, [...expect.fenceHosts].sort());
    });
  });
}
