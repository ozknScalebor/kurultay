import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { kurultayHome, loadConfig, PROJECT_MARK, type KurultayConfig } from './config.js';
import { Materializer } from './agent/workspace.js';
import { ProjectIndex, type BuildStats, type IndexProgress } from './index/project-index.js';
import { resolveEmbedder } from './index/embeddings.js';
import { McpManager } from './mcp/manager.js';
import { errorMessage } from './util/async.js';
import { defaultCapabilities, readCapabilitiesFile } from './llm/models.js';
import { loadProfile } from './probe/profile.js';
import { Router } from './llm/router.js';
import { ModelStats } from './llm/stats.js';
import { EventBus } from './util/events.js';
import { detectPipelineVerify } from './orchestrator/pipeline.js';
import { knownPipelineVars } from './analyze/pipeline-vars.js';
import { detectBuildSystem } from './analyze/build-files.js';
import { SkillRegistry } from './skills/skills.js';

export interface App {
  root: string;
  stateDir: string;
  config: KurultayConfig;
  configPath: string;
  bus: EventBus;
  router: Router;
  materializer: Materializer;
  /** whether router models come from a probe (true) or plain discovery (false) */
  probed: boolean;
  /** the CI pipeline file the build/test commands were taken from (none were configured) */
  verifyFrom?: string;
}

/**
 * Build and test commands when the configuration has none: a skill that gives them (frontmatter
 * build: / test:), else the project's CI pipeline, with the values of its open variables found in
 * the code (pipeline-vars.json) or set in verify.variables. Changes config.verify; returns where
 * they came from ("skill <name>" or the pipeline file). Called again after an analysis.
 */
export function applyPipelineVerify(root: string, config: KurultayConfig, stateDir: string, bus?: EventBus, quiet = false): string | undefined {
  const own = config.verify as typeof config.verify & { fromPipelineSet?: boolean };
  // commands an earlier call found are replaced; the configuration's own stay
  if (!own.fromPipelineSet && (config.verify.build?.trim() || config.verify.test?.trim())) return undefined;
  const mark = (from: 'skill' | 'pipeline' | 'build-system') => {
    Object.defineProperty(config.verify, 'fromPipelineSet', { value: true, enumerable: false, configurable: true });
    Object.defineProperty(config.verify, 'detectedFrom', { value: from, enumerable: false, configurable: true });
  };
  // the same commands as before are not announced again (called before every build)
  const said = (config.verify as { announced?: string }).announced;
  const announce = (key: string) => {
    if (said === key) quiet = true;
    Object.defineProperty(config.verify, 'announced', { value: key, enumerable: false, configurable: true });
  };
  const skill = buildSkill(root, config, stateDir);
  const p = config.verify.fromPipeline === false ? undefined : detectPipelineVerify(root, process.platform, config.verify.pipelineFile, knownPipelineVars(stateDir, config));
  // last: the project's build system itself (CMakeLists.txt, pom.xml, build.gradle…), when the
  // pipeline gives nothing runnable
  // a pipeline with some of its build/test commands still waiting for a value is not runnable as a
  // whole (the build without its configure step): the build system goes first then
  const system0 = p && (p.build || p.test) && p.waiting?.length && config.verify.fromBuildSystem !== false ? detectBuildSystem(root) : undefined;
  const runnable = p && (p.build || p.test) && !system0 ? p : undefined;
  const system = system0 ?? (!runnable && config.verify.fromBuildSystem !== false ? detectBuildSystem(root) : undefined);
  if (skill) {
    // the skill's commands come first; when their build fails, the pipeline's (else the build system's) are tried
    const other = runnable ?? system;
    const alt = other && (other.build !== (skill.build ?? '') || other.test !== (skill.test ?? '')) ? [{ build: other.build, test: other.test, source: other.source }] : undefined;
    config.verify = { ...config.verify, build: skill.build ?? '', test: skill.test ?? '', ...(alt ? { alternatives: alt } : {}) };
    mark('skill');
    announce(`skill ${skill.name}\n${skill.build}\n${skill.test}\n${alt?.[0]?.build ?? ''}`);
    if (!quiet) bus?.info('verify', `build/test commands from the skill ${skill.name}: ${[skill.build && `build \`${skill.build}\``, skill.test && `test \`${skill.test}\``].filter(Boolean).join(' · ')}${alt ? ` – when its build fails: ${alt[0].source}'s (${[alt[0].build && `build \`${alt[0].build}\``, alt[0].test && `test \`${alt[0].test}\``].filter(Boolean).join(' · ')})` : ''}`, { source: `skill ${skill.name}`, build: skill.build, test: skill.test, ...(alt ? { fallback: alt[0] } : {}) });
    return `skill ${skill.name}`;
  }
  if (system) {
    const { alternatives: _none, ...base } = config.verify;
    config.verify = { ...base, build: system.build, test: system.test };
    mark('build-system');
    announce(`${system.source}\n${system.build}\n${system.test}\n${(p?.missing ?? []).join(',')}`);
    if (!quiet) bus?.info('verify', `build/test commands from the project's build system (${system.source}): ${[system.build && `build \`${system.build}\``, system.test && `test \`${system.test}\``].filter(Boolean).join(' · ')}${p?.missing?.length ? ` – ${p.source}'s need ${p.missing.map((n) => `$${n}`).join(', ')}, which has no value yet` : ''}; when it does not build here, the step is skipped`, { source: system.source, build: system.build, test: system.test });
    return system.source;
  }
  if (!p || (!p.build && !p.test && !p.missing)) return undefined;
  const { alternatives: _old, ...rest } = config.verify;
  // a pipeline's commands need what its CI machine had (a step left out, a tool installed there):
  // when they do not build here, the project's build system is tried before the build counts as broken
  const fallback = config.verify.fromBuildSystem !== false ? detectBuildSystem(root) : undefined;
  const alt = fallback && p.build && (fallback.build !== p.build || fallback.test !== p.test) ? [{ build: fallback.build, test: fallback.test, source: fallback.source }] : undefined;
  config.verify = { ...rest, build: p.build, test: p.test, ...(alt ? { alternatives: alt } : {}) };
  mark('pipeline');
  announce(`${p.source}\n${p.build}\n${p.test}\n${(p.missing ?? []).join(',')}\n${alt?.[0]?.build ?? ''}`);
  if (!quiet) {
    if (p.build || p.test) bus?.info('verify', `build/test commands from ${p.source}: ${[p.build && `build \`${p.build}\``, p.test && `test \`${p.test}\``].filter(Boolean).join(' · ')}${alt ? ` – when its build fails: ${alt[0].source}'s (build \`${alt[0].build}\`${alt[0].test ? ` · test \`${alt[0].test}\`` : ''})` : ''}`, { source: p.source, build: p.build, test: p.test, ...(alt ? { fallback: alt[0] } : {}) });
    if (p.missing?.length) bus?.warn('verify', `${p.source}: no value yet for ${p.missing.map((n) => `$${n}`).join(', ')} (pipeline inputs) – the commands that use ${p.missing.length > 1 ? 'them' : 'it'} are left out until the analysis finds the value in the code, or verify.variables sets it`);
  }
  return p.source;
}

/** The skill that gives the build/test commands: the project's own before the user's, then by name. */
function buildSkill(root: string, config: KurultayConfig, stateDir: string): { name: string; build?: string; test?: string } | undefined {
  try {
    const reg = SkillRegistry.discover(root, { stateDir, extraPaths: config.skills.paths, disabled: config.skills.disabled, includeUser: config.skills.includeUser });
    const order = { project: 0, config: 1, user: 2 } as const;
    return reg
      .visible()
      .filter((s) => s.build || s.test)
      .sort((a, b) => order[a.scope] - order[b.scope] || a.name.localeCompare(b.name))[0];
  } catch {
    return undefined;
  }
}

export async function createApp(opts: { root?: string; config?: string; bus?: EventBus; requireModels?: boolean; discoverTimeoutMs?: number; learn?: boolean; /** a folder made for this work and thrown away with it: its state stays inside it */ ownFolder?: boolean } = {}): Promise<App> {
  const root = resolve(opts.root ?? process.cwd());
  const { config, path } = loadConfig(root, opts.config, { ownFolder: opts.ownFolder });
  const stateDir = resolve(root, config.stateDir);
  // a state folder outside the project says which project it belongs to
  if (relative(root, stateDir).startsWith('..') || isAbsolute(relative(root, stateDir))) {
    try {
      mkdirSync(stateDir, { recursive: true });
      if (!existsSync(join(stateDir, PROJECT_MARK))) writeFileSync(join(stateDir, PROJECT_MARK), `${JSON.stringify({ root }, null, 2)}\n`);
    } catch {
      /* the mark is a convenience */
    }
  }
  const bus = opts.bus ?? new EventBus();
  // no build/test commands configured: the project's CI pipeline says how it is built and tested
  const verifyFrom = applyPipelineVerify(root, config, stateDir, bus);
  const router = new Router(config, bus);
  // learned per-role quality, shared by every project of this user
  if (opts.learn !== false) router.learned = new ModelStats(join(kurultayHome(), 'model-stats.json'));
  // the capability profile is per user (measured once, see probe/profile.ts); a project-local
  // file from older versions is only used when there is no user profile yet
  const caps = loadProfile() ?? readCapabilitiesFile(join(stateDir, 'capabilities.json'));
  let probed = false;
  const endpoints = config.endpoints.filter((e) => !e.disabled);
  // a model of the profile counts only while the configuration still lists it (a model removed
  // from config.json, or a server renamed to another one, is not used from the old profile)
  const usable = (caps?.models ?? []).filter((m) => m.reachable && endpoints.some((e) => e.name === m.endpoint && (!e.models?.length || e.models.includes(m.model))));
  if (usable.length) {
    router.register(usable);
    probed = true;
    // models added to the config after the probe still work, with default capabilities until probed
    const known = new Set((caps?.models ?? []).map((m) => m.key));
    const fresh = endpoints.flatMap((e) => (e.models ?? []).filter((id) => !known.has(`${id}@${e.name}`)).map((id) => defaultCapabilities(id, e.name)));
    if (fresh.length) router.register(fresh);
  }
  if (router.size === 0 && opts.requireModels !== false) {
    router.register(await router.discover(opts.discoverTimeoutMs ? AbortSignal.timeout(opts.discoverTimeoutMs) : undefined));
  }
  return { root, stateDir, config, configPath: path, bus, router, materializer: new Materializer(root, stateDir), probed, verifyFrom };
}

/**
 * Semantic retrieval: find the embedding model and embed new/changed chunks
 * (incremental). Without an embedding model search stays BM25-only.
 */
export async function prepareRetrieval(app: App, index: ProjectIndex, opts: { signal?: AbortSignal; onProgress?: (done: number, total: number) => void } = {}): Promise<{ model?: string; embedded: number; vectors: number; error?: string }> {
  index.embedder ??= await resolveEmbedder(app.config, app.bus, opts.signal);
  if (!index.embedder) return { embedded: 0, vectors: 0 };
  try {
    const r = await index.buildVectors({ signal: opts.signal, onProgress: opts.onProgress });
    return { model: index.embedder.key, embedded: r.embedded, vectors: index.vectorCount };
  } catch (e) {
    const error = errorMessage(e);
    app.bus.warn('embeddings', `could not build vectors (${error}); search continues with BM25`);
    return { model: index.embedder.key, embedded: 0, vectors: index.vectorCount, error };
  }
}

/** Start the configured MCP servers (none configured → undefined). Call close() when done. */
export async function startMcp(app: App): Promise<McpManager | undefined> {
  if (!Object.keys(app.config.mcp?.servers ?? {}).length) return undefined;
  const m = new McpManager(app.config.mcp, app.bus);
  await m.start();
  return m;
}

export function loadOrBuildIndex(app: App, rebuild = false): { index: ProjectIndex; stats: ReturnType<ProjectIndex['build']> | undefined } {
  const index = (!rebuild && ProjectIndex.load(app.root, app.stateDir)) || new ProjectIndex(app.root, app.stateDir);
  // build() is incremental: unchanged files keep their symbols and summaries
  const stats = index.build({ include: app.config.index.include, exclude: app.config.index.exclude, maxFileBytes: app.config.index.maxFileBytes });
  index.save();
  return { index, stats };
}

/** loadOrBuildIndex() letting other work run while it scans and reads (the desktop's UI stays live on a large project). */
export async function loadOrBuildIndexAsync(app: App, opts: { onProgress?: (p: IndexProgress) => void; signal?: AbortSignal } = {}): Promise<{ index: ProjectIndex; stats: BuildStats }> {
  const index = ProjectIndex.load(app.root, app.stateDir) || new ProjectIndex(app.root, app.stateDir);
  const stats = await index.buildAsync({ include: app.config.index.include, exclude: app.config.index.exclude, maxFileBytes: app.config.index.maxFileBytes }, opts.onProgress, opts.signal);
  index.save();
  return { index, stats };
}
