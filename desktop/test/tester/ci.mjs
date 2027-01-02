#!/usr/bin/env node
// One job of the three-agent matrix on a GitHub machine (.github/workflows/three-agents.yml), or here:
//   node desktop/test/tester/ci.mjs <core|window|files|cells> <opencode|qwen|claude> <part, e.g. 2/4> [pattern or area:host] [words of cell names]
// Its results are lines that begin with "@@": they can be read from the job's log.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const [kind, agent, part = '1/1', what = '', only = ''] = process.argv.slice(2);
const [at, of] = part.split('/').map(Number);
const out = process.env.TESTER_OUT || mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), 'three-agents-'));
mkdirSync(join(out, 'tmp'), { recursive: true });
// (written at once: what process.exit follows is cut off otherwise)
const say = (o) => writeSync(1, `@@${JSON.stringify({ kind, agent, os: process.platform, ...o })}\n`);
const env = { ...process.env, REAL_AGENT: agent, REAL_AGENT_TRACE: join(out, 'trace.jsonl'), REAL_CLAUDE_PATH: process.env.KURULTAY_CLAUDE_PATH ?? '', TMPDIR: join(out, 'tmp'), TEMP: join(out, 'tmp'), TMP: join(out, 'tmp'), KURULTAY_ASCII: '0' };
const run = (args, cwd, more = {}) => new Promise((ok) => {
  const c = spawn(process.execPath, args, { cwd, env: { ...env, ...more }, stdio: ['ignore', 'inherit', 'inherit'] });
  c.on('close', ok);
});
const url = (p) => pathToFileURL(join(here, p)).href;
const report = join(out, 'lines.jsonl');
const reporters = ['--test-reporter=spec', '--test-reporter-destination=stdout', `--test-reporter=${url('lines-reporter.mjs')}`, `--test-reporter-destination=${report}`];
const t0 = Date.now();
let code = 1;
if (kind === 'core') {
  const all = readFileSync(join(here, 'core-files.txt'), 'utf8').split(/\s+/).filter(Boolean).filter((f) => !what || new RegExp(what).test(f));
  const mine = all.filter((_, i) => i % of === at - 1);
  code = await run(['--import', url('real-agent-core-hooks.mjs'), '--test', `--test-concurrency=${process.env.TESTER_CONCURRENCY ?? 2}`, '--test-timeout=600000', ...reporters, ...mine], root, { KURULTAY_TEST: '1' });
} else if (kind === 'window' || kind === 'files') {
  code = await run(['--import', url('real-agent-hooks.mjs'), ...reporters, ...(what ? [`--test-name-pattern=${what}`] : []), `test/${kind === 'window' ? 'ui' : 'files'}.test.mjs`], join(root, 'desktop'));
} else if (kind === 'cells') {
  // (several, one after another: area:host+area:host)
  code = 0;
  for (const w of what.split('+')) {
    const [area, host = 'gitlab'] = w.split(':');
    code = (await run([join(here, 'cells.mjs'), `--area=${area}`, `--agent=${agent}`, `--host=${host}`, `--out=${out}`, `--part=${part}`, ...(only ? [`--only=${only}`] : [])], root, { KURULTAY_CLAUDE_PATH: env.REAL_CLAUDE_PATH })) || code;
  }
}
const rows = (f) => (existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const results = kind === 'cells' ? rows(join(out, 'cells.jsonl')).map((c) => ({ file: `cells-${c.area}`, name: `${c.host} · ${c.cell}`, ok: c.ok, ms: c.ms, checks: c.checks.length, ...(c.ok ? {} : { why: [...c.checks.filter((x) => !x.ok).map((x) => `${x.name}: ${x.saw}`), c.error].filter(Boolean).join('\n').slice(0, 2500), told: c.told }) })) : rows(report);
// (on GitHub the files of the run are gone with the machine: their lines, too)
if (process.env.GITHUB_ACTIONS) for (const l of kind === 'cells' ? rows(join(out, 'cells.jsonl')) : rows(report)) writeSync(1, `##${JSON.stringify(l)}\n`);
const places = new Map(rows(env.REAL_AGENT_TRACE).filter((l) => l.declared).map((l) => [l.declared, l.file]));
for (const r of results) say({ ...r, ...(/core-it/.test(r.file) ? { file: places.get(r.name) ?? r.file } : {}) });
// who asked the models: the proof that this agent did the work
const asked = {};
for (const l of rows(env.REAL_AGENT_TRACE)) if (l.agent) asked[l.agent] = (asked[l.agent] ?? 0) + 1;
say({ end: true, part, what, code, ok: results.filter((r) => r.ok && !r.skip).length, skipped: results.filter((r) => r.skip).length, bad: results.filter((r) => !r.ok).length, asked, minutes: Math.round((Date.now() - t0) / 6000) / 10 });
writeFileSync(join(out, 'done'), String(code));
process.exit(results.length && results.every((r) => r.ok) ? 0 : 1);
