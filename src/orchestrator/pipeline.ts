import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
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

/** Variables the CI system sets for every run: a value that builds the same locally. */
const PREDEFINED: Array<[RegExp, string]> = [
  [/^(?:CD|WORKSPACE|CI_PROJECT_DIR|GITHUB_WORKSPACE|BITBUCKET_CLONE_DIR|CI_WORKSPACE|DRONE_WORKSPACE|Build\.SourcesDirectory|Build\.Repository\.LocalPath|System\.DefaultWorkingDirectory|Pipeline\.Workspace)$/, '.'],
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
  for (const m of cmd.matchAll(/\$\{\{\s*(?:env|vars|inputs|parameters)\.([A-Za-z_][\w.]*)\s*\}\}|\$\[\[\s*inputs\.([A-Za-z_][\w-]*)[^\]]*\]\]|\$\{([A-Za-z_][\w.]*)(?:[:]?[-=+?][^}]*)?\}|\$\(([A-Za-z_][\w.]*)\)|\$env:([A-Za-z_]\w*)|\$([A-Za-z_]\w*)|%([A-Za-z_]\w*)%/g)) out.add(m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? m[6] ?? m[7]);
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

const TOOL = /^(?:\.[\\/])?(?:mvnw?|gradlew?|ant|make|gmake|cmake|ctest|ninja|meson|npm|yarn|pnpm|dotnet|msbuild|go|cargo|pytest|tox|nox|bazel|bazelisk|sbt|qmake|scons|phpunit|jest|vitest|python3?\s+-m\s+(?:pytest|unittest|tox|build)|eclipsec?(?:\.exe)?|xvfb-run)(?:\.(?:bat|cmd|exe))?(?:\s|$)/i;
/** never run as a check: they change something outside the work tree, or need the network */
const UNSAFE = /\brelease:\S|semantic-release|\brun\s+release\b|\b(?:deploy|publish|upload|push|docker|podman|buildah|kaniko|kubectl|helm|scp|ssh|rsync|curl|wget|sonar\S*|twine|terraform|gcloud|aws|az|gh|jfrog|nexus|artifactory|install\s+-g|login)\b|\b(?:npm|yarn|pnpm)\s+(?:ci|install|i|add)\b|\bpip3?\s+install\b|\bapt(?:-get)?\b|\byum\b|\bdnf\b|\bapk\b|\bchoco\b|\bsudo\b|\brm\s+-rf\s+\//i;
/** jobs and steps that are not about building or testing */
const OTHER_JOB = /\b(?:deploy\S*|release|publish|pages|docker|container|image|sonar\S*|security|sast|dast|scan|lint|format|docs?|upload|notify|cleanup)\b/i;
const TEST = /\b(?:test|tests|verify|check|ctest|pytest|tox|nox|jest|vitest|phpunit|unittest|integration-test)\b/;
const NO_TESTS = /skipTests|maven\.test\.skip|-x\s+test\b|--exclude-task\s+test/;
/** a command that says it builds (the job name only decides when the command does not) */
const BUILD = /\b(?:build|compile|package|assemble|install|configure)\b|^cmake\s+-S|^(?:\.\/)?(?:g?make|ninja|msbuild)(?:\s+(?!test|check)\S+)*\s*$/;

interface Script {
  context: string;
  lines: string[];
  cwd?: string;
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
function commands(s: Script, vars: Record<string, string>, missing?: Set<string>, waiting?: Set<string>): string[] {
  const joined: string[] = [];
  for (const raw of s.lines) {
    const line = raw.trim();
    if (joined.length && /\\$/.test(joined[joined.length - 1])) joined[joined.length - 1] = `${joined[joined.length - 1].slice(0, -1).trimEnd()} ${line}`;
    else if (line && !line.startsWith('#')) joined.push(line);
  }
  const out: string[] = [];
  let cwd = s.cwd && s.cwd !== '.' ? expand(s.cwd, vars) : undefined;
  for (const line of joined) {
    const cmd = expand(line, vars).replace(/\s+/g, ' ').trim();
    const cd = /^cd\s+("[^"]+"|'[^']+'|\S+)\s*$/.exec(cmd);
    if (cd) {
      const d = cd[1].replace(/^["']|["']$/g, '');
      cwd = d === '.' || d === './' ? undefined : cwd && !/^[\\/]|^[A-Za-z]:/.test(d) ? `${cwd}/${d}` : d;
      continue;
    }
    // VAR=value prefixes, then the tool
    const bare = cmd.replace(/^(?:[A-Za-z_]\w*=\S*\s+)+/, '');
    if (UNSAFE.test(cmd)) continue;
    const unknown = variablesIn(bare).filter((n) => !fromEnvironment(n));
    // a build/test tool whose arguments (or the tool itself: $MAKE) still need a value
    if (unknown.length && (TOOL.test(bare) || /^\$/.test(bare))) {
      for (const n of unknown) missing?.add(n.replace(/^inputs\./, ''));
      waiting?.add(cmd);
      continue;
    }
    if (!TOOL.test(bare) || unknown.length) continue;
    out.push(cwd ? `cd ${/\s/.test(cwd) ? `"${cwd}"` : cwd} && ${cmd}` : cmd);
  }
  return out;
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

/** `known`: values found for the pipeline's open variables (verify.variables, the code); the pipeline's own values come first. */
function verifyFromDoc(doc: Yaml, source: string, platform: NodeJS.Platform, known: Record<string, string> = {}): PipelineVerify | undefined {
  const vars: Record<string, string> = {};
  const scripts = collect(doc, vars).filter((s) => !OTHER_JOB.test(s.context));
  for (const [n, v] of Object.entries(known)) {
    if (vars[n] === undefined || vars[n] === '') vars[n] = v;
    if (vars[`inputs.${n}`] === undefined) vars[`inputs.${n}`] = v;
    if (vars[`parameters.${n}`] === undefined) vars[`parameters.${n}`] = v;
  }
  const build: string[] = [];
  const test: string[] = [];
  const missing = new Set<string>();
  const waiting = new Set<string>();
  for (const s of scripts) {
    for (const c of commands(s, vars, missing, waiting)) {
      const own = c.replace(/^cd (?:"[^"]+"|\S+) && /, '');
      const isTest = !NO_TESTS.test(own) && (TEST.test(own) || (!BUILD.test(own) && /\btest/i.test(s.context)));
      const into = isTest ? test : build;
      if (!into.includes(c)) into.push(c);
    }
  }
  if (!build.length && !test.length && !missing.size) return undefined;
  const join3 = (xs: string[]) => xs.slice(0, 3).map((c) => forPlatform(c, platform)).join(' && ');
  return { build: join3(build), test: join3(test), source, ...(missing.size ? { missing: [...missing], waiting: [...waiting].slice(0, 10) } : {}) };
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
  try {
    return verifyFromDoc(withIncludes(root, file), file, platform, known);
  } catch {
    return undefined;
  }
}

/**
 * The first pipeline file of the project that has build or test commands; `file` (verify.pipelineFile)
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
  for (const f of files) {
    const r = verifyFromFile(root, f, platform, known);
    if (r && (r.build || r.test || r.missing)) return r;
  }
  return undefined;
}
