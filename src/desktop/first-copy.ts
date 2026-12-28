import { existsSync, mkdirSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { kurultayHome, type GitLabConfig } from '../config.js';
import { GitRepo, longPaths } from '../integrations/gitlab.js';
import { sleep } from '../util/async.js';
import { removeSoon } from '../util/remove.js';
import { git } from './git-fresh.js';
import { remotesOf } from './same-repo.js';

/**
 * The first copy of a repository, made from the person's own folder of it: a project of some GB is on the computer
 * already, and the server would send all of it once more. Only git's store is copied (on the same drive as links: in a
 * moment, and with no room taken), and only read there: their branch, their files and their git settings stay as they
 * are. What the copy knows of the server is what the folder knew when it fetched last; a fetch brings the rest.
 */

/** a folder the repository can be copied from */
interface Source {
  /** its git folder (of a work tree: the repository's) */
  store: string;
  /** the server's branches as it saw them last */
  branches: Array<{ name: string; sha: string }>;
  /** the server's default branch, when it knows it */
  usual?: string;
  /** its tags: one that names a tag also has the commit it stands for */
  tags: Array<{ name: string; sha: string; of?: string }>;
}

/**
 * Can it be copied from? Not when it does not have everything: a clone with a part of the history (shallow), one that
 * gets its files from the server when they are asked for (partial), one that borrows them from another folder.
 */
async function sourceIn(folder: string, same: (address: string) => boolean, signal?: AbortSignal): Promise<Source | undefined> {
  const ask = (...args: string[]) => git(folder, args, process.env, 60_000, signal);
  const remote = (await remotesOf(folder, signal)).find((r) => same(r.url))?.name;
  if (!remote) return undefined;
  const at = await ask('rev-parse', '--is-shallow-repository', '--git-common-dir');
  const [shallow, dir] = at.stdout.split('\n').map((l) => l.trim());
  if (at.code || shallow !== 'false' || !dir) return undefined;
  const store = resolve(folder, dir);
  if (existsSync(join(store, 'objects', 'info', 'alternates'))) return undefined;
  if ((await ask('config', '--get-regexp', '^(extensions\\.partialclone|remote\\..*\\.(promisor|partialclonefilter))$')).stdout.trim()) return undefined;
  const refs = await ask('for-each-ref', '--format=%(objectname) %(refname) %(symref)', `refs/remotes/${remote}`);
  const under = `refs/remotes/${remote}/`;
  const branches: Source['branches'] = [];
  let usual: string | undefined;
  for (const line of refs.stdout.split('\n')) {
    const [sha, ref, to] = line.trim().split(' ');
    if (!sha || !ref?.startsWith(under)) continue;
    if (to) usual = to.startsWith(under) ? to.slice(under.length) : usual;
    else branches.push({ name: ref.slice(under.length), sha });
  }
  if (!branches.length) return undefined;
  const tags: Source['tags'] = [];
  for (const line of (await ask('show-ref', '--tags', '--dereference')).stdout.split('\n')) {
    const [sha, name] = line.trim().split(' ');
    if (!sha || !name) continue;
    if (name.endsWith('^{}')) tags.at(-1)!.of = sha;
    else tags.push({ name, sha });
  }
  return { store, branches, usual, tags };
}

/** Copy the store into `dir`, and make of it what a clone from the server is: its branches are the server's, none of the person's own. */
async function copyInto(dir: string, from: Source, url: string, signal?: AbortSignal): Promise<void> {
  const repo = new GitRepo(dir, {}, signal);
  mkdirSync(dir, { recursive: true });
  // (no files are checked out: every review has a folder of its own for them)
  await repo.git(['clone', '--quiet', '--no-checkout', '--no-tags', '--origin', 'origin', ...(longPaths().length ? ['--config', 'core.longpaths=true'] : []), from.store, '.'], { timeoutMs: 30 * 60_000 });
  const usual = from.branches.find((b) => b.name === from.usual) ?? from.branches[0]!;
  // on no branch: git gives a branch that is checked out to no other folder
  await repo.git(['update-ref', '--no-deref', 'HEAD', usual.sha]);
  // git took the person's branches for the server's: the server's take their place
  const refs: Source['tags'] = [...from.branches.map((b) => ({ name: `refs/remotes/origin/${b.name}`, sha: b.sha })), ...from.tags];
  const at = join(dir, '.git');
  if (existsSync(join(at, 'reftable'))) {
    // (one transaction each: a branch "a" and a branch "a/b" do not go together)
    const made = (await repo.git(['for-each-ref', '--format=%(refname)'])).stdout.split('\n').filter(Boolean);
    await repo.git(['update-ref', '--no-deref', '--stdin'], { input: made.map((r) => `delete ${r}\n`).join('') });
    await repo.git(['update-ref', '--stdin'], { input: refs.map((r) => `create ${r.name} ${r.sha}\n`).join('') });
  } else {
    // all in one file, as git's own clone writes them: a file for each cannot be made on Windows and macOS when two names
    // differ in their case only (on Windows also when one has a character in it that no file name can have). The tags, too:
    // a fetch would make the files of all that are missing here
    for (const f of ['refs', 'logs', 'packed-refs']) rmSync(join(at, f), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    mkdirSync(join(at, 'refs', 'heads'), { recursive: true });
    const sorted = refs.sort((a, b) => Buffer.compare(Buffer.from(a.name), Buffer.from(b.name)));
    writeFileSync(join(at, 'packed-refs'), `# pack-refs with: peeled fully-peeled sorted \n${sorted.map((r) => `${r.sha} ${r.name}\n${r.of ? `^${r.of}\n` : ''}`).join('')}`);
  }
  if (from.usual === usual.name) await repo.git(['symbolic-ref', 'refs/remotes/origin/HEAD', `refs/remotes/origin/${usual.name}`]);
  await repo.git(['config', '--unset-all', 'remote.origin.tagOpt'], { allowFail: true });
  await repo.git(['remote', 'set-url', 'origin', url]);
}

/**
 * The clone `dir` once more, from the server: the new one takes the place of the one that is there – which stays as it is when
 * the server does not give it.
 */
export async function copyAnew(dir: string, url: string, git: GitLabConfig, signal?: AbortSignal): Promise<void> {
  const [half, old] = [`${dir}~new`, `${dir}~old`];
  try {
    for (const d of [half, old]) await removeSoon(d, kurultayHome());
    await new GitRepo(half, git, signal).sync(url);
    await moved(dir, old, signal);
    await moved(half, dir);
  } finally {
    for (const d of [half, old]) await removeSoon(d, kurultayHome()).catch(() => undefined);
  }
}

/** a folder that was just written cannot be moved for a moment on Windows (an antivirus reads it) */
async function moved(from: string, to: string, signal?: AbortSignal): Promise<void> {
  if (existsSync(to)) rmdirSync(to);
  for (let more = 50; ; more--) {
    try {
      renameSync(from, to);
      return;
    } catch (e) {
      if (!more) throw e;
      await sleep(100, signal);
    }
  }
}

/**
 * Make the clone `dir` of the repository at `url` from one of the folders that is a clone of it (`same`: is this address
 * the repository's?). False: none can be copied from – then it comes from the server, as ever. It is there as a whole or
 * not at all. `copies`: it begins.
 */
export async function firstCopy(o: { dir: string; url: string; folders: string[]; same: (address: string) => boolean; copies?: () => void; signal?: AbortSignal }): Promise<boolean> {
  const { dir, signal } = o;
  // (a name no repository's clone has: cloneFolder)
  const half = `${dir}~new`;
  for (const folder of o.folders) {
    try {
      const from = await sourceIn(folder, o.same, signal);
      if (!from) continue;
      o.copies?.();
      // (what is left of one that was broken off with the app)
      await removeSoon(half, kurultayHome());
      await copyInto(half, from, o.url, signal);
      await moved(half, dir, signal);
      return true;
    } catch {
      // (a stop – or a folder that cannot be read, that git does not trust, that changed while it was copied)
      await removeSoon(half, kurultayHome()).catch(() => undefined);
      signal?.throwIfAborted();
    }
  }
  return false;
}
