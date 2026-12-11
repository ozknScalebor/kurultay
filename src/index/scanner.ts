import { execFileSync } from 'node:child_process';
import { type Dirent, closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'node:fs';
import { extname, join, relative, sep } from 'node:path';
import { runSteps } from '../util/async.js';

export const LANG_BY_EXT: Record<string, string> = {
  '.c': 'c', '.h': 'c', '.cc': 'cpp', '.cpp': 'cpp', '.cxx': 'cpp', '.hpp': 'cpp', '.hh': 'cpp', '.hxx': 'cpp', '.ipp': 'cpp', '.inl': 'cpp',
  '.java': 'java', '.kt': 'kotlin', '.kts': 'kotlin', '.scala': 'scala', '.cs': 'csharp',
  '.py': 'python', '.pyi': 'python',
  '.js': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript', '.jsx': 'javascript', '.ts': 'typescript', '.tsx': 'typescript', '.mts': 'typescript',
  '.go': 'go', '.rs': 'rust', '.swift': 'swift', '.m': 'objc', '.mm': 'objc',
  '.rb': 'ruby', '.php': 'php', '.lua': 'lua', '.sh': 'shell', '.bash': 'shell', '.ps1': 'powershell',
  '.cmake': 'cmake', '.mk': 'make', '.gradle': 'gradle', '.proto': 'proto', '.sql': 'sql',
  '.yaml': 'yaml', '.yml': 'yaml', '.json': 'json', '.toml': 'toml', '.xml': 'xml', '.ini': 'ini', '.cfg': 'ini',
  '.md': 'markdown', '.rst': 'rst', '.txt': 'text', '.qml': 'qml', '.ui': 'xml', '.dts': 'devicetree', '.dtsi': 'devicetree',
  '.vhd': 'vhdl', '.vhdl': 'vhdl', '.v': 'verilog', '.sv': 'verilog', '.asm': 'asm', '.s': 'asm', '.S': 'asm',
};

const NAME_LANG: Record<string, string> = {
  Makefile: 'make', makefile: 'make', 'CMakeLists.txt': 'cmake', Dockerfile: 'docker', Kconfig: 'kconfig', 'pom.xml': 'xml', 'build.gradle': 'gradle',
};

export const CODE_LANGS = new Set(['c', 'cpp', 'java', 'kotlin', 'scala', 'csharp', 'python', 'javascript', 'typescript', 'go', 'rust', 'swift', 'objc', 'ruby', 'php', 'lua', 'shell', 'qml', 'vhdl', 'verilog', 'proto', 'sql']);

const DEFAULT_IGNORES = [
  '.git', '.hg', '.svn', '.kurultay', 'node_modules', 'bower_components', 'vendor/bundle', 'dist', 'build', 'out', 'target', 'obj',
  '.gradle', '.idea', '.vscode', '__pycache__', '.venv', 'venv', '.tox', '.mypy_cache', '.pytest_cache', 'coverage', '.next', '.cache',
  'cmake-build-debug', 'cmake-build-release', 'CMakeFiles', '.ccls-cache', '.clangd', 'kurultay.config.json',
];

/** folder names of build outputs – and of a project's own folders too (com.acme.build, build/ scripts) */
const OUTPUT_NAMES = new Set(['build', 'out', 'target', 'obj']);

const BINARY_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.ico', '.pdf', '.zip', '.gz', '.tgz', '.xz', '.7z', '.rar', '.jar', '.war', '.class', '.o', '.a', '.so', '.dll', '.exe', '.lib', '.obj', '.bin', '.elf', '.hex', '.woff', '.woff2', '.ttf', '.otf', '.mp3', '.mp4', '.wav', '.avi', '.mov', '.onnx', '.pt', '.gguf', '.safetensors', '.db', '.sqlite', '.pyc', '.lock']);

export interface ScannedFile {
  path: string; // posix relative path
  abs: string;
  lang: string;
  size: number;
  mtimeMs: number;
}

export interface ScanOptions {
  include?: string[];
  exclude?: string[];
  maxFileBytes?: number;
}

/** Convert a simple glob (*, **, ?) to a RegExp over posix paths. */
export function globToRegExp(glob: string): RegExp {
  let g = glob.trim();
  if (!g) return /^$/;
  const anchored = g.startsWith('/');
  if (anchored) g = g.slice(1);
  const dirOnly = g.endsWith('/');
  if (dirOnly) g = g.slice(0, -1);
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') {
        re += '.*';
        i++;
        if (g[i + 1] === '/') i++;
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  const prefix = anchored || g.includes('/') ? '^' : '(^|.*/)';
  return new RegExp(`${prefix}${re}(/.*)?$`);
}

function readGitignore(root: string): RegExp[] {
  const p = join(root, '.gitignore');
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#') && !l.startsWith('!'))
    .map(globToRegExp);
}

export function isProbablyBinary(abs: string): boolean {
  if (BINARY_EXT.has(extname(abs).toLowerCase())) return true;
  let fd: number | undefined;
  try {
    fd = openSync(abs, 'r');
    const buf = Buffer.alloc(8192);
    const n = readSync(fd, buf, 0, buf.length, 0);
    for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
    return false;
  } catch {
    return true;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function langOf(path: string): string | undefined {
  const base = path.split('/').pop() ?? path;
  return NAME_LANG[base] ?? LANG_BY_EXT[extname(base)] ?? LANG_BY_EXT[extname(base).toLowerCase()];
}

function gitListFiles(root: string): string[] | undefined {
  try {
    const out = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: root, maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
    return out.toString('utf8').split('\0').filter(Boolean);
  } catch {
    return undefined;
  }
}

/** List indexable source files under root (git-aware, .gitignore-aware). */
/** Where a scan is: files listed so far, or files checked of the listed ones. */
export interface ScanProgress {
  phase: 'list' | 'check';
  done: number;
  total?: number;
}

/** entries handled between two progress points (the caller may let other work run there) */
export const SCAN_STEP = 500;

export function scanProject(root: string, opts: ScanOptions = {}): ScannedFile[] {
  return runSteps(scanSteps(root, opts));
}

/** The scan in steps: yields its progress every SCAN_STEP entries, returns the files. */
/**
 * One file as a scan would take it (a file the agent just changed): the same rules – the project's
 * include/exclude, a known language, not empty, not too large, not binary. undefined: not indexed.
 */
export function scanOne(root: string, rel: string, opts: ScanOptions = {}): ScannedFile | undefined {
  const path = rel.split(sep).join('/').replace(/^\.\//, '');
  const excludes = [...DEFAULT_IGNORES.map((d) => globToRegExp(d + '/')), ...(opts.exclude ?? []).map(globToRegExp)];
  const includes = (opts.include ?? []).map(globToRegExp);
  if (excludes.some((r) => r.test(path)) || (includes.length && !includes.some((r) => r.test(path)))) return undefined;
  const lang = langOf(path);
  if (!lang) return undefined;
  const abs = join(root, path);
  let st;
  try {
    st = statSync(abs);
  } catch {
    return undefined;
  }
  if (!st.isFile() || st.size === 0 || st.size > (opts.maxFileBytes ?? 512 * 1024) || isProbablyBinary(abs)) return undefined;
  return { path, abs, lang, size: st.size, mtimeMs: st.mtimeMs };
}

export function* scanSteps(root: string, opts: ScanOptions = {}): Generator<ScanProgress, ScannedFile[]> {
  const maxBytes = opts.maxFileBytes ?? 512 * 1024;
  const own = (opts.exclude ?? []).map(globToRegExp);
  const excludes = [...DEFAULT_IGNORES.map((d) => globToRegExp(d + '/')), ...own];
  // a file git lists in a folder named like a build output is the project's own (a Java package
  // com.acme.build, a build/ of scripts): build outputs are in .gitignore, so git does not list them
  const gitExcludes = [...DEFAULT_IGNORES.filter((d) => !OUTPUT_NAMES.has(d)).map((d) => globToRegExp(d + '/')), ...own];
  const includes = (opts.include ?? []).map(globToRegExp);
  let fromGit = false;
  const accept = (rel: string): boolean => {
    if ((fromGit ? gitExcludes : excludes).some((r) => r.test(rel))) return false;
    if (includes.length && !includes.some((r) => r.test(rel))) return false;
    return true;
  };

  const rels: string[] = gitListFiles(root) ?? [];
  fromGit = rels.length > 0;
  if (!rels.length) {
    const ignores = readGitignore(root);
    const dirs = [root];
    let seen = 0;
    while (dirs.length) {
      const dir = dirs.pop()!;
      let entries: Dirent[];
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) {
        const abs = join(dir, e.name);
        const rel = relative(root, abs).split(sep).join('/');
        if (e.isDirectory()) {
          if (DEFAULT_IGNORES.includes(e.name) || ignores.some((r) => r.test(rel + '/'))) continue;
          dirs.push(abs);
        } else if (e.isFile()) {
          if (ignores.some((r) => r.test(rel))) continue;
          rels.push(rel);
        }
        if (++seen % SCAN_STEP === 0) yield { phase: 'list', done: rels.length };
      }
    }
  }

  const out: ScannedFile[] = [];
  let i = 0;
  for (const rel of rels) {
    if (++i % SCAN_STEP === 0) yield { phase: 'check', done: i, total: rels.length };
    if (!accept(rel)) continue;
    const lang = langOf(rel);
    if (!lang) continue;
    const abs = join(root, rel);
    let st;
    try {
      st = statSync(abs);
    } catch {
      continue; // deleted but still in git index
    }
    if (!st.isFile() || st.size === 0 || st.size > maxBytes) continue;
    if (isProbablyBinary(abs)) continue;
    out.push({ path: rel, abs, lang, size: st.size, mtimeMs: st.mtimeMs });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}
