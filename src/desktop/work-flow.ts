import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { kurultayHome } from '../config.js';
import { writeFileAtomic } from '../util/replace-file.js';
import { plural } from '../util/text.js';

/**
 * The one flow of Commit, Push and Create merge request: a work has one branch, asked once – at the first Commit, or at
 * the first Push or Create merge request when the commits were made by the agent or in a terminal. It is asked whatever
 * branch is checked out: the commits stay on that one, or go on a new one. What the buttons do and what they say is
 * decided here from the facts of the work, the same beside a project session, a Jira issue (in a work tree, In project,
 * in a clone) and a merge request being fixed – that one has its branch, and Auto makes its own: neither asks.
 */

/** What is known of a work, wherever it is done. */
export interface WorkFacts {
  /** "merge request", or "pull request" on Azure DevOps */
  word: string;
  /** the repository has a remote to push to */
  remote: boolean;
  /** the work's own branch, once the person said it (Auto, a merge request being fixed: the one it has) */
  branch?: string;
  /** the branch others work on, too, that the commits stay on, the person's choice: they go straight to it */
  stay?: string;
  /** a work tree that let go of the branch it is on (it could be checked out elsewhere then), before the person was asked */
  at?: string;
  /** the branch the work goes into (its merge request's target; of one that is open: as the server has it – none until that is known) */
  into?: string;
  /** no branch is checked out, and the work is not one that starts without one */
  nowhere?: boolean;
  /** the work's branch is on the server */
  pushed: boolean;
  /** the commits of the work: what its merge request would have */
  commits: number;
  /** the commits Push would send */
  unsent: number;
  /** the merge request open from the branch it is on (also before the person said that the work stays there) */
  mr?: { label: string; url: string; id?: string };
  /** Create merge request is at work now */
  opening?: boolean;
  /** the work goes on by itself: it opens the merge request */
  auto?: boolean;
  /** a Jira issue worked on with the person: Finish closes it */
  finish?: boolean;
  /**
   * Fix with AI in Review: how many comments Push answers; `needsCommit`: with what was done, which no commit has yet;
   * `todo`: how many are still to be done or decided
   */
  review?: { answers: number; needsCommit: boolean; todo: number };
  /** why no merge request can be opened from here (the repository is not on the server of Settings › Git) */
  noServer?: string;
}

export interface Button {
  on: boolean;
  text: string;
  title: string;
}

/** What the Git panel shows of a work. */
export interface WorkFlow {
  branch?: string;
  stay?: string;
  at?: string;
  into?: string;
  mr?: { label: string; url: string; id?: string };
  /** the next Commit, Push or Create merge request asks for the branch */
  asks: boolean;
  /** where the work goes can still be changed */
  change: boolean;
  push: Button;
  /** (none beside a merge request being fixed) */
  create?: Button;
  finish?: Button;
  /** the reason a button is off, under the buttons */
  note: string;
}

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** The buttons of a work, from its facts. */
export function flowOf(f: WorkFacts): WorkFlow {
  const createText = `Create ${f.word}`;
  const base = {
    ...(f.branch ? { branch: f.branch } : {}), ...(f.stay ? { stay: f.stay } : {}), ...(f.at ? { at: f.at } : {}), ...(f.into ? { into: f.into } : {}), ...(f.mr ? { mr: f.mr } : {}),
    ...(f.finish ? { finish: { on: !f.opening, text: 'Finish', title: 'Close the work here, with a comment on the issue that says where it is' } } : {}),
  };
  const asks = !f.branch && !f.stay && !f.nowhere && !f.review;
  const pushText = f.unsent ? `Push ${f.unsent}` : 'Push';
  const push = (on: boolean, title: string, text = pushText): Button => ({ on, text, title });
  const sends = (where: string): Button => push(f.unsent > 0, !f.unsent ? 'Everything is on the server' : `Push ${plural(f.unsent, 'commit')}${asks ? ' – you are asked on which branch' : where}`);
  const off = (note: string, change = false): WorkFlow => ({ ...base, asks, change, push: push(false, note), create: { on: false, text: createText, title: note }, note });

  if (f.review) {
    const { answers, needsCommit, todo } = f.review;
    const text = !answers ? pushText : f.unsent || needsCommit || todo ? `Push and answer (${answers})` : `Answer (${answers})`;
    const where = `Push sends to ${f.branch}${answers ? ' and answers the comments' : ''}`;
    // (answers alone go when every comment is decided: with something to do yet, a commit comes first)
    const on = f.unsent > 0 || (answers > 0 && !needsCommit && !todo);
    return { ...base, asks: false, change: false, push: push(on, on && !f.unsent ? `Write the answers on the ${f.word}` : `${where}.`, text), note: on ? '' : `Commit first. ${where}.` };
  }
  if (f.opening) return off(`The ${f.word} is being opened …`);
  if (f.nowhere) return off(f.commits ? 'No branch is checked out: make one in the branch menu – the commits here go along.' : 'No branch is checked out: switch to one, or make one, in the branch menu.');
  if (!f.remote) {
    const note = 'This repository has no remote: there is nowhere to push to.';
    return { ...off(note), push: push(false, note, 'Push') };
  }
  if (f.mr) return { ...off(`Already has a ${f.word}: Push updates it.`), push: sends(` to ${f.branch}: ${f.mr.label} is updated`) };
  if (f.stay) return { ...off(`Commits go straight to ${f.stay}: no ${f.word}.`, true), push: sends(` straight to ${f.stay}`) };
  if (!f.commits) {
    const note = `Commit first, then Push or ${createText}.`;
    // (what was on the branch before the work began goes with its first commit)
    return { ...off(note, !asks), push: push(false, note, 'Push') };
  }
  const p = sends(` to ${f.branch}`);
  if (f.auto) {
    const note = `Auto opens the ${f.word} when its work is done.`;
    return { ...base, asks, change: true, push: p, create: { on: false, text: createText, title: note }, note };
  }
  if (f.noServer) return { ...base, asks, change: !asks, push: p, create: { on: false, text: createText, title: f.noServer }, note: f.noServer };
  return { ...base, asks, change: !asks, push: p, create: { on: true, text: createText, title: `${f.unsent ? 'Push the commits and open' : 'Open'} the ${f.word}${f.into ? ` into ${f.into}` : ''}` }, note: '' };
}

/** What the window asks: which button was pressed, the branch the commits can stay on, a ready name for a new one. */
export interface BranchQuestion {
  for: 'commit' | 'push' | 'create' | 'change';
  title: string;
  /** the branch to stay on: the one checked out; none: only a new one is possible */
  on?: string;
  /** why the commits cannot stay on `on` now */
  onlyNew?: string;
  /** nobody else works on `on`: it becomes the work's own branch (else the commits go straight to it, with no merge request) */
  own?: boolean;
  /** … its merge request goes into this one */
  onInto?: string;
  /** … its merge request is open: Push updates it */
  onMr?: string;
  /** staying is what is chosen in the window when it opens: on a branch of one's own – with Change, what was said before */
  stays?: boolean;
  /** what a new branch takes along from `on` */
  about?: string;
  /** the name in the box: the work's branch, else a free one */
  name: string;
  /** the work's branch is on the server: its name stays */
  fixed?: boolean;
  /** the work is on this branch already: renamed, not made */
  has?: boolean;
  /** the branch its merge request goes into, and the ones it could */
  into?: string;
  targets?: string[];
  /** the repository has no remote: nothing is pushed */
  local?: boolean;
}

/** The person's answer to it: a new branch (`name`), or to stay – on the branch the window named (`on`). */
export interface BranchPick {
  name?: string;
  stay?: boolean;
  on?: string;
  into?: string;
}

const TR: Record<string, string> = { ç: 'c', ğ: 'g', ı: 'i', ö: 'o', ş: 's', ü: 'u', Ç: 'C', Ğ: 'G', İ: 'I', Ö: 'O', Ş: 'S', Ü: 'U' };
/** a few plain words of a text, as a branch name takes them */
function slug(text: string): string {
  const words = text.replace(/[çğıöşüÇĞİÖŞÜ]/g, (c) => TR[c]!).normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
  let out = '';
  for (const w of words.slice(0, 6)) {
    if (out && out.length + w.length > 40) break;
    out = out ? `${out}-${w}` : w;
  }
  return out.slice(0, 48).replace(/-+$/, '');
}

/** A ready branch name from a commit message ("fix: round the total" → fix/round-the-total), else from the work's title. */
export function branchFor(message: string, title = ''): string {
  const first = message.trim().split('\n')[0] ?? '';
  const m = /^([a-z]+)(?:\([^)]*\))?!?:\s*(.+)$/i.exec(first);
  const words = slug(m ? m[2]! : first) || slug(title) || 'work';
  return `${m ? m[1]!.toLowerCase() : 'feature'}/${words}`;
}

/** What Kurultay knows of a branch of a project folder: where it goes, and its merge request. */
export interface BranchNote {
  into?: string;
  /** `into`: the branch it goes into, as the server said last */
  mr?: { iid: number; url: string; path: string; into?: string };
}

const file = (): string => join(kurultayHome(), 'branches.json');
type Notes = Record<string, Record<string, BranchNote>>;
function readNotes(): Notes {
  try {
    const all = existsSync(file()) ? (JSON.parse(readFileSync(file(), 'utf8')) as Notes) : {};
    return all && typeof all === 'object' && !Array.isArray(all) ? all : {};
  } catch {
    return {};
  }
}

export const branchNote = (root: string, branch: string): BranchNote => readNotes()[resolve(root)]?.[branch] ?? {};

/** Kept beside the settings, not in the repository. An empty note is taken out. */
export function noteBranch(root: string, branch: string, note: BranchNote): void {
  const all = readNotes();
  const of = { ...(all[resolve(root)] ?? {}) };
  if (note.into || note.mr) of[branch] = note;
  else delete of[branch];
  if (Object.keys(of).length) all[resolve(root)] = of;
  else delete all[resolve(root)];
  writeFileAtomic(file(), JSON.stringify(all, null, 2));
}

/** "!42" of a merge request's address (none: the server gave another address) */
export const mrLabel = (url: string, word = 'merge request'): string => {
  const n = /\/merge_requests\/(\d+)|\/pullrequest\/(\d+)/i.exec(url)?.slice(1).find(Boolean);
  return n ? `!${n}` : capital(word);
};
