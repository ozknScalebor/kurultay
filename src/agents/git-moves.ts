/**
 * What git itself put into a project's folder while an agent worked there: another branch, a pull, a merge. Out of the
 * moves of HEAD (its reflog) comes what the folder would hold had the agent written nothing; what is another file then
 * than when the turn began was brought by git, and the rest is the agent's. Only reads the project's repository.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { gitContents } from '../util/git-contents.js';
import { NO_INDEX_WRITES } from '../util/git-env.js';
import { gitProcess } from '../util/git-process.js';

/** a file as git has it: its mode and the id of its content */
export interface Entry { mode: string; id: string }

/** where the project's git stood when a record was made */
export interface Stand {
  /** its commit ('': there was none) */
  head: string;
  /** the list of the moves of its HEAD, and how long it was */
  log: string;
  size: number;
  /** the last line of it, and the time (s): git shortens the list at its beginning */
  line?: string;
  time?: number;
  /** a merge or a pick that was not finished */
  open?: string;
}

/** The files of a commit, some of them in another version. `kept`: those with what the person had in them, uncommitted, when the turn began. */
interface State { commit: string; over: Map<string, Entry | undefined>; kept: Set<string> }
interface Commit { id: string; parents: string[]; who: string; subject: string; time: number }
interface Move { from: string; to: string; how: string; time: number }
/** what a commit was made of: the one it stands on, and the one whose changes went into it (`alone`: by git, without a conflict) */
interface Made { from: string; other: string; to: string; alone: boolean }
/** a rebase that is under way: the commit its branch stood on ('': not known), its commits (when they are asked for), and those that are done */
interface Rebase { orig: string; onto: string; all?: Promise<Commit[]>; done: Set<string> }

/** contents larger than this are not merged */
const MAX_MERGE = 4 * 1024 * 1024;
/** this many files with changes of both sides are merged to see what git made of them (a process each); the rest counts for the agent */
const MERGES = 40;
/** the files of this many commits are held at once */
const TREES = 8;

// what git writes of a move: "rebase (pick): …", "pull --rebase origin main (start): checkout …", "merge other: Fast-forward"
const STEP = /^(?:rebase|pull)\b.*?\((start|pick|reword|edit|squash|fixup|continue|finish|abort|reset|merge)\)/;
/** HEAD went to a commit that was there already (an older git writes a rebase without its steps) */
const THERE = /^(?:checkout|rebase finished)\b|^(?:merge|pull|rebase)\b.*: (?:fast-forward\b|checkout \S+$)/i;
const START = /^(?:rebase|pull)\b.*: checkout /;
const FINISH = /^(?:rebase|pull)\b.*\bfinish(?:ed)?\b/;
/** the agent's own work, whatever is in it */
const COMMIT = /^(?:commit(?! \(merge\))|cherry-pick|revert|am)\b/;

const pure = (commit: string): State => ({ commit, over: new Map(), kept: new Set() });
/** the same, when what the person had uncommitted is in no commit any more */
const unkept = (s: State): State => (s.kept.size ? { ...s, kept: new Set() } : s);
const isPure = (s: State, commit = s.commit) => s.commit === commit && !s.over.size;
const same = (a?: Entry, b?: Entry) => a?.id === b?.id && a?.mode === b?.mode;
const regular = (e: Entry) => e.mode.startsWith('100');

/** the merge or the pick of a rebase git has not finished in this git folder */
function openIn(dir: string): string | undefined {
  const ids = (f: string) => textOf(join(dir, f)).split(/\s+/).filter(Boolean);
  // (REBASE_HEAD stays behind after some rebases)
  const [merge, pick] = [ids('MERGE_HEAD'), ['rebase-merge', 'rebase-apply'].some((d) => existsSync(join(dir, d))) ? ids('REBASE_HEAD') : []];
  return merge.length ? `merge ${merge.join(' ')}` : pick.length ? `pick ${pick[0]}` : undefined;
}
const gitDir = (log: string) => dirname(dirname(log));
const textOf = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8') : '');

/** where the project's git stands now (none: the folder is in no repository) */
export async function standsNow(root: string): Promise<Stand | undefined> {
  // (before the first commit git names HEAD as it was asked for, and fails)
  const [at, head] = String((await gitProcess(['rev-parse', '--git-path', 'logs/HEAD', 'HEAD'], { cwd: root })).stdout).split(/\r?\n/);
  if (!at) return undefined;
  const log = resolve(root, at);
  const text = existsSync(log) ? readFileSync(log) : Buffer.alloc(0);
  return { head: /^[0-9a-f]{40,64}$/.test(head ?? '') ? head! : '', log, size: text.length, line: lastLine(text), time: Math.floor(Date.now() / 1000), open: openIn(gitDir(log)) };
}
const lastLine = (log: Buffer) => log.subarray(log.lastIndexOf(10, log.length - 2) + 1).toString('utf8').trimEnd();

const parse = (log: string): Move[] => log.split(/\r?\n/).filter(Boolean).map((l) => {
  const [who, how = ''] = l.split(/\t(.*)/s) as [string, string?];
  const [from, to] = who.split(' ') as [string, string];
  return { from, to, how, time: Number(/> (\d+) [+-]\d+$/.exec(who)?.[1] ?? 0) };
});

/** the moves of the project's HEAD since it stood there (none when git began that list anew meanwhile) */
function movesSince(at: Stand): Move[] {
  let log: Buffer;
  try {
    log = readFileSync(at.log);
  } catch {
    return [];
  }
  let moves: Move[];
  if (!at.line || lastLine(log.subarray(0, at.size)) === at.line) moves = parse(log.subarray(at.size).toString('utf8'));
  else {
    // the old lines of the list went (git gc): the place is another one, or that line is gone, too
    const text = log.toString('utf8');
    const i = text.lastIndexOf(at.line);
    moves = parse(i < 0 ? text : text.slice(i + at.line.length));
    while (i < 0 && moves.length && (moves[0]!.from !== at.head || moves[0]!.time < at.time!)) moves.shift();
  }
  return moves[0]?.from === at.head ? moves.filter((m) => !/^0+$/.test(m.to)) : [];
}

export class GitMoves {
  /** how git calls the first move that brought files, and the commit HEAD stands on now */
  how = '';
  head: string;
  /** there was a reset: what of the folder git wrote is not known for sure from then on */
  reset = false;
  /** the state of each commit HEAD stood on in the turn */
  private readonly states = new Map<string, State>();
  /** those of them that were made in the turn */
  private readonly made: string[] = [];
  private readonly trees = new Map<string, Promise<Map<string, Entry>>>();
  /** contents that are in no repository: files merged here, by their id */
  private readonly merged = new Map<string, Buffer>();
  private merges = MERGES;

  /** `tmp`: a folder for temporary files; `stood`: whether the files were like this when the turn began, or are now */
  constructor(private readonly root: string, private readonly at: Stand, private readonly tmp: string, private readonly stood: (when: 'then' | 'now', files: Array<[string, Entry | undefined]>) => Promise<boolean[]>) {
    this.head = at.head;
  }

  /** git of the project's repository, which only reads there */
  private async ask(args: string[], input?: string): Promise<{ code: number; out: string }> {
    const r = await gitProcess(['-c', 'core.quotepath=off', '-c', 'core.longpaths=true', ...args], { cwd: this.root, maxBuffer: 256 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...NO_INDEX_WRITES }, ...(input === undefined ? {} : { input }) });
    return { code: r.code, out: String(r.stdout) };
  }

  private async read(args: string[], input?: string): Promise<string> {
    const r = await this.ask(args, input);
    if (r.code) throw new Error(`git ${args[0]}: ${r.code}`);
    return r.out;
  }

  /** the files of a commit, by their path in the folder ('': none) */
  tree(commit: string): Promise<Map<string, Entry>> {
    let t = this.trees.get(commit);
    if (!t) {
      t = commit ? this.read(['ls-tree', '-r', '-z', commit]).then(treeOf) : Promise.resolve(new Map());
      if (this.trees.size >= TREES) this.trees.delete([...this.trees.keys()][0]!);
      this.trees.set(commit, t);
    }
    return t;
  }

  /** the contents with these ids, in their order (see gitContents) */
  async *contents(ids: string[], max: number): AsyncGenerator<Buffer | null | undefined> {
    const git = gitContents([], this.root, ids.map((id) => (this.merged.has(id) ? '' : id)), max);
    try {
      for (const id of ids) {
        const r = await git.next();
        yield this.merged.get(id) ?? r.value ?? undefined;
      }
    } finally {
      await git.return(undefined);
    }
  }

  /**
   * The files git brought: as they were in the commit the turn began on, and as they would be now without the agent.
   * `kept`: what was in the file when the turn began, in no commit then, was committed in the turn.
   */
  async brought(): Promise<Map<string, { was?: Entry; now?: Entry; kept: boolean }>> {
    const { head } = this.at;
    const out = new Map<string, { was?: Entry; now?: Entry; kept: boolean }>();
    const moves = head ? movesSince(this.at) : [];
    const open = head ? openIn(gitDir(this.at.log)) : undefined;
    const pending = open && open !== this.at.open ? open.split(' ') : [];
    if (!pending.length && moves.every((m) => m.from === m.to || COMMIT.test(m.how))) return out;
    let read: Promise<Map<string, Commit>> | undefined;
    const commit = async (id: string) => (await (read ??= this.info(['--no-walk=unsorted', '--ignore-missing'], [...moves.map((m) => m.to), ...pending.slice(1)]).then((l) => new Map(l.map((c) => [c.id, c]))))).get(id);
    const persons = await this.committed(moves.filter((m) => COMMIT.test(m.how)).map((m) => m.to));

    let b = pure(head);
    let rebase: Rebase | undefined;
    this.states.set(head, b);
    for (const [i, { from, to, how }] of moves.entries()) {
      const step = STEP.exec(how)?.[1];
      const there = step ? /start|finish|abort|reset/.test(step) : THERE.test(how);
      if (there && START.test(how)) rebase = await this.rebaseOf(moves.slice(i));
      else if (there && step !== 'reset' && !/^rebase: /.test(how)) rebase = undefined;
      this.head = to;
      if (from === to) continue;
      const was = b;
      const known = this.states.get(to);
      let c = !known && !THERE.test(how) && (/^(?:merge|pull|rebase|commit \(merge\))/.test(how) || (rebase && /^commit: /.test(how))) ? await commit(to) : undefined;
      // (a merge that was open when the turn began: what git did for it was in the folder)
      if (c && this.at.open === `merge ${c.parents.slice(1).join(' ')}`) c = undefined;
      if (/^reset\b/.test(how)) {
        this.reset = true;
        const target = known ?? ((await this.ask(['merge-base', '--is-ancestor', to, from])).code ? await this.stateOf(to) : undefined);
        // (back to where it did not stand in this turn: the agent takes commits of the person's back)
        b = target ? await this.resetTo(target, b, moves[i]!, moves[i + 1]) : unkept(b);
        if (b !== was) this.how ||= how;
        // (what of the folder is not as that commit has it is no state of the commit)
        if (b === target) this.states.set(to, b);
        continue;
      }
      if (known) b = known;
      else if (c?.parents[0] === from && c.parents.length > 1) b = await this.mergeOf(b, c, !/^commit|\(continue\)/.test(how));
      else if (there) b = await this.stateOf(to);
      else if (c && !/^merge\b/.test(how)) b = await this.pickOf(b, from, c, rebase, how, (await Promise.all(this.made.map(commit))).filter((k) => !!k).reverse());
      // a commit, or something Kurultay does not know: the agent's work
      else if (persons.has(to)) b = { commit: b.commit, over: new Map([...b.over, ...persons.get(to)!]), kept: new Set([...b.kept, ...persons.get(to)!.keys()]) };
      if (b !== was && !persons.has(to)) this.how ||= how;
      rebase?.done.add(to);
      if (!known && !there) this.made.push(to);
      this.states.set(to, b);
    }
    // what is not committed yet: git put the files without a conflict there
    if (pending.length) {
      const was = b;
      for (const id of pending.slice(1)) {
        const base = pending[0] === 'merge' ? await this.baseOf(this.head, id) : await this.parentOf(await commit(id));
        b = await this.joined(base, b, await this.stateOf(id));
      }
      if (b !== was) this.how ||= `a ${pending[0]} that is not finished`;
    }
    const before = await this.tree(head);
    const now = await this.look(b);
    for (const p of new Set([...(await this.differ(pure(head), b)), ...b.kept])) out.set(p, { was: before.get(p), now: now(p), kept: b.kept.has(p) });
    return out;
  }

  /**
   * After a reset from a commit on which the folder was `b`. git's list does not say whether it wrote the files (--hard)
   * or left them alone (--soft, --mixed): one that is still as the commit before had it, on the disk or in the commit
   * made next, was left alone. One that is as neither has it was written since: it goes with the others.
   */
  private async resetTo(target: State, b: State, { from, to }: Move, next?: Move): Promise<State> {
    if (target === b) return b;
    const then = next && COMMIT.test(next.how) ? await this.tree(next.to) : undefined;
    const [paths, was] = await Promise.all([this.differ(pure(from), pure(to)), this.look(b)]);
    const standAs = async (commit: string) => {
      const files = await this.tree(commit);
      const now = await this.stood('now', paths.map((p) => [p, files.get(p)]));
      return new Set(paths.filter((p, i) => now[i] || (then && same(then.get(p), files.get(p)))));
    };
    const [old, written] = [await standAs(from), await standAs(to)];
    const left = paths.filter((p) => old.has(p) || !written.has(p));
    if (!left.length || (!old.size && written.size)) return target;
    const kept = new Set(target.kept);
    for (const p of left) kept.delete(p);
    return { commit: target.commit, over: new Map([...target.over, ...left.map((p) => [p, was(p)] as const)]), kept };
  }

  /** The rebase that begins with the first of these moves (none: `git rebase upstream branch` with nothing to do only goes to that branch). */
  private async rebaseOf(moves: Move[]): Promise<Rebase | undefined> {
    const [{ from, to, how }, ...rest] = moves as [Move, ...Move[]];
    const end = rest.find((m) => START.test(m.how) || FINISH.test(m.how));
    const open = end ? '' : ['rebase-merge', 'rebase-apply'].map((d) => textOf(join(gitDir(this.at.log), d, 'orig-head')).trim()).find(Boolean);
    if (/^rebase: /.test(how) && !open && !FINISH.test(end?.how ?? '')) return undefined;
    // (HEAD may have been on another branch: the rebased one has a list of its own; another rebase may have ended on the same commit)
    const branch = / returning to (refs\/heads\/.+)$/.exec(end?.how ?? '')?.[1];
    const own = branch && parse(textOf(resolve(this.root, (await this.read(['rev-parse', '--git-path', `logs/${branch}`])).trim())));
    return { orig: own ? own.find((m) => m.to === end!.to && m.time === end!.time)?.from ?? '' : open || from, onto: to, done: new Set() };
  }

  /** what `git log` knows of commits */
  private async info(args: string[], revs: string[]): Promise<Commit[]> {
    const parts = (await this.read(['log', '--no-show-signature', '-z', '--format=%H%x00%P%x00%an <%ae> %at%x00%s%x00%ct', ...args, '--stdin'], `${revs.join('\n')}\n`)).split('\0');
    return Array.from({ length: Math.floor(parts.length / 5) }, (_, i) => {
      const [id, parents, who, subject, time] = parts.slice(5 * i) as [string, string, string, string, string];
      return { id, parents: parents.split(' ').filter(Boolean), who, subject, time: Number(time) };
    });
  }

  /** the files of the person's commits that are in no branch any more (a reset took them out) */
  async dropped(): Promise<Set<string>> {
    return new Set((await this.read(['log', '--no-show-signature', '-z', '--format=', '--name-only', '--no-renames', '--relative', this.at.head, '--not', 'HEAD', '--branches', '--remotes', '--tags'])).split('\0').filter(Boolean));
  }

  /** What was in no commit when the turn began and was committed in it, as it was then: the person's, by the commit it is in. */
  private async committed(ids: string[]): Promise<Map<string, Map<string, Entry | undefined>>> {
    const found: Array<[string, string, Entry | undefined]> = [];
    if (ids.length) {
      const head = await this.tree(this.at.head);
      let id = '';
      const parts = (await this.read(['diff-tree', '--stdin', '-r', '-z', '--root', '--raw', '--no-abbrev', '--no-renames', '--relative'], `${ids.join('\n')}\n`)).split('\0');
      for (let i = 0; i < parts.length; i++) {
        if (!parts[i]!.startsWith(':')) {
          id = parts[i]!;
          continue;
        }
        const [, mode, , now] = parts[i]!.split(' ') as [string, string, string, string];
        const e = /^0+$/.test(mode) ? undefined : { mode, id: now };
        if (!same(e, head.get(parts[++i]!))) found.push([id, parts[i]!, e]);
      }
    }
    const as = await this.stood('then', found.map(([, p, e]) => [p, e]));
    const out = new Map<string, Map<string, Entry | undefined>>();
    for (const [i, [id, p, e]] of found.entries()) if (as[i]) out.set(id, (out.get(id) ?? new Map<string, Entry | undefined>()).set(p, e));
    return out;
  }

  /** the state of a commit: of one made elsewhere, on top of one of this turn (somebody went on from what the agent had pushed), without what the agent did in that */
  private async stateOf(id: string): Promise<State> {
    if (this.states.has(id)) return this.states.get(id)!;
    const own = this.own();
    if (!own.length) return pure(id);
    const not = new Set((await this.read(['rev-list', '--stdin'], [...own, `^${id}`, `^${this.at.head}`, ''].join('\n'))).split('\n'));
    let inside = own.filter((k) => !not.has(k));
    if (inside.length > 1) inside = (await this.read(['merge-base', '--independent', ...inside])).split('\n').filter(Boolean);
    let s = pure(id);
    for (const k of inside) s = await this.joined(pure(k), this.states.get(k)!, s);
    return this.squashed(id, s, own.filter((k) => not.has(k)));
  }

  /**
   * The same of a commit that has other ones in it for those of this turn (the server merged a pull request as one commit,
   * or rebased it): a file both changed since they parted is there without what the agent did, where that can be told.
   */
  private async squashed(id: string, s: State, own: string[]): Promise<State> {
    if (!own.length) return s;
    s = { ...s, over: new Map(s.over), kept: new Set(s.kept) };
    const [theirs, now] = [await this.tree(id), await this.look(s)];
    const [there, ...made] = await this.info(['--no-walk=unsorted'], [id, ...own]);
    // (one from before is where the agent had the file from)
    for (const k of made.filter((c) => c.time <= there!.time)) {
      const state = this.states.get(k.id)!;
      const [base, files, was] = [await this.tree((await this.ask(['merge-base', k.id, id])).out.trim()), await this.tree(k.id), await this.look(state)];
      const paths = (await this.differ(pure(k.id), state)).filter((p) => [files, theirs].every((x) => !same(base.get(p), x.get(p))));
      const found = new Map(paths.filter((p) => same(files.get(p), theirs.get(p))).map((p) => [p, was(p)]));
      for (const [p, e] of await this.merge(paths.filter((p) => !found.has(p)).map((path) => ({ path, was: files.get(path), one: was(path), two: now(path) })))) found.set(p, e);
      for (const [p, e] of found) {
        s.over.set(p, e);
        if (state.kept.has(p)) s.kept.add(p);
      }
    }
    return s;
  }

  /** the commits of this turn in which something is the agent's */
  private own(): string[] {
    return this.made.filter((k) => !isPure(this.states.get(k)!, k));
  }

  private parentOf(c: Commit | undefined): Promise<State> {
    return c?.parents[0] ? this.stateOf(c.parents[0]) : Promise.resolve(pure(''));
  }

  private async baseOf(a: string, b: string): Promise<State> {
    const id = (await this.ask(['merge-base', a, b])).out.split('\n')[0]!;
    return id ? this.stateOf(id) : pure('');
  }

  /** a merge: of a commit on which the folder was `b` */
  private async mergeOf(b: State, c: Commit, alone: boolean): Promise<State> {
    const [from, ...others] = c.parents as [string, ...string[]];
    const theirs = await Promise.all(others.map((o) => this.stateOf(o)));
    if (alone && isPure(b, from) && theirs.every((s, i) => isPure(s, others[i]))) return pure(c.id);
    for (const [i, other] of others.entries()) b = await this.joined(await this.baseOf(from, other), b, theirs[i]!, { from, other, to: c.id, alone });
    return b;
  }

  /** a commit a rebase made again, on one where the folder was `b` (`made`: the commits of this turn, the last one first) */
  private async pickOf(b: State, from: string, c: Commit, rebase: Rebase | undefined, how: string, made: Commit[]): Promise<State> {
    // (after a conflict: what git could not merge is the agent's work)
    const stopped = /^commit|\(continue\)/.test(how);
    const asGit = () => this.joined(pure(from), b, pure(c.id));
    const own = this.own();
    if (!own.length && !stopped) return asGit();
    const all = rebase?.orig ? await (rebase.all ??= this.info(['--reverse', '--topo-order', '--no-merges'], [rebase.orig, `^${rebase.onto}`])) : [];
    const free = all.filter((k) => !rebase!.done.has(k.id));
    const by = (l: Commit[]) => l.find((k) => k.who === c.who && k.subject === c.subject) ?? l.find((k) => k.who === c.who);
    // git keeps the author of a commit, his time and the subject; in the place of the one before it (squash, fixup), or
    // committed by hand, it is the next one – were it another, nothing of the agent's is hidden by that
    const alone = c.parents[0] === from;
    const known = alone ? by(free) ?? by(all) ?? by(made) : undefined;
    const k = known ?? free[0];
    if (!k) return stopped || all.length || !alone ? b : asGit();
    rebase?.done.add(k.id);
    if (known && !stopped && !own.includes(k.id)) return asGit();
    return this.joined(await this.parentOf(k), b, await this.stateOf(k.id), { from, other: k.id, to: c.id, alone: !!known && !stopped });
  }

  private async look(s: State): Promise<(path: string) => Entry | undefined> {
    const t = await this.tree(s.commit);
    return (p) => (s.over.has(p) ? s.over.get(p) : t.get(p));
  }

  /** the files that are others in the second state */
  private async differ(a: State, b: State): Promise<string[]> {
    if (a === b || (isPure(a) && isPure(b, a.commit))) return [];
    const paths = new Set([...a.over.keys(), ...b.over.keys()]);
    if (a.commit !== b.commit) for (const t of await Promise.all([this.tree(a.commit), this.tree(b.commit)])) for (const p of t.keys()) paths.add(p);
    const [x, y] = [await this.look(a), await this.look(b)];
    return [...paths].filter((p) => !same(x(p), y(p)));
  }

  /**
   * What a merge of two states makes, file by file; where both changed the same lines, `mine` stays: it is without what
   * the agent wrote there. `made`: the commit that came of it.
   */
  private async joined(base: State, mine: State, theirs: State, made?: Made): Promise<State> {
    if (base === mine || (isPure(base) && isPure(mine, base.commit))) return theirs;
    if (base === theirs || (isPure(base) && isPure(theirs, base.commit))) return mine;
    const [a, b] = [await this.differ(base, mine), await this.differ(base, theirs)];
    const [onto, paths] = b.length <= a.length ? [mine, b] : [theirs, a];
    if (!paths.length) return onto;
    const [o, m, t] = [await this.look(base), await this.look(mine), await this.look(theirs)];
    const [from, other, to] = made ? await Promise.all([this.tree(made.from), this.tree(made.other), this.tree(made.to)]) : [];
    const [over, kept] = [new Map(onto.over), new Set(onto.kept)];
    const both: string[] = [];
    for (const p of paths) {
      const [was, one, two] = [o(p), m(p), t(p)];
      const asTheirs = same(was, one) || (made && !same(was, two) && same(two, to!.get(p)));
      // (neither has anything of the agent's: as git merged it)
      const asMade = made?.alone && !same(was, two) && same(one, from!.get(p)) && same(two, other!.get(p));
      over.set(p, asTheirs ? two : asMade ? to!.get(p) : one);
      // (what the person had is in it when its side is)
      if (asMade ? mine.kept.has(p) || theirs.kept.has(p) : (asTheirs ? theirs : mine).kept.has(p)) kept.add(p);
      else kept.delete(p);
      if (!asTheirs && !asMade && !same(was, two) && !same(one, two)) both.push(p);
    }
    for (const [p, e] of await this.merge(both.map((path) => ({ path, was: o(path), one: m(path), two: t(path) })))) {
      over.set(p, e);
      if (theirs.kept.has(p)) kept.add(p);
    }
    return { commit: onto.commit, over, kept };
  }

  /** git's merge of files both sides changed, where it is without a conflict */
  private async merge(all: Array<{ path: string; was?: Entry; one?: Entry; two?: Entry }>): Promise<Map<string, Entry>> {
    const out = new Map<string, Entry>();
    const files = all.filter((f): f is Required<typeof f> => [f.was, f.one, f.two].every((e) => e && regular(e)) && this.merges-- > 0);
    if (!files.length) return out;
    const dir = mkdtempSync(join(this.tmp, 'merge-'));
    const texts = this.contents(files.flatMap((f) => [f.one.id, f.was.id, f.two.id]), MAX_MERGE);
    try {
      for (const { path, was, one, two } of files) {
        const names = ['one', 'was', 'two'].map((n) => join(dir, n));
        let whole = true;
        for (const n of names) {
          const text = (await texts.next()).value as Buffer | undefined;
          if (text) writeFileSync(n, text);
          else whole = false;
        }
        const r = whole ? await gitProcess(['merge-file', '-p', '-q', ...names], { cwd: dir }) : undefined;
        if (!r || r.code) continue;
        const id = blobId(r.stdout, one.id.length);
        this.merged.set(id, r.stdout);
        out.set(path, { mode: one.mode === was.mode ? two.mode : one.mode, id });
      }
      return out;
    } finally {
      await texts.return(undefined);
      rmSync(dir, { recursive: true, force: true });
    }
  }

  /** The files git's index has: which of them are another one on the disk, and which git keeps off it (a sparse checkout). */
  async index(): Promise<Map<string, Entry & { edited?: true; off?: true }>> {
    const out = new Map<string, Entry & { edited?: true; off?: true }>();
    for (const l of (await this.read(['ls-files', '-z', '-t', '-s', '-m'])).split('\0').filter(Boolean)) {
      const [tag, mode, id] = l.split(/[ \t]/, 3) as [string, string, string];
      const p = l.slice(l.indexOf('\t') + 1);
      out.set(p, { mode, id, ...(tag === 'S' ? { off: true } : {}), ...(/[CRM]/.test(tag) || out.get(p)?.edited ? { edited: true } : {}) });
    }
    return out;
  }

  /** those of the files that git writes to the disk in another way than it keeps them (Git LFS, $Id$, another encoding) */
  async filtered(paths: string[]): Promise<Set<string>> {
    const said = paths.length ? (await this.read(['check-attr', '-z', '--stdin', 'filter', 'ident', 'working-tree-encoding'], `${paths.join('\0')}\0`)).split('\0') : [];
    return new Set(said.filter((_, i) => i % 3 === 0 && !/^(unspecified|unset)?$/.test(said[i + 2] ?? '')));
  }

  /** the project's git does not look whether a file can be run (Windows) */
  async anyMode(): Promise<boolean> {
    return (await this.ask(['config', '--type=bool', 'core.fileMode'])).out.trim() === 'false';
  }
}

/** what `git ls-tree -r -z` says */
export const treeOf = (out: string): Map<string, Entry> => new Map(out.split('\0').filter(Boolean).map((l) => {
  const [mode, , id] = l.slice(0, l.indexOf('\t')).split(' ');
  return [l.slice(l.indexOf('\t') + 1), { mode: mode!, id: id! }];
}));

/** the id git gives a content (`length`: of the ids of its repository) */
export const blobId = (content: Buffer, length: number): string => createHash(length > 40 ? 'sha256' : 'sha1').update(`blob ${content.length}\0`).update(content).digest('hex');
