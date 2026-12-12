/**
 * What a ready-made agent changed in a turn, found without asking the agent: before the turn the
 * project folder is recorded in a private git store (its own git dir in Kurultay's state folder –
 * never `.git` in the project, which may not even be a git repository), after it the folder is
 * compared with that record. The result is the turn's diff and a checkpoint Discard rewinds
 * (`rewindCheckpoint`): what every changed file was before, and a hash of what the agent left.
 * The project's .gitignore files apply, so build output and dependencies are left out.
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { CheckpointRecorder } from '../agent/checkpoint.js';
import { unifiedDiff } from '../agent/diff.js';

const run = promisify(execFile);

/** files larger than this are recorded as changed but their content is not kept for Discard */
const MAX_FILE = 4 * 1024 * 1024;

export interface SnapshotDiff {
  files: Array<{ path: string; status: 'added' | 'modified' | 'deleted' }>;
  /** unified diff of the text files */
  diff: string;
}

export class FolderSnapshot {
  constructor(private readonly root: string, private readonly gitDir: string) {}

  private async git(args: string[], opts: { maxBuffer?: number } = {}): Promise<string> {
    const r = await run('git', ['--git-dir', this.gitDir, '--work-tree', this.root, '-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', '-c', 'core.quotepath=off', '-c', 'core.longpaths=true', ...args], { cwd: this.root, maxBuffer: opts.maxBuffer ?? 256 * 1024 * 1024, windowsHide: true, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' } });
    return r.stdout;
  }

  /** record the folder as it is now; returns the record's id (a git tree) */
  async take(): Promise<string> {
    if (!existsSync(join(this.gitDir, 'HEAD'))) {
      mkdirSync(this.gitDir, { recursive: true });
      await this.git(['init', '-q']);
    }
    // the store's own exclude file: never the agent's or Kurultay's state, wherever it lives
    mkdirSync(join(this.gitDir, 'info'), { recursive: true });
    writeFileSync(join(this.gitDir, 'info', 'exclude'), '.git\n.kurultay/\n');
    await this.git(['add', '-A', '--ignore-errors', '.']).catch(async () => this.git(['add', '-A', '.']));
    return (await this.git(['write-tree'])).trim();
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
    for (const f of files) {
      const old = f.status === 'added' ? null : await this.blob(before, f.path);
      const abs = join(this.root, f.path);
      const now = f.status === 'deleted' || !existsSync(abs) ? null : readText(abs);
      if (old === undefined || now === undefined) continue; // binary or too large: listed, not kept
      rec.record(f.path, old, now);
      chunks.push(unifiedDiff(f.path, old ?? undefined, now ?? undefined));
    }
    const diff = chunks.filter(Boolean).join('');
    if (out) {
      rec.save(out.checkpoint, out.label);
      writeFileSync(out.diff, diff);
    }
    return { files, diff };
  }

  /** a file's text in a record; undefined when it is binary or too large */
  private async blob(tree: string, path: string): Promise<string | null | undefined> {
    try {
      const text = await this.git(['show', `${tree}:${path}`], { maxBuffer: MAX_FILE * 2 });
      return text.length > MAX_FILE || text.includes('\0') ? undefined : text;
    } catch {
      return null;
    }
  }
}

function readText(abs: string): string | undefined {
  const b = readFileSync(abs);
  if (b.length > MAX_FILE || b.includes(0)) return undefined;
  return b.toString('utf8');
}
