import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';

/**
 * Which languages a change is written in, and which standard or version of each the project
 * builds with (C++17, Java 17): what a review picks its skills by. The version is read from the
 * project's own build files – it is not guessed from the code.
 */

export interface ChangeLanguage {
  /** lowercase name: c, cpp, java, python, typescript, javascript, go, rust, csharp, kotlin, shell, sql, … */
  lang: string;
  /** how it is shown: "C++", "Java" */
  label: string;
  /** changed files of this language */
  files: number;
  /** the standard or version the project builds with, when its build files say it: "17", "20", "8" */
  version?: string;
  /** where the version was read ("CMakeLists.txt", "pom.xml") */
  from?: string;
}

const BY_EXT: Record<string, [string, string]> = {
  '.c': ['c', 'C'],
  '.h': ['c', 'C'],
  '.cc': ['cpp', 'C++'],
  '.cpp': ['cpp', 'C++'],
  '.cxx': ['cpp', 'C++'],
  '.c++': ['cpp', 'C++'],
  '.hh': ['cpp', 'C++'],
  '.hpp': ['cpp', 'C++'],
  '.hxx': ['cpp', 'C++'],
  '.h++': ['cpp', 'C++'],
  '.ipp': ['cpp', 'C++'],
  '.tpp': ['cpp', 'C++'],
  '.inl': ['cpp', 'C++'],
  '.java': ['java', 'Java'],
  '.kt': ['kotlin', 'Kotlin'],
  '.kts': ['kotlin', 'Kotlin'],
  '.py': ['python', 'Python'],
  '.ts': ['typescript', 'TypeScript'],
  '.tsx': ['typescript', 'TypeScript'],
  '.mts': ['typescript', 'TypeScript'],
  '.js': ['javascript', 'JavaScript'],
  '.jsx': ['javascript', 'JavaScript'],
  '.mjs': ['javascript', 'JavaScript'],
  '.cjs': ['javascript', 'JavaScript'],
  '.go': ['go', 'Go'],
  '.rs': ['rust', 'Rust'],
  '.cs': ['csharp', 'C#'],
  '.sh': ['shell', 'Shell'],
  '.bash': ['shell', 'Shell'],
  '.ps1': ['powershell', 'PowerShell'],
  '.sql': ['sql', 'SQL'],
  '.qml': ['qml', 'QML'],
  '.cmake': ['cmake', 'CMake'],
};

/** The language of a file by its name; undefined for what is not code (documents, data, images). */
export function languageOf(path: string): { lang: string; label: string } | undefined {
  const base = path.split('/').pop() ?? path;
  if (base === 'CMakeLists.txt') return { lang: 'cmake', label: 'CMake' };
  const hit = BY_EXT[extname(base).toLowerCase()];
  return hit ? { lang: hit[0], label: hit[1] } : undefined;
}

const read = (file: string, max = 400_000): string => {
  try {
    if (statSync(file).size > max * 4) return '';
    return readFileSync(file, 'utf8').slice(0, max);
  } catch {
    return '';
  }
};

/** A C++ standard as its two digits: "c++17", "gnu++2a", "cxx_std_20", "stdcpp17" → "17", "20". */
export function cppStandard(raw: string): string | undefined {
  const m = /(98|03|0x|11|1y|14|1z|17|2a|20|2b|23|2c|26)\b/i.exec(raw.replace(/^(?:gnu|c)\+\+|^cxx_std_|^stdcpp|^c\+\+/i, ''));
  if (!m) return undefined;
  return ({ '0x': '11', '1y': '14', '1z': '17', '2a': '20', '2b': '23', '2c': '26' } as Record<string, string>)[m[1]!.toLowerCase()] ?? m[1]!;
}

/** A Java version as one number: "1.8" → "8", "17" → "17", "JavaSE-11" → "11". */
export function javaVersion(raw: string): string | undefined {
  const m = /(?:^|[^\d.])(?:1\.)?(\d{1,2})(?:\.\d+)*\s*$/.exec(raw.trim()) ?? /(?:1\.)?(\d{1,2})/.exec(raw);
  const n = m ? Number(m[1]) : NaN;
  return n >= 5 && n <= 99 ? String(n) : undefined;
}

type Found = { version: string; from: string } | undefined;

/** The highest standard a file's text asks for, by the patterns of the build system. */
function cppIn(text: string): string | undefined {
  const found: string[] = [];
  const res = [
    /CMAKE_CXX_STANDARD\s+["']?(\w+)/gi,
    /\bCXX_STANDARD\s+["']?(\w+)/gi,
    /cxx_std_(\w+)/gi,
    /[-/]std[=:](?:gnu|c)\+\+(\w+)/gi,
    /cpp_std\s*=\s*['"]?(?:gnu|c)\+\+(\w+)/gi,
    /<LanguageStandard>stdcpp(\w+)</gi,
    /"CMAKE_CXX_STANDARD"\s*:\s*"?(\w+)/gi,
    /compiler\.cppstd\s*=\s*(?:gnu)?(\w+)/gi,
    /\bcxx_std\s*=\s*["']?(?:gnu|c)\+\+(\w+)/gi,
  ];
  for (const re of res) for (const m of text.matchAll(re)) found.push(m[1]!);
  const years = found.map((f) => cppStandard(f)).filter((v): v is string => !!v);
  return years.sort((a, b) => standardOrder('cpp', b) - standardOrder('cpp', a))[0];
}

function cIn(text: string): string | undefined {
  const m = /CMAKE_C_STANDARD\s+["']?(\d+)/i.exec(text) ?? /\bC_STANDARD\s+["']?(\d+)/i.exec(text) ?? /[-/]std[=:](?:gnu|c)(\d{2})\b/i.exec(text);
  return m?.[1];
}

function javaIn(file: string, text: string): string | undefined {
  const base = file.split(/[\\/]/).pop() ?? '';
  const pick = (...res: RegExp[]): string | undefined => {
    for (const re of res) {
      const m = re.exec(text);
      // a property reference (${java.version}) is not a version
      if (m && !m[1]!.includes('$')) {
        const v = javaVersion(m[1]!);
        if (v) return v;
      }
    }
    return undefined;
  };
  if (base === 'pom.xml') return pick(/<maven\.compiler\.release>([^<]+)</, /<release>([^<]+)</, /<maven\.compiler\.source>([^<]+)</, /<java\.version>([^<]+)</, /<source>([^<]+)</, /<maven\.compiler\.target>([^<]+)</, /<target>([^<]+)</);
  if (/^build\.gradle(\.kts)?$/.test(base)) return pick(/JavaLanguageVersion\.of\(\s*(\d+)/, /sourceCompatibility\s*=?\s*(?:JavaVersion\.VERSION_)?['"]?([\d._]+)/, /\bjvmToolchain\(\s*(\d+)/, /targetCompatibility\s*=?\s*(?:JavaVersion\.VERSION_)?['"]?([\d._]+)/);
  if (base === 'MANIFEST.MF') return pick(/Bundle-RequiredExecutionEnvironment:\s*(?:JavaSE|J2SE)-([\d.]+)/);
  if (base === '.java-version') return pick(/^\s*([\d.]+)/);
  if (base === '.classpath') return pick(/JavaSE-([\d.]+)/);
  if (/^org\.eclipse\.jdt\.core\.prefs$/.test(base)) return pick(/compiler\.source=([\d.]+)/, /compiler\.compliance=([\d.]+)/);
  return undefined;
}

const CPP_FILES = ['CMakeLists.txt', 'CMakePresets.json', 'meson.build', 'Makefile', 'makefile', 'GNUmakefile', 'conanfile.txt', 'conanfile.py', 'BUILD.bazel', '.bazelrc', 'compile_flags.txt'];
const JAVA_FILES = ['pom.xml', 'build.gradle', 'build.gradle.kts', '.java-version', '.classpath', 'META-INF/MANIFEST.MF', '.settings/org.eclipse.jdt.core.prefs'];

/** Build files to look at for a changed file: the ones beside it and in every folder above it, nearest first, then the project's top folder's own sub-project files. */
function candidates(root: string, changed: string[], names: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (rel: string) => {
    if (seen.has(rel)) return;
    seen.add(rel);
    if (existsSync(join(root, rel))) out.push(rel);
  };
  for (const f of changed) {
    let dir = dirname(f).replace(/\\/g, '/');
    for (let depth = 0; depth < 12; depth++) {
      for (const n of names) add(dir === '.' ? n : `${dir}/${n}`);
      if (dir === '.' || !dir) break;
      dir = dirname(dir);
    }
  }
  // *.vcxproj beside the changed files and at the top (Visual Studio projects carry the standard themselves)
  for (const d of new Set(['.', ...changed.map((f) => dirname(f).replace(/\\/g, '/'))])) {
    try {
      for (const e of readdirSync(join(root, d))) if (/\.(vcxproj|props|pro|pri)$/i.test(e)) add(d === '.' ? e : `${d}/${e}`);
    } catch {
      /* no such folder in this version */
    }
  }
  return out;
}

/** The standard or version of a language, from the build files nearest to the changed files. */
export function versionOf(root: string, lang: string, changed: string[]): Found {
  if (lang === 'cpp' || lang === 'c') {
    for (const rel of candidates(root, changed, CPP_FILES)) {
      const v = (lang === 'cpp' ? cppIn : cIn)(read(join(root, rel)));
      if (v) return { version: v, from: rel };
    }
    return undefined;
  }
  if (lang === 'java' || lang === 'kotlin') {
    for (const rel of candidates(root, changed, JAVA_FILES)) {
      const v = javaIn(rel, read(join(root, rel)));
      if (v) return { version: v, from: rel };
    }
    return undefined;
  }
  if (lang === 'python') {
    for (const rel of candidates(root, changed, ['pyproject.toml', 'setup.cfg', '.python-version'])) {
      const t = read(join(root, rel));
      const m = /requires-python\s*=\s*["'][^\d]*([\d.]+)/.exec(t) ?? /python_requires\s*=\s*[^\d\n]*([\d.]+)/.exec(t) ?? (rel.endsWith('.python-version') ? /^\s*([\d.]+)/.exec(t) : null);
      if (m) return { version: m[1]!.split('.').slice(0, 2).join('.'), from: rel };
    }
  }
  return undefined;
}

const CPP_SOURCE = /\.(cc|cpp|cxx|c\+\+|hh|hpp|hxx|h\+\+|ipp|tpp)$/i;
const CPP_MARKS = /^\s*(?:class|namespace|template\s*<|using\s+\w|enum\s+class|constexpr|public:|private:|protected:)\b|\bstd::|^\s*#\s*include\s*<(?:[a-z_]+)>/m;

/**
 * Is a .h file a C++ header? true when its text is C++ (classes, namespaces, templates, std::,
 * a standard header without ".h"), or a C++ source of the same name or any C++ file stands in
 * its folder; false when a .c file of the same name or only C sources stand there; undefined
 * when nothing says.
 */
function cppHeader(root: string, rel: string): boolean | undefined {
  const text = read(join(root, rel), 200_000).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
  if (CPP_MARKS.test(text)) return true;
  const dir = dirname(join(root, rel));
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return undefined;
  }
  const stem = (rel.split('/').pop() ?? '').replace(/\.h$/i, '').toLowerCase();
  const twin = names.filter((n) => n.toLowerCase().replace(/\.[^.]+$/, '') === stem);
  if (twin.some((n) => CPP_SOURCE.test(n))) return true;
  if (twin.some((n) => /\.c$/i.test(n))) return false;
  if (names.some((n) => CPP_SOURCE.test(n))) return true;
  if (names.some((n) => /\.c$/i.test(n))) return false;
  return undefined;
}

/** The languages of a list of changed files, most files first, each with the version its build files give. */
export function detectLanguages(root: string, changed: string[]): ChangeLanguage[] {
  const by = new Map<string, { label: string; files: string[] }>();
  for (const f of changed) {
    const l = languageOf(f);
    if (!l) continue;
    const e = by.get(l.lang) ?? { label: l.label, files: [] };
    e.files.push(f);
    by.set(l.lang, e);
  }
  // a .h file is a C or a C++ header: what it says itself, then what stands beside it
  const c = by.get('c');
  if (c) {
    const onlyHeaders = c.files.every((f) => f.toLowerCase().endsWith('.h'));
    const moved = c.files.filter((f) => f.toLowerCase().endsWith('.h') && (cppHeader(root, f) ?? (onlyHeaders && by.has('cpp'))));
    if (moved.length) {
      const cpp = by.get('cpp') ?? { label: 'C++', files: [] };
      cpp.files.push(...moved);
      by.set('cpp', cpp);
      c.files = c.files.filter((f) => !moved.includes(f));
      if (!c.files.length) by.delete('c');
    }
  }
  return [...by.entries()]
    .map(([lang, e]) => {
      const v = versionOf(root, lang, e.files);
      return { lang, label: e.label, files: e.files.length, ...(v ? { version: v.version, from: v.from } : {}) };
    })
    .sort((a, b) => b.files - a.files || a.lang.localeCompare(b.lang));
}

/** A version as a number that orders: C++ standards by their year (98 before 03 before 11), everything else as written. */
export function standardOrder(lang: string, version: string): number {
  const n = Number(version.split('.').slice(0, 2).join('.'));
  if (!Number.isFinite(n)) return NaN;
  if (lang === 'cpp' || lang === 'c') return n >= 80 ? 1900 + n : 2000 + n;
  return n;
}

/**
 * Does a version satisfy a skill's `standard:`? ">=17", "<=14", ">11", "<20", "11-17" (both
 * ends in), "17" or "=17". An unknown version satisfies everything (the skill stays a candidate);
 * a constraint that cannot be read is no constraint.
 */
export function satisfies(lang: string, version: string | undefined, constraint: string | undefined): boolean {
  if (!constraint?.trim() || !version) return true;
  const v = standardOrder(lang, lang === 'java' ? (javaVersion(version) ?? version) : version);
  if (Number.isNaN(v)) return true;
  const norm = (x: string) => standardOrder(lang, lang === 'cpp' ? (cppStandard(x) ?? x) : lang === 'java' ? (javaVersion(x) ?? x) : x);
  return constraint.split(/[,;]|\s+and\s+/i).every((part) => {
    const c = part.trim().replace(/^c\+\+|^java\s*/i, '');
    if (!c) return true;
    const range = /^([\w.]+)\s*(?:-|\.\.|–)\s*([\w.]+)$/.exec(c);
    if (range) {
      const lo = norm(range[1]!);
      const hi = norm(range[2]!);
      return Number.isNaN(lo) || Number.isNaN(hi) || (v >= lo && v <= hi);
    }
    const m = /^(>=|<=|>|<|==?|)\s*([\w.]+)\+?$/.exec(c);
    if (!m) return true;
    const x = norm(m[2]!);
    if (Number.isNaN(x)) return true;
    const op = c.endsWith('+') && !m[1] ? '>=' : m[1];
    return op === '>=' ? v >= x : op === '<=' ? v <= x : op === '>' ? v > x : op === '<' ? v < x : v === x;
  });
}
