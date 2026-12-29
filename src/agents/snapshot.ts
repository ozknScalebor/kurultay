/**
 * What a ready-made agent changed in a turn, found without asking the agent: before the turn the
 * project folder is recorded in a private git store (its own git dir in Kurultay's state folder –
 * never `.git` in the project, which may not even be a git repository), after it the folder is
 * compared with that record. The result is the turn's diff and a checkpoint Discard rewinds
 * (`rewindCheckpoint`): what every changed file was before, and a hash of what the agent left.
 * The project's .gitignore files apply, so build output and dependencies are left out.
 */
import { execFile, spawn } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { CheckpointRecorder } from './checkpoint.js';
import { blobId, GitMoves, standsNow, treeOf, type Entry, type Stand } from './git-moves.js';
import { unifiedDiff } from '../util/diff.js';
import { keepEncoding } from './encoding-guard.js';
import { KeyedQueue } from '../util/async.js';
import { decodeText } from '../util/encoding.js';
import { gitContents } from '../util/git-contents.js';
import { LEFT, pastLocks } from '../util/git-lock.js';
import { gitProcess } from '../util/git-process.js';

const run = promisify(execFile);

/** files larger than this are recorded as changed but their content is not kept for Discard */
const MAX_FILE = 4 * 1024 * 1024;
/** and once a turn's changed files have this much content together, the rest of them (one text cannot hold more than 512 MB) */
const MAX_ALL = 150 * 1024 * 1024;
/** this many new files at once (a first record, an install) go into one pack instead of a file each */
const BULK = 200;
/** the longest the reading of a record keeps the event loop to itself (ms) */
export const SLICE_MS = 12;
// core.untrackedCache: the folders that did not change are not read again for new files (each record looked
// through the whole folder: seconds in a big project on Windows)
const GIT_OPTS = ['-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', '-c', 'core.quotepath=off', '-c', 'core.longpaths=true', '-c', 'gc.auto=0', '-c', 'core.untrackedCache=true', ...(process.platform === 'win32' ? ['-c', 'core.fscache=true'] : [])];

/**
 * The files as they are on the disk, byte for byte: no rule of the project's .gitattributes changes what is recorded
 * (`* text=auto` kept a file with CRLF as LF: a changed line showed as the whole file, and Discard wrote LF back; a
 * filter such as Git LFS keeps a pointer in place of the file; `-diff` hid the lines of a text file while the turn
 * worked). The store's own attributes come before the project's.
 */
const AS_IT_IS = '* -text -filter -ident !working-tree-encoding !diff\n';

export interface SnapshotDiff {
  /** `unkept`: what was in it is not in the checkpoint (binary, too large, or too much in one turn) – Discard cannot put it back */
  files: Array<{ path: string; status: 'added' | 'modified' | 'deleted'; unkept?: true }>;
  /** unified diff of the text files */
  diff: string;
  /** Windows-1254 files an agent wrote back as UTF-8: put back in their encoding (and how many characters could not be known again) */
  reencoded?: Array<{ path: string; encoding: string; lost: number }>;
  /** what git itself brought into the folder – another branch, a pull –: not among the files, and how git calls it */
  brought?: { files: number; how: string };
}

/** what is another one in the second of two records: `old`, the id of its content in the first ('': it was not there) */
interface Change { path: string; status: 'added' | 'modified' | 'deleted'; old: string }
/** how many records are kept with where git stood then (a turn that was cut off is compared when the app opens again) */
const STANDS = 200;

export class FolderSnapshot {
  constructor(private readonly root: string, private readonly gitDir: string) {}

  /** the next record reads the whole folder (the first one, or the first of a store an older Kurultay made) */
  get reads(): 'all' | 'changes' {
    return existsSync(join(this.gitDir, 'HEAD')) && existsSync(join(this.gitDir, 'info', 'attributes')) ? 'changes' : 'all';
  }

  private async git(args: string[], opts: { maxBuffer?: number; env?: Record<string, string>; input?: string | Buffer } = {}): Promise<string> {
    const once = () => {
      const r = run('git', ['--git-dir', this.gitDir, '--work-tree', this.root, ...GIT_OPTS, ...args], { cwd: this.root, maxBuffer: opts.maxBuffer ?? 256 * 1024 * 1024, windowsHide: true, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', ...opts.env } });
      if (opts.input !== undefined) r.child.stdin?.on('error', () => undefined).end(opts.input);
      return r;
    };
    // (no commit is made in the store: its index lock is never in use for minutes)
    const r = await pastLocks(() => once().then((x) => ({ ...x, code: 0, failed: undefined }), (failed: { stderr?: string }) => ({ code: 1, stdout: '', stderr: failed.stderr ?? '', failed })), () => [this.gitDir], { left: LEFT });
    if (r.failed) throw r.failed;
    return r.stdout;
  }

  // one record at a time in a store, whoever asks: git add of two at once would fight over its index (the end of a
  // turn, a look at its changes while it works, the next turn after a stopped one)
  private static readonly stores = new KeyedQueue();
  /** where the project's git stood when a record was made (`store\nrecord`): a turn may commit, or go to another branch */
  private static readonly stands = new Map<string, Stand>();
  /** what the last record left out */
  private ignored = '';
  /** a name of its own for each index that is made beside the store's */
  private static made = 0;

  /**
   * Record the folder as it is now; returns the record's id (a git tree). `signal`: the caller waits no longer once it
   * aborts; git is not killed (it would leave its lock in the store) – the record comes to its end, the next one waits for it.
   */
  async take(signal?: AbortSignal): Promise<string> {
    return FolderSnapshot.stores.run(this.gitDir, async () => {
      const at = standsNow(this.root).catch(() => undefined);
      const tree = await this.record(true);
      this.keepStand(tree, (await at) ?? { head: '', log: '', size: 0 });
      return tree;
    }, signal);
  }

  private get standsFile(): string {
    return join(this.gitDir, 'info', 'stands.json');
  }

  private ignoredFile(tree: string): string {
    return join(this.gitDir, 'info', `ignored-${tree}`);
  }

  private keepStand(tree: string, stand: Stand): void {
    FolderSnapshot.stands.set(`${this.gitDir}\n${tree}`, stand);
    const all = Object.entries(readStands(this.standsFile)).filter(([t]) => t !== tree);
    try {
      writeFileSync(this.ignoredFile(tree), this.ignored);
      writeFileSync(this.standsFile, JSON.stringify(Object.fromEntries([...all.slice(1 - STANDS), [tree, stand]])));
      for (const [t] of all.slice(0, 1 - STANDS)) rmSync(this.ignoredFile(t), { force: true });
    } catch {
      /* known while the app runs */
    }
  }

  private standOf(tree: string): Stand | undefined {
    return FolderSnapshot.stands.get(`${this.gitDir}\n${tree}`) ?? readStands(this.standsFile)[tree];
  }

  /** the files of a record, by their path in the folder */
  private async entries(tree: string): Promise<Map<string, Entry>> {
    return treeOf(await this.git(['ls-tree', '-r', '-z', tree]));
  }

  /** a record with some of its files in another version */
  private async changed(tree: string, files: Iterable<[string, Entry | undefined]>): Promise<string> {
    const index = { GIT_INDEX_FILE: join(this.gitDir, `index.brought-${process.pid}-${FolderSnapshot.made++}`) };
    try {
      await this.git(['read-tree', tree], { env: index });
      // (what goes first: a folder may take the place of a file)
      const lines = [...files].sort(([, a], [, b]) => Number(!!a) - Number(!!b)).map(([p, e]) => `${e ? `${e.mode} ${e.id}` : `0 ${'0'.repeat(tree.length)}`}\t${p}\0`);
      await this.git(['update-index', '-z', '--replace', '--index-info'], { env: index, input: lines.join('') });
      return (await this.git(['write-tree'], { env: index })).trim();
    } finally {
      rmSync(index.GIT_INDEX_FILE, { force: true });
    }
  }

  /**
   * A record as it would be if the folder had held, before the turn, what git itself put there in it: the agent went to
   * another branch, or pulled. Those files are not its changes – counted as such, Discard wrote the old branch's files
   * into the new one. A file with something in it that was in no commit when git put another one in its place (a forced
   * checkout) stays as it was: Discard is the way to have it back.
   */
  private async brought(before: string, after: string): Promise<{ tree: string; files: number; how: string } | undefined> {
    const at = this.standOf(before);
    if (!at?.head) return undefined;
    const records = new Map<string, Promise<Map<string, Entry>>>();
    const entries = (tree: string) => records.get(tree) ?? records.set(tree, this.entries(tree)).get(tree)!;
    const git: GitMoves = new GitMoves(this.root, at, this.gitDir, async (when, files) => {
      const stood = await entries(when === 'then' ? before : after);
      return this.alike(files.map(([p, e]) => [stood.get(p), e]), git);
    });
    const moved = await git.brought();
    if (!moved.size) return undefined;
    const [was, is] = await Promise.all([entries(before), entries(after)]);
    const paths = [...moved.keys()];
    const files = [...moved.values()];
    // what was in the file when the turn began is in a commit
    const safe = (await this.alike(paths.map((p, i) => [was.get(p), files[i]!.was]), git)).map((x, i) => x || files[i]!.kept);
    const same = await this.alike(paths.map((p, i) => [is.get(p), files[i]!.now]), git);
    const odd = await git.filtered(paths.filter((_, i) => !safe[i] || !same[i]));
    const gone = git.reset ? await git.dropped() : new Set<string>();
    let index: ReturnType<GitMoves['index']> | undefined;
    const next = new Map<string, Entry | undefined>();
    const write: Array<{ path: string; e: Entry; like?: Entry }> = [];
    for (const [i, path] of paths.entries()) {
      const [now, e] = [is.get(path), files[i]!.now];
      // (it may have stood there all the time: no change of the turn; or what was in it is in no branch now)
      if (gone.has(path) || (git.reset && now?.id === was.get(path)?.id && now?.mode === was.get(path)?.mode)) continue;
      if (odd.has(path)) {
        // (what stands on the disk cannot be compared with what git keeps of it: git says whether it is the same)
        const x = (await (index ??= git.index())).get(path);
        if (!e) next.set(path, undefined);
        else if (x?.id === e.id && !x.edited) next.set(path, now);
      } else if (!safe[i]) continue;
      else if (same[i]) next.set(path, now);
      else if (!e) next.set(path, undefined);
      // (a submodule stays where it is until it is updated; a file the record leaves out is there and not in it)
      else if (e.mode !== '160000' && (now || lstatSync(join(this.root, path), { throwIfNoEntry: false })?.isDirectory() !== false)) {
        if (!now && (await (index ??= git.index())).get(path)?.off) next.set(path, undefined);
        else write.push({ path, e, like: now ?? was.get(path) });
      }
    }
    for (const [path, e] of await this.asOnDisk(write, git, before.length)) next.set(path, e);
    const other = [...next].filter(([p, e]) => was.get(p)?.id !== e?.id || was.get(p)?.mode !== e?.mode);
    if (!other.length) return undefined;
    const tree = await this.changed(before, other);
    FolderSnapshot.stands.set(`${this.gitDir}\n${tree}`, { ...at, head: git.head });
    return { tree, files: other.filter(([p, e]) => is.get(p)?.id === e?.id).length, how: git.how };
  }

  /** Whether each file of the folder (in the store) is as git has it (in the project's repository): also with the line ends git writes on this computer. */
  private async alike(pairs: Array<[Entry | undefined, Entry | undefined]>, git: GitMoves): Promise<boolean[]> {
    const kind = await kinds(pairs, git);
    const same = pairs.map(([a, b]) => (a && b ? a.id === b.id && kind(a) === kind(b) : !a && !b));
    const look = pairs.map((x, i) => [...x, i] as const).filter(([a, b, i]) => !same[i] && a && b && kind(a) === kind(b) && a.mode !== '160000');
    if (!look.length) return same;
    const mine = gitContents(['--git-dir', this.gitDir, ...GIT_OPTS], this.root, look.map(([a]) => a!.id), MAX_FILE);
    const theirs = git.contents(look.map(([, b]) => b!.id), MAX_FILE);
    try {
      for (const [, , i] of look) {
        const [a, b] = [(await mine.next()).value as Buffer | undefined, (await theirs.next()).value as Buffer | undefined];
        // (the same content has another id where the repository makes longer ones)
        same[i] = !!a && !!b && (a.equals(b) || (a.includes('\r\n') && lf(a.toString('latin1')) === lf(b.toString('latin1'))));
      }
    } finally {
      await Promise.all([mine.return(undefined), theirs.return(undefined)]);
    }
    return same;
  }

  /** Files of the project's repository, put into the store as they stand on this computer's disk: with the line ends (and the mode) of the one that is `like` it. One that is too large is left out. */
  private async asOnDisk(files: Array<{ path: string; e: Entry; like?: Entry }>, git: GitMoves, ids: number): Promise<Map<string, Entry>> {
    const out = new Map<string, Entry>();
    if (!files.length) return out;
    const kind = await kinds(files.map((f) => [f.e, f.like]), git);
    const contents = git.contents(files.map((f) => f.e.id), MAX_FILE);
    const likes = gitContents(['--git-dir', this.gitDir, ...GIT_OPTS], this.root, files.map((f) => (f.like?.mode.startsWith('100') ? f.like.id : '')), MAX_FILE);
    try {
      await this.pack(async (write) => {
        for (const { path, e, like } of files) {
          let content = (await contents.next()).value as Buffer | undefined;
          const was = (await likes.next()).value as Buffer | null | undefined;
          if (!content) continue;
          if (was?.includes('\r\n') && e.mode !== '120000' && !content.includes(0) && !content.includes('\r\n') && ends(was.toString('latin1')) === 'CRLF') content = Buffer.from(content.toString('latin1').replaceAll('\n', '\r\n'), 'latin1');
          out.set(path, { mode: like && kind(like) === kind(e) ? like.mode : e.mode, id: blobId(content, ids) });
          await write(`blob\ndata ${content.length}\n`);
          await write(content);
          await write('\n');
        }
      });
    } finally {
      await Promise.all([contents.return(undefined), likes.return(undefined)]);
    }
    return out;
  }

  /** the folder as it is now, to be compared with a record: with the files that one knows, also those ignored since */
  private now(): Promise<string> {
    return FolderSnapshot.stores.run(this.gitDir, () => this.record(false));
  }

  /** what is another one in the second of two records */
  private async changes(before: string, after: string): Promise<Change[]> {
    // (--raw: with the id of each file's old content, so all of them are asked for at once, whatever the names are)
    const parts = before === after ? [] : (await this.git(['diff', '--no-renames', '--raw', '--no-abbrev', '-z', before, after])).split('\0');
    const out: Change[] = [];
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const [, , old, , code] = parts[i]!.split(' ');
      out.push({ path: parts[i + 1]!, status: code![0] === 'A' ? 'added' : code![0] === 'D' ? 'deleted' : 'modified', old: code![0] === 'A' ? '' : old! });
    }
    return out;
  }

  /** the folder as it is now, compared with a record: without what git itself brought, and what is only no longer ignored */
  private async compared(record: string): Promise<{ before: string; after: string; changes: Change[]; brought?: SnapshotDiff['brought'] }> {
    const after = await this.now();
    if (after === record) return { before: record, after, changes: [] };
    const git = await this.brought(record, after).catch(() => undefined);
    const before = git?.tree ?? record;
    const all = await this.changes(before, after);
    const persons = this.ignoredAt(record);
    const hidden = new Set(all.filter((c) => c.status === 'added' && persons(c.path)));
    return { before, after: hidden.size ? await this.changed(after, [...hidden].map((c) => [c.path, undefined])) : after, changes: all.filter((c) => !hidden.has(c)), ...(git?.files ? { brought: { files: git.files, how: git.how } } : {}) };
  }

  /**
   * Whether a file was there, ignored, when a record was made. Another branch, or an edit of .gitignore, that takes a
   * rule away makes the person's .env and node_modules new files – they were there all along, and Discard deleted them.
   */
  private ignoredAt(record: string): (path: string) => boolean {
    let list: string[] = [];
    try {
      list = readFileSync(this.ignoredFile(record), 'utf8').split('\0');
    } catch {
      /* a record of an older Kurultay */
    }
    // (a folder that has only ignored files in it is named before them: it is not ignored itself)
    const there = new Set(list.filter((p, i) => !p.endsWith('/') || !list[i + 1]?.startsWith(p)));
    return (path) => there.has(path) || path.split('/').some((_, i, parts) => there.has(`${parts.slice(0, i + 1).join('/')}/`));
  }

  /** the changes since a record, as a diff – a look while the work goes on (nothing is kept, no file is touched) */
  async preview(record: string): Promise<string> {
    const { before, after, changes } = await this.compared(record);
    if (!changes.length) return '';
    // (written as the window reads it, whatever the person's own git settings say)
    const args = ['diff', '--no-renames', '--submodule=short', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', before, after];
    const plain = await this.git(args);
    if (!plain.includes('\r\n')) return plain;
    // files with lines that only end in another way: without those where git makes the ends the same (as in `since`)
    const files = (diff: string) => {
      const of = new Map<string, string>();
      // (a file a link took the place of has two parts with the same head)
      for (const x of diff.split(/(?<=\n)(?=diff --git )/).filter(Boolean)) of.set(x.slice(0, x.indexOf('\n')), (of.get(x.slice(0, x.indexOf('\n'))) ?? '') + x);
      return of;
    };
    const all = files(plain);
    const loose = files(await this.git([args[0]!, '--ignore-cr-at-eol', ...args.slice(1)]));
    // (the heads are written as the person's git is set up; the names come in the same order)
    const turned = new Map([...all].map(([head, x], i) => ({ head, x, name: changes[i]!.path })).filter(({ head, x }) => x.includes('\r\n') && x !== loose.get(head)).map(({ head, name }) => [head, name]));
    const even = await this.evened([...turned.values()], before);
    return [...all].map(([head, x]) => (even.has(turned.get(head) ?? '') ? loose.get(head) ?? '' : x)).join('');
  }

  private async record(anew: boolean): Promise<string> {
    const first = !existsSync(join(this.gitDir, 'HEAD'));
    if (first) {
      mkdirSync(this.gitDir, { recursive: true });
      await this.git(['init', '-q']);
    }
    // the store's own exclude file: never the agent's or Kurultay's state, wherever it lives
    mkdirSync(join(this.gitDir, 'info'), { recursive: true });
    writeFileSync(join(this.gitDir, 'info', 'exclude'), `${(await this.projectIgnores()).join('\n')}\n.git\n.kurultay/\n`);
    // (never between a record and its comparison: what an older Kurultay recorded is compared the way it was recorded)
    if (first || anew) this.asItIs();
    if (anew) await this.forget().catch(() => undefined);
    // (both only look, at the same time: each goes through the whole folder)
    const left = anew ? this.git(['ls-files', '-z', '-o', '-i', '--exclude-standard', '--directory']).catch(() => '') : '';
    await this.seed().catch(() => undefined);
    if (anew) this.ignored = await left;
    await this.git(['add', '-A', '--ignore-errors', '.']).catch(async () => this.git(['add', '-A', '.']));
    return (await this.git(['write-tree'])).trim();
  }

  /**
   * Those of the files whose line ends the project's git makes the same when it stores them (.gitattributes, or
   * core.autocrlf): written with other ones – an agent's tool writes LF, git checked out CRLF –, their lines are the same.
   * A file git has with CRLF – now, or when the turn began (`before`: its record) – stays as it is where git itself is
   * to find out what is a text ("auto").
   */
  private async evened(paths: string[], before: string): Promise<Set<string>> {
    const even = new Set<string>();
    if (!paths.length) return even;
    const ask = async (args: string[], input?: string) => String((await gitProcess(args, { cwd: this.root, ...(input ? { input } : {}) })).stdout);
    const own = /^(true|input|yes|on|1)/i.test(await ask(['config', 'core.autocrlf']));
    // (`crlf` is what `text` was called before)
    const said = (await ask(['check-attr', '-z', '--stdin', 'text', 'eol', 'crlf'], `${paths.join('\0')}\0`)).split('\0');
    const auto: string[] = [];
    for (let i = 0; i + 8 < said.length; i += 9) {
      const [path, text, eol, crlf] = [said[i]!, said[i + 2]!, said[i + 5]!, said[i + 8]!];
      const t = text !== 'unspecified' ? text : crlf === 'input' ? 'set' : crlf;
      if (t === 'set' || (t === 'unspecified' && eol !== 'unspecified')) even.add(path);
      else if (t === 'auto' || (t === 'unspecified' && own)) auto.push(path);
    }
    for (const path of auto) even.add(path);
    const head = this.standOf(before)?.head;
    let i = 0;
    for await (const had of gitContents([], this.root, ['', ...(head ? [head] : [])].flatMap((at) => auto.map((p) => `${at}:./${p}`)), MAX_FILE)) {
      const path = auto[i++ % auto.length]!;
      if (had?.includes('\r\n')) even.delete(path);
    }
    return even;
  }

  /** A store of an older Kurultay, which followed the project's .gitattributes, reads every file anew – once. */
  private asItIs(): void {
    const file = join(this.gitDir, 'info', 'attributes');
    if (existsSync(file) && readFileSync(file, 'utf8') === AS_IT_IS) return;
    rmSync(join(this.gitDir, 'index'), { force: true });
    writeFileSync(file, AS_IT_IS);
    // (what Git LFS had put aside there for its pointers: nothing reads it any more)
    void rm(join(this.gitDir, 'lfs'), { recursive: true, force: true }).catch(() => undefined);
  }

  /**
   * What the project's repository ignores by rules that are not in this folder, which git does not look for here: its
   * own exclude file, and – when the folder is one inside a repository – the .gitignore files above it. (The build
   * folder of such a project was recorded: a turn in which it was deleted compared each of its files.)
   */
  private async projectIgnores(): Promise<string[]> {
    if (existsSync(join(this.root, '.git'))) {
      try {
        return [readFileSync(join(this.root, '.git', 'info', 'exclude'), 'utf8').trimEnd()];
      } catch {
        return [];
      }
    }
    let up = dirname(resolve(this.root));
    while (!existsSync(join(up, '.git'))) {
      if (dirname(up) === up) return [];
      up = dirname(up);
    }
    try {
      // git itself says what of the folder is ignored there: the rules above it do not hold here as they are written
      const r = await run('git', ['-c', 'core.quotepath=off', '-c', 'core.longpaths=true', 'ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory'], { cwd: this.root, maxBuffer: 256 * 1024 * 1024, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' } });
      // (the whole folder is ignored there: it is worked in all the same)
      return r.stdout.split('\0').filter((p) => p && p !== './' && !p.includes('\n')).map((p) => `/${p.replace(/[\\*?[\]]/g, '\\$&').replace(/ $/, '\\ ')}`);
    } catch {
      return [];
    }
  }

  /** Files recorded before the project ignored them: git goes on with what it knows, so they are taken off the record. */
  private async forget(): Promise<void> {
    const known = await this.git(['ls-files', '-z', '--cached', '--ignored', '--exclude-standard']);
    if (!known) return;
    await new Promise<void>((done, reject) => {
      const p = spawn('git', ['--git-dir', this.gitDir, '--work-tree', this.root, ...GIT_OPTS, 'update-index', '-z', '--force-remove', '--stdin'], { cwd: this.root, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
      p.on('error', reject);
      p.on('close', () => done());
      p.stdin.on('error', () => undefined);
      p.stdin.end(known);
    });
  }

  /**
   * Many files the record does not have yet (the first record of a big folder, an install of
   * dependencies): their contents go into the store as ONE pack (git fast-import) before git add
   * runs – git add then finds them there and writes nothing more. Thousands of small object files
   * took a minute on Windows (each new file is scanned); one pack takes seconds. git add still
   * reads every file, so the record is what it always was; this only fills the store ahead of it.
   */
  private async seed(): Promise<void> {
    const raw = await this.git(['ls-files', '-z', '--others', '--exclude-standard']);
    const paths = raw.split('\0').filter((p) => p && !p.endsWith('/'));
    if (paths.length < BULK) return;
    await this.pack((write) => streamBlobs(paths, (rel) => {
      const st = lstatSync(join(this.root, rel));
      return !st.isFile() || st.size > 64 * 1024 * 1024 ? undefined : readFileSync(join(this.root, rel));
    }, write));
  }

  /** contents put into the store by ONE git process, whatever their number (`fill` writes them as git fast-import reads them) */
  private async pack(fill: (write: (b: Buffer | string) => Promise<void>) => Promise<void>): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const p = spawn('git', ['--git-dir', this.gitDir, ...GIT_OPTS, 'fast-import', '--quiet', '--done'], { cwd: this.root, windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
      let err = '';
      p.stderr.on('data', (d: Buffer) => (err += d.toString()));
      p.on('error', reject);
      p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`git fast-import: ${err.trim().slice(0, 300) || code}`))));
      p.stdin.on('error', () => undefined);
      void (async () => {
        await fill((b) => (p.stdin.write(b) ? Promise.resolve() : new Promise<void>((r) => p.stdin.once('drain', () => r()))));
        p.stdin.end('done\n');
      })().catch(reject);
    });
  }

  /** what changed since the record `before`; writes the turn's checkpoint and diff when given paths */
  async since(record: string, out?: { checkpoint: string; diff: string; label: string }, maxAll = MAX_ALL): Promise<SnapshotDiff> {
    const { before, changes, brought: git } = await this.compared(record);
    const brought = git ? { brought: git } : {};
    if (!changes.length) return { files: [], diff: '', ...brought };
    const files: SnapshotDiff['files'] = changes.map(({ path, status }) => ({ path, status }));
    const rec = new CheckpointRecorder(this.root);
    const chunks: string[] = [];
    // files whose line ends were turned over, or are of both kinds: how their lines are compared is known at the end
    const turned = new Map<number, { path: string; old: string; now: string }>();
    const reencoded: NonNullable<SnapshotDiff['reencoded']> = [];
    let slice = performance.now();
    const breathe = async () => {
      if (performance.now() - slice <= SLICE_MS) return;
      await new Promise<void>((r) => setImmediate(r));
      slice = performance.now();
    };
    let all = 0;
    let i = 0;
    for await (const old of gitContents(['--git-dir', this.gitDir, ...GIT_OPTS], this.root, changes.map((c) => c.old), MAX_FILE)) {
      const f = files[i++]!;
      await breathe();
      const abs = join(this.root, f.path);
      if (f.status === 'modified' && old) {
        try {
          const k = existsSync(abs) ? keepEncoding(old, readFileSync(abs)) : undefined;
          if (k) {
            writeFileSync(abs, k.buf);
            reencoded.push({ path: f.path, encoding: k.encoding, lost: k.lost });
          }
        } catch {
          /* left as the agent wrote it */
        }
      }
      const now = f.status === 'deleted' ? null : readBytes(abs);
      // binary or too large: listed, not kept
      if (old === undefined || now === undefined || (old && old.includes(0)) || (all += (old?.length ?? 0) + (now?.length ?? 0)) > maxAll) {
        f.unkept = true;
        continue;
      }
      // the bytes go to the checkpoint (a Windows-1254 file comes back as it was); the diff shows the text
      rec.record(f.path, old, now);
      const [was, is] = [old ? decodeText(old).text : undefined, now ? decodeText(now).text : undefined];
      if (was !== undefined && is !== undefined && (ends(was) !== ends(is) || ends(was) === 'both')) turned.set(chunks.push('') - 1, { path: f.path, old: was, now: is });
      else chunks.push(unifiedDiff(f.path, was, is));
    }
    const even = await this.evened([...turned.values()].map((t) => t.path), before);
    for (const [n, t] of turned) {
      await breathe();
      chunks[n] = even.has(t.path) ? unifiedDiff(t.path, lf(t.old), lf(t.now)) : unifiedDiff(t.path, t.old, t.now);
    }
    const diff = chunks.filter(Boolean).join('');
    if (out) {
      // (the checkpoint last: with it the comparison is whole – cut off before, it is made anew)
      writeFileSync(out.diff, diff);
      rec.save(out.checkpoint, out.label);
    }
    return { files, diff, ...(reencoded.length ? { reencoded } : {}), ...brought };
  }

  /** a file's bytes in a record */
  async raw(tree: string, path: string): Promise<Buffer | undefined> {
    try {
      const r = await run('git', ['--git-dir', this.gitDir, ...GIT_OPTS, 'cat-file', 'blob', `${tree}:${path}`], { cwd: this.root, maxBuffer: MAX_FILE * 2, windowsHide: true, encoding: 'buffer' });
      return r.stdout.length > MAX_FILE ? undefined : r.stdout;
    } catch {
      return undefined;
    }
  }
}

function readStands(file: string): Record<string, Stand> {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Record<string, Stand>;
  } catch {
    return {};
  }
}

/** The kind of a file: whether it can be run counts only where the project's git looks at that (not on Windows). */
async function kinds(pairs: Array<[Entry | undefined, Entry | undefined]>, git: GitMoves): Promise<(e: Entry) => string> {
  const any = pairs.some(([a, b]) => a && b && a.mode !== b.mode && [a, b].every((e) => e.mode.startsWith('100'))) && (await git.anyMode());
  return (e) => (any ? e.mode.slice(0, 3) : e.mode);
}

const lf = (text: string) => text.replaceAll('\r\n', '\n');
/** the line ends of a text */
const ends = (text: string): 'LF' | 'CRLF' | 'both' => (!text.includes('\r\n') ? 'LF' : /(^|[^\r])\n/.test(text) ? 'both' : 'CRLF');

/** a file as it is now (null: it is gone – also in this very moment; undefined: binary, too large or not readable) */
function readBytes(abs: string): Buffer | null | undefined {
  try {
    const b = readFileSync(abs);
    return b.length > MAX_FILE || b.includes(0) ? undefined : b;
  } catch (e) {
    return ['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '') ? null : undefined;
  }
}

/**
 * The files as git fast-import blobs. A first record reads thousands of files: the reading gives way
 * to the rest of the app's core (the work log, the screen's requests) every `sliceMs` – not only
 * when the pipe happens to be full, which a fast reader may not wait for at all. A file that cannot
 * be read (gone, a folder, too big: undefined) is left out.
 */
export async function streamBlobs(paths: string[], read: (rel: string) => Buffer | undefined, write: (b: Buffer | string) => Promise<void>, sliceMs = SLICE_MS): Promise<void> {
  let slice = performance.now();
  for (const rel of paths) {
    if (performance.now() - slice > sliceMs) {
      await new Promise<void>((r) => setImmediate(r));
      slice = performance.now();
    }
    let data: Buffer | undefined;
    try {
      data = read(rel);
    } catch {
      continue;
    }
    if (!data) continue;
    await write(`blob\ndata ${data.length}\n`);
    await write(data);
    await write('\n');
  }
}
