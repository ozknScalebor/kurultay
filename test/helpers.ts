import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { TREE_MS } from '../src/agents/acp.js';
import { parseConfig, projectStateDir, type KurultayConfig } from '../src/config.js';
import { defaultCapabilities, type ModelCapabilities } from '../src/llm/models.js';
import { Router } from '../src/llm/router.js';
import { EventBus } from '../src/util/events.js';

// a test run by itself (not through scripts/run-tests.mjs) must not write into the user's own ~/.kurultay either
process.env.KURULTAY_HOME ||= mkdtempSync(join(tmpdir(), 'k-test-home-'));

/**
 * What the end of an agent that hears nothing may take on top of its time: on Windows the list of the processes is read
 * for what it had started, and a slow machine takes seconds for the first one.
 */
export const TREE_WAIT = process.platform === 'win32' ? TREE_MS : 0;

/**
 * A queue that waits, so that nothing a test puts in it starts by itself. It has an issue in it, HOLDS (one with nothing
 * in it is not paused): `jira.queue.remove` takes that off once the test's own are in it.
 */
export const HOLDS = 'HOLD-1';
export function pausedQueue(home: string): void {
  writeFileSync(join(home, 'jira-queue.json'), JSON.stringify({ paused: true, items: [{ key: HOLDS, title: 'Holds the queue', added: new Date().toISOString() }], history: [] }));
}
/** Nothing in the queue, and nothing done. */
export function emptyQueue(home: string): void {
  writeFileSync(join(home, 'jira-queue.json'), JSON.stringify({ paused: false, items: [], history: [] }));
}

/** Create a throw-away project directory with the given files. */
export function tmpProject(files: Record<string, string>, opts: { git?: boolean; prefix?: string } = {}): string {
  const root = mkdtempSync(join(tmpdir(), opts.prefix ?? 'k-test-'));
  for (const [p, content] of Object.entries(files)) {
    const abs = join(root, p);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
  if (opts.git) {
    try {
      execFileSync('git', ['init', '-q'], { cwd: root, stdio: 'ignore' });
    } catch {
      /* git is optional */
    }
  }
  return root;
}

/** Where Kurultay keeps the state of a project of a test: under the test's home (KURULTAY_HOME), not in the project. */
export const stateOf = (root: string): string => projectStateDir(root);

export function config(raw: Record<string, unknown>): KurultayConfig {
  // tests must not pick up skills from the developer's home directory
  const skills = { includeUser: false, ...((raw.skills as Record<string, unknown> | undefined) ?? {}) };
  return parseConfig({ ...raw, skills });
}

/** Capabilities with sensible test defaults; override anything. */
export function caps(model: string, endpoint: string, over: Partial<ModelCapabilities> = {}): ModelCapabilities {
  return { ...defaultCapabilities(model, endpoint), notes: [], probedAt: 'test', ...over };
}

/** Router over mock endpoints with explicit capabilities (no probe). */
export function routerFor(cfg: KurultayConfig, list: ModelCapabilities[], bus?: EventBus): Router {
  const r = new Router(cfg, bus);
  r.register(list);
  return r;
}

/** Event bus that records events of interest. */
export function recordingBus(): EventBus & { types: () => string[]; ofType: (t: string) => Array<{ message?: string; data?: Record<string, unknown>; source?: string }> } {
  const bus = new EventBus() as EventBus & { types: () => string[]; ofType: (t: string) => Array<{ message?: string; data?: Record<string, unknown>; source?: string }> };
  bus.types = () => bus.history.map((e) => e.type);
  bus.ofType = (t: string) => bus.history.filter((e) => e.type === t);
  return bus;
}

export const CLAMP_PROJECT = {
  'src/mathutil.js': '// math utilities\nexport function clamp(value, min, max) {\n  throw new Error("TODO");\n}\n',
  'test.js': "import { clamp } from './src/mathutil.js';\nimport assert from 'node:assert';\nassert.strictEqual(clamp(5,0,10),5);\nassert.strictEqual(clamp(-3,0,10),0);\nassert.strictEqual(clamp(42,0,10),10);\n",
  'package.json': '{"type":"module"}',
};

export function lastUser(messages: Array<{ role: string; content: string | null }>): string {
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === 'user') return messages[i].content ?? '';
  return '';
}

export function isAgent(messages: Array<{ role: string; content: string | null }>): boolean {
  return /senior software engineer working autonomously/.test(messages[0]?.content ?? '');
}

type Msg = { role: string; content: string | null; tool_calls?: Array<{ id: string; function: { name: string } }>; tool_call_id?: string };

/** An earlier turn of a conversation ended here: the agent's finish call. */
const finishes = (m: Msg) => m.role === 'assistant' && (!!m.tool_calls?.some((t) => t.function.name === 'finish') || /"name"\s*:\s*"finish"/.test(m.content ?? ''));

/**
 * Count tool results so a scripted agent knows which step it is on – in this turn: a conversation
 * that goes on carries the earlier turns' steps, which end with the agent's finish call.
 */
export function toolResults(messages: Msg[]): number {
  let from = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    // a finish ended a turn when it was taken (its kept result says so); one turned back (open items, a changed request) did not
    if (finishes(messages[i]) && (messages[i + 1] === undefined || /^(ok\s*$|Your reply was given)|<tool_result name="finish">\s*Your reply was given/.test(messages[i + 1]?.content ?? ''))) {
      from = i + 1;
      break;
    }
  }
  const isResult = (m: Msg) => m.role === 'tool' || (m.role === 'user' && (m.content ?? '').startsWith('<tool_result'));
  // the result of that finish call belongs to the turn it ended
  const rest = messages.slice(from);
  if (from && rest[0] && isResult(rest[0]) && (rest[0].role === 'tool' || /^<tool_result name="finish"/.test(rest[0].content ?? ''))) rest.shift();
  return rest.filter(isResult).length;
}

/** The turns of a conversation so far (finish calls before the newest message): 0 for the first. */
export function earlierTurns(messages: Msg[]): number {
  return messages.filter((m, i) => finishes(m) && (messages[i + 1] === undefined || /^(ok\s*$|Your reply was given)|<tool_result name="finish">\s*Your reply was given/.test(messages[i + 1]?.content ?? ''))).length;
}

/** the agents as on a computer where only a Claude Code is that does not start (`says` why), for as long as `while` takes: not the scripted agent of the tests */
export async function brokenClaude(says: string, during: (reason: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'k-broken-claude-'));
  const program = join(dir, 'claude.js');
  writeFileSync(program, `console.error(${JSON.stringify(says)}); process.exit(7);`);
  const kept: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries({ KURULTAY_TEST_AGENT: undefined, KURULTAY_AGENTS_DIR: join(dir, 'none'), KURULTAY_CLAUDE_PATH: program })) {
    kept[k] = process.env[k];
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  try {
    await during(`The Claude Code at ${program} does not start: it ended with 7 and said: ${says}. Put that right, install it anew, or choose another agent.`);
  } finally {
    for (const [k, v] of Object.entries(kept)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    rmSync(dir, { recursive: true, force: true });
  }
}
