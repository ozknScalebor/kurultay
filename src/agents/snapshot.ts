/**
 * What a ready-made agent changed in a turn, found without asking the agent: before the turn the
 * project folder is recorded in a private git store (its own git dir in Kurultay's state folder –
 * never `.git` in the project, which may not even be a git repository), after it the folder is
 * compared with that record. The result is the turn's diff and a checkpoint Discard rewinds
 * (`rewindCheckpoint`): what every changed file was before, and a hash of what the agent left.
 * The project's .gitignore files apply, so build output and dependencies are left out.
 */
import { execFile, spawn } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { CheckpointRecorder } from './checkpoint.js';
import { unifiedDiff } from '../util/diff.js';
import { keepEncoding } from './encoding-guard.js';
import { KeyedQueue } from '../util/async.js';
import { decodeText } from '../util/encoding.js';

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

export interface SnapshotDiff {
  files: Array<{ path: string; status: 'added' | 'modified' | 'deleted' }>;
  /** unified diff of the text files */
  diff: string;
  /** Windows-1254 files an agent wrote back as UTF-8: put back in their encoding (and how many characters could not be known again) */
  reencoded?: Array<{ path: string; encoding: string; lost: number }>;
}

export class FolderSnapshot {
  constructor(private readonly root: string, private readonly gitDir: string) {}

  private async git(args: string[], opts: { maxBuffer?: number } = {}): Promise<string> {
    const r = await run('git', ['--git-dir', this.gitDir, '--work-tree', this.root, ...GIT_OPTS, ...args], { cwd: this.root, maxBuffer: opts.maxBuffer ?? 256 * 1024 * 1024, windowsHide: true, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' } });
    return r.stdout;
  }

  // one record at a time in a store, whoever asks: git add of two at once would fight over its index (the end of a
  // turn, a look at its changes while it works, the next turn after a stopped one)
  private static readonly stores = new KeyedQueue();

  /**
   * Record the folder as it is now; returns the record's id (a git tree). `signal`: the caller waits no longer once it
   * aborts; git is not killed (it would leave its lock in the store) – the record comes to its end, the next one waits for it.
   */
  async take(signal?: AbortSignal): Promise<string> {
    return FolderSnapshot.stores.run(this.gitDir, () => this.record(true), signal);
  }

  /** the folder as it is now, to be compared with a record: with the files that one knows, also those ignored since */
  private now(): Promise<string> {
    return FolderSnapshot.stores.run(this.gitDir, () => this.record(false));
  }

  /** the changes since a record, as a diff – a look while the work goes on (nothing is kept, no file is touched) */
  async preview(before: string): Promise<string> {
    const after = await this.now();
    return after === before ? '' : this.git(['diff', '--no-renames', before, after]);
  }

  private async record(anew: boolean): Promise<string> {
    if (!existsSync(join(this.gitDir, 'HEAD'))) {
      mkdirSync(this.gitDir, { recursive: true });
      await this.git(['init', '-q']);
    }
    // the store's own exclude file: never the agent's or Kurultay's state, wherever it lives
    mkdirSync(join(this.gitDir, 'info'), { recursive: true });
    writeFileSync(join(this.gitDir, 'info', 'exclude'), `${(await this.projectIgnores()).join('\n')}\n.git\n.kurultay/\n`);
    if (anew) await this.forget().catch(() => undefined);
    await this.seed().catch(() => undefined);
    await this.git(['add', '-A', '--ignore-errors', '.']).catch(async () => this.git(['add', '-A', '.']));
    return (await this.git(['write-tree'])).trim();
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
    const reencoded: NonNullable<SnapshotDiff['reencoded']> = [];
    let slice = performance.now();
    let all = 0;
    let i = 0;
    for await (const old of this.contents(olds)) {
      const f = files[i++]!;
      if (performance.now() - slice > SLICE_MS) {
        await new Promise<void>((r) => setImmediate(r));
        slice = performance.now();
      }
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
      if (old === undefined || now === undefined || (old && old.includes(0))) continue;
      if ((all += (old?.length ?? 0) + (now?.length ?? 0)) > maxAll) continue;
      // the bytes go to the checkpoint (a Windows-1254 file comes back as it was); the diff shows the text
      rec.record(f.path, old, now);
      chunks.push(unifiedDiff(f.path, old ? decodeText(old).text : undefined, now ? decodeText(now).text : undefined));
    }
    const diff = chunks.filter(Boolean).join('');
    if (out) {
      rec.save(out.checkpoint, out.label);
      writeFileSync(out.diff, diff);
    }
    return { files, diff, ...(reencoded.length ? { reencoded } : {}) };
  }

  /**
   * The contents with these ids, in their order (null for no id; undefined: not in the store, or too large to keep), read
   * by ONE git process: a process for each took 40 ms on Windows, and a turn in which a folder of hundreds of files was
   * deleted did not end for half a minute – Stop seemed to do nothing.
   */
  private async *contents(ids: string[]): AsyncGenerator<Buffer | null | undefined> {
    const asked = ids.filter(Boolean);
    const p = asked.length ? spawn('git', ['--git-dir', this.gitDir, ...GIT_OPTS, 'cat-file', '--batch'], { cwd: this.root, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }) : undefined;
    // (git that cannot be started, or ends early: the answers that are missing are "not in the store")
    p?.on('error', () => p.stdout.destroy());
    p?.stdin.on('error', () => undefined);
    p?.stdin.end(asked.map((id) => `${id}\n`).join(''));
    const answers = p ? readBatch(p.stdout) : undefined;
    try {
      for (const id of ids) {
        if (!id) yield null;
        else {
          const r = await answers!.next().catch(() => ({ done: true, value: undefined }));
          yield r.done ? undefined : (r.value as Buffer | undefined);
        }
      }
    } finally {
      p?.kill();
    }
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

/**
 * What `git cat-file --batch` answers, one content after the other: "<id> blob <size>", the bytes, a new line – or one
 * line that says there is none ("<id> missing"). A content too large to keep is read over, not held.
 */
export async function* readBatch(out: AsyncIterable<Buffer>, max = MAX_FILE): AsyncGenerator<Buffer | undefined> {
  let head = Buffer.alloc(0);
  /** the content that is being read: its parts, how much is still to come (with the new line after it) */
  let body: { parts: Buffer[] | undefined; size: number; left: number } | undefined;
  for await (const chunk of out) {
    let rest = chunk;
    while (rest.length) {
      if (!body) {
        const nl = rest.indexOf(10);
        if (nl < 0) {
          head = Buffer.concat([head, rest]);
          break;
        }
        const line = Buffer.concat([head, rest.subarray(0, nl)]).toString('utf8');
        head = Buffer.alloc(0);
        rest = rest.subarray(nl + 1);
        const m = /^[0-9a-f]{40,64} (\w+) (\d+)$/.exec(line);
        if (!m) {
          yield undefined;
          continue;
        }
        const size = Number(m[2]);
        body = { parts: m[1] === 'blob' && size <= max ? [] : undefined, size, left: size + 1 };
      }
      const part = rest.subarray(0, body.left);
      rest = rest.subarray(part.length);
      body.left -= part.length;
      body.parts?.push(part);
      if (body.left) continue;
      const { parts, size } = body;
      body = undefined;
      yield parts && Buffer.concat(parts).subarray(0, size);
    }
  }
}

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
