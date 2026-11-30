import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { KurultayConfig } from '../config.js';
import type { Router } from '../llm/router.js';
import { detectPipelineVerify, type PipelineVerify } from '../orchestrator/pipeline.js';
import { allowed, choicesFor, contextOf, KIND_TEXT, pickChoice, type Choices, type VarContext } from './build-files.js';
import { errorMessage } from '../util/async.js';
import type { EventBus } from '../util/events.js';

/**
 * Values for the variables a CI pipeline's build/test commands use but does not set itself –
 * pipeline inputs, the project's CI/CD settings. Without them those commands cannot run, so the
 * analysis looks for them in the project's code: Makefiles, CMake, shell scripts, .env and
 * properties files, Dockerfiles, Maven properties, other YAML/JSON files and ${X:-default}
 * expressions. When the code gives no clear value, a model reads the places that mention the
 * variable and names it; only a value that is written in the code is taken. verify.variables
 * in the configuration always wins. Kept in <state>/pipeline-vars.json.
 */

export const PIPELINE_VARS_FILE = 'pipeline-vars.json';

export interface FoundVar {
  value: string;
  /** file:line the value was read from (or "configuration") */
  from: string;
  how: 'code' | 'model' | 'config' | 'build';
}

export interface PipelineVarsFile {
  at: string;
  source: string;
  vars: Record<string, FoundVar>;
  /** still without a value: the commands that use them are not run */
  missing: string[];
  /** the build/test commands that use them, as the pipeline writes them */
  waiting?: string[];
  /** the open variables the search was made for (the same ones again: the file is reused) */
  asked?: string[];
}

interface Candidate {
  value: string;
  file: string;
  line: number;
  /** lower is more trustworthy */
  rank: number;
}

const SKIP_DIRS = new Set(['.git', 'node_modules', '.kurultay', 'build', 'dist', 'out', 'target', 'bin', 'obj', '.gradle', '.idea', '.vscode', 'vendor', '__pycache__', '.venv', 'venv', 'third_party', '3rdparty']);
const TEXT = /\.(?:ya?ml|json|env|properties|ini|cfg|conf|toml|cmake|mk|make|sh|bash|bat|cmd|ps1|py|gradle|kts|xml|txt|in|csproj|vcxproj|props|targets|sln|options)$|(?:^|[\\/])(?:Makefile|GNUmakefile|makefile|CMakeLists\.txt|Dockerfile[^\\/]*|\.env[^\\/]*|Jenkinsfile|configure)$/i;
const MAX_FILES = 6000;
const MAX_BYTES = 256 * 1024;

const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The project's text files that can define build settings (paths relative to root). */
export function settingFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (out.length >= MAX_FILES || depth > 8) return;
    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const n of names) {
      if (out.length >= MAX_FILES) return;
      const abs = join(dir, n);
      let st;
      try {
        st = statSync(abs);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (!SKIP_DIRS.has(n)) walk(abs, depth + 1);
      } else if (st.size <= MAX_BYTES && TEXT.test(n)) out.push(relative(root, abs).replace(/\\/g, '/'));
    }
  };
  walk(root, 0);
  return out;
}

const clean = (v: string) =>
  v
    .replace(/\s+#.*$/, '')
    .trim()
    .replace(/^(["'])(.*)\1$/, '$2')
    .trim();

/** Where the code sets the variable, with a rank (defaults in expressions and .env files first). */
function candidatesIn(file: string, text: string, name: string): Candidate[] {
  const n = esc(name);
  const out: Candidate[] = [];
  const lines = text.split(/\r?\n/);
  const isEnv = /(?:^|\/)\.env[^/]*$|\.env$/i.test(file);
  const isYaml = /\.ya?ml$/i.test(file);
  const isJson = /\.json$/i.test(file);
  const pats: Array<[RegExp, number]> = [
    [new RegExp(`\\$\\{${n}:?[-=]([^}\\s][^}]*)\\}`), 1],
    [new RegExp(`^\\s*set\\s+"${n}=([^"]+)"`, 'i'), 3],
    [new RegExp(`^\\s*(?:export\\s+|set\\s+|SET\\s+)?${n}\\s*[:?]?=\\s*(.+)$`), isEnv ? 2 : 3],
    [new RegExp(`^\\s*(?:ARG|ENV)\\s+${n}(?:=|\\s+)(\\S.*)$`), 4],
    [new RegExp(`\\bset\\s*\\(\\s*${n}\\s+"?([^)"\\s]+)`, 'i'), 3],
    [new RegExp(`\\boption\\s*\\(\\s*${n}\\s+"[^"]*"\\s+(ON|OFF)\\b`, 'i'), 3],
    [new RegExp(`<${n}>([^<]+)</${n}>`), 4],
  ];
  if (isYaml) pats.push([new RegExp(`^\\s*-?\\s*${n}\\s*:\\s*(\\S.*)$`), 5]);
  if (isJson) pats.push([new RegExp(`"${n}"\\s*:\\s*"([^"]+)"`), 5]);
  lines.forEach((l, i) => {
    for (const [re, rank] of pats) {
      const m = re.exec(l);
      if (!m) continue;
      const value = clean(m[1]);
      // a value that is itself a variable, a YAML block or nothing tells nothing
      if (!value || /^[|>{[]$/.test(value) || /^\$/.test(value) || value.length > 200) continue;
      out.push({ value, file, line: i + 1, rank });
      break;
    }
  });
  return out;
}

/** The places that mention the variable, a few lines around each (for the model). */
function mentions(file: string, text: string, name: string, max: number): string[] {
  const re = new RegExp(`\\b${esc(name)}\\b`);
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  for (let i = 0; i < lines.length && out.length < max; i++) {
    if (!re.test(lines[i])) continue;
    const from = Math.max(0, i - 2);
    out.push(`${file}:${i + 1}\n${lines.slice(from, i + 3).map((l) => l.slice(0, 200)).join('\n')}`);
    i += 2;
  }
  return out;
}

/** Look for the variables in the code: every place that sets one, and the places that mention it. */
export function searchCode(root: string, names: string[], files = settingFiles(root)): Map<string, { candidates: Candidate[]; mentions: string[] }> {
  const res = new Map(names.map((n) => [n, { candidates: [] as Candidate[], mentions: [] as string[] }]));
  for (const f of files) {
    let text: string;
    try {
      text = readFileSync(join(root, f), 'utf8');
    } catch {
      continue;
    }
    if (text.includes('\u0000')) continue;
    for (const n of names) {
      if (!text.includes(n)) continue;
      const r = res.get(n)!;
      r.candidates.push(...candidatesIn(f, text, n));
      if (r.mentions.length < 8) r.mentions.push(...mentions(f, text, n, 8 - r.mentions.length));
    }
  }
  return res;
}

/** One value from the code: the only one, or the best-ranked when they all agree at that rank. */
function pick(cands: Candidate[]): { value: string; from: string; clear: boolean } | undefined {
  if (!cands.length) return undefined;
  const sorted = [...cands].sort((a, b) => a.rank - b.rank);
  const values = new Set(cands.map((c) => c.value));
  const best = sorted[0];
  const top = new Set(sorted.filter((c) => c.rank === best.rank).map((c) => c.value));
  return { value: best.value, from: `${best.file}:${best.line}`, clear: values.size === 1 || top.size === 1 };
}

export function loadPipelineVars(stateDir: string): PipelineVarsFile | undefined {
  const p = join(stateDir, PIPELINE_VARS_FILE);
  if (!existsSync(p)) return undefined;
  try {
    return JSON.parse(readFileSync(p, 'utf8')) as PipelineVarsFile;
  } catch {
    return undefined;
  }
}

/** The values the pipeline's commands get: the ones found in the code, the configuration's on top. */
export function knownPipelineVars(stateDir: string, config: Pick<KurultayConfig, 'verify'>): Record<string, string> {
  const file = loadPipelineVars(stateDir);
  return { ...Object.fromEntries(Object.entries(file?.vars ?? {}).map(([k, v]) => [k, v.value])), ...(config.verify.variables ?? {}) };
}

export interface ResolveOptions {
  root: string;
  stateDir: string;
  config: KurultayConfig;
  /** with a router, a model names what the code leaves unclear */
  router?: Router;
  bus?: EventBus;
  signal?: AbortSignal;
  /** a line of progress (the Jira log, the desktop work log) */
  log?: (line: string, kind: 'info' | 'warn') => void;
  platform?: NodeJS.Platform;
  /** search again even when the same variables were looked for before */
  force?: boolean;
}

/**
 * Find the values of the pipeline's open variables and keep them in the state folder. Returns
 * undefined when the project has no pipeline, or its build/test commands need nothing.
 */
export async function resolvePipelineVars(o: ResolveOptions): Promise<PipelineVarsFile | undefined> {
  const { config } = o;
  // the configuration's own commands need nothing from the pipeline (commands taken from it before do)
  const fromPipeline = (config.verify as { fromPipelineSet?: boolean }).fromPipelineSet === true;
  if ((!fromPipeline && (config.verify.build?.trim() || config.verify.test?.trim())) || config.verify.fromPipeline === false) return undefined;
  const own = config.verify.variables ?? {};
  const first: PipelineVerify | undefined = detectPipelineVerify(o.root, o.platform ?? process.platform, config.verify.pipelineFile, own);
  const say = (line: string, kind: 'info' | 'warn') => {
    o.log?.(line, kind);
    if (kind === 'warn') o.bus?.warn('verify', line);
    else o.bus?.info('verify', line);
  };
  if (!first?.missing?.length) {
    // nothing open (any more): an older file must not hold stale values
    if (existsSync(join(o.stateDir, PIPELINE_VARS_FILE)) && first) write(o.stateDir, { at: new Date().toISOString(), source: first.source, vars: {}, missing: [] });
    return undefined;
  }
  const names = first.missing;
  const before = loadPipelineVars(o.stateDir);
  if (!o.force && before?.source === first.source && sameSet(before.asked ?? [], names)) return before;
  say(`the build/test commands of ${first.source} use ${names.map((n) => `$${n}`).join(', ')}, which the pipeline does not set (pipeline inputs) – looking for them in the code`, 'info');
  const found: Record<string, FoundVar> = {};
  for (const [k, v] of Object.entries(own)) found[k] = { value: v, from: 'configuration', how: 'config' };
  const search = searchCode(o.root, names.filter((n) => !found[n]));
  const unclear: string[] = [];
  for (const [n, r] of search) {
    const p = pick(r.candidates);
    if (p?.clear) found[n] = { value: p.value, from: p.from, how: 'code' };
    else if (r.mentions.length) unclear.push(n);
    else if (p) found[n] = { value: p.value, from: p.from, how: 'code' };
  }
  if (unclear.length && o.router?.size) {
    try {
      Object.assign(found, await askModel(o.router, first, unclear, search, o.signal));
    } catch (e) {
      if (o.signal?.aborted) throw e;
      say(`no model could read the variables (${errorMessage(e).slice(0, 120)})`, 'warn');
    }
  }
  // what the model left open: the best place in the code, if any
  for (const n of unclear) {
    if (found[n]) continue;
    const p = pick(search.get(n)?.candidates ?? []);
    if (p) found[n] = { value: p.value, from: p.from, how: 'code' };
  }
  // the build files: a Maven profile, a CMake preset or cache variable, a Make target, a .NET configuration…
  const open = names.filter((n) => !found[n]);
  if (open.length) {
    try {
      Object.assign(found, await fromBuildFiles(o, first, open));
    } catch (e) {
      if (o.signal?.aborted) throw e;
      say(`the build files could not be read for the variables (${errorMessage(e).slice(0, 120)})`, 'warn');
    }
  }
  const values = Object.fromEntries(Object.entries(found).map(([k, v]) => [k, v.value]));
  const after = detectPipelineVerify(o.root, o.platform ?? process.platform, config.verify.pipelineFile, values);
  const missing = after?.missing ?? [];
  const file: PipelineVarsFile = { at: new Date().toISOString(), source: first.source, vars: found, missing, asked: names, waiting: first.waiting ?? [] };
  write(o.stateDir, file);
  for (const [n, v] of Object.entries(found)) if (names.includes(n)) say(`$${n} = ${v.value} (${v.how === 'model' ? `a model read it from ${v.from}` : v.how === 'config' ? 'verify.variables in the configuration' : v.how === 'build' ? v.from : `from ${v.from}`})`, 'info');
  if (missing.length) say(`no value for ${missing.map((n) => `$${n}`).join(', ')} in the code – the commands that need ${missing.length > 1 ? 'them' : 'it'} are not run; set ${missing.length > 1 ? 'them' : 'it'} in kurultay.config.json: "verify": { "variables": { "${missing[0]}": "…" } }`, 'warn');
  return file;
}

// ---------- the build files (pom.xml, CMakePresets.json, Makefile, meson_options.txt, *.sln…) ----------

export { mavenProfiles, pomFiles, type MavenProfile } from './build-files.js';

/**
 * Values from the project's build files for variables of the build commands, whatever the build
 * system: where the variable goes (a Maven profile, a CMake preset, a Make target, a .NET
 * configuration…) decides which file says what; the value for this OS, the project's default or
 * the only one offered is taken, else a model chooses among the values the project offers.
 */
async function fromBuildFiles(o: ResolveOptions, p: PipelineVerify, names: string[]): Promise<Record<string, FoundVar>> {
  const commands = p.waiting ?? [];
  const platform = o.platform ?? process.platform;
  const out: Record<string, FoundVar> = {};
  const ask: Array<{ n: string; c: Choices; ctx: VarContext }> = [];
  for (const n of names) {
    const ctx = contextOf(n, commands);
    const c = ctx && choicesFor(o.root, ctx, platform);
    if (!ctx || !c) continue;
    const v = pickChoice(c);
    if (v) out[n] = { value: v, from: c.from, how: 'build' };
    else if (c.values.length) ask.push({ n, c, ctx });
  }
  if (ask.length && o.router?.size) {
    const prompt = `The project is built with:\n${uniqLines(ask.map((a) => a.ctx.command)).map((c) => `  ${c}`).join('\n')}\n\nThe CI pipeline gets these values from outside; the project's build files offer:\n${ask.map((a) => `## ${a.n}: ${KIND_TEXT[a.ctx.kind]}${a.ctx.name ? ` ${a.ctx.name}` : ''}\n${a.c.context}`).join('\n\n').slice(0, 8000)}\n\nWhich value builds the project on this computer (${platform === 'win32' ? 'Windows' : platform})? Answer one line per variable, nothing else:\nNAME=value\nOnly a value listed above; write NAME=? when none fits.`;
    const r = await o.router.chat(
      { messages: [{ role: 'user', content: prompt }], temperature: 0, maxTokens: 300, purpose: 'pipeline.buildfiles', signal: o.signal ? AbortSignal.any([o.signal, AbortSignal.timeout(120_000)]) : AbortSignal.timeout(120_000) },
      { role: 'fast', recoveryWaitMs: 0, attemptsPerModel: 1 },
    );
    for (const [n, v] of answers(r.content, ask.map((a) => a.n))) {
      const a = ask.find((x) => x.n === n)!;
      if (allowed(a.c, v)) out[n] = { value: v, from: a.c.from, how: 'model' };
    }
  }
  return out;
}

const uniqLines = (xs: string[]) => [...new Set(xs)];

/** NAME=value lines of a model's answer, for the asked names ("?" and empty left out). */
function answers(text: string, names: string[]): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const line of text.split('\n')) {
    const m = /^\s*[`*-]*\s*\$?([A-Za-z_][\w.-]*)\s*`?\s*=\s*(.*?)\s*`?\s*$/.exec(line);
    if (!m || !names.includes(m[1])) continue;
    const value = m[2].replace(/^(["'])(.*)\1$/, '$2').trim();
    if (value && value !== '?' && value.length <= 200) out.push([m[1], value]);
  }
  return out;
}

/**
 * After a build that failed with values found for the pipeline's variables: a model reads the
 * error, the values and the pom.xml profiles, and names other values when the error says they
 * are wrong (only profile ids of the project, or values written in the code). Returns true when
 * the values changed (the build is tried once more with them).
 */
export async function repairPipelineVars(o: ResolveOptions & { failure: string; command: string }): Promise<boolean> {
  const file = loadPipelineVars(o.stateDir);
  const guessed = Object.entries(file?.vars ?? {}).filter(([, v]) => v.how !== 'config');
  if (!file || !guessed.length || !o.router?.size) return false;
  const names = guessed.map(([n]) => n);
  const platform = o.platform ?? process.platform;
  const commands = file.waiting?.length ? file.waiting : [o.command];
  const choices = new Map(names.map((n) => {
    const ctx = contextOf(n, commands);
    const c = ctx && choicesFor(o.root, ctx, platform);
    return [n, c && ctx ? { c, ctx } : undefined] as const;
  }));
  const search = searchCode(o.root, names);
  const context = names
    .map((n) => {
      const b = choices.get(n);
      return `## ${n} (now ${file.vars[n].value}, from ${file.vars[n].from})${b ? `\n${KIND_TEXT[b.ctx.kind]}${b.ctx.name ? ` ${b.ctx.name}` : ''} – the project offers:\n${b.c.context}` : ''}\n${(search.get(n)?.mentions ?? []).slice(0, 3).join('\n---\n')}`;
    })
    .join('\n\n');
  const prompt = `The build command\n  ${o.command}\nfailed:\n${o.failure.slice(-3500)}\n\nThe values of its variables were found in the project and may be wrong:\n${context.slice(0, 6000)}\n\nIf the error is caused by one of these values, answer the right value, one line per variable to change:\nNAME=value\nOnly a value the project offers above or one written in the code. If the values are not the cause (code errors, dependencies that cannot be downloaded…), answer NONE.`;
  const r = await o.router.chat(
    { messages: [{ role: 'user', content: prompt }], temperature: 0, maxTokens: 300, purpose: 'pipeline.repair', signal: o.signal ? AbortSignal.any([o.signal, AbortSignal.timeout(120_000)]) : AbortSignal.timeout(120_000) },
    { role: 'fast', recoveryWaitMs: 0, attemptsPerModel: 1 },
  );
  let changed = false;
  for (const [n, v] of answers(r.content, names)) {
    if (v === file.vars[n].value) continue;
    const b = choices.get(n);
    const ok = (b && b.c.values.includes(v)) || (search.get(n)?.mentions ?? []).some((m) => m.includes(v));
    if (!ok) continue;
    file.vars[n] = { value: v, from: `the build error (was ${file.vars[n].value})`, how: 'model' };
    changed = true;
  }
  if (changed) {
    write(o.stateDir, { ...file, at: new Date().toISOString() });
    const line = `the build failed with the values found – a model read the error and changed ${Object.entries(file.vars).filter(([, v]) => v.from.startsWith('the build error')).map(([k, v]) => `$${k} to ${v.value}`).join(', ')}; built once more`;
    o.log?.(line, 'info');
    o.bus?.info('verify', line);
  }
  return changed;
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

function write(stateDir: string, file: PipelineVarsFile): void {
  try {
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, PIPELINE_VARS_FILE), JSON.stringify(file, null, 2));
  } catch {
    /* best effort: found again next time */
  }
}

async function askModel(router: Router, p: PipelineVerify, names: string[], search: ReturnType<typeof searchCode>, signal?: AbortSignal): Promise<Record<string, FoundVar>> {
  let context = '';
  for (const n of names) {
    const r = search.get(n);
    if (!r) continue;
    context += `\n## ${n}\n${r.mentions.join('\n---\n')}\n`;
    if (context.length > 9000) break;
  }
  const prompt = `A CI pipeline (${p.source}) builds and tests the project with these commands:\n${(p.waiting ?? []).map((c) => `  ${c}`).join('\n')}\n\nThe pipeline does not set ${names.join(', ')} – the values come from outside (pipeline inputs, CI/CD settings). To build locally the same way, find the value of each in the project's code below. Answer one line per variable, nothing else:\nNAME=value\nWrite NAME=? when the code does not say it. Take only a value written in the code.\n${context.slice(0, 10_000)}`;
  const r = await router.chat(
    { messages: [{ role: 'user', content: prompt }], temperature: 0, maxTokens: 600, purpose: 'pipeline.vars', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(120_000)]) : AbortSignal.timeout(120_000) },
    { role: 'fast', recoveryWaitMs: 0, attemptsPerModel: 1 },
  );
  const out: Record<string, FoundVar> = {};
  for (const line of r.content.split('\n')) {
    const m = /^\s*[`*-]*\s*\$?([A-Za-z_][\w.-]*)\s*`?\s*=\s*(.*?)\s*`?\s*$/.exec(line);
    if (!m || !names.includes(m[1])) continue;
    const value = m[2].replace(/^(["'])(.*)\1$/, '$2').trim();
    if (!value || value === '?' || value.length > 200) continue;
    // only a value the code really has (no invented one)
    const where = search.get(m[1])?.mentions.find((s) => s.includes(value));
    if (!where) continue;
    out[m[1]] = { value, from: where.split('\n')[0], how: 'model' };
  }
  return out;
}
