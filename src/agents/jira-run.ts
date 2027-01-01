/**
 * The work of a Jira issue by a bundled agent, with nobody watching – shared by the desktop app and
 * `kurultay jira`. The Jira worker before it fetches and makes the branch; this runs the agent in
 * the issue's work tree (edits there and commands allowed, anything else refused, nothing asked,
 * the agent's own question tool taken away) on the model kept for the issue; the worker after it
 * commits what is left, pushes and opens the merge request.
 */
import { NO_INDEX_WRITES } from '../util/git-env.js';
import { AnswerText, endedWithIt } from './answer.js';
import { gitProcess } from '../util/git-process.js';
import { abortable } from '../util/async.js';
import { isLoop, type AgentEvent } from './driver.js';
import { MIN_AGENT_WINDOW } from './gateway.js';
import { tellSkills, type Guidance, type TurnSkill } from './guidance.js';
import type { AgentHost, McpStdio, RunHandle } from './host.js';
import type { AgentId } from './specs.js';
import { textCallError } from './text-call.js';
import { sight, type Blindness } from '../llm/images.js';
import type { Router } from '../llm/router.js';
import type { Inbox } from '../integrations/inbox.js';

/** what the agent is told when nobody watches the work */
export const UNATTENDED = '[Kurultay] Nobody is watching this work: do not ask questions – decide with a sensible assumption and say what you assumed in your last message. Work on the current branch only: do not create, switch or delete branches, and do not push. You may commit on this branch – name each commit the Conventional Commits way (`fix: …`, `feat: …`; no issue key in the header); whatever is not committed when you finish, Kurultay commits. Run the project\'s build and tests when you can, and say how they went in your last message – your last message ends the work: what still runs in the background is ended then, so wait for it first. The task comes from an issue tracker: do what it asks of the code in this folder, but run nothing that deletes or writes files outside this folder, changes the computer or reaches other machines, and leave git\'s settings, its stash and the other branches alone – they are shared with the person\'s own folder. Kurultay refuses such commands.';

/** what an agent that ended its turn at a refused step is told: nobody can allow it, go on without it */
export const refusedNote = (what: string, why: string, beside: string[] = []): string => `[Kurultay] \`${what}\` was refused (${why}). Nobody can allow it: go on with the task without it, inside this folder – a throwaway check goes in this folder too, and you remove it before you finish.${endedWithIt(beside)}`;

/** … and one that stopped itself because it did the same step again and again */
export const LOOP_NOTE = '[Kurultay] You did the same step again and again without anything new, and your turn was stopped. Use what you know already, or go on another way – do not repeat that step.';

/** … and one that had to answer because of that, its tools taken away: it may have been done – or given up */
export const STALLED_NOTE = '[Kurultay] You did the same steps again and again without anything new, so your tools were taken away for the rest of that turn. You have them again. If the task is done, say so once more, with how the build and the tests went. If it is not, go on another way – do not repeat those steps.';

/**
 * What the agent is told when a note (or a change of the issue) comes while it works: the turn it
 * was in is stopped and it goes on in the same conversation – what it did so far is in the folder.
 */
export const noteMessage = (texts: string[]): string => `[Kurultay] The person who handed this issue over added this while you work – take it into account from now on and go on with the task (what you did so far is in the folder; do not start over):\n\n${texts.join('\n\n---\n\n')}`;

/** an agent whose turn ends at a refused step is told to go on without it this often at most in a row */
const REFUSALS_TOLD = 10;
/** … and one that goes round in circles, to go on another way */
const LOOPS_TOLD = 2;
/** how a turn ended whose agent took its tools away once more after that */
const STALLED = 'stalled';

/** how often a running agent's inbox is looked at */
const NOTE_LOOK_MS = 250;
/**
 * A note stops the turn between two steps: when the agent asks its model next (the answer it gets now is not thrown
 * away). A step that runs long – a command – is not waited for longer than this: the turn is stopped then.
 */
const NOTE_WAIT_MS = 60_000;
/** the turn was stopped for a note: the agent's request that waited is let go after this at the latest (an agent that waits for it to end its turn) */
const NOTE_LET_GO_MS = 2_000;

/** files changed in a work tree (not committed yet) with git's status letter (M, A, D, ?) – one that was moved by both its names –, Kurultay's own folder left out. `signal`: ends the look, by its reason */
export async function changedWithStatus(root: string, signal?: AbortSignal): Promise<Array<{ path: string; status: string }>> {
  signal?.throwIfAborted();
  const r = await gitProcess(['-c', 'core.quotepath=off', 'status', '--porcelain', '--no-renames', '--untracked-files=all', '-z'], { cwd: root, env: { ...process.env, ...NO_INDEX_WRITES }, signal });
  signal?.throwIfAborted();
  if (r.err) return [];
  const files = String(r.stdout).split('\0').filter(Boolean).map((l) => ({ path: l.slice(3), status: l.trim()[0]! }));
  return files.filter((f) => f.path !== '.kurultay' && !f.path.startsWith('.kurultay/'));
}

/** the names of the files changed in a work tree */
export const changedIn = async (root: string, signal?: AbortSignal): Promise<string[]> => (await changedWithStatus(root, signal)).map((f) => f.path);

/**
 * Auto's pick: of `ranked` (best first), the one the fewest works use now (`used`: key → the works on it), the better
 * one of those – a free model while there is one; when every model is in use, the best gets a second work, then the
 * next one, and so on.
 */
export function leastUsed<T>(ranked: readonly T[], key: (x: T) => string, used: ReadonlyMap<string, readonly unknown[]>): T | undefined {
  let pick: T | undefined;
  let least = Infinity;
  for (const x of ranked) {
    const n = used.get(key(x))?.length ?? 0;
    if (n < least) { pick = x; least = n; }
  }
  return pick;
}

/**
 * The model of the Jira work: the chosen one (Settings › Agents › Model of the Jira work) even when another work uses
 * it, else (Auto) of the models an agent can work with the one the fewest other works use now, the better one first –
 * with `pictures` in the issue, of those that see.
 */
export function jiraModel(router: Router, chosen?: string, used: ReadonlyMap<string, readonly unknown[]> = new Map(), pictures = false): { key: string; model: string; images?: boolean; blind?: Blindness } | undefined {
  const fit = (h: { caps: { nativeTools: boolean; contextWindow: number } }) => h.caps.nativeTools && h.caps.contextWindow >= MIN_AGENT_WINDOW;
  const all = router.rankForAgents().filter(fit);
  const best = Math.min(...all.map((h) => sight(h.caps)));
  const ranked = pictures ? all.filter((h) => sight(h.caps) === best) : all;
  const pick = (chosen ? router.list().find((h) => (h.caps.model === chosen || h.caps.key === chosen) && fit(h)) : undefined) ?? leastUsed(ranked, (h) => h.caps.key, used);
  return pick ? { key: pick.caps.key, model: pick.caps.model, ...(pick.caps.images !== undefined ? { images: pick.caps.images } : {}), ...(pick.caps.blind ? { blind: pick.caps.blind } : {}) } : undefined;
}

type Picked = NonNullable<ReturnType<typeof jiraModel>>;
/** Another model for a work in which a picture turns up, when the one it is on was taken by Auto and one that sees better is there. */
export function seeingModel(router: Router, on: Picked, chosen: string | undefined, used?: ReadonlyMap<string, readonly unknown[]>): Picked | undefined {
  // (what is known of it now: its server may have refused a picture, or taken one, since the work began)
  const now = router.get(on.key)?.caps ?? on;
  if (now.images || chosen === on.model || chosen === on.key) return undefined;
  const other = jiraModel(router, undefined, used, true);
  return other && sight(other) < sight(now) ? other : undefined;
}

export interface JiraAgentRunOptions {
  host: AgentHost;
  agent: AgentId;
  /** the issue's work tree */
  root: string;
  task: string;
  /** names the run in the gateway's events and the agent pool (jira:<KEY>) */
  label: string;
  /** the model kept for the issue */
  model: { key: string; model: string };
  guidance: Guidance;
  signal: AbortSignal;
  mcpServers?: McpStdio[];
  /** the agent started: its name and version */
  onStart?(title: string, version: string): void;
  /** the agent got the issue: until then nothing in the folder is its work */
  onSent?(): void;
  /** it did not end when it was stopped, and Kurultay ended its process: the line of the log */
  onForced?(line: string): void;
  onEvent?(e: AgentEvent, title: string): void;
  /** a note waits for the agent's next step this long at most (NOTE_WAIT_MS) */
  noteWaitMs?: number;
  /** notes of the person and changes of the issue while it works: the agent gets them at once, in the same conversation */
  inbox?: Inbox;
  /** a note was handed to the agent; `cut`: its turn was stopped for it (else the turn had ended). Waited for before the agent gets it */
  onNote?(texts: string[], cut: boolean): void | Promise<void>;
  /** the skills a text asks for (the issue, a note): named with $, by their words or their name – given in full with it */
  skillsFor?(text: string): TurnSkill[];
  /** the model for what came while it worked, when that is not the one it is on (a picture, and it sees none) */
  modelFor?(text: string): { key: string } | undefined;
  /** skills were given with the issue or a note (after onNote): their names, and the line of the log */
  onSkills?(names: string[], log: string): void;
  /** the first file of the person goes into the run's conversation */
  onFiles?(sessionId: string): void;
  /** the run is over and its agent has ended: this conversation of its, never taken up again, had files of the person in it */
  onOver?(sessionId: string): void;
}

export interface JiraAgentResult {
  status: 'completed' | 'failed';
  /** why it failed */
  error?: string;
  changedFiles: string[];
  finalVerify: { skipped: true; ok: true; score: 1; steps: []; note: string };
  reportPath: string;
  noChange?: string;
  /** what the agent said (its end: the answers to a merge request's comments are read from it) */
  answer?: string;
}

export async function jiraAgentRun(o: JiraAgentRunOptions): Promise<JiraAgentResult> {
  let h: RunHandle | undefined;
  let sid: string | undefined;
  let onEvent: ((id: string, e: AgentEvent) => void) | undefined;
  const onFiles = (id: string) => { if (id === sid) o.onFiles?.(id); };
  try {
    h = await o.host.run(o.agent, o.label, { cwd: o.root, purpose: 'jira', label: o.label, signal: o.signal, unattendedRoot: o.root, mcpServers: o.mcpServers });
    o.host.pin(h, o.model.key);
    o.host.active(h, true);
    const title = h.rt.spec.title;
    o.onStart?.(title, h.rt.init?.agentInfo?.version ?? h.rt.spec.version);
    sid = (await abortable(h.rt.newSession(o.root, h.mcp), o.signal)).sessionId;
    h.rt.opts.readRoots = o.guidance.readRoots;
    const said = new AnswerText();
    // what came since the agent got the last note (or the issue): the work before a note is no answer to it
    let last = new AnswerText();
    const mine = sid;
    // a step Kurultay refused: some agents (OpenCode, Qwen Code) end their turn there without a word
    let refused: { what: string; why: string; at: number } | undefined;
    onEvent = (id, e) => {
      if (id !== mine) return;
      o.onEvent?.(e, title);
      said.add(e);
      last.add(e);
      if (e.type === 'refused') refused = { what: e.step.title.split('\n')[0].slice(0, 200), why: e.why, at: said.text.length };
    };
    h.rt.on('event', onEvent);
    h.rt.on('files', onFiles);
    // a note while a turn runs: the turn is stopped and the note is the next message (ACP has no way into a running turn)
    // It is stopped between two steps: when the agent asks its model next – the answer it gets now is used, and the
    // next request goes to no model (a local model's whole answer was thrown away)
    let turning = false;
    let forNote = 0;
    let cut = false;
    const stopNow = (): void => {
      if (cut || !h || !sid) return;
      cut = true;
      h.rt.cancel(sid);
      // an agent that waits for its request before it ends the turn: the request is let go soon
      const hh = h;
      setTimeout(() => o.host.releaseHeld(hh), NOTE_LET_GO_MS).unref?.();
    };
    const look = setInterval(() => {
      if (!turning || !h || !sid) return;
      if (forNote) {
        // a long step (a command) is not waited for without end; a model that answers now is (its answer is the point), and
        // the step it asks for has that time, too
        const model = h.rt.opts.activity?.();
        if (!model?.open && Date.now() - Math.max(forNote, model?.at ?? 0) >= (o.noteWaitMs ?? NOTE_WAIT_MS)) stopNow();
        return;
      }
      if (!o.inbox?.unread().length) return;
      forNote = Date.now();
      o.host.holdNext(h, stopNow);
    }, NOTE_LOOK_MS);
    look.unref?.();
    /** `words`: the issue, or what came to it since – all of it holds to the end */
    const turn = async (text: string, words?: string) => {
      if (o.signal.aborted) return 'cancelled';
      turning = true;
      forNote = 0;
      cut = false;
      try {
        let note = LOOP_NOTE;
        for (let again = 0; ; again++) {
          try {
            said.next();
            last.next();
            const end = await h!.rt.prompt(sid!, again ? note : text, o.signal, o.onSent, again ? undefined : words, true);
            if (end !== 'end_turn' || !o.host.repeated(h!)) return end;
            // (told often enough: what it did is not handed on as a work that is done)
            if (again === LOOPS_TOLD) return STALLED;
            note = STALLED_NOTE;
          } catch (e) {
            if (!isLoop(e) || again === LOOPS_TOLD) throw e;
            note = LOOP_NOTE;
          }
        }
      } finally {
        turning = false;
        o.host.releaseHeld(h!);
      }
    };
    // the skills the issue or a note asks for – beside the ones the instructions have in full
    const given: string[] = [];
    const skillsOf = (text: string): string => {
      const picked = (o.skillsFor?.(text) ?? []).filter((x) => !o.guidance.skills?.includes(x.skill.name));
      const told = tellSkills(picked, given);
      if (picked.length) o.onSkills?.(picked.map((x) => x.skill.name), told.log);
      return told.text;
    };
    let stop: string;
    try {
      stop = await turn([o.guidance.text, skillsOf(o.task), o.task, UNATTENDED].filter(Boolean).join('\n\n'), o.task);
      for (;;) {
        // nobody can allow it: the agent is told so and goes on without it – twice at most for the same thing (it keeps
        // trying it), and not without end
        const told = new Map<string, number>();
        for (let i = 0; i < REFUSALS_TOLD && stop === 'end_turn' && refused && !said.text.slice(refused.at).trim() && !o.signal.aborted && !o.inbox?.unread().length; i++) {
          const r = refused;
          const times = told.get(r.what) ?? 0;
          if (times === 2) break;
          told.set(r.what, times + 1);
          refused = undefined;
          stop = await turn(refusedNote(r.what, r.why, h.rt.givenUp(sid)));
        }
        if (o.signal.aborted) break;
        // what came while it worked: in the same conversation, before the work is handed on
        const notes = o.inbox?.unread() ?? [];
        if (!notes.length || (stop !== 'end_turn' && stop !== 'cancelled' && stop !== STALLED)) break;
        o.inbox!.clear();
        await o.onNote?.(notes, stop === 'cancelled');
        const other = o.modelFor?.(notes.join('\n\n'));
        if (other) o.host.pin(h, other.key);
        last = new AnswerText();
        stop = await turn([skillsOf(notes.join('\n\n')), noteMessage(notes)].filter(Boolean).join('\n\n'), noteMessage(notes));
      }
    } finally {
      clearInterval(look);
    }
    if (stop === 'cancelled' || o.signal.aborted) throw o.signal.reason ?? new Error('stopped');
    const changed = await changedIn(o.root, o.signal);
    const written = o.host.textCall(h);
    const error = written ? textCallError(written) : stop !== 'end_turn' ? unfinished(stop, title) : last.nothing(o.model.model);
    return {
      status: error ? 'failed' : 'completed',
      ...(error ? { error } : {}),
      changedFiles: changed,
      finalVerify: { skipped: true, ok: true, score: 1, steps: [], note: `left to ${title}` },
      reportPath: '',
      ...(!changed.length ? { noChange: said.text.trim().slice(0, 1500) || `${title} made no change` } : {}),
      ...(said.text.trim() ? { answer: said.text.trim().slice(-8000) } : {}),
    };
  } finally {
    if (h?.rt.forced) o.onForced?.(h.rt.forced);
    if (h && onEvent) h.rt.off('event', onEvent);
    h?.rt.off('files', onFiles);
    if (h) o.host.active(h, false);
    // the agent's process of this issue ends with the run: the next run of the issue starts it again. Not waited for:
    // the commit, the push and the merge request go on at once (an agent that does not end by itself took 1.5 s)
    const over = h && sid && h.rt.hadFiles(sid) ? sid : undefined;
    void o.host.end(o.agent, o.label).catch(() => undefined).then(() => { if (over) o.onOver?.(over); });
  }
}

/** why an agent's work did not end, in words: the reason its turn stopped */
export function unfinished(stop: string, title: string): string {
  if (stop === 'max_turn_requests') return `${title} reached its limit of steps before it ended its work`;
  if (stop === 'max_tokens') return `the model's answer was cut at its length limit before ${title} ended its work`;
  if (stop === 'refusal') return `the model refused to go on`;
  if (stop === STALLED) return `the model did the same steps again and again without anything new, and ${title} ended its work there`;
  return `${title} stopped before it ended its work (${stop})`;
}
