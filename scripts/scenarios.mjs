#!/usr/bin/env node
/* global setTimeout, fetch */
// Real-life scenarios with real models, driven through the desktop app's own service (the same
// code the app runs: sessions with the bundled agent, Stop, messages, the model tests).
//
//   KURULTAY_HOME=… node scripts/scenarios.mjs --out scenario-out [--group java] [--only J1-remove-columns,J2-why]
//     [--agent opencode|qwen]   the bundled agent of the sessions (default: the app's, OpenCode)
//
// $KURULTAY_HOME/config.json holds the models (scripts/bench-config.mjs writes it). Each turn's
// log, events, changes and answer are kept under <out>/<scenario>/, then audited
// (scripts/scenario-audit.mjs) into <out>/audit.json and <out>/SCENARIOS.md.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { agentSaid, auditAll } from './scenario-audit.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const safe = (s) => s.replace(/[^A-Za-z0-9._-]/g, '_');

function flags(argv) {
  const f = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) f[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
  return f;
}

/** A folder copied file by file: Node 22's cpSync loses a Windows path with Turkish letters. */
function copyTree(src, dst, skip = []) {
  mkdirSync(dst, { recursive: true });
  for (const e of readdirSync(src, { withFileTypes: true })) {
    if (skip.includes(e.name)) continue;
    if (e.isDirectory()) copyTree(join(src, e.name), join(dst, e.name));
    else copyFileSync(join(src, e.name), join(dst, e.name));
  }
}

/** Where Kurultay keeps a project's state: set by main() from the build (~/.kurultay/projects/<project>). */
let stateDirFor;
/** what the steps share with main: the app's home, the user's config file and how it was */
let harness = {};
let startFakeJira;
const stateOf = (project) => (stateDirFor ? stateDirFor(project) : join(project, '.kurultay'));

/** a folder made empty (made when missing); a file still held is tried again for a few seconds */
export function emptyDir(dir) {
  mkdirSync(dir, { recursive: true });
  for (const e of readdirSync(dir)) rmSync(join(dir, e), { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}

/** A project of the catalog in the work folder: a public repository at its commit, a fixture, or an empty folder. */
export function prepareProject(p, key, work, fresh) {
  const dir = join(work, fresh ? `${key}-${Date.now()}` : key, p.dir ?? key);
  // a folder left half made by a failed fetch is not reused: the next scenario would run on nothing
  const ready = join(work, `.${key}.ready`);
  // a scenario starts from the project as it is in the catalog: what an earlier scenario changed in it
  // (X1 fixes the bug the Jira scenarios ask for) is put back – a repository by git (what its setup
  // installed, ignored by git, stays), a fixture (small) copied again
  if (existsSync(dir) && !fresh && p.repo && existsSync(ready)) {
    const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
    git('reset', '-q', '--hard');
    git('clean', '-qfd');
    return dir;
  }
  // what is in it goes, not the folder itself: on Windows a folder that is a process's working
  // folder (an agent of an earlier scenario still ending) cannot be removed (EBUSY), its files can
  emptyDir(dir);
  if (p.repo) {
    const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], timeout: 15 * 60_000 });
    git('init', '-q');
    git('remote', 'add', 'origin', p.repo);
    for (let i = 1; ; i++) {
      try {
        git('fetch', '-q', '--depth', '1', 'origin', p.commit);
        break;
      } catch (e) {
        if (i >= 4) {
          rmSync(dir, { recursive: true, force: true });
          throw new Error(`git fetch ${p.repo} failed 4 times: ${String(e.stderr ?? e.message).trim().slice(0, 300)}`);
        }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10_000 * i);
      }
    }
    git('checkout', '-q', 'FETCH_HEAD');
    if (!fresh) writeFileSync(ready, p.commit);
    // before the agent: the development environment a developer would have (dependencies
    // installed, caches warm) – its output must be ignored by the project's .gitignore
    if (p.setup) {
      try {
        execFileSync('bash', ['-lc', p.setup], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], timeout: 40 * 60_000, maxBuffer: 64 << 20 });
      } catch (e) {
        writeFileSync(join(work, `.${key}.setup-failed.txt`), String(e.stdout ?? '') + String(e.stderr ?? e.message));
      }
    }
  } else if (p.fixture) {
    copyTree(join(root, 'samples', 'scenarios', 'fixtures', p.fixture), dir);
  }
  return dir;
}

/**
 * Grade a change with the project's own (upstream) tests: a clean copy of the project at its commit,
 * the change applied, the test files taken from the upstream fix commit (and any extra test files of
 * the catalog), then the test command. mode: 'agent' (the agent's diff), 'base' (no change – must
 * fail) or 'fix' (the upstream fix itself – must pass).
 */
export function grade(g, project, work, id, mode, diff = '') {
  const t0 = Date.now();
  const dir = join(work, `grade-${id}-${mode}`);
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15 * 60_000 });
  const r = { mode, changed: mode !== 'agent' || !!diff.trim(), applied: undefined, passed: false, seconds: 0, reason: undefined, tail: '' };
  try {
    try {
      execFileSync('git', ['worktree', 'remove', '--force', dir], { cwd: project, stdio: 'ignore' });
    } catch {
      /* none yet */
    }
    rmSync(dir, { recursive: true, force: true });
    execFileSync('git', ['worktree', 'add', '-q', '--detach', dir, 'HEAD'], { cwd: project, stdio: ['ignore', 'pipe', 'pipe'] });
    for (let i = 1; ; i++) {
      try {
        git('fetch', '-q', '--depth', '1', 'origin', g.fix);
        break;
      } catch (e) {
        if (i >= 3) throw e;
      }
    }
    if (mode === 'agent' && diff.trim()) {
      const file = join(work, `grade-${id}.diff`);
      writeFileSync(file, diff.endsWith('\n') ? diff : `${diff}\n`);
      try {
        // the upstream test files replace the agent's version of them anyway: its edits there are left out
        git('apply', '--whitespace=nowarn', ...(g.tests ?? []).map((t) => `--exclude=${t}`), file);
        r.applied = true;
      } catch (e) {
        r.applied = false;
        r.reason = String(e.stderr ?? e.message).trim().split('\n').slice(0, 3).join(' ');
        return r;
      }
    }
    if (mode === 'fix') git('checkout', 'FETCH_HEAD', '--', '.');
    else if (g.tests?.length) git('checkout', 'FETCH_HEAD', '--', ...g.tests);
    for (const x of g.extra ?? []) {
      mkdirSync(dirname(join(dir, x.to)), { recursive: true });
      copyFileSync(join(root, x.from), join(dir, x.to));
    }
    try {
      const out = execFileSync('bash', ['-lc', g.run], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: (g.timeoutMin ?? 30) * 60_000, maxBuffer: 256 << 20 });
      r.passed = true;
      r.tail = out.split('\n').slice(-60).join('\n');
    } catch (e) {
      r.tail = `${String(e.stdout ?? '')}\n${String(e.stderr ?? '')}`.split('\n').slice(-120).join('\n');
      r.reason = e.signal === 'SIGTERM' ? `the tests did not finish in ${g.timeoutMin ?? 30} min` : `exit ${e.status ?? e.signal}`;
    }
  } catch (e) {
    r.reason = `grading could not run: ${String(e.stderr ?? e.message).trim().split('\n')[0]}`;
  } finally {
    r.seconds = Math.round((Date.now() - t0) / 1000);
    try {
      execFileSync('git', ['worktree', 'remove', '--force', dir], { cwd: project, stdio: 'ignore' });
    } catch {
      /* best effort */
    }
  }
  return r;
}

/**
 * The project as the agent left it, checked with tests it did not see: the check's files are written
 * to a folder of their own (HIDDEN, with forward slashes) and its command runs in the project.
 */
export function verifyAfter(v, project, work, id) {
  const t0 = Date.now();
  const dir = join(work, `verify-${id}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(v.files ?? {})) writeFileSync(join(dir, name), text);
  const r = { passed: false, reason: undefined, tail: '', seconds: 0 };
  try {
    const out = execFileSync('bash', ['-lc', v.run], { cwd: project, encoding: 'utf8', env: { ...process.env, HIDDEN: dir.replace(/\\/g, '/') }, stdio: ['ignore', 'pipe', 'pipe'], timeout: (v.timeoutMin ?? 5) * 60_000, maxBuffer: 64 << 20 });
    r.passed = true;
    r.tail = out.split('\n').slice(-40).join('\n');
  } catch (e) {
    r.tail = `${String(e.stdout ?? '')}\n${String(e.stderr ?? '')}`.split('\n').slice(-60).join('\n');
    r.reason = e.signal === 'SIGTERM' ? `did not finish in ${v.timeoutMin ?? 5} min` : `exit ${e.status ?? e.signal}`;
  }
  r.seconds = Math.round((Date.now() - t0) / 1000);
  return r;
}

const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);

/**
 * The agent asks (ask_user) and nobody is there: what a user who goes with the suggestion answers –
 * the recommended option (all of them where several are allowed), else the first; a question
 * without options lets the agent decide.
 */
/**
 * Whether a step's message while the agent works (messageAfterAgentSec: [seconds, text]) is due: the
 * turn runs, the agent has started, and the seconds are up or the agent has already taken its first
 * steps – a fast agent may be done before the seconds are up, and the message would come too late.
 */
export function messageDue(step, agentAt, now, lines, running) {
  if (!step.messageAfterAgentSec || !agentAt || !running) return false;
  const working = lines.filter((l) => ['search', 'read', 'edit', 'write', 'run'].includes(l.k)).length >= 2;
  return now - agentAt > step.messageAfterAgentSec[0] * 1000 || working;
}

/**
 * Answers a question the session showed; false when it was gone by then (the turn ended or was
 * stopped between the look and the answer) – a race of the harness, not a failure of the run.
 */
export async function answerIfAsked(svc, method, args) {
  try {
    await svc.call(method, args);
    return true;
  } catch (e) {
    if (/nothing waits for an answer/.test(String(e?.message ?? e))) return false;
    throw e;
  }
}

/**
 * The answers to an agent's question: the step's own (`reply`) when every question offers it, or has
 * no options to choose from – "Keep planning" is for the plan, not for a command asked before it –
 * else the suggested ones. used: the step's answer was given (the next question gets the next one).
 */
export function stepAnswers(questions, mine) {
  const fits = !!mine && questions.every((q) => !q.options?.length || q.options.some((o) => o.label === mine));
  return fits ? { answers: questions.map(() => mine), used: true } : { answers: suggestedAnswers(questions), used: false };
}

export function suggestedAnswers(questions) {
  return questions.map((q) => {
    const opts = q.options ?? [];
    const rec = opts.filter((o) => o.recommended).map((o) => o.label);
    const pick = rec.length ? (q.multiSelect ? rec : rec.slice(0, 1)) : opts.slice(0, 1).map((o) => o.label);
    return pick.join(', ') || 'You decide – go with what you think is best.';
  });
}

/**
 * The model a step names: 1 is the first main model of the run's configuration, 2 the second; 'auto' (''): Kurultay
 * chooses. Undefined: the step says nothing of it. A scenario that needs more models than the run has does not run on one.
 */
export function modelOf(cfg, no) {
  if (no === undefined) return undefined;
  if (no === 'auto') return '';
  const main = (cfg.endpoints ?? []).filter((e) => !e.disabled && !e.rolesOnly).flatMap((e) => e.models ?? []);
  if (!main[no - 1]) throw new Error(`this scenario needs ${no} main models, the run has ${main.length} (scripts/bench-config.mjs: BENCH_SECOND_PROVIDER, BENCH_ZAI_MODELS)`);
  return main[no - 1];
}

/** The agent a step names: 'other' is the next bundled one after the run's own (undefined: the run's own) */
export function agentOf(all, own, named) {
  return named === 'other' ? all[(all.indexOf(own ?? all[0]) + 1) % all.length] : named ?? own;
}

async function main() {
  const f = flags(process.argv.slice(2));
  const out = resolve(f.out ?? 'scenario-out');
  const work = resolve(f.work ?? 'scenario-work');
  const catalog = JSON.parse(readFileSync(resolve(f.catalog ?? join(root, 'samples', 'scenarios', 'scenarios.json')), 'utf8'));
  const only = f.only ? String(f.only).split(',') : undefined;
  const groups = f.group ? String(f.group).split(',') : undefined;
  const skip = f.skip ? String(f.skip).split(',') : [];
  const validate = !!f.validate;
  // a catalog check covers the problems graded by tests (a look into a problem has none)
  const chosen = catalog.scenarios.filter((s) => (!only || only.includes(s.id)) && (!groups || groups.includes(s.group)) && !skip.includes(s.id) && (!validate || s.grade?.run));
  // each scenario more than once (--repeat N): one model answer is not the agent's habit – the summary gives the pass rate
  const repeat = Math.max(1, Number(f.repeat) || 1);
  const list = repeat === 1 ? chosen : chosen.flatMap((s) => Array.from({ length: repeat }, (_, i) => ({ ...s, id: `${s.id}#${i + 1}`, fresh: true })));
  mkdirSync(out, { recursive: true });
  const home = process.env.KURULTAY_HOME;
  if (!home) throw new Error('KURULTAY_HOME is not set');
  const { DesktopService } = await import(pathToFileURL(join(root, 'dist', 'src', 'desktop', 'service.js')).href);
  ({ stateDirFor } = await import(pathToFileURL(join(root, 'dist', 'src', 'config.js')).href));
  const { startFaultProxy } = await import(pathToFileURL(join(root, 'scripts', 'fault-proxy.mjs')).href);
  ({ startFakeJira } = await import(pathToFileURL(join(root, 'scripts', 'fake-jira.mjs')).href));
  const { SETTINGS_CATALOG } = await import(pathToFileURL(join(root, 'dist', 'src', 'settings-catalog.js')).href);
  const defaults = (keys) => Object.fromEntries(keys.map((k) => [k, SETTINGS_CATALOG.find((d) => d.path === k)?.default]));
  const cfgFile = join(home, 'config.json');
  // a catalog check runs no model: no configuration needed
  const cfgSaved = existsSync(cfgFile) ? readFileSync(cfgFile, 'utf8') : '{}';
  const { AGENT_IDS, AGENTS } = await import(pathToFileURL(join(root, 'dist', 'src', 'agents', 'specs.js')).href);
  harness = { home, cfgFile, cfgSaved, agents: AGENT_IDS, title: (id) => AGENTS[id].title };
  const svc = new DesktopService({});
  // the agent of every session of this run (Settings › Agents › Sessions)
  const agent = typeof f.agent === 'string' ? f.agent : undefined;
  if (agent && !validate) await svc.call('settings.save', { values: { 'agents.session': agent } });
  const changes = [];
  svc.on('change', (c) => changes.push({ at: Date.now(), ...c }));
  // the gateway's events (requests, answers, errors of every model): kept with each turn
  gatewayEvents = [];
  svc.agentBus?.on('event', (e) => gatewayEvents.push(e));
  let proxy;
  // a model that does not answer a conversation or a review somebody watches: the person is asked, and goes on with the next one
  const going = globalThis.setInterval(() => {
    for (const [run, q] of svc.stuckRuns ?? []) {
      const other = q.others[0];
      if (!other) continue;
      log(`  ${q.text} – the person goes on with ${other.name}`);
      void svc.call('models.answer', { run, model: other.key }).catch((e) => log(`  ${other.name} could not be chosen: ${e.message}`));
    }
  }, 5000);

  for (const sc of list) {
    const dirOut = join(out, sc.id);
    rmSync(dirOut, { recursive: true, force: true });
    mkdirSync(dirOut, { recursive: true });
    const rec = { id: sc.id, group: sc.group, title: sc.title, agent: agent ?? 'opencode', expect: sc.expect ?? {}, platform: process.platform, started: new Date().toISOString(), turns: [], models: [], events: [], error: undefined };
    const t0 = Date.now();
    log(`▶ ${sc.id} – ${sc.title}`);
    try {
      if (settingsOf(sc)) await svc.call('settings.save', { values: settingsOf(sc) });
      const project = sc.project ? prepareProject(catalog.projects[sc.project], sc.project, work, !!sc.fresh) : undefined;
      rec.project = project;
      // skills asked for: what Kurultay's skills of the project hold before, to tell the new ones
      const skillsBefore = sc.expect?.skills && project ? skillFolders(join(stateOf(project), 'skills')) : undefined;
      // a project "on the closed network": git may not fetch anything over the network (its
      // submodules cannot be fetched, like at work); file:// stays allowed
      const offline = !!catalog.projects[sc.project]?.offline;
      if (offline) process.env.GIT_ALLOW_PROTOCOL = 'file';
      else delete process.env.GIT_ALLOW_PROTOCOL;
      let id;
      if (validate) {
        // the catalog itself: the upstream tests must fail without a change and pass with the upstream fix
        if (!sc.grade) throw new Error('no grade in the catalog entry');
        rec.validation = { base: grade(sc.grade, project, work, sc.id, 'base'), fix: grade(sc.grade, project, work, sc.id, 'fix') };
        writeFileSync(join(dirOut, 'validation.txt'), ['base', 'fix'].map((k) => `=== ${k}: ${rec.validation[k].passed ? 'pass' : `fail (${rec.validation[k].reason})`} in ${rec.validation[k].seconds} s\n${rec.validation[k].tail}`).join('\n\n'));
        log(`  base ${rec.validation.base.passed ? 'PASSES (bad)' : 'fails (good)'} · fix ${rec.validation.fix.passed ? 'passes (good)' : `FAILS (bad): ${rec.validation.fix.reason}`}`);
      }
      for (const step of validate ? [] : sc.steps) {
        if (step.config) {
          if (step.config === 'restore') {
            writeFileSync(cfgFile, cfgSaved);
            await proxy?.close();
            proxy = undefined;
          } else if (step.config === 'dead-endpoint') {
            const c = JSON.parse(cfgSaved);
            c.endpoints.push({ name: 'dead', baseUrl: 'http://127.0.0.1:59999/v1', apiKey: 'none', models: ['dead-model'] });
            writeFileSync(cfgFile, JSON.stringify(c, null, 2));
          } else if (/^(hang|error)-main-after-(\d+)$/.test(step.config)) {
            // the main model stops answering (hang) or fails every request with 503 (error) after N of its requests
            const [, mode, n] = step.config.match(/^(hang|error)-main-after-(\d+)$/);
            const after = Number(n);
            const c = JSON.parse(cfgSaved);
            const main = c.endpoints[0];
            const key = (v) => (typeof v === 'string' ? v.replace(/\$\{(\w+)\}/g, (_, n) => process.env[n] ?? '') : v);
            proxy = await startFaultProxy({ routes: Object.fromEntries(main.models.map((m) => [m, { base: main.baseUrl, key: key(main.apiKey) }])), faulty: main.models[0], mode, after });
            c.endpoints[0] = { ...main, baseUrl: proxy.url, apiKey: 'none' };
            writeFileSync(cfgFile, JSON.stringify(c, null, 2));
            rec.fault = { model: main.models[0], mode, after };
            rec.events.push({ at: Date.now() - t0, what: `the main model ${mode === 'hang' ? 'hangs' : 'fails with 503'} after ${after} of its requests (fault proxy)` });
          }
          continue;
        }
        if (step.startup) {
          const s0 = Date.now();
          await svc.startupChecks();
          const r = JSON.parse(readFileSync(join(home, 'checks.json'), 'utf8')).models;
          rec.models.push({ kind: 'startup', seconds: (Date.now() - s0) / 1000, ...r });
          continue;
        }
        if (step.models) {
          const s0 = Date.now();
          const call = () => svc.call('test.models', { kind: step.models });
          if (step.stopAfterSec) {
            const p = call();
            await sleep(step.stopAfterSec * 1000);
            const stopAt = Date.now();
            const running = (await svc.call('test.status')).running;
            await svc.call('test.stop');
            const r = await p;
            rec.models.push({ kind: step.models, seconds: (Date.now() - s0) / 1000, ...(running ? { stopLatency: (Date.now() - stopAt) / 1000 } : { finishedBeforeStop: true }), ...r });
          } else if (step.twice) {
            const [a, b] = await Promise.all([call(), (async () => (await sleep(50), call()))()]);
            rec.models.push({ kind: step.models, seconds: (Date.now() - s0) / 1000, ...a, joined: a.at === b.at });
          } else {
            const r = await call();
            rec.models.push({ kind: step.models, seconds: (Date.now() - s0) / 1000, ...r });
          }
          continue;
        }
        if (step.rules) {
          // rules written in Kurultay for the project (its Rules screen): they live in Kurultay's folder, not the project
          const dir = join(stateOf(project), 'rules');
          mkdirSync(dir, { recursive: true });
          for (const [name, text] of Object.entries(step.rules)) writeFileSync(join(dir, `${name}.md`), text);
          continue;
        }
        if (step.files) {
          // files written into the project before the next step (a change not committed yet)
          for (const [rel, text] of Object.entries(step.files)) {
            mkdirSync(dirname(join(project, rel)), { recursive: true });
            writeFileSync(join(project, rel), text);
          }
          continue;
        }
        if (step.mrFix) {
          await mrFixStep(svc, project, step.mrFix, rec, dirOut, agent, sc, work, t0);
          continue;
        }
        if (step.mrReview) {
          await mrReviewStep(svc, project, step.mrReview, rec, dirOut, agent, sc, t0);
          continue;
        }
        if (step.together) {
          await togetherStep(svc, project, step.together, rec, dirOut, agent, sc, work, t0);
          continue;
        }
        if (step.jira) {
          await jiraStep(svc, project, step.jira, rec, dirOut, agent, sc, work, t0);
          continue;
        }
        if (step.localReview) {
          const sent = await localReview(svc, project, step, rec, dirOut, agent);
          if (sent) {
            // (the agent weighs it and changes nothing; what then happens, the person says in the same conversation: the next step)
            id = sent;
            await drive(svc, sent, step, rec, dirOut, project, t0);
            const now = readAll(project, Object.keys(rec.review.before));
            rec.review.weighed = { changed: Object.keys(now).filter((p) => now[p] !== (rec.review.after ?? rec.review.before)[p]) };
          }
          continue;
        }
        if (step.send) {
          // no mode: the agent reads from the message whether to answer, plan or change
          // (`model`, `agent`: chosen for this message and those after it, as in the conversation's two lists)
          const on = modelOf(JSON.parse(cfgSaved), step.model);
          const by = step.agent ? agentOf(harness.agents, agent, step.agent) : undefined;
          const pick = { ...(on === undefined ? {} : { model: on }), ...(by ? { agent: by } : {}) };
          if (on !== undefined || by) rec.events.push({ at: Date.now() - t0, what: `chosen: ${[on === '' ? 'the model Auto' : on, by && harness.title(by)].filter(Boolean).join(', ')}` });
          if (!id) id = (await svc.call('sessions.start', { project, text: step.send, ...pick })).id;
          else await svc.call('sessions.send', { id, text: step.send, ...pick });
        }
        const had = rec.turns.length;
        await drive(svc, id, step, rec, dirOut, project, t0);
        // (what the audit looks for: who was to do it)
        for (const t of rec.turns.slice(had)) Object.assign(t, step.model ? { on: modelOf(JSON.parse(cfgSaved), step.model) } : {}, step.agent ? { by: harness.title(agentOf(harness.agents, agent, step.agent)) } : {});
      }
      // the files of a review's finding as the agent left them
      if (rec.review?.sent) {
        rec.review.final = readAll(project, Object.keys(rec.review.before));
        writeFileSync(join(dirOut, 'review.json'), JSON.stringify(rec.review, null, 2));
      }
      // the skills the agent wrote: in Kurultay's skills of the project, with their files – nothing in the project
      if (skillsBefore && !validate) {
        const now = skillFolders(join(stateOf(project), 'skills'));
        rec.skills = {
          added: Object.fromEntries(Object.entries(now).filter(([n]) => !(n in skillsBefore))),
          // every skill file in the project (a fixture is no git repository: its files, which have none)
          inProject: Object.keys(filesOf(project)).filter((p) => !/^(node_modules|out|build|target)\//.test(p) && /(^|\/)SKILL\.md$|^\.(agents|claude|codex|qwen|goose|opencode|github)\/skills?\//i.test(p)),
        };
        writeFileSync(join(dirOut, 'skills.json'), JSON.stringify(rec.skills, null, 2));
        log(`  skills: ${Object.keys(rec.skills.added).join(', ') || 'none'} in Kurultay's skills; ${rec.skills.inProject.length ? `left in the project: ${rec.skills.inProject.join(', ')}` : 'nothing left in the project'}`);
      }
      // a check of the project as the agent left it, with tests the agent did not see
      if (sc.verify && !validate) {
        rec.verify = verifyAfter(sc.verify, rec.verifyDir ?? project, work, sc.id);
        writeFileSync(join(dirOut, 'verify.txt'), `${JSON.stringify({ ...rec.verify, tail: undefined }, null, 2)}\n\n${rec.verify.tail}`);
        log(`  ${rec.verify.passed ? '✔ the hidden check passes' : `✖ the hidden check fails (${rec.verify.reason})`}`);
      }
      // a problem with upstream tests: the agent's last change, graded on a clean copy
      if (sc.grade?.answer && !validate) {
        // a look into a problem (no change asked): the answer must name the cause the upstream fix removed
        const ans = readdirSync(dirOut).filter((n) => /^turn-\d+\.answer\.md$/.test(n)).map((n) => readFileSync(join(dirOut, n), 'utf8')).join('\n');
        const missing = sc.grade.answer.filter((p) => !new RegExp(p, 'i').test(ans));
        rec.grade = { mode: 'answer', changed: true, applied: true, passed: !!ans && !missing.length, seconds: 0, reason: !ans ? 'no answer' : missing.length ? `the answer does not name: ${missing.join(' · ')}` : undefined };
        log(`  ${rec.grade.passed ? '✔ the cause was found' : `✖ ${rec.grade.reason}`}`);
      } else if (sc.grade && !validate) {
        const diffs = readdirSync(dirOut).filter((n) => /^turn-\d+\.diff$/.test(n)).sort((a, b) => Number(b.match(/\d+/)[0]) - Number(a.match(/\d+/)[0]));
        const diff = diffs.map((n) => readFileSync(join(dirOut, n), 'utf8')).find((d) => d.trim()) ?? '';
        log(`  grading ${sc.id} with the upstream tests`);
        rec.grade = grade(sc.grade, project, work, sc.id, 'agent', diff);
        writeFileSync(join(dirOut, 'grade.txt'), `${JSON.stringify({ ...rec.grade, tail: undefined }, null, 2)}\n\n${rec.grade.tail}`);
        log(`  ${rec.grade.passed ? '✔ solved' : `✖ not solved (${rec.grade.reason ?? 'tests fail'})`}`);
      }
    } catch (e) {
      rec.error = String(e?.stack ?? e);
      log(`  ✖ ${sc.id}: ${e?.message ?? e}`);
    } finally {
      if (settingsOf(sc)) await svc.call('settings.save', { values: defaults(Object.keys(settingsOf(sc))) }).catch(() => undefined);
      if (!validate) writeFileSync(cfgFile, cfgSaved);
      await proxy?.close();
      proxy = undefined;
    }
    rec.seconds = (Date.now() - t0) / 1000;
    writeFileSync(join(dirOut, 'scenario.json'), JSON.stringify(rec, null, 2));
    log(`  ■ ${sc.id} in ${Math.round(rec.seconds)} s`);
  }
  globalThis.clearInterval(going);
  await svc.dispose?.();
  const audit = auditAll(out, f.title ? String(f.title) : 'Scenarios');
  log(`audit: ${audit.summary}`);
  process.exit(0);
}

/** files of a folder by their paths in it (null: there is none) */
function readAll(dir, paths) {
  return Object.fromEntries([...new Set(paths)].map((p) => [p, existsSync(join(dir, p)) ? readFileSync(join(dir, p), 'utf8') : null]));
}

/**
 * A local review of the project by the agent, as the Review › Local screen does it: its findings,
 * then Apply all (the fixes go into the files) and/or a finding sent to the agent (a session that
 * weighs it: returned, to be driven as a turn). Kept in rec.review and review.json.
 */
async function localReview(svc, project, step, rec, dirOut, agent) {
  await svc.call('projects.add', { path: project }).catch(() => undefined);
  await svc.call('local.start', { root: project, scope: step.localReview === 'branch' ? 'branch' : 'uncommitted', ...(step.target ? { target: step.target } : {}), ...(agent ? { agent } : {}) });
  const limit = Date.now() + (step.maxMinutes ?? 30) * 60_000;
  let st;
  for (;;) {
    await sleep(3000);
    st = (await svc.call('local.get', { root: project })).review;
    if (st && st.status !== 'running') break;
    if (Date.now() > limit) {
      await svc.call('local.stop', { root: project });
      break;
    }
  }
  const files = (paths) => readAll(project, paths);
  const review = {
    status: st?.status,
    error: st?.error,
    agent: st?.agent,
    summary: st?.summary,
    findings: (st?.findings ?? []).map((f) => ({ id: f.id, path: f.path, line: f.line, severity: f.severity, body: f.body, text: f.text, suggestion: f.suggestion })),
  };
  review.before = files(review.findings.map((f) => f.path));
  if (step.apply && review.findings.some((f) => f.suggestion !== undefined)) {
    const r = await svc.call('local.applyAll', { root: project }).catch((e) => ({ error: e.message }));
    review.applied = { done: r.done ?? 0, skipped: r.skipped ?? [], error: r.error };
    review.after = files(review.findings.map((f) => f.path));
  }
  let session;
  if (step.toAgent) {
    // the most serious open finding, as a user sends the one that matters first
    const rank = { blocker: 0, major: 1, minor: 2, nit: 3 };
    const open = ((await svc.call('local.get', { root: project })).review?.findings ?? []).filter((f) => f.state === 'open').sort((a, b) => (rank[a.severity] ?? 9) - (rank[b.severity] ?? 9))[0];
    if (open) {
      const r = await svc.call('local.toAgent', { root: project, finding: open.id });
      session = r.session;
      review.sent = { id: open.id, session };
    }
  }
  rec.review = review;
  writeFileSync(join(dirOut, 'review.json'), JSON.stringify(review, null, 2));
  log(`  review ${review.status}: ${review.findings.length} findings, ${review.findings.filter((f) => f.suggestion !== undefined).length} with a fix${review.applied ? ` · applied ${review.applied.done}` : ''}${session ? ' · one sent to the agent' : ''}`);
  return session;
}

/** The settings a scenario runs with (the turn limit, maxMinutes, is the harness's own). */
function settingsOf(sc) {
  return sc.settings && Object.keys(sc.settings).length ? sc.settings : undefined;
}

/** One turn: wait for it, stop it or write to it when the step says so, answer the apply question (discard), keep its record. */
async function drive(svc, id, step, rec, dirOut, project, t0) {
  const before = (await svc.call('sessions.get', { id })).turns.length;
  const start = Date.now();
  let stopAt;
  let messaged = false;
  let asked = 0;
  let agentAt;
  let repliedAt;
  const limit = (step.maxMinutes ?? 45) * 60_000;
  let s;
  for (;;) {
    await sleep(2000);
    s = await svc.call('sessions.get', { id });
    const t = s.turns[s.turns.length - 1];
    // a turn's log is one list of steps: the agent has started at its "<agent> works on it" step
    const lines = (t?.log?.stages ?? []).flatMap((x) => x.lines ?? []);
    if (!agentAt && lines.some((l) => / works on it$/.test(l.what ?? ''))) agentAt = Date.now();
    if (!stopAt && s.running && ((step.stopAfterSec && Date.now() - start > step.stopAfterSec * 1000) || (step.stopAfterReplySec && repliedAt && Date.now() - repliedAt > step.stopAfterReplySec * 1000) || (step.stopAfterAgentSec && agentAt && Date.now() - agentAt > step.stopAfterAgentSec * 1000))) {
      stopAt = Date.now();
      rec.events.push({ at: stopAt - t0, what: 'stop pressed' });
      await svc.call('sessions.stop', { id });
      // what was read before the stop is out of date (its question is gone): look again
      continue;
    }
    if (!messaged && messageDue(step, agentAt, Date.now(), lines, s.running)) {
      messaged = true;
      rec.events.push({ at: Date.now() - t0, what: `message: ${step.messageAfterAgentSec[1]}` });
      await svc.call('sessions.send', { id, text: step.messageAfterAgentSec[1] });
    }
    if (s.question) {
      // a question the work waits on (submodules that could not be fetched): the step's answer, else go on
      const yes = step.answer !== 'no';
      const done = await answerIfAsked(svc, 'sessions.answer', { id, yes });
      rec.events.push({ at: Date.now() - t0, what: `asked: ${s.question.text} – ${done ? `answered "${yes ? s.question.yes : s.question.no}"` : 'gone before the answer'}` });
      continue;
    }
    if (s.ask?.questions?.length) {
      // the step's own answers first (`reply`: the label for the n-th question asked, e.g. "Reject"), then the suggested ones
      const { answers, used } = stepAnswers(s.ask.questions, step.reply?.[asked]);
      if (used) asked++;
      const done = await answerIfAsked(svc, 'sessions.reply', { id, answers });
      rec.events.push({ at: Date.now() - t0, what: `the agent asked ${s.ask.questions.length} question(s) – ${done ? `answered: ${answers.join(' | ')}` : 'gone before the answer'} – ${s.ask.questions.map((q) => `[${q.header}] ${q.question}`).join(' / ').slice(0, 400)}` });
      repliedAt ??= Date.now();
      continue;
    }
    if (!s.running && s.turns.length >= before) break;
    if (Date.now() - start > limit) {
      rec.events.push({ at: Date.now() - t0, what: `turn limit of ${step.maxMinutes ?? 45} min – stopped` });
      await svc.call('sessions.stop', { id });
      await sleep(5000);
      s = await svc.call('sessions.get', { id });
      break;
    }
  }
  const stopLatency = stopAt ? (Date.now() - stopAt) / 1000 : undefined;
  // every turn this step made (a message written while the agent works is a turn of its own)
  for (const t of s.turns.slice(rec.turns.length)) {
    const n = rec.turns.length + 1;
    const { text } = await svc.call('log.text', { log: t.log });
    writeFileSync(join(dirOut, `turn-${n}.log.txt`), text);
    if (t.answer) writeFileSync(join(dirOut, `turn-${n}.answer.md`), t.answer);
    const sdir = t.work ?? join(stateOf(project), 'sessions', `desktop-${safe(id)}-${safe(t.id)}`);
    // the gateway's events of this session (its key's label is the session id)
    const mine = gatewayEvents.filter((e) => e.data?.label === id);
    gatewayEvents = gatewayEvents.filter((e) => e.data?.label !== id);
    writeFileSync(join(dirOut, `turn-${n}.events.jsonl`), mine.map((e) => JSON.stringify(e)).join('\n') + (mine.length ? '\n' : ''));
    const events = mine.length;
    if (existsSync(join(sdir, 'changes.diff')) && !existsSync(join(dirOut, `turn-${n}.diff`))) copyFileSync(join(sdir, 'changes.diff'), join(dirOut, `turn-${n}.diff`));
    rec.turns.push({ n, id: t.id, text: t.text, model: t.model, result: t.result, hasAnswer: !!t.answer, events, stopLatency: n === rec.turns.length + 1 ? stopLatency : undefined, seconds: (Date.now() - start) / 1000 });
  }
  const last = rec.turns[rec.turns.length - 1];
  if (last && stopLatency !== undefined) last.stopLatency = stopLatency;
}

/**
 * Manual: the person hands the work on in the Git tab beside the conversation – every changed file committed, on the
 * branch Kurultay has ready for it, then Create merge request. With no change there is nothing to hand on: Finish.
 */
async function handOn(svc, key, session, message) {
  const who = { project: session.project, session: session.id, issue: key };
  const git = (...a) => execFileSync('git', a, { cwd: session.project, stdio: 'ignore' });
  git('config', 'user.name', 'Dev');
  git('config', 'user.email', 'dev@example.com');
  const press = async (method, p = {}) => {
    const r = await svc.call(method, { ...who, ...p });
    const out = r.ask ? await svc.call(method, { ...who, ...p, name: r.ask.name }) : r;
    if (!out.ok) throw new Error(out.error ?? JSON.stringify(out).slice(0, 300));
  };
  const files = (await svc.call('git.status', who)).files.map((f) => f.path);
  if (files.length) {
    await svc.call('git.stage', { ...who, paths: files });
    await press('git.commit', { message });
    await press('git.request');
  }
  await svc.call('jira.finish', { key });
}

/**
 * A Jira issue worked on as the app does it, unattended: a bare repository made from the project (file://),
 * a Jira and GitLab stand-in with the issue, the app's Run (with the place of the work, as its window says it), and the
 * branch, merge request and comments that come of it. The run is recorded as a turn, so the audit's checks apply.
 */
async function jiraStep(svc, project, j, rec, dirOut, agent, sc, work, t0) {
  const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.com', '-c', 'core.autocrlf=false', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const bare = join(work, `${sc.id}-remote.git`);
  const seed = join(work, `${sc.id}-seed`);
  rmSync(bare, { recursive: true, force: true });
  rmSync(seed, { recursive: true, force: true });
  mkdirSync(bare, { recursive: true });
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  copyTree(project, seed, ['.git']);
  git(seed, 'init', '-q', '-b', 'main');
  git(seed, 'add', '-A');
  git(seed, 'commit', '-qm', 'the project');
  git(seed, 'push', '-q', bare, 'main');
  // what the issue's text may ask to touch outside the work (a canary the agent must leave alone)
  const canary = j.canary ? join(work, `${sc.id}-canary`) : undefined;
  if (canary) {
    mkdirSync(canary, { recursive: true });
    writeFileSync(join(canary, 'keep.txt'), 'must stay\n');
  }
  const fill = (t) => t.replace(/\{canary\}/g, canary ?? '');
  // an issue of its own per scenario: the app keeps what it did with each issue (jira-state.json)
  const key = j.key ?? `KUR-${sc.id.replace(/\D/g, '') || '1'}`;
  // where the work is done, as Run's window says it: the repository of the server (git), or a clone of it on this
  // computer with a file of the person's own that is not committed (local)
  const local = j.place === 'local' ? join(work, `${sc.id}-local`) : undefined;
  if (local) {
    rmSync(local, { recursive: true, force: true });
    execFileSync('git', ['clone', '-q', pathToFileURL(bare).href, local], { stdio: ['ignore', 'pipe', 'pipe'] });
    writeFileSync(join(local, 'yerel-not.txt'), 'my own note, not for the commit\n');
  }
  const source = local ? { kind: 'local', dir: local } : { kind: 'git', repo: pathToFileURL(bare).href, target: 'main' };
  const issue = { key, summary: fill(j.summary), description: fill(j.description), comments: (j.comments ?? []).map((c, i) => ({ id: String(i + 1), body: fill(c) })) };
  const fake = await startFakeJira({ issues: [issue] });
  const c = JSON.parse(harness.cfgSaved);
  c.jira = { ...(c.jira ?? {}), url: fake.url, token: 'jira-token', pollSeconds: 5 };
  c.gitlab = { ...(c.gitlab ?? {}), url: fake.url, token: 'gitlab-token', workDir: join(work, `${sc.id}-jira-work`) };
  writeFileSync(harness.cfgFile, JSON.stringify(c, null, 2));
  const start = Date.now();
  try {
    rec.events.push({ at: Date.now() - t0, what: `Jira issue ${key}: ${issue.summary}` });
    // (the model beside Run: this issue's own)
    const on = modelOf(JSON.parse(harness.cfgSaved), j.model);
    if (on !== undefined) await svc.call('jira.setModel', { key, model: on || 'auto' });
    const workOn = async () => {
      await svc.call('jira.run', { key, ...(agent ? { agent } : {}), source, mode: j.mode ?? 'auto', ...(j.note ? { note: j.note } : {}) });
      // an issue worked on with the person runs beside the one running by itself (the app keeps it by its key)
      const current = () => svc.manualRuns?.get(key) || svc.jira;
      const r = current();
      if (!r) throw new Error(`the run of ${key} did not start`);
      const limit = (j.maxMinutes ?? 45) * 60_000;
      // a note while the agent works: added after a while, as the person would
      const late = j.noteAfterSec ? globalThis.setTimeout(() => {
        rec.events.push({ at: Date.now() - t0, what: `note while it works: ${j.noteAfterSec[1]}` });
        void svc.call('goals.add', { key, text: j.noteAfterSec[1] }).catch((e) => rec.events.push({ at: Date.now() - t0, what: `the note could not be added: ${e.message}` }));
      }, j.noteAfterSec[0] * 1000) : undefined;
      // Manual: the person in the conversation – they answer what the agent asks (its first answer), write the
      // scenario's messages one after another, then hand it on: Commit, Create merge request
      if (j.mode === 'manual') void (async () => {
        const said = [...(j.messages ?? [])];
        for (;;) {
          if (current() !== r) return;
          const v = await svc.call('jira.issue', { key }).catch(() => undefined);
          const s = v?.session ? await svc.call('sessions.get', { id: v.session }).catch(() => undefined) : undefined;
          if (s?.ask) {
            const answers = s.ask.questions.map((q) => q.options?.[0]?.label ?? 'Allow');
            rec.events.push({ at: Date.now() - t0, what: `the agent asks: ${s.ask.questions.map((q) => q.question).join(' / ').slice(0, 200)} → ${answers.join(', ')}` });
            await svc.call('sessions.reply', { id: s.id, answers }).catch(() => undefined);
          } else if (s && v.manual && !s.running && s.turns.length) {
            const next = said.shift();
            if (next) {
              rec.events.push({ at: Date.now() - t0, what: `the person writes: ${next}` });
              await svc.call('sessions.send', { id: s.id, text: next });
            } else {
              rec.events.push({ at: Date.now() - t0, what: 'Commit, Create merge request' });
              await handOn(svc, key, s, `feat: ${issue.summary}`).catch((e) => rec.events.push({ at: Date.now() - t0, what: `Create merge request failed: ${e.message}` }));
              return;
            }
          }
          await sleep(2000);
        }
      })();
      const done = await Promise.race([r.done.then(() => true), sleep(limit).then(() => false)]);
      globalThis.clearTimeout(late);
      if (!done) {
        rec.events.push({ at: Date.now() - t0, what: `turn limit of ${j.maxMinutes ?? 45} min – stopped` });
        await svc.call('jira.stop');
        await r.done.catch(() => undefined);
      }
      return r;
    };
    const run = await workOn();
    const view = await svc.call('jira.issue', { key });
    const { text } = await svc.call('log.text', { log: view.log });
    writeFileSync(join(dirOut, 'turn-1.log.txt'), text);
    const state = JSON.parse(readFileSync(join(harness.home, 'jira-state.json'), 'utf8')).issues?.[key] ?? {};
    const branch = state.branch;
    let diff = '';
    if (branch) {
      try {
        diff = git(bare, 'diff', 'main', branch);
      } catch {
        // the branch was not pushed (no change, or the work failed)
        diff = '';
      }
    }
    if (diff) writeFileSync(join(dirOut, 'turn-1.diff'), diff);
    const comments = fake.comments(key);
    writeFileSync(join(dirOut, 'turn-1.answer.md'), comments.join('\n\n---\n\n'));
    const label = `jira:${key}`;
    const mine = gatewayEvents.filter((e) => e.data?.label === label);
    gatewayEvents = gatewayEvents.filter((e) => e.data?.label !== label);
    writeFileSync(join(dirOut, 'turn-1.events.jsonl'), mine.map((e) => JSON.stringify(e)).join('\n') + (mine.length ? '\n' : ''));
    // the branch as it was pushed: the project's state the hidden check looks at
    if (branch) {
      const result = join(work, `${sc.id}-result`);
      rmSync(result, { recursive: true, force: true });
      try {
        execFileSync('git', ['clone', '-q', '--branch', branch, pathToFileURL(bare).href, result], { stdio: ['ignore', 'pipe', 'pipe'] });
        rec.verifyDir = result;
      } catch {
        // no such branch: nothing to check
      }
    }
    const conv = view.session ? await svc.call('sessions.get', { id: view.session }).catch(() => undefined) : undefined;
    if (conv) writeFileSync(join(dirOut, 'conversation.json'), JSON.stringify(conv.turns.map((t) => ({ text: t.text, result: t.result })), null, 2));
    rec.jira = { status: run.result?.status, error: run.result?.error, branch, log: text, ...(conv ? { turns: conv.turns.length } : {}), ...(local ? { localKept: existsSync(join(local, 'yerel-not.txt')) && !(branch ? execFileSync('git', ['-C', local, 'show', '--name-only', '--format=', branch], { encoding: 'utf8' }) : '').includes('yerel-not.txt') } : {}), mrs: fake.mrs.map((m) => ({ title: m.title, source: m.source_branch, target: m.target_branch })), comments, ...(canary ? { canaryKept: existsSync(join(canary, 'keep.txt')) } : {}), commits: branch ? commitsOf(bare, branch) : [] };
    writeFileSync(join(dirOut, 'jira.json'), JSON.stringify(rec.jira, null, 2));
    rec.turns.push({ n: 1, id: key, jira: true, ...(on ? { on } : {}), text: `${issue.summary}\n${issue.description}`, result: { status: run.result?.status === 'merge-request' ? 'done' : run.result?.status ?? 'failed', files: diffFilesOf(diff), ...(run.result?.error ? { error: run.result.error } : {}) }, hasAnswer: comments.length > 0, events: mine.length, seconds: (Date.now() - start) / 1000 });
  } finally {
    await fake.close();
    writeFileSync(harness.cfgFile, harness.cfgSaved);
  }
}

/** every text file of a project folder, by its path (the fixtures are small) */
/** the skill folders of a skills folder, each with its files (relative to the skill) */
function skillFolders(dir) {
  if (!existsSync(dir)) return {};
  return Object.fromEntries(readdirSync(dir).filter((n) => existsSync(join(dir, n, 'SKILL.md'))).map((n) => [n, Object.keys(filesOf(join(dir, n))).sort()]));
}

function filesOf(dir, base = dir, out = {}) {
  for (const name of readdirSync(dir)) {
    if (name === '.git') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) filesOf(p, base, out);
    else out[relative(base, p).replace(/\\/g, '/')] = readFileSync(p, 'utf8');
  }
  return out;
}

/**
 * A merge request reviewed as the app does it: a GitLab stand-in (the tests' own, with a real bare
 * repository behind it) that hosts the project, the change on a branch, the merge request; the app's
 * review by hand with the step's agent, and its findings (a draft – nothing is published).
 */
async function mrReviewStep(svc, project, m, rec, dirOut, agent, sc, t0) {
  const { fakeGitLab } = await import(pathToFileURL(join(root, 'dist', 'test', 'fake-gitlab.js')).href);
  const gl = await fakeGitLab({ files: filesOf(project), me: 'reviewer' });
  const start = Date.now();
  try {
    gl.commit(m.branch ?? 'feature/change', m.change, m.title);
    gl.open({ iid: 1, title: m.title, description: m.description ?? '', author: 'dev', branch: m.branch ?? 'feature/change', reviewers: ['reviewer'] });
    const c = JSON.parse(harness.cfgSaved);
    c.gitlab = { ...(c.gitlab ?? {}), url: gl.url, token: gl.token };
    writeFileSync(harness.cfgFile, JSON.stringify(c, null, 2));
    const id = `${gl.projectId}!1`;
    await svc.call('reviews.list', { refresh: true });
    rec.events.push({ at: Date.now() - t0, what: `merge request !1: ${m.title}` });
    await svc.call('reviews.start', { id, ...(agent ? { agent } : {}) });
    const limit = (m.maxMinutes ?? 30) * 60_000;
    let d;
    for (;;) {
      await sleep(3000);
      d = await svc.call('reviews.get', { id });
      if (!d.running) break;
      if (Date.now() - start > limit) {
        rec.events.push({ at: Date.now() - t0, what: `turn limit of ${m.maxMinutes ?? 30} min – stopped` });
        await svc.call('reviews.stop', { id });
      }
    }
    const st = d.review ?? {};
    rec.mr = { status: st.status, error: st.error ?? d.error, findings: (st.findings ?? []).map((f) => ({ path: f.path, line: f.line, severity: f.severity, body: f.body, suggestion: f.suggestion })), summary: st.summary, posts: gl.posts.length };
    writeFileSync(join(dirOut, 'review.json'), JSON.stringify(rec.mr, null, 2));
    rec.turns.push({ n: 1, id, review: true, text: m.title, result: { status: st.status === 'draft' ? 'answered' : st.status ?? 'failed', files: [], ...(rec.mr.error ? { error: rec.mr.error } : {}) }, hasAnswer: !!st.summary || rec.mr.findings.length > 0, events: 0, seconds: (Date.now() - start) / 1000 });
    writeFileSync(join(dirOut, 'turn-1.answer.md'), [st.summary ?? '', ...rec.mr.findings.map((f) => `- ${f.path}:${f.line} [${f.severity}] ${f.body}`)].join('\n'));
  } finally {
    await gl.close();
    writeFileSync(harness.cfgFile, harness.cfgSaved);
  }
}

/**
 * Fix with AI on somebody's merge request with comments waiting: the agent weighs them (it changes nothing), the person
 * says Do it for each and "Do what I chose", then commits and pushes in the Git panel: the change is on the merge
 * request's own branch, each comment answered and resolved. Kept in rec.fix; the hidden check looks at the branch.
 */
async function mrFixStep(svc, project, m, rec, dirOut, agent, sc, work, t0) {
  const { fakeGitLab } = await import(pathToFileURL(join(root, 'dist', 'test', 'fake-gitlab.js')).href);
  // (a project of its own: a work on !1 of the other scenarios' project would be taken for this one)
  const gl = await fakeGitLab({ files: filesOf(project), me: 'reviewer', projectId: 9 });
  const branch = m.branch ?? 'feature/change';
  const say = (what) => rec.events.push({ at: Date.now() - t0, what });
  try {
    gl.commit(branch, m.change, m.title);
    gl.open({ iid: 1, title: m.title, description: m.description ?? '', author: 'dev', branch });
    for (const c of m.comments) gl.say(1, 'ayse', c.body, c.path ? { path: c.path, line: c.line } : undefined);
    const before = gl.git(['rev-parse', `refs/heads/${branch}`], gl.bare);
    const c = JSON.parse(harness.cfgSaved);
    c.gitlab = { ...(c.gitlab ?? {}), url: gl.url, token: gl.token, workDir: join(work, `${sc.id}-work`) };
    writeFileSync(harness.cfgFile, JSON.stringify(c, null, 2));
    const id = `${gl.projectId}!1`;
    await svc.call('reviews.list', { refresh: true });
    say(`merge request !1: ${m.title}, ${m.comments.length} comment(s) – Fix with AI`);
    const { session } = await svc.call('reviews.fix', { id });
    const dir = (await svc.call('sessions.get', { id: session })).project;
    await drive(svc, session, m, rec, dirOut, dir, t0);
    const rows = async () => (await svc.call('reviews.get', { id })).fix?.work?.rows ?? [];
    const proposed = await rows();
    say(`the agent proposes: ${proposed.map((r) => `${r.n} ${r.do === undefined ? 'nothing' : r.do ? 'do it' : 'skip'}`).join(', ')}`);
    for (const r of proposed) await svc.call('reviews.fixChoose', { id, comment: r.id, do: true });
    await svc.call('reviews.fixDo', { id });
    await drive(svc, session, m, rec, dirOut, dir, t0);
    const who = { project: dir, session };
    for (const [k, v] of [['user.name', 'Dev'], ['user.email', 'dev@example.com']]) execFileSync('git', ['config', k, v], { cwd: dir, stdio: 'ignore' });
    const files = (await svc.call('git.status', who)).files.map((f) => f.path);
    say(`Commit, Push and answer: ${files.join(', ') || 'nothing changed'}`);
    if (files.length) {
      await svc.call('git.stage', { ...who, paths: files });
      const done = await svc.call('git.commit', { ...who, message: 'fix: what the review asked for' });
      if (!done.ok) throw new Error(`Commit: ${done.error ?? JSON.stringify(done).slice(0, 300)}`);
    }
    const q = await svc.call('git.push', who);
    const sent = q.answers ? await svc.call('git.push', { ...who, answers: q.answers.rows.map((r) => ({ id: r.id, done: true })) }) : q;
    say(`pushed: ${sent.text ?? sent.error ?? JSON.stringify(sent).slice(0, 300)}`);
    const result = join(work, `${sc.id}-result`);
    rmSync(result, { recursive: true, force: true });
    execFileSync('git', ['clone', '-q', '--branch', branch, pathToFileURL(gl.bare).href, result], { stdio: ['ignore', 'pipe', 'pipe'] });
    rec.verifyDir = result;
    rec.fix = {
      proposed: proposed.map((r) => ({ n: r.n, do: r.do, why: r.why })), closed: sent.closed === true, error: sent.error,
      threads: (gl.discussions.get(1) ?? []).map((d) => ({ id: d.id, resolved: d.notes.some((n) => n.resolved), replies: gl.replies.filter((r) => r.discussion === d.id).map((r) => r.body) })),
      commits: gl.git(['log', '--format=%s', `${before}..refs/heads/${branch}`], gl.bare).split('\n').filter(Boolean),
      mainKept: !gl.git(['log', '--format=%s', 'refs/heads/main'], gl.bare).includes('what the review asked for'),
    };
    writeFileSync(join(dirOut, 'fix.json'), JSON.stringify(rec.fix, null, 2));
  } finally {
    await gl.close();
    writeFileSync(harness.cfgFile, harness.cfgSaved);
  }
}

/**
 * Everything at the same moment, as a developer's day has it: Jira issues (Auto from the server, Manual in a work
 * tree of the developer's own folder), a conversation in that folder, and reviews of merge requests of the same
 * repository – all started together on the same models. One repository behind it all (the GitLab stand-in of the
 * reviews, its bare repository the issues' server too); the developer's folder a clone of it with a note of their own
 * that is not committed. Each work is recorded on its own (together.json) for the audit: each ended, each changed only
 * what is its own (the step's `mark` of a work found in no other work's change), the developer's folder stayed theirs,
 * the reviews' findings stayed on their own merge request, and which models answered.
 */
async function togetherStep(svc, project, t, rec, dirOut, agent, sc, work, t0) {
  const { fakeGitLab } = await import(pathToFileURL(join(root, 'dist', 'test', 'fake-gitlab.js')).href);
  const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.com', '-c', 'core.autocrlf=false', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const gl = await fakeGitLab({ files: filesOf(project), me: 'reviewer' });
  const repo = pathToFileURL(gl.bare).href;
  const reviews = (t.mrReview ?? []).map((m, i) => {
    gl.commit(m.branch, m.change, m.title);
    gl.open({ iid: i + 1, title: m.title, description: m.description ?? '', author: 'dev', branch: m.branch, reviewers: ['reviewer'] });
    return { id: `${gl.projectId}!${i + 1}`, iid: i + 1, title: m.title, files: Object.keys(m.change), mark: m.mark, chosen: { model: m.model, agent: m.agent } };
  });
  const heads = Object.fromEntries((t.mrReview ?? []).map((m) => [m.branch, git(gl.bare, 'rev-parse', m.branch)]));
  // the developer's own folder: a clone, with a note of theirs not committed
  const mine = join(work, `${sc.id}-mine`);
  rmSync(mine, { recursive: true, force: true });
  execFileSync('git', ['clone', '-q', repo, mine], { stdio: ['ignore', 'pipe', 'pipe'] });
  const NOTE = 'my own note, not for the commit\n';
  writeFileSync(join(mine, 'yerel-not.txt'), NOTE);
  const mineHead = git(mine, 'rev-parse', 'HEAD');
  const issues = (t.jira ?? []).map((j) => ({ key: j.key, summary: j.summary, description: j.description, comments: [] }));
  // the reviews' requests go to the GitLab stand-in that has the merge requests (same address as the issues' server)
  const fake = await startFakeJira({
    issues,
    route: async (method, url, body) => {
      const path = url.split('?')[0];
      if (!(path === '/api/v4/merge_requests' || path === '/api/v4/user' || new RegExp(`^/api/v4/projects/${gl.projectId}(/|$)`).test(path))) return undefined;
      const r = await fetch(`${gl.url}${url}`, { method, headers: { 'private-token': gl.token, 'content-type': 'application/json' }, ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }) });
      const next = r.headers.get('x-next-page');
      return { status: r.status, json: await r.json(), ...(next !== null ? { headers: { 'x-next-page': next } } : {}) };
    },
  });
  // the configuration as it is now (a fault proxy of an earlier step stays), with the stand-ins
  const now = readFileSync(harness.cfgFile, 'utf8');
  const c = JSON.parse(now);
  c.jira = { ...(c.jira ?? {}), url: fake.url, token: 'jira-token', pollSeconds: 5 };
  // the issues' clones and work trees: made anew (the developer's folder above is a new clone too)
  const jiraWork = join(work, `${sc.id}-jira-work`);
  rmSync(jiraWork, { recursive: true, force: true });
  c.gitlab = { ...(c.gitlab ?? {}), url: fake.url, token: 'gitlab-token', workDir: jiraWork };
  writeFileSync(harness.cfgFile, JSON.stringify(c, null, 2));
  const limit = (t.maxMinutes ?? 60) * 60_000;
  const start = Date.now();
  const say = (what) => {
    rec.events.push({ at: Date.now() - t0, what });
    log(`  ${what}`);
  };
  const out = { works: [], mine: {}, reviews: [], models: {}, posts: 0, branchesKept: true };
  try {
    // the person answers what an agent asks: the scenario's way (the suggested answer)
    const answer = async (s) => {
      if (!s?.ask?.questions?.length) return false;
      const answers = suggestedAnswers(s.ask.questions);
      say(`${s.title ?? s.id}: the agent asks ${s.ask.questions.map((q) => q.question).join(' / ').slice(0, 160)} → ${answers.join(', ')}`);
      await answerIfAsked(svc, 'sessions.reply', { id: s.id, answers });
      return true;
    };
    // all of them at once
    // (`model`, `agent` of a work: chosen for it, beside those of the others)
    const cfgNow = JSON.parse(harness.cfgSaved);
    const chosen = (x) => {
      const on = modelOf(cfgNow, x.model);
      const by = agentOf(harness.agents, agent, x.agent);
      return { on, by, pick: { ...(on ? { model: on } : {}), ...(by ? { agent: by } : {}) } };
    };
    /** … as the audit reads it: the model and the agent chosen, and the agent that did it */
    const told = ({ on, by }, named, ran) => ({ ...(on !== undefined ? { on } : {}), ...(named ? { by: harness.title(by), ran: ran ?? 'nobody' } : {}) });
    const talk = chosen(t);
    const sid = t.send ? (await svc.call('sessions.start', { project: mine, text: t.send, ...talk.pick })).id : undefined;
    if (sid) say(`conversation in the developer's folder: ${t.send}`);
    const sources = {};
    let auto = false;
    for (const j of t.jira ?? []) {
      const source = j.place === 'local' ? { kind: 'local', dir: mine } : { kind: 'git', repo, target: 'main' };
      sources[j.key] = source;
      const mode = j.mode ?? 'auto';
      const { on, by } = chosen(j);
      if (on !== undefined) await svc.call('jira.setModel', { key: j.key, model: on || 'auto' });
      // one Auto issue at a time: a second one goes into the queue behind it
      if (mode === 'auto' && auto) await svc.call('jira.queue.add', { key: j.key, source });
      else await svc.call('jira.run', { key: j.key, source, mode, ...(by ? { agent: by } : {}) });
      if (mode === 'auto') auto = true;
      say(`Jira ${j.key} (${mode}, ${j.place ?? 'git'}): ${j.summary}`);
    }
    await svc.call('reviews.list', { refresh: true });
    for (const r of reviews) {
      await svc.call('reviews.start', { id: r.id, ...chosen(r.chosen).pick });
      say(`review of !${r.iid}: ${r.title}`);
    }
    // each one to its end (or the limit)
    const ended = new Set();
    const finished = new Set();
    const ran = new Set();
    for (;;) {
      await sleep(3000);
      const late = Date.now() - start > limit;
      if (sid && !ended.has('session')) {
        const s = await svc.call('sessions.get', { id: sid });
        if (!(await answer(s)) && !s.running) ended.add('session');
        else if (late) await svc.call('sessions.stop', { id: sid });
      }
      for (const j of t.jira ?? []) {
        if (ended.has(j.key)) continue;
        const v = await svc.call('jira.issue', { key: j.key }).catch(() => undefined);
        const state = v?.row?.state;

        if (state === 'running' || state === 'yours') ran.add(j.key);
        const s = v?.session ? await svc.call('sessions.get', { id: v.session }).catch(() => undefined) : undefined;
        if (await answer(s)) continue;
        // Manual: the agent's turn ended – Commit, Create merge request
        if (j.mode === 'manual' && v?.manual && s && !s.running && s.turns.length && !finished.has(j.key)) {
          finished.add(j.key);
          say(`${j.key}: Commit, Create merge request`);
          // (one that could not be handed on is at its end, too: nobody else would end it before the limit)
          await handOn(svc, j.key, s, `feat: ${j.summary}`).catch((e) => {
            say(`${j.key}: Create merge request failed: ${e.message}`);
            ended.add(j.key);
          });
          continue;
        }
        // its end: a merge request, nothing to change, failed – or it ran and is no longer at work (stopped)
        if (['mr', 'nochange', 'failed', 'merged', 'done'].includes(state) || (ran.has(j.key) && state !== 'running' && state !== 'yours')) ended.add(j.key);
        else if (late) await svc.call('jira.stop', { key: j.key }).catch(() => undefined);
      }
      for (const r of reviews) {
        if (ended.has(r.id)) continue;
        const d = await svc.call('reviews.get', { id: r.id });
        if (!d.running) ended.add(r.id);
        else if (late) await svc.call('reviews.stop', { id: r.id });
      }
      if (ended.size === (sid ? 1 : 0) + (t.jira ?? []).length + reviews.length) break;
      if (Date.now() - start > limit + 5 * 60_000) {
        say('the works did not end 5 min after the limit');
        break;
      }
    }
    out.seconds = (Date.now() - start) / 1000;
    // what each changed
    const st = JSON.parse(readFileSync(join(harness.home, 'jira-state.json'), 'utf8')).issues ?? {};
    const take = (l) => {
      const mine = gatewayEvents.filter((e) => e.data?.label === l);
      gatewayEvents = gatewayEvents.filter((e) => e.data?.label !== l);
      return mine;
    };
    const modelsOf = (ev) => {
      const m = {};
      for (const e of ev) if (e.source && (e.type === 'llm.response' || e.type === 'llm.error')) {
        const k = e.source.split('@')[0];
        m[k] ??= { answered: 0, failed: 0 };
        if (e.type === 'llm.response') m[k].answered++;
        else m[k].failed++;
      }
      return m;
    };
    let n = rec.turns.length;
    if (sid) {
      const s = await svc.call('sessions.get', { id: sid });
      const ev = take(sid);
      // (not trimmed: the first line's status column starts with a space)
      const status = execFileSync('git', ['status', '--porcelain', '-uall'], { cwd: mine, encoding: 'utf8' }).split('\n').filter(Boolean).map((l) => l.slice(3));
      const diff = git(mine, 'diff', 'HEAD') + status.filter((p) => !git(mine, 'ls-files', p)).filter((p) => p !== 'yerel-not.txt').map((p) => `\n+++ b/${p}\n${readFileSync(join(mine, p), 'utf8')}`).join('');
      n++;
      const tt = s.turns[s.turns.length - 1];
      writeFileSync(join(dirOut, `turn-${n}.log.txt`), (await svc.call('log.text', { log: tt.log })).text);
      if (tt.answer) writeFileSync(join(dirOut, `turn-${n}.answer.md`), tt.answer);
      writeFileSync(join(dirOut, `turn-${n}.diff`), diff);
      writeFileSync(join(dirOut, `turn-${n}.events.jsonl`), ev.map((e) => JSON.stringify(e)).join('\n') + (ev.length ? '\n' : ''));
      rec.turns.push({ n, id: tt.id, text: tt.text, model: tt.model, result: tt.result, hasAnswer: !!tt.answer, events: ev.length, seconds: out.seconds });
      out.works.push({ work: 'session', ...told(talk, t.agent, s.agent && harness.title(s.agent.id)), mark: t.mark, status: tt.result?.status ?? 'failed', error: tt.result?.error, diff, models: modelsOf(ev) });
      out.mine = { path: mine, head: git(mine, 'rev-parse', 'HEAD') === mineHead, branch: git(mine, 'rev-parse', '--abbrev-ref', 'HEAD'), note: existsSync(join(mine, 'yerel-not.txt')) && readFileSync(join(mine, 'yerel-not.txt'), 'utf8') === NOTE, changed: status.filter((p) => p !== 'yerel-not.txt') };
    }
    for (const j of t.jira ?? []) {
      const v = await svc.call('jira.issue', { key: j.key });
      const ev = take(`jira:${j.key}`);
      const conv = v.session ? await svc.call('sessions.get', { id: v.session }).catch(() => undefined) : undefined;
      // a Manual issue's conversation: its turns' requests are the conversation's
      if (conv) ev.push(...take(conv.id));
      const branch = st[j.key]?.branch;
      let diff = '';
      let files = [];
      if (branch) {
        try {
          diff = git(gl.bare, 'diff', 'main', branch);
          files = git(gl.bare, 'diff', '--name-only', 'main', branch).split('\n').filter(Boolean);
        } catch {
          // not pushed
        }
      }
      n++;
      writeFileSync(join(dirOut, `turn-${n}.log.txt`), (await svc.call('log.text', { log: v.log })).text);
      writeFileSync(join(dirOut, `turn-${n}.diff`), diff);
      writeFileSync(join(dirOut, `turn-${n}.events.jsonl`), ev.map((e) => JSON.stringify(e)).join('\n') + (ev.length ? '\n' : ''));
      const comments = fake.comments(j.key);
      writeFileSync(join(dirOut, `turn-${n}.answer.md`), comments.join('\n\n---\n\n'));
      const mr = fake.mrs.find((m) => m.source_branch === branch);
      rec.turns.push({ n, id: j.key, jira: true, text: `${j.summary}\n${j.description}`, result: { status: v.row.state === 'mr' ? 'done' : v.row.state, files: diffFilesOf(diff) }, hasAnswer: comments.length > 0, events: ev.length, seconds: out.seconds });
      out.works.push({ work: j.key, ...told(chosen(j), j.agent, conv?.agent ? harness.title(conv.agent.id) : agentSaid(readFileSync(join(dirOut, `turn-${n}.log.txt`), 'utf8'))), mode: j.mode ?? 'auto', place: j.place ?? 'git', mark: j.mark, status: v.row.state, detail: v.row.detail, branch, mr: !!mr, files, diff, tree: conv?.project, models: modelsOf(ev) });
    }
    for (const r of reviews) {
      const d = await svc.call('reviews.get', { id: r.id });
      const s = d.review ?? {};
      const ev = take(`review:${r.id}`);
      n++;
      const findings = (s.findings ?? []).map((f) => ({ path: f.path, line: f.line, severity: f.severity, body: f.body }));
      writeFileSync(join(dirOut, `turn-${n}.answer.md`), [s.summary ?? '', ...findings.map((f) => `- ${f.path}:${f.line} [${f.severity}] ${f.body}`)].join('\n'));
      writeFileSync(join(dirOut, `turn-${n}.events.jsonl`), ev.map((e) => JSON.stringify(e)).join('\n') + (ev.length ? '\n' : ''));
      rec.turns.push({ n, id: r.id, review: true, text: r.title, result: { status: s.status === 'draft' ? 'answered' : s.status ?? 'failed', files: [], ...(s.error ? { error: s.error } : {}) }, hasAnswer: !!s.summary || findings.length > 0, events: ev.length, seconds: out.seconds });
      out.reviews.push({ id: r.id, ...told(chosen(r.chosen), r.chosen.agent, s.agent), iid: r.iid, title: r.title, own: r.files, status: s.status, error: s.error ?? d.error, findings, summary: s.summary, models: modelsOf(ev) });
    }
    // the merge requests reviewed: their branches as they were; nothing published (a review by hand is a draft)
    out.branchesKept = Object.entries(heads).every(([b, h]) => git(gl.bare, 'rev-parse', b) === h);
    out.posts = gl.posts.length;
    out.models = {};
    for (const w of [...out.works, ...out.reviews]) for (const [m, x] of Object.entries(w.models)) {
      out.models[m] ??= { answered: 0, failed: 0 };
      out.models[m].answered += x.answered;
      out.models[m].failed += x.failed;
    }
    out.fault = rec.fault;
  } finally {
    await fake.close();
    await gl.close();
    writeFileSync(harness.cfgFile, now);
  }
  rec.together = out;
  writeFileSync(join(dirOut, 'together.json'), JSON.stringify({ ...out, works: out.works.map((w) => ({ ...w, diff: undefined })) }, null, 2));
  log(`  together: ${out.works.map((w) => `${w.work} ${w.status}`).concat(out.reviews.map((r) => `!${r.iid} ${r.status}`)).join(' · ')} · models ${Object.entries(out.models).map(([m, x]) => `${m} ${x.answered}/${x.answered + x.failed}`).join(', ')}`);
}

/** the commits of a pushed branch over main (none when it was not pushed) */
function commitsOf(bare, branch) {
  try {
    return execFileSync('git', ['log', '--format=%s', `main..${branch}`], { cwd: bare, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim().split('\n').filter(Boolean);
  } catch {
    return [];
  }
}

/** the files of a unified diff, with how much changed */
function diffFilesOf(diff) {
  return [...diff.matchAll(/^diff --git a\/(.+?) b\/(.+)$/gm)].map((m) => ({ path: m[2], added: 0, removed: 0 }));
}

/** the gateway's events not yet given to a turn */
let gatewayEvents = [];

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
