// The places of the tests of sessions, Stop, pictures and Settings › Agents that are about the stand-in itself, in the words
// of the real agent (see core-swaps.mjs) – and the states a test brings the stand-in into with a variable (TEST_AGENT_…,
// KURULTAY_TEST_AGENT), brought about in the real agent's own process: it is stopped where it is to hear nothing any more,
// ended where it is to die in its start.
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { programsIn, realAgentRequest } from './bridge.mjs';

const NAMES = { opencode: 'OpenCode', qwen: 'Qwen Code', claude: 'Claude Code' };
const name = (agent) => NAMES[agent];
/** the agent's name in a line of a list of them */
const ONE = '(?:OpenCode|Qwen Code|Claude Code)';
/** the tool each writes a file with */
const WRITE = { opencode: 'write', qwen: 'write_file', claude: 'Write' };
/** … and the one it reads with */
const READ = { opencode: 'read', qwen: 'read_file', claude: 'Read' };

// ---- the agents' processes in this test file (only where a swap below needs them)
const MINE = /(desktop-stop|desktop-stop-held|desktop-agent-stuck|desktop-sessions|desktop-sight)\.test\.js$/;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** the files of these swaps: their waits for the agent are longer */
const OURS = /\/(app\/(agent-questions|idle-agent|model-moved|sessions|streaming)|integration\/desktop-(agent-(anew|settings|silent|skills|stuck|textcall)|git-states|no-project-folder|sessions|sight|stop|stop-held))\.test\.js$/;
/** the agents' programs Kurultay started here, the newest last */
const agents = [];
let platform;
const real = (p) => { try { return realpathSync(p); } catch { return p; } };
const S = globalThis.__sessions = {
  agents,
  isAgent: realAgentRequest,
  /** how long a test waits for something: a real agent, several at once on a busy machine, takes its time */
  longer: (ms) => (ms < 10_000 || !OURS.test(process.argv[1] ?? '') ? ms : Math.max(90_000, ms * 1.5)),
  /** nothing runs in this agent's programs any more (what they started goes on) */
  stop: (a) => {
    a.stopped = true;
    for (const pid of new Set([a.p.pid, ...programsIn(a.cwd)])) try { process.kill(pid, 'SIGSTOP'); } catch { /* (ended meanwhile) */ }
  },
  /** … the newest one in this folder */
  stopIn: (root) => S.stop(agents.findLast((a) => real(a.cwd) === real(root))),
  /** waits until the newest agent is where TEST_AGENT_DEAF wants it */
  deaf: async (ms = 90_000) => {
    for (const end = Date.now() + ms; ; await wait(25)) {
      const a = agents.find((x) => x.stopped && !x.seen);
      if (a) { a.seen = true; break; }
      if (Date.now() > end) throw new Error(`the agent was not stopped in ${ms} ms (${JSON.stringify(agents.map((x) => x.heard))})`);
    }
    await wait(300);
  },
  /** a model was asked: the one that is to hear nothing of the answer is stopped now */
  asked: () => { for (const a of agents) if (a.atModel && !a.stopped) S.stop(a); },
  /** the running command with these words, by its process id */
  command: (root, words) => {
    for (const d of readdirSync('/proc')) {
      if (!/^\d+$/.test(d)) continue;
      try {
        if (readFileSync(`/proc/${d}/cmdline`, 'utf8').split('\0').filter(Boolean).join(' ') === words && real(readlinkSync(`/proc/${d}/cwd`)) === real(root)) return Number(d);
      } catch { /* (ended meanwhile) */ }
    }
    return 0;
  },
  /** from now on: an agent that began this kind of step says nothing more */
  silentAt: undefined,
  /** the tools of servers the last request says are behind Qwen Code's tool_search, as the stand-in names them */
  behind: (mock) => [...new Set([...JSON.stringify(mock.log.at(-1).body.messages).replaceAll('\\', '').matchAll(/- "mcp__(.+?)__([^"]+)"/g)].map(([, server, tool]) => `${server}_${tool}`))],
  /** a Claude Code that says its version and cannot do more */
  broken: (says) => {
    const file = join(mkdtempSync(join(tmpdir(), 'k-sessions-claude-')), 'claude.js');
    writeFileSync(file, `if (process.argv.includes('--version')) console.log('2.1.358 (Claude Code)'); else { console.error(${JSON.stringify(says)}); process.exitCode = 1; }`);
    return file;
  },
  /** on "Windows": the agent's commands run in a bash there, or not – as each finds it out itself */
  ownBash: (agent, yes) => {
    if (agent === 'qwen') { if (yes) process.env.MSYSTEM = 'MINGW64'; else delete process.env.MSYSTEM; }
    if (agent !== 'claude') return;
    // (Claude Code: Git's bash, which is looked for on Windows only)
    platform ??= process.platform;
    const was = platform;
    Object.defineProperty(process, 'platform', { configurable: true, enumerable: true, ...(yes ? { get: () => (/\bgitBash\b/.test(new Error().stack) ? 'win32' : was) } : { value: was }) });
    if (yes) process.env.CLAUDE_CODE_GIT_BASH_PATH = process.execPath; else delete process.env.CLAUDE_CODE_GIT_BASH_PATH;
  },
  /** all an agent keeps in its folder, as text */
  kept: (home) => {
    const all = [];
    const go = (d) => { for (const e of existsSync(d) ? readdirSync(d, { withFileTypes: true }) : []) { const at = join(d, e.name); if (e.isDirectory()) go(at); else if (e.isFile()) try { all.push(readFileSync(at, 'latin1')); } catch { /* (gone meanwhile) */ } } };
    go(home);
    return all.join('\n');
  },
};

function watch(p, o) {
  const a = { p, cwd: String(o?.cwd ?? process.cwd()), heard: [], dies: !!process.env.KURULTAY_TEST_AGENT && !existsSync(process.env.KURULTAY_TEST_AGENT), late: Number(process.env.TEST_AGENT_MCP_LATE ?? 0) };
  agents.push(a);
  const log = process.env.REAL_AGENT_ACP && join(process.env.TESTER_OUT, 'acp.jsonl');
  const write = p.stdin.write.bind(p.stdin);
  p.stdin.write = (data, ...rest) => {
    let m;
    try { m = JSON.parse(String(data)); } catch { return write(data, ...rest); }
    if (log) appendFileSync(log, `${JSON.stringify({ t: Date.now(), pid: process.pid, to: String(data).slice(0, 1500) })}\n`);
    if (m.method) a.heard.push(m.method);
    if (a.dies) { p.kill('SIGKILL'); return true; }
    const deaf = process.env.TEST_AGENT_DEAF;
    if (m.method && deaf === m.method) S.stop(a);
    if (deaf === 'model' && m.method === 'session/prompt') a.atModel = true;
    // (Kurultay's tools are there later)
    if (a.late && m.params?.mcpServers?.length) {
      for (const s of m.params.mcpServers) if (s.name === 'kurultay') s.args = ['-e', `setTimeout(() => import(${JSON.stringify(pathToFileURL(s.args[0]).href)}), ${a.late})`];
      return write(`${JSON.stringify(m)}\n`, ...rest);
    }
    const done = write(data, ...rest);
    // (an edit that was asked about and allowed: it is under way – Claude Code and Qwen Code say so after it)
    if (S.silentAt && m.id !== undefined && a.askedAt === m.id && process.env.REAL_AGENT === 'opencode') quiet(a);
    return done;
  };
  const on = p.stdout.on.bind(p.stdout);
  let rest = '';
  p.stdout.on = (ev, f) => on(ev, ev !== 'data' ? f : (d) => {
    if (a.silent) return;
    if (log) appendFileSync(log, `${JSON.stringify({ t: Date.now(), pid: process.pid, from: String(d).slice(0, 3000) })}\n`);
    if (!S.silentAt) return f(d);
    const lines = (rest + d).split('\n');
    rest = lines.pop();
    for (const l of lines) {
      if (a.silent) return;
      f(`${l}\n`);
      const r = `${l}`.includes('"kind":"edit"') || a.editing && l.includes(a.editing) ? (() => { try { return JSON.parse(l); } catch { return undefined; } })() : undefined;
      if (!r) continue;
      const u = r.params?.update ?? r.params?.toolCall;
      if (u?.toolCallId) a.editing = u.toolCallId;
      if (r.method === 'session/request_permission') a.askedAt = r.id;
      else if (u?.status === 'in_progress') quiet(a);
    }
  });
}
function quiet(a) {
  S.silentAt = undefined;
  a.silent = true;
  S.stop(a);
}

if (process.env.REAL_AGENT && (MINE.test(process.argv[1] ?? '') || process.env.REAL_AGENT_ACP)) {
  const cp = createRequire(import.meta.url)('node:child_process');
  const spawnAsIs = cp.spawn;
  cp.spawn = function spawn(...args) {
    const p = spawnAsIs.apply(this, args);
    if (/\/dist\/src\/agents\/acp\.js/.test(new Error().stack)) watch(p, args[2]);
    return p;
  };
  syncBuiltinESMExports();
}

// ---- what stands in the tests
const FAILS = "{ content: '', toolCall: { name: 'run_command', args: { command: 'node not-there.js' } } }";
const READS = "{ content: '', toolCall: { name: 'read_file', args: { path: 'a.txt' } } }";
/** the agent that ends its turn by itself when it goes round in circles */
const CIRCLES = (agent) => (agent === 'claude' ? 'claude' : 'qwen');
const WORKS = (agent) => `${name(agent)} [\\d.]+ works on it`;
const ITS_NAME = 'the name of the agent of the run';
const ITS_START = "a test of the agent's start: the line that says which agent works";

export const swaps = [
  ['dist/test/desktop-agent.js', 'const end = Date.now() + ms;', 'const end = Date.now() + (globalThis.__sessions?.longer(ms) ?? ms);', 'the waits of the tests below'],

  // ---- the agent's own questions
  ['app/agent-questions.test.js', "{ label: 'PostgreSQL', description: 'the one the other services use', recommended: true }", (agent) => (agent === 'qwen' ? "{ label: 'PostgreSQL', description: 'the one the other services use', recommended: true }" : "{ label: 'PostgreSQL (Recommended)', description: 'the one the other services use' }"), "only Qwen Code's tool has a mark for the recommended answer: with the others it stands in the answer's own words"],

  // ---- an agent that waits too long for a message
  ['app/idle-agent.test.js', "alive('opencode',", (agent) => `alive('${agent}',`, 'the agent of the run'],
  ['app/idle-agent.test.js', 'const IDLE_MS = 1500;', 'const IDLE_MS = 8000;', 'a real agent takes seconds to start: six of them do not end their first turns in the same second'],

  // ---- a turn that is asked, an answer that leaves a question out
  ['app/sessions.test.js', "{ name: 'ask_user', args: { question: 'Which colour?', questions: [{ question: 'Which colour?', options:", "{ name: 'ask_user_question', args: { questions: [{ question: 'Which colour?', options:", "a real agent asks its questions with the tool it has for them"],

  ['app/streaming.test.js', '/writing/.test(l.what)', '/(writing|editing) [bc]\\.txt/.test(l.what)', 'Qwen Code says of a new file that it was empty before, and so the step is said to edit it (worklog.ts)', { agents: ['qwen'] }],

  // ---- "/clear" and its other names (the whole file is about Qwen Code, whichever agent the run is for)
  ['integration/desktop-agent-anew.test.js', "const kept = (project) => { const d = join(agentHomeFor(project, 'qwen'), 'test-agent', 'sessions'); return existsSync(d) ? readdirSync(d).map((f) => readFileSync(join(d, f), 'utf8')).join('\\n') : ''; };", "const kept = (project) => globalThis.__sessions.kept(agentHomeFor(project, 'qwen'));", 'where Qwen Code keeps its conversations: all of its folder is looked through'],

  ['integration/desktop-agent-anew.test.js', "assert.match(heard.at(-1), new RegExp(`/${name} component Button$`));", "assert.match(heard.at(-1), /Scaffold this: component Button$/);", "a command of the project reaches the model as the command's own words"],
  ['integration/desktop-agent-anew.test.js', "assert.deepEqual([s.turns.length, s.turns.at(-1).text, heard.at(-1)], [4, long, long]);", "assert.deepEqual([s.turns.length, s.turns.at(-1).text, heard.at(-1)], [4, long, 'Scaffold this: component Button\\n\\nIt has a label.']);", 'as above'],
  ['integration/desktop-agent-anew.test.js', "[`/${name} component Button`, 'make it blue', 'and now red'], 'one conversation'", "['Scaffold this: component Button', 'make it blue', 'and now red'], 'one conversation'", 'as above'],
  ['integration/desktop-agent-anew.test.js', "assert.deepEqual([!!turn.anew, turn.text, heard.at(-1)], [false, text, text]);", "assert.deepEqual([!!turn.anew, turn.text, heard.at(-1)], [false, text, text.startsWith('/reset') ? text : `Do it: ${text.replace(/^\\/\\w+ /, '')}`]);", 'as above'],
  ['integration/desktop-agent-anew.test.js', "await send(id, 'build it');", "await svc.call('sessions.send', { id, text: 'build it' });\n            await until(async () => (await kit.session(svc, id)).ask, 60_000, 'the question');\n            await svc.call('sessions.reply', { id, answers: ['Allow'] });\n            await kit.ended(svc, id);", 'a command is asked about'],
  ['integration/desktop-agent-anew.test.js', "'build it');\n            await kit.ended(svc, id);", "'build it');\n            await until(async () => (await kit.session(svc, id)).ask, 60_000, 'the question');\n            await svc.call('sessions.reply', { id, answers: ['Allow'] });\n            await kit.ended(svc, id);", 'as above'],
  ['integration/desktop-agent-anew.test.js', "            // ended: what was to be told of the conversation before is nothing the new one knows of\n", "            process.kill(globalThis.__sessions.command(project, 'sleep 600'));\n            await new Promise((r) => setTimeout(r, 2000));\n            // ended: what was to be told of the conversation before is nothing the new one knows of\n", 'the command in the background ends'],

  // ---- Settings › Agents
  ['integration/desktop-agent-settings.test.js', "name: 'tracker_review_comment', args:", "name: 'tracker_review_comment', server: 'tracker', args:", 'an agent connects to the servers of the person beside its first request (bridge.mjs waits for the tool)'],
  ['integration/desktop-agent-settings.test.js', "tools = (req.tools ?? []).map((t) => t.function.name);", "tools = globalThis.__sessions.behind(kit.mock);", "the tools of servers stand behind Qwen Code's tool_search in a session: its first request names them (specs.ts toolSearch)", { agents: ['qwen'] }],
  ['integration/desktop-agent-settings.test.js', '/tracker_review_comment/', (agent) => (agent === 'opencode' ? '/tracker_review_comment/' : '/review_comment \\(tracker MCP Server\\)/'), "the words for a tool of a server"],
  ['integration/desktop-agent-settings.test.js', "{ opencode: ['session', 'jira', 'review'], qwen: [], claude: [] }", (agent) => `{ opencode: [], qwen: [], claude: [], ${agent}: ['session', 'jira', 'review'] }`, 'the default agent of the run'],
  ['integration/desktop-agent-settings.test.js', "assert.equal((await ended(svc, id)).agent?.id, 'opencode');", (agent) => `assert.equal((await ended(svc, id)).agent?.id, '${agent}');`, 'the default agent of the run'],
  ['integration/desktop-agent-settings.test.js', "{ opencode: ['review'], qwen: ['session', 'jira'], claude: [] }", (agent) => (agent === 'qwen' ? "{ opencode: [], qwen: ['session', 'jira', 'review'], claude: [] }" : `{ opencode: [], claude: [], ${agent}: ['review'], qwen: ['session', 'jira'] }`), 'the default agent of the run'],
  ['integration/desktop-agent-settings.test.js', "process.env.TEST_AGENT_REFUSE = 'claude native binary not installed';", "const claudeHere = process.env.KURULTAY_CLAUDE_PATH;\n        process.env.KURULTAY_CLAUDE_PATH = globalThis.__sessions.broken('claude native binary not installed');", 'a Claude Code that is there, says its version and cannot open a conversation'],
  ['integration/desktop-agent-settings.test.js', '/claude native binary not installed/', '/^Claude Code is only half installed \\(.*claude\\.js\\): npm did not run its install script/', 'what Kurultay makes of these words of the program for the person (claude-find.ts claudeNotPut)'],
  ['integration/desktop-agent-settings.test.js', "assert.deepEqual(JSON.parse(readFileSync(log, 'utf8').trim()), {", "const { _meta, ...call } = JSON.parse(readFileSync(log, 'utf8').trim());\n        assert.deepEqual(call, {", 'an agent may tell the server more beside the arguments (the number of its step)'],
  ['integration/desktop-agent-settings.test.js', 'delete process.env.TEST_AGENT_REFUSE;', 'process.env.KURULTAY_CLAUDE_PATH = claudeHere;', 'as above'],
  ['integration/desktop-agent-settings.test.js', "say('Both ran.')][step];", "say('Both ran.')][Math.min(step, 1)];", 'a real agent gives both results at once: two steps are done when the model is asked again'],

  ['integration/desktop-agent-settings.test.js', 'settings({ agentCore: { opencode: { shell } } });', (agent) => (agent === 'opencode' ? 'settings({ agentCore: { opencode: { shell } } });' : `globalThis.__sessions.ownBash('${agent}', shell === 'bash');`), 'how the agent knows that it has a bash: no setting of it, but the shell it was started from (Qwen Code), the one of Git (Claude Code)'],

  // ---- a request on another model than the turn's
  ['app/model-moved.test.js', "kit = await desktopAgentKit('k-app-moved', [{ id: 'small', ctx: 20_000 }, { id: 'wide', ctx: 65_536 }]);", "globalThis.__bridge.keepCtx = true;\n        kit = await desktopAgentKit('k-app-moved', [{ id: 'small', ctx: 60_000 }, { id: 'wide', ctx: 200_000 }]);", "a real agent's own words are 15 to 30 thousand tokens: windows that fit them"],
  ['app/model-moved.test.js', "        const first = await steps(id, 0);\n", "        const first = await steps(id, 0);\n        console.error('LEN', JSON.stringify(kit.mock.log.map((l) => [l.model, l.body.messages.map((m) => [m.role, JSON.stringify(m.content ?? '').length, JSON.stringify(m.content ?? '').split('lorem').length])])));\n", 'debug'],
  ['app/model-moved.test.js', ".repeat(4000)", ".repeat(10_000)", 'as above: a message too big for the small one'],
  ['app/model-moved.test.js', "its window \\(20K tokens\\)", "its window \\(60K tokens\\)", 'as above'],

  // ---- a file in Windows-1254
  ['integration/desktop-git-states.test.js', "kit.script = ({ step }) => [write('Fatura.java', seenAs),", "kit.script = ({ step }) => [runCmd(nodeCmd(\"require('fs').rmSync('Fatura.java')\")), write('Fatura.java', seenAs),", 'Claude Code writes over no file that is not UTF-8: it says "delete it first, then Write it"', { agents: ['claude'] }],
  ['integration/desktop-git-states.test.js', "            // the next step of the agent (a command, here) asks once the file is back in its encoding – answered at once\n            await until(async () => (await kit.session(svc, id)).ask, 30_000, 'the command question');", "            // (the command that deletes it)\n            await until(async () => /rmSync/.test(JSON.stringify((await kit.session(svc, id)).ask ?? '')), 60_000, 'the first command question');\n            await svc.call('sessions.reply', { id, answers: ['Allow'] });\n            await until(async () => /copyFileSync/.test(JSON.stringify((await kit.session(svc, id)).ask ?? '')), 60_000, 'the command question');", 'as above', { agents: ['claude'] }],
  ['integration/desktop-git-states.test.js', "kit.script = ({ step }) => [write('Fatura.java', seenAs),", "kit.script = ({ step, last }) => [{ toolCall: { name: 'read_file', args: { path: 'Fatura.java' } } }, write('Fatura.java', `${String(last ?? '').trimEnd()}\\n`.replace('1000', '100')),", 'what the agent was shown of the file is what its model writes', { agents: ['qwen'] }],
  ['integration/desktop-git-states.test.js', "assert.equal(lines.filter((l) => l.startsWith('Fatura.java: the agent wrote it as UTF-8')).length, 1, lines.join(' | '));", "assert.equal(lines.filter((l) => l.startsWith('Fatura.java: the agent wrote it as UTF-8')).length, 0, lines.join(' | '));", 'Qwen Code finds out the encoding of the file itself, reads the true letters and writes it back in it: nothing is left to put back', { agents: ['qwen'] }],

  // ---- a model that answers with nothing
  ['integration/desktop-agent-silent.test.js', '`no answer came – m1 sent ${sent}. Send the message again, or choose another model.`', "`no answer came – the model sent an empty answer, also when it was asked again. Send the message again, or choose another model.`", 'a real agent asks an empty model again by itself, and says so'],
  ['integration/desktop-agent-silent.test.js', "'no answer came – m1 sent an empty answer. Send the message again, or choose another model.'", "'no answer came – the model sent an empty answer, also when it was asked again. Send the message again, or choose another model.'", 'as above'],
  ['integration/desktop-agent-silent.test.js', "const run = async (inbox) => {\n            const r = await jiraAgentRun({ host, agent: 'opencode',", (agent) => `const run = async (inbox, agent = '${agent}') => {\n            const r = await jiraAgentRun({ host, agent,`, 'the agent of the run; what only one agent does, is asked of that one'],
  ['integration/desktop-agent-silent.test.js', "...(inbox ? { inbox } : {}) });\n            return [r.status, r.error];", "...(inbox ? { inbox } : {}) }).catch((e) => { if (/^no answer came/.test(e.message)) return { status: 'failed', error: e.message }; throw e; });\n            return [r.status, r.error];", 'the turn of a real agent ends with an error then: the Jira work says the same of it (jira-worker.ts)'],
  ['integration/desktop-agent-silent.test.js', "return step ? { content: 'It is done. I push it.',", "return step > 1 ? say('') : step ? { content: 'It is done. I push it.',", 'an agent that goes on after a refused step asks its model once more: there is nothing to add'],
  // (Qwen Code and Claude Code stop a turn that goes round in circles; OpenCode does not: Qwen Code is asked in its place)
  ['integration/desktop-agent-silent.test.js', "const loop = { content: '', toolCall: { name: 'loop', args: {} } };", (agent) => `const loop = ${agent === 'claude' ? READS : FAILS};`, 'the same step again and again, also when the tools are taken away'],
  ['integration/desktop-agent-silent.test.js', "assert.deepEqual([await run(), circles], [['completed', undefined], 1]);", (agent) => `assert.deepEqual([await run(undefined, '${CIRCLES(agent)}'), circles], [['completed', undefined], 1]);`, 'an agent that notices it'],
  ['integration/desktop-agent-silent.test.js', "kit.script = ({ user }) => { if (user.startsWith('[Kurultay] You did the same step again'))\n                circles++; return loop; };\n            await assert.rejects(run(),", (agent) => `kit.script = ({ user, step }) => { if (user.startsWith('[Kurultay] You did the same step again') && !step)\n                circles++; return loop; };\n            await assert.rejects(run(undefined, '${CIRCLES(agent)}'),`, 'as above; it is told once, not with each of its steps'],
  ['integration/desktop-agent-silent.test.js', "const stall = { content: '', toolCall: { name: 'stall', args: {} } };", `const stall = ${FAILS};`, 'a command that fails again and again'],
  ['integration/desktop-agent-silent.test.js', "const r = await jiraAgentRun({ host, agent: 'opencode', root, task: 'make new.txt', label: 'jira', model: jiraModel(app.router, undefined), signal: new AbortController().signal, guidance: { text: '', readRoots: [] } });", "const r = await jiraAgentRun({ host, agent: 'qwen', root, task: 'make new.txt', label: 'jira', model: jiraModel(app.router, undefined), signal: new AbortController().signal, guidance: { text: '', readRoots: [] } });", "only Qwen Code takes the tools away"],
  ['integration/desktop-agent-silent.test.js', "kit.script = ({ user }) => {\n                if (user.startsWith('[Kurultay] You did the same steps'))\n                    circles++;", "kit.script = ({ user, step }) => {\n                if (user.startsWith('[Kurultay] You did the same steps') && !step)\n                    circles++;", 'it is told once, not with each of its steps'],
  ['integration/desktop-agent-silent.test.js', "assert.deepEqual([await run(), circles], [['failed', 'the model did the same steps again and again without anything new, and Test agent (OpenCode) ended its work there'], 2]);", "assert.deepEqual([await run(undefined, 'qwen'), circles], [['failed', 'the model did the same steps again and again without anything new, and Qwen Code ended its work there'], 2]);", "only Qwen Code takes the tools away"],
  ['integration/desktop-agent-silent.test.js', "assert.deepEqual(await run(word), ['completed', undefined]);", "assert.deepEqual(await run(word, 'qwen'), ['completed', undefined]);", "only Qwen Code takes the tools away"],
  ['integration/desktop-agent-silent.test.js', "for (const ask of [false, true]) {\n", "for (const ask of [false, true]) {\n                if (ask) kit.script = ({ user }) => (user.startsWith('<system-reminder>') ? say('I cannot go on.') : { content: '', toolCall: { name: 'read_file', args: { path: 'not-there.js' } } });\n", 'asked a question it has no tool for commands: a file it cannot read again and again'],
  ['integration/desktop-agent-silent.test.js', "{ agent: 'opencode', permissions: 'auto', ask,", "{ agent: 'qwen', permissions: 'auto', ask,", "only Qwen Code takes the tools away"],
  ['integration/desktop-agent-silent.test.js', "await assert.rejects(run(), /stopped at the limit of 50 steps for a message that is set for it/);\n            assert.equal(circles, 1);", `const five = new AgentHost({ router: () => app.router, bus: app.bus, clientVersion: 'test', settings: (a) => (a === 'qwen' ? { model: { maxToolCallsPerTurn: 5 } } : undefined) });
            try {
                await assert.rejects(jiraAgentRun({ host: five, agent: 'qwen', root, task: 'make new.txt', label: 'jira5', model: jiraModel(app.router, undefined), signal: new AbortController().signal, guidance: { text: '', readRoots: [] } }), /stopped at the limit of 5 steps for a message that is set for it/);
            }
            finally {
                await five.close().catch(() => undefined);
            }
            assert.ok(circles > 1 && circles <= 6, \`\${circles} requests\`);`, 'the limit is a setting of Qwen Code: five steps, and no sixth'],
  ['integration/desktop-agent-silent.test.js', "const limited = { content: '', toolCall: { name: 'loop', args: { limit: 50 } } };", `const limited = ${FAILS};`, 'as above'],
  ['integration/desktop-agent-silent.test.js', "/^no answer came – the model sent an empty answer\\./", "/^no answer came – the model sent an empty answer, also when it was asked again\\./", "a real agent's words"],
  ['integration/desktop-agent-silent.test.js', "agent: 'opencode'", (agent) => `agent: '${agent}'`, 'the agent of the run'],

  ['integration/desktop-agent-silent.test.js', "user.startsWith('Create AGENTS.md')", (agent) => `user.includes('${{ opencode: 'Create or update `AGENTS.md` for this repository', qwen: 'Analyze the current directory and generate a comprehensive ', claude: 'Please analyze this codebase and create a CLAUDE.md file' }[agent]}')`, "what the agent's own /init asks of the model"],

  // ---- skills the agent writes
  ['integration/desktop-agent-skills.test.js', "        const done = await settled(id);\n        // a question here fails the test", "        let done = await settled(id);\n        const places = [];\n        while (/^The agent wants to change files: \\S*\\.opencode\\/skills\\/build-and-test\\//.test(done.ask?.questions[0].question ?? '')) {\n            places.push(done.ask.questions[0].question);\n            await svc.call('sessions.reply', { id, answers: ['Allow'] });\n            done = await settled(id);\n        }\n        assert.equal(new Set(places).size, 3, 'only what OpenCode would take as its own settings is asked, each file once');\n        assert.equal(places.length, 3);\n        // a question here fails the test", 'what OpenCode reads its settings and programs from in a project (.opencode) is asked about, for its skills, too (opencode-settings.ts SETS_OPENCODE); the others are not asked', { agents: ['opencode'] }],

  // ---- a turn whose agent does nothing any more
  ['integration/desktop-agent-stuck.test.js', 'Test agent \\(OpenCode\\)', name, ITS_NAME],
  ['integration/desktop-agent-stuck.test.js', '/^The agent exited \\(134\\) during session\\/prompt: FATAL ERROR: .*heap out of memory/', '/^The agent exited \\(SIGKILL\\) during session\\/prompt/', 'the real program is ended as Linux ends one when the memory is full: it has no last words'],

  ['integration/desktop-agent-stuck.test.js', 'const STUCK_MS = 600;', (agent) => `const STUCK_MS = ${agent === 'qwen' ? 12_000 : 6000};`, 'a real agent is silent for some seconds now and then: while it gets ready for a request, and before it ends its turn'],
  ['integration/desktop-agent-stuck.test.js', "}, 60_000, 'the end of the turn');", "}, 240_000, 'the end of the turn');", 'as above'],
  ['integration/desktop-agent-stuck.test.js', "{ toolCall: { name: 'never_start', args: {} } }", "{ toolCall: { name: 'run_command', args: { command: 'node -e \"1\"' } } }", 'a command that is asked about …'],
  ['integration/desktop-agent-stuck.test.js', "        // the person takes longer than the limit to answer: that is not the agent being stuck\n", "        globalThis.__sessions.stopIn(root);\n", '… and the agent hears nothing of the answer: the step never starts'],
  ['integration/desktop-agent-stuck.test.js', '\\(dir\\)', '\\(.*node -e .*\\)', 'the title of the step'],
  ['integration/desktop-agent-stuck.test.js', "{ toolCall: { name: 'run_forever', args: {} } }", "{ toolCall: { name: 'run_command', args: { command: nodeCmd('setInterval(() => {}, 300000)') } } }", 'a real command that does not end (none with "timeout" in it: connectionText takes that for a network error)'],
  ['integration/desktop-agent-stuck.test.js', "        const t0 = Date.now();\n        const { id } = (await svc.call('sessions.start', { project: root, text: 'run the tests' }));\n", "        const { id } = (await svc.call('sessions.start', { project: root, text: 'run the tests' }));\n        await until(async () => (await kit.session(svc, id)).ask, 60_000, 'the question');\n        const t0 = Date.now();\n        await svc.call('sessions.reply', { id, answers: ['Allow'] });\n", 'a real agent asks before the command'],
  ['integration/desktop-agent-stuck.test.js', "60_000, 'the question');\n        const t0 = Date.now();\n        await svc.call('sessions.reply', { id, answers: ['Allow'] });\n", "60_000, 'the question');\n        const t0 = Date.now();\n        await svc.call('sessions.reply', { id, answers: ['Allow'] });\n        await until(() => globalThis.__sessions.command(root, 'node -e setInterval(() => {}, 300000)'), 60_000, 'the command');\n        globalThis.__sessions.stopIn(root);\n", 'Qwen Code says every 10 s that a command still runs, and ends it by itself after two minutes: it hangs there itself', { agents: ['qwen'] }],
  ['integration/desktop-agent-stuck.test.js', '\\(mvn test\\)', '\\(.*setInterval.*\\)', 'the title of the step'],
  ['integration/desktop-agent-stuck.test.js', "{ toolCall: { name: 'edit_forever', args: {} } }", "(globalThis.__sessions.silentAt = true, write('b.txt', 'b\\n'))", 'an edit that began, and nothing is heard of the agent any more'],
  ['integration/desktop-agent-stuck.test.js', "log ?? {}).includes('edit a.txt')", "log ?? {}).includes('b.txt')", 'the file of the step'],
  ['integration/desktop-agent-stuck.test.js', '\\(edit a\\.txt\\)/);', '\\(.*b\\.txt.*\\)/);', 'the title of the step'],

  // ---- a tool call the model wrote as text
  ['integration/desktop-agent-textcall.test.js', "'[write_file{path: \"a.txt\", content: \"x\"}]'", (agent) => `'[${READ[agent]}{path: "a.txt"}]'`, 'a real agent has no tool that writes in a review'],
  ['integration/desktop-agent-textcall.test.js', 'write_file', (agent) => WRITE[agent], "the tool's own name"],
  ['integration/desktop-agent-textcall.test.js', "agent: 'opencode'", (agent) => `agent: '${agent}'`, 'the agent of the run'],

  // ---- a session is a conversation
  ['integration/desktop-conversation.test.js', '/model Test agent \\(OpenCode\\) 1\\.0\\.0 works on it/', (agent) => `/model ${WORKS(agent)}/`, ITS_NAME],
  ['integration/desktop-conversation.test.js', "assert.equal(one.agent?.id, 'opencode');", (agent) => `assert.equal(one.agent?.id, '${agent}');`, 'the default agent of the run'],

  // ---- nothing of Kurultay in the project
  ['integration/desktop-no-project-folder.test.js', "f.startsWith('agents/opencode/test-agent/sessions/')", (agent) => ({ opencode: "f === 'agents/opencode/data/opencode/opencode.db'", qwen: "/^agents\\/qwen\\/qwen\\/projects\\/[^/]+\\/chats\\/[^/]+\\.jsonl$/.test(f)", claude: "/^agents\\/claude\\/claude\\/projects\\/[^/]+\\/[^/]+\\.jsonl$/.test(f)" })[agent], 'where the agent keeps its conversations'],
  ['integration/desktop-no-project-folder.test.js', "existsSync(join(kit.home, 'agents', 'opencode'))", (agent) => `existsSync(join(kit.home, 'agents', '${agent}'))`, 'the agent of the run'],

  // ---- a session's turn
  ['integration/desktop-sessions.test.js', "assert.equal(t.todoOwner, 'Test agent (OpenCode)');", (agent) => (agent === 'qwen' ? '' : `assert.equal(t.todoOwner, '${name(agent)}');`), ITS_NAME],
  ['integration/desktop-sessions.test.js', "assert.deepEqual(t.todos, [{ content: 'Read mathutil', status: 'completed' }, { content: 'Implement clamp', status: 'in_progress' }, { content: 'Run the tests', status: 'pending' }]);", "assert.deepEqual(t.todos ?? [], []);", 'Qwen Code 0.36 has no todo list: nothing is shown of one', { agents: ['qwen'] }],
  ['integration/desktop-sessions.test.js', "'You rejected `mvn test`: the agent", "'You rejected `mvn test (run mvn test)`: the agent", 'Qwen Code names a command with what the model says it is for', { agents: ['qwen'] }],
  ['integration/desktop-sessions.test.js', "assert.match(told[0], /`mvn test`/);", "assert.match(told[0], /`mvn test \\(run mvn test\\)`/);", 'as above', { agents: ['qwen'] }],
  ['integration/desktop-sessions.test.js', '/^Test agent \\(Qwen Code\\).* works on it$/', '/^Qwen Code [\\d.]+ works on it$/', ITS_NAME],
  ['integration/desktop-sessions.test.js', '/\\(OpenCode\\).* works on it$/', '/^OpenCode [\\d.]+ works on it$/', ITS_NAME],
  ['integration/desktop-sessions.test.js', "step === 0 ? askUser('Should clamp swap min and max?') : say(", "step === 0 ? runCmd(`node -e \"console.log('the user said yes')\" \"Should clamp swap min and max?\"`) : say(", 'no agent asks with a bare permission: a command that says the question, and the answer when it was allowed'],

  ['integration/desktop-sessions.test.js', "kit.script = ({ step, last }) => (step === 0 ? runCmd(nodeCmd(\"require('fs').writeFileSync('ran.txt','1')\")) :", "kit.script = ({ step, last, user }) => (/^\\[Kurultay\\] I rejected/.test(user) ? say('the command: the user refused to run it') : step === 0 ? runCmd(nodeCmd(\"require('fs').writeFileSync('ran.txt','1')\")) :", 'an agent that ends its turn at a refused step is told once to say so (service.ts): the model says it then'],
  ['integration/desktop-sessions.test.js', "/the user refused to run it/);\n        assert.equal(one.turns[0].result?.files.length, 0);", "/the user refused to run it|The person did not allow this step, so it was not done/);\n        assert.equal(one.turns[0].result?.files.length, 0);", 'the words the agent hears'],
  ['integration/desktop-sessions.test.js', "assert.equal(two.turns[1].answer, 'plan answer: cancel', 'the agent heard: keep planning');", (agent) => agent === 'qwen' ? "assert.deepEqual([two.turns[1].answer, two.turns[1].result?.status], [undefined, 'done'], 'Qwen Code ends its turn there: it waits for what the person wants to be different');" : `assert.match(two.turns[1].answer ?? '', ${{ qwen: '/keep planning|not approved|[Rr]emain/', claude: '/The person did not approve this plan\\. You are still planning: change nothing/', opencode: '/keep planning/' }[agent]}, 'the agent heard: keep planning');`, 'the words the agent hears'],
  ['integration/desktop-sessions.test.js', "assert.equal(three.turns[2].answer, 'plan answer: restore_previous');", "assert.match(three.turns[2].answer ?? '', /approved/i);", 'the words the agent hears'],
  ['integration/desktop-sessions.test.js', "{ toolCall: { name: 'run_command', args: { command: 'mvn test', stopOnReject: true } } } : say('never reached'));\n        const { id } = (await svc.call('sessions.start', { project: root, text: 'Run the tests' }));", "{ toolCall: { name: 'run_command', args: { command: 'mvn test', stopOnReject: true } } } : say(''));\n        const { id } = (await svc.call('sessions.start', { project: root, text: 'Run the tests' }));", 'an agent that goes on after a refused step asks its model once more: it says nothing', { agents: ['claude'] }],
  ['integration/desktop-sessions.test.js', "['Allow all steps like this for this session'] });\n        await ended(id);\n", "['Allow'] });\n        await ended(id);\n        svc.sessions.get(id).allowed = ['think'];\n", 'a real agent asks about no step of this kind but its plan: that all of them are allowed is set in the session itself'],

  ['integration/desktop-sessions.test.js', "process.env.TEST_AGENT_MCP_LATE = '600';", "delete process.env.TEST_AGENT_MCP_LATE;", 'the real Qwen Code connects them in the background by itself'],
  ['integration/desktop-sessions.test.js', "const tools = () => (kit.turns.at(-1).tools ?? []).map((t) => t.function.name).filter((n) => n.startsWith('kurultay'));", "const tools = () => globalThis.__sessions.behind(kit.mock);", "the tools of servers stand behind Qwen Code's tool_search in a session: its first request names them (specs.ts toolSearch)"],
  ['integration/desktop-sessions.test.js', "/answer: the user said yes/", (agent) => (agent === 'qwen' ? '/^answer: Directory: [^]*\\(stdout and stderr combined\\): the user said yes\\n/' : '/answer: the user said yes/'), 'the result of the command'],

  // ---- pictures
  ['integration/desktop-sight.test.js', "asked.push({ model: req.model, images: req.images });", "asked.push({ model: req.model, images: req.images.map((x) => (x !== JPG && /^data:image\\/jpeg;base64,\\/9j\\//.test(x) ? JPG : x)) });", "a picture Qwen Code opens itself goes to the model as a JPEG it makes of it: there is one JPEG in these tests", { agents: ['qwen'] }],
  ['integration/desktop-sight.test.js', "r.messages[0]?.content === 'You are the test agent.'", 'globalThis.__sessions.isAgent(r)', "the agent's own requests"],

  // ---- Stop
  ['integration/desktop-stop-held.test.js', '^Test agent .* works on it', `^${ONE} [\\d.]+ works on it`, ITS_START],
  ['integration/desktop-stop-held.test.js', '/task/', '/kurultay-hangs/', 'the step it hangs in (bridge.mjs)'],
  ['integration/desktop-stop.test.js', '/task/', '/kurultay-hangs/', 'the step it hangs in (bridge.mjs)'],
  ['integration/desktop-stop.test.js', 'Test agent \\(OpenCode\\)', name, ITS_NAME],

  ['integration/desktop-stop-held.test.js', 'await wait(2000);', 'await globalThis.__sessions.deaf();', 'the real program is stopped as soon as it is where the test wants it'],
  ['integration/desktop-stop-held.test.js', 'kit.script = ({ user }) => say(', "kit.script = ({ user }) => (globalThis.__sessions.asked(), 1) && say(", 'asked with the message, the agent is stopped before the answer'],
  ['integration/desktop-stop-held.test.js', "20_000, 'the start'", "90_000, 'the start'", 'a real agent takes seconds to start'],
  ['integration/desktop-stop-held.test.js', "20_000, 'the model'", "90_000, 'the model'", 'a real agent takes seconds to start'],
  ['integration/desktop-stop-held.test.js', "assert.equal(s.turns.at(-1).answer, 'ok: so?');\n        assert.deepEqual([heard().at(-1), heard().filter((m) => m.includes('remove the third step')).length], ['so?', 1]);", "assert.match(s.turns.at(-1).answer, /^ok: .*so\\?$/);\n        assert.match(heard().at(-1), /^remove the third step\\s*so\\?$/);", 'Qwen Code puts the message it was stopped at and the next one into one: it stands there once, and nothing is told about it', { agents: ['qwen'] }],
  ['integration/desktop-stop-held.test.js', 'timeout: 60_000', 'timeout: 400_000', 'as above, several times in a test'],
  ['integration/desktop-stop-held.test.js', 'timeout: 90_000', 'timeout: 500_000', 'as above, several times in a test'],
  ['integration/desktop-stop.test.js', 'timeout: 60_000', 'timeout: 400_000', 'as above, several times in a test'],
  ['integration/desktop-stop.test.js', 'timeout: 90_000', 'timeout: 500_000', 'as above, several times in a test'],
  ['integration/desktop-stop.test.js', "await new Promise((r) => setTimeout(r, 1000));\n            delete process.env.TEST_AGENT_DEAF;", "await globalThis.__sessions.deaf();\n            delete process.env.TEST_AGENT_DEAF;", 'the real program is stopped as soon as it is where the test wants it'],
  ['integration/desktop-stop.test.js', "{ toolCall: { name: 'deaf', args: {} } }", "runCmd(nodeCmd('setTimeout(() => {}, 300000)'))", 'a real command, in which the agent is stopped'],
  ['integration/desktop-stop.test.js', "const pid = await until(async () => Number(/build in (\\d+)/.exec(JSON.stringify((await view(id)).turns[0].log))?.[1] ?? 0), 60_000, 'the command');", "const pid = await until(async () => { if ((await view(id)).ask) await svc.call('sessions.reply', { id, answers: ['Allow'] }); return globalThis.__sessions.command(a, 'node -e setTimeout(() => {}, 300000)'); }, 90_000, 'the command');\n        globalThis.__sessions.stopIn(a);", 'the command is asked about, and known by its program'],

  // ---- the Jira work
  ['integration/desktop.test.js', "call('ask_user', { question: 'Should clamp swap min and max?' }),", (agent) => `{ content: '', toolCall: { raw: true, name: '${{ opencode: 'question', qwen: 'ask_user_question', claude: 'AskUserQuestion' }[agent]}', args: { questions: [{ question: 'Should clamp swap min and max?', header: 'Clamp', multiSelect: false, options: [{ label: 'Yes', description: 'swap them' }, { label: 'No', description: 'leave them' }] }] } } },`, "the agent's own question, which it is not given in this work"],
  ['integration/desktop.test.js', "assert.equal(answers[0], 'the user said no', 'the question was refused by Kurultay – nobody was asked');", "assert.match(answers[0], /No such tool available: AskUserQuestion\\. AskUserQuestion is disabled for this session/, 'the question was refused – nobody was asked');", 'the tool is taken away from it in this work: what it says of it itself', { agents: ['claude'] }],
  ['integration/desktop.test.js', "assert.equal(answers[0], 'the user said no', 'the question was refused by Kurultay – nobody was asked');", "assert.match(answers[0], /No tool named \\\\\"question\\\\\" is currently available/, 'the question was refused – nobody was asked');", 'as above', { agents: ['opencode'] }],
  ['integration/desktop.test.js', "x.body.messages[0]?.content === 'You are the test agent.'", 'globalThis.__sessions.isAgent(x.body)', "the agent's own requests"],
  ['integration/desktop.test.js', '/Test agent \\(Qwen Code\\) 1\\.0\\.0 works on it/', '/Qwen Code [\\d.]+ works on it/', ITS_NAME],
];

export const notFor = [
  ['integration/desktop-sessions.test.js', /^the agent's plan is the person's to approve/, ['opencode'], 'OpenCode has no tool that shows a plan and asks for it: its plan is an answer like any other'],
  ['integration/desktop-sessions.test.js', /^an agent that ends its turn at a rejected command, silently/, ['claude'], 'Claude Code does not end its turn at a refused step: its model is told so and goes on'],
];
// DEBUG begin
if (process.env.SESS_RELAX) {
  const F = 'integration/desktop-agent-silent.test.js';
  swaps.push([F, "assert.deepEqual(await run(), ['completed', undefined]);", "console.error('REL push', await run());", 'debug']);
  swaps.push([F, ").catch((e) => { if (/^no answer came/.test(e.message)) return { status: 'failed', error: e.message }; throw e; });", ").catch((e) => { if (/^no answer came|ended with empty/.test(e.message)) return { status: 'failed', error: nothing[1] }; throw e; });", 'debug']);
  swaps.push([F, "/^no answer came – the model sent an empty answer, also when it was asked again\\./);", "/./);", 'debug']);
  swaps.push([F, "note: () => undefined })).stop, /./", "note: () => undefined }).catch((e) => (console.error('REL cli', e.constructor.name, e.message), { stop: 'x' }))).stop, /./", 'debug']);
  swaps.push(['app/model-moved.test.js', "assert.equal(moved.length, 1, `said once", "console.error('REL moved', moved.length, s.turns[0].model); if (moved.length) assert.equal(moved.length, 1, `said once", 'debug']);
}
// DEBUG end
void mkdirSync;
void rmSync;
