import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { parseYaml, type Yaml } from './yaml.js';

/**
 * Build and test commands from the project's CI pipeline: the pipeline already says how the
 * project is built and tested (.gitlab-ci.yml, GitHub/Gitea/Forgejo workflows, Azure Pipelines,
 * Bitbucket Pipelines, Drone/Woodpecker). Only commands of known build/test tools are taken;
 * deploying, publishing, pushing, container and network steps and installs are left out, and
 * the pipeline's variables are filled in.
 */
export interface PipelineVerify {
  build: string;
  test: string;
  /** the file the commands come from */
  source: string;
  /**
   * variables build/test commands use that the pipeline does not set (pipeline inputs, CI/CD
   * settings of the project): those commands are left out until a value is known
   */
  missing?: string[];
  /** the build/test commands left out for them (as written in the pipeline) */
  waiting?: string[];
}

/** The checkout folder in an expanded command: made relative to the folder the command runs in. */
const ROOT = '\u0001';
const ROOTS = /\u0001/g;
/** Variables the CI system sets for every run: a value that builds the same locally. */
const PREDEFINED: Array<[RegExp, string]> = [
  [/^(?:CD|WORKSPACE|CI_PROJECT_DIR|GITHUB_WORKSPACE|BITBUCKET_CLONE_DIR|CI_WORKSPACE|DRONE_WORKSPACE|Build\.SourcesDirectory|Build\.Repository\.LocalPath|System\.DefaultWorkingDirectory|Pipeline\.Workspace)$/, ROOT],
  [/^(?:CI_PIPELINE_I?ID|CI_JOB_ID|CI_CONCURRENT_ID|Build\.BuildId|Build\.BuildNumber|GITHUB_RUN_NUMBER|GITHUB_RUN_ID|BITBUCKET_BUILD_NUMBER|DRONE_BUILD_NUMBER|CI_PIPELINE_NUMBER|BUILD_NUMBER)$/, '0'],
  [/^(?:CI_COMMIT_SHORT_SHA|CI_COMMIT_SHA|GITHUB_SHA|Build\.SourceVersion|BITBUCKET_COMMIT|DRONE_COMMIT_SHA|CI_COMMIT_REF_SLUG|CI_COMMIT_REF_NAME|CI_COMMIT_BRANCH|GITHUB_REF_NAME|Build\.SourceBranchName|BITBUCKET_BRANCH|DRONE_BRANCH)$/, 'local'],
];

const predefined = (n: string) => PREDEFINED.find(([re]) => re.test(n))?.[1];

/**
 * A variable the machine itself has ($PATH, $HOME, $JAVA_HOME …): the shell gives it its value
 * when the command runs – not a pipeline input that needs one.
 */
export function fromEnvironment(n: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env[n] !== undefined) return true;
  const up = n.toUpperCase();
  return process.platform === 'win32' && Object.keys(env).some((k) => k.toUpperCase() === up);
}

/** The names of the variables a command still uses: $X, ${X}, $(X), ${{ env.X }}, $[[ inputs.X ]]. */
export function variablesIn(cmd: string): string[] {
  const out = new Set<string>();
  for (const m of cmd.matchAll(/\$\{\{\s*(?:env|vars|inputs|parameters)\.([A-Za-z_][\w.]*)\s*\}\}|\$\{\{\s*((?:matrix|runner|github|steps|needs|secrets)\.[A-Za-z_][\w.-]*)\s*\}\}|\$\[\[\s*inputs\.([A-Za-z_][\w-]*)[^\]]*\]\]|\$\{([A-Za-z_][\w.]*)(?:[:]?[-=+?][^}]*)?\}|\$\(([A-Za-z_][\w.]*)\)|\$env:([A-Za-z_]\w*)|\$([A-Za-z_]\w*)|%([A-Za-z_]\w*)%/g)) out.add(m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? m[6] ?? m[7] ?? m[8]);
  return [...out];
}

const FILES = ['.gitlab-ci.yml', '.gitlab-ci.yaml', 'azure-pipelines.yml', 'azure-pipelines.yaml', 'bitbucket-pipelines.yml', '.drone.yml', '.woodpecker.yml'];
const DIRS = ['.github/workflows', '.gitea/workflows', '.forgejo/workflows', '.woodpecker', '.gitlab', '.gitlab/ci', 'ci', '.ci'];
/** keys that hold shell commands */
const SCRIPT_KEYS = new Set(['script', 'before_script', 'run', 'bash', 'commands', 'pwsh', 'powershell']);
/** keys that hold variables */
const VAR_KEYS = new Set(['variables', 'env']);

/** build and test tools (a command must start with one, after VAR=value prefixes) */
/** Whether a shell command runs a build or test tool (in any of its `&&`, `;`, `|` parts). */
export function isBuildCommand(cmd: string): boolean {
  return cmd.split(/&&|\|\||[;&|]/).some((part) => TOOL.test(part.trim()));
}

const TOOL = /^(?:\.[\\/])?(?:mvnw?|gradlew?|ant|make|gmake|cmake|ctest|ninja|meson|npm|yarn|pnpm|dotnet|msbuild|go|cargo|pytest|tox|nox|bazel|bazelisk|sbt|qmake|scons|phpunit|jest|vitest|python3?\s+-m\s+(?:pytest|unittest|tox|build)|eclipsec?(?:\.exe)?|xvfb-run|(?:\.\.?\/)+(?:configure|autogen\.sh|bootstrap(?:\.sh)?)|autoreconf)(?:\.(?:bat|cmd|exe))?(?:\s|$)/i;
/** never run as a check: they change something outside the work tree, or need the network */
const UNSAFE = /\brelease:\S|semantic-release|\brun\s+release\b|\b(?:deploy|publish|upload|push|docker|podman|buildah|kaniko|kubectl|helm|scp|ssh|rsync|curl|wget|sonar\S*|twine|terraform|gcloud|aws|az|gh|jfrog|nexus|artifactory|install\s+-g|login)\b|\b(?:npm|yarn|pnpm)\s+(?:ci|install|i|add)\b|\bpip3?\s+install\b|\bapt(?:-get)?\b|\byum\b|\bdnf\b|\bapk\b|\bchoco\b|\bsudo\b|\brm\s+-rf\s+\//i;
/** jobs and steps that are not about building or testing */
const OTHER_JOB = /\b(?:deploy\S*|release|publish|pages|docker|container|image|sonar\S*|security|sast|dast|scan|lint|format|docs?|upload|notify|cleanup)\b/i;
const TEST = /\b(?:test|tests|verify|check|distcheck|ctest|pytest|tox|nox|jest|vitest|phpunit|unittest|integration-test)\b/;
const NO_TESTS = /skipTests|maven\.test\.skip|-x\s+test\b|--exclude-task\s+test/;
/** a command that says it builds (the job name only decides when the command does not) */
const BUILD = /\b(?:build|compile|package|assemble|install|configure)\b|^cmake\s+(?!--build|-E|-P)|^(?:\.\/)?(?:g?make|ninja|msbuild)(?:\s+(?!test|check)\S+)*\s*$/;

interface Script {
  context: string;
  lines: string[];
  cwd?: string;
}

/** A command of a script with the folder it runs in; `made`: the script created that folder (mkdir) first. */
interface Cmd {
  cmd: string;
  cwd?: string;
  made?: boolean;
}

function asLines(v: Yaml): string[] {
  if (typeof v === 'string') return v.split('\n');
  if (Array.isArray(v)) return v.flatMap((x) => (typeof x === 'string' ? x.split('\n') : []));
  return [];
}

/** Every script in the document, with the names around it (job, stage, step) as context. */
function collect(doc: Yaml, vars: Record<string, string>): Script[] {
  const out: Script[] = [];
  const walk = (node: Yaml, context: string[], cwd?: string) => {
    if (Array.isArray(node)) {
      node.forEach((x) => walk(x, context, cwd));
      return;
    }
    if (!node || typeof node !== 'object') return;
    const names = ['name', 'stage', 'displayName', 'job', 'task'].map((k) => node[k]).filter((x): x is string => typeof x === 'string');
    const here = [...context, ...names];
    const dir = typeof node['working-directory'] === 'string' ? node['working-directory'] : typeof node.workingDirectory === 'string' ? node.workingDirectory : cwd;
    // an empty value ("" – filled in when the pipeline is started) counts as not set
    const put = (n: string, val: Yaml | undefined) => {
      if ((typeof val === 'string' && val.trim()) || typeof val === 'number' || typeof val === 'boolean') vars[n] ??= String(val);
    };
    for (const [k, v] of Object.entries(node)) {
      if (VAR_KEYS.has(k) && v && typeof v === 'object' && !Array.isArray(v)) {
        for (const [n, x] of Object.entries(v)) put(n, x && typeof x === 'object' && !Array.isArray(x) ? (x as { value?: Yaml }).value : x);
      }
      // Azure: variables as a list (- name: X / value: Y), parameters with their default (${{ parameters.X }})
      if ((VAR_KEYS.has(k) || k === 'parameters') && Array.isArray(v)) {
        for (const x of v) {
          if (!x || typeof x !== 'object' || Array.isArray(x) || typeof x.name !== 'string') continue;
          if (k === 'parameters') put(`parameters.${x.name}`, x.default);
          else put(x.name, x.value);
        }
      }
    }
    // GitLab CI inputs (spec: inputs: name: default: …) are used as $[[ inputs.name ]]
    const spec = node.spec;
    if (spec && typeof spec === 'object' && !Array.isArray(spec) && spec.inputs && typeof spec.inputs === 'object' && !Array.isArray(spec.inputs)) {
      for (const [n, x] of Object.entries(spec.inputs)) {
        const d = x && typeof x === 'object' && !Array.isArray(x) ? (x as { default?: Yaml }).default : undefined;
        if (typeof d === 'string' || typeof d === 'number' || typeof d === 'boolean') vars[`inputs.${n}`] ??= String(d);
      }
    }
    for (const [k, v] of Object.entries(node)) {
      if (k === 'spec') continue;
      if (SCRIPT_KEYS.has(k)) out.push({ context: here.join(' '), lines: asLines(v), cwd: dir });
      // Azure DevOps Maven / Gradle tasks
      else if (k === 'task' && typeof v === 'string' && node.inputs && typeof node.inputs === 'object' && !Array.isArray(node.inputs)) {
        const inp = node.inputs as Record<string, Yaml>;
        if (/^Maven@/i.test(v)) out.push({ context: here.join(' '), lines: [`mvn ${inp.mavenPomFile ? `-f ${String(inp.mavenPomFile)} ` : ''}${String(inp.goals ?? 'package')}`], cwd: dir });
        if (/^Gradle@/i.test(v)) out.push({ context: here.join(' '), lines: [`./gradlew ${String(inp.tasks ?? 'build')}`], cwd: dir });
      } else if (v && typeof v === 'object' && !VAR_KEYS.has(k)) walk(v, [...here, k], dir);
    }
  };
  walk(doc, []);
  return out;
}

/**
 * Fill in $VAR, ${VAR}, $(VAR), ${{ env.VAR }} and $[[ inputs.name ]]; ${VAR:-default} takes its
 * default when the value is not known; the variables every CI run has get a local value (the
 * checkout folder becomes ".").
 */
function expand(cmd: string, vars: Record<string, string>): string {
  const get = (n: string) => vars[n] ?? predefined(n);
  let s = cmd;
  for (let round = 0; round < 3; round++) {
    s = s
      .replace(/\$\{\{\s*(?:env|vars)\.([A-Za-z_][\w.]*)\s*\}\}/g, (m, n: string) => get(n) ?? m)
      // GitHub: the job's matrix (its first entry), the checkout folder and the folder around it
      .replace(/\$\{\{\s*(matrix\.[\w.-]+)\s*\}\}/g, (m, n: string) => vars[n] ?? m)
      .replace(/\$\{\{\s*github\.workspace\s*\}\}/g, ROOT)
      // a folder next to the checkout (\${{ runner.workspace }}/build): one inside it here, so nothing is written outside
      .replace(/\$\{\{\s*runner\.workspace\s*\}\}\/([^/\s]+)/g, `${ROOT}/$1`)
      // a GitHub expression with fallbacks: \${{ matrix.examples || 'ON' }}
      .replace(/\$\{\{\s*([^{}]*?\|\|[^{}]*?)\s*\}\}/g, (m, expr: string) => {
        for (const alt of expr.split('||').map((x) => x.trim())) {
          const lit = /^'([^']*)'$|^"([^"]*)"$/.exec(alt);
          if (lit) return lit[1] ?? lit[2];
          const ref = /^(?:(env|vars)\.)?([A-Za-z_][\w.-]*)$/.exec(alt);
          const v = ref ? (ref[1] ? get(ref[2]) : (vars[ref[2]] ?? get(ref[2]))) : undefined;
          if (v !== undefined && v !== '') return v;
        }
        return m;
      })
      .replace(/\$\{\{\s*inputs\.([A-Za-z_][\w.-]*)\s*\}\}/g, (m, n: string) => vars[`inputs.${n}`] ?? get(n) ?? m)
      .replace(/\$\{\{\s*parameters\.([A-Za-z_][\w.-]*)\s*\}\}/g, (m, n: string) => vars[`parameters.${n}`] ?? get(n) ?? m)
      .replace(/\$\[\[\s*inputs\.([A-Za-z_][\w-]*)\s*\]\]/g, (m, n: string) => vars[`inputs.${n}`] ?? get(n) ?? m)
      .replace(/\$\{([A-Za-z_]\w*):?[-=]([^}]*)\}/g, (_m, n: string, d: string) => get(n) ?? d)
      .replace(/\$env:([A-Za-z_]\w*)/g, (m, n: string) => get(n) ?? m)
      .replace(/\$\{([A-Za-z_][\w.]*)\}|\$\(([A-Za-z_][\w.]*)\)|\$([A-Za-z_]\w*)/g, (m, a?: string, b?: string, c?: string) => get(a ?? b ?? c ?? '') ?? m)
      // Windows batch (%PLATFORM%), as in Azure / Jenkins scripts on Windows agents
      .replace(/%([A-Za-z_]\w*)%/g, (m, n: string) => get(n) ?? m);
  }
  return s;
}

/** The commands of one script, with `cd` folded in and continuation lines joined; `missing` gets the variables of build/test commands with no value. */
function commands(s: Script, vars: Record<string, string>, missing?: Set<string>, waiting?: Set<string>, made = new Set<string>()): Cmd[] {
  const joined: string[] = [];
  for (const raw of s.lines) {
    const line = raw.trim();
    if (joined.length && /\\$/.test(joined[joined.length - 1])) joined[joined.length - 1] = `${joined[joined.length - 1].slice(0, -1).trimEnd()} ${line}`;
    else if (line && !line.startsWith('#')) joined.push(line);
  }
  const out: Cmd[] = [];
  const folder = (d: string) => posix.normalize(d.replace(ROOTS, '.'));
  let cwd = s.cwd && s.cwd !== '.' ? folder(expand(s.cwd, vars)) : undefined;
  if (cwd === '.') cwd = undefined;
  const at = (d: string) => (d === '.' || d === './' ? cwd : cwd && !/^[\\/]|^[A-Za-z]:/.test(d) ? posix.normalize(`${cwd}/${d}`) : posix.normalize(d));
  // folders the job makes before it goes into them (a fresh checkout has no build/): `made`, shared by its steps
  const assigned = new Map<string, string>();
  // "mkdir -p build && cd build" on one line: each part on its own (a cd changes the folder of the next)
  // "(cd build && ../configure)": a subshell – its cd ends with it
  const parts = joined.flatMap((line) => {
    const sub = /^\((.*)\)$/.exec(line);
    return sub && splitAnd(sub[1]).length > 1 && !/[()]/.test(sub[1]) ? [PUSH, ...splitAnd(sub[1]), POP] : splitAnd(line);
  });
  const saved: Array<string | undefined> = [];
  for (const line of parts) {
    if (line === PUSH) {
      saved.push(cwd);
      continue;
    }
    if (line === POP) {
      cwd = saved.pop();
      continue;
    }
    const raw = expand(line, vars).replace(/\s+/g, ' ').trim();
    // folders: from the checkout; arguments: relative to where the command runs
    const cmd = raw.replace(ROOTS, posix.relative(cwd ?? '.', '.') || '.');
    const mk = /^(?:mkdir(?:\s+-p)?|cmake\s+-E\s+make_directory)\s+("[^"]+"|'[^']+'|\S+)\s*$/.exec(cmd);
    if (mk) {
      const d = at(mk[1].replace(/^["']|["']$/g, ''));
      if (d && d !== '.') made.add(d);
      continue;
    }
    // NAME=value on its own: a shell variable of the script (the last one written wins – the else branch)
    const set = /^(?:export\s+)?([A-Za-z_]\w*)=(\S.*|)$/.exec(cmd);
    if (set && !/\s/.test(set[2].replace(/"[^"]*"|'[^']*'|\$\([^)]*\)|`[^`]*`/g, ''))) {
      assigned.set(set[1], cmd.replace(/^export\s+/, ''));
      continue;
    }
    const cd = /^cd\s+("[^"]+"|'[^']+'|\S+)\s*$/.exec(cmd);
    if (cd) {
      const d = at(cd[1].replace(/^["']|["']$/g, ''));
      cwd = !d || d === '.' ? undefined : d;
      continue;
    }
    // VAR=value prefixes, then the tool
    const bare = cmd.replace(/^(?:[A-Za-z_]\w*=\S*\s+)+/, '');
    if (UNSAFE.test(cmd)) continue;
    // a GitHub expression no value could be given for (\${{ format(…) }}): the command waits like for a variable
    const exprs = [...bare.matchAll(/\$\{\{([\s\S]*?)\}\}/g)].map((m) => m[1].trim().slice(0, 60));
    const shellSet = variablesIn(bare).filter((n) => assigned.has(n) && !fromEnvironment(n));
    const unknown = [...new Set([...variablesIn(bare).filter((n) => !fromEnvironment(n) && !assigned.has(n)), ...exprs])];
    // a build/test tool whose arguments (or the tool itself: $MAKE) still need a value
    if (unknown.length && (TOOL.test(bare) || /^\$/.test(bare))) {
      for (const n of unknown) missing?.add(n.replace(/^inputs\./, ''));
      waiting?.add(cmd);
      continue;
    }
    if (!TOOL.test(bare) || unknown.length) continue;
    // the script's own variables it uses are set right before it (on a POSIX shell)
    const pre = shellSet.map((n) => assigned.get(n)!).join(' && ');
    // `make distcheck` packs a release, then builds and tests it again in a fresh copy (minutes, every
    // time): a change is checked by the same tests in the build folder already made – `make check`
    const run = /^(?:[gb]?make|\$\(?MAKE\)?)(?:\s|$)/.test(bare) ? cmd.replace(/(^|\s)distcheck(?=\s|$)/g, '$1check') : cmd;
    out.push({ cmd: pre ? `${pre} && ${run}` : run, ...(cwd ? { cwd, ...(made.has(cwd) ? { made: true } : {}) } : {}) });
  }
  return out;
}

const PUSH = '\u0002(';
const POP = '\u0002)';

/** A shell line split at its top-level " && " (not inside quotes or parentheses). */
function splitAnd(line: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let q: string | undefined;
  let cur = '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === q) q = undefined;
    } else if (c === '"' || c === "'") q = c;
    else if (c === '(' || c === '{') depth++;
    else if (c === ')' || c === '}') depth--;
    else if (depth === 0 && line.startsWith('&&', i)) {
      out.push(cur.trim());
      cur = '';
      i++;
      continue;
    }
    cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const quote = (d: string) => (/\s/.test(d) ? `"${d}"` : d);

/**
 * Commands as one line that starts in the project folder: each runs in its own folder, reached
 * from the folder of the one before (not "cd build && …" twice, which would look for build/build).
 */
function chain(cmds: Cmd[], platform: NodeJS.Platform): string {
  const parts: string[] = [];
  let here = '.';
  for (const c of cmds) {
    const want = c.cwd ?? '.';
    if (want !== here) {
      const rel = posix.relative(here, want) || '.';
      if (c.made) parts.push(platform === 'win32' ? `(if not exist ${quote(rel)} mkdir ${quote(rel)})` : `mkdir -p ${quote(rel)}`);
      parts.push(`cd ${quote(rel)}`);
      here = want;
    }
    parts.push(forPlatform(c.cmd, platform));
  }
  return parts.join(' && ');
}

// cmd.exe reads the machine's variables as %NAME%
const forPlatform = (cmd: string, platform: NodeJS.Platform) =>
  platform === 'win32' ? cmd.replace(/(^|&& )\.\/(gradlew|mvnw)\b/g, '$1$2').replace(/\$\{([A-Za-z_]\w*)\}|\$([A-Za-z_]\w*)/g, (m, a?: string, b?: string) => (fromEnvironment(a ?? b ?? '') ? `%${a ?? b}%` : m)) : cmd;

/** Build and test commands of one pipeline file (undefined: none found). */
export function verifyFromPipeline(text: string, source: string, platform: NodeJS.Platform = process.platform, known: Record<string, string> = {}): PipelineVerify | undefined {
  let doc: Yaml;
  try {
    doc = parseYaml(text);
  } catch {
    return undefined;
  }
  return verifyFromDoc(doc, source, platform, known);
}

/** Folders of a host: a job for another system (or built with a cross toolchain) does not build here. */
const HOSTS: Record<string, RegExp> = { linux: /ubuntu|linux|debian|fedora|centos|rhel|alpine/i, win32: /windows|win\d|msvc|mingw|msys/i, darwin: /macos|mac-|osx|darwin/i };
const OTHER_OS = /\b(?:windows|macos|osx|freebsd|netbsd|openbsd|solaris|illumos|android|ios|tvos|watchos)\b/i;
/** cross compilation and special targets: needs a toolchain this PC does not have */
const CROSS = /CMAKE_TOOLCHAIN_FILE|toolchain|arm-none-eabi|aarch64-linux-gnu|arm-linux-gnueabi|riscv\d*-|qemu|emscripten|emcmake|emsdk|\bndk\b|ANDROID_|freertos|zephyr|idf\.py|platformio|-DCMAKE_SYSTEM_NAME/i;
/** jobs that are not the plain build and tests */
const SIDE_JOB = /\b(?:docs?|samples?|examples?|lint|bench\w*|coverage|sanitizers?|asan|tsan|msan|ubsan|valgrind|fuzz\w*|nightly|codeql|analy[sz](?:e|is)|scorecard|supply-chain|security|clang-tidy|format|namespace|release|publish|deploy|packag\w*)\b/i;
/** Whether the program a command starts with is installed here (a job that needs bazel cannot run without it). */
const found = new Map<string, boolean>();
export function installed(cmd: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): boolean {
  const tool = cmd.replace(/^(?:[A-Za-z_]\w*=\S*\s+)+/, '').split(/\s+/)[0] ?? '';
  // a path in the project (./gradlew, ./build.sh), a variable or a shell built-in: not looked for
  if (!tool || /[\\/$%]/.test(tool) || /^(?:cd|mkdir|echo|set|export|if|for|true)$/.test(tool)) return true;
  const key = `${platform}:${tool}`;
  const hit = found.get(key);
  if (hit !== undefined) return hit;
  const dirs = (env.PATH ?? env.Path ?? '').split(platform === 'win32' ? ';' : ':').filter(Boolean);
  const exts = platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : [''];
  const ok = dirs.some((d) => exts.some((e) => existsSync(join(d, tool + e))));
  found.set(key, ok);
  return ok;
}

/** a build that leaves the tests out checks less */
const TESTS_OFF = /(?:TESTS?|TESTING)=(?:OFF|0|NO|FALSE)\b|skipTests|maven\.test\.skip/i;

/** The first entry of a GitHub job's matrix as values (matrix.os, matrix.config.flags …); an os entry of this host first. */
function matrixValues(job: Record<string, Yaml>, platform: NodeJS.Platform): Record<string, string> {
  const strategy = job.strategy;
  const m = strategy && typeof strategy === 'object' && !Array.isArray(strategy) ? strategy.matrix : undefined;
  if (!m || typeof m !== 'object' || Array.isArray(m)) return {};
  const out: Record<string, string> = {};
  const put = (prefix: string, v: Yaml) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) for (const [k, x] of Object.entries(v)) put(`${prefix}.${k}`, x);
    else if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out[prefix] ??= String(v);
  };
  for (const [k, v] of Object.entries(m)) {
    if (k === 'include' || k === 'exclude') continue;
    if (Array.isArray(v) && v.length) put(`matrix.${k}`, v.find((x) => typeof x === 'string' && HOSTS[platform]?.test(x)) ?? v[0]);
    else put(`matrix.${k}`, v);
  }
  if (Array.isArray(m.include)) {
    const first = m.include.find((x) => JSON.stringify(x).match(HOSTS[platform] ?? /$^/)) ?? m.include[0];
    if (first && typeof first === 'object' && !Array.isArray(first)) for (const [k, x] of Object.entries(first)) put(`matrix.${k}`, x);
    // a key other entries have and this one does not is empty in this run (as GitHub does)
    for (const e of m.include) if (e && typeof e === 'object' && !Array.isArray(e)) for (const k of Object.keys(e)) out[`matrix.${k}`] ??= '';
  }
  return out;
}

/** How well a GitHub job builds and tests on this host (higher is better). */
function jobScore(id: string, job: Record<string, Yaml>, vars: Record<string, string>, platform: NodeJS.Platform): number {
  const runsOn = expand(JSON.stringify(job['runs-on'] ?? ''), vars);
  const name = `${id} ${typeof job.name === 'string' ? job.name : ''}`;
  let score = 0;
  if (HOSTS[platform]?.test(runsOn)) score += 3;
  else if (/ubuntu|windows|macos|self-hosted/i.test(runsOn)) score -= 5;
  if (OTHER_OS.test(name) && !HOSTS[platform]?.test(name)) score -= 4;
  if (CROSS.test(JSON.stringify(job.steps ?? ''))) score -= 4;
  if (SIDE_JOB.test(name)) score -= 2;
  return score;
}

/** `known`: values found for the pipeline's open variables (verify.variables, the code); the pipeline's own values come first. */
function verifyFromDoc(doc: Yaml, source: string, platform: NodeJS.Platform, known: Record<string, string> = {}): PipelineVerify | undefined {
  return bestOf(candidates(doc, platform, known), source, platform)?.verify;
}

/** Commands of the doc: one candidate per GitHub job (a job runs on its own machine), else one for the whole pipeline. */
function candidates(doc: Yaml, platform: NodeJS.Platform, known: Record<string, string>): Array<{ build: Cmd[]; test: Cmd[]; missing: Set<string>; waiting: Set<string>; score: number }> {
  const fill = (vars: Record<string, string>) => {
    for (const [n, v] of Object.entries(known)) {
      if (vars[n] === undefined || vars[n] === '') vars[n] = v;
      if (vars[`inputs.${n}`] === undefined) vars[`inputs.${n}`] = v;
      if (vars[`parameters.${n}`] === undefined) vars[`parameters.${n}`] = v;
    }
  };
  const gather = (scripts: Script[], vars: Record<string, string>) => {
    const build: Cmd[] = [];
    const test: Cmd[] = [];
    const missing = new Set<string>();
    const waiting = new Set<string>();
    const key = (c: Cmd) => `${c.cwd ?? '.'}\u0000${c.cmd}`;
    const made = new Set<string>();
    for (const sc of scripts) {
      for (const c of commands(sc, vars, missing, waiting, made)) {
        // what the command does, not the script variables set before it
        const own = c.cmd.replace(/^(?:[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|\S*) && )+/, '');
        const isTest = !NO_TESTS.test(own) && (TEST.test(own) || (!BUILD.test(own) && /\btest/i.test(sc.context)));
        const into = isTest ? test : build;
        if (!into.some((x) => key(x) === key(c))) into.push(c);
      }
    }
    return { build, test, missing, waiting };
  };
  const jobs = doc && typeof doc === 'object' && !Array.isArray(doc) ? doc.jobs : undefined;
  const ghJobs = jobs && typeof jobs === 'object' && !Array.isArray(jobs) ? Object.entries(jobs).filter(([, j]) => j && typeof j === 'object' && !Array.isArray(j) && Array.isArray((j as Record<string, Yaml>).steps)) : [];
  if (ghJobs.length) {
    const top: Record<string, string> = {};
    collect({ env: (doc as Record<string, Yaml>).env ?? {} } as Yaml, top);
    return ghJobs.map(([id, j]) => {
      const job = j as Record<string, Yaml>;
      const vars: Record<string, string> = { ...top, ...matrixValues(job, platform) };
      const scripts = collect(job, vars).filter((x) => !OTHER_JOB.test(`${id} ${x.context}`));
      fill(vars);
      const g = gather(scripts, vars);
      return { ...g, score: jobScore(id, job, vars, platform) + (OTHER_JOB.test(id) ? -10 : 0) };
    });
  }
  const vars: Record<string, string> = {};
  const scripts = collect(doc, vars).filter((x) => !OTHER_JOB.test(x.context));
  fill(vars);
  return [{ ...gather(scripts, vars), score: 0 }];
}

/** The candidate that builds and tests best on this host: commands it has, values it lacks, its own score. */
function bestOf(cands: ReturnType<typeof candidates>, source: string, platform: NodeJS.Platform): { verify: PipelineVerify; score: number } | undefined {
  let best: (ReturnType<typeof candidates>[number] & { total: number }) | undefined;
  for (const c of cands) {
    if (!c.build.length && !c.test.length && !c.missing.size) continue;
    const total = c.score + (c.build.length ? 3 : 0) + (c.test.length ? 3 : 0) - (c.missing.size ? 2 : 0) - (c.build.some((x) => TESTS_OFF.test(x.cmd)) ? 3 : 0) - ([...c.build, ...c.test].some((x) => !installed(x.cmd, platform)) ? 5 : 0);
    if (!best || total > best.total) best = { ...c, total };
  }
  if (!best) return undefined;
  const take = (xs: Cmd[]) => chain(xs.slice(0, 6), platform);
  return { verify: { build: take(best.build), test: take(best.test), source, ...(best.missing.size ? { missing: [...best.missing], waiting: [...best.waiting].slice(0, 10) } : {}) }, score: best.total };
}

/** Local files a pattern names: a path, or one "*" in the file name (ci/*.yml). */
function localFiles(root: string, pattern: string): string[] {
  const rel = pattern.replace(/^\/+/, '');
  if (!rel.includes('*')) return existsSync(join(root, rel)) ? [rel] : [];
  const dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
  const re = new RegExp(`^${rel.slice(dir ? dir.length + 1 : 0).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*\*?/g, '.*')}$`);
  try {
    return readdirSync(join(root, dir))
      .filter((f) => re.test(f))
      .sort()
      .map((f) => (dir ? `${dir}/${f}` : f));
  } catch {
    return [];
  }
}

/**
 * A GitLab pipeline with its local includes (`include: ci/build.yml`, `include: [{local: …}]`,
 * up to three levels): the included jobs and variables are added where the file does not set
 * them. Includes from other projects, templates or URLs cannot be read offline and are skipped.
 */
function withIncludes(root: string, file: string, depth = 0, seen = new Set<string>()): Yaml {
  seen.add(file);
  const doc = parseYaml(readFileSync(join(root, file), 'utf8'));
  if (!doc || typeof doc !== 'object' || Array.isArray(doc) || depth >= 3) return doc;
  const inc = doc.include;
  const items = Array.isArray(inc) ? inc : inc !== undefined ? [inc] : [];
  for (const it of items) {
    const path = typeof it === 'string' ? (/^https?:/i.test(it) ? undefined : it) : it && typeof it === 'object' && !Array.isArray(it) && typeof it.local === 'string' ? it.local : undefined;
    if (!path) continue;
    for (const f of localFiles(root, path)) {
      if (seen.has(f)) continue;
      let sub: Yaml;
      try {
        sub = withIncludes(root, f, depth + 1, seen);
      } catch {
        continue;
      }
      if (!sub || typeof sub !== 'object' || Array.isArray(sub)) continue;
      for (const [k, v] of Object.entries(sub)) {
        if (k === 'include') continue;
        const mine = doc[k];
        if (mine === undefined) doc[k] = v;
        else if (k === 'variables' && mine && typeof mine === 'object' && !Array.isArray(mine) && v && typeof v === 'object' && !Array.isArray(v)) doc[k] = { ...v, ...mine };
      }
    }
  }
  return doc;
}

/** Build and test commands of one file of the project (GitLab includes followed). */
function verifyFromFile(root: string, file: string, platform: NodeJS.Platform, known?: Record<string, string>): PipelineVerify | undefined {
  return scoredFromFile(root, file, platform, known)?.verify;
}

function scoredFromFile(root: string, file: string, platform: NodeJS.Platform, known?: Record<string, string>): { verify: PipelineVerify; score: number } | undefined {
  try {
    const r = bestOf(candidates(withIncludes(root, file), platform, known ?? {}), file, platform);
    if (!r) return undefined;
    // the file's name: a pipeline for another system, a cross target or a side job counts less
    const name = file.split('/').pop() ?? file;
    const host = HOSTS[platform]?.test(name) || (platform !== 'win32' && /unix|posix/i.test(name));
    const score = r.score + (host ? 2 : 0) - (!host && (OTHER_OS.test(name.replace(/[-_.]/g, ' ')) || /freebsd|netbsd|openbsd|solaris|win\b/i.test(name)) ? 4 : 0) - (CROSS.test(name) ? 4 : 0) - (SIDE_JOB.test(name.replace(/[-_.]/g, ' ')) ? 2 : 0);
    return { verify: r.verify, score };
  } catch {
    return undefined;
  }
}

/**
 * The pipeline file of the project whose build and test commands fit this host best; `file` (verify.pipelineFile)
 * names it when the project keeps it elsewhere (GitLab: Settings → CI/CD → CI/CD configuration file).
 */
export function detectPipelineVerify(root: string, platform: NodeJS.Platform = process.platform, file?: string, known?: Record<string, string>): PipelineVerify | undefined {
  if (file) return existsSync(join(root, file)) ? verifyFromFile(root, file.replace(/^\.?\/+/, ''), platform, known) : undefined;
  const files = [...FILES.filter((f) => existsSync(join(root, f)))];
  for (const d of DIRS) {
    try {
      for (const f of readdirSync(join(root, d)).sort()) if (/\.ya?ml$/i.test(f) && !files.includes(`${d}/${f}`)) files.push(`${d}/${f}`);
    } catch {
      /* no such folder */
    }
  }
  // every pipeline file is read: the one whose job builds and tests best on this host wins (first on a tie)
  let best: { verify: PipelineVerify; score: number } | undefined;
  for (const f of files) {
    const r = scoredFromFile(root, f, platform, known);
    if (r && (r.verify.build || r.verify.test || r.verify.missing) && (!best || r.score > best.score)) best = r;
  }
  return best?.verify;
}
