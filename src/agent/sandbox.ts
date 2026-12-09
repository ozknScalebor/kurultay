import { type Dirent, constants, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, relative, sep } from 'node:path';
import { Semaphore } from '../util/async.js';
import type { Overlay } from './workspace.js';
import { copyTree } from '../util/fs-copy.js';

/**
 * Isolated build/test directories ("sandboxes") so parallel workers can run
 * builds and tests at the same time without touching the real project
 * (OpenHands runtime / Codex sandbox idea, implemented with plain copies so it
 * works offline on Linux, macOS and Windows).
 *
 *  - A pool of N persistent copies lives in .kurultay/sandboxes/sb-<i>.
 *  - Copies use copy-on-write clones where the filesystem supports them
 *    (btrfs/xfs/APFS reflink), plain copies otherwise.
 *  - Build output folders are not copied (CMake caches contain absolute
 *    paths); they are rebuilt inside the sandbox and then reused – later
 *    commands in the same sandbox are incremental.
 *  - Large read-mostly folders (node_modules) are symlinked.
 *  - Before every use the sandbox is synced to the overlay: only files that
 *    differ are written; files changed in the project since the last use are
 *    refreshed via a size/mtime manifest.
 */

export interface SandboxOptions {
  /** max simultaneous sandboxes (= parallel builds) */
  size: number;
  /** top-level or nested folder names never copied (build outputs) */
  exclude: string[];
  /** folders symlinked instead of copied */
  link: string[];
  /** reuse a project scan for this long (ms) – many commands run back to back */
  rescanMs?: number;
}

export const DEFAULT_SANDBOX: SandboxOptions = {
  size: 4,
  exclude: ['.git', '.kurultay', '.svn', '.hg', 'build', 'out', 'target', 'bin', 'obj', 'cmake-build-debug', 'cmake-build-release', '.gradle', '.idea', '.vs', '__pycache__', '.pytest_cache', 'dist', 'coverage'],
  link: ['node_modules'],
};

/** the files of the sandbox that show an overlay's content (kept on disk across sessions) */
const OVERLAY_LIST = '.kurultay-sandbox-overlay.json';

interface Manifest {
  /** project files at the last refresh: rel path → "size:mtimeMs" */
  files: Record<string, string>;
}

interface SandboxState {
  dir: string;
  ready: boolean;
  /** files currently differing from the project because an overlay put them there */
  dirty: Set<string>;
  /** id of the overlay last synced (to prefer re-use by the same worker) */
  lastOverlay?: string;
  busy: boolean;
}

export class SandboxPool {
  private readonly sandboxes: SandboxState[];
  private readonly slots: Semaphore;
  private readonly opts: SandboxOptions;
  private lastScan: { at: number; files: Record<string, string> } | undefined;

  constructor(
    readonly root: string,
    readonly baseDir: string,
    opts: Partial<SandboxOptions> = {},
  ) {
    this.opts = { ...DEFAULT_SANDBOX, ...opts };
    this.slots = new Semaphore(Math.max(1, this.opts.size));
    this.sandboxes = Array.from({ length: Math.max(1, this.opts.size) }, (_, i) => ({ dir: join(baseDir, `sb-${i + 1}`), ready: false, dirty: new Set<string>(), busy: false }));
  }

  /** the files git lists (tracked, and new ones it does not ignore): the project's own, wherever they are */
  private listed(): { files: Set<string>; dirs: Set<string> } | undefined {
    let out: string;
    try {
      out = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: this.root, maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' });
    } catch {
      return undefined;
    }
    const files = new Set(out.split('\0').filter(Boolean));
    const dirs = new Set<string>();
    for (const f of files) for (let i = f.indexOf('/'); i > 0; i = f.indexOf('/', i + 1)) dirs.add(f.slice(0, i));
    return { files, dirs };
  }

  /** Walk the project (respecting excludes/links) → rel path → "size:mtime". Cached briefly: many commands run back to back. */
  private scan(): Record<string, string> {
    if (this.lastScan && Date.now() - this.lastScan.at < (this.opts.rescanMs ?? 2000)) return this.lastScan.files;
    const files = this.scanNow();
    this.lastScan = { at: Date.now(), files };
    return files;
  }

  /**
   * A folder named like a build output (build, out, target, bin…) is not copied – unless git lists
   * files in it: then it is the project's own (a Java package com.acme.build, a bin/ of scripts)
   * and those files are copied. A file is never left out for its name (a build script).
   */
  private scanNow(): Record<string, string> {
    const out: Record<string, string> = {};
    const git = this.listed();
    const walk = (dir: string, onlyListed = false) => {
      let entries: Dirent[];
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const abs = join(dir, e.name);
        const rel = relative(this.root, abs).split(sep).join('/');
        if (this.opts.link.includes(e.name)) continue;
        if (e.isDirectory()) {
          if (!this.opts.exclude.includes(e.name)) walk(abs, onlyListed);
          else if (!/^\.(git|kurultay)$/.test(e.name) && git?.dirs.has(rel)) walk(abs, true);
        } else if (e.isFile()) {
          if (onlyListed && !git?.files.has(rel)) continue;
          try {
            const st = statSync(abs);
            out[rel] = `${st.size}:${Math.round(st.mtimeMs)}`;
          } catch {
            /* vanished */
          }
        }
      }
    };
    walk(this.root);
    return out;
  }

  private copyFile(rel: string, sb: SandboxState): void {
    const src = join(this.root, rel);
    const dst = join(sb.dir, rel);
    mkdirSync(dirname(dst), { recursive: true });
    // reflink when possible (instant, no extra space), real copy otherwise
    copyFileSync(src, dst, constants.COPYFILE_FICLONE);
  }

  /** Create the copy (first use) or refresh it with project changes since the last use. */
  private prepare(sb: SandboxState): void {
    const manifestPath = join(sb.dir, '.kurultay-sandbox.json');
    const now = this.scan();
    let prev: Manifest | undefined;
    if (existsSync(manifestPath)) {
      try {
        prev = JSON.parse(readFileSync(manifestPath, 'utf8')) as Manifest;
      } catch {
        prev = undefined;
      }
    }
    if (!prev) {
      rmSync(sb.dir, { recursive: true, force: true });
      mkdirSync(sb.dir, { recursive: true });
    } else {
      // files an earlier session's overlay wrote here are not the project's: put the project's back
      // (a fresh copy, with a new time, so the build tools compile them again)
      for (const rel of this.overlayFiles(sb)) {
        if (rel in now) this.copyFile(rel, sb);
        else rmSync(join(sb.dir, rel), { force: true });
      }
      rmSync(join(sb.dir, OVERLAY_LIST), { force: true });
    }
    for (const [rel, sig] of Object.entries(now)) if (!prev || prev.files[rel] !== sig || !existsSync(join(sb.dir, rel))) this.copyFile(rel, sb);
    if (prev) for (const rel of Object.keys(prev.files)) if (!(rel in now)) rmSync(join(sb.dir, rel), { force: true });
    for (const name of this.opts.link) {
      const src = join(this.root, name);
      const dst = join(sb.dir, name);
      if (existsSync(src) && !existsSync(dst)) {
        try {
          symlinkSync(src, dst, process.platform === 'win32' ? 'junction' : 'dir');
        } catch {
          copyTree(src, dst);
        }
      }
    }
    writeFileSync(manifestPath, JSON.stringify({ files: now } satisfies Manifest));
    sb.dirty.clear();
    sb.ready = true;
  }

  /** Make the sandbox show exactly the overlay's view of the project. */
  private sync(sb: SandboxState, overlay: Overlay): void {
    const want = new Set(overlay.changedFiles());
    for (const rel of new Set([...sb.dirty, ...want])) {
      const v = overlay.read(rel);
      const abs = join(sb.dir, rel);
      if (v === undefined) {
        if (existsSync(abs) && !lstatSync(abs).isDirectory()) unlinkSync(abs);
      } else {
        let cur: string | undefined;
        try {
          cur = readFileSync(abs, 'utf8');
        } catch {
          cur = undefined;
        }
        if (cur !== v) {
          mkdirSync(dirname(abs), { recursive: true });
          writeFileSync(abs, v);
        }
      }
    }
    const before = [...sb.dirty].sort().join('\n');
    sb.dirty = want;
    sb.lastOverlay = overlay.id;
    // remembered on disk: the next session (a new pool) must know these files are not the project's
    if ([...want].sort().join('\n') !== before) writeFileSync(join(sb.dir, OVERLAY_LIST), JSON.stringify([...want]));
  }

  private overlayFiles(sb: SandboxState): string[] {
    try {
      const list = JSON.parse(readFileSync(join(sb.dir, OVERLAY_LIST), 'utf8')) as unknown;
      return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string' && !x.includes('..')) : [];
    } catch {
      return [];
    }
  }

  /** Run `fn` with a sandbox directory that reflects the overlay. Parallel up to `size`. */
  async run<T>(overlay: Overlay, fn: (dir: string) => Promise<T>, signal?: AbortSignal): Promise<T> {
    await this.slots.acquire(signal);
    // prefer the sandbox this overlay (or its parent chain) used last: its build outputs are freshest
    const chain = new Set<string>();
    for (let o: Overlay | undefined = overlay; o; o = o.parent) chain.add(o.id);
    const free = this.sandboxes.filter((s) => !s.busy);
    const sb = free.find((s) => s.lastOverlay === overlay.id) ?? free.find((s) => s.lastOverlay && chain.has(s.lastOverlay)) ?? free.find((s) => s.ready) ?? free[0];
    sb.busy = true;
    try {
      if (!sb.ready) this.prepare(sb);
      else this.refresh(sb);
      this.sync(sb, overlay);
      return await fn(sb.dir);
    } finally {
      sb.busy = false;
      this.slots.release();
    }
  }

  /** Cheap per-use refresh: pick up project files edited since the last use. */
  private refresh(sb: SandboxState): void {
    const manifestPath = join(sb.dir, '.kurultay-sandbox.json');
    let prev: Manifest;
    try {
      prev = JSON.parse(readFileSync(manifestPath, 'utf8')) as Manifest;
    } catch {
      return this.prepare(sb);
    }
    const now = this.scan();
    let changed = false;
    for (const [rel, sig] of Object.entries(now)) {
      if (prev.files[rel] !== sig) {
        if (!sb.dirty.has(rel)) this.copyFile(rel, sb);
        changed = true;
      }
    }
    for (const rel of Object.keys(prev.files)) {
      if (!(rel in now)) {
        if (!sb.dirty.has(rel)) rmSync(join(sb.dir, rel), { force: true });
        changed = true;
      }
    }
    if (changed) writeFileSync(manifestPath, JSON.stringify({ files: now } satisfies Manifest));
  }

  /** Map sandbox paths in command output back to project paths (so models do not try to open the copy). */
  rewriteOutput(text: string): string {
    let out = text;
    for (const sb of this.sandboxes) out = out.split(sb.dir).join(this.root);
    return out;
  }

  /** Remove all sandboxes from disk. */
  destroy(): void {
    rmSync(this.baseDir, { recursive: true, force: true });
    for (const sb of this.sandboxes) {
      sb.ready = false;
      sb.dirty.clear();
    }
  }
}
