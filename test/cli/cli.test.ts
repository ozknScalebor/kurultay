import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { parseArgs } from '../../src/cli.js';
import { startMockServer, type MockServerHandle } from '../../src/mock/server.js';
import { CLAMP_PROJECT, tmpProject, stateOf } from '../helpers.js';

const BIN = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..', 'bin', 'kurultay.js');

interface Result {
  code: number;
  stdout: string;
  stderr: string;
}

/** Run the real CLI asynchronously (the mock server lives in this process). */
function cli(args: string[], cwd: string, env: Record<string, string> = {}): Promise<Result> {
  return new Promise((resolve) => {
    execFile(process.execPath, [BIN, ...args], { cwd, env: { ...process.env, NO_COLOR: '1', HOME: cwd, USERPROFILE: cwd, ...env }, timeout: 120_000 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : 1) : 0;
      resolve({ code, stdout, stderr });
    });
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
    mock = await startMockServer([
      { id: 'cli-strong', quality: 'good', tools: true, ctx: 65536 },
      { id: 'cli-weak', quality: 'bad', tools: false, ctx: 16384 },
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
    for (const c of ['init', 'probe', 'index', 'analyze', 'run', 'ask', 'map', 'search', 'status', 'mock']) assert.match(help.stdout, new RegExp(`\\n  ${c}\\b`));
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

  it('index, map and search work without any model', async () => {
    const idx = await cli(['index'], root);
    assert.equal(idx.code, 0, idx.stdout + idx.stderr);
    assert.match(idx.stdout, /index: 3 files/);
    const map = await cli(['map', '--tokens', '200'], root);
    assert.match(map.stdout, /src\/mathutil\.js/);
    assert.match(map.stdout, /clamp/);
    const search = await cli(['search', 'clamp'], root);
    assert.match(search.stdout, /src\/mathutil\.js:1-/);
  });

  it('probe writes the capability report', async () => {
    const r = await cli(['probe', '--quick'], root);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /cli-strong@mock/);
    assert.ok(existsSync(join(stateOf(root), 'capabilities.json')));
    assert.ok(existsSync(join(stateOf(root), 'CAPABILITIES.md')));
  });

  it('analyze produces the architecture document', async () => {
    const r = await cli(['analyze', '--drafts', '2'], root);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /files summarised/);
    assert.ok(existsSync(join(stateOf(root), 'ARCHITECTURE.md')));
    assert.ok(existsSync(join(stateOf(root), 'PROJECT_NOTES.md')));
    assert.match(r.stdout, /1 flow document\b/);
    assert.ok(existsSync(join(stateOf(root), 'flows', '01-main-flow.md')));
    assert.match(readFileSync(join(stateOf(root), 'ARCHITECTURE.md'), 'utf8'), /## Flow Documents/);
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

  it('status shows models, index and sessions', async () => {
    const r = await cli(['status'], root);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /Models \(2, capability profile\)/);
    assert.match(r.stdout, /Index: +3 files/);
  });

  it('run requires a task', async () => {
    const r = await cli(['run'], root);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /A task is required/);
  });

  it('run --dry-run leaves the project untouched; run --yes applies and exits 0', async () => {
    const dry = await cli(['run', 'Implement clamp in src/mathutil.js', '--dry-run', '--mode', 'single'], root);
    assert.ok(!/is gone/.test(dry.stdout), '--mode single still means what it meant');
    assert.equal(dry.code, 2, 'dry-run is not "completed"');
    assert.match(dry.stdout, /Result: dry-run/);
    assert.match(readFileSync(join(root, 'src/mathutil.js'), 'utf8'), /TODO/);
    const real = await cli(['run', 'Implement clamp in src/mathutil.js', '--yes'], root);
    assert.equal(real.code, 0, real.stdout + real.stderr);
    assert.match(real.stdout, /Result: completed/);
    assert.match(real.stdout, /Report: .*REPORT\.md/);
    assert.match(readFileSync(join(root, 'src/mathutil.js'), 'utf8'), /Math\.min\(Math\.max/, real.stdout + real.stderr);
    assert.match(real.stderr, /\d+ models · session/, 'live log on stderr');
  });

  it('run --req injects a requirements file', async () => {
    writeFileSync(join(root, 'req.md'), 'REQ-CLI-777 clamp must handle both bounds');
    const before = mock.log.length;
    // --mode is from earlier versions: a script that still names a mode with several models is told, and the task runs
    const old = await cli(['run', 'Implement clamp', '--req', 'req.md', '--dry-run', '--mode', 'race'], root);
    assert.match(old.stdout, /--mode race is gone: one agent works on a task, on one model at a time/);
    assert.match(old.stdout, /Result: dry-run/);
    assert.ok(mock.log.slice(before).some((l) => JSON.stringify(l.body).includes('REQ-CLI-777')));
  });

  it('run --skill preloads the named skill into the worker prompt', async () => {
    const before = mock.log.length;
    const r = await cli(['run', 'Implement clamp in src/mathutil.js', '--skill', 'log-format,olmayan', '--dry-run', '--mode', 'single'], root);
    assert.match(r.stderr + r.stdout, /olmayan/);
    assert.ok(mock.log.slice(before).some((l) => JSON.stringify(l.body).includes('KULLAN-LOG-777')));
  });

  it('ask answers through the council', async () => {
    const r = await cli(['ask', 'clamp nerede?'], root);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /src\/mathutil\.js/);
    assert.match(r.stdout, /council:/);
  });

  it('console: interactive mode over a pipe (workspace, question, exit)', async () => {
    const kh = tmpProject({ 'config.json': JSON.stringify({ endpoints: [{ name: 'mock', baseUrl: mock.url }], skills: { includeUser: false } }) });
    const r = await new Promise<Result>((resolve) => {
      const child = execFile(process.execPath, [BIN, 'console', '--workspace', root, '--no-probe', '--no-analyze'], { cwd: root, env: { ...process.env, NO_COLOR: '1', KURULTAY_HOME: kh, HOME: kh }, timeout: 60_000 }, (err, stdout, stderr) =>
        resolve({ code: err ? Number((err as { code?: number }).code ?? 1) : 0, stdout, stderr }),
      );
      child.stdin!.end('/status\nclamp nerede?\n/exit\n');
    });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /LLM settings/);
    assert.match(r.stdout, /Workspace: /);
    assert.match(r.stdout, /→ question/);
    assert.match(r.stdout, /– council: /);
    const noTty = await cli([], root);
    assert.match(noTty.stdout, /Commands:/, 'without a terminal the bare command prints help');
  });

  it('rewind undoes what the last applied run changed', async () => {
    assert.match(readFileSync(join(root, 'src/mathutil.js'), 'utf8'), /Math\.min/);
    const r = await cli(['rewind', '--yes'], root);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /1 file will be restored: src\/mathutil\.js/);
    assert.match(r.stdout, /✓ 1 file restored/);
    assert.match(readFileSync(join(root, 'src/mathutil.js'), 'utf8'), /TODO/);
    const again = await cli(['rewind', '--yes'], root);
    assert.equal(again.code, 1);
    assert.match(again.stderr, /already rewound/);
    const none = await cli(['rewind', 'nope'], root);
    assert.match(none.stderr, /No session to rewind: nope/);
    const noTty = await cli(['rewind'], tmpProject({ 'a.c': '' }));
    assert.match(noTty.stderr, /No applied task that can be rewound/);
  });

  it('run --approve-plan / --max-tokens stop the run; run --resume continues it', async () => {
    const none = await cli(['run', '--resume'], root);
    assert.equal(none.code, 1);
    assert.match(none.stderr, /no interrupted task to continue/);
    const bad = await cli(['run', 'x', '--max-tokens', 'many'], root);
    assert.match(bad.stderr, /--max-tokens must be a number/);
    const stopped = await cli(['run', 'Implement clamp in src/mathutil.js', '--approve-plan', '--max-tokens', '1', '--mode', 'single'], root);
    assert.equal(stopped.code, 2, stopped.stdout + stopped.stderr);
    assert.match(stopped.stdout, /Plan \(1 subtask;/);
    assert.match(stopped.stdout, /Not an interactive terminal; the plan is approved automatically/);
    assert.match(stopped.stdout, /Stopped: token budget used up.*kurultay run --resume/);
    const resumed = await cli(['run', '--resume', '--yes'], root);
    assert.match(resumed.stdout, /Resuming: /);
    assert.equal(resumed.code, 0, resumed.stdout + resumed.stderr);
    assert.match(resumed.stdout, /Result: completed[\s\S]*Usage: \d+ requests/);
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

  it('stats shows per-run and per-model usage; index --embed reports the retrieval mode', async () => {
    const r = await cli(['stats', '--runs', '3'], root);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /Last \d+ tasks?:/);
    assert.match(r.stdout, /\| Model \| Requests \| Tokens in/);
    assert.match(r.stdout, /\| cli-\w+@mock \| \d+ \|/);
    assert.match(r.stdout, /Learned success rate: cli-/);
    // the verified run above left its conversation as fine-tuning data
    const tj = await cli(['trajectories', '--out', join(root, 'ft.jsonl')], root);
    assert.equal(tj.code, 0, tj.stdout + tj.stderr);
    assert.match(tj.stdout, /✓ \d+ conversations? → /);
    const first = JSON.parse(readFileSync(join(root, 'ft.jsonl'), 'utf8').split('\n')[0]);
    assert.equal(first.messages[0].role, 'system');
    assert.ok(first.messages.some((m: { role: string }) => m.role === 'tool'));
    assert.ok(Array.isArray(first.tools) && first.meta.model.endsWith('@mock'));
    assert.match((await cli(['trajectories'], tmpProject({}))).stdout, /No verified task runs yet/);
    const empty = await cli(['stats'], tmpProject({}));
    assert.match(empty.stdout, /No task runs recorded yet/);
    const idx = await cli(['index', '--embed'], root);
    assert.equal(idx.code, 0, idx.stdout + idx.stderr);
    assert.match(idx.stdout, /semantic search: no embedding model/);
  });

  it('reports unreachable endpoints clearly', async () => {
    const dead = tmpProject({ 'a.c': 'int a;', 'kurultay.config.json': JSON.stringify({ endpoints: [{ name: 'dead', baseUrl: 'http://127.0.0.1:9/v1' }] }) });
    const r = await cli(['run', 'something'], dead);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /No model is reachable/);
  });
});
