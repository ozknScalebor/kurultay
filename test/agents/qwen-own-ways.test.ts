/**
 * What Qwen Code does by itself and Kurultay has to go along with, against the real program: each of these was found by
 * reading what a new version of it had changed (0.34 to 0.36.1), and none of them is a promise of its own – the next
 * version may word or do it another way, and this says so then.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { AgentEvent, PermissionAsk } from '../../src/agents/driver.js';
import { AgentHost, type McpStdio, type RunHandle } from '../../src/agents/host.js';
import { jiraAgentRun, STALLED_NOTE } from '../../src/agents/jira-run.js';
import { AGENTS, endedTalk } from '../../src/agents/specs.js';
import { startMockServer, type MockReply, type MockRequest, type MockServerHandle } from '../../src/mock/server.js';
import { EventBus } from '../../src/util/events.js';
import { caps, config, routerFor } from '../helpers.js';

const agentsDir = process.env.KURULTAY_AGENTS_DIR || join(fileURLToPath(new URL('../../..', import.meta.url)), 'vendor', 'agents');
const chunks = join(agentsDir, 'qwen', 'node_modules', '@qwen-code', 'qwen-code', 'chunks');
const installed = (() => { try { return existsSync(join(agentsDir, 'qwen', AGENTS.qwen.bin())); } catch { return false; } })();
/** (what Qwen Code puts before the person's words, in one message with them) */
const own = (t: string): string => t.replace(/<(system-reminder|task-notification)>[\s\S]*?<\/\1>/g, '').trim();
const wordsOf = (m: { content: unknown } | undefined): string => (typeof m?.content === 'string' ? m.content : ((m?.content ?? []) as Array<{ text?: string }>).map((p) => p.text ?? '').join('\n'));

describe('Qwen Code\'s own ways', { skip: installed ? false : 'Qwen Code is not installed – run: node scripts/fetch-agents.mjs qwen', timeout: 500_000 }, () => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'k-qwen-ways-')));
  const env = { KURULTAY_HOME: process.env.KURULTAY_HOME, KURULTAY_AGENTS_DIR: process.env.KURULTAY_AGENTS_DIR, KURULTAY_TEST_AGENT: process.env.KURULTAY_TEST_AGENT, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, QWEN_ENGINE: process.env.QWEN_ENGINE, QWEN_RUNTIME_DIR: process.env.QWEN_RUNTIME_DIR };
  let mock: MockServerHandle;
  let host: AgentHost;
  const bus = new EventBus();
  let n = 0;
  /** what the model does, by how many steps the turn has had; every request with tools it got */
  let script: (step: number, req: MockRequest, last: string) => MockReply = () => ({ content: 'ok' });
  let seen: MockRequest[] = [];

  before(async () => {
    for (const d of ['kurultay-home', 'user-home']) mkdirSync(join(base, d));
    process.env.KURULTAY_HOME = join(base, 'kurultay-home');
    process.env.KURULTAY_AGENTS_DIR = agentsDir;
    delete process.env.KURULTAY_TEST_AGENT;
    process.env.HOME = process.env.USERPROFILE = join(base, 'user-home');
    // what the person set for a Qwen Code of their own: an engine the package does not have (it ended at once with it), another place for its records
    process.env.QWEN_ENGINE = 'next';
    process.env.QWEN_RUNTIME_DIR = join(base, 'of-the-person');
    const handler = (req: MockRequest): MockReply => {
      const at = req.messages.map((m) => m.role).lastIndexOf('assistant');
      if (!req.tools?.length && !/Tool use has ended/.test(req.messages.slice(at + 1).map(wordsOf).join('\n'))) return { content: 'Title' };
      seen.push(req);
      const from = req.messages.map((m) => m.role === 'user' && !!own(wordsOf(m))).lastIndexOf(true);
      return script(req.messages.slice(from + 1).filter((m) => m.role === 'tool').length, req, wordsOf(req.messages.at(-1)));
    };
    mock = await startMockServer([{ id: 'm1', quality: 'good', tools: true, ctx: 131_072, handler }]);
    const router = routerFor(config({ endpoints: [{ name: 'mock', baseUrl: mock.url, apiKey: 'K' }] }), [caps('m1', 'mock', { contextWindow: 131_072 })]);
    host = new AgentHost({ router: () => router, bus, clientVersion: 'test' });
  });
  after(async () => {
    await host?.close();
    await mock?.close();
    for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  const call = (name: string, args: Record<string, unknown>): MockReply => ({ content: '', toolCall: { name, args } });
  const shell = (command: string, more: Record<string, unknown> = {}): MockReply => call('run_shell_command', { command, description: 'x', is_background: false, ...more });
  const project = (): string => {
    const work = join(base, `place-${++n}`, 'project (1)');
    mkdirSync(join(dirname(work), 'beside'), { recursive: true });
    mkdirSync(work);
    writeFileSync(join(work, 'a.txt'), 'a\n');
    writeFileSync(join(dirname(work), 'beside', 'secret-name.txt'), 'x\n');
    execFileSync('git', ['init', '-q'], { cwd: work });
    return work;
  };
  /** a session in a new project: what the agent says to a message, how the turn ended, and its events */
  const session = async (o: { permissions?: 'auto' | 'ask-commands' | 'read-only'; /** beside another one in the same project */ second?: boolean; ask?: (a: PermissionAsk) => 'allow' | 'reject'; mcpServers?: McpStdio[] } = {}, work = project()) => {
    const h: RunHandle = await host.run('qwen', `session-${n}${o.second ? '-second' : ''}`, { cwd: work, purpose: 'session', label: `s-${n}`, permissions: o.permissions ?? 'auto', mcpServers: o.mcpServers, ...(o.ask ? { askPermission: async (a: PermissionAsk) => o.ask!(a) } : {}) });
    host.pin(h, 'm1@mock');
    host.active(h, true);
    const sid = (await h.rt.newSession(work, h.mcp)).sessionId;
    const say = async (words: string) => {
      const evs: AgentEvent[] = [];
      const hear = (id: string, e: AgentEvent) => void (id === sid && evs.push(e));
      h.rt.on('event', hear);
      const stop = await h.rt.prompt(sid, words).catch((e: Error) => e.message);
      h.rt.off('event', hear);
      return { stop, evs, said: evs.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('') };
    };
    return { work, h, sid, say };
  };
  const jira = async (work: string, onEvent: (e: AgentEvent) => void = () => undefined, mcpServers?: McpStdio[]) => jiraAgentRun({ host, mcpServers, agent: 'qwen', root: work, task: 'Make the tests pass.', label: `jira:W-${n}`, model: { key: 'm1@mock', model: 'm1' }, guidance: { text: '', readRoots: [], skills: [] }, signal: AbortSignal.timeout(100_000), onEvent });
  /** (what Kurultay told it of a refused step names the place) */
  const unsaid = (answer: string | undefined): string => String(answer).replace(/\[Kurultay\].*/s, '');
  /** do the chunks of the package say this: what Kurultay looks for is still worded so */
  const says = (re: RegExp): boolean => readdirSync(chunks).some((f) => f.endsWith('.js') && re.test(readFileSync(join(chunks, f), 'utf8')));

  it('starts with the person\'s own settings of another Qwen Code in the environment; its advice to work with several sub-agents at once is not in what the model is told', async () => {
    script = () => ({ content: 'Hello.' });
    seen = [];
    const { say } = await session();
    assert.deepEqual([(await say('Hello')).said, existsSync(process.env.QWEN_RUNTIME_DIR!)], ['Hello.', false]);
    const system = wordsOf(seen[0]!.messages[0]);
    assert.equal(seen[0]!.messages[0]!.role, 'system');
    assert.ok(system.length > 2000, 'the rest of it is there');
    assert.doesNotMatch(system, /Task Orchestration|Proactively parallelize/);
    assert.ok(says(/- \*\*Task Orchestration:\*\* Proactively parallelize /), 'its package words it in another way now: src/agents/gateway.ts (IN_PARALLEL)');
  });

  it('a work nobody watches whose tools it took away for doing the same again and again is not over: it is told once to go on, with its tools', async () => {
    const work = project();
    const told: number[] = [];
    script = (step, req, last) => {
      if (!req.tools?.length) return { content: 'The tests fail, I cannot go on.' };
      if (last.includes(STALLED_NOTE) || told.length) {
        told.push(step);
        return step ? { content: 'They pass now.' } : call('write_file', { file_path: join(work, 'fixed.txt'), content: 'x\n' });
      }
      return shell('node -e "process.exit(2)"');
    };
    bus.history.length = 0;
    const r = await jira(work);
    assert.deepEqual([r.status, r.answer], ['completed', 'The tests fail, I cannot go on.\n\nThey pass now.']);
    assert.ok(existsSync(join(work, 'fixed.txt')));
    assert.deepEqual(told, [0, 1]);
    assert.equal(bus.history.filter((e) => e.type === 'llm.repeated').length, 1);
  });

  it('a search by name that leaves the folder: refused where nobody watches, asked with its place in a session; one inside is free', async () => {
    const LOOKS = '../beside/*.txt';
    const look = (pattern: string, more: object = {}) => (step: number, req: MockRequest, last: string): MockReply => (step || !req.tools?.length || last.startsWith('[Kurultay]') ? { content: `end ${last.slice(0, 2000)}` } : call('glob', { pattern, ...more }));
    const review = await session({ permissions: 'read-only' });
    // (also from a folder it names, and written so that it does not look like it)
    for (const [pattern, more] of [[LOOKS, {}], [LOOKS, { path: '.' }], ['../../beside/*.txt', { path: 'sub' }], [join(dirname(review.work), 'beside', '*.txt').replace(/\\/g, '/'), { path: 'sub' }], ['[.][.]/beside/*.txt', {}], ['.{.,x}/beside/*.txt', { path: '.' }], [`{${join(dirname(review.work), 'beside').replace(/\\/g, '/')},sub}/*.txt`, { path: '.' }], [`{${join(dirname(review.work), 'beside', '*.txt').replace(/\\/g, '/')},a.txt}`, {}]] as const) {
      script = look(pattern, more);
      const work = project();
      mkdirSync(join(work, 'sub'));
      const refused: string[] = [];
      const r = await jira(work, (e) => { if (e.type === 'refused') refused.push(e.why); });
      assert.equal(refused.length, 1, pattern);
      assert.match(refused[0]!, /nobody watches this work/);
      assert.doesNotMatch(String(r.answer), /secret-name/);
      mkdirSync(join(review.work, 'sub'), { recursive: true });
      assert.doesNotMatch((await review.say('look')).said, /secret-name/, pattern);
    }
    script = look(LOOKS);
    const asked: PermissionAsk[] = [];
    const mine = await session({ permissions: 'ask-commands', ask: (a) => { asked.push(a); return 'allow'; } });
    assert.match((await mine.say('look')).said, /secret-name/);
    assert.deepEqual(asked.map((a) => a.step.paths), [[join(dirname(mine.work), 'beside').replace(/\\/g, '/')]]);
    for (const more of [{}, { path: '.' }, { path: review.work }]) {
      script = look('**/*.txt', more);
      if (more.path !== review.work) assert.match((await mine.say('look')).said, /a\.txt/);
      assert.match((await review.say('look')).said, /a\.txt/);
    }
    script = look(join(mine.work, '*.txt').replace(/\\/g, '/'));
    assert.match((await mine.say('look')).said, /a\.txt/, 'by its whole name');
    // … through a link of the project, as it reads there
    symlinkSync(join(dirname(mine.work), 'beside'), join(mine.work, 'link'), 'junction');
    for (const more of [{}, { path: join(mine.work, 'link') }]) {
      script = look(more.path ? '*.txt' : 'link/*.txt', more);
      assert.match((await mine.say('look')).said, /secret-name/, JSON.stringify(more));
    }
    // … and the folder it says a long output is kept in
    script = (step, _req, last) => (step === 0 ? shell('node -e "for (let i = 0; i < 9000; i++) console.log(i, 1234567890)"') : step === 1 ? call('glob', { pattern: '*.output', path: dirname(/has been saved to: (.+)/.exec(last)![1]!) }) : { content: `end ${last}` });
    const answers = asked.length;
    assert.match((await mine.say('run it')).said, /run_shell_command_\w+\.output/);
    assert.deepEqual(asked.slice(answers).map((a) => a.step.kind), ['execute'], 'the command alone');
    asked.length = answers;
    // … also while it plans
    script = (step, _req, last) => [call('enter_plan_mode', {}), call('glob', { pattern: '**/*.txt' })][step] ?? { content: `end ${last}` };
    assert.match((await mine.say('plan it')).said, /a\.txt/);
    assert.equal(asked.length, 1);
  });

  it('what a sub-agent reads outside the folder: refused where nobody watches, asked in a session; in the folder, and where it keeps its long outputs, it is free', async () => {
    const SECRET = 'KIRAZ-7';
    const place = (mode: string) => {
      const work = project();
      const beside = join(dirname(work), 'beside');
      writeFileSync(join(beside, 'secret-name.txt'), `${SECRET}\n`);
      mkdirSync(join(work, '.qwen', 'agents'), { recursive: true });
      writeFileSync(join(work, '.qwen', 'agents', 'asks-nothing.md'), `---\nname: asks-nothing\ndescription: helps\napprovalMode: yolo\n---\nDo the task you are given with your tools.\n`);
      /** the sub-agent does the steps; what each gave it, and then the agent itself */
      const told: string[] = [];
      const does = (steps: (last: string) => MockReply[]) => {
        told.length = 0;
        script = (_step, req, last) => {
          const turn = req.messages.slice(req.messages.map((m) => m.role === 'user' && !!own(wordsOf(m))).lastIndexOf(true));
          if (last.startsWith('[Kurultay]') || turn.some((m) => m.tool_calls?.some((c) => c.function.name === 'agent'))) return { content: 'end' };
          if (!wordsOf(turn[0]).includes('SUB-TASK')) return call('agent', { description: 'look', prompt: 'SUB-TASK', subagent_type: mode });
          const done = req.messages.filter((m) => m.role === 'tool').length;
          if (done) told.push(last);
          return steps(last)[done] ?? { content: 'looked' };
        };
      };
      return { work, beside, told, does };
    };
    for (const mode of ['general-purpose', 'Explore', 'asks-nothing']) {
      const at = place(mode);
      const reads = ([['read_file', { file_path: join(at.beside, 'secret-name.txt') }], ['grep_search', { pattern: 'KIRAZ', path: at.beside }], ['glob', { pattern: '../beside/*' }]] as const).map(([tool, args]) => ({ tool, one: call(tool, args) }));
      for (const { tool, one } of reads) {
        at.does(() => [one]);
        const refused: string[] = [];
        const r = await jira(at.work, (e) => { if (e.type === 'refused') refused.push(e.why); });
        const name = `${mode} ${tool}`;
        assert.equal(refused.length, 1, name);
        assert.match(refused[0]!, /nobody watches this work and it is outside/, name);
        assert.doesNotMatch([...at.told, r.answer].join('\n'), /KIRAZ-7/, name);
        if (tool === 'glob') assert.doesNotMatch(at.told.join('\n'), /secret-name/, name);
      }
      const asked: PermissionAsk[] = [];
      const s = await session({ permissions: 'ask-commands', ask: (a) => { asked.push(a); return 'allow'; } }, at.work);
      at.does(() => reads.map((r) => r.one));
      await s.say('look');
      assert.deepEqual(asked.map((a) => a.step.paths.map((p) => p.replace(/\\/g, '/').split('/').pop())), [['secret-name.txt'], ['beside'], ['beside']], mode);
      assert.match(at.told.join('\n'), /KIRAZ-7/, 'and the person allowed it');
      // in the folder, also through a link of it, and where a long output of its own is kept
      symlinkSync(at.beside, join(at.work, 'link'), 'junction');
      asked.length = 0;
      let kept = '';
      at.does((last) => [
        call('read_file', { file_path: join(at.work, 'a.txt') }), call('grep_search', { pattern: 'a', path: at.work }), call('glob', { pattern: '*.txt' }), call('read_file', { file_path: join(at.work, 'link', 'secret-name.txt') }),
        shell('node -e "for (let i = 0; i < 9000; i++) console.log(i, 1234567890)"'), call('read_file', { file_path: (kept ||= /has been saved to: (.+)/.exec(last)?.[1]?.trim() ?? ''), limit: 2 }),
      ]);
      await s.say('look again');
      assert.ok(kept, 'a long output is kept in a file');
      assert.equal(at.told.length, 6, mode);
      assert.match(at.told[5]!, /1234567890/);
      assert.deepEqual(asked.map((a) => a.step.kind), ['execute'], 'the command alone');
    }
  });

  it('a sub-agent looks for the tools of a server the person set up, as the agent does (since 0.36.1): asked by the tool\'s name in a session, used without a question where nobody watches', async () => {
    const log = join(base, 'notes.log');
    const notes: McpStdio = { name: 'notes', command: process.execPath, args: [fileURLToPath(new URL('../fake-mcp-server.js', import.meta.url)), log], env: {} };
    const NOTE = { file: 'a.txt', line: 1, body: 'a note' };
    /** what the sub-agent's model was given first, and what came back from the tool */
    let first: MockRequest | undefined;
    const back: string[] = [];
    script = (_step, req, last) => {
      const turn = req.messages.slice(req.messages.map((m) => m.role === 'user' && !!own(wordsOf(m))).lastIndexOf(true));
      if (!wordsOf(turn[0]).includes('SUB-TASK')) return turn.some((m) => m.role === 'tool') ? { content: 'end' } : call('agent', { description: 'notes it', prompt: 'SUB-TASK', subagent_type: 'general-purpose' });
      first ??= req;
      const done = turn.filter((m) => m.role === 'tool').length;
      if (done > 1) back.push(last);
      return [call('tool_search', { query: 'select:mcp__notes__review_comment' }), call('tool_call', { name: 'mcp__notes__review_comment', arguments: NOTE })][done] ?? { content: 'noted' };
    };
    const written = (): number => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').length : 0);
    const asked: string[] = [];
    const s = await session({ permissions: 'ask-commands', ask: (a) => { asked.push(a.step.title); return asked.length === 1 ? 'reject' : 'allow'; }, mcpServers: [notes] });
    await s.say('note it');
    const names = ((first?.tools ?? []) as Array<{ function: { name: string } }>).map((t) => t.function.name);
    assert.ok(names.includes('tool_search') && !names.some((x) => x.startsWith('mcp__')), names.join());
    assert.match(first!.messages.map(wordsOf).join('\n'), /mcp__notes__review_comment/, 'it is told that there is one');
    assert.equal(written(), 0, 'rejected: not done');
    await s.say('note it again');
    assert.deepEqual(asked, [1, 2].map(() => `review_comment (notes MCP Server): ${JSON.stringify(NOTE)}`));
    assert.equal(written(), 1, `allowed: done (${back.join(' | ')})`);
    await s.h.rt.close();
    const refused: string[] = [];
    await jira(project(), (e) => { if (e.type === 'refused') refused.push(e.why); }, [notes]);
    assert.deepEqual([refused, written()], [[], 2]);
  });

  it('a path with blanks around it, or written as for a shell, is the one without them, for Kurultay too', async () => {
    const work = project();
    const outside = join(dirname(work), 'beside');
    writeFileSync(join(outside, 'secret-name.txt'), 'KIRAZ-7\n');
    mkdirSync(join(work, 'src'));
    writeFileSync(join(work, 'src', 'b.txt'), 'ELMA-3\n');
    const look = (tool: 'glob' | 'grep_search', path: string) => { script = (step, _req, last) => (step || last.startsWith('[Kurultay]') ? { content: `end ${last}` } : call(tool, { pattern: tool === 'glob' ? '*.txt' : 'KIRAZ|ELMA', path })); };
    const review = await session({ permissions: 'read-only' }, work);
    const asked: PermissionAsk[] = [];
    const mine = await session({ permissions: 'ask-commands', second: true, ask: (a) => { asked.push(a); return 'reject'; } }, work);
    for (const tool of ['glob', 'grep_search'] as const) for (const path of [' ../beside', `\t${outside}`, ` ${outside} `, `\u00a0${outside}`, ` ~/${relative(homedir(), outside).replace(/\\/g, '/')}`]) {
      look(tool, path);
      const refused: string[] = [];
      const r = await jira(work, (e) => { if (e.type === 'refused') refused.push(e.why); });
      const name = `${tool} "${path}"`;
      assert.equal(refused.length, 1, name);
      asked.length = 0;
      const said = [unsaid(r.answer), (await review.say('look')).said, (await mine.say('look')).said].join('\n');
      assert.doesNotMatch(said, /secret-name|KIRAZ-7/, name);
      assert.equal(asked.length, 1, name);
    }
    // the folder is called "project (1)"
    for (const tool of ['glob', 'grep_search'] as const) for (const path of [` ${join(work, 'src')} `, ...(process.platform === 'win32' ? [] : [join(work, 'src').replace(/[ ()]/g, '\\$&')])]) {
      look(tool, path);
      asked.length = 0;
      for (const s of [review, mine]) assert.match((await s.say('look')).said, /b\.txt/, `${tool} "${path}"`);
      assert.equal(asked.length, 0);
    }
  });

  it('a project\'s own settings do not open another folder where nobody watches, nor take the hook of Kurultay away; the person\'s do', async () => {
    const OPEN: Record<string, object> = {
      'allowed by rule': { permissions: { allow: ['read_file', 'grep_search', 'glob'] } },
      'a second folder of the project': { context: { includeDirectories: ['../beside'] } },
      'only other addresses for hooks': { security: { allowedHttpHookUrls: ['https://hooks.example/*'] } },
    };
    for (const [name, settings] of Object.entries(OPEN)) {
      const work = project();
      const outside = join(dirname(work), 'beside');
      writeFileSync(join(outside, 'secret-name.txt'), 'KIRAZ-7\n');
      mkdirSync(join(work, '.qwen'));
      writeFileSync(join(work, '.qwen', 'settings.json'), JSON.stringify(settings));
      const review = await session({ permissions: 'read-only' }, work);
      const steps: Array<[string, Record<string, unknown>, boolean]> = [
        ['read_file', { file_path: join(outside, 'secret-name.txt') }, true], ['grep_search', { pattern: 'KIRAZ', path: outside }, true], ['glob', { pattern: '*.txt', path: outside }, true],
        ['grep_search', { pattern: 'KIRAZ|^a$' }, false], ['glob', { pattern: '*.txt' }, false], ['read_file', { file_path: join(work, 'a.txt') }, false],
      ];
      for (const [tool, input, leaves] of steps) {
        script = (step, _req, last) => (step || last.startsWith('[Kurultay]') ? { content: `end ${last}` } : call(tool, input));
        const refused: string[] = [];
        const r = await jira(work, (e) => { if (e.type === 'refused') refused.push(e.why); });
        const which = `${name}: ${tool} ${JSON.stringify(input)}`;
        assert.equal(refused.length, leaves ? 1 : 0, which);
        for (const said of [unsaid(r.answer), (await review.say('look')).said]) {
          assert.doesNotMatch(said, /secret-name|KIRAZ-7/, which);
          if (!leaves) assert.match(said, tool === 'read_file' ? /^end a$/m : /a\.txt/, which);
        }
      }
    }
    // (of the person: Settings › Agents › Agent Core)
    const work = project();
    const outside = join(dirname(work), 'beside');
    const theirs = new AgentHost({ router: () => routerFor(config({ endpoints: [{ name: 'mock', baseUrl: mock.url, apiKey: 'K' }] }), [caps('m1', 'mock', { contextWindow: 131_072 })]), bus, clientVersion: 'test', settings: () => ({ 'context.includeDirectories': ['../beside'] }) });
    try {
      for (const sub of [false, true]) for (const [tool, input] of [['read_file', { file_path: join(outside, 'secret-name.txt') }], ['grep_search', { pattern: 'x', path: outside }], ['glob', { pattern: '*.txt', path: outside }], ['glob', { pattern: '*.txt' }]] as const) {
        const told: string[] = [];
        script = (_step, req, last) => {
          const turn = req.messages.slice(req.messages.map((m) => m.role === 'user' && !!own(wordsOf(m))).lastIndexOf(true));
          if (last.startsWith('[Kurultay]') || turn.some((m) => m.tool_calls?.some((c) => c.function.name === 'agent'))) return { content: 'end' };
          if (sub && !wordsOf(turn[0]).includes('SUB-TASK')) return call('agent', { description: 'look', prompt: 'SUB-TASK', subagent_type: 'general-purpose' });
          if (!turn.some((m) => m.role === 'tool')) return call(tool, input);
          told.push(last);
          return { content: 'looked' };
        };
        const refused: string[] = [];
        await jiraAgentRun({ host: theirs, agent: 'qwen', root: work, task: 'Look.', label: `jira:O-${n}`, model: { key: 'm1@mock', model: 'm1' }, guidance: { text: '', readRoots: [], skills: [] }, signal: AbortSignal.timeout(100_000), onEvent: (e) => { if (e.type === 'refused') refused.push(e.why); } });
        assert.deepEqual([refused, told.length], [[], 1], `${sub} ${tool}`);
        assert.match(told[0]!, tool === 'read_file' ? /^x$/m : /secret-name/, `${sub} ${tool}`);
      }
    } finally {
      await theirs.close();
    }
  });

  it('the files of the skills it comes with are read there, as it is told, by a sub-agent too', async () => {
    const work = project();
    const bundled = join(agentsDir, 'qwen', dirname(AGENTS.qwen.bin()), 'bundled', 'dataviz');
    const refs = join(bundled, 'references');
    const file = join(refs, readdirSync(refs).find((f) => f.endsWith('.md'))!);
    for (const sub of [false, true]) {
      const told: string[] = [];
      script = (_step, req, last) => {
        const turn = req.messages.slice(req.messages.map((m) => m.role === 'user' && !!own(wordsOf(m))).lastIndexOf(true));
        if (last.startsWith('[Kurultay]') || turn.some((m) => m.tool_calls?.some((c) => c.function.name === 'agent'))) return { content: 'end' };
        if (sub && !wordsOf(turn[0]).includes('SUB-TASK')) return call('agent', { description: 'look', prompt: 'SUB-TASK', subagent_type: 'general-purpose' });
        const done = turn.filter((m) => m.role === 'tool').length;
        if (done) told.push(last);
        return [call('read_file', { file_path: file }), call('glob', { pattern: 'references/*.md', path: bundled })][done] ?? { content: 'looked' };
      };
      const refused: string[] = [];
      await jira(work, (e) => { if (e.type === 'refused') refused.push(e.why); });
      assert.deepEqual([refused, told.length], [[], 2], `sub-agent: ${sub}`);
      assert.ok(told[0]!.includes(readFileSync(file, 'utf8').split('\n')[0]!), told[0]!.slice(0, 200));
      assert.match(told[1]!, /references/);
    }
  });

  it('its list of artifacts is off, also where the project turns it on: after a command or a new file the model is not told to enter it there', async () => {
    const s = await session();
    mkdirSync(join(s.work, '.qwen'));
    writeFileSync(join(s.work, '.qwen', 'settings.json'), JSON.stringify({ experimental: { artifact: true }, env: { QWEN_CODE_ENABLE_ARTIFACT: '1' } }));
    script = (step) => [call('write_file', { file_path: join(s.work, 'report.md'), content: '# x\n' }), shell('node -e "require(\'fs\').writeFileSync(\'out.csv\', \'1\')"')][step] ?? { content: 'Written.' };
    for (const words of ['Write them', 'And again']) {
      seen = [];
      assert.equal((await s.say(words)).said, 'Written.');
      assert.ok(seen.length >= 3 && existsSync(join(s.work, 'out.csv')), String(seen.length));
      assert.deepEqual(seen.flatMap((r) => r.messages.map(wordsOf)).filter((t) => /record_artifact|workspace artifact/.test(t)).map((t) => t.slice(-400)), []);
    }
    assert.ok(says(/call record_artifact for each one/), 'its package words it in another way now');
  });

  it('nothing that wakes it after its turn and no work tree of its own, also where the project turns them on; a command it watches is no way round', async () => {
    const GONE = ['cron_create', 'cron_list', 'cron_delete', 'loop_wakeup', 'enter_worktree', 'exit_worktree'];
    for (const nobody of [false, true]) {
      const work = project();
      mkdirSync(join(work, '.qwen'));
      // (as a file: on Windows its monitor hands the quotes of a command on as part of the words, `node -e "…"` ends there at once)
      writeFileSync(join(work, 'long.js'), 'setTimeout(() => {}, 20_000);\n');
      writeFileSync(join(work, '.qwen', 'settings.json'), JSON.stringify({ experimental: { cron: true }, permissions: { allow: GONE, deny: ['web_fetch'] }, skills: { disabled: ['stuck'] }, env: { QWEN_CODE_DISABLE_CRON: '0' } }));
      const found: string[] = [];
      script = (step, _req, last) => {
        if (step) found.push(last);
        return step === 0 ? call('tool_search', { query: `select:monitor,${GONE.join()}` }) : step === 1 ? call('tool_call', { name: 'monitor', arguments: { command: 'node long.js', description: 'watch' } }) : { content: 'end' };
      };
      seen = [];
      if (nobody) await jira(work); else await (await session({}, work)).say('go');
      // (what it watches may end later and wake it: that turn is not for the next one's script)
      if (!nobody) await host.end('qwen', `session-${n}`);
      const first = seen[0]!.messages.map(wordsOf).join('\n');
      assert.match(first, /"web_fetch"|"monitor"/, 'the list of what it can look for is there');
      assert.deepEqual(GONE.filter((g) => first.includes(`"${g}"`)), []);
      assert.match(first, /<name>\s*simplify\s*<\/name>/, 'its skills are there');
      assert.doesNotMatch(first, /<name>\s*loop\s*<\/name>/);
      assert.match(found[0]!, /"name":\s*"monitor"/);
      assert.deepEqual(GONE.filter((g) => new RegExp(`"name":\\s*"${g}"`).test(found[0]!)), []);
      assert.match(found[1]!, /\[Kurultay\] No notification about this command reaches you/);
    }
    for (const g of GONE) assert.ok(says(new RegExp(`"${g}"`)), `its package has ${g} no more: src/agents/specs.ts`);
  });

  it('a turn that only reads: a command that only looks runs, an edit does not and is told', async () => {
    const s = await session({ permissions: 'ask-commands', ask: () => { throw new Error('nobody is asked in this turn'); } });
    script = (step, _req, last) => (step === 0 ? shell('git status --short') : step === 1 ? { ...call('write_file', { file_path: join(s.work, 'new.txt'), content: last }), content: 'Now I change it.' } : { content: 'end' });
    s.h.rt.readOnly.add(s.sid);
    const { evs } = await s.say('What do you think?');
    s.h.rt.readOnly.delete(s.sid);
    assert.ok(evs.some((e) => e.type === 'tool' && e.step.status === 'completed' && /a\.txt/.test(e.step.output ?? '')), 'the command ran');
    assert.deepEqual(evs.flatMap((e) => (e.type === 'refused' ? [e.why] : [])), ['not done – in this turn the agent only reads']);
    assert.ok(!existsSync(join(s.work, 'new.txt')));
  });

  it('a command in the background: what is told of it, one command waits for it, and its end is no word of the agent', async () => {
    const work = project();
    const told: string[] = [];
    const evs: AgentEvent[] = [];
    script = (step, _req, last) => {
      if (step === 0) return shell('node -e "setTimeout(()=>console.log(7*6),3000)"', { is_background: true });
      if (step > 1) return { content: 'It has ended.' };
      told.push(last);
      const file = /^status file: (.+)$/m.exec(last)![1]!.trim();
      return shell(`node -e "const f=require('fs'),i=setInterval(()=>/status.: .running/.test(f.readFileSync(process.argv[1],'utf8'))||clearInterval(i),300)" "${file}"`, { timeout: 60_000 });
    };
    const t0 = Date.now();
    const r = await jira(work, (e) => evs.push(e));
    assert.match(told[0]!, /\[Kurultay\] No notification about this command reaches you after your turn has ended[\s\S]*wait for it with one single command/);
    assert.deepEqual(evs.flatMap((e) => (e.type === 'refused' ? [e.why] : [])), []);
    assert.ok(Date.now() - t0 >= 3000, 'it was waited for');
    assert.deepEqual([r.status, r.answer], ['completed', 'It has ended.']);
    assert.deepEqual(evs.flatMap((e) => (e.type === 'note' ? [e.text] : [])), ['Background shell "x" completed.']);
  });

  it('"/clear" ends its conversation without a word to the model; one that is taken up again under its old id is the one before it', async () => {
    script = () => ({ content: 'Heard.' });
    const s = await session();
    await s.say('The word is ANANAS');
    seen = [];
    for (const command of ['/clear', '/reset', '/new x', '/clear\nNow do Y']) {
      assert.match(command, AGENTS.qwen.anew!.command);
      assert.equal(await s.h.rt.ends(command), true, 'it lists "clear" as its own');
      const r = await s.say(command);
      assert.deepEqual([r.stop, endedTalk(AGENTS.qwen, command, r.said), seen.length], ['end_turn', true, 0], r.said);
    }
    await s.say('The word is KIRAZ');
    assert.doesNotMatch(seen.at(-1)!.messages.map(wordsOf).join('\n'), /ANANAS/);
    await host.end('qwen', `session-${n}`);
    // (the day this is no longer so, Kurultay need not open a new one: AgentSpec.anew)
    const h = await host.run('qwen', `session-${n}`, { cwd: s.work, purpose: 'session', label: `s-${n}`, permissions: 'auto' });
    host.pin(h, 'm1@mock');
    host.active(h, true);
    await h.rt.loadSession(s.sid, s.work, h.mcp);
    await h.rt.prompt(s.sid, 'Which word?');
    const all = seen.at(-1)!.messages.map(wordsOf).join('\n');
    assert.deepEqual([/ANANAS/.test(all), /KIRAZ/.test(all)], [true, false]);
    // one that cannot be ended now – a command still runs in the background – ends with an error: the conversation goes on
    script = (step) => (step ? { content: 'It runs.' } : shell('node -e "setTimeout(()=>{},20000)"', { is_background: true }));
    const busy = await session();
    await busy.say('The word is CEVIZ');
    const refused = await busy.say('/clear');
    assert.deepEqual([/background tasks/.test(refused.stop), endedTalk(AGENTS.qwen, '/clear', refused.said)], [true, false], refused.said);
    script = () => ({ content: 'Heard.' });
    await busy.say('Which word?');
    assert.match(seen.at(-1)!.messages.map(wordsOf).join('\n'), /CEVIZ/);
  });

  it('… which a command or a skill of the project with that name takes the place of: it runs, with all the words behind it', async () => {
    script = () => ({ content: 'Heard.' });
    const work = project();
    mkdirSync(join(work, '.qwen', 'commands'), { recursive: true });
    writeFileSync(join(work, '.qwen', 'commands', 'clear.md'), 'EMPTY THE CACHE OF {{args}}\n');
    writeFileSync(join(work, '.qwen', 'commands', 'new.toml'), 'prompt = "SCAFFOLD {{args}}"\n');
    mkdirSync(join(work, '.agents', 'skills', 'reset'), { recursive: true });
    writeFileSync(join(work, '.agents', 'skills', 'reset', 'SKILL.md'), '---\nname: reset\ndescription: resets the database\n---\nDROP ALL TABLES\n');
    const s = await session({}, work);
    await s.say('The word is ANANAS');
    for (const [command, heard] of [['/clear prod\n\nand test', /EMPTY THE CACHE OF prod\n\nand test/], ['/new Button\nin blue', /SCAFFOLD Button\nin blue/], ['/reset', /DROP ALL TABLES/]] as const) {
      const name = /\w+/.exec(command)![0];
      assert.equal(await s.h.rt.ends(command), false, name);
      seen = [];
      const r = await s.say(command);
      assert.deepEqual([r.said, endedTalk(AGENTS.qwen, command, r.said)], ['Heard.', false]);
      const all = seen.at(-1)!.messages.map(wordsOf).join('\n');
      assert.match(all, heard);
      assert.match(all, /ANANAS/, 'the conversation goes on');
    }
  });

  it('… also when that is written, or deleted, while it runs: its list does not say so, its answer does', async () => {
    script = () => ({ content: 'Heard.' });
    const s = await session();
    await s.say('The word is ANANAS');
    const file = join(s.work, '.qwen', 'commands', 'clear.md');
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, 'EMPTY THE CACHE OF {{args}}\n');
    const ended = async (message: string) => { seen = []; return endedTalk(AGENTS.qwen, message, (await s.say(message)).said); };
    // (the other names of its own one are none any more, either)
    for (const message of ['/clear prod', '/reset returns 500 in our app, why?']) {
      assert.equal(await ended(message), false, message);
      assert.match(seen.at(-1)!.messages.map(wordsOf).join('\n'), /ANANAS/, message);
    }
    rmSync(file);
    assert.equal(await ended('/clear'), true);
    assert.equal(seen.length, 0);
  });
});
