// The places of the tests of reviews and of Fix with AI that are about the stand-in itself, in the words of the real agent
// (see core-swaps.mjs).
import { existsSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';

/**
 * A step of a real agent goes on until a file is there (the stand-in has `until` for that): a file outside the project is
 * read once Kurultay has answered the agent's question about it, and a finding is taken once Kurultay's tool answers.
 * `asked`: the file the answer to the first waits for, `tools`: those its calls of review_comment wait for, one after the other.
 */
function hold({ AgentRuntime, AgentHost }, { asked, tools }) {
  const [rt, host] = [AgentRuntime.prototype, AgentHost.prototype];
  const was = [rt.onPermission, host.run];
  let on = true;
  const there = async (f) => { while (on && f && !existsSync(f)) await pause(20); };
  rt.onPermission = async function onPermission(req) {
    if (!/review_comment/.test(JSON.stringify(req.toolCall))) await there(asked);
    return was[0].call(this, req);
  };
  host.run = function run(agent, scope, o) {
    let n = 0;
    return was[1].call(this, agent, scope, { ...o, tools: o.tools?.map((t) => (t.name === 'review_comment' ? { ...t, call: async (a) => { await there(tools[n++]); return t.call(a); } } : t)) });
  };
  return () => { on = false; [rt.onPermission, host.run] = was; };
}
globalThis.__reviews = { hold };
const TITLE = { opencode: 'OpenCode', qwen: 'Qwen Code', claude: 'Claude Code' };
/** Kurultay's word to an agent that ended its turn at a step that is refused while it only reads */
const GOES_ON = '/^\\[Kurultay\\] `[^`]*` was not done: in this turn you only read/';
const ENDS_THERE = 'the agent ends its turn at a refused step (Qwen Code; OpenCode too), and Kurultay tells it to go on without it: its answer comes to that message';
const CHECKS = 'OpenCode and Qwen Code look at what the model gives a tool before they call it: a severity that is none is sent back to the model by the agent itself, which gives the comment once more';
const checks = { agents: ['opencode', 'qwen'] };
const RECORDS = 'where the agent keeps its conversations (its database or its files, in its own folder), not the stand-in\'s test-agent/sessions';
const HELD = 'a real agent\'s step is held where Kurultay answers it: the file of a note, which it asks about, and the finding';
const PROGRAMS = 'the agent\'s own programs, and what they had started, in place of the process the stand-in starts';
/** the agent's programs that hear nothing any more (bridge.mjs, deafen) */
const DEAF = "await until(() => globalThis.__bridge.deaf?.length, 20_000, 'the agent to hear nothing any more');\n        await wait(200);";
const GONE = 'a real agent is not given these tools at all in a review: a model that calls them all the same is told so by the agent';
/** … an edit and a command by the names the agent has for them, and what it says of a tool that is not there */
const OWN_TOOLS = {
  opencode: [['write', { path: 'src/a.cpp', content: 'broken' }], ['shell', { command: 'echo hacked > hacked.txt' }]],
  qwen: [['write_file', { file_path: 'src/a.cpp', content: 'broken' }], ['run_shell_command', { command: 'echo hacked > hacked.txt', is_background: false }]],
  claude: [['Write', { file_path: 'src/a.cpp', content: 'broken' }], ['Bash', { command: 'echo hacked > hacked.txt' }]],
};
const NO_TOOL = { opencode: ['/write/', '/shell/'], qwen: ['/write_file/', '/run_shell_command/'], claude: ['/No such tool available: Write\\b/', '/No such tool available: Bash\\b/'] };
const STEP_NAME = 'the step as the agent names it; OpenCode asks about a command (what it asks about an edit: see the other tests here)';
const refusedEnds = { agents: ['opencode', 'qwen'] };
/** a step that changes a file, which the agent asks about and ends its turn at when it is refused */
const REFUSED_STEP = {
  opencode: { title: 'echo too early > app.js', call: { name: 'run_command', args: { command: 'echo too early > app.js' } } },
  qwen: { title: 'Writing to app.js', call: { name: 'write_file', args: { path: 'app.js', content: 'too early\n' } } },
};

export const swaps = [
  // ---- Fix with AI on a merge request (GitLab and Azure DevOps)
  ['integration/mr-fix-suite.js', "if (user.includes('# Review comments on the merge request'))\n                    return [write('src/math.js', 'too early\\n')][step] ?? say(",
    `if (user.includes('# Review comments on the merge request') || ${GOES_ON}.test(user))\n                    return (${GOES_ON}.test(user) ? [] : [write('src/math.js', 'too early\\n')])[step] ?? say(`, ENDS_THERE],
  ['integration/mr-fix-suite.js', 'OpenCode needs about 12K for a session', (agent) => `${TITLE[agent]} needs about ${{ opencode: 12, qwen: 15, claude: 16 }[agent]}K for a session`, 'the window this agent needs'],

  // ---- a local review
  ['integration/desktop-local-review-flow.test.js', '?? (/A review of the changes not committed yet found this:/.test(user) ? (step === 0 ?',
    `?? (/A review of the changes not committed yet found this:/.test(user) || ${GOES_ON}.test(user) ? (step === 0 && !${GOES_ON}.test(user) ?`, ENDS_THERE],
  ['integration/desktop-local-review-flow.test.js', "user.startsWith('[Kurultay] `write app.js` was not done: in this turn you only read')", (agent) => `user.startsWith('[Kurultay] \`${REFUSED_STEP[agent].title}\` was not done: in this turn you only read')`, STEP_NAME, refusedEnds],
  ['integration/desktop-local-review-flow.test.js', "{ content: '', toolCall: { name: 'write_file', args: { path: 'app.js', content: 'too early\\n', stopOnReject: true } } }", (agent) => `{ content: '', toolCall: ${JSON.stringify(REFUSED_STEP[agent].call)} }`, STEP_NAME, refusedEnds],
  ['integration/desktop-local-review-flow.test.js', '/^The agent wanted to do `write app\\.js` and stopped there', (agent) => `/^The agent wanted to do \`${REFUSED_STEP[agent].title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\` and stopped there`, STEP_NAME, refusedEnds],
  ['integration/desktop-flow-review.test.js', "(/found this:/.test(user) ? (step === 0 ?", `(/found this:/.test(user) || ${GOES_ON}.test(user) ? (step === 0 && !${GOES_ON}.test(user) ?`, ENDS_THERE],
  ['integration/desktop-local-review.test.js', '/^Test agent \\(OpenCode\\) /', (agent) => `/^${TITLE[agent]} \\d+\\.\\d+/`, 'the agent\'s name and version'],
  ['integration/desktop-local-review.test.js', '/^Test agent \\(Qwen Code\\) /', '/^Qwen Code \\d+\\.\\d+/', 'the agent\'s name and version'],

  // ---- a review on the server
  ['app/reviews.test.js', "agent: 'opencode', model: 'other'", (agent) => `agent: '${agent}', model: 'other'`, 'the agent of this run is the one chosen for the review'],
  ['app/reviews.test.js', "['opencode', 'other']", (agent) => `['${agent}', 'other']`, 'the agent of this run is the one chosen for the review'],
  ['integration/review-suite.js', "                    call('review_comment', { path: 'src/total.cpp', line: 41, severity: 'whatever', comment: '`count` başlıkta bildirilmemiş.' }),\n",
    "                    call('review_comment', { path: 'src/total.cpp', line: 41, severity: 'whatever', comment: '`count` başlıkta bildirilmemiş.' }),\n                    call('review_comment', { path: 'src/total.cpp', line: 41, severity: 'minor', comment: '`count` başlıkta bildirilmemiş.' }),\n", CHECKS, checks],
  ['integration/review-suite.js', 'assert.match(answers[7], /^Taken: src\\/total\\.cpp:41\\.$/);', 'assert.match(answers[7], /severity/);\n            assert.match(answers[8], /^Taken: src\\/total\\.cpp:41\\.$/);', CHECKS, checks],
  ...(process.env.REVIEWS_PROBE ? [['integration/review-suite.js', '            // a reviewer that ends without a word and without a finding is asked once more: its answer then is the review\n', `            script = (step) => [call('review_comment', { path: 'README.md', line: 3, severity: 'nit', comment: 'Nokta eksik.' }), { content: '' }][step] ?? { content: '' };
            await svc.call('reviews.start', { id: id(1) });
            { const p = (await ended(svc, id(1))).review; (await import('node:fs')).appendFileSync(process.env.REVIEWS_PROBE, JSON.stringify([p.status, p.error, p.summary, p.findings.length]) + '\\n'); }
            await svc.call('reviews.discard', { id: id(1) }).catch(() => undefined);
`, 'probe']] : []),
  ['integration/review-edges-suite.js', "                    call('write_file', { path: 'src/a.cpp', content: 'broken' }),\n                    call('run_command', { command: 'echo hacked > hacked.txt' }),\n",
    (agent) => OWN_TOOLS[agent].map(([name, args]) => `                    { content: '', toolCall: { name: '${name}', args: ${JSON.stringify(args)}, raw: true } },\n`).join(''), GONE],
  ['integration/review-edges-suite.js', "assert.deepEqual([told[0], told[1]], ['the user refused', 'the user refused to run it']);", (agent) => `assert.match(told[0], ${NO_TOOL[agent][0]});\n            assert.match(told[1], ${NO_TOOL[agent][1]});`, GONE],
  ['integration/desktop-review-again.test.js', '/^The new review failed: .*ended without a word and without a finding/', (agent) => `/^The new review failed: .*(ended without a word and without a finding|${agent === 'qwen' ? 'Model stream ended with empty response text' : 'no answer came – the model sent an empty answer, also when it was asked again'})/`, 'an empty answer is an error of this agent\'s: that is the reason said (that it is not asked once more by Kurultay: see "a review can be stopped" in review-suite)'],

  // ---- files with a review
  ['integration/desktop-files-review.test.js', '.filter((f) => /test-agent[\\\\/]sessions[\\\\/].+\\.json$/.test(f)).map((f) => join(d, f))', '.filter((f) => /\\.(jsonl?|db|db-wal|txt|log)$/.test(f)).map((f) => join(d, f))', RECORDS],
  ['integration/desktop-files-review.test.js', '.filter((f) => /test-agent[\\\\/]sessions[\\\\/].+\\.json$/.test(f)).map((f) => join(p, f))', '.filter((f) => /[\\\\/]agents[\\\\/].*\\.(jsonl?|db|db-wal|txt|log)$/.test(f)).map((f) => join(p, f))', RECORDS],
  ['integration/desktop-files-review.test.js', "records().filter((f) => readFileSync(f, 'utf8').includes(needle))", "records().filter((f) => { try { return readFileSync(f).includes(Buffer.from(needle)); } catch { return false; } })", RECORDS],

  // ---- what a review waits for
  ['integration/desktop-review-now.test.js', "import { fakeHost, HOST_KINDS } from '../fake-git-host.js';", "import { fakeHost, HOST_KINDS } from '../fake-git-host.js';\nimport { AgentRuntime } from '../../src/agents/driver.js';\nimport { AgentHost } from '../../src/agents/host.js';", HELD],
  ['integration/desktop-review-now.test.js', `        // (its MCP servers are there a moment after a conversation opened: it stands open that long before it is asked)
        process.env.TEST_AGENT_MCP_LATE = '1000';
        script = (step) => [
            { ...read, toolCall: { name: 'read_file', args: { path: 'src/use.js', until: read1, beside } } },
            { content: '', toolCall: { name: 'review_comment', args: { path: 'src/calc.js', line: 2, severity: 'major', comment: 'It is three now.', until: found } } },
            { content: 'It multiplies by three now. '.repeat(20), chunkMs: 60 },
        ][step];`, `        let place;
        await svc.call('reviews.addNote', { root, text: (await svc.call('files.add', { name: 'rules.txt', data: Buffer.from('Say why.\\n') })).mark });
        const go = globalThis.__reviews.hold({ AgentRuntime, AgentHost }, { asked: read1, tools: [beside, found] });
        const finding = (line, comment) => ({ name: 'kurultay_review_comment', args: { path: 'src/calc.js', line, severity: 'major', comment } });
        script = (step, brief) => [
            { content: '', toolCall: { name: 'read_file', args: { path: (place = /path="([^"]+)"/.exec(brief)?.[1]) } }, also: [finding(99, 'A line that is not of the change.')] },
            undefined,
            { content: '', toolCall: finding(2, 'It is three now.') },
            { content: 'It multiplies by three now. '.repeat(20), chunkMs: 60 },
        ][step];`, HELD],
  ['integration/desktop-review-now.test.js', "[['read src/use.js'], [], true], 'the finding is on its way');", "[[`read ${place}`], [], true], 'the finding is on its way');", HELD],
  ['integration/desktop-review-now.test.js', "            svc.off('change', hear);\n            delete process.env.TEST_AGENT_MCP_LATE;", "            svc.off('change', hear);\n            go();", HELD],

  // ---- Stop of a review
  ['integration/desktop-stop-review.test.js', "reviewer((step) => [finding(2, 'const'), deaf][step]);", "globalThis.__bridge.deaf = undefined;\n        reviewer((step) => [finding(2, 'const'), deaf][step]);", PROGRAMS],
  ['integration/desktop-stop-review.test.js', "const pid = Number(/build in (\\d+)/.exec(JSON.stringify((await get(2)).review))[1]);\n        await wait(200);", `${DEAF}\n        const pids = globalThis.__bridge.deaf.flatMap((x) => x.pids);`, PROGRAMS],
  ['integration/desktop-stop-review.test.js', "until(() => h.seen > 0, 10_000 + TREE_WAIT, 'the second comment')", "until(() => h.seen > 0, 60_000, 'the second comment')", 'a real agent takes some seconds for each of the two steps before it, more on a busy machine; the time of the Stop itself is measured after this'],
  ['integration/desktop-stop-review.test.js', 'until(() => !lives(pid),', 'until(() => pids.every((p) => !lives(p)),', PROGRAMS],
  ['integration/desktop-stop-review.test.js', "reviewer((step) => [deaf][step], /You review a change in a project/);", "globalThis.__bridge.deaf = undefined;\n        reviewer((step) => [deaf][step], /You review a change in a project/);", PROGRAMS],
  ['integration/desktop-stop-review.test.js', "'the command');\n        await wait(200);\n        const t0 = Date.now();\n        await svc.call('local.stop', { root });", `'the command');\n        ${DEAF}\n        const t0 = Date.now();\n        await svc.call('local.stop', { root });`, PROGRAMS],
  ['integration/desktop-stop-review.test.js', "const app = kit.service({ reviewListTtlMs: 0, fetch: viaHold });", "globalThis.__bridge.deaf = undefined;\n        const app = kit.service({ reviewListTtlMs: 0, fetch: viaHold });", PROGRAMS],
  ['integration/desktop-stop-review.test.js', "const all = [JSON.stringify((await kit.session(app, sid)).turns), JSON.stringify(await app.call('local.get', { root: b }))].map((x) => Number(/build in (\\d+)/.exec(x)?.[1] ?? 0));\n            return all.every(Boolean) ? all : undefined;",
    "const all = [JSON.stringify((await kit.session(app, sid)).turns), JSON.stringify(await app.call('local.get', { root: b }))].map((x) => /build in/.test(x));\n            return all.every(Boolean) && (globalThis.__bridge.deaf?.length ?? 0) > 1 ? globalThis.__bridge.deaf.flatMap((x) => x.pids) : undefined;", PROGRAMS],
];

export const notFor = [
  ['desktop-local-review-flow.test.js', /^an agent that ends its turn at what it may not do while it weighs/, ['claude'], 'Claude Code does not end its turn at a refused step: the model is told of it and goes on in the same turn'],
];
