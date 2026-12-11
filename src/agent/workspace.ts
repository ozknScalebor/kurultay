import type { CheckpointRecorder } from './checkpoint.js';
import { SandboxPool, type SandboxOptions } from './sandbox.js';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, normalize, relative, sep } from 'node:path';
import { KeyedQueue, Semaphore } from '../util/async.js';
import { inScratchDir, SCRATCH_DIR } from './scratch.js';
import { unifiedDiff } from './diff.js';
import { merge3 } from './merge3.js';

/**
 * While a Materializer has an overlay applied in place (for build/test), the
 * real files temporarily contain that candidate's changes. Every other reader
 * must keep seeing the pristine project, so originals are registered here.
 */
const pristine = new Map<string, Map<string, string | null>>();

/**
 * A task that works directly in the project folder changes the real files as it goes. What each
 * file was before the task first changed it is kept here (null: it was not there), so the task's
 * own view of "the project" – what its changes are measured against, and what Discard brings
 * back – stays the folder as it was when the task began.
 */
const liveOriginals = new Map<string, Map<string, string | null>>();

function rootKey(root: string): string {
  return normalize(root);
}

/** Read a project file as it is WITHOUT the changes of a running task (applied for a command, or written directly). */
export function readProjectFile(root: string, path: string): string | undefined {
  const key = rootKey(root);
  for (const reg of [pristine.get(key), liveOriginals.get(key)]) {
    if (reg?.has(path)) {
      const v = reg.get(path);
      return v === null ? undefined : v;
    }
  }
  try {
    return readFileSync(join(root, path), 'utf8');
  } catch {
    return undefined;
  }
}

function isTemporarilyCreated(root: string, path: string): boolean {
  const key = rootKey(root);
  return pristine.get(key)?.get(path) === null || liveOriginals.get(key)?.get(path) === null;
}

function diskFile(root: string, path: string): string | undefined {
  try {
    return readFileSync(join(root, path), 'utf8');
  } catch {
    return undefined;
  }
}

/**
 * The real files of a task that works directly in the project folder: what the task's view of a
 * file is goes to the disk at once, what the file was before is remembered (and written to a
 * journal, so a task that was cut off can still be undone or gone on with).
 */
export class LiveTree {
  /** what Kurultay last left on disk for a path (null: removed) – a difference means someone else changed the file since */
  private readonly written = new Map<string, string | null>();
  /** folders made for new files (taken away again when their files are) */
  private readonly madeDirs = new Set<string>();
  /** files a command made that are no text (kept out of the task's view; Discard removes them) */
  readonly createdOther = new Set<string>();
  /** changes of a command that cannot be undone, with the reason */
  readonly unrestorable = new Map<string, string>();

  constructor(
    readonly root: string,
    readonly originals: Map<string, string | null>,
    private readonly journal?: string,
  ) {}

  private remember(path: string, original: string | undefined): void {
    if (this.originals.has(path)) return;
    this.originals.set(path, original ?? null);
    this.saveJournal();
  }

  saveJournal(): void {
    if (!this.journal) return;
    try {
      mkdirSync(dirname(this.journal), { recursive: true });
      const tmp = `${this.journal}.tmp`;
      writeFileSync(tmp, JSON.stringify({ originals: Object.fromEntries(this.originals), created: [...this.createdOther], dirs: [...this.madeDirs] }));
      renameSync(tmp, this.journal);
    } catch {
      /* the journal is a safety net: the work goes on without it */
    }
  }

  dropJournal(): void {
    if (this.journal) rmSync(this.journal, { force: true });
  }

  /** What a journal kept of a task that was cut off. */
  static readJournal(file: string): { originals: Record<string, string | null>; created: string[]; dirs: string[] } | undefined {
    try {
      const j = JSON.parse(readFileSync(file, 'utf8')) as { originals?: Record<string, string | null>; created?: string[]; dirs?: string[] };
      return j && j.originals ? { originals: j.originals, created: j.created ?? [], dirs: j.dirs ?? [] } : undefined;
    } catch {
      return undefined;
    }
  }

  restoreJournal(j: { originals: Record<string, string | null>; created: string[]; dirs: string[] }): void {
    for (const [p, v] of Object.entries(j.originals)) if (!this.originals.has(p)) this.originals.set(p, v);
    for (const p of j.created) this.createdOther.add(p);
    for (const d of j.dirs) this.madeDirs.add(d);
  }

  /** Make the file on disk this content (undefined: no file). */
  put(path: string, content: string | undefined): void {
    const now = diskFile(this.root, path);
    this.remember(path, now);
    if (content !== now) {
      const abs = join(this.root, path);
      if (content === undefined) {
        rmSync(abs, { force: true });
        this.pruneDirs(path);
      } else {
        this.makeDirs(path);
        writeFileSync(abs, content);
      }
    }
    this.written.set(path, content ?? null);
  }

  private makeDirs(path: string): void {
    const missing: string[] = [];
    for (let d = dirname(path); d && d !== '.' && !existsSync(join(this.root, d)); d = dirname(d)) missing.push(d.split(sep).join('/'));
    if (!missing.length) return;
    mkdirSync(join(this.root, missing[0]), { recursive: true });
    for (const d of missing) this.madeDirs.add(d);
    this.saveJournal();
  }

  /** Folders this task made are removed with their last file (never a folder that was there before). */
  private pruneDirs(path: string): void {
    for (let d = dirname(path).split(sep).join('/'); d && d !== '.' && this.madeDirs.has(d); d = dirname(d).split(sep).join('/')) {
      try {
        rmdirSync(join(this.root, d));
        this.madeDirs.delete(d);
      } catch {
        return; // something else lives there now
      }
    }
  }

  /** Paths that are not the task's business after all (the agent's scratch folder): no longer followed. */
  forget(which: (path: string) => boolean): void {
    for (const p of [...this.originals.keys()]) if (which(p)) this.originals.delete(p);
    for (const p of [...this.written.keys()]) if (which(p)) this.written.delete(p);
    for (const p of [...this.createdOther]) if (which(p)) this.createdOther.delete(p);
    for (const d of [...this.madeDirs]) if (which(d)) this.madeDirs.delete(d);
    this.saveJournal();
  }

  /** Folders a command made for the files it wrote. */
  noteDirs(dirs: string[]): void {
    for (const d of dirs) this.madeDirs.add(d);
  }

  dirs(): string[] {
    return [...this.madeDirs].filter((d) => existsSync(join(this.root, d)));
  }

  /** Make the disk show an overlay's view of every file the task has changed so far. */
  show(overlay: Overlay): void {
    for (const p of [...this.originals.keys()]) this.put(p, overlay.read(p));
  }

  /** Files that are no longer what Kurultay left: a command, or the person, changed them. */
  drift(): Array<{ path: string; now: string | undefined }> {
    const out: Array<{ path: string; now: string | undefined }> = [];
    for (const [p, w] of this.written) {
      const now = diskFile(this.root, p);
      if ((now ?? null) !== w) out.push({ path: p, now });
    }
    return out;
  }

  /** A file changed by a command (not by a tool): from now on part of the task's changes. */
  took(path: string, original: string | undefined, now: string | undefined): void {
    this.remember(path, original);
    this.written.set(path, now ?? null);
  }

  /** What the task has left in the folder, against what was there before. */
  left(): Array<{ path: string; before: string | null; after: string | null }> {
    const out: Array<{ path: string; before: string | null; after: string | null }> = [];
    for (const [p, before] of this.originals) {
      const after = diskFile(this.root, p) ?? null;
      if (after !== before) out.push({ path: p, before, after });
    }
    for (const p of this.createdOther) if (existsSync(join(this.root, p))) out.push({ path: p, before: null, after: diskFile(this.root, p) ?? '' });
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }

  /** Put every file back as it was before the task. */
  revert(): void {
    for (const [p, v] of [...this.originals]) this.put(p, v ?? undefined);
    for (const p of this.createdOther) {
      rmSync(join(this.root, p), { force: true });
      this.pruneDirs(p);
    }
    this.createdOther.clear();
    this.saveJournal();
  }
}

/** Normalise a user/model supplied path to a safe project-relative posix path. */
export function safeRelPath(root: string, p: string): string {
  let s = (p ?? '').trim().replace(/^["'`]|["'`]$/g, '');
  if (!s) throw new Error('empty file path');
  // a diff's a/… b/… prefix – unless the project has a folder named a or b and the path is in it
  if (/^[ab]\/[^/]/.test(s) && (!existsSync(join(root, s[0])) || (!existsSync(join(root, s)) && existsSync(join(root, s.slice(2)))))) s = s.slice(2);
  const abs = isAbsolute(s) ? normalize(s) : normalize(join(root, s));
  const rel = relative(root, abs);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error(`path outside the project rejected: ${p}`);
  const posix = rel.split(sep).join('/');
  // git's own folder (a submodule's too) and Kurultay's state are never written by the agent
  if (/(?:^|\/)\.git(?:\/|$)|^\.kurultay(?:\/|$)/.test(posix)) throw new Error(`protected folder: ${p}`);
  return posix;
}

/**
 * Copy-on-write view of the project for one worker. Reads fall through to the
 * parent overlay (if any) and then to the real project; writes stay in memory
 * until the orchestrator merges the winning result. This makes N parallel
 * workers cheap – no repository copies, no git worktrees required.
 */
export class Overlay {
  readonly files = new Map<string, string | null>();
  /** project content at first touch (undefined = did not exist) */
  readonly baseSnapshot = new Map<string, string | undefined>();
  /** parent-view content at first touch – the merge base when absorbing into the parent */
  readonly parentSnapshot = new Map<string, string | undefined>();

  /** set for a task that works directly in the project folder: every change of this view goes to the disk at once */
  live?: LiveTree;

  constructor(
    readonly id: string,
    readonly root: string,
    readonly parent?: Overlay,
  ) {
    this.live = parent?.live;
  }

  private baseRead(path: string): string | undefined {
    if (this.parent) {
      const v = this.parent.peek(path);
      if (v !== undefined) return v ?? undefined;
    }
    return readProjectFile(this.root, path);
  }

  /** Overlay-local lookup through the parent chain: string = content, null = deleted, undefined = untouched */
  peek(path: string): string | null | undefined {
    if (this.files.has(path)) return this.files.get(path)!;
    return this.parent?.peek(path);
  }

  read(path: string): string | undefined {
    const v = this.peek(path);
    if (v === null) return undefined;
    if (v !== undefined) return v;
    return this.baseRead(path);
  }

  exists(path: string): boolean {
    return this.read(path) !== undefined || this.isDir(path);
  }

  isDir(path: string): boolean {
    try {
      return statSync(join(this.root, path)).isDirectory();
    } catch {
      return [...this.allTouched()].some((p) => p.startsWith(path.replace(/\/$/, '') + '/'));
    }
  }

  private snapshot(path: string): void {
    if (!this.baseSnapshot.has(path)) {
      // snapshot is always the REAL project state (what the merge must match)
      const v = readProjectFile(this.root, path);
      this.baseSnapshot.set(path, v);
      this.parentSnapshot.set(path, this.parent ? this.parent.read(path) : v);
    }
  }

  write(path: string, content: string): void {
    this.snapshot(path);
    this.files.set(path, content);
    this.live?.put(path, content);
  }

  delete(path: string): void {
    this.snapshot(path);
    this.files.set(path, null);
    this.live?.put(path, undefined);
  }

  /**
   * A file that changed outside the tools (a command wrote it, or the person did): this view takes
   * the file as it is now; `original` is what it was before the task (for a file not changed before).
   */
  adopt(path: string, original: string | undefined, now: string | undefined): void {
    this.live?.took(path, original, now);
    this.snapshot(path);
    this.files.set(path, now ?? null);
  }

  /** This overlay's own entry for a path (not the parent's): undefined = none. */
  own(path: string): { value: string | null } | undefined {
    return this.files.has(path) ? { value: this.files.get(path)! } : undefined;
  }

  /** Put back an entry taken with own() – undoes the writes since. */
  reset(path: string, entry: { value: string | null } | undefined): void {
    if (entry) this.files.set(path, entry.value);
    else this.files.delete(path);
    this.live?.put(path, this.read(path));
  }

  private allTouched(): Set<string> {
    const s = new Set<string>(this.files.keys());
    if (this.parent) for (const p of this.parent.allTouched()) s.add(p);
    return s;
  }

  /** Directory listing merged with overlay additions/deletions. */
  list(dir: string): Array<{ name: string; dir: boolean }> {
    const d = dir.replace(/^\.?\/?/, '').replace(/\/$/, '');
    const entries = new Map<string, boolean>();
    try {
      for (const e of readdirSync(join(this.root, d), { withFileTypes: true })) {
        if (!isTemporarilyCreated(this.root, d ? `${d}/${e.name}` : e.name)) entries.set(e.name, e.isDirectory());
      }
    } catch {
      /* dir may exist only in overlay */
    }
    for (const p of this.allTouched()) {
      if (d && !p.startsWith(d + '/')) continue;
      const rest = d ? p.slice(d.length + 1) : p;
      const [first, ...more] = rest.split('/');
      const v = this.peek(p);
      if (more.length) entries.set(first, true);
      else if (v === null) entries.delete(first);
      else entries.set(first, false);
    }
    return [...entries.entries()].map(([name, dir]) => ({ name, dir })).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
  }

  /** Paths whose content differs from the project (including parent chain changes). */
  changedFiles(): string[] {
    const out: string[] = [];
    for (const p of this.allTouched()) {
      const v = this.peek(p);
      const disk = readProjectFile(this.root, p);
      const now = v === null ? undefined : v;
      if (now !== disk) out.push(p);
    }
    return out.sort();
  }

  /** Changes made by THIS overlay only (relative to what its parent showed at first touch). */
  ownChanges(): string[] {
    return [...this.files.keys()].filter((p) => {
      const v = this.files.get(p);
      return (v === null ? undefined : v) !== this.parentSnapshot.get(p);
    }).sort();
  }

  diff(): string {
    return this.changedFiles()
      .map((p) => {
        const disk = readProjectFile(this.root, p);
        const v = this.peek(p);
        return unifiedDiff(p, disk, v === null ? undefined : v ?? undefined);
      })
      .filter(Boolean)
      .join('');
  }

  /** Diff of THIS overlay's own edits relative to what its parent showed (what a reviewer should judge). */
  diffAgainstParent(): string {
    return [...this.files.keys()]
      .sort()
      .map((p) => {
        const v = this.files.get(p);
        return unifiedDiff(p, this.parentSnapshot.get(p), v === null ? undefined : v);
      })
      .filter(Boolean)
      .join('');
  }

  /** Child overlay that sees this overlay's changes (used for subtasks / fix rounds). */
  fork(id: string): Overlay {
    return new Overlay(id, this.root, this);
  }

  /**
   * Pull a child's own changes into this overlay. Files that this overlay
   * changed after the child forked are 3-way merged.
   */
  absorb(child: Overlay): { files: string[]; conflicts: string[] } {
    const files: string[] = [];
    const conflicts: string[] = [];
    for (const [p, v] of child.files) {
      const base = child.parentSnapshot.get(p);
      const mine = v === null ? undefined : v;
      if (mine === base) continue;
      const cur = this.read(p);
      if (cur === base) {
        if (mine === undefined) this.delete(p);
        else this.write(p, mine);
        files.push(p);
        continue;
      }
      if (mine === undefined || cur === undefined) {
        conflicts.push(p);
        continue;
      }
      const m = merge3(base ?? '', mine, cur);
      this.write(p, m.content);
      files.push(p);
      if (!m.ok) conflicts.push(p);
    }
    return { files, conflicts };
  }

  /** Serializable form (for session resume). */
  toJSON(): { id: string; files: Record<string, string | null>; base: Record<string, string | null> } {
    const files: Record<string, string | null> = {};
    const base: Record<string, string | null> = {};
    for (const [k, v] of this.files) files[k] = v;
    for (const [k, v] of this.baseSnapshot) base[k] = v ?? null;
    return { id: this.id, files, base };
  }

  static fromJSON(root: string, data: { id: string; files: Record<string, string | null>; base: Record<string, string | null> }): Overlay {
    const o = new Overlay(data.id, root);
    for (const [k, v] of Object.entries(data.base)) {
      o.baseSnapshot.set(k, v ?? undefined);
      o.parentSnapshot.set(k, v ?? undefined);
    }
    for (const [k, v] of Object.entries(data.files)) o.files.set(k, v);
    return o;
  }
}

export interface MergeReport {
  written: string[];
  deleted: string[];
  merged3way: string[];
  conflicts: string[];
}

/** One task at a time works directly in a folder: the next one waits for it. */
const folderTurns = new KeyedQueue();

interface GitEntry {
  code: string;
  /** size and time of the file (undefined: no file) */
  sig?: string;
}

/** Content of files larger than this is not kept for an undo of what a command does to them. */
const BACKUP_MAX_BYTES = 2 * 1024 * 1024;
const BACKUP_MAX_FILES = 2000;

function git(root: string, args: string[], timeoutMs = 60_000): Promise<{ code: number; stdout: Buffer }> {
  return new Promise((resolve) => {
    execFile('git', ['--no-optional-locks', '-c', 'core.quotepath=false', ...(process.platform === 'win32' ? ['-c', 'core.longpaths=true'] : []), ...args], { cwd: root, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, encoding: 'buffer', windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (err, stdout) => {
      resolve({ code: err ? ((err as { code?: number }).code ?? 1) || 1 : 0, stdout: stdout as unknown as Buffer });
    });
  });
}

const isText = (b: Buffer): boolean => !b.subarray(0, 8192).includes(0);

/**
 * Applies overlays to the real tree.
 *  - `withApplied` temporarily materialises an overlay in-place (serialised,
 *    crash-safe journal) so build/test commands see the candidate's changes
 *    while reusing existing build artifacts.
 *  - `merge` permanently writes an overlay, doing a 3-way merge when the file
 *    changed on disk since the worker first read it.
 */
export class Materializer {
  private readonly lock = new Semaphore(1);
  /** isolated build/test copies (undefined = run in place, serialised) */
  readonly sandboxes: SandboxPool | undefined;

  constructor(
    readonly root: string,
    readonly stateDir: string,
    opts: { isolation?: 'direct' | 'sandbox' | 'inplace'; sandbox?: Partial<SandboxOptions> } = {},
  ) {
    this.isolation = opts.isolation ?? 'direct';
    if (this.isolation === 'sandbox') this.sandboxes = new SandboxPool(root, join(stateDir, 'sandboxes'), opts.sandbox);
  }

  readonly isolation: 'direct' | 'sandbox' | 'inplace';
  /** the task that works directly in the folder now (isolation "direct") */
  private live?: { tree: LiveTree; shown: Overlay; release: () => void; backups: Map<string, { sig: string; text: string }>; isRepo?: boolean };

  /** true while a task of this materializer works directly in the folder */
  get working(): boolean {
    return !!this.live;
  }

  /**
   * A task begins (isolation "direct"): from now on what its overlay changes is written to the
   * project folder at once, and commands run in the folder itself. Another task in the same folder
   * waits until this one ends. `journal`: where the files' contents before the task are kept – a
   * task that was cut off left one, and goes on from it.
   */
  async begin(overlay: Overlay, opts: { journal?: string; resumed?: boolean; signal?: AbortSignal; onWait?: () => void } = {}): Promise<void> {
    if (this.isolation !== 'direct' || this.live) return;
    const key = rootKey(this.root);
    let release = () => {};
    let got = () => {};
    const mine = new Promise<void>((r) => (release = r));
    const turn = new Promise<void>((r) => (got = r));
    const busy = folderTurns.size > 0 && liveOriginals.has(key);
    if (busy) opts.onWait?.();
    void folderTurns.run(key, () => {
      got();
      return mine;
    });
    // a free folder is taken at once (also by a task that is already told to stop: it ends in its own way);
    // one that waits for another task gives up when it is stopped meanwhile
    if (!busy) await turn;
    else {
      await new Promise<void>((resolve, reject) => {
        const stop = () => {
          void turn.then(release);
          reject(opts.signal!.reason instanceof Error ? opts.signal!.reason : new Error('stopped'));
        };
        if (opts.signal?.aborted) return stop();
        opts.signal?.addEventListener('abort', stop, { once: true });
        void turn.then(() => {
          opts.signal?.removeEventListener('abort', stop);
          resolve();
        });
      });
    }
    const originals = new Map<string, string | null>();
    for (const [p, v] of overlay.baseSnapshot) originals.set(p, v ?? null);
    const tree = new LiveTree(this.root, originals, opts.journal);
    // a task that goes on after it was cut off has its journal; a new one starts a new journal
    const kept = opts.journal && opts.resumed ? LiveTree.readJournal(opts.journal) : undefined;
    if (kept) tree.restoreJournal(kept);
    liveOriginals.set(key, originals);
    overlay.live = tree;
    this.live = { tree, shown: overlay, release, backups: new Map() };
    // a task that goes on after it was cut off: the folder shows where it was saved
    tree.show(overlay);
    tree.saveJournal();
  }

  /** What the task has left in the folder against what was there before it (isolation "direct"). */
  left(): Array<{ path: string; before: string | null; after: string | null }> {
    return this.live?.tree.left() ?? [];
  }

  /** Folders the task made for its new files. */
  madeDirs(): string[] {
    return this.live?.tree.dirs() ?? [];
  }

  /** Changes of a command that Discard cannot undo, with the reason. */
  unrestorable(): Array<{ path: string; why: string }> {
    return [...(this.live?.tree.unrestorable ?? [])].map(([path, why]) => ({ path, why }));
  }

  /** Put the folder back as it was before the task (a dry run, or "do not keep it"). */
  revert(): void {
    this.live?.tree.revert();
  }

  /** The files the agent only made for itself (its scratch folder, also what its commands wrote there) leave the folder. */
  dropScratch(): void {
    const t = this.live?.tree;
    if (!t) return;
    t.forget(inScratchDir);
    rmSync(join(this.root, SCRATCH_DIR), { recursive: true, force: true });
  }

  /** The task is over: the folder is the project again, for everyone. `done`: its journal is no longer needed. */
  end(done = false): void {
    if (!this.live) return;
    const { release } = this.live;
    if (done) this.live.tree.dropJournal();
    liveOriginals.delete(rootKey(this.root));
    this.live = undefined;
    release();
  }

  /**
   * Before a tool of the agent reads or writes: files the task changed that are no longer what
   * Kurultay left (the person edited one in the editor meanwhile) are taken as they are now –
   * the agent sees the edit, and does not write over it.
   */
  refresh(overlay: Overlay): string[] {
    const l = this.live;
    if (!l || overlay.live !== l.tree) return [];
    const paths: string[] = [];
    for (const d of l.tree.drift()) {
      // what this view would have shown anyway is no news (another view of the task was on disk)
      if (overlay.read(d.path) === d.now) continue;
      overlay.adopt(d.path, undefined, d.now);
      paths.push(d.path);
    }
    return paths;
  }

  /** The state of the repository's work tree: which files differ from the last commit, or are new. */
  private async gitState(): Promise<Map<string, GitEntry> | undefined> {
    const l = this.live!;
    if (l.isRepo === false) return undefined;
    const r = await git(this.root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.', ':(exclude).kurultay', `:(exclude)${SCRATCH_DIR}`]);
    if (r.code !== 0) {
      l.isRepo = false;
      return undefined;
    }
    l.isRepo = true;
    const out = new Map<string, GitEntry>();
    const parts = r.stdout.toString('utf8').split('\0');
    for (let i = 0; i < parts.length; i++) {
      const e = parts[i];
      if (e.length < 4) continue;
      const code = e.slice(0, 2);
      const path = e.slice(3);
      // a rename or copy names the old path next
      if (code[0] === 'R' || code[0] === 'C') i++;
      let sig: string | undefined;
      try {
        const st = statSync(join(this.root, path));
        if (st.isDirectory()) continue; // a submodule, or a repository inside
        sig = `${st.size}:${st.mtimeMs}`;
      } catch {
        /* deleted */
      }
      out.set(path, { code, sig });
    }
    return out;
  }

  /** The files that already differ from the last commit are read, so that what a command does to them can be undone. */
  private backUp(state: Map<string, GitEntry>): void {
    const l = this.live!;
    let n = 0;
    for (const [p, e] of state) {
      if (!e.sig || l.tree.originals.has(p)) continue;
      if (++n > BACKUP_MAX_FILES) break;
      if (l.backups.get(p)?.sig === e.sig) continue;
      l.backups.delete(p);
      if (Number(e.sig.split(':')[0]) > BACKUP_MAX_BYTES) continue;
      try {
        const b = readFileSync(join(this.root, p));
        if (isText(b)) l.backups.set(p, { sig: e.sig, text: b.toString('utf8') });
      } catch {
        /* gone meanwhile */
      }
    }
  }

  /** What a command changed in the work tree becomes part of the task's changes (and of what Discard undoes). */
  private async takeCommandChanges(overlay: Overlay, before: Map<string, GitEntry>): Promise<void> {
    const l = this.live!;
    const after = await this.gitState();
    if (!after) return;
    const made: string[] = [];
    for (const p of new Set([...before.keys(), ...after.keys()])) {
      if (l.tree.originals.has(p) || l.tree.createdOther.has(p)) continue;
      const b = before.get(p);
      const a = after.get(p);
      if (b && a && b.code === a.code && b.sig === a.sig) continue;
      // what the file was before the command
      let original: string | undefined;
      let known = true;
      if (b) {
        if (b.sig) {
          const kept = l.backups.get(p);
          if (kept?.sig === b.sig) original = kept.text;
          else known = false;
        }
      } else if (a && a.code !== '??') {
        // it was as the last commit has it (unchanged until now): git still has that text
        const r = await git(this.root, ['cat-file', '--filters', `${a.code[0] === ' ' ? '' : 'HEAD'}:${p}`]);
        if (r.code === 0 && isText(r.stdout)) original = r.stdout.toString('utf8');
        else known = false;
      }
      let now: string | undefined;
      let text = true;
      try {
        const buf = readFileSync(join(this.root, p));
        text = isText(buf) && buf.length <= 8 * BACKUP_MAX_BYTES;
        now = buf.toString('utf8');
      } catch {
        now = undefined;
      }
      if (now === original && known) continue;
      if (!known) {
        l.tree.unrestorable.set(p, 'a command changed it, and what it was before is not known (a large or binary file that was already changed)');
        continue;
      }
      if (original === undefined && now !== undefined && !b) made.push(p);
      if (!text) {
        // not a text file: kept out of the agent's view; one that is new is removed by Discard
        if (original === undefined) l.tree.createdOther.add(p);
        else l.tree.unrestorable.set(p, 'a command changed it, and it is not a text file');
        continue;
      }
      overlay.adopt(p, original, now);
    }
    // folders the command made for its new files go with them when the task is put back: a folder
    // that holds nothing the repository knows, and held nothing new before the command
    const dirs = new Set<string>();
    for (const p of made) for (let d = dirname(p).split(sep).join('/'); d && d !== '.'; d = dirname(d).split(sep).join('/')) dirs.add(d);
    const fresh = [...dirs].filter((d) => ![...before.keys()].some((k) => k.startsWith(`${d}/`)));
    if (fresh.length) {
      const tracked = await git(this.root, ['ls-files', '-z', '--', ...fresh]);
      const known = tracked.code === 0 ? tracked.stdout.toString('utf8').split('\0').filter(Boolean) : undefined;
      if (known) l.tree.noteDirs(fresh.filter((d) => !known.some((k) => k.startsWith(`${d}/`))));
    }
    l.tree.saveJournal();
  }

  /** Isolation "direct", a task at work: the command runs in the folder itself, which shows this overlay's view. */
  private async inFolder<T>(overlay: Overlay, fn: (cwd: string) => Promise<T>, signal?: AbortSignal): Promise<T> {
    await this.lock.acquire(signal);
    const l = this.live!;
    const own = overlay.live === l.tree;
    try {
      if (own) this.refresh(overlay);
      l.tree.show(overlay);
      const before = own ? await this.gitState() : undefined;
      if (before) this.backUp(before);
      try {
        return await fn(this.root);
      } finally {
        if (own) {
          for (const d of l.tree.drift()) overlay.adopt(d.path, undefined, d.now);
          if (before) await this.takeCommandChanges(overlay, before).catch(() => undefined);
          l.shown = overlay;
        } else {
          // the untouched project was shown (a build without the changes): back to the task's files
          l.tree.show(l.shown);
        }
      }
    } finally {
      this.lock.release();
    }
  }

  /**
   * Run something (build, tests, a model's command) against an overlay's view
   * of the project. With sandboxes several of these run in parallel in
   * separate copies and the real project is never touched; in-place mode
   * applies the overlay temporarily (serialised, journaled).
   */
  async execute<T>(overlay: Overlay, fn: (cwd: string) => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (this.sandboxes) return this.sandboxes.run(overlay, fn, signal);
    if (this.live) return this.inFolder(overlay, fn, signal);
    return this.withApplied(overlay, () => fn(this.root), signal);
  }

  /** Paths of sandbox copies in command output → project paths. */
  rewriteOutput(text: string): string {
    return this.sandboxes ? this.sandboxes.rewriteOutput(text) : text;
  }

  private journalPath(): string {
    return join(this.stateDir, 'journal.json');
  }

  /** Restore originals if a previous run crashed while an overlay was applied. */
  recover(): string[] {
    const jp = this.journalPath();
    if (!existsSync(jp)) return [];
    const j = JSON.parse(readFileSync(jp, 'utf8')) as { originals: Record<string, string | null> };
    const restored: string[] = [];
    for (const [p, content] of Object.entries(j.originals)) {
      const abs = join(this.root, p);
      if (content === null) {
        if (existsSync(abs)) unlinkSync(abs);
      } else {
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, content);
      }
      restored.push(p);
    }
    rmSync(jp, { force: true });
    return restored;
  }

  async withApplied<T>(overlay: Overlay, fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    await this.lock.acquire(signal);
    const originals: Record<string, string | null> = {};
    try {
      const changed = overlay.changedFiles();
      for (const p of changed) {
        const abs = join(this.root, p);
        originals[p] = existsSync(abs) ? readFileSync(abs, 'utf8') : null;
      }
      mkdirSync(this.stateDir, { recursive: true });
      writeFileSync(this.journalPath(), JSON.stringify({ overlay: overlay.id, originals }));
      pristine.set(rootKey(this.root), new Map(Object.entries(originals)));
      for (const p of changed) {
        const abs = join(this.root, p);
        const v = overlay.read(p);
        if (v === undefined) {
          if (existsSync(abs)) unlinkSync(abs);
        } else {
          mkdirSync(dirname(abs), { recursive: true });
          writeFileSync(abs, v);
        }
      }
      return await fn();
    } finally {
      for (const [p, content] of Object.entries(originals)) {
        const abs = join(this.root, p);
        try {
          if (content === null) {
            if (existsSync(abs)) unlinkSync(abs);
          } else writeFileSync(abs, content);
        } catch {
          /* journal stays → recover() next start */
          continue;
        }
      }
      rmSync(this.journalPath(), { force: true });
      pristine.delete(rootKey(this.root));
      this.lock.release();
    }
  }

  async merge(overlay: Overlay, signal?: AbortSignal, checkpoint?: CheckpointRecorder): Promise<MergeReport> {
    await this.lock.acquire(signal);
    const report: MergeReport = { written: [], deleted: [], merged3way: [], conflicts: [] };
    try {
      if (this.live && overlay.live === this.live.tree) {
        // the files are in the folder already: it shows this overlay's view, and that is the result
        this.refresh(overlay);
        this.live.tree.show(overlay);
        this.live.shown = overlay;
        for (const f of this.live.tree.left()) {
          (f.after === null ? report.deleted : report.written).push(f.path);
          checkpoint?.record(f.path, f.before, f.after);
        }
        return report;
      }
      const touched = new Set<string>();
      for (let o: Overlay | undefined = overlay; o; o = o.parent) for (const p of o.files.keys()) touched.add(p);
      for (const p of [...touched].sort()) {
        const mine = overlay.read(p);
        let base: string | undefined;
        for (let o: Overlay | undefined = overlay; o; o = o.parent) if (o.baseSnapshot.has(p)) base = o.baseSnapshot.get(p);
        const abs = join(this.root, p);
        const disk = existsSync(abs) ? readFileSync(abs, 'utf8') : undefined;
        if (mine === disk) continue;
        checkpoint?.before(p);
        if (disk === base) {
          if (mine === undefined) {
            unlinkSync(abs);
            report.deleted.push(p);
          } else {
            mkdirSync(dirname(abs), { recursive: true });
            writeFileSync(abs, mine);
            report.written.push(p);
          }
          checkpoint?.after(p);
          continue;
        }
        // file changed on disk since the worker read it → 3-way merge
        if (mine === undefined || disk === undefined) {
          report.conflicts.push(p);
          continue;
        }
        const m = merge3(base ?? '', mine, disk);
        writeFileSync(abs, m.content);
        checkpoint?.after(p);
        if (m.ok) report.merged3way.push(p);
        else report.conflicts.push(p);
      }
      return report;
    } finally {
      this.lock.release();
    }
  }
}
