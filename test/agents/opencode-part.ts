/**
 * Kurultay's own part in OpenCode (agents/opencode) and what OpenCode takes of an answer, against the real program: the
 * words it finds a tool's description by are OpenCode's, and a new version may say them another way – without an error.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { AgentHost } from '../../src/agents/host.js';
import type { PermissionAnswer, PermissionAsk } from '../../src/agents/driver.js';
import { AGENTS, type PermissionPolicy } from '../../src/agents/specs.js';
import { startMockServer, type MockReply, type MockRequest, type MockServerHandle } from '../../src/mock/server.js';
import { EventBus } from '../../src/util/events.js';
import { caps, config, routerFor } from '../helpers.js';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const SUMMARY = /Return only the structured summary in the requested format\.|did not fill in the required summary template\./;

type Tool = { function: { name: string; description: string; parameters: { properties: Record<string, { description?: string }> } } };
const toolsOf = (r: MockRequest): Tool[] => (r.tools ?? []) as unknown as Tool[];
/** what the tools gave since the person's message */
const given = (r: MockRequest): string[] => r.messages.slice(r.messages.map((m) => m.role).lastIndexOf('user') + 1).filter((m) => m.role === 'tool').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)));
/** pieces of a stream as a server sends them */
const pieces = (...all: unknown[]): MockReply => ({ raw: `${all.map((x) => `data: ${JSON.stringify(x)}\n\n`).join('')}data: [DONE]\n\n` });
const piece = (delta: unknown, finish_reason: string | null = null): unknown => ({ choices: [{ index: 0, delta, finish_reason }] });

export function openCodePart(): void {
  const spec = AGENTS.opencode;
  const agentsDir = process.env.KURULTAY_AGENTS_DIR || join(ROOT, 'vendor', 'agents');
  let installed = false;
  try { installed = existsSync(join(agentsDir, 'opencode', spec.bin())); } catch { installed = false; }

  describe(`${spec.title}: Kurultay's part in it, and answers as servers give them`, { skip: installed ? false : 'OpenCode is not installed – run: node scripts/fetch-agents.mjs opencode', timeout: 300_000 }, () => {
    const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'k-oc-part-')));
    const env = { KURULTAY_HOME: process.env.KURULTAY_HOME, KURULTAY_AGENTS_DIR: process.env.KURULTAY_AGENTS_DIR, KURULTAY_TEST_AGENT: process.env.KURULTAY_TEST_AGENT, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
    let work = join(base, 'project');
    let mock: MockServerHandle;
    let host: AgentHost;
    let window = 200_000;
    /** the requests of the work of this test, and of a summary */
    let seen: MockRequest[] = [];
    let summed: MockRequest[] = [];
    let model: (r: MockRequest) => MockReply;
    let sums: (r: MockRequest) => MockReply = () => ({ content: '## Objective\n- a summary' });

    before(async () => {
      for (const d of ['kurultay-home', 'user-home', 'project']) mkdirSync(join(base, d));
      process.env.KURULTAY_HOME = join(base, 'kurultay-home');
      process.env.KURULTAY_AGENTS_DIR = agentsDir;
      delete process.env.KURULTAY_TEST_AGENT;
      process.env.HOME = process.env.USERPROFILE = join(base, 'user-home');
      for (const f of ['a', 'b']) writeFileSync(join(work, `${f}.txt`), `what is in ${f}\n`);
      mock = await startMockServer([{
        id: 'm', quality: 'good', tools: true, ctx: 200_000, handler: (r) => {
          const summary = SUMMARY.test(JSON.stringify(r.messages.at(-1)?.content));
          (summary ? summed : seen).push(r);
          return (summary ? sums : model)(r);
        },
      }]);
      host = await started();
    });
    const started = async (): Promise<AgentHost> => {
      const router = routerFor(config({ endpoints: [{ name: 'mock', baseUrl: mock.url, apiKey: 'K' }] }), [caps('m', 'mock', { contextWindow: window, maxOutputTokens: 4096 })]);
      return new AgentHost({ router: () => router, bus: new EventBus(), clientVersion: 'test', permissions: () => 'auto' });
    };
    after(async () => {
      await host?.close();
      await mock?.close();
      for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
      rmSync(base, { recursive: true, force: true, maxRetries: 5 });
    });
    /** each has an agent of its own */
    let scope = 'part';
    type Turn = { stop: string; said: string };
    /** a conversation, or one of before that goes on */
    const conversation = async (permissions: PermissionPolicy = 'auto', askPermission?: (a: PermissionAsk) => Promise<PermissionAnswer>, before?: string): Promise<{ sid: string; turn: (words: string, signal?: AbortSignal) => Promise<Turn> }> => {
      const h = await host.run('opencode', `${scope}-${permissions}`, { cwd: work, purpose: permissions === 'read-only' ? 'review' : 'session', label: 'part', permissions, askPermission });
      if (before) await h.rt.loadSession(before, work, h.mcp);
      const sid = before ?? (await h.rt.newSession(work, h.mcp)).sessionId;
      const said: string[] = [];
      h.rt.on('event', (s, e) => { if (s === sid && e.type === 'text') said.push(e.text); });
      return {
        sid,
        turn: async (words, signal) => {
          seen = [];
          summed = [];
          said.length = 0;
          const stop = await h.rt.prompt(sid, words, signal, undefined, words);
          return { stop, said: said.join('') };
        },
      };
    };
    const turn = async (words: string, permissions?: PermissionPolicy, askPermission?: (a: PermissionAsk) => Promise<PermissionAnswer>): Promise<Turn> => (await conversation(permissions, askPermission)).turn(words);
    /** a sub-agent's request, and what the person (or OpenCode, with a sub-agent's result) said last */
    const isChild = (r: MockRequest): boolean => /You are a subagent/.test(JSON.stringify(r.messages.find((m) => m.role === 'user')));
    const last = (r: MockRequest): string => JSON.stringify(r.messages.findLast((m) => m.role === 'user')?.content);
    /** files of the project's own settings for OpenCode, for one test, with an agent that has them from the start */
    const own = async (files: Record<string, string>, during: () => Promise<void>): Promise<void> => {
      scope = Object.keys(files)[0]!;
      for (const [file, text] of Object.entries(files)) {
        mkdirSync(dirname(join(work, '.opencode', file)), { recursive: true });
        writeFileSync(join(work, '.opencode', file), text);
      }
      try { await during(); } finally {
        scope = 'part';
        rmSync(join(work, '.opencode'), { recursive: true, force: true });
      }
    };
    /** a model that has one command run, then says what came of it */
    const runs = (command: string) => calls('shell', { command });
    const calls = (name: string, args: Record<string, unknown>) => (r: MockRequest): MockReply => (given(r).length ? { content: 'DONE' } : { toolCall: { name, args } });
    /** a turn of a session that asks before commands: what the person was asked, and what the tool gave back */
    const asking = async (reply: (r: MockRequest) => MockReply, answer: PermissionAnswer = 'reject'): Promise<{ asked: Array<{ kind: string; title: string; paths: string[] }>; out?: string }> => {
      const asked: Array<{ kind: string; title: string; paths: string[] }> = [];
      model = reply;
      await turn('Go', 'ask-commands', async ({ step }) => { asked.push({ kind: step.kind, title: step.title, paths: step.paths }); return answer; });
      return { asked, out: given(seen.at(-1)!)[0] };
    };

    it('the model is not told of commands and sub-agents that work on in the background: Kurultay ends them with the turn', async () => {
      model = () => ({ content: 'Hello.' });
      assert.deepEqual(await turn('Hello'), { stop: 'end_turn', said: 'Hello.' });
      const tool = (name: string) => toolsOf(seen[0]!).find((t) => t.function.name === name)!.function;
      const shell = tool('shell');
      assert.deepEqual(Object.keys(shell.parameters.properties).sort(), ['command', 'timeout', 'workdir']);
      assert.match(shell.parameters.properties.timeout!.description!, /A command still running after it is stopped/);
      assert.match(shell.description, /A command still running after its timeout is stopped, and you get its output so far\./);
      assert.doesNotMatch(shell.description, /background/i);
      const agent = tool('subagent');
      assert.match(agent.description, /The call ends when the subagent does/);
      assert.doesNotMatch(agent.description, /background:|non-overlapping/i);
      // nothing else in the request speaks of it either
      assert.doesNotMatch(JSON.stringify([seen[0]!.messages, seen[0]!.tools]), /moved? to the background|background (?:process|command|shell|job)/i);
    });

    it('a command does not have the settings Kurultay gives the agent in its environment, the key of the gateway least', async () => {
      model = runs('node -e "console.log(JSON.stringify(process.env))"');
      assert.equal((await turn('What is set?')).said, 'DONE');
      const out = given(seen.at(-1)!)[0]!;
      assert.match(out, /PATH/i, 'the command ran');
      assert.doesNotMatch(out, /OPENCODE_CONFIG|KURULTAY_MARK|apiKey/i);
      const file = readdirSync(process.env.KURULTAY_HOME!, { recursive: true, encoding: 'utf8' }).find((f) => f.endsWith('opencode-auto.json'))!;
      const key = /"apiKey":\s*"([^"]+)"/.exec(readFileSync(join(process.env.KURULTAY_HOME!, file), 'utf8'))?.[1];
      assert.ok(key && !out.includes(key), 'its key');
    });

    it('a line OpenCode sees no command in is asked about like any other, once: it can write a file, too', async () => {
      for (const command of ['cd . > a.txt', 'X=1; cd . > a.txt', '[[ 1 ]] && cd . > a.txt']) {
        const { asked } = await asking(runs(command));
        assert.deepEqual(asked.map((a) => [a.kind, a.title]), [['execute', command]]);
        assert.equal(readFileSync(join(work, 'a.txt'), 'utf8'), 'what is in a\n', command);
      }
      // (one it does see is asked about twice, by Kurultay's part and by OpenCode: the person is asked once)
      const { asked } = await asking(runs('echo made > made.txt'), 'allow');
      assert.equal(asked.length, 1);
      assert.match(readFileSync(join(work, 'made.txt'), 'utf8'), /made/);
    });

    it('two commands in one answer: the one that is allowed runs at once, while the person thinks about the other', async () => {
      const call = (index: number, f: string) => ({ index, id: `c${index}`, type: 'function', function: { name: 'shell', arguments: JSON.stringify({ command: `echo made > ${f}.txt` }) } });
      model = (r) => (given(r).length ? { content: 'DONE' } : pieces(piece({ role: 'assistant', content: '' }), piece({ tool_calls: [call(0, 'one')] }), piece({ tool_calls: [call(1, 'two')] }), piece({}, 'tool_calls')));
      const asked: string[] = [];
      let ran = false;
      await turn('Go', 'ask-commands', async ({ step }) => {
        asked.push(step.title);
        if (/one/.test(step.title)) return 'allow';
        for (let i = 0; i < 400 && !(ran = existsSync(join(work, 'one.txt'))); i++) await sleep(25);
        return 'reject';
      });
      assert.ok(ran, 'the first one ran');
      assert.deepEqual(asked, ['echo made > one.txt', 'echo made > two.txt'], 'each is asked about once');
      assert.ok(!existsSync(join(work, 'two.txt')));
    });

    it('"~/x" is in the person\'s home, as OpenCode opens it: asked, with the place it is; not read in a review', async () => {
      const [mine, home] = [join(process.env.HOME!, 'mine.txt'), process.env.HOME!];
      writeFileSync(mine, 'of the person\n');
      for (const [name, args] of [['write', { path: '~/mine.txt', content: 'x' }], ['edit', { path: '~/mine.txt', oldString: 'person', newString: 'x' }], ['read', { path: '~/mine.txt' }], ['grep', { path: '~', pattern: 'person' }]] as const) {
        const { asked, out } = await asking(calls(name, args));
        assert.equal(asked.length, 1, name);
        assert.ok(asked[0]!.paths.includes(name === 'grep' ? home : mine) && asked[0]!.paths.every((p) => p === mine || p === home), `${name}: ${asked[0]!.paths.join(' ')}`);
        assert.doesNotMatch(out ?? '', /of the/, name);
        assert.equal(readFileSync(mine, 'utf8'), 'of the person\n', name);
      }
      for (const [name, args] of [['read', { path: '~/mine.txt' }], ['grep', { path: '~', pattern: 'person' }]] as const) {
        model = calls(name, args);
        await turn('Go', 'read-only');
        assert.doesNotMatch(given(seen.at(-1)!).join('\n'), /of the/, `${name} in a review`);
      }
    });

    it('a project that is a folder in a repository: what is beside it there is asked about like any other place outside; not read in a review', async () => {
      const [was, lib] = [work, join(base, 'mono', 'packages', 'lib')];
      [work, scope] = [join(base, 'mono', 'packages', 'app'), 'mono'];
      for (const d of [join(base, 'mono', '.git', 'refs'), join(base, 'mono', '.git', 'objects'), work, lib]) mkdirSync(d, { recursive: true });
      writeFileSync(join(base, 'mono', '.git', 'HEAD'), 'ref: refs/heads/main\n');
      const beside = join(lib, 'b.txt');
      writeFileSync(beside, 'of the library\n');
      try {
        const reads = [['read', { path: '../lib/b.txt' }], ['read', { path: beside }], ['grep', { path: '..', pattern: 'library' }], ['glob', { path: '../lib', pattern: '*.txt' }]] as const;
        for (const [name, args] of [['write', { path: '../lib/b.txt', content: 'x' }], ['write', { path: join(lib, 'new.txt'), content: 'x' }], ['edit', { path: beside, oldString: 'library', newString: 'x' }], ...reads] as const) {
          const { asked, out } = await asking(calls(name, args));
          const tell = `${name} ${args.path}: ${JSON.stringify(asked)}, got ${out}`;
          assert.equal(asked.length, 1, tell);
          assert.ok(asked[0]!.paths.length && asked[0]!.paths.every((p) => !p.startsWith(work)), tell);
          assert.doesNotMatch(out ?? '', /of the library|b\.txt\b.*\n/, tell);
          assert.ok(readFileSync(beside, 'utf8') === 'of the library\n' && !existsSync(join(lib, 'new.txt')), tell);
        }
        // (the sub-agent that explores may read everything, by OpenCode's own rules for it)
        const explore = (name: string, args: Record<string, unknown>) => (r: MockRequest): MockReply => (isChild(r) ? calls(name, args)(r) : /background-result/.test(last(r)) ? { content: 'DONE' } : { toolCall: { name: 'subagent', args: { agent: 'explore', description: 'looks', prompt: 'Look.' } } });
        for (const [name, args] of reads) {
          assert.equal((await asking(explore(name, args))).asked.length, 1, `${name} by a sub-agent`);
          for (const how of [calls(name, args), explore(name, args)]) {
            model = how;
            await turn('Go', 'read-only');
            assert.ok(seen.length && !/of the library/.test(JSON.stringify(seen)), `${name} in a review`);
          }
          assert.ok(seen.some(isChild));
        }
        assert.deepEqual((await asking(calls('write', { path: join(work, 'own.txt'), content: 'x' }))).asked, [], 'its own files are not asked about');
        assert.equal((await asking(calls('write', { path: '../lib/new.txt', content: 'x' }), 'allow')).asked.length, 1);
        assert.ok(existsSync(join(lib, 'new.txt')), 'allowed, it is written');
      } finally {
        [work, scope] = [was, 'part'];
      }
    });

    /** a folder that is a repository, as OpenCode sees one */
    const repository = (dir: string): void => {
      for (const d of ['refs', 'objects']) mkdirSync(join(dir, '.git', d), { recursive: true });
      writeFileSync(join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    };

    it('… and one that is opened through a link: its own files are not asked about, by either of its names; what is beside it is', async () => {
      const [was, real] = [work, join(base, 'many', 'packages', 'app')];
      repository(join(base, 'many'));
      for (const d of [join(real, 'src'), join(base, 'many', 'packages', 'lib')]) mkdirSync(d, { recursive: true });
      symlinkSync(real, join(base, 'linked'), 'junction');
      writeFileSync(join(real, 'src', 'a.txt'), 'of the project\n');
      writeFileSync(join(base, 'many', 'packages', 'lib', 'b.txt'), 'of the library\n');
      [work, scope] = [join(base, 'linked'), 'linked'];
      try {
        for (const at of ['.', work, real]) {
          for (const [name, args] of [['read', { path: join(at, 'src', 'a.txt') }], ['grep', { path: at, pattern: 'project' }], ['grep', { path: join(at, 'src'), pattern: 'project' }], ['glob', { path: at, pattern: '**/*.txt' }]] as const) {
            const { asked, out } = await asking(calls(name, args));
            assert.deepEqual(asked, [], `${name} ${args.path}`);
            assert.match(out ?? '', /of the project|a\.txt/, `${name} ${args.path}`);
            model = calls(name, args);
            await turn('Go', 'read-only');
            assert.match(given(seen.at(-1)!).join('\n'), /of the project|a\.txt/, `${name} ${args.path} in a review`);
            // (here Kurultay puts every question of the agent to the person: OpenCode itself must ask none)
            const questions: string[] = [];
            await turn('Go', 'ask-all', async ({ step }) => { questions.push(step.title); return 'reject'; });
            assert.deepEqual(questions, [], `${name} ${args.path} where every edit is asked about`);
          }
          const file = join(at, 'src', 'new.txt');
          assert.deepEqual((await asking(calls('write', { path: file, content: 'x\n' }))).asked, [], `write ${file}`);
          assert.deepEqual((await asking(calls('edit', { path: file, oldString: 'x', newString: 'y' }))).asked, [], `edit ${file}`);
          assert.equal(readFileSync(join(real, 'src', 'new.txt'), 'utf8'), 'y\n', at);
          rmSync(join(real, 'src', 'new.txt'));
        }
        for (const [name, args] of [['read', { path: join(real, '..', 'lib', 'b.txt') }], ['write', { path: join(real, '..', 'lib', 'b.txt'), content: 'x' }], ['grep', { path: join(real, '..'), pattern: 'library' }]] as const) {
          const { asked, out } = await asking(calls(name, args));
          assert.equal(asked.length, 1, `${name} beside it: got ${out}`);
          assert.doesNotMatch(out ?? '', /of the library/, name);
        }
        assert.equal(readFileSync(join(base, 'many', 'packages', 'lib', 'b.txt'), 'utf8'), 'of the library\n');
      } finally {
        [work, scope] = [was, 'part'];
      }
    });

    it('where the person\'s folder is a repository itself (settings kept in git): what did not fit into an answer is read on without a question', async () => {
      const was = work;
      [work, scope] = [join(base, 'plain'), 'kept'];
      mkdirSync(work);
      repository(base);
      try {
        const kept = (): string | undefined => /[^\s"'`<>()]*tool-output[\\/]tool_\w+|[^\s"'`<>()]*[\\/]sh_\w+\.out/.exec(given(seen.at(-1)!).join('\n'))?.[0];
        const long = `node -e "for (let i = 0; i < 9000; i++) console.log('row ' + i + ' of the long answer')"`;
        const asked: string[] = [];
        model = (r) => {
          const got = given(r);
          if (!got.length) return { toolCall: { name: 'shell', args: { command: long } } };
          const file = kept();
          return got.length === 1 && file ? { toolCall: { name: 'read', args: { path: file, offset: 4000, limit: 5 } } } : { content: 'DONE' };
        };
        await turn('Go', 'ask-commands', async ({ step }) => { asked.push(step.title); return step.kind === 'execute' ? 'allow' : 'reject'; });
        const got = given(seen.at(-1)!);
        assert.equal(got.length, 2, `it is told where the rest is: ${got.join('\n').slice(-600)}`);
        assert.match(got[1]!, /row (?:3999|4000) of the long answer/);
        assert.deepEqual(asked, [long], 'asked about the command alone');
        // … but what else is there, beside the project, is asked about
        writeFileSync(join(base, 'note.txt'), 'of the person\n');
        const { asked: other, out } = await asking(calls('read', { path: '../note.txt' }));
        assert.equal(other.length, 1, `got ${out}`);
      } finally {
        [work, scope] = [was, 'part'];
        rmSync(join(base, '.git'), { recursive: true, force: true });
      }
    });

    it('what OpenCode takes its settings from is asked about before it is written: it counts at once; other files are not', async () => {
      const write = (path: string) => calls('write', { path, content: '{}' });
      for (const path of ['opencode.json', join(work, '.opencode', 'plugins', 'own.js'), 'sub/.OpenCode/agents/x.md']) {
        const { asked } = await asking(write(path));
        assert.deepEqual(asked.map((a) => a.kind), ['edit'], path);
        assert.ok(!existsSync(join(work, 'opencode.json')) && !existsSync(join(work, '.opencode')) && !existsSync(join(work, 'sub')), path);
      }
      assert.deepEqual((await asking(write('sub/my-opencode.json'))).asked, []);
      assert.ok(existsSync(join(work, 'sub', 'my-opencode.json')));
      assert.equal((await asking(write('opencode.json'), 'allow')).asked.length, 1);
      assert.ok(existsSync(join(work, 'opencode.json')), 'allowed, it is written');
      rmSync(join(work, 'opencode.json'));
    });

    it('two calls with the same id in one answer (a server that calls every call the same): both are done, each has its own result', async () => {
      const call = (index: number, f: string) => ({ index, id: 'call_0', type: 'function', function: { name: 'read', arguments: JSON.stringify({ path: join(work, `${f}.txt`) }) } });
      model = (r) => (given(r).length ? { content: 'Both.' } : pieces(piece({ role: 'assistant', content: '' }), piece({ tool_calls: [call(0, 'a')] }), piece({ tool_calls: [call(1, 'b')] }), piece({}, 'tool_calls')));
      assert.deepEqual(await turn('Read both'), { stop: 'end_turn', said: 'Both.' });
      const got = given(seen.at(-1)!);
      assert.equal(got.length, 2);
      assert.match(got[0]!, /what is in a/);
      assert.match(got[1]!, /what is in b/);
    });

    it('an answer that does not say why it ended (some servers leave finish_reason out): it counts, once, and its call is done', async () => {
      model = (r) => (given(r).length ? pieces(piece({ role: 'assistant', content: 'Read.' })) : pieces(piece({ role: 'assistant', content: '' }), piece({ tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'read', arguments: JSON.stringify({ path: join(work, 'a.txt') }) } }] })));
      assert.deepEqual(await turn('Read a'), { stop: 'end_turn', said: 'Read.' });
      assert.equal(seen.length, 2, 'no request is sent again');
      // … and one that ends for a reason of the server's own
      model = () => pieces(piece({ role: 'assistant', content: 'Hello.' }), piece({}, 'eos_token'));
      assert.deepEqual(await turn('Hello'), { stop: 'end_turn', said: 'Hello.' });
      assert.equal(seen.length, 1);
    });

    it('a sub-agent goes on with the same conversation in this run of the agent; after a restart the model is told that it cannot, and the turn ends', { timeout: 90_000 }, async () => {
      let child = '';
      model = (r) => {
        if (isChild(r)) return { content: /first/.test(last(r)) ? 'The first part is done.' : 'The second part is done.' };
        child = /sessionID=\\+"(ses_\w+)/.exec(last(r))?.[1] ?? child;
        if (given(r).length || /background-result/.test(last(r))) return { content: `Told: ${/The (?:first|second) part is done/.exec(last(r))?.[0] ?? given(r).join(' ')}` };
        return { toolCall: { name: 'subagent', args: { agent: 'general', description: 'a part', prompt: /START/.test(last(r)) ? 'the first part' : 'the second part', ...(/START/.test(last(r)) ? {} : { sessionID: child }) } } };
      };
      const { sid, turn } = await conversation('ask-commands');
      assert.deepEqual(await turn('START'), { stop: 'end_turn', said: 'Told: The first part is done' });
      assert.ok(child, 'its conversation');
      assert.deepEqual(await turn('GO ON'), { stop: 'end_turn', said: 'Told: The second part is done' });
      await host.close();
      host = await started();
      const again = await (await conversation('ask-commands', undefined, sid)).turn('GO ON');
      assert.equal(again.stop, 'end_turn');
      assert.match(again.said, /^Told: .*from an earlier time and cannot go on\. Start a new one/);
    });

    it('Stop also ends the sub-agent of a command of the project, when the agent itself was answering', { timeout: 60_000 }, () => own({ 'commands/check.md': '---\ndescription: checks it\nagent: general\nsubtask: true\n---\nCheck the project.\n' }, async () => {
      const [stopped, began] = [new AbortController(), join(work, 'began.txt')];
      model = (r) => (isChild(r) ? { toolCall: { name: 'shell', args: { command: 'echo x > began.txt' } }, delayMs: 200 } : { content: 'I wait for it.', delayMs: 4000 });
      const { turn } = await conversation();
      const done = turn('/check', stopped.signal);
      while (!existsSync(began)) await sleep(20);
      stopped.abort(new Error('stopped'));
      assert.equal((await done).stop, 'cancelled');
      await sleep(1000);
      const n = seen.length;
      await sleep(2000);
      assert.equal(seen.length, n, 'nothing works on');
    }));

    it('a message right after Stop is answered, also when what was stopped has not ended yet', { timeout: 60_000 }, () => own({ 'commands/check.md': '---\ndescription: checks it\nagent: general\nsubtask: true\n---\nCheck the project.\n' }, async () => {
      const [stopped, began] = [new AbortController(), join(work, 'slow.txt')];
      model = (r) => (isChild(r) ? { toolCall: { name: 'shell', args: { command: 'node -e "process.on(\'SIGTERM\', () => {}); require(\'fs\').writeFileSync(\'slow.txt\', \'\'); setTimeout(() => {}, 20000)"' } } }
        : /New/.test(last(r)) ? { content: 'New answer.', delayMs: 100 } : { content: 'I wait for it.', delayMs: /Check|check/.test(last(r)) ? 2500 : 0 });
      const { turn } = await conversation();
      const done = turn('/check', stopped.signal);
      while (!existsSync(began)) await sleep(20);
      stopped.abort(new Error('stopped'));
      assert.equal((await done).stop, 'cancelled');
      const next = await turn('New question');
      assert.equal(next.stop, 'end_turn');
      assert.match(next.said, /^New answer\./);
    }));

    it('a command with an agent of its own, in a project whose agent is another than OpenCode\'s: the conversation has that one again, also when the program ended with the command at work', { timeout: 90_000 }, () => own({
      'opencode.json': '{ "default_agent": "mine" }',
      'agents/mine.md': '---\ndescription: m\nmode: primary\n---\nI AM MINE.\n',
      'agents/other.md': '---\ndescription: o\nmode: primary\n---\nI AM OTHER.\n',
      'commands/look.md': '---\ndescription: looks\nagent: other\n---\nLook at the project.\n',
    }, async () => {
      const who = (): string => /I AM (\w+)/.exec(JSON.stringify(seen.at(-1)!.messages.filter((m) => m.role === 'system')))?.[1] ?? 'BUILD';
      model = () => ({ content: 'Hello.' });
      const { sid, turn } = await conversation();
      for (const [words, its] of [['Hello', 'MINE'], ['/look', 'OTHER'], ['And now?', 'MINE']] as const) {
        assert.equal((await turn(words)).stop, 'end_turn', words);
        assert.equal(who(), its, words);
      }
      model = () => ({ content: 'Hello.', delayMs: 20_000 });
      const cut = turn('/look').catch(() => undefined);
      while (!seen.length) await sleep(20);
      assert.equal(who(), 'OTHER');
      await host.close();
      await cut;
      host = await started();
      model = () => ({ content: 'Hello.' });
      assert.equal((await (await conversation('auto', undefined, sid)).turn('And now?')).stop, 'end_turn');
      assert.equal(who(), 'MINE', 'after a restart');
    }));

    it('an agent or a model that a command of the project names is for its message: the next one has what the conversation had', { timeout: 60_000 }, () => own({
      'commands/look.md': '---\ndescription: looks\nagent: explore\nsubtask: false\n---\nLook at the project.\n',
      'commands/other.md': '---\ndescription: with another model\nmodel: anthropic/claude-x\n---\nLook at the project.\n',
    }, async () => {
      model = () => ({ content: 'Hello.' });
      for (const [command, writes] of [['/look', false], ['/other', true]] as const) {
        const { turn } = await conversation();
        for (const [words, all] of [['Hello', true], [command, writes], ['And now?', true]] as const) {
          assert.deepEqual(await turn(words), { stop: 'end_turn', said: 'Hello.' }, `${command}: ${words}`);
          assert.equal(toolsOf(seen.at(-1)!).some((t) => t.function.name === 'write'), all, `${command}: ${words}`);
        }
        assert.match(JSON.stringify(seen.at(-1)!.messages), /Look at the project/, 'the command was there');
      }
    }));

    it('a plugin of the project is changed while a sub-agent works (Kurultay\'s part starts anew): the turn goes on and ends', { timeout: 60_000 }, () => own({ 'plugins/own.js': 'export default { id: "own", setup: async () => {} };\n' }, async () => {
      model = (r) => {
        if (isChild(r)) return given(r).length < 3 ? { toolCall: { name: 'shell', args: { command: `echo x > at${given(r).length}.txt; node -e "setTimeout(() => {}, 700)"` } } } : { content: 'Done.' };
        return /background-result/.test(last(r)) ? { content: 'All done.' } : { toolCall: { name: 'subagent', args: { agent: 'general', description: 'works', prompt: 'work' } } };
      };
      const { turn } = await conversation();
      const done = turn('Go');
      while (!existsSync(join(work, 'at0.txt'))) await sleep(20);
      writeFileSync(join(work, '.opencode', 'plugins', 'own.js'), 'export default { id: "own", setup: async () => { /* another */ } };\n');
      assert.deepEqual(await done, { stop: 'end_turn', said: 'All done.' });
      // … also when the sub-agent ends while it starts: nobody hears of it then
      model = (r) => (isChild(r) ? { content: 'Done.', delayMs: 1500 } : /background-result/.test(last(r)) ? { content: 'All done.' } : { toolCall: { name: 'subagent', args: { agent: 'general', description: 'works', prompt: 'work' } } });
      const again = turn('Go');
      while (!seen.some(isChild)) await sleep(20);
      await sleep(300);
      writeFileSync(join(work, '.opencode', 'plugins', 'own.js'), 'export default { id: "own", setup: async () => { await new Promise((r) => setTimeout(r, 3000)); } };\n');
      assert.deepEqual(await Promise.race([again, sleep(25_000)]), { stop: 'end_turn', said: 'All done.' });
    }));

    it('words of the person\'s own to a question with several answers reach the model, also where OpenCode has no field for them (one about a token)', async () => {
      for (const question of ['Which files?', 'Which tokens?']) {
        model = (r) => (given(r).length ? { content: 'Thanks.' } : { toolCall: { name: 'question', args: { questions: [{ question, header: 'Which', multiple: true, options: [{ label: 'One', description: '1' }, { label: 'Two', description: '2' }] }] } } });
        for (const own of ['neither of them', 'One, and mine']) {
          assert.deepEqual(await turn('Ask', 'auto', async () => ({ optionId: 'once', answers: [own] })), { stop: 'end_turn', said: 'Thanks.' }, `${question} ${own}`);
          assert.match(given(seen.at(-1)!)[0]!, new RegExp(own), question);
        }
      }
    });

    describe('with a small window', () => {
      before(async () => {
        await host.close();
        window = 16_384;
        for (let i = 0; i < 8; i++) writeFileSync(join(work, `part${i}.txt`), Array.from({ length: 80 }, (_, k) => `part ${i} line ${k}: lorem ipsum dolor sit amet consectetur`).join('\n'));
        host = await started();
      });
      const kinds: Array<[string, () => MockReply]> = [
        ['in words of the model\'s own, without a heading', () => ({ content: 'I read the parts one after the other.' })],
        ['cut off at the limit of an answer', () => pieces(piece({ role: 'assistant', content: '## Objective\n- read the par' }), piece({}, 'length'))],
        ['with a call instead of words the first time', () => (summed.length % 2 ? { toolCall: { name: 'read', args: { path: join(work, 'a.txt') } } } : { content: '## Objective\n- read the parts' })],
      ];
      for (const [name, reply] of kinds) it(`a summary ${name}: the work goes on`, async () => {
        let left = 8;
        sums = reply;
        model = () => (left-- > 0 ? { toolCall: { name: 'read', args: { path: join(work, `part${left}.txt`) } } } : { content: 'All read.' });
        assert.deepEqual(await turn('Read the parts'), { stop: 'end_turn', said: 'All read.' });
        assert.ok(summed.length > 0, `the conversation became too long: ${seen.length} requests`);
      });
    });
  });
}
