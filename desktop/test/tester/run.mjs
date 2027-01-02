#!/usr/bin/env node
// Kurultay's end-to-end tester: starts the stand-in servers (Jira, Confluence, GitLab, Azure DevOps, the
// models), opens the real desktop window and goes through every mode as a developer does, scenario by
// scenario; then writes the report (report.md, report.html, trace.json, screenshots).
//
//   npm run build && (cd desktop && node scripts/prepare.mjs)
//   xvfb-run -a node desktop/test/tester/run.mjs [--only=<words>] [--rounds=N] [--latency=ms] [--out=dir]
//
// --rounds repeats the scenarios that can be repeated (projects, Ask, Jira, review) – a long soak; the report
// then shows whether a prompt gets slower or the memory grows round after round.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { clearInterval, setInterval } from 'node:timers';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';
import { startLlm } from './llm.mjs';
import { PAGE_RECORDER, wrapCalls } from './probe.mjs';
import { writeReport } from './report.mjs';
import { scenarios } from './scenarios.mjs';
import { Tester } from './tester.mjs';
import { git, startWorld } from './world.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const appDir = join(here, '..', '..');
const repo = join(appDir, '..');
const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')).map(([k, v]) => [k, v ?? true]));
const version = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')).version;
const latencyMs = Number(args.latency ?? 250);
const rounds = Number(args.rounds ?? 1);
const realAgent = args.agent && args.agent !== 'test' ? String(args.agent) : undefined;
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const out = args.out ? String(args.out) : join(appDir, 'test-output', 'tester', stamp);
mkdirSync(out, { recursive: true });

const trace = { llm: [], world: [] };
const llm = await startLlm({ repo, latencyMs, log: (e) => trace.llm.push(e) });
const world = await startWorld({ appVersion: version, log: (e) => trace.world.push(e) });
if (world.azure && !world.azure.error) {
  // the Azure stand-in keeps its own list of what it was asked: taken into the trace as it comes
  const seen = { n: 0 };
  setInterval(() => {
    const hits = world.azure.hits ?? [];
    for (; seen.n < hits.length; seen.n++) trace.world.push({ t: Date.now(), end: Date.now(), src: 'azure', method: '', path: String(hits[seen.n]), status: 200 });
  }, 200).unref();
}

// the developer: a home of their own, their project – a clone of the team's GitLab repository
const home = mkdtempSync(join(tmpdir(), 'tester-home-'));
const project = join(mkdtempSync(join(tmpdir(), 'tester-proj-')), 'shop');
git(tmpdir(), 'clone', '-q', world.repoUrl, project);
git(project, 'config', 'user.name', 'Deniz Test');
git(project, 'config', 'user.email', 'deniz@corp.local');
const projectStart = git(project, 'rev-parse', 'HEAD');
writeFileSync(join(home, 'settings.json'), JSON.stringify({ update: { url: `${world.url}/download/attachments/1/Kurultay.json` }, general: { jiraReadSeconds: 5 }, ...(realAgent ? { agents: { session: realAgent, jira: realAgent, review: realAgent } } : {}) }));

const electronExe = (await import('electron')).default;
const app = await _electron.launch({
  executablePath: electronExe,
  args: [appDir, `--user-data-dir=${join(home, 'browser-data')}`, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
  // --agent=opencode: the real bundled OpenCode (desktop/core/vendor, made by "node scripts/prepare.mjs --agents");
  // by default the repository's scripted stand-in, which talks to the gateway as OpenCode does
  env: { ...process.env, KURULTAY_HOME: home, KURULTAY_DESKTOP_TEST: '1', CONFLUENCE_TOKEN: 'conf-token', ...(realAgent ? {} : { KURULTAY_TEST_AGENT: join(repo, 'dist', 'test', 'scripted-acp-agent.js') }) },
});
const w = await app.firstWindow();
await w.setViewportSize({ width: 1440, height: 900 });
const t = new Tester({ out, app, w });
t.trace.llm = trace.llm;
t.trace.world = trace.world;
w.on('pageerror', (e) => t.trace.errors.push({ t: Date.now(), text: e.message }));
w.on('console', (m) => m.type() === 'error' && t.trace.errors.push({ t: Date.now(), text: m.text() }));
w.on('load', () => void w.evaluate(PAGE_RECORDER).catch(() => undefined));
await w.waitForLoadState('domcontentloaded');
await w.evaluate(PAGE_RECORDER);
const wrapped = await wrapCalls(app);
if (wrapped !== 'wrapped' && wrapped !== 'already') t.finding('note', `the window's calls could not be timed: ${wrapped}`);
t.startDraining();

// the memory of the app's processes, every 20 s
const pid = app.process().pid;
const sample = () => {
  try {
    const rows = execFileSync('ps', ['-eo', 'pid=,ppid=,rss='], { encoding: 'utf8' }).trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number));
    const tree = new Set([pid]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const [p, pp] of rows) {
        if (tree.has(pp) && !tree.has(p)) {
          tree.add(p);
          grew = true;
        }
      }
    }
    t.trace.resources.push({ t: Date.now(), rssKb: rows.filter(([p]) => tree.has(p)).reduce((n, r) => n + r[2], 0), n: tree.size });
  } catch {
    /* ps is not here */
  }
};
sample();
const sampler = setInterval(sample, 20_000);

const ctx = { t, w, app, llm, world, project, home, realAgent };
const all = scenarios(ctx);
const only = args.only ? String(args.only).toLowerCase().split(',') : undefined;
const setup = all[0];
const chosen = all.filter(([name], i) => i === 0 || !only || only.some((o) => name.toLowerCase().includes(o)));
// the Git panel pushes to the team's main: once is enough (a later round would push on top of it)
const repeatable = /^(Proje: (klasörü|soru|ajan|çalışırken)|Ask|Review)/;
try {
  for (let r = 1; r <= rounds; r++) {
    // a new round starts from the project as the team has it (the soak repeats the same work)
    if (r > 1) {
      git(project, 'reset', '-q', '--hard', projectStart);
      git(project, 'clean', '-qfd');
    }
    for (const [name, goal, fn] of chosen) {
      if (r > 1 && (name === setup[0] || !repeatable.test(name))) continue;
      await t.run(rounds > 1 ? `${name} (tur ${r})` : name, goal, fn);
    }
  }
} finally {
  clearInterval(sampler);
  sample();
  t.stopDraining();
  await t.drain();
  // what the agent was told, request by request (the evidence for the notes)
  {
    const firsts = llm.ctl.missingTool.filter((m) => m.step === 0);
    if (firsts.length) t.finding('note', `${realAgent ?? 'the agent'}: Kurultay's own tool (${[...new Set(firsts.map((m) => m.tool.replace(/^kurultay_/, '')))].join(', ')}) was not among the tools of the first model request ${firsts.length} time(s) – the agent's MCP connection to Kurultay was not ready yet; it came at the next request. A model that answers at once (without reading first) cannot use it there and falls back to the JSON at the end.`);
  }
  {
    // requests the agent makes for itself, next to the work (Qwen Code: follow-up suggestions, memory extraction)
    const own = (p) => trace.llm.filter((l) => l.purpose === p);
    const work = own('agent').length;
    for (const [p, what, key] of [['agent-suggestion', 'a follow-up suggestion after each turn', 'ui.enableFollowupSuggestions: false'], ['agent-memory', 'memory extraction in the background', 'memory.enableManagedAutoMemory: false']]) {
      const ls = own(p);
      if (!ls.length) continue;
      const kb = ls.reduce((n, l) => n + (l.promptChars ?? 0), 0) / 1024;
      t.finding('waste', `${realAgent}: ${ls.length} model requests for ${what} (${Math.round(kb)} KB of prompt, ${ls.filter((l) => l.aborted).length} cut off) next to ${work} requests of the work itself – on a local model each one reads the conversation again and holds the model the work waits for; Kurultay does not turn it off (${key}).`);
    }
  }
  writeFileSync(join(out, 'agent-requests.json'), JSON.stringify(llm.ctl.asked.map((a) => ({ ...a, all: a.all.slice(-6000) })), null, 1));
  t.save();
  const sum = writeReport(out, { version, latencyMs, agent: realAgent ?? 'scripted ACP agent (OpenCode stand-in)' });
  process.stdout.write(`\n${sum.passed}/${sum.scenarios} scenarios passed, ${sum.badChecks} failed checks.\nReport: ${join(out, 'report.md')}\n`);
  await Promise.race([app.close().catch(() => undefined), new Promise((r) => setTimeout(r, 15_000))]);
  try {
    app.process().kill('SIGKILL');
  } catch {
    /* ended */
  }
  await llm.close();
  await world.close();
  process.exit(0);
}
