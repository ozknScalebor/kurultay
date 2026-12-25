/**
 * Commit, Push and Create merge request are one flow: the same button gives the same answer wherever the work is done.
 * A scenario of it runs in all four places – a session of a project, a Jira issue In project, in a work tree of the
 * person's folder and in a clone – with the same words asserted. What differs is said in the scenario.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { it as test } from 'node:test';
import type { WorkFlow } from '../../src/desktop/work-flow.js';
import { tmpProject } from '../helpers.js';
import { bare, ctl, fake, git, home, idle, issue, lines, localProject, repoUrl, session, svc, until, view, type PanelAnswer, type PanelStatus } from '../jira-modes-kit.js';
import { conversationOf, fromServer, say, turnsDone, write } from '../jira/jira-scenario-kit.js';

/** somebody else's commit on a branch of the server (made from `from` when it is not there) */
export function othersCommit(branch: string, from = branch, file = 'OTHER.md', content = 'other\n'): void {
  const dir = tmpProject({}, { prefix: 'k-other-' });
  git(dir, 'clone', '-q', '-b', from, repoUrl(), '.');
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), content);
  git(dir, 'add', '.');
  git(dir, '-c', 'user.name=o', '-c', 'user.email=o@o', 'commit', '-qm', 'other work');
  git(dir, 'push', '-q', 'origin', `HEAD:refs/heads/${branch}`);
}

export type Place = 'project session' | 'In project' | 'work tree' | 'git clone';
export const PLACES: Place[] = ['project session', 'In project', 'work tree', 'git clone'];
export interface Work {
  place: Place;
  jira: boolean;
  /** Kurultay's own work tree: the person's folder is not touched */
  own: boolean;
  root: string;
  /** its conversation */
  session: string;
  /** the branch the work started from */
  home: string;
  key?: string;
  /** a number of its own, for the names of a scenario */
  n: number;
  status(): Promise<PanelStatus>;
  call(method: string, p?: Record<string, unknown>): Promise<PanelAnswer>;
  /** a file written and committed in the Git panel */
  commit(file: string, message: string, pick?: Record<string, unknown>): Promise<PanelAnswer>;
}

export const tip = (ref: string, cwd = bare) => git(cwd, 'rev-parse', ref);
let n = 700;
let base: string | undefined;
/**
 * A work in one of the places, on a target branch of its own: the agent wrote src/one.js, nothing is committed.
 * `ready`: the person's folder made ready before it starts (none for a clone).
 */
export async function begin(place: Place, ready?: (dir: string, home: string) => void): Promise<Work> {
  const no = n++;
  const key = `ABC-${no}`;
  // (a project session is on a branch others share: dev)
  base ??= tip('dev');
  const home = place === 'project session' ? 'dev' : `dev-${key.slice(4)}`;
  git(bare, 'branch', '-f', home, base);
  const user = place === 'project session' ? 'Write one' : `${key}: Work of ${key}`;
  ctl.script = (u, step) => (u.includes(user) ? [write('src/one.js', 'export const ONE = 1;\n')][step] ?? say('Written.') : undefined);
  let root: string;
  let session: string;
  const mine = place === 'git clone' ? '' : localProject(bare);
  if (mine) {
    git(mine, 'checkout', '-q', '--', '.');
    git(mine, 'clean', '-fdq');
    git(mine, 'fetch', '-q');
    git(mine, 'checkout', '-q', '-B', home, `origin/${home}`);
    // (the server's default branch, as the clone knows it: one others share, whatever its name is)
    git(mine, 'remote', 'set-head', 'origin', home);
    ready?.(mine, home);
  }
  if (place === 'project session') {
    root = mine;
    await svc.call('projects.add', { path: root });
    session = ((await svc.call('sessions.start', { project: root, text: 'Write one' })) as { id: string }).id;
  } else {
    fake.issues.push(issue(key, `Work of ${key}`, 'Write src/one.js.'));
    const source = place === 'git clone' ? fromServer(repoUrl(), home) : { kind: 'local', dir: mine, ...(place === 'In project' ? { inPlace: true } : {}) };
    await svc.call('jira.run', { key, source, mode: 'manual' });
    session = await conversationOf(key);
    root = '';
  }
  root = (await turnsDone(session, 1)).project;
  git(root, 'config', 'user.name', 'Dev');
  // (an address of its own: the same change committed in two scenarios within one second would be one commit – with the
  // one of the scenario before it on the server already)
  git(root, 'config', 'user.email', `dev-${no}@example.com`);
  return workOf({ place, root, session, home, n: no, ...(place === 'project session' ? {} : { key }) });
}

/** a work with its panel: the calls the window makes beside its conversation */
function workOf(at: Pick<Work, 'place' | 'root' | 'session' | 'home' | 'n' | 'key'>): Work {
  const who = { project: at.root, session: at.session, ...(at.key ? { issue: at.key } : {}) };
  const call = (method: string, p: Record<string, unknown> = {}) => svc.call(method, { ...who, ...p }) as Promise<PanelAnswer>;
  return {
    ...at, jira: !!at.key, own: at.place === 'work tree' || at.place === 'git clone',
    status: async () => {
      const st = (await svc.call('git.status', who)) as PanelStatus | { repo: false; why: string };
      if (!st.repo) throw new Error(`no git here: ${st.why}`);
      return st;
    },
    call,
    commit: async (file, message, pick = {}) => {
      if (file !== 'src/one.js') writeFileSync(join(at.root, file), `// ${message}\n`);
      await svc.call('git.stage', { ...who, paths: [file] });
      return call('git.commit', { message, ...pick });
    },
  };
}

/** another session of the same project: a new work, in the same folder */
export async function another(w: Work): Promise<Work> {
  const { id } = (await svc.call('sessions.start', { project: w.root, text: 'Write one' })) as { id: string };
  await turnsDone(id, 1);
  return workOf({ ...w, session: id });
}

/** Run again on an issue whose work is over – closed, merged, cleaned – as the window has it: a new work, with the person (Manual) */
export async function runAgain(w: Work, source?: Record<string, unknown>): Promise<Work> {
  const at = source ?? (await sourceOf(w));
  await svc.call('jira.run', { key: w.key, source: at, mode: 'manual' });
  const session = await until(async () => ((await state(w.key!)) === 'yours' ? (await view(w.key!)).session : undefined), 60_000, `${w.key} run again`).catch(async (e) => {
    throw new Error(`${(e as Error).message}: ${await state(w.key!)} ${await log(w.key!)}`);
  });
  const { project: root } = (await svc.call('sessions.get', { id: session })) as { project: string };
  git(root, 'config', 'user.name', 'Dev');
  git(root, 'config', 'user.email', `dev-${w.n}@example.com`);
  return workOf({ place: w.place, root, session, home: w.home, n: w.n, key: w.key });
}

export const state = async (key: string) => (await view(key)).row.state;
export const log = async (key: string) => lines((await view(key)).log).join('\n');
export const sourceOf = async (w: Work) => ((await view(w.key!)) as unknown as { source: Record<string, unknown> }).source;
/** a Jira work stopped */
export async function stop(w: Work): Promise<void> {
  await svc.call('jira.stop', { key: w.key });
  await until(async () => (!['yours', 'running'].includes(await state(w.key!)) ? true : undefined), 30_000, `${w.key} stopped`);
}
/** a stopped work's state as v0.5.36 and before left it: they did not keep where it began (`start`: kept, but this commit) */
export function asEarlier(w: Work, start?: string): void {
  const file = join(home, 'jira-state.json');
  const all = JSON.parse(readFileSync(file, 'utf8')) as { issues: Record<string, { workStart?: string }> };
  if (!all.issues[w.key!]!.workStart) throw new Error(`${w.key}: nothing to forget`);
  // (undefined is left out of the file)
  all.issues[w.key!]!.workStart = start;
  writeFileSync(file, JSON.stringify(all));
}
/** a Jira work stopped, and Run again as the window has it: with the person again */
export async function stopAndRun(w: Work, between?: () => unknown): Promise<void> {
  const source = await sourceOf(w);
  await stop(w);
  await between?.();
  await svc.call('jira.run', { key: w.key, source, mode: 'manual' });
  await until(async () => ((await state(w.key!)) === 'yours' && !(await session(w.session)).running ? true : undefined), 60_000, 'taken up again').catch(async (e) => {
    throw new Error(`${(e as Error).message}: ${await state(w.key!)} ${await log(w.key!)}`);
  });
}

/** a Jira work stopped and handed to Auto, which adds src/auto.js (`held`: the agent waits for it) – taken up; what it returns waits for the merge request */
export async function toAuto(w: Work, held?: Promise<void>): Promise<() => Promise<void>> {
  const source = await sourceOf(w);
  await stop(w);
  ctl.script = (user, step) => (user.includes(w.key!) ? [{ ...write('src/auto.js', 'export const AUTO = 1;\n'), ...(held ? { after: held } : {}) }][step] ?? say('Written.') : undefined);
  await svc.call('jira.run', { key: w.key, source, mode: 'auto' });
  await until(async () => ((await state(w.key!)) === 'running' ? true : undefined), 60_000, 'Auto works');
  return async () => {
    await until(async () => (['mr', 'failed'].includes(await state(w.key!)) ? true : undefined), 120_000, 'Auto done');
    if ((await state(w.key!)) !== 'mr') throw new Error(await log(w.key!));
  };
}

export const onServer = (b: string) => git(bare, 'branch', '--list', b).length > 0;
export const subjects = (range: string, cwd = bare) => git(cwd, 'log', '--format=%s', range).split('\n').filter(Boolean);
export const mrOf = (branch: string) => fake.mrs.find((m) => m.source_branch === branch);
export const iidOf = (branch: string) => fake.mrs.findIndex((m) => m.source_branch === branch) + 1;
/** the buttons as the panel shows them: on or off, and the reason under them */
export const buttons = (f: WorkFlow) => ({ push: [f.push.on, f.push.text], create: [f.create?.on, f.create?.text], note: f.note });
/** the commits' names: a Jira work's get the issue in the text, not in the header */
export const branch = (w: Work, words: string) => (w.jira ? `kurultay/${w.key}` : `feature/${words}`);

/**
 * The scenarios of a suite spread over `files` test files: every so-many-th one, from `part` on – each stands on its
 * own. (A file has two minutes, on Windows five: git is slow there.) `everywhere`: a scenario in each of the four places.
 */
export function spread(part: number, files: number) {
  let n = 0;
  const it = (name: string, fn: () => Promise<void>): void => {
    if (n++ % files !== part) return;
    test(name, async () => {
      try {
        await fn();
      } catch (e) {
        // (Auto works on one issue at a time: what this scenario left at work is not the next one's trouble)
        await svc.call('jira.stop');
        await idle();
        throw e;
      }
    });
  };
  const everywhere = (name: string, fn: (w: Work) => Promise<void>): void => {
    for (const place of PLACES) it(`${place}: ${name}`, async () => fn(await begin(place)));
  };
  return { it, everywhere };
}
