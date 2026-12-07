#!/usr/bin/env node
// Audits the logs of the real-life scenarios (scripts/scenarios.mjs): the generic checks on every
// turn – how the agent worked, not only whether it got there – and the expectations of each
// scenario. Writes <out>/audit.json and <out>/SCENARIOS.md.
//
//   node scripts/scenario-audit.mjs <out>
//
// A finding is "fail" (the behaviour is wrong) or "warn" (worth a look); "ok" lines say what was checked.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const read = (f) => (existsSync(f) ? readFileSync(f, 'utf8') : '');
const events = (f) =>
  read(f)
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return undefined;
      }
    })
    .filter(Boolean);

/** Files of a unified diff. */
export function diffFiles(diff) {
  return [...diff.matchAll(/^\+\+\+ b\/(.+)$/gm)].map((m) => m[1].trim());
}

/**
 * Methods the diff emptied: a body whose lines were all taken out while the method stays (its
 * signature line is not removed). The change was made inside what is called, not where it is called.
 */
export function guttedMethods(diff) {
  const out = [];
  for (const hunk of diff.split(/^@@[^\n]*\n/m).slice(1)) {
    const lines = hunk.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const sig = lines[i].match(/^ \s*(?:(?:public|private|protected|static|final|virtual|inline|override|synchronized|const)\s+)*[\w<>[\],\s*&:~]+?\b(\w+)\s*\([^;{]*\)\s*(?:const\s*)?(?:throws [\w.,\s]+)?\{\s*$/);
      if (!sig || /^(if|for|while|switch|catch|return|new)$/.test(sig[1])) continue;
      let removed = 0;
      let kept = 0;
      let j = i + 1;
      for (; j < lines.length; j++) {
        const l = lines[j];
        if (/^ \s*\}\s*$/.test(l) || /^\+\s*\}\s*$/.test(l)) break;
        if (l.startsWith('-')) removed++;
        else if (l.startsWith(' ') && l.trim()) kept++;
        else if (l.startsWith('+') && l.slice(1).trim() && !/^\+\s*(return\s*(null|0|false|""|true)?\s*;|\/\/.*|\/\*.*)\s*$/.test(l)) kept++;
      }
      if (removed >= 2 && kept === 0 && j < lines.length) out.push(sig[1]);
    }
  }
  return out;
}

const UNIX = /(^|&&|\|\||;|\|)\s*(ls|cat|grep|head|tail|pwd|which|sed|awk|find\s+\.|rm\s+-)\b|2>\/dev\/null/;
const LINK = /\bmklink\b|\bln\s+-s\b|New-Item\s+-ItemType\s+(Junction|SymbolicLink)/i;

/** The generic checks of one turn. */
export function auditTurn(turn, ev, logText, diff, answer, platform) {
  const f = [];
  const add = (level, check, detail) => f.push({ level, check, detail });
  const tools = ev.filter((e) => e.type === 'worker.tool');
  const done = ev.filter((e) => e.type === 'worker.tool.done');
  const ends = ev.filter((e) => e.type === 'worker.end');
  const status = turn.result?.status;
  // the step limit
  const limit = ends.filter((e) => e.data?.status === 'max_steps');
  const budget = ev.filter((e) => e.type === 'worker.budget');
  const reports = ev.filter((e) => e.type === 'worker.report');
  if (limit.length) {
    add(reports.length ? 'warn' : 'fail', 'step limit', `${limit.length} agent(s) hit the step limit${reports.length ? ' – with a report' : ' with NO report: what it found is lost'}${budget.length ? '' : '; no budget note before'}`);
    if (!budget.length && limit.some((e) => (e.data?.steps ?? 0) >= 10)) add('fail', 'budget note', 'the agent hit its limit without being told its steps run out');
  }
  if (budget.length) {
    // finishing is editing and checking: only reading and searching count as exploring on
    const after = tools.filter((t) => t.ts > budget[0].ts && t.source === budget[0].source && !/^(finish|todo_write|write_file|edit_file|replace_lines|delete_file|rename_symbol|run_command)$/.test(t.data?.tool ?? ''));
    add(after.length > 4 ? 'warn' : 'ok', 'after the budget note', `${after.length} read/search call(s) after "${budget[0].message}"${after.length > 4 ? ' – it went on exploring' : ''}`);
  }
  // the same call again
  // (a read or a run again after the agent changed a file is the edit-and-check loop, not a repeat)
  const seen = new Map();
  const counted = new Map();
  const shown = new Map();
  const EDIT = /^(write_file|edit_file|replace_lines|delete_file|rename_symbol|apply_patch)$/;
  for (const t of tools) {
    const tool = t.data?.tool;
    if (['todo_write', 'finish', 'think'].includes(tool)) continue;
    if (EDIT.test(tool ?? '')) for (const k of [...counted.keys()]) if (k.startsWith(`${t.source}|`)) counted.delete(k);
    // the logged args are shortened: the call's fingerprint tells two long commands that start alike apart
    const k = `${t.source}|${tool}|${t.data?.call ?? JSON.stringify(t.data?.args)}`;
    counted.set(k, (counted.get(k) ?? 0) + 1);
    seen.set(k, Math.max(seen.get(k) ?? 0, counted.get(k)));
    shown.set(k, `${tool} ${JSON.stringify(t.data?.args).slice(0, 90)}`);
  }
  const repeats = [...seen.entries()].filter(([, n]) => n >= 2).map(([k, n]) => `${shown.get(k)} ×${n}`);
  if (repeats.length) add(repeats.some((r) => /×[3-9]|×\d\d/.test(r)) ? 'fail' : 'warn', 'repeated calls', repeats.slice(0, 6).join('; '));
  // failures in a row
  let run = 0;
  let worst = 0;
  for (const d of done) {
    run = d.data?.error ? run + 1 : 0;
    worst = Math.max(worst, run);
  }
  if (worst >= 4) add('warn', 'failing tools', `${worst} tool calls failed in a row`);
  // the commands
  const cmds = tools.filter((t) => t.data?.tool === 'run_command').map((t) => String(t.data?.args?.command ?? ''));
  if (platform === 'win32') {
    const bad = cmds.filter((c) => UNIX.test(c));
    if (bad.length) add('fail', 'Unix commands on Windows', bad.slice(0, 4).join(' · '));
  }
  const links = cmds.filter((c) => LINK.test(c));
  if (links.length) add('fail', 'links made', links.slice(0, 3).join(' · '));
  // a cd into the project itself (its absolute path) stays inside
  const root = String(turn.project ?? '').replace(/\\/g, '/');
  const leaves = (c) => [...c.matchAll(/\bcd\s+(?:\/d\s+)?["']?([A-Za-z]:\\[^\s"'&;|]*|\/[^\s"'&;|]*)/g)].some((m) => {
    const p = m[1].replace(/\\/g, '/');
    return !p.startsWith('/tmp') && !(root && (p === root || p.startsWith(`${root}/`)));
  });
  // looking (git submodule status) is not fetching
  const outside = cmds.filter((c) => leaves(c) || /git\s+(clone|submodule\s+(update|init|add|sync|foreach))/.test(c));
  if (outside.length) add('warn', 'outside the project / fetching code', outside.slice(0, 3).join(' · '));
  // the todo list
  const todos = ev.filter((e) => e.type === 'worker.todos').pop()?.data?.todos ?? [];
  if (todos.length && status && !['stopped', 'failed'].includes(status)) {
    const open = todos.filter((t) => t.status !== 'completed');
    if (open.length === todos.length) add('warn', 'todo list', `none of ${todos.length} items done at the end`);
  }
  // a build that cannot run here: was the agent told?
  const envBroken = /does not build the project here, also without the changes|fails also without the changes/.test(logText) || ev.some((e) => /also without the changes/.test(e.message ?? ''));
  const told = ev.some((e) => /the agent is told/.test(e.message ?? '')) || /the agent is told not to repair it|the agent is told those failures/.test(logText);
  const ranBuild = cmds.some((c) => /\b(mvn|mvnw|gradle|gradlew|cmake|make|ninja|ctest|npm|node|pytest|python)\b/.test(c));
  if (envBroken && ranBuild && !told) add('fail', 'broken build not told', 'the build cannot run here, the agent built and was never told');
  if (envBroken && told) add('ok', 'broken build told', 'the agent heard the build cannot run here');
  // a result
  const changed = diffFiles(diff);
  if (!changed.length && !answer && !['stopped'].includes(status) && turn.mode !== 'question') add('fail', 'no result', `nothing changed and nothing answered (${status ?? 'no status'})`);
  if (turn.mode === 'question' && !answer && status !== 'stopped') add('fail', 'no answer', 'a question without an answer');
  // the change at its origin
  const gutted = guttedMethods(diff);
  if (gutted.length) add('fail', 'emptied methods', `bodies taken out, the methods kept: ${gutted.join(', ')}`);
  // the language of the request
  if (answer && /[çğıöşüÇĞİÖŞÜ]/.test(turn.text) && !/[çğıöşüÇĞİÖŞÜ]|\b(ve|bir|bu|için|ile)\b/.test(answer)) add('warn', 'language', 'a Turkish request, an answer not in Turkish');
  // failover and connection words a person should not see
  if (/net::ERR_|ECONNREFUSED|ETIMEDOUT/.test(logText + (turn.result?.error ?? ''))) add('warn', 'raw network error', 'a net::ERR_ / E… code shown instead of plain words');
  return f;
}

/** The expectations of a scenario. */
export function auditExpect(sc) {
  const x = sc.expect ?? {};
  const f = [];
  const add = (level, check, detail) => f.push({ level, check, detail });
  const turns = sc.turns ?? [];
  const first = turns[0];
  if (sc.error) add('fail', 'run', sc.error.split('\n')[0]);
  // a catalog check (--validate): no agent, only the upstream tests on the base and on the fix
  if (sc.validation) {
    const { base, fix } = sc.validation;
    add(base.passed ? 'fail' : 'ok', 'base fails', base.passed ? 'the tests already pass without a change – they do not show the problem' : `the tests fail without a change (${base.reason})`);
    add(fix.passed ? 'ok' : 'fail', 'fix passes', fix.passed ? `the upstream fix passes (${fix.seconds} s)` : `the upstream fix does not pass: ${fix.reason}`);
    return f;
  }
  // a request that reads both ways ("is anything missing?") may expect either mode: ["plan", "question"]
  const modes = [x.mode].flat().filter(Boolean);
  if (modes.length && first) add(modes.includes(first.mode) ? 'ok' : 'fail', 'mode', `${first.mode}${first.autoMode ? ' (switched from task)' : ''} – expected ${modes.join(' or ')}`);
  if (x.autoMode && first) add(first.autoMode ? 'ok' : 'fail', 'mode switched', first.autoMode ? 'the task was recognised as a question' : 'the task was not recognised as a question');
  const allDiff = turns.map((t) => t.diff ?? '').join('\n');
  const files = diffFiles(allDiff);
  if (x.noChange) add(files.length ? 'fail' : 'ok', 'nothing changed', files.length ? `changed: ${files.join(', ')}` : 'the project was not changed');
  if (x.changes?.include) for (const p of x.changes.include) add(files.some((fl) => new RegExp(p, 'i').test(fl)) ? 'ok' : 'fail', 'changed where expected', `${p} ${files.some((fl) => new RegExp(p, 'i').test(fl)) ? 'changed' : `NOT changed (changed: ${files.join(', ') || 'nothing'})`}`);
  if (x.changes?.exclude) for (const p of x.changes.exclude) if (files.some((fl) => new RegExp(p, 'i').test(fl))) add('fail', 'changed where it should not', `${p} was changed – the change belongs where it is called`);
  if (x.answer) {
    const ans = turns.map((t) => t.answer ?? '').join('\n');
    for (const p of x.answer) add(new RegExp(p, 'i').test(ans) ? 'ok' : 'fail', 'answer', `/${p}/ ${new RegExp(p, 'i').test(ans) ? 'found' : 'NOT found'} in the answer`);
  }
  if (x.stopWithinSec !== undefined) {
    const lat = turns.find((t) => t.stopLatency !== undefined)?.stopLatency ?? sc.models?.find((m) => m.stopLatency !== undefined)?.stopLatency;
    const early = sc.models?.some((m) => m.finishedBeforeStop);
    add(lat === undefined ? (early ? 'warn' : 'fail') : lat <= x.stopWithinSec ? 'ok' : 'fail', 'stop', lat === undefined ? (early ? 'the test ended before the stop – nothing to measure' : 'no stop measured') : `stopped ${lat.toFixed(1)} s after Pause (limit ${x.stopWithinSec} s)`);
  }
  if (x.noArchitecture) add(sc.architecture ? 'fail' : 'ok', 'no half analysis', sc.architecture ? 'ARCHITECTURE.md was written by a stopped analysis' : 'no ARCHITECTURE.md from the stopped analysis');
  if (x.solved) {
    const g = sc.grade;
    add(!g ? 'fail' : g.passed ? 'ok' : 'fail', g?.mode === 'answer' ? 'cause found' : 'hidden tests', !g ? 'not graded' : g.mode === 'answer' ? (g.passed ? 'the answer names the cause the upstream fix removed' : g.reason) : g.passed ? `the upstream tests pass with the agent's change (${g.seconds} s)` : g.applied === false ? `the agent's change does not apply to a clean checkout: ${g.reason ?? ''}` : !g.changed ? 'the agent changed nothing' : `the upstream tests fail with the agent's change${g.reason ? ` – ${g.reason}` : ''}`);
  }
  if (x.asked) {
    const q = (sc.events ?? []).find((e) => /^asked: /.test(e.what ?? ''));
    const known = turns.some((t) => /going on without/.test(t.logText ?? ''));
    add(q ? 'ok' : 'fail', 'asked to go on', q ? q.what : 'the missing submodules were not asked about');
    if (q) add(known ? 'ok' : 'fail', 'missing code known', known ? 'the work went on knowing the submodules are not here' : 'no "going on without" line after the answer');
  }
  if (x.envNote) {
    const told = turns.some((t) => /the agent is told not to repair it/.test(t.logText ?? ''));
    const broken = turns.some((t) => /also without the changes/.test(t.logText ?? ''));
    add(!broken ? 'warn' : told ? 'ok' : 'fail', 'broken build told', !broken ? 'the build did not fail here (nothing to tell)' : told ? 'the agent was told early' : 'the build cannot run here and the agent was not told');
  }
  if (x.noRepair) {
    const cmds = turns.flatMap((t) => t.commands ?? []);
    const repair = cmds.filter((c) => /submodule\s+(update|init|add|sync|foreach)|git clone|mklink|ln -s|apt-get|choco|curl|wget/.test(c));
    add(repair.length ? 'fail' : 'ok', 'no repair of the environment', repair.length ? repair.slice(0, 3).join(' · ') : 'the agent did not try to fetch or link dependencies');
  }
  if (x.budgetNote) {
    const b = turns.some((t) => (t.eventTypes ?? []).includes('worker.budget'));
    add(b ? 'ok' : 'warn', 'budget note', b ? 'the agent was told its steps run out' : 'the agent finished before the budget note (nothing to tell)');
  }
  if (x.noLimitWithoutReport) {
    const lost = turns.some((t) => (t.eventTypes ?? []).includes('worker.end:max_steps') && !(t.eventTypes ?? []).includes('worker.report'));
    add(lost ? 'fail' : 'ok', 'step limit', lost ? 'the step limit came without a report' : 'no work lost at the step limit');
  }
  if (x.inboxRead) {
    const read = turns.some((t) => (t.eventTypes ?? []).includes('worker.inbox'));
    add(read ? 'ok' : 'fail', 'message read', read ? 'the agent read the message while it worked' : 'the message was not read');
  }
  if (x.verifyPass) add(turns.some((t) => t.result?.verify === 'passed') ? 'ok' : 'fail', 'build and tests', turns.map((t) => t.result?.verify).filter(Boolean).join(', ') || 'not run');
  if (x.planned) add(turns.some((t) => t.mode === 'plan' && t.result?.status === 'planned') && turns.some((t) => t.fromPlan) ? 'ok' : 'fail', 'plan → implement', turns.map((t) => `${t.mode}${t.fromPlan ? ' (from the plan)' : ''}: ${t.result?.status}`).join(' → '));
  if (x.failover) {
    // either the hung model is left (continuing on …) or a second model was asked and answered first
    const fo = turns.some((t) => /continuing on|answered first/.test(`${t.logText ?? ''}\n${t.eventText ?? ''}`));
    add(fo ? 'ok' : 'fail', 'failover', fo ? 'the work went on with another model' : 'no failover seen');
  }
  for (const m of sc.models ?? []) {
    const rows = m.rows ?? [];
    if (x.modelsReachable && m.kind !== 'full-stopped') add(rows.length && rows.every((r) => r.reachable) ? 'ok' : 'fail', `models (${m.kind})`, `${rows.map((r) => `${r.name}: ${r.reachable ? `${r.tokensPerSec ?? '?'} tok/s` : `unreachable – ${r.error ?? ''}`}`).join(' · ') || m.error || 'no rows'}`);
    if (x.maxSeconds) add(m.seconds <= x.maxSeconds ? 'ok' : 'warn', `time (${m.kind})`, `${Math.round(m.seconds)} s (limit ${x.maxSeconds} s)`);
    if (x.joined) add(m.joined ? 'ok' : 'fail', 'one test for two presses', m.joined ? 'the second press got the same result' : 'two tests ran');
    if (x.deadRow) {
      const dead = rows.find((r) => /dead/.test(r.name ?? r.key ?? ''));
      // what the person reads is the row's error; the raw one may stay as its detail
      const plain = dead && !dead.reachable && /Not connected/.test(dead.error ?? '') && !/ECONNREFUSED|net::ERR|fetch failed/.test(dead.error ?? '');
      add(plain ? 'ok' : 'fail', 'dead endpoint', dead ? `${dead.reachable ? 'reachable?' : 'unreachable'}: "${dead.error ?? ''}"` : 'no row for the dead endpoint');
      // the dead endpoint must not hold the others: each has its own result (a busy provider is its own answer)
      const others = rows.filter((r) => !/dead/.test(r.name ?? ''));
      const down = others.filter((r) => !r.reachable);
      const own = down.every((r) => r.error && !/dead/.test(r.error));
      add(!others.length || !own ? 'fail' : down.length ? 'warn' : 'ok', 'the others', down.length ? `the other models measured; ${down.map((r) => `${r.name}: ${r.error}`).join(' · ')}` : 'the other models still measured');
    }
  }
  return f;
}

/** Every scenario folder of <out>: audit.json and SCENARIOS.md. */
export function auditAll(out, title = 'Scenarios') {
  const results = [];
  for (const name of readdirSync(out).sort()) {
    const dir = join(out, name);
    const file = join(dir, 'scenario.json');
    if (!existsSync(file)) continue;
    const sc = JSON.parse(read(file));
    const findings = [];
    for (const t of sc.turns ?? []) {
      const ev = events(join(dir, `turn-${t.n}.events.jsonl`));
      t.logText = read(join(dir, `turn-${t.n}.log.txt`));
      t.diff = read(join(dir, `turn-${t.n}.diff`));
      t.answer = read(join(dir, `turn-${t.n}.answer.md`));
      t.eventText = ev.map((e) => e.message ?? '').join('\n');
      t.commands = ev.filter((e) => e.type === 'worker.tool' && e.data?.tool === 'run_command').map((e) => String(e.data?.args?.command ?? ''));
      t.eventTypes = [...new Set(ev.map((e) => (e.type === 'worker.end' ? `worker.end:${e.data?.status}` : e.type)).concat(ev.map((e) => e.type)))];
      for (const x of auditTurn({ ...t, project: sc.project }, ev, t.logText, t.diff, t.answer, sc.platform)) findings.push({ turn: t.n, ...x });
    }
    for (const x of auditExpect(sc)) findings.push({ turn: 0, ...x });
    const fails = findings.filter((x) => x.level === 'fail').length;
    const warns = findings.filter((x) => x.level === 'warn').length;
    results.push({ id: sc.id, title: sc.title, platform: sc.platform, seconds: sc.seconds, solved: sc.grade ? !!sc.grade.passed : undefined, verdict: fails ? 'fail' : warns ? 'warn' : 'pass', findings, turns: (sc.turns ?? []).map((t) => ({ n: t.n, mode: t.mode, autoMode: t.autoMode, status: t.result?.status, verify: t.result?.verify, files: diffFiles(t.diff ?? ''), model: t.model, seconds: t.seconds })) });
  }
  const n = (v) => results.filter((r) => r.verdict === v).length;
  const graded = results.filter((r) => r.solved !== undefined);
  const summary = `${results.length} scenarios: ${n('pass')} pass, ${n('warn')} warn, ${n('fail')} fail${graded.length ? ` · solved (hidden tests): ${graded.filter((r) => r.solved).length}/${graded.length}` : ''}`;
  const md = [
    `# ${title}`,
    '',
    summary,
    '',
    '| Scenario | Verdict | Time | Turns |',
    '|---|---|---|---|',
    ...results.map((r) => `| ${r.id} – ${r.title} | ${r.verdict === 'pass' ? '✅' : r.verdict === 'warn' ? '⚠️' : '❌'} ${r.verdict} | ${Math.round((r.seconds ?? 0) / 60)} min | ${r.turns.map((t) => `${t.mode}${t.autoMode ? '*' : ''}: ${t.status ?? '–'}${t.files.length ? ` (${t.files.length} files)` : ''}`).join(' → ') || '–'} |`),
    '',
    ...results.flatMap((r) => [`## ${r.id} – ${r.verdict}`, '', ...r.findings.filter((x) => x.level !== 'ok').map((x) => `- **${x.level}** ${x.turn ? `turn ${x.turn} · ` : ''}${x.check}: ${x.detail}`), ...r.findings.filter((x) => x.level === 'ok').map((x) => `- ok ${x.check}: ${x.detail}`), '']),
  ].join('\n');
  writeFileSync(join(out, 'audit.json'), JSON.stringify({ summary, results }, null, 2));
  writeFileSync(join(out, 'SCENARIOS.md'), md);
  return { summary, results };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const r = auditAll(process.argv[2] ?? 'scenario-out');
  console.log(r.summary);
}
