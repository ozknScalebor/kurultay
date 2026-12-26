import assert from 'node:assert/strict';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { bare, ctl, fake, git, issue, lines, repoUrl, session, settled, svc, until, view } from '../jira-modes-kit.js';
import { tmpProject } from '../helpers.js';

/** What the tests of an issue whose branch others have, or push to, share: the issue, the agent's work, the others' commits. */

/** where an issue is worked on: the person's folder itself, a work tree of it, Kurultay's own clone */
export const PLACES = ['In project', 'Work tree', 'Git'] as const;
export type Place = (typeof PLACES)[number];
export const LOCAL = ['In project', 'Work tree'] as const;
export const sourceOf = (place: Place, dir: string) => (place === 'Git' ? { kind: 'git', repo: repoUrl(), target: 'dev' } : { kind: 'local', dir, ...(place === 'In project' ? { inPlace: true } : {}) });

let n = 900;
/** the next issue, its branch, and the merge requests of that */
export function next() {
  const key = `ABC-${n++}`;
  fake.issues.push(issue(key, 'Add numbers', 'Write them.'));
  const branch = `kurultay/${key}`;
  return { key, branch, mrs: () => fake.mrs.filter((m) => m.source_branch === branch).map((m) => m.target_branch) };
}
export const write = (path: string, content: string) => ({ content: '', toolCall: { name: 'write_file', args: { path, content } } });
/** what the agent does in the next run: write this file (`meanwhile`: what happens while it works); no file: nothing */
export function agent(key: string, file?: [path: string, content: string], meanwhile?: () => void) {
  let told = false;
  ctl.script = (user, step) => {
    if (!user.includes(key) || step !== 0 || !file) return undefined;
    if (!told) meanwhile?.();
    told = true;
    return write(...file);
  };
}
/** the agent has written `half.js`, and the run is stopped (`first`: what it does before) */
export function stopped(key: string, first?: ReturnType<typeof write>, then?: () => void): void {
  let over = false;
  ctl.script = (user, step) => {
    if (!user.includes(key) || over) return undefined;
    if (step === 0) return first ?? write('src/half.js', 'export const half = 0;\n');
    over = true;
    then?.();
    void svc.call('jira.stop', { key });
    return write('src/half.js', 'export const half = 1;\n');
  };
}
export async function run(key: string, source: Record<string, unknown>, mode = 'auto') {
  await svc.call('jira.run', { key, source, mode });
  if (mode === 'auto') await settled(key);
  const v = await view(key);
  return { state: v.row.state, detail: v.row.detail, log: lines(v.log) };
}
export const ok = (r: Awaited<ReturnType<typeof run>>) => assert.equal(r.state, 'mr', [r.detail, ...r.log].join('\n'));

/** the server's commits of a branch after `from`, the oldest first (merges left out) */
export const subjects = (branch: string, from = 'dev') => git(bare, 'log', '--reverse', '--no-merges', '--format=%s', `${from}..${branch}`).split('\n').filter(Boolean);
export const onServer = (branch: string, file: string) => git(bare, 'show', `${branch}:${file}`);
/** a commit somebody makes on their own PC and pushes: on the branch as the server has it, or on a new one from `from` */
export function push(branch: string, subject: string, files: Record<string, string>, from?: string): string {
  const dir = tmpProject({}, { prefix: 'k-other-pc-' });
  git(dir, 'clone', '-q', '-b', from ?? branch, repoUrl(), '.');
  if (from) git(dir, 'checkout', '-q', '-b', branch);
  for (const [f, text] of Object.entries(files)) writeFileSync(join(dir, f), text);
  git(dir, 'add', '-A');
  git(dir, '-c', 'user.name=Mate', '-c', 'user.email=mate@p', 'commit', '-qm', subject);
  git(dir, 'push', '-q', 'origin', branch);
  return git(dir, 'rev-parse', 'HEAD');
}
/** the branch and its merge request (into main) as another PC left them */
export function earlier(w: ReturnType<typeof next>, from = 'dev'): string {
  const at = push(w.branch, 'feat: from the other PC', { [`${w.key}.txt`]: 'one\n' }, from);
  fake.mrs.push({ source_branch: w.branch, target_branch: 'main', title: 'earlier', description: '' });
  return at;
}
/** Kurultay's own clone of the repository (Git) */
export const kurultayClone = () => {
  const work = join(process.env.KURULTAY_HOME!, 'jira-work');
  return join(work, readdirSync(work).find((f) => existsSync(join(work, f, '.git')))!);
};
/** the work tree of an issue in Kurultay's clone (Git) */
export const treeOf = (key: string) => git(kurultayClone(), 'worktree', 'list', '--porcelain').split('\n').find((l) => l.startsWith('worktree ') && l.endsWith(key))!.slice(9);
export const branchOf = (dir: string) => git(dir, 'rev-parse', '--abbrev-ref', 'HEAD');
/** a merge is open there */
export const merging = (dir: string) => existsSync(resolve(dir, git(dir, 'rev-parse', '--git-path', 'MERGE_HEAD')));
/** what is not committed in the person's folder: theirs, as localProject made it */
export const THEIRS = ['?? mine.txt', 'M DEV.md'];
export const changes = (dir: string) => git(dir, 'status', '--porcelain').split('\n').map((l) => l.trim()).filter(Boolean).sort();
export const ten = (o: Record<number, string> = {}) => Array.from({ length: 10 }, (_, i) => `${o[i + 1] ?? `line ${i + 1}`}\n`).join('');
/** a Manual work's conversation has answered for the first time */
export async function begun(key: string): Promise<void> {
  const sid = await until(async () => (await view(key)).session, 60_000, 'the conversation');
  await until(async () => { const x = await session(sid); return !x.running && x.turns.at(-1)?.result; }, 60_000, 'the first turn');
}
