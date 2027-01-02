// node --import ./real-agent-hooks.mjs <a window test>: the same test, its sessions, Jira works and reviews on a REAL
// agent instead of the scripted stand-in. REAL_AGENT = opencode | qwen | claude. Nothing of the test file is changed on the disk.
import { existsSync, readFileSync, writeFileSync, mkdirSync, appendFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join } from 'node:path';
import { bridged } from './bridge.mjs';

const agent = process.env.REAL_AGENT;
if (!['opencode', 'qwen', 'claude'].includes(agent)) throw new Error('REAL_AGENT: opencode, qwen or claude');
const trace = process.env.REAL_AGENT_TRACE;
const note = (o) => trace && appendFileSync(trace, `${JSON.stringify(o)}\n`);
const missing = [];
const log = [];
missing.push = (...x) => (x.forEach((m) => note({ missing: m })), Array.prototype.push.apply(missing, x));
log.push = (...x) => (x.forEach((m) => note(m)), x.length);

/** tests about the size of a model's window, agent by agent: on the agents and the windows they name */
/** … and the ones whose stand-in starts a command that is asked about by nobody */
const ASKS_NOTHING = /^Stop(:| pressed)/;
const OWN_WINDOWS = /context window is too small for the agent/;
/** what cannot be about an agent: [the test's name, the agents, why] */
const NOT_FOR = [
  [/^the agent's plan is asked with the plan on its lines/, ['opencode'], 'OpenCode has no tool that shows a plan and asks for it: its plan is an answer like any other'],
];
let now = '';
/** the apps a test started, for a picture of what each shows when it fails */
const windows = [];
const failed = async (name, e) => {
  if (!trace) return;
  const at = name.replace(/[^\w]+/g, '-').slice(0, 60);
  for (const [i, app] of windows.entries()) {
    const w = app.windows()[0];
    if (!w || w.isClosed()) continue;
    const text = await w.evaluate(() => document.body.innerText).catch((x) => x.message);
    await w.screenshot({ path: join(dirname(trace), `${at}-${i}.png`), timeout: 5000 }).catch(() => undefined);
    writeFileSync(join(dirname(trace), `${at}-${i}.txt`), `${e?.stack ?? e}\n\n${await w.evaluate(() => location.hash).catch(() => '')}\n${text}`);
  }
};
globalThis.__bridge = {
  missing, log,
  test: (testAsIs) => {
    const wrap = (fn) => fn && (async (t) => {
      note({ test: t.name });
      now = t.name;
      globalThis.__bridge.keepCtx = OWN_WINDOWS.test(now);
      try {
        return await fn(t);
      } catch (e) {
        await failed(t.name, e);
        throw e;
      }
    });
    return (name, ...rest) => {
      const not = NOT_FOR.find(([n, of]) => n.test(name) && of.includes(agent));
      return not ? testAsIs(name, { skip: not[2] }, () => undefined) : testAsIs(name, ...rest.slice(0, -1), wrap(rest.at(-1)));
    };
  },
  models: (list) => list.map(bridged),
  electron: (electronAsIs) => ({
    ...electronAsIs,
    launch: async (o) => {
      const env = { ...o.env };
      const standIn = 'KURULTAY_TEST_AGENT' in env;
      delete env.KURULTAY_TEST_AGENT;
      // (a test that is about the computer's own Claude Code says itself which one there is)
      env.KURULTAY_CLAUDE_PATH ??= process.env.REAL_CLAUDE_PATH;
      const home = env.KURULTAY_HOME;
      const file = join(home, 'settings.json');
      if (standIn) {
        mkdirSync(home, { recursive: true });
        const s = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
        writeFileSync(file, JSON.stringify({ ...s, agents: { ...(OWN_WINDOWS.test(now) ? {} : { session: agent, jira: agent, review: agent }), ...(ASKS_NOTHING.test(now) ? { permissions: 'auto' } : {}), ...s.agents } }));
      }
      const app = await electronAsIs.launch({ ...o, env });
      windows.push(app);
      if (process.env.REAL_AGENT_CALLS) {
        // which questions of the window the core was asked (the objective measure of what a run touched)
        const end = async () => {
          const calls = await app.evaluate(() => globalThis.__kurultayCalls ?? []).catch(() => []);
          note({ calls });
        };
        const close = app.close.bind(app);
        app.close = async () => (await end(), close());
      }
      return app;
    },
  }),
};

const NAMES = { opencode: 'OpenCode', qwen: 'Qwen Code', claude: 'Claude Code' };
const NAME = NAMES[agent];
/** the one a test changes to, where it changes the agent */
const OTHER = agent === 'qwen' ? 'opencode' : 'qwen';
/**
 * What a test says of the stand-in that cannot be true of a real agent, in the real agent's words: [file, what stands in
 * the test, what stands there instead, why]. `fault`: not another way of the agent but a fault that was found – the line
 * is passed over so that what comes after it is tried, too, and the fault stands in the report.
 */
const SWAPS = [
  ['ui', String.raw`/^✓ works · 1\.0\.0 · \d+\.\d s$/`, String.raw`/^✓ works · [\d.]+ · \d+\.\d s$/`, "the agent's own version"],
  ['ui', String.raw`assert.match(await w.locator('aside.details').textContent(), /Agent: OpenCode/);`, `assert.match(await w.locator('aside.details').textContent(), /Agent: ${NAME}/);`, 'the agent of the run'],
  // the agent of the run is the one the settings stand on; where a test changes it, to another one
  ['ui', "['qwen', 'opencode', 'ask-all']", `['qwen', '${agent}', 'ask-all']`, 'the agent of the run'],
  ['ui', "await w.getByLabel('Jira issues', { exact: true }).selectOption('opencode');", `await w.getByLabel('Jira issues', { exact: true }).selectOption('${agent}');`, 'the agent of the run'],
  ['ui', "[{}, 'opencode', 'ask-commands']", `[{}, '${agent}', 'ask-commands']`, 'the agent of the run'],
  ['ui', "assert.equal(await agentSel.inputValue(), 'opencode', 'Settings › Agents › Sessions');", `assert.equal(await agentSel.inputValue(), '${agent}');`, 'the agent of the run'],
  ['ui', "await agentSel.selectOption('qwen');\n  await toast(/From the next task on: Qwen Code\\./);", `await agentSel.selectOption('${OTHER}');\n  await toast(/From the next task on: ${NAMES[OTHER]}\\./);`, 'another agent'],
  ['ui', "value.agent.id, 'qwen');\n  await agentSel.selectOption('opencode');\n  await toast(/From the next task on: OpenCode\\./);", `value.agent.id, '${OTHER}');\n  await agentSel.selectOption('${agent}');\n  await toast(/From the next task on: ${NAME}\\./);`, 'another agent'],
  ['ui', "  await w.getByLabel('Agent', { exact: true }).selectOption('qwen');\n  await", `  await w.getByLabel('Agent', { exact: true }).selectOption('${OTHER}');\n  await`, 'another agent', true],
  ['ui', "assert.equal(got.agent.id, 'qwen');\n  assert.equal(await w.getByLabel('Agent', { exact: true }).inputValue(), 'qwen');", `assert.equal(got.agent.id, '${OTHER}');\n  assert.equal(await w.getByLabel('Agent', { exact: true }).inputValue(), '${OTHER}');`, 'another agent'],
  ['ui', "assert.equal(await jiraPick.inputValue(), 'opencode');", `assert.equal(await jiraPick.inputValue(), '${agent}');`, 'the agent of the run'],
  ['ui', "assert.equal(await mrPick.inputValue(), 'opencode');", `assert.equal(await mrPick.inputValue(), '${agent}');`, 'the agent of the run'],
  ['ui', String.raw`/^Test agent \(OpenCode\) 1\.0\.0$/`, `/^${NAME} [\\d.]+$/`, 'the agent of the run'],
  ['ui', "assert.equal(await agentPick.inputValue(), 'opencode');\n  await agentPick.selectOption('qwen');", `assert.equal(await agentPick.inputValue(), '${agent}');\n  await agentPick.selectOption('${OTHER}');`, 'another agent'],
  ['ui', String.raw`/^Test agent \(Qwen Code\) 1\.0\.0$/`, `/^${NAMES[OTHER]} [\\d.]+$/`, 'another agent'],
  ['ui', "assert.equal(await silent('What is in a.js?'), 'Failed: no answer came – one sent an empty answer. Send the message again, or choose another model.');", "assert.match(await silent('What is in a.js?'), /^Failed: no answer came – (one|the model) sent an empty answer(, also when it was asked again)?\\. Send the message again, or choose another model\\.$/);", 'a real agent asks an empty model again by itself'],
  // the question with Allow / Always / Reject: a command whose description is the question (bridge.mjs)
  ['ui', String.raw`/^The agent wants to do this: Should clamp also accept min > max \(swap them\)\?$/`, '/^The agent wants to run: .*Should clamp also accept min > max/', 'no agent asks with a bare permission'],
  ['ui', "['Allow', 'Allow all steps like this for this session', 'Reject']", "['Allow', 'Allow all commands for this session', 'Reject']", 'as above'],
  // the bridge stops the real agent's programs a moment after its command has begun (globalThis.__bridge.deaf): Stop is pressed when they hear nothing any more
  ['ui', "if (JSON.stringify(await read()).includes('build in')) return w.waitForTimeout(200);", "if (JSON.stringify(await read()).includes('build in')) { for (let k = 0; k < 400 && (globalThis.__bridge.deaf?.length ?? 0) <= (globalThis.__bridge.deafSeen ?? 0); k++) await w.waitForTimeout(50); globalThis.__bridge.deafSeen = globalThis.__bridge.deaf?.length ?? 0; return w.waitForTimeout(200); }", 'the real agent is stopped in its command, a moment after it began'],
  // (these tests run with "Never ask": a question of the agent is one of its own tool for it, which is asked all the same)
  ['ui', "if (/ask me$/.test(user)) return [{ content: '', toolCall: { name: 'ask_user', args: { question: 'May I?' } } },", "if (/ask me$/.test(user)) return [{ content: '', toolCall: { name: 'ask_user_question', args: { questions: [{ question: 'May I?', header: 'May I', options: [{ label: 'Allow', description: 'yes' }, { label: 'Reject', description: 'no' }] }] } } },", 'no agent asks with a bare permission'],
  // (a turn with no word at its end, after a step: that is said by the window; a real agent asked for the answer once more by itself, and says so)
  ...(agent === 'claude' ? [['ui', "assert.equal(await silent('Look at a.js'), 'The agent ended without an answer.');", "assert.equal(await silent('Look at a.js'), 'Failed: no answer came – the model sent an empty answer, also when it was asked again. Send the message again, or choose another model.');", 'Claude Code asks an empty model again also after a step']] : []),
  ...(agent === 'qwen' ? [['ui', "await w.locator('.turn').last().getByText('Kept planning; nothing changed.').waitFor({ timeout: 60_000 });", "await w.locator('.turn').last().locator('.result').waitFor({ timeout: 60_000 });", 'Qwen Code ends its turn there: it waits for what the person wants to be different']] : []),
  ...(agent === 'qwen' ? [['ui', String.raw`assert.match(await w.locator('aside.details [data-todos]').textContent(), /TODO · 1\/3/);`, '', 'Qwen Code 0.36 has no todo list']] : []),
  ...(agent !== 'claude' ? [
    ['ui', "await agentStage.locator('.fdetail .ln.cmd', { hasText: '$ node test.js' }).first().waitFor();", '', 'fault F2'],
    ['ui', "await dialog.locator('.worklog .ln.cmd', { hasText: '$ node test.js' }).first().waitFor();", '', 'fault F2'],
    ['ui', String.raw`/## Work[\s\S]*\$ node test\.js/`, String.raw`/## Work[\s\S]*node test\.js/`, 'fault F2'],
  ] : []),
];

registerHooks({
  load(url, context, next) {
    const r = next(url, context);
    if (!/\/desktop\/test\/(ui|files)\.test\.mjs$/.test(url)) return r;
    let src = String(r.source);
    const swap = (from, to) => {
      if (!src.includes(from)) throw new Error(`the test file has changed: ${from}`);
      src = src.replace(from, to);
    };
    swap("import { _electron } from 'playwright-core';", "import { _electron as electronAsIs } from 'playwright-core'; const _electron = globalThis.__bridge.electron(electronAsIs);");
    swap("import { after, before, test } from 'node:test';", "import { after, before, test as testAsIs } from 'node:test'; const test = globalThis.__bridge.test(testAsIs);");
    const at = /const \{ startMockServer(, DEFAULT_MOCK_MODELS)? \} = (await import\([^\n]+\)\.href\));/.exec(src);
    swap(at[0], `const { startMockServer: startAsIs${at[1] ?? ''} } = ${at[2]}; const startMockServer = (m, ...a) => startAsIs(globalThis.__bridge.models(m), ...a);`);
    const file = /(ui|files)\.test\.mjs$/.exec(url)[1];
    for (const [f, from, to, why, maybe] of SWAPS) {
      if (f !== file) continue;
      if (!src.includes(from) && !maybe) throw new Error(`the test file has changed (${why}): ${from}`);
      src = src.replaceAll(from, () => to);
    }
    return { ...r, source: src };
  },
});
