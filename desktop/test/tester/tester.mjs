// The tester's notebook: scenarios made of steps, each step timed; checks that do not stop the run (a tester
// writes down what is wrong and goes on); prompts whose time is taken apart afterwards – the model's share,
// the person's (an answer the agent waited for), and the app's own, with the gaps where nothing visible
// happened. Everything lands in trace.json; report.mjs turns it into the report.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { clearInterval, setInterval } from 'node:timers';
import { drainCalls, drainPage } from './probe.mjs';

export class Tester {
  constructor({ out, app, w }) {
    this.out = out;
    this.app = app;
    this.w = w;
    this.t0 = Date.now();
    this.trace = { started: this.t0, scenarios: [], steps: [], checks: [], prompts: [], llm: [], world: [], ui: [], changes: [], calls: [], longtasks: [], toasts: [], errors: [], resources: [], findings: [] };
    this.scenario = undefined;
    mkdirSync(join(out, 'shots'), { recursive: true });
    this.shotN = 0;
  }

  /** what the page and the main process noted since the last time */
  async drain() {
    if (!this.w) return;
    const p = await drainPage(this.w);
    this.trace.ui.push(...p.ui);
    this.trace.changes.push(...p.changes);
    this.trace.longtasks.push(...p.longtasks);
    this.trace.toasts.push(...p.toasts);
    this.trace.calls.push(...(await drainCalls(this.app)));
  }

  startDraining() {
    this.drainer = setInterval(() => void this.drain(), 400);
  }

  stopDraining() {
    clearInterval(this.drainer);
  }

  async shot(name) {
    const file = `${String(++this.shotN).padStart(3, '0')}-${name.replace(/[^a-z0-9ğüşıöç-]+/gi, '-').slice(0, 60)}.png`;
    await this.w.screenshot({ path: join(this.out, 'shots', file) }).catch(() => undefined);
    return file;
  }

  /** a scenario: its steps run one after another; a failed step ends the scenario, not the run */
  async run(name, goal, fn) {
    const sc = { name, goal, start: Date.now(), status: 'passed', steps: [], error: undefined };
    this.trace.scenarios.push(sc);
    this.scenario = sc;
    process.stdout.write(`\n▶ ${name}\n`);
    try {
      await fn();
    } catch (e) {
      sc.status = 'failed';
      sc.error = String(e?.message ?? e).split('\n').slice(0, 6).join('\n');
      sc.shot = await this.shot(`FAIL-${name}`);
      process.stdout.write(`  ✗ ${sc.error.split('\n')[0]}\n`);
    }
    await this.drain();
    sc.end = Date.now();
    if (sc.status === 'passed' && this.trace.checks.some((c) => c.scenario === name && !c.ok)) sc.status = 'issues';
    process.stdout.write(`  ${sc.status === 'passed' ? '✓' : sc.status === 'issues' ? '!' : '✗'} ${name} (${((sc.end - sc.start) / 1000).toFixed(1)} s)\n`);
    return sc;
  }

  /**
   * One step as a person does it. kind: 'act' (a click, typing), 'wait' (waiting for the app to show
   * something), 'prompt' (a message to the agent and its whole turn). A step that takes longer than its
   * budget is noted as slow (the budget is what a person would expect, not a timeout).
   */
  async step(name, fn, { kind = 'act', budgetMs, shot = false } = {}) {
    const s = { scenario: this.scenario?.name, name, kind, start: Date.now(), budgetMs };
    this.trace.steps.push(s);
    this.scenario?.steps.push(s);
    try {
      s.value = await fn();
      s.ok = true;
    } catch (e) {
      s.ok = false;
      s.error = String(e?.message ?? e).split('\n')[0];
      s.end = Date.now();
      throw e;
    } finally {
      s.end ??= Date.now();
      s.ms = s.end - s.start;
      if (budgetMs && s.ms > budgetMs) this.finding('slow', `${s.scenario} › ${name}: ${(s.ms / 1000).toFixed(1)} s (expected under ${(budgetMs / 1000).toFixed(1)} s)`);
      if (shot) s.shot = await this.shot(`${this.scenario?.name}-${name}`);
      process.stdout.write(`    ${s.ok ? '·' : '✗'} ${name} ${s.ms} ms\n`);
    }
    return s.value;
  }

  /** a check that does not stop the scenario: written down, right or wrong */
  async check(what, fn) {
    let ok;
    let detail;
    try {
      const r = typeof fn === 'function' ? await fn() : fn;
      ok = r === true || (r && r.ok === true);
      detail = r && typeof r === 'object' ? r.detail : r === true ? undefined : String(r);
    } catch (e) {
      ok = false;
      detail = String(e?.message ?? e).split('\n')[0];
    }
    this.trace.checks.push({ scenario: this.scenario?.name, what, ok, detail, t: Date.now() });
    if (!ok) {
      process.stdout.write(`    ✗ check: ${what}${detail ? ` – ${detail}` : ''}\n`);
      this.finding('bug', `${this.scenario?.name}: ${what}${detail ? ` – ${detail}` : ''}`);
    }
    return ok;
  }

  finding(kind, text) {
    this.trace.findings.push({ kind, text, scenario: this.scenario?.name, t: Date.now() });
  }

  /** a prompt: from the person's click to the moment the screen shows its end */
  async prompt(name, send, done, { waitsForPerson = [] } = {}) {
    const p = { scenario: this.scenario?.name, name, t0: Date.now() };
    this.trace.prompts.push(p);
    await this.step(`${name}: send`, send);
    p.sent = Date.now();
    await this.step(`${name}: until the screen shows its end`, done, { kind: 'prompt' });
    p.t1 = Date.now();
    p.personWaits = waitsForPerson;
    await this.drain();
    return p;
  }

  save() {
    this.trace.ended = Date.now();
    writeFileSync(join(this.out, 'trace.json'), JSON.stringify(this.trace));
  }
}

/** the union of intervals [a, b), clipped to [from, to); its total length */
export function busy(intervals, from, to) {
  const xs = intervals.map(([a, b]) => [Math.max(a, from), Math.min(b, to)]).filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const merged = [];
  for (const [a, b] of xs) {
    const last = merged.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  return { merged, total: merged.reduce((n, [a, b]) => n + (b - a), 0) };
}

/** a prompt's time taken apart */
export function analysePrompt(p, trace) {
  const { t0, t1 } = p;
  const inP = (x) => x.t >= t0 - 5 && x.t <= t1 + 5;
  const llm = trace.llm.filter((r) => r.t >= t0 && r.t <= t1 && r.end);
  const agentLlm = llm.filter((r) => r.purpose === 'agent' || r.purpose === 'review-agent');
  const model = busy(llm.map((r) => [r.t, r.end]), t0, t1);
  const ui = trace.ui.filter(inP);
  const changes = trace.changes.filter(inP);
  const calls = trace.calls.filter(inP);
  const world = trace.world.filter(inP);
  const person = busy(p.personWaits ?? [], t0, t1);
  const firstUi = ui.find((u) => u.t > p.sent - 1 && (u.activity || u.stop || u.pending));
  const shownEnd = [...ui].reverse().find((u) => !u.activity && !u.stop);
  const lastLlmEnd = agentLlm.length ? Math.max(...agentLlm.map((r) => r.end)) : undefined;
  // the gaps: stretches over 400 ms with no model at work and no person to wait for
  const covered = busy([...model.merged, ...person.merged], t0, t1).merged;
  const gaps = [];
  let at = t0;
  for (const [a, b] of [...covered, [t1, t1]]) {
    if (a - at > 400) {
      const before = [...trace.ui, ...trace.changes.map((c) => ({ ...c, change: true })), ...trace.world, ...llm].filter((x) => x.t <= at + 1).sort((x, y) => y.t - x.t)[0];
      const during = [...calls.filter((c) => c.t >= at && c.t < a).map((c) => `call ${c.method}`), ...world.filter((x) => x.t >= at && x.t < a).map((x) => `${x.src} ${x.method} ${x.path.split('?')[0]}`), ...changes.filter((c) => c.t >= at && c.t < a).map((c) => `change ${c.topic}`)];
      const counts = {};
      for (const d of during) counts[d] = (counts[d] ?? 0) + 1;
      gaps.push({ from: at - t0, ms: a - at, after: describe(before), during: Object.entries(counts).sort((x, y) => y[1] - x[1]).slice(0, 6).map(([k, n]) => (n > 1 ? `${k} ×${n}` : k)) });
    }
    at = Math.max(at, b);
  }
  const callCounts = {};
  for (const c of calls) callCounts[c.method] = (callCounts[c.method] ?? 0) + 1;
  const total = t1 - t0;
  return {
    name: p.name,
    scenario: p.scenario,
    totalMs: total,
    modelMs: model.total,
    personMs: person.total,
    appMs: Math.max(0, total - model.total - person.total),
    llmRequests: llm.length,
    llmByPurpose: llm.reduce((o, r) => ((o[r.purpose] = (o[r.purpose] ?? 0) + 1), o), {}),
    models: [...new Set(agentLlm.map((r) => r.model))],
    promptKb: agentLlm.length ? Math.round(Math.max(...agentLlm.map((r) => r.promptChars ?? 0)) / 1024) : undefined,
    firstModelMs: agentLlm.length ? agentLlm[0].t - t0 : undefined,
    uiAckMs: firstUi ? firstUi.t - p.sent : undefined,
    afterModelMs: lastLlmEnd ? t1 - lastLlmEnd : undefined,
    shownEndMs: shownEnd ? shownEnd.t - t0 : undefined,
    uiChanges: ui.length,
    changeEvents: changes.length,
    calls: calls.length,
    callCounts: Object.entries(callCounts).sort((a, b) => b[1] - a[1]).slice(0, 8),
    callMs: calls.reduce((n, c) => n + (c.end - c.t), 0),
    worldRequests: world.length,
    longTasks: trace.longtasks.filter(inP),
    gaps,
    stages: stages(p, trace),
  };
}

function describe(x) {
  if (!x) return 'start';
  if (x.src === 'llm') return `model answered (${x.purpose})`;
  if (x.src) return `${x.src} ${x.method} ${String(x.path).split('?')[0]}`;
  if (x.change) return `change ${x.topic}`;
  if (x.screen !== undefined) return `screen: ${x.activity ? `working (${x.activity})` : x.asks ? 'the agent asks' : x.stop ? 'Stop shown' : 'idle'}, ${x.steps} steps`;
  return '?';
}

/** the prompt as a list of what happened, in order: the person, the screen, the core, the model, the servers */
export function stages(p, trace) {
  const { t0, t1 } = p;
  const ev = [];
  for (const u of trace.ui.filter((x) => x.t >= t0 && x.t <= t1 + 50)) ev.push({ t: u.t, who: 'screen', what: [u.activity ? `working: ${u.activity}` : '', u.stop ? 'Stop' : '', u.asks ? `asks: ${u.asks}` : '', u.pending ? `${u.pending} waiting message(s)` : '', `${u.turns} turns / ${u.steps} steps`, u.stepSum, u.dialogs ? `dialog: ${u.dialogs}` : '', u.result].filter(Boolean).join(' · ') });
  for (const r of trace.llm.filter((x) => x.t >= t0 && x.t <= t1)) ev.push({ t: r.t, who: 'model', what: `${r.purpose} → ${r.model} (${r.end - r.t} ms${r.firstByte ? `, first byte ${r.firstByte - r.t} ms` : ''}${r.status && r.status !== 200 ? `, HTTP ${r.status}` : ''})` });
  for (const x of trace.world.filter((y) => y.t >= t0 && y.t <= t1)) ev.push({ t: x.t, who: x.src, what: `${x.method} ${x.path.split('?')[0]} → ${x.status} (${x.end - x.t} ms)` });
  for (const c of trace.calls.filter((y) => y.t >= t0 && y.t <= t1 && !/^(status\.get|models\.list|sessions\.stream|ask\.stream)$/.test(y.method))) ev.push({ t: c.t, who: 'call', what: `${c.method} (${c.end - c.t} ms)${c.ok ? '' : ` ✗ ${c.error}`}` });
  for (const s of trace.steps.filter((y) => y.start >= t0 && y.start <= t1)) ev.push({ t: s.start, who: 'person', what: s.name });
  ev.sort((a, b) => a.t - b.t);
  // runs of the same line are one line (the screen changes a lot while text streams)
  const out = [];
  for (const e of ev) {
    const last = out.at(-1);
    if (last && last.who === e.who && last.what === e.what) last.n = (last.n ?? 1) + 1;
    else out.push({ ...e, at: e.t - t0 });
  }
  return out;
}
