import { createHash } from 'node:crypto';

/**
 * Loop / stuck detection for agent workers. Combines the strongest ideas found in
 * the reference agents:
 *  - Crush: signature = tool call + its RESULT (re-reading a changed file is fine)
 *  - Cline: arguments hashed with sorted keys; soft warning at 3, hard stop at 5
 *  - Qwen Code / OpenHands: alternating A-B-A-B patterns, read-only exploration budget
 *  - Cline mistake tracker: consecutive failing calls
 */

export interface LoopGuardOptions {
  softRepeat?: number; // warn when the same call+result happens this often
  hardRepeat?: number; // stop
  window?: number; // steps considered for repeats / alternation
  repeatWindow?: number; // calls considered for the hard repeat stop (a loop spread over many steps)
  explorationBudget?: number; // consecutive read-only calls before a reminder
  maxConsecutiveErrors?: number; // stop after this many failing calls in a row
  explore?: boolean; // the explore helper is there: the exploration reminder points to it
}

export type GuardVerdict =
  | { action: 'ok' }
  | { action: 'warn'; kind: 'repeat' | 'alternating' | 'exploration' | 'errors' | 'monologue' | 'repetition'; message: string }
  | { action: 'stop'; kind: 'repeat' | 'alternating' | 'errors' | 'repetition'; message: string };

function sortKeys(v: unknown): unknown {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(sortKeys);
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(v as Record<string, unknown>).sort()) out[k] = sortKeys((v as Record<string, unknown>)[k]);
  return out;
}

export function callSignature(name: string, args: Record<string, unknown>, result: string): string {
  return createHash('sha256').update(name).update('\u0000').update(JSON.stringify(sortKeys(args))).update('\u0000').update(result).digest('hex').slice(0, 16);
}

export function callKey(name: string, args: Record<string, unknown>): string {
  return createHash('sha256').update(name).update('\u0000').update(JSON.stringify(sortKeys(args))).digest('hex').slice(0, 16);
}

const READ_ONLY = new Set(['read_file', 'list_dir', 'search_code', 'grep', 'find_symbol', 'find_definition', 'find_references', 'explore', 'repo_map', 'skill', 'skill_file']);

export class LoopGuard {
  private readonly o: Required<Omit<LoopGuardOptions, 'explore'>> & { explore: boolean };
  private readonly history: string[] = []; // signatures (call+result)
  private readonly keys: string[] = []; // call keys (call only)
  private readOnlyStreak = 0;
  private errorStreak = 0;
  private warned = new Set<string>();
  /** the model's own text of the recent steps (normalised) */
  private texts: string[] = [];
  private repetitions = 0;

  constructor(opts: LoopGuardOptions = {}) {
    this.o = { softRepeat: 3, hardRepeat: 5, window: 10, repeatWindow: 40, explorationBudget: 15, maxConsecutiveErrors: 6, explore: false, ...opts };
  }

  /**
   * Record the text the model wrote in a step (besides its tool calls). The same long text step
   * after step is a model that does not move on (OpenHands "monologue"); a reply cut because it
   * repeated itself (`cut`) is counted, and the third one in a run stops the worker.
   */
  recordText(text: string, cut = false): GuardVerdict {
    if (cut) {
      this.repetitions++;
      if (this.repetitions >= 3) return { action: 'stop', kind: 'repetition', message: `the model repeated itself ${this.repetitions} times in a row (its replies were cut)` };
      return {
        action: 'warn',
        kind: 'repetition',
        message: 'Your last reply kept repeating the same text and was cut off. Do not repeat yourself: take the next step with a tool call (or call finish).',
      };
    }
    this.repetitions = 0;
    const norm = text.replace(/\s+/g, ' ').trim().toLowerCase();
    if (norm.length < 200) return { action: 'ok' };
    this.texts.push(norm);
    if (this.texts.length > this.o.window) this.texts.shift();
    const same = this.texts.filter((t) => t === norm).length;
    if (same === 3) {
      return {
        action: 'warn',
        kind: 'monologue',
        message: 'You wrote the same text three times. Repeating it does not move the work forward: decide on a different next step.',
      };
    }
    return { action: 'ok' };
  }

  get consecutiveErrors(): number {
    return this.errorStreak;
  }

  /** Record one executed tool call and decide what to do. */
  record(name: string, args: Record<string, unknown>, result: string, isError: boolean): GuardVerdict {
    const sig = callSignature(name, args, result);
    const key = callKey(name, args);
    this.history.push(sig);
    this.keys.push(key);
    if (this.history.length > Math.max(this.o.window * 3, this.o.repeatWindow)) {
      this.history.shift();
      this.keys.shift();
    }

    // consecutive failures (Cline mistake tracker)
    this.errorStreak = isError ? this.errorStreak + 1 : 0;
    if (this.errorStreak >= this.o.maxConsecutiveErrors) {
      return { action: 'stop', kind: 'errors', message: `${this.errorStreak} tool calls in a row failed` };
    }

    // identical call + identical result within the window (Crush / Cline)
    const recent = this.history.slice(-this.o.window);
    const repeats = recent.filter((s) => s === sig).length;
    // the same call with the same result again and again, also when other calls come between
    const spread = this.history.slice(-this.o.repeatWindow).filter((s) => s === sig).length;
    if (repeats >= this.o.hardRepeat || spread >= this.o.hardRepeat + 1) {
      const n = Math.max(repeats, spread);
      return { action: 'stop', kind: 'repeat', message: `the same "${name}" call repeated ${n} times with the same result (loop)` };
    }

    // A-B-A-B-A-B alternation on call keys (Qwen / OpenHands)
    const k = this.keys.slice(-6);
    if (k.length === 6 && k[0] !== k[1] && k[0] === k[2] && k[2] === k[4] && k[1] === k[3] && k[3] === k[5]) {
      const tag = `alt:${k[0]}:${k[1]}`;
      if (this.warned.has(tag)) return { action: 'stop', kind: 'alternating', message: 'alternating between two calls (loop)' };
      this.warned.add(tag);
      return {
        action: 'warn',
        kind: 'alternating',
        message: 'You are alternating between the same two calls. Stop, summarise what you have learned so far and choose a different approach.',
      };
    }

    if (repeats === this.o.softRepeat) {
      return {
        action: 'warn',
        kind: 'repeat',
        message: `You made this "${name}" call ${repeats} times with the same result. Repeating it will not change the result: try another tool/approach, or call finish if the work is done.`,
      };
    }

    if (isError && this.errorStreak === Math.ceil(this.o.maxConsecutiveErrors / 2)) {
      return { action: 'warn', kind: 'errors', message: 'Your last tool calls failed. Read the error messages carefully; for edit errors read the file again with read_file first.' };
    }

    // read-only exploration budget (Qwen tool-exploration-budget)
    if (READ_ONLY.has(name)) {
      this.readOnlyStreak++;
      if (this.readOnlyStreak > 0 && this.readOnlyStreak % this.o.explorationBudget === 0) {
        return {
          action: 'warn',
          kind: 'exploration',
          message: `You made ${this.readOnlyStreak} read-only calls. Review what you gathered and start implementing; only keep searching for something specific that is missing${this.o.explore ? ' – and hand a question that needs more files to explore: its answer costs you one step, and what it reads stays out of your context' : ''}.`,
        };
      }
    } else this.readOnlyStreak = 0;
    return { action: 'ok' };
  }
}
