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
}

export class FolderSnapshot {
  constructor(private readonly root: string, private readonly gitDir: string) {}

  /** the next record reads the whole folder (the first one, or the first of a store an older Kurultay made) */
  get reads(): 'all' | 'changes' {
    return existsSync(join(this.gitDir, 'HEAD')) && existsSync(join(this.gitDir, 'info', 'attributes')) ? 'changes' : 'all';
  }

  private async git(args: string[], opts: { maxBuffer?: number } = {}): Promise<string> {
    const once = () => run('git', ['--git-dir', this.gitDir, '--work-tree', this.root, ...GIT_OPTS, ...args], { cwd: this.root, maxBuffer: opts.maxBuffer ?? 256 * 1024 * 1024, windowsHide: true, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' } });
    // (no commit is made in the store: its index lock is never in use for minutes)
    const r = await pastLocks(() => once().then((x) => ({ ...x, code: 0, failed: undefined }), (failed: { stderr?: string }) => ({ code: 1, stdout: '', stderr: failed.stderr ?? '', failed })), () => [this.gitDir], { left: LEFT });
    if (r.failed) throw r.failed;
    return r.stdout;
  }

  // one record at a time in a store, whoever asks: git add of two at once would fight over its index (the end of a
  // turn, a look at its changes while it works, the next turn after a stopped one)
  private static readonly stores = new KeyedQueue();
  /** the commit the project was on when a record was made (`store\nrecord`): a turn may commit */
  private static readonly heads = new Map<string, string>();

  /**
   * Record the folder as it is now; returns the record's id (a git tree). `signal`: the caller waits no longer once it
   * aborts; git is not killed (it would leave its lock in the store) – the record comes to its end, the next one waits for it.
   */
  async take(signal?: AbortSignal): Promise<string> {
    return FolderSnapshot.stores.run(this.gitDir, async () => {
      const head = gitProcess(['rev-parse', '-q', '--verify', 'HEAD'], { cwd: this.root }).then((r) => String(r.stdout).trim(), () => '');
      const tree = await this.record(true);
      FolderSnapshot.heads.set(`${this.gitDir}\n${tree}`, await head);
      return tree;
    }, signal);
  }

  /** the folder as it is now, to be compared with a record: with the files that one knows, also those ignored since */
  private now(): Promise<string> {
    return FolderSnapshot.stores.run(this.gitDir, () => this.record(false));
  }

  /** the changes since a record, as a diff – a look while the work goes on (nothing is kept, no file is touched) */
  async preview(before: string): Promise<string> {
    const after = await this.now();
    if (after === before) return '';
    const args = ['diff', '--no-renames', '--submodule=short', before, after];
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
    // (the heads are written as the person's git is set up; the names come in the same order)
    const names = (await this.git([args[0]!, '--name-only', '-z', ...args.slice(1)])).split('\0');
    const loose = files(await this.git([args[0]!, '--ignore-cr-at-eol', ...args.slice(1)]));
    const turned = new Map([...all].map(([head, x], i) => ({ head, x, name: names[i]! })).filter(({ head, x }) => x.includes('\r\n') && x !== loose.get(head)).map(({ head, name }) => [head, name]));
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
    await this.seed().catch(() => undefined);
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
    const head = FolderSnapshot.heads.get(`${this.gitDir}\n${before}`);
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
    await new Promise<void>((resolve, reject) => {
      const p = spawn('git', ['--git-dir', this.gitDir, ...GIT_OPTS, 'fast-import', '--quiet', '--done'], { cwd: this.root, windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
      let err = '';
      p.stderr.on('data', (d: Buffer) => (err += d.toString()));
      p.on('error', reject);
      p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`git fast-import: ${err.trim().slice(0, 300) || code}`))));
      p.stdin.on('error', () => undefined);
      void (async () => {
        const write = (b: Buffer | string) => (p.stdin.write(b) ? Promise.resolve() : new Promise<void>((r) => p.stdin.once('drain', () => r())));
        await streamBlobs(paths, (rel) => {
          const st = lstatSync(join(this.root, rel));
          return !st.isFile() || st.size > 64 * 1024 * 1024 ? undefined : readFileSync(join(this.root, rel));
        }, write);
        p.stdin.end('done\n');
      })().catch(reject);
    });
  }

  /** what changed since the record `before`; writes the turn's checkpoint and diff when given paths */
  async since(before: string, out?: { checkpoint: string; diff: string; label: string }, maxAll = MAX_ALL): Promise<SnapshotDiff> {
    const after = await this.now();
    if (after === before) return { files: [], diff: '' };
    // (--raw: with the id of each file's old content, so all of them are asked for at once, whatever the names are)
    const parts = (await this.git(['diff', '--no-renames', '--raw', '--no-abbrev', '-z', before, after])).split('\0');
    const files: SnapshotDiff['files'] = [];
    const olds: string[] = [];
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const [, , old, , code] = parts[i]!.split(' ');
      files.push({ path: parts[i + 1]!, status: code![0] === 'A' ? 'added' : code![0] === 'D' ? 'deleted' : 'modified' });
      olds.push(code![0] === 'A' ? '' : old!);
    }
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
    for await (const old of gitContents(['--git-dir', this.gitDir, ...GIT_OPTS], this.root, olds, MAX_FILE)) {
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
    return { files, diff, ...(reencoded.length ? { reencoded } : {}) };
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
