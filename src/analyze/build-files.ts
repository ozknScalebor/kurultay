import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * What the project's own build files say about a variable of a build command, for every common
 * build system: where the variable goes in the command (a Maven profile, a CMake preset or cache
 * variable, a Make target, a Meson option, a .NET configuration, an npm script…), the values the
 * project offers there, its default, and the one meant for this operating system. Read offline,
 * without running anything.
 */

export type VarKind =
  | 'maven-profile'
  | 'maven-property'
  | 'gradle-property'
  | 'cmake-preset'
  | 'cmake-cache'
  | 'build-type'
  | 'make-target'
  | 'meson-option'
  | 'msbuild-property'
  | 'dotnet-configuration'
  | 'dotnet-platform'
  | 'npm-script'
  | 'cargo-profile'
  | 'cargo-features'
  | 'tox-env';

export interface VarContext {
  kind: VarKind;
  /** the property / option / cache variable the value is given to (-Dname=$X…) */
  name?: string;
  /** the command it was found in */
  command: string;
}

export interface Choices {
  /** the values the project offers (empty: any value; then only `default` can be taken) */
  values: string[];
  /** the project's own default */
  default?: string;
  /** the one meant for this OS (or the usual choice: Release, build) */
  preferred?: string;
  /** where they come from (for the log and the model) */
  from: string;
  /** what the build files say, for a model */
  context: string;
}

const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A reference to the variable in a command, in any CI syntax: $X ${X} $(X) %X% $env:X ${{ … .X }} $[[ inputs.X ]]. */
export function refOf(name: string): string {
  const n = esc(name);
  return `(?:\\$\\{${n}(?:[:]?[-=][^}]*)?\\}|\\$\\(${n}\\)|%${n}%|\\$env:${n}\\b|\\$\\{\\{\\s*\\w+\\.${n}\\s*\\}\\}|\\$\\[\\[\\s*inputs\\.${n}\\s*\\]\\]|\\$${n}\\b)`;
}

const TOOLS: Array<{ tool: RegExp; rules: Array<[kind: VarKind, re: (ref: string) => RegExp]> }> = [
  {
    tool: /(?:^|[\s&;(])(?:\.\/)?mvnw?(?:\.cmd)?\s/,
    rules: [
      ['maven-profile', (r) => new RegExp(`(?:\\s-P\\s*|--activate-profiles[=\\s]+)["']?[\\w.,-]*${r}`)],
      ['maven-property', (r) => new RegExp(`\\s-D([\\w.-]+)=["']?${r}`)],
    ],
  },
  {
    tool: /(?:^|[\s&;(])(?:\.\/)?gradlew?(?:\.bat)?\s/,
    rules: [['gradle-property', (r) => new RegExp(`\\s-P([\\w.-]+)=["']?${r}`)]],
  },
  {
    tool: /(?:^|[\s&;(])cmake\s/,
    rules: [
      ['cmake-preset', (r) => new RegExp(`--preset[=\\s]+["']?${r}`)],
      ['build-type', (r) => new RegExp(`(?:-DCMAKE_BUILD_TYPE(?::\\w+)?=|--config[=\\s]+)["']?${r}`)],
      ['cmake-cache', (r) => new RegExp(`\\s-D([\\w.-]+)(?::\\w+)?=["']?${r}`)],
    ],
  },
  {
    tool: /(?:^|[\s&;(])(?:ctest)\s/,
    rules: [
      ['cmake-preset', (r) => new RegExp(`--preset[=\\s]+["']?${r}`)],
      ['build-type', (r) => new RegExp(`(?:-C|--build-config)[=\\s]+["']?${r}`)],
    ],
  },
  {
    tool: /(?:^|[\s&;(])(?:g?make|ninja)(?:\s|$)/,
    rules: [['make-target', (r) => new RegExp(`(?:g?make|ninja)(?:\\s+-[\\w-]+(?:\\s+\\S+)?)*\\s+(?:[\\w-]+\\s+)*["']?${r}`)]],
  },
  {
    tool: /(?:^|[\s&;(])meson\s/,
    rules: [
      ['build-type', (r) => new RegExp(`--buildtype[=\\s]+["']?${r}`)],
      ['meson-option', (r) => new RegExp(`\\s-D([\\w.-]+)=["']?${r}`)],
    ],
  },
  {
    tool: /(?:^|[\s&;(])(?:dotnet|msbuild)(?:\.exe)?\s/i,
    rules: [
      ['dotnet-configuration', (r) => new RegExp(`(?:\\s-c|--configuration|[-/]p(?:roperty)?:Configuration=)[=\\s]*["']?${r}`, 'i')],
      ['dotnet-platform', (r) => new RegExp(`[-/]p(?:roperty)?:Platform=["']?${r}`, 'i')],
      ['msbuild-property', (r) => new RegExp(`[-/]p(?:roperty)?:([\\w.]+)=["']?${r}`, 'i')],
    ],
  },
  {
    tool: /(?:^|[\s&;(])(?:npm|yarn|pnpm)\s/,
    rules: [['npm-script', (r) => new RegExp(`(?:npm|pnpm)\\s+(?:run(?:-script)?\\s+)["']?${r}|yarn\\s+(?:run\\s+)?["']?${r}`)]],
  },
  {
    tool: /(?:^|[\s&;(])cargo\s/,
    rules: [
      ['cargo-profile', (r) => new RegExp(`--profile[=\\s]+["']?${r}`)],
      ['cargo-features', (r) => new RegExp(`(?:--features|-F)[=\\s]+["']?[\\w,-]*${r}`)],
    ],
  },
  {
    tool: /(?:^|[\s&;(])(?:tox|nox)\s/,
    rules: [['tox-env', (r) => new RegExp(`\\s-e[=\\s]*["']?[\\w,-]*${r}`)]],
  },
];

/** Where the variable goes in the build commands (undefined: in none the build files can say something about). */
export function contextOf(name: string, commands: string[]): VarContext | undefined {
  const ref = refOf(name);
  for (const command of commands) {
    for (const t of TOOLS) {
      if (!t.tool.test(` ${command}`)) continue;
      for (const [kind, make] of t.rules) {
        const m = make(ref).exec(` ${command}`);
        if (!m) continue;
        const prop = m[1];
        // -DCMAKE_BUILD_TYPE / -p:Configuration are the build type, not any property
        if ((kind === 'cmake-cache' || kind === 'meson-option') && prop && /^(CMAKE_BUILD_TYPE|buildtype)$/i.test(prop)) return { kind: 'build-type', command };
        if (kind === 'msbuild-property' && prop && /^configuration$/i.test(prop)) return { kind: 'dotnet-configuration', command };
        return { kind, ...(prop ? { name: prop } : {}), command };
      }
    }
  }
  return undefined;
}

// ---------- reading the build files ----------

const SKIP = new Set(['node_modules', '.git', 'target', '.kurultay', 'build', 'out', 'bin', 'obj', 'dist', '.gradle', 'vendor', '__pycache__', '.venv', 'venv']);

/** The project's files with one of these names, the root first (up to three levels, at most 40). */
export function findFiles(root: string, names: RegExp, maxDepth = 3): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (out.length >= 40 || depth > maxDepth) return;
    let entries: string[];
    try {
      entries = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const n of entries) if (names.test(n) && out.length < 40) out.push(relative(root, join(dir, n)).replace(/\\/g, '/'));
    for (const n of entries) {
      if (n.startsWith('.') || SKIP.has(n)) continue;
      try {
        if (statSync(join(dir, n)).isDirectory()) walk(join(dir, n), depth + 1);
      } catch {
        /* gone */
      }
    }
  };
  walk(root, 0);
  return out;
}

const read = (root: string, f: string) => {
  try {
    return readFileSync(join(root, f), 'utf8');
  } catch {
    return '';
  }
};

const uniq = (xs: string[]) => [...new Set(xs.filter(Boolean))];

export interface MavenProfile {
  id: string;
  file: string;
  /** its <activation> block, made one line (os family, property…) */
  activation: string;
}

/** pom.xml files of the project: the root one and those of its modules. */
export const pomFiles = (root: string) => findFiles(root, /^pom\.xml$/);

/** The profiles of the project's pom.xml files (id, activation). */
export function mavenProfiles(root: string, files = pomFiles(root)): MavenProfile[] {
  const out: MavenProfile[] = [];
  for (const f of files) {
    for (const m of read(root, f).matchAll(/<profile>([\s\S]*?)<\/profile>/g)) {
      const id = /<id>\s*([^<\s]+)\s*<\/id>/.exec(m[1])?.[1];
      if (!id || out.some((p) => p.id === id)) continue;
      out.push({ id, file: f, activation: (/<activation>([\s\S]*?)<\/activation>/.exec(m[1])?.[1] ?? '').replace(/\s+/g, ' ').trim() });
    }
  }
  return out;
}

const OS_WORDS: Record<string, RegExp> = { win32: /win|windows|msvc|vs20|visual/i, linux: /linux|lnx|unix|gcc|posix/i, darwin: /mac|darwin|osx|apple/i };
const OS_NAME: Record<string, string> = { win32: 'Windows', linux: 'Linux', darwin: 'Darwin' };

/** The one value named for this OS, if exactly one is. */
function forOs(values: string[], platform: NodeJS.Platform): string | undefined {
  const re = OS_WORDS[platform];
  const hits = re ? values.filter((v) => re.test(v)) : [];
  return hits.length === 1 ? hits[0] : undefined;
}

/** The first of these names the project offers (case kept as the project writes it). */
const first = (values: string[], wanted: string[]) => wanted.map((w) => values.find((v) => v.toLowerCase() === w)).find(Boolean);

/** A tag's own value in XML files (<name>value</name>), the first that is not itself a variable. */
function xmlValue(root: string, files: string[], name: string): { value: string; file: string } | undefined {
  for (const f of files) {
    const v = new RegExp(`<${esc(name)}(?:\\s[^>]*)?>([^<]+)</${esc(name)}>`).exec(read(root, f))?.[1]?.trim();
    if (v && !/^\$|\$\(/.test(v)) return { value: v, file: f };
  }
  return undefined;
}

/** CMakePresets.json / CMakeUserPresets.json: the presets (not hidden) with their cache variables and OS condition. */
function cmakePresets(root: string): Array<{ name: string; file: string; kind: string; host?: string; cache: Record<string, string> }> {
  const out: Array<{ name: string; file: string; kind: string; host?: string; cache: Record<string, string> }> = [];
  for (const f of findFiles(root, /^CMake(User)?Presets\.json$/, 1)) {
    let j: Record<string, unknown>;
    try {
      j = JSON.parse(read(root, f)) as Record<string, unknown>;
    } catch {
      continue;
    }
    for (const kind of ['configurePresets', 'buildPresets', 'testPresets']) {
      for (const p of (j[kind] as Array<Record<string, unknown>> | undefined) ?? []) {
        if (typeof p.name !== 'string' || p.hidden === true) continue;
        const cond = p.condition as { lhs?: string; rhs?: string; type?: string } | undefined;
        const host = cond && /hostSystemName/.test(String(cond.lhs ?? '')) && cond.type === 'equals' ? String(cond.rhs) : undefined;
        const cache = Object.fromEntries(Object.entries((p.cacheVariables as Record<string, unknown>) ?? {}).map(([k, v]) => [k, typeof v === 'object' && v ? String((v as { value?: unknown }).value ?? '') : String(v)]));
        out.push({ name: p.name, file: f, kind, ...(host ? { host } : {}), cache });
      }
    }
  }
  return out;
}

/** The values the project's build files offer for the variable, with its default and the one for this OS. */
export function choicesFor(root: string, ctx: VarContext, platform: NodeJS.Platform = process.platform): Choices | undefined {
  switch (ctx.kind) {
    case 'maven-profile': {
      const profiles = mavenProfiles(root);
      if (!profiles.length) return undefined;
      const family = platform === 'win32' ? /<family>\s*windows\s*<\/family>/i : platform === 'darwin' ? /<family>\s*mac\s*<\/family>/i : /<family>\s*(unix|linux)\s*<\/family>/i;
      const byOs = profiles.filter((x) => family.test(x.activation));
      const values = profiles.map((x) => x.id);
      return {
        values,
        preferred: byOs.length === 1 ? byOs[0].id : forOs(values, platform),
        from: `the Maven profiles of ${uniq(profiles.map((x) => x.file)).join(', ')}`,
        context: profiles.map((x) => `- ${x.id} (${x.file})${x.activation ? ` activation: ${x.activation.slice(0, 200)}` : ''}`).join('\n'),
      };
    }
    case 'maven-property': {
      const v = xmlValue(root, pomFiles(root), ctx.name!);
      return v ? { values: [], default: v.value, from: `property ${ctx.name} in ${v.file}`, context: `<${ctx.name}>${v.value}</${ctx.name}> in ${v.file}` } : undefined;
    }
    case 'gradle-property': {
      for (const f of findFiles(root, /^gradle\.properties$/, 2)) {
        const v = new RegExp(`^\\s*${esc(ctx.name!)}\\s*[=:]\\s*(.+?)\\s*$`, 'm').exec(read(root, f))?.[1];
        if (v) return { values: [], default: v, from: `${ctx.name} in ${f}`, context: `${ctx.name}=${v} in ${f}` };
      }
      return undefined;
    }
    case 'cmake-preset': {
      const presets = cmakePresets(root).filter((p) => (/--build/.test(ctx.command) ? p.kind === 'buildPresets' : /ctest/.test(ctx.command) ? p.kind === 'testPresets' : p.kind === 'configurePresets'));
      if (!presets.length) return undefined;
      const values = uniq(presets.map((p) => p.name));
      const byHost = presets.filter((p) => p.host === OS_NAME[platform]);
      const named = forOs(values, platform);
      const osPick = byHost.length === 1 ? byHost[0].name : named;
      // several for this OS: the release one of them
      const release = values.filter((v) => /release/i.test(v) && (!OS_WORDS[platform] || OS_WORDS[platform].test(v) || !values.some((x) => OS_WORDS[platform].test(x))));
      return {
        values,
        preferred: osPick ?? (release.length === 1 ? release[0] : undefined),
        from: `the CMake presets of ${uniq(presets.map((p) => p.file)).join(', ')}`,
        context: presets.map((p) => `- ${p.name}${p.host ? ` (only on ${p.host})` : ''}${Object.keys(p.cache).length ? ` cache: ${Object.entries(p.cache).map(([k, v]) => `${k}=${v}`).join(' ').slice(0, 160)}` : ''}`).join('\n'),
      };
    }
    case 'cmake-cache': {
      const lists = findFiles(root, /^(CMakeLists\.txt|.*\.cmake)$/);
      for (const f of lists) {
        const text = read(root, f);
        const opt = new RegExp(`\\boption\\s*\\(\\s*${esc(ctx.name!)}\\s+"[^"]*"\\s+(ON|OFF)\\b`, 'i').exec(text);
        if (opt) return { values: ['ON', 'OFF'], default: opt[1].toUpperCase(), from: `option ${ctx.name} in ${f}`, context: opt[0] };
        const set = new RegExp(`\\bset\\s*\\(\\s*${esc(ctx.name!)}\\s+"?([^"\\s)]+)"?\\s+CACHE\\b[^)]*\\)`, 'i').exec(text);
        if (set) {
          const strings = new RegExp(`set_property\\s*\\(\\s*CACHE\\s+${esc(ctx.name!)}\\s+PROPERTY\\s+STRINGS\\s+([^)]+)\\)`, 'i').exec(text)?.[1];
          const values = strings ? strings.split(/\s+/).map((s) => s.replace(/"/g, '')).filter(Boolean) : [];
          return { values, default: set[1], from: `cache variable ${ctx.name} in ${f}`, context: `${set[0]}${strings ? `\nchoices: ${values.join(' ')}` : ''}` };
        }
      }
      const inPresets = uniq(cmakePresets(root).map((p) => p.cache[ctx.name!]).filter((v): v is string => !!v));
      return inPresets.length ? { values: inPresets, default: inPresets.length === 1 ? inPresets[0] : undefined, from: `the CMake presets (${ctx.name})`, context: `${ctx.name} in the presets: ${inPresets.join(', ')}` } : undefined;
    }
    case 'build-type': {
      const meson = /meson/.test(ctx.command);
      const values = meson ? ['plain', 'debug', 'debugoptimized', 'release', 'minsize'] : ['Debug', 'Release', 'RelWithDebInfo', 'MinSizeRel'];
      let def: string | undefined;
      for (const f of findFiles(root, /^(CMakeLists\.txt|meson\.build)$/, 1)) {
        def ??= /set\s*\(\s*CMAKE_BUILD_TYPE\s+"?(\w+)"?/i.exec(read(root, f))?.[1] ?? /buildtype\s*=\s*'?(\w+)'?/.exec(read(root, f))?.[1];
      }
      // the project's own build type first; else the usual one for a check: Release
      return { values, ...(def ? { default: def } : { preferred: meson ? 'release' : 'Release' }), from: def ? `the build type in the project (${def})` : 'the usual build types', context: `build types: ${values.join(', ')}${def ? `; the project sets ${def}` : ''}` };
    }
    case 'make-target': {
      for (const f of findFiles(root, /^(GNUmakefile|Makefile|makefile|build\.ninja)$/, 1)) {
        const text = read(root, f);
        const targets = uniq([...text.matchAll(/^([A-Za-z0-9_][\w./-]*)\s*:(?!=)/gm)].map((m) => m[1]).filter((t) => !t.includes('%') && !t.startsWith('.')));
        if (!targets.length) continue;
        return { values: targets, default: targets[0], preferred: first(targets, ['all', 'build']), from: `the targets of ${f}`, context: `targets of ${f}: ${targets.slice(0, 40).join(', ')}` };
      }
      return undefined;
    }
    case 'meson-option': {
      for (const f of findFiles(root, /^(meson_options\.txt|meson\.options)$/, 2)) {
        const m = new RegExp(`option\\s*\\(\\s*'${esc(ctx.name!)}'([^)]*)\\)`).exec(read(root, f));
        if (!m) continue;
        const choices = /choices\s*:\s*\[([^\]]*)\]/.exec(m[1])?.[1];
        const values = choices ? [...choices.matchAll(/'([^']*)'/g)].map((x) => x[1]) : /type\s*:\s*'boolean'/.test(m[1]) ? ['true', 'false'] : [];
        const def = /value\s*:\s*'?([^',)\s]+)'?/.exec(m[1])?.[1];
        return { values, ...(def ? { default: def } : {}), from: `option ${ctx.name} in ${f}`, context: m[0] };
      }
      return undefined;
    }
    case 'dotnet-configuration':
    case 'dotnet-platform': {
      const sln = findFiles(root, /\.sln$/, 1);
      const pairs = uniq(sln.flatMap((f) => [...read(root, f).matchAll(/^\s*([^|\s=][^|=]*)\|([^=\s][^=]*?)\s*=\s*\1\|\2\s*$/gm)].map((m) => `${m[1].trim()}|${m[2].trim()}`)));
      const configs = uniq(pairs.map((p) => p.split('|')[0]));
      const platforms = uniq(pairs.map((p) => p.split('|')[1]));
      if (ctx.kind === 'dotnet-configuration') {
        const values = configs.length ? configs : ['Debug', 'Release'];
        return { values, preferred: first(values, ['release']), from: sln.length ? `the configurations of ${sln.join(', ')}` : 'the usual .NET configurations', context: `configurations: ${values.join(', ')}` };
      }
      if (!platforms.length) return undefined;
      return { values: platforms, preferred: first(platforms, ['any cpu', 'x64']), from: `the platforms of ${sln.join(', ')}`, context: `platforms: ${platforms.join(', ')}` };
    }
    case 'msbuild-property': {
      const v = xmlValue(root, findFiles(root, /\.(csproj|vbproj|fsproj|vcxproj|props|targets)$/), ctx.name!);
      return v ? { values: [], default: v.value, from: `${ctx.name} in ${v.file}`, context: `<${ctx.name}>${v.value}</${ctx.name}> in ${v.file}` } : undefined;
    }
    case 'npm-script': {
      let scripts: Record<string, string> = {};
      try {
        scripts = (JSON.parse(read(root, 'package.json')) as { scripts?: Record<string, string> }).scripts ?? {};
      } catch {
        return undefined;
      }
      const values = Object.keys(scripts);
      if (!values.length) return undefined;
      return { values, preferred: first(values, ['build', 'test']), from: 'the scripts of package.json', context: values.map((k) => `- ${k}: ${scripts[k]}`).join('\n').slice(0, 2000) };
    }
    case 'cargo-profile':
    case 'cargo-features': {
      const text = read(root, 'Cargo.toml');
      if (!text) return undefined;
      if (ctx.kind === 'cargo-profile') {
        const values = uniq(['release', 'dev', ...[...text.matchAll(/^\[profile\.([\w-]+)\]/gm)].map((m) => m[1])]);
        return { values, preferred: 'release', from: 'the profiles of Cargo.toml', context: `profiles: ${values.join(', ')}` };
      }
      const block = /^\[features\]([\s\S]*?)(?:^\[|$(?![\s\S]))/m.exec(text)?.[1] ?? '';
      const values = [...block.matchAll(/^\s*([\w-]+)\s*=/gm)].map((m) => m[1]);
      return values.length ? { values, preferred: first(values, ['default']), from: 'the features of Cargo.toml', context: `features: ${values.join(', ')}` } : undefined;
    }
    case 'tox-env': {
      const ini = read(root, 'tox.ini');
      const list = /^\s*envlist\s*=\s*([^\n]+(?:\n[ \t]+[^\n]+)*)/m.exec(ini)?.[1];
      const values = list ? list.split(/[\s,]+/).filter(Boolean) : [];
      return values.length ? { values, default: values[0], from: 'the envlist of tox.ini', context: `envs: ${values.join(', ')}` } : undefined;
    }
  }
  return undefined;
}

/** The value to take without asking: the one for this OS, the project's default, the only one offered. */
export function pickChoice(c: Choices): string | undefined {
  return c.preferred ?? c.default ?? (c.values.length === 1 ? c.values[0] : undefined);
}

/** Is a value acceptable for these choices (one the project offers, or any when it lists none)? */
export function allowed(c: Choices, v: string): boolean {
  return c.values.length ? c.values.includes(v) : v === c.default;
}

export const KIND_TEXT: Record<VarKind, string> = {
  'maven-profile': 'the Maven profile',
  'maven-property': 'a Maven property',
  'gradle-property': 'a Gradle property',
  'cmake-preset': 'the CMake preset',
  'cmake-cache': 'a CMake cache variable',
  'build-type': 'the build type',
  'make-target': 'the Make/Ninja target',
  'meson-option': 'a Meson option',
  'msbuild-property': 'an MSBuild property',
  'dotnet-configuration': 'the .NET configuration',
  'dotnet-platform': 'the .NET platform',
  'npm-script': 'the npm script',
  'cargo-profile': 'the Cargo profile',
  'cargo-features': 'the Cargo features',
  'tox-env': 'the tox environment',
};

// ---------- the build system itself (no command given anywhere) ----------

export interface DetectedBuild {
  build: string;
  test: string;
  /** the build file the commands come from */
  source: string;
}

/**
 * Build and test commands from the project's build system when nothing else gives them (no
 * configuration, no build skill, nothing runnable in the CI pipeline): CMake (with its presets
 * when it has them: the one for this OS), Maven, Gradle, Meson, .NET, Cargo, Go, npm, pytest,
 * Make. The commands are only a starting point: when they do not build the project here (also
 * without any change), the build/test step is skipped.
 */
export function detectBuildSystem(root: string, platform: NodeJS.Platform = process.platform): DetectedBuild | undefined {
  const has = (f: string) => {
    try {
      return statSync(join(root, f)).isFile();
    } catch {
      return false;
    }
  };
  const win = platform === 'win32';
  if (has('CMakeLists.txt')) {
    const lists = read(root, 'CMakeLists.txt');
    const tests = /\b(enable_testing|add_test|include\s*\(\s*CTest|gtest_discover_tests|catch_discover_tests)\b/i.test(lists);
    // presets: the configure preset for this OS, with a build / test preset that belongs to it
    const presets = cmakePresets(root);
    const configure = presets.filter((p) => p.kind === 'configurePresets');
    if (configure.length) {
      const c = choicesFor(root, { kind: 'cmake-preset', command: 'cmake --preset x' }, platform);
      const name = c && pickChoice(c);
      if (name) {
        const file = JSON.parse(read(root, configure.find((p) => p.name === name)!.file) || '{}') as Record<string, Array<Record<string, unknown>>>;
        const buildPreset = (file.buildPresets ?? []).find((b) => b.configurePreset === name && b.hidden !== true)?.name as string | undefined;
        const testPreset = (file.testPresets ?? []).find((b) => b.configurePreset === name && b.hidden !== true)?.name as string | undefined;
        if (buildPreset) return { build: `cmake --preset ${name} && cmake --build --preset ${buildPreset}`, test: tests && testPreset ? `ctest --preset ${testPreset} --output-on-failure` : '', source: 'CMakePresets.json' };
      }
    }
    return {
      build: 'cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug && cmake --build build --config Debug -j 4',
      test: tests ? 'ctest --test-dir build -C Debug --output-on-failure' : '',
      source: 'CMakeLists.txt',
    };
  }
  if (has('meson.build')) return { build: 'meson setup build --reconfigure || meson setup build && meson compile -C build', test: 'meson test -C build', source: 'meson.build' };
  if (has('pom.xml')) {
    const mvn = has('mvnw') || has('mvnw.cmd') ? (win ? 'mvnw' : './mvnw') : 'mvn';
    const tests = findFiles(root, /^test$/, 3).some((t) => /(^|\/)src\/test$/.test(t)) || existsDir(join(root, 'src', 'test'));
    return { build: `${mvn} -B -q -DskipTests package`, test: tests ? `${mvn} -B -q test` : '', source: 'pom.xml' };
  }
  if (has('build.gradle') || has('build.gradle.kts') || has('settings.gradle') || has('settings.gradle.kts')) {
    const gradle = has('gradlew') || has('gradlew.bat') ? (win ? 'gradlew' : './gradlew') : 'gradle';
    return { build: `${gradle} -q assemble`, test: `${gradle} -q test`, source: has('build.gradle.kts') ? 'build.gradle.kts' : 'build.gradle' };
  }
  const sln = findFiles(root, /\.(sln|csproj|fsproj|vbproj)$/, 1);
  if (sln.length) {
    const target = sln.find((f) => f.endsWith('.sln')) ?? sln[0];
    return { build: `dotnet build "${target}" -c Release`, test: `dotnet test "${target}" -c Release`, source: target };
  }
  if (has('Cargo.toml')) return { build: 'cargo build', test: 'cargo test', source: 'Cargo.toml' };
  if (has('go.mod')) return { build: 'go build ./...', test: 'go test ./...', source: 'go.mod' };
  if (has('package.json')) {
    try {
      const pkg = JSON.parse(read(root, 'package.json')) as { scripts?: Record<string, string> };
      const build = pkg.scripts?.build ? 'npm run build' : '';
      const test = pkg.scripts?.test && !/no test specified/.test(pkg.scripts.test) ? 'npm test' : '';
      if (build || test) return { build, test, source: 'package.json' };
    } catch {
      /* not JSON */
    }
  }
  if (has('pyproject.toml') || has('setup.py') || has('pytest.ini') || has('tox.ini')) return { build: '', test: 'python -m pytest -q', source: has('pyproject.toml') ? 'pyproject.toml' : has('setup.py') ? 'setup.py' : has('pytest.ini') ? 'pytest.ini' : 'tox.ini' };
  for (const mk of ['GNUmakefile', 'Makefile', 'makefile']) {
    if (!has(mk)) continue;
    const text = read(root, mk);
    return { build: 'make -j 4', test: /^(test|check)\s*:/m.test(text) ? `make ${/^check\s*:/m.test(text) && !/^test\s*:/m.test(text) ? 'check' : 'test'}` : '', source: mk };
  }
  return undefined;
}

function existsDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}
