import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * Checkpoints make every change Kurultay applies to the project reversible
 * (Claude Code / Qwen Code "rewind"): before a file is written or deleted its
 * previous content is stored, after the write a hash of the new content, so a
 * later rewind can tell whether the user edited the file in the meantime.
 */
export interface CheckpointFile {
  /** content before Kurultay touched the file; null = the file did not exist */
  before: string | null;
  /** sha256 of the content Kurultay left; null = Kurultay deleted the file */
  afterHash: string | null;
}

export interface Checkpoint {
  version: 1;
  createdAt: string;
  /** what was applied (session id / task) */
  label: string;
  files: Record<string, CheckpointFile>;
  /** folders made for new files: taken away again with them, when empty */
  dirs?: string[];
  /** set once the checkpoint has been rewound */
  rewoundAt?: string;
}

export const hashText = (s: string): string => createHash('sha256').update(s).digest('hex');

export class CheckpointRecorder {
  private readonly files: Record<string, CheckpointFile> = {};
  /** folders made for new files */
  dirs: string[] = [];

  constructor(private readonly root: string) {}

  /** A change that is already in the folder: what the file was before, and what it is now (null: no file). */
  record(path: string, before: string | null, after: string | null): void {
    this.files[path] = { before, afterHash: after === null ? null : hashText(after) };
  }

  get size(): number {
    return Object.keys(this.files).length;
  }

  save(file: string, label: string): Checkpoint {
    const cp: Checkpoint = { version: 1, createdAt: new Date().toISOString(), label, files: this.files, ...(this.dirs.length ? { dirs: this.dirs } : {}) };
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(cp, null, 1));
    return cp;
  }
}

export function readCheckpoint(file: string): Checkpoint | undefined {
  try {
    const cp = JSON.parse(readFileSync(file, 'utf8')) as Checkpoint;
    return cp && cp.version === 1 && cp.files ? cp : undefined;
  } catch {
    return undefined;
  }
}

/** Files whose current content differs from what Kurultay left (edited by someone since). */
export function modifiedSince(root: string, cp: Checkpoint): string[] {
  return Object.entries(cp.files)
    .filter(([p, f]) => {
      const abs = join(root, p);
      let now: string | null;
      try {
        now = existsSync(abs) ? hashText(readFileSync(abs, 'utf8')) : null;
      } catch {
        // not a file any more (a folder in its place): not as the change left it
        return true;
      }
      // as the change left it, or already put back as it was before (a Discard that could not finish): not the person's edit
      return now !== f.afterHash && now !== (f.before === null ? null : hashText(f.before));
    })
    .map(([p]) => p);
}

/**
 * Restore the project to the state before the checkpoint. Files edited since
 * are skipped unless `force` is set. Returns what was restored and skipped.
 */
export function rewindCheckpoint(root: string, file: string, opts: { force?: boolean } = {}): { restored: string[]; skipped: string[]; failed: Array<{ path: string; why: string }> } {
  const cp = readCheckpoint(file);
  if (!cp) throw new Error(`could not read the checkpoint: ${file}`);
  if (cp.rewoundAt) throw new Error(`this change was already undone (${cp.rewoundAt})`);
  const changed = new Set(modifiedSince(root, cp));
  const restored: string[] = [];
  const skipped: string[] = [];
  // a file that cannot be written now (open in another program, read-only on Windows): the others still go back
  const failed: Array<{ path: string; why: string }> = [];
  for (const [p, f] of Object.entries(cp.files)) {
    if (changed.has(p) && !opts.force) {
      skipped.push(p);
      continue;
    }
    const abs = join(root, p);
    try {
      if (f.before === null) {
        if (existsSync(abs)) unlinkSync(abs);
      } else {
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, f.before);
      }
      restored.push(p);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      failed.push({ path: p, why: code === 'EBUSY' || code === 'EPERM' || code === 'EACCES' ? `${code}: it is open in another program or read-only` : code ? `${code}: ${(e as Error).message}` : String(e) });
    }
  }
  // the folders made for new files go with them (the deepest first; one that still holds something stays)
  for (const d of [...(cp.dirs ?? [])].sort((a, b) => b.length - a.length)) {
    try {
      rmdirSync(join(root, d));
    } catch {
      /* not empty, or gone */
    }
  }
  if (!skipped.length && !failed.length) {
    cp.rewoundAt = new Date().toISOString();
    writeFileSync(file, JSON.stringify(cp, null, 1));
  }
  return { restored, skipped, failed };
}
