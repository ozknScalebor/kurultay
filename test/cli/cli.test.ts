import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { parseArgs } from '../../src/cli.js';
import { startMockServer, type MockReply, type MockRequest, type MockServerHandle } from '../../src/mock/server.js';
import { CLAMP_PROJECT, tmpProject, stateOf } from '../helpers.js';

const BIN = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..', 'bin', 'kurultay.js');
const TEST_AGENT = fileURLToPath(new URL('../scripted-acp-agent.js', import.meta.url));
const DONE = 'export function clamp(value, min, max) {\n  return Math.min(Math.max(value, min), max);\n}\n';

/** what the test agent's "model" does for each message of these tests */
function agentScript(r: MockRequest): MockReply | undefined {
  if (r.messages[0]?.content === 'You are the test agent (terminal).') return { content: `terminal: ${String(r.messages.at(-1)?.content ?? '')}` };
  if (r.messages[0]?.content !== 'You are the test agent.') return undefined;
  const at = r.messages.map((m) => m.role).lastIndexOf('user');
  const user = String(r.messages[at]?.content ?? '');
  const step = r.messages.slice(at + 1).filter((m) => m.role === 'tool').length;
  const last = String(r.messages.filter((m) => m.role === 'tool').at(-1)?.content ?? '');
  const call = (name: string, args: Record<string, unknown>): MockReply => ({ content: '', toolCall: { name, args } });
  if (/Implement clamp/.test(user)) return [call('write_file', { path: 'src/mathutil.js', content: DONE })][step] ?? { content: 'clamp is implemented.' };
  if (/Run the check/.test(user)) return [call('run_command', { command: 'node -e "require(\'fs\').writeFileSync(\'ran.txt\',\'1\')"' })][step] ?? { content: `the command: ${last}` };
  if (/Try to change/.test(user)) return [call('write_file', { path: 'notes.txt', content: 'x' })][step] ?? { content: `clamp is in src/mathutil.js (writing: ${last})` };
  if (/What did I ask before/.test(user)) return { content: r.messages.filter((m) => m.role === 'user').length > 1 ? 'You asked: Implement clamp' : 'nothing' };
  return { content: `told: ${user.includes('log-format') ? 'log-format' : '-'}` };
}

interface Result {
  code: number;
  stdout: string;
  stderr: string;
}

/** Run the real CLI asynchronously (the mock server lives in this process). */
function cli(args: string[], cwd: string, env: Record<string, string> = {}): Promise<Result> {
  return new Promise((resolve) => {
    execFile(process.execPath, [BIN, ...args], { cwd, env: { ...process.env, NO_COLOR: '1', HOME: cwd, USERPROFILE: cwd, KURULTAY_TEST_AGENT: TEST_AGENT, ...env }, timeout: 120_000 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : 1) : 0;
      resolve({ code, stdout, stderr });
    });
  });
}

/** Run the real CLI with text typed into it (the agent's own terminal interface). */
function cliTyped(args: string[], cwd: string, typed: string): Promise<Result> {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [BIN, ...args], { cwd, env: { ...process.env, NO_COLOR: '1', HOME: cwd, USERPROFILE: cwd, KURULTAY_TEST_AGENT: TEST_AGENT } });
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (d) => (stdout += String(d)));
    p.stderr.on('data', (d) => (stderr += String(d)));
    p.on('exit', (code) => resolve({ code: code ?? 1, stdout, stderr }));
    p.stdin.end(typed);
  });
}

describe('argument parsing', () => {
  it('parses commands, positionals, boolean and valued flags', () => {
    assert.deepEqual(parseArgs(['run', 'fix', 'the', 'bug', '--mode', 'race', '--dry-run', '--port=8000', '-y']), {
      cmd: 'run',
      positional: ['fix', 'the', 'bug'],
      flags: { mode: 'race', 'dry-run': true, port: '8000', y: true },
    });
    assert.deepEqual(parseArgs([]), { cmd: '', positional: [], flags: {} });
    assert.deepEqual(parseArgs(['probe', '--deep', '--ui']).flags, { deep: true, ui: true });
    assert.equal(parseArgs(['ask', '--members', '2', 'q']).flags.members, '2');
  });
});

describe('kurultay CLI (end-to-end against a mock LLM server)', () => {
  let mock: MockServerHandle;
  let root: string;

  before(async () => {
    // the bundled agent's stand-in (test/scripted-acp-agent.ts) asks this "model" what to do
    mock = await startMockServer([
      { id: 'cli-strong', quality: 'good', tools: true, ctx: 65536, handler: agentScript },
      // the terminal interface's request carries no tools, so either model may take it (which one: the router's
      // ranking, which moves with the speed measured on a busy machine) – both answer it the same way
      { id: 'cli-weak', quality: 'bad', tools: false, ctx: 16384, handler: (r: MockRequest) => (r.messages[0]?.content === 'You are the test agent (terminal).' ? agentScript(r) : undefined) },
    ]);
    root = tmpProject(CLAMP_PROJECT, { git: true });
  });
  after(async () => {
    await mock.close();
  });

  it('prints help and version', async () => {
    const help = await cli(['--help'], root);
    assert.equal(help.code, 0);
    assert.match(help.stdout, /Commands:/);
    for (const c of ['tui', 'run', 'ask', 'probe', 'jira', 'eval', 'swebench', 'init', 'skills', 'status', 'mock']) assert.match(help.stdout, new RegExp(`\\n  ${c}\\b`));
    assert.doesNotMatch(help.stdout, /Qwen/, 'the agents are named in THIRD-PARTY-AGENTS.md');
    // what Kurultay's own agent did is the bundled agent's now: the old commands say so
    for (const c of ['index', 'analyze', 'map', 'search', 'rewind', 'console', 'trajectories', 'stats']) {
      const gone = await cli([c], root);
      assert.equal(gone.code, 1, c);
      assert.match(gone.stdout, new RegExp(`"kurultay ${c}" is gone in this version`), c);
    }
    const v = await cli(['--version'], root);
    assert.equal(v.code, 0);
    assert.match(v.stdout.trim(), /^\d+\.\d+\.\d+$/);
  });

  it('fails with a helpful message when there is no configuration', async () => {
    const empty = tmpProject({ 'a.c': 'int a;' });
    const r = await cli(['status'], empty, { HOME: empty, USERPROFILE: empty });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /kurultay init/);
    const unknown = await cli(['frobnicate'], root);
    assert.equal(unknown.code, 1);
    assert.match(unknown.stdout, /Unknown command/);
  });

  it('init creates config, rule templates and detects test commands; does not overwrite', async () => {
    const r = await cli(['init'], root);
    assert.equal(r.code, 0, r.stderr);
    const cfgPath = join(root, 'kurultay.config.json');
    assert.ok(existsSync(cfgPath));
    // the templates are in Kurultay's folder for the project; the project itself gets its configuration file and nothing else
    for (const p of ['rules/general.md', 'rules/java.md', 'skills/add-new-driver/SKILL.md', 'skills/add-new-driver/references/interface-rules.md', 'review_rules.md']) assert.ok(existsSync(join(stateOf(root), p)), p);
    assert.ok(!existsSync(join(root, '.kurultay')), 'nothing of Kurultay in the project');
    assert.doesNotMatch(r.stdout, /gitignore/);
    const again = await cli(['init'], root);
    assert.match(again.stdout, /already exists/);
    // point the config at the mock server
    const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
    delete cfg.baseUrl;
    delete cfg.apiKey;
    delete cfg.models;
    cfg.endpoints = [{ name: 'mock', baseUrl: mock.url, apiKey: '${MOCK_KEY:-none}' }];
    cfg.verify = { test: 'node test.js' };
    writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));
  });

  it('probe writes the capability report', async () => {
    const r = await cli(['probe', '--quick'], root);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /cli-strong@mock/);
    assert.ok(existsSync(join(stateOf(root), 'capabilities.json')));
    assert.ok(existsSync(join(stateOf(root), 'CAPABILITIES.md')));
  });

  it('skills lists, validates and scaffolds skills', async () => {
    const list = await cli(['skills'], root);
    assert.equal(list.code, 0, list.stderr);
    assert.match(list.stdout, /add-new-driver/);
    const made = await cli(['skills', 'new', 'log-format', '--description', 'Rules for the log line format'], root);
    assert.equal(made.code, 0, made.stderr);
    assert.ok(existsSync(join(stateOf(root), 'skills', 'log-format', 'SKILL.md')));
    const dup = await cli(['skills', 'new', 'log-format'], root);
    assert.equal(dup.code, 1);
    const bad = await cli(['skills', 'new', 'Bad Name'], root);
    assert.equal(bad.code, 1);
    writeFileSync(join(stateOf(root), 'skills', 'log-format', 'SKILL.md'), '---\nname: log-format\n---\nno description');
    const broken = await cli(['skills'], root);
    assert.equal(broken.code, 1);
    assert.match(broken.stdout + broken.stderr, /description/);
    writeFileSync(join(stateOf(root), 'skills', 'log-format', 'SKILL.md'), '---\nname: log-format\ndescription: Log line format\n---\nKULLAN-LOG-777');
  });

  it('status shows the models and the bundled agents', async () => {
    const r = await cli(['status'], root);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /Models \(2, capability profile\)/);
    assert.match(r.stdout, /Agents:\n {2}OpenCode +\d+\.\d+\.\d+ +in the package · session, jira, review/);
  });

  it('Claude Code is not on this computer: status says what to do, and a command that names it ends with the reason before anything is done', async () => {
    const none = { KURULTAY_TEST_AGENT: '', KURULTAY_AGENTS_DIR: join(root, 'no-agents'), KURULTAY_CLAUDE_PATH: join(root, 'no-claude') };
    const asked = mock.log.length;
    const status = await cli(['status'], root, none);
    assert.match(status.stdout + status.stderr, /\n {2}Claude Code +Claude Code is not installed on this computer\. Kurultay works with the one you install yourself/);
    for (const args of [['run', 'x'], ['ask', 'x'], ['tui'], ['jira', '--once']]) {
      const r = await cli([...args, '--agent', 'claude'], root, none);
      assert.equal(r.code, 1, args[0]);
      assert.match(r.stderr + r.stdout, /Claude Code is not installed on this computer/, args[0]);
    }
    assert.ok(!mock.log.slice(asked).some((l) => JSON.stringify(l.body).includes('You are the test agent')));
  });

  it('… and one that is there and does not start: status says why, and a command that names it ends with that, without the places in Kurultay\'s code', async () => {
    const claude = join(root, 'claude-here.js');
    writeFileSync(claude, "console.error('GLIBC_2.38 not found'); process.exit(7)");
    const broken = { KURULTAY_TEST_AGENT: '', KURULTAY_AGENTS_DIR: join(root, 'no-agents'), KURULTAY_CLAUDE_PATH: claude };
    const why = `The Claude Code at ${claude} does not start: it ended with 7 and said: GLIBC_2.38 not found. Put that right, install it anew, or choose another agent.`;
    const status = await cli(['status'], root, broken);
    assert.ok((status.stdout + status.stderr).includes(`Claude Code ${' '.repeat(10)}${why}`) || /\n {2}Claude Code +The Claude Code at .* does not start: it ended with 7/.test(status.stdout), status.stdout);
    for (const args of [['run', 'x'], ['tui'], ['jira', '--once']]) {
      const r = await cli([...args, '--agent', 'claude'], root, broken);
      assert.equal(r.code, 1, args[0]);
      assert.ok((r.stderr + r.stdout).includes(why), r.stderr + r.stdout);
      assert.doesNotMatch(r.stderr + r.stdout, /\n\s+at /, args[0]);
    }
  });

  it('run requires a task', async () => {
    const r = await cli(['run'], root);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /A task is required/);
  });

  it('run: the agent does the task in the folder, its steps on stderr; it is told the project\'s skills', async () => {
    const r = await cli(['run', 'Implement clamp in src/mathutil.js'], root);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.match(readFileSync(join(root, 'src/mathutil.js'), 'utf8'), /Math\.min\(Math\.max/);
    assert.match(r.stdout, /clamp is implemented\.\n[\s\S]*Result: done · Test agent \(OpenCode\) 1\.0\.0/);
    assert.match(r.stderr, /Test agent \(OpenCode\) 1\.0\.0 · /);
    assert.match(r.stderr, /· write src\/mathutil\.js/);
    const first = mock.log.filter((l) => JSON.stringify(l.body).includes('Implement clamp')).at(0)!;
    assert.match(JSON.stringify(first.body), /log-format/, 'the skill written for the project is told to the new agent session');
  });

  it('run --continue goes on with the last conversation; --agent picks another agent', async () => {
    const r = await cli(['run', 'What did I ask before?', '--continue'], root);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /You asked: Implement clamp/);
    const g = await cli(['run', 'What did I ask before?', '--agent', 'qwen'], root);
    assert.match(g.stdout, /nothing\n[\s\S]*Test agent \(Qwen Code\)/, 'another agent: a conversation of its own');
    const bad = await cli(['run', 'x', '--agent', 'openhands'], root);
    assert.equal(bad.code, 1);
    assert.match(bad.stderr + bad.stdout, /no such agent: openhands/);
  });

  it('run asks before a command (no terminal: refused); --yes asks nothing', async () => {
    const asked = await cli(['run', 'Run the check'], root);
    assert.match(asked.stdout, /the command: the user refused to run it/);
    assert.ok(!existsSync(join(root, 'ran.txt')));
    const yes = await cli(['run', 'Run the check', '--yes'], root);
    assert.equal(yes.code, 0, yes.stdout + yes.stderr);
    assert.ok(existsSync(join(root, 'ran.txt')));
  });

  it('ask: the agent reads and answers, nothing changes', async () => {
    const r = await cli(['ask', 'Where is clamp? Try to change something'], root);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /clamp is in src\/mathutil\.js \(writing: the user refused\)/);
    assert.ok(!existsSync(join(root, 'notes.txt')));
  });

  it('tui opens the agent\'s own terminal interface on the gateway: what is typed reaches the model', async () => {
    const r = await cliTyped(['tui'], root, 'hello there\n');
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /test agent on http:\/\/127\.0\.0\.1:\d+/, 'the agent talks to Kurultay\'s gateway, not to the model server');
    assert.match(r.stdout, /agent> terminal: hello there/);
    assert.ok(mock.log.some((l) => JSON.stringify(l.body).includes('hello there')));
  });

  it('eval runs the suite\'s tasks with the agent; --validate checks the suite itself', async () => {
    const suiteDir = tmpProject({
      'suite.json': JSON.stringify({ name: 'mini', project: 'project', check: 'node hidden_test.js', tasks: [{ id: 'clamp', prompt: 'Implement clamp in src/mathutil.js', timeoutSec: 60 }] }),
      'project/src/mathutil.js': 'export function clamp() { throw new Error("TODO"); }\n',
      'project/package.json': '{"type":"module"}',
      'hidden/clamp/hidden_test.js': "import { clamp } from './src/mathutil.js';\nif (clamp(15, 0, 10) !== 10) process.exit(1);\n",
      'solutions/clamp/src/mathutil.js': DONE,
    });
    const v = await cli(['eval', suiteDir, '--validate'], root);
    assert.equal(v.code, 0, v.stdout + v.stderr);
    assert.match(v.stdout, /✓ 1 task valid/);
    const r = await cli(['eval', suiteDir], root, { KURULTAY_HOME: tmpProject({ 'config.json': readFileSync(join(root, 'kurultay.config.json'), 'utf8') }) });
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /single +1\/1 passed \(100%\)/);
    assert.match(r.stdout, /Report: .*\nJSON: /);
  });

  it('jira: --dry-run lists what would be done; startup writes and removes the log-in entry', async () => {
    const jira = createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.url?.startsWith('/rest/api/2/search')) res.end(JSON.stringify({ issues: [{ key: 'ABC-1', fields: { summary: 'fix it', description: '@kurultay fix it', status: { name: 'Open' }, comment: { comments: [] } } }] }));
      else if (req.url?.startsWith('/rest/api/2/myself')) res.end(JSON.stringify({ name: 'me', displayName: 'Me' }));
      else res.end('{}');
    });
    await new Promise<void>((r) => jira.listen(0, '127.0.0.1', r));
    try {
      const url = `http://127.0.0.1:${(jira.address() as { port: number }).port}`;
      const home = tmpProject({});
      const cfg = join(home, 'jira.json');
      writeFileSync(cfg, JSON.stringify({ endpoints: [{ name: 'mock', baseUrl: mock.url }], jira: { url, token: 't', repos: { ABC: 'https://g/team/abc.git' } } }));
      // assigned, never handed over: nothing to do without --issue or --all
      const none = await cli(['jira', '--dry-run', '--config', cfg], root, { KURULTAY_HOME: home });
      assert.equal(none.code, 0, none.stdout + none.stderr);
      assert.match(none.stdout, /1 issue assigned to you; nothing handed over to do – hand one over with --issue <key>, or every one with --all/);
      const r = await cli(['jira', '--dry-run', '--all', '--config', cfg], root, { KURULTAY_HOME: home });
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.match(r.stdout, /ABC-1/);
      const s = await cli(['jira', 'startup', '--config', cfg], home, { KURULTAY_HOME: home });
      assert.equal(s.code, 0, s.stdout + s.stderr);
      assert.match(s.stdout, /starts when you log in/);
      const gone = await cli(['jira', 'startup', '--remove'], home, { KURULTAY_HOME: home });
      assert.match(gone.stdout, /removed /);
    } finally {
      jira.close();
    }
  });

  it('the commands of the old agent say what took their place; an unknown command prints help; ask and eval need their argument', async () => {
    const gone = await cli(['map'], root);
    assert.equal(gone.code, 1);
    assert.match(gone.stdout, /"kurultay map" is gone in this version: the agent reads the project itself\./);
    const unknown = await cli(['frobnicate'], root);
    assert.equal(unknown.code, 1);
    assert.match(unknown.stdout, /Unknown command: frobnicate\n[\s\S]*Commands:/);
    const v = await cli(['--ascii', '--version'], root);
    assert.match(v.stdout.trim(), /^\d+\.\d+\.\d+/);
    const ask = await cli(['ask'], root);
    assert.equal(ask.code, 1);
    assert.match(ask.stderr, /A question is required/);
    const ev = await cli(['eval'], root);
    assert.equal(ev.code, 1);
    assert.match(ev.stderr, /A suite folder is required/);
    const sw = await cli(['swebench', 'frob'], root);
    assert.equal(sw.code, 1);
    assert.match(sw.stderr, /swebench prepare\|run\|collect/);
  });

  it('without a terminal the bare command prints help', async () => {
    const noTty = await cli([], root);
    assert.match(noTty.stdout, /Commands:/);
  });

  it('eval --score grades another agent\'s folder; eval --history lists earlier runs', async () => {
    const suiteDir = tmpProject({
      'suite.json': JSON.stringify({ name: 'mini', project: 'project', check: 'node hidden_test.js', tasks: [{ id: 'clamp', prompt: 'x', timeoutSec: 60 }] }),
      'project/src/mathutil.js': 'export function clamp() { throw new Error("TODO"); }\n',
      'project/package.json': '{"type":"module"}',
      'hidden/clamp/hidden_test.js': "import { clamp } from './src/mathutil.js';\nif (clamp(15, 0, 10) !== 10) process.exit(1);\n",
    });
    const done = tmpProject({ 'src/mathutil.js': 'export const clamp = (v, a, b) => Math.min(Math.max(v, a), b);\n', 'package.json': '{"type":"module"}' });
    const ok = await cli(['eval', suiteDir, '--score', done], root);
    assert.equal(ok.code, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout, /Score: 1\/1 tasks pass – clamp ✓/);
    const bad = await cli(['eval', suiteDir, '--score', join(suiteDir, 'project')], root);
    assert.equal(bad.code, 1);
    assert.match(bad.stdout, /0\/1 tasks pass – clamp ✗/);
    const kh = tmpProject({ 'eval-history.jsonl': JSON.stringify({ at: 'x', version: '0.9.0', suite: 'mini', tasks: ['clamp'], mode: 'single', stats: { attempts: 3, passed: 2, passRate: 2 / 3, avgSeconds: 30, avgTokens: 1, avgRequests: 5, trials: 3, passAtK: 1, passHatK: 0 } }) + '\n' });
    const h = await cli(['eval', '--history'], root, { KURULTAY_HOME: kh });
    assert.equal(h.code, 0);
    assert.match(h.stdout, /\| 0\.9\.0 \| mini \| single \| 1 \| 3 \| 66\.7% \| 100\.0% \| 0\.0% \|/);
  });

  it('config_template.json copied as is: Kurultay names the values still to fill in', async () => {
    const kh = tmpProject({ 'config.json': readFileSync(new URL('../../../config_template.json', import.meta.url), 'utf8') });
    const status = await cli(['status'], tmpProject({}), { KURULTAY_HOME: kh });
    assert.equal(status.code, 1);
    assert.match(status.stdout + status.stderr, /still has values to fill in: baseUrl, apiKey, models\[0\]/);
    assert.ok(existsSync(join(kh, 'settings.json')), 'the defaults file is written on the first start');
    assert.match(readFileSync(join(kh, 'settings.json'), 'utf8'), /"firstTokenTimeoutMs": 180000/);
    const none = await cli(['status'], tmpProject({}), { KURULTAY_HOME: tmpProject({}) });
    assert.match(none.stdout + none.stderr, /Copy config_template\.json from the Kurultay folder to .*config\.json/);
  });

  it('swebench: usage errors and collect without prepared tasks', async () => {
    const none = await cli(['swebench'], root);
    assert.equal(none.code, 1);
    assert.match(none.stderr, /prepare\|run\|collect/);
    const noData = await cli(['swebench', 'prepare'], root);
    assert.match(noData.stderr, /swebench prepare <dataset\.jsonl>/);
    const empty = tmpProject({});
    const c = await cli(['swebench', 'collect', '--dir', empty, '--name', 'qwen-code'], root);
    assert.equal(c.code, 1);
    assert.match(c.stderr, /tasks\.jsonl not found/);
    const r = await cli(['swebench', 'run', '--dir', empty], root);
    assert.match(r.stderr, /tasks\.jsonl not found/);
  });

  it('reports unreachable endpoints clearly', async () => {
    const dead = tmpProject({ 'a.c': 'int a;', 'kurultay.config.json': JSON.stringify({ endpoints: [{ name: 'dead', baseUrl: 'http://127.0.0.1:9/v1' }] }) });
    const r = await cli(['run', 'something'], dead);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /No model is reachable/);
  });
});
