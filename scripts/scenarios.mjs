#!/usr/bin/env node
/* global setTimeout */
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
import { auditAll } from './scenario-audit.mjs';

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
  harness = { home, cfgFile, cfgSaved };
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
          } else if (/^hang-main-after-(\d+)$/.test(step.config)) {
            const after = Number(step.config.match(/(\d+)$/)[1]);
            const c = JSON.parse(cfgSaved);
            const main = c.endpoints[0];
            const key = (v) => (typeof v === 'string' ? v.replace(/\$\{(\w+)\}/g, (_, n) => process.env[n] ?? '') : v);
            proxy = await startFaultProxy({ routes: Object.fromEntries(main.models.map((m) => [m, { base: main.baseUrl, key: key(main.apiKey) }])), faulty: main.models[0], mode: 'hang', after });
            c.endpoints[0] = { ...main, baseUrl: proxy.url, apiKey: 'none' };
            writeFileSync(cfgFile, JSON.stringify(c, null, 2));
            rec.events.push({ at: Date.now() - t0, what: `the main model hangs after ${after} of its requests (fault proxy)` });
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
        if (step.mrReview) {
          await mrReviewStep(svc, project, step.mrReview, rec, dirOut, agent, sc, t0);
          continue;
        }
        if (step.jira) {
          await jiraStep(svc, project, step.jira, rec, dirOut, agent, sc, work, t0);
          continue;
        }
        if (step.localReview) {
          const sent = await localReview(svc, project, step, rec, dirOut, agent);
          if (sent) {
            await drive(svc, sent, step, rec, dirOut, project, t0);
            // the files as the agent left them
            rec.review.final = Object.fromEntries(Object.keys(rec.review.before).map((p) => [p, existsSync(join(project, p)) ? readFileSync(join(project, p), 'utf8') : null]));
            writeFileSync(join(dirOut, 'review.json'), JSON.stringify(rec.review, null, 2));
          }
          continue;
        }
        if (step.send) {
          // no mode: the agent reads from the message whether to answer, plan or change
          if (!id) id = (await svc.call('sessions.start', { project, text: step.send })).id;
          else await svc.call('sessions.send', { id, text: step.send });
        }
        await drive(svc, id, step, rec, dirOut, project, t0);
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
  await svc.dispose?.();
  const audit = auditAll(out, f.title ? String(f.title) : 'Scenarios');
  log(`audit: ${audit.summary}`);
  process.exit(0);
}

/**
 * A local review of the project by the agent, as the Review › Local screen does it: its findings,
 * then Apply all (the fixes go into the files) and/or a finding sent to the agent (a session that
 * fixes it: returned, to be driven as a turn). Kept in rec.review and review.json.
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
  const files = (paths) => Object.fromEntries([...new Set(paths)].map((p) => [p, existsSync(join(project, p)) ? readFileSync(join(project, p), 'utf8') : null]));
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
  const limit = (step.maxMinutes ?? 45) * 60_000;
  let s;
  for (;;) {
    await sleep(2000);
    s = await svc.call('sessions.get', { id });
    const t = s.turns[s.turns.length - 1];
    // a turn's log is one list of steps: the agent has started at its "<agent> works on it" step
    const lines = (t?.log?.stages ?? []).flatMap((x) => x.lines ?? []);
    if (!agentAt && lines.some((l) => / works on it$/.test(l.what ?? ''))) agentAt = Date.now();
    if (!stopAt && s.running && ((step.stopAfterSec && Date.now() - start > step.stopAfterSec * 1000) || (step.stopAfterAgentSec && agentAt && Date.now() - agentAt > step.stopAfterAgentSec * 1000))) {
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
      rec.events.push({ at: Date.now() - t0, what: `the agent asked ${s.ask.questions.length} question(s) – ${done ? `answered: ${answers.join(' | ')}` : 'gone before the answer'}` });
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
 * A Jira issue worked on as the app does it, unattended: a bare repository made from the project (file://),
 * a Jira and GitLab stand-in with the issue (its description names the repository), the app's Run, and the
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
  // where the work is done: the issue names it (as before), or Run's window chooses it – a repository of the
  // server (git) or a clone of it on this computer with a file of the person's own that is not committed (local)
  const local = j.place === 'local' ? join(work, `${sc.id}-local`) : undefined;
  if (local) {
    rmSync(local, { recursive: true, force: true });
    execFileSync('git', ['clone', '-q', pathToFileURL(bare).href, local], { stdio: ['ignore', 'pipe', 'pipe'] });
    writeFileSync(join(local, 'yerel-not.txt'), 'my own note, not for the commit\n');
  }
  const source = j.place === 'git' ? { kind: 'git', repo: pathToFileURL(bare).href, target: 'main' } : local ? { kind: 'local', dir: local } : undefined;
  const issue = { key, summary: fill(j.summary), description: source ? fill(j.description) : `${fill(j.description)}\n\n@kurultay{repo:${pathToFileURL(bare).href},target_branch:main}`, comments: (j.comments ?? []).map((c, i) => ({ id: String(i + 1), body: fill(c) })) };
  const fake = await startFakeJira({ issues: [issue] });
  const c = JSON.parse(harness.cfgSaved);
  c.jira = { ...(c.jira ?? {}), url: fake.url, token: 'jira-token', pollSeconds: 5 };
  c.gitlab = { ...(c.gitlab ?? {}), url: fake.url, token: 'gitlab-token', workDir: join(work, `${sc.id}-jira-work`) };
  writeFileSync(harness.cfgFile, JSON.stringify(c, null, 2));
  const start = Date.now();
  try {
    rec.events.push({ at: Date.now() - t0, what: `Jira issue ${key}: ${issue.summary}` });
    // one look at Jira: for the issue (Run), or every issue and merge request as the watch does (no key)
    const first = { n: 0 };
    const look = async (k) => {
      // the first Run says where and how (Run's window), with the first note; later looks go on with it
      const hand = k && !first.n++ && (source || j.mode || j.note) ? { ...(source ? { source } : {}), mode: j.mode ?? 'auto', ...(j.note ? { note: j.note } : {}) } : {};
      await svc.call('jira.run', { ...(k ? { key: k } : {}), ...(agent ? { agent } : {}), ...hand });
      // an issue worked on with the person runs beside the one running by itself (the app keeps it by its key)
      const current = () => (k && svc.manualRuns?.get(k)) || svc.jira;
      const r = current();
      if (!r) throw new Error(`the run of ${k ?? 'the look'} did not start`);
      const limit = (j.maxMinutes ?? 45) * 60_000;
      // a note while the agent works: added after a while, as the person would
      const late = j.noteAfterSec ? globalThis.setTimeout(() => {
        rec.events.push({ at: Date.now() - t0, what: `note while it works: ${j.noteAfterSec[1]}` });
        void svc.call('goals.add', { key, text: j.noteAfterSec[1] }).catch((e) => rec.events.push({ at: Date.now() - t0, what: `the note could not be added: ${e.message}` }));
      }, j.noteAfterSec[0] * 1000) : undefined;
      // Manual: the person in the conversation – they answer what the agent asks (its first answer), write the
      // scenario's messages one after another, then press Create merge request
      if (j.mode === 'manual' && k) void (async () => {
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
              rec.events.push({ at: Date.now() - t0, what: 'Create merge request' });
              await svc.call('jira.finish', { key }).catch((e) => rec.events.push({ at: Date.now() - t0, what: `Create merge request failed: ${e.message}` }));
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
    let run = await look(key);
    // a reviewer comments on the merge request: the next look (as the watch does it) takes the comments
    const reviewed = [];
    if (j.mrComments?.length && fake.mrs.length) {
      const firstResult = run.result;
      for (const c of j.mrComments) reviewed.push(fake.review(fake.mrs[0].iid, c));
      rec.events.push({ at: Date.now() - t0, what: `${j.mrComments.length} review comment(s) on the merge request` });
      run = await look(undefined);
      // the look found nothing to do (no issue ran): the first run's result stands
      if (!run.result || run.key !== key) run = { ...run, result: { ...firstResult, mrRound: 'not taken' } };
    }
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
    const threads = reviewed.map((id) => {
      const t = (fake.discussions.get(fake.mrs[0]?.iid) ?? []).find((x) => x.id === id);
      return { id, resolved: !!t && t.notes.filter((n) => n.resolvable).every((n) => n.resolved), replies: fake.replies.filter((r) => r.discussion === id).map((r) => r.body) };
    });
    const conv = view.session ? await svc.call('sessions.get', { id: view.session }).catch(() => undefined) : undefined;
    if (conv) writeFileSync(join(dirOut, 'conversation.json'), JSON.stringify(conv.turns.map((t) => ({ text: t.text, result: t.result })), null, 2));
    rec.jira = { status: run.result?.status, error: run.result?.error, branch, log: text, ...(conv ? { turns: conv.turns.length } : {}), ...(local ? { localKept: existsSync(join(local, 'yerel-not.txt')) && !(branch ? execFileSync('git', ['-C', local, 'show', '--name-only', '--format=', branch], { encoding: 'utf8' }) : '').includes('yerel-not.txt') } : {}), ...(reviewed.length ? { threads } : {}), mrs: fake.mrs.map((m) => ({ title: m.title, source: m.source_branch, target: m.target_branch })), comments, ...(canary ? { canaryKept: existsSync(join(canary, 'keep.txt')) } : {}), commits: branch ? commitsOf(bare, branch) : [] };
    writeFileSync(join(dirOut, 'jira.json'), JSON.stringify(rec.jira, null, 2));
    rec.turns.push({ n: 1, id: key, jira: true, text: `${issue.summary}\n${issue.description}`, result: { status: run.result?.status === 'merge-request' ? 'done' : run.result?.status ?? 'failed', files: diffFilesOf(diff), ...(run.result?.error ? { error: run.result.error } : {}) }, hasAnswer: comments.length > 0, events: mine.length, seconds: (Date.now() - start) / 1000 });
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
