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
import { join } from 'node:path';
import { promisify } from 'node:util';
import { CheckpointRecorder } from './checkpoint.js';
import { unifiedDiff } from '../util/diff.js';
import { keepEncoding } from './encoding-guard.js';
import { decodeText } from '../util/encoding.js';
import { LEFT, pastLocks } from '../util/git-lock.js';

const run = promisify(execFile);

/** files larger than this are recorded as changed but their content is not kept for Discard */
const MAX_FILE = 4 * 1024 * 1024;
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
    const once = () => run('git', ['--git-dir', this.gitDir, '--work-tree', this.root, ...GIT_OPTS, ...args], { cwd: this.root, maxBuffer: opts.maxBuffer ?? 256 * 1024 * 1024, windowsHide: true, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' } });
    // (no commit is made in the store: its index lock is never in use for minutes)
    const r = await pastLocks(() => once().then((x) => ({ ...x, code: 0, failed: undefined }), (failed: { stderr?: string }) => ({ code: 1, stdout: '', stderr: failed.stderr ?? '', failed })), () => [this.gitDir], { left: LEFT });
    if (r.failed) throw r.failed;
    return r.stdout;
  }

  /** record the folder as it is now; returns the record's id (a git tree) */
  // one record at a time: git add of two at once would fight over the store's index (the end of a
  // turn and a look at its changes while it works)
  private queue: Promise<unknown> = Promise.resolve();

  async take(): Promise<string> {
    const r = this.queue.then(() => this.record(), () => this.record());
    this.queue = r.catch(() => undefined);
    return r;
  }

  /** the changes since a record, as a diff – a look while the work goes on (nothing is kept, no file is touched) */
  async preview(before: string): Promise<string> {
    const after = await this.take();
    return after === before ? '' : this.git(['diff', '--no-renames', before, after]);
  }

  private async record(): Promise<string> {
    if (!existsSync(join(this.gitDir, 'HEAD'))) {
      mkdirSync(this.gitDir, { recursive: true });
      await this.git(['init', '-q']);
    }
    // the store's own exclude file: never the agent's or Kurultay's state, wherever it lives
    mkdirSync(join(this.gitDir, 'info'), { recursive: true });
    writeFileSync(join(this.gitDir, 'info', 'exclude'), '.git\n.kurultay/\n');
    await this.seed().catch(() => undefined);
    await this.git(['add', '-A', '--ignore-errors', '.']).catch(async () => this.git(['add', '-A', '.']));
    return (await this.git(['write-tree'])).trim();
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
  async since(before: string, out?: { checkpoint: string; diff: string; label: string }): Promise<SnapshotDiff> {
    const after = await this.take();
    if (after === before) return { files: [], diff: '' };
    const raw = await this.git(['diff', '--no-renames', '--name-status', '-z', before, after]);
    const parts = raw.split('\0').filter(Boolean);
    const files: SnapshotDiff['files'] = [];
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const code = parts[i][0];
      files.push({ path: parts[i + 1], status: code === 'A' ? 'added' : code === 'D' ? 'deleted' : 'modified' });
    }
    const rec = new CheckpointRecorder(this.root);
    const chunks: string[] = [];
    const reencoded: NonNullable<SnapshotDiff['reencoded']> = [];
    for (const f of files) {
      if (f.status !== 'modified') continue;
      const abs = join(this.root, f.path);
      try {
        const old = await this.raw(before, f.path);
        const k = old && existsSync(abs) ? keepEncoding(old, readFileSync(abs)) : undefined;
        if (k) {
          writeFileSync(abs, k.buf);
          reencoded.push({ path: f.path, encoding: k.encoding, lost: k.lost });
        }
      } catch {
        /* left as the agent wrote it */
      }
    }
    for (const f of files) {
      const old = f.status === 'added' ? null : await this.raw(before, f.path);
      const abs = join(this.root, f.path);
      const now = f.status === 'deleted' || !existsSync(abs) ? null : readBytes(abs);
      // binary or too large: listed, not kept
      if (old === undefined || now === undefined || (old && old.includes(0))) continue;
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

function readBytes(abs: string): Buffer | undefined {
  const b = readFileSync(abs);
  if (b.length > MAX_FILE || b.includes(0)) return undefined;
  return b;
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
