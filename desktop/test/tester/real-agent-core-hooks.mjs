// node --import ./real-agent-core-hooks.mjs --test dist/test/…: the repository's own tests of the core (sessions, Git,
// Jira, reviews on GitLab and on Azure DevOps), which run on the scripted stand-in, on a REAL agent. Nothing on the disk is
// changed: the built files are read with these words in place of theirs. REAL_AGENT = opencode | qwen | claude.
import { appendFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { bridged } from './bridge.mjs';
import { notFor, swaps } from './core-swaps.mjs';

const agent = process.env.REAL_AGENT;
if (!['opencode', 'qwen', 'claude'].includes(agent)) throw new Error('REAL_AGENT: opencode, qwen or claude');
const trace = process.env.REAL_AGENT_TRACE;
const note = (o) => trace && appendFileSync(trace, `${JSON.stringify(o)}\n`);
process.env.KURULTAY_CLAUDE_PATH ??= process.env.REAL_CLAUDE_PATH;
globalThis.__bridge = { missing: { push: (m) => note({ missing: m }) }, log: { push: (m) => note({ pid: process.pid, ...m }) }, bridged };

const edits = {
  '/dist/src/agents/host.js': (s) => s.replaceAll('process.env.KURULTAY_TEST_AGENT', 'undefined'),
  '/dist/src/agents/specs.js': (s) => s.replace(/export const DEFAULT_AGENT = '[a-z]+'/, `export const DEFAULT_AGENT = '${agent}'`),
  // (the service reads its settings with this table's defaults)
  '/dist/src/settings-catalog.js': (s) => s.replace("section: 'Which agent', type: 'enum', default: 'opencode'", `section: 'Which agent', type: 'enum', default: '${agent}'`),
  // (only a model with a script is one an agent is driven by)
  '/dist/src/mock/server.js': (s) => s.replace('export function startMockServer(models, port = 0) {', 'export function startMockServer(models, port = 0) { for (const m of models) if (m.handler) globalThis.__bridge.bridged(m);'),
  // a real agent takes seconds to start, the stand-in a tenth of one
  '/dist/test/desktop-agent.js': (s) => s.replace('ms = 60_000', 'ms = 120_000').replace('ms = 60000', 'ms = 120000'),
};
globalThis.__core = { notFor, note, agent };
/** the tests' own files: what they say of the stand-in, and which tests are not about this agent */
const ofTests = (url, src) => {
  let s = src;
  for (const [file, from, to, why, o = {}] of swaps) {
    if (!url.endsWith(file) || (o.agents && !o.agents.includes(agent))) continue;
    if (!s.includes(from)) { if (o.maybe) continue; throw new Error(`core-swaps: not in ${file} any more (${why}): ${from.slice(0, 120)}`); }
    s = s.replaceAll(from, () => (typeof to === 'function' ? to(agent) : to));
  }
  return s.replace(/from 'node:test'/, `from '${new URL('./core-it.mjs', import.meta.url).href}'`);
};
registerHooks({
  load(url, context, next) {
    const r = next(url, context);
    if (/\/dist\/test\/.*\.js$/.test(url) && r.source) r.source = ofTests(url, String(r.source));
    const k = Object.keys(edits).find((x) => url.endsWith(x));
    if (!k) return r;
    const src = String(r.source);
    const now = edits[k](src);
    if (now === src && agent !== 'opencode') throw new Error(`nothing to change in ${k}: has it changed?`);
    return { ...r, source: now };
  },
});
