import { writeFileAtomic } from './util/replace-file.js';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { getPath, SETTINGS_CATALOG, setPath } from './settings-catalog.js';

export type Role = 'planner' | 'coder' | 'summarizer' | 'reviewer' | 'judge' | 'fast';
export const ALL_ROLES: Role[] = ['planner', 'coder', 'summarizer', 'reviewer', 'judge', 'fast'];

export interface EndpointConfig {
  /** short unique name, e.g. "gpu1" */
  name: string;
  /** OpenAI-compatible base URL, e.g. http://10.1.2.3:8000/v1 */
  baseUrl: string;
  apiKey?: string;
  /** Restrict to these model ids. Empty/undefined = discover via GET /models */
  models?: string[];
  /** Max simultaneous requests to this endpoint (shared by its models). 0 = probe decides */
  maxConcurrency?: number;
  /** total time limit per request (overrides llm.timeoutMs) */
  timeoutMs?: number;
  /** overrides llm.firstTokenTimeoutMs for this endpoint */
  firstTokenTimeoutMs?: number;
  /** overrides llm.idleTimeoutMs for this endpoint */
  idleTimeoutMs?: number;
  headers?: Record<string, string>;
  disabled?: boolean;
  /** default roles for every model of this endpoint (a model's own `roles` wins) */
  roles?: Role[];
  /** models of this endpoint only take their roles (set for the `helper` section) */
  rolesOnly?: boolean;
  /**
   * Provider request limit (free tiers: e.g. NVIDIA NIM 40). Requests are spaced so the limit is
   * never hit; endpoints with the same base URL and key share it. 0/unset = no limit.
   */
  requestsPerMinute?: number;
}

export interface ModelOverride {
  /** a short name the app shows for it (a long model name does not fit the sidebar); the server is always asked by its own name */
  alias?: string;
  /**
   * The main model: preferred for coding and planning; the other models add candidates,
   * reviews and the light work around it (`orchestrator.primaryModel` is the short form).
   */
  primary?: boolean;
  /** API key for this model only (default: the endpoint's key) */
  apiKey?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  /** force-enable / disable native tool calling */
  nativeTools?: boolean;
  /** it sees pictures, or not, whatever the test found */
  images?: boolean;
  /** pin roles instead of using probe scores */
  roles?: Role[];
  /** use this model ONLY for its `roles` (other work goes to other models; it is a last resort when no other model is up) */
  rolesOnly?: boolean;
  disabled?: boolean;
  temperature?: number;
  /** false = do not apply the publisher's recommended sampling (llm/presets.ts) to this model */
  preset?: boolean;
  /**
   * Hybrid reasoning models (Qwen3): false (the default for them) adds the /no_think switch,
   * true keeps the hidden reasoning on.
   */
  thinking?: boolean;
  /** extra body fields merged into every request (e.g. {"top_k": 20}) */
  extraBody?: Record<string, unknown>;
  /** per-model timeouts (override endpoint and llm settings) */
  timeoutMs?: number;
  firstTokenTimeoutMs?: number;
  idleTimeoutMs?: number;
}

/**
 * Request watchdogs and what happens when a model stops answering.
 * Ideas: Codex stream_idle_timeout_ms, OpenCode/Kilo chunkTimeout,
 * oh-my-openagent runtime fallback.
 */
export interface LlmConfig {
  /** hard limit for one request, ms */
  timeoutMs: number;
  /** sessions, reviews, Jira works: a model silent this long (before or within its answer) → the person is asked, an automatic Jira work moves on */
  answerWaitMs: number;
  /** no first token (content, reasoning or tool call) within this time → timeout; 0 = off */
  firstTokenTimeoutMs: number;
  /** extra first-token allowance per prompt token (long prompts need prefill time), ms */
  prefillMsPerToken: number;
  /** stream silent for this long after it started → timeout; 0 = off */
  idleTimeoutMs: number;
  /** how often a timed-out request is retried on the SAME model before failing over (default 0) */
  timeoutRetries: number;
  /** a model that timed out is skipped by every worker for this long (doubles on repeats, ×8 max); 0 = off */
  timeoutCooldownMs: number;
  /** apply the publishers' recommended sampling settings to known model families (default true) */
  samplingPresets: boolean;
  /**
   * Switch a reasoning model's hidden thinking off for short structured answers (plans,
   * localisation, summaries) – they then come back in seconds instead of minutes. Coding,
   * reviews and the requirement check keep thinking. Default true.
   */
  quickStructured?: boolean;
}

export interface VerifyConfig {
  /** shell commands; empty string = skip */
  build?: string;
  test?: string;
  lint?: string;
  timeoutMs?: number;
  /**
   * with neither build nor test set, take them from the project's CI pipeline (.gitlab-ci.yml,
   * .github/workflows, azure-pipelines.yml, bitbucket-pipelines.yml …; default true)
   */
  fromPipeline?: boolean;
  /** the pipeline file, when the project keeps it under another name (e.g. "ci/pipeline.yml") */
  pipelineFile?: string;
  /**
   * when neither the configuration, a build skill nor the CI pipeline gives runnable commands,
   * take them from the project's build system (CMakeLists.txt, pom.xml, build.gradle…; default true)
   */
  fromBuildSystem?: boolean;
  /**
   * values for the variables the pipeline's build/test commands use but do not set (pipeline
   * inputs, CI/CD settings), e.g. { "BUILD_TYPE": "Release" }; the analysis looks for the
   * others in the code
   */
  variables?: Record<string, string>;
  /**
   * other build/test commands to try when the build fails with these (set at start: a skill's
   * commands come first, the CI pipeline's are tried when they fail); not read from the file
   */
  alternatives?: Array<{ build?: string; test?: string; source: string }>;
  /**
   * when the build or tests fail because of the work, further rounds fix the errors (default
   * true; false: the failure is only reported). A build that cannot run here at all – it fails
   * also without the changes – is never "fixed": the build/test step is skipped
   */
  fixFailures?: boolean;
  /**
   * when a build command an agent runs fails, build (and test) the untouched project once beside
   * it (default true): when that fails too, the agents are told at once not to repair the build
   * or its environment
   */
  earlyBaseline?: boolean;
}

export interface OrchestratorConfig {
  /** narrow the code down (files → functions) before the workers start (default true; projects with 8+ files) */
  localize?: boolean;
  /** save the winning, verified conversations as fine-tuning data (sessions/<id>/trajectories.jsonl; default true) */
  saveTrajectories?: boolean;
  /**
   * Models more than this many times slower than the best one are the last ones tried: they
   * come in when the faster models fail. Default 3; 0 turns the band off.
   */
  speedBand?: number;
  /** model id or key of the main model (see ModelOverride.primary) */
  primaryModel?: string;
  /** plan → execute → verify → requirement-check loops */
  maxIterations: number;
  maxStepsPerWorker: number;
  /** the desktop app: a task that asks no change is answered (a question) or planned (the cause of a problem) instead (default true) */
  autoPlan?: boolean;
  /** stop a worker after this many failing tool calls in a row */
  maxConsecutiveErrors?: number;
  /** the explore tool: a read-only helper agent with a fresh context answers broad questions (default true) */
  subagents?: boolean;
  /** steps of an explore helper, at most (default 15) */
  subagentSteps?: number;
  /** ask before merging results into the working tree */
  confirmMerge: boolean;
  /** tell workers to reproduce bugs with a failing test first and to leave tests behind (default true) */
  testFirst?: boolean;
  /** show the plan and wait for approval/feedback before writing code (console /plan, run --approve-plan) */
  approvePlan?: boolean;
  /** stop the run (resumable) after this many prompt+completion tokens; 0 = unlimited */
  maxTokens?: number;
  /** stop the run (resumable) after this many minutes; 0 = unlimited */
  maxMinutes?: number;
}

export interface IndexConfig {
  include: string[];
  exclude: string[];
  maxFileBytes: number;
  /** language for generated summaries (tr/en) */
  summaryLanguage: string;
  repoMapTokens: number;
}

export interface ToolsConfig {
  /**
   * lines read_file returns when no range is given (default 100; 800 for models with a window
   * of 64k tokens or more – they get a whole source file in one step instead of three)
   */
  readWindow?: number;
  /**
   * read-ahead: a read_file answer also names where the types and functions the shown code
   * uses are defined in other project files – the agent's likely next lookup (default true)
   */
  readAhead?: boolean;
  /**
   * Tool output longer than this (characters) is saved in full to
   * .kurultay/tool-output/ and the model gets the start and the end, the file's path and a
   * sha256 of the whole output; it can read_file the rest (default 8000).
   */
  maxToolOutputChars?: number;
  /** characters of a spilled output shown to the model, split between start and end (default 4000) */
  toolOutputPreviewChars?: number;
  /** a re-read of an unchanged file range returns a short note instead of the content again (default true) */
  readCache?: boolean;
  /**
   * MCP tool declarations are sent with every request. When they would take more than this
   * many tokens, the model gets two small tools instead – mcp_describe(name) and
   * mcp_call(name, arguments) – plus a one-line list of the tools (default 1500).
   */
  mcpToolBudgetTokens?: number;
  /**
   * force one edit format for every model (default: the format the probe measured best per
   * model); "lines" adds replace_lines (line numbers + anchor text) from the start
   */
  editFormat?: 'tool' | 'search_replace' | 'whole' | 'lines';
  allowCommands: boolean;
  /** an existing file must be read before it is edited/overwritten/deleted */
  requireReadBeforeEdit: boolean;
  commandTimeoutMs: number;
  /** regexes; commands matching any are refused */
  denyPatterns: string[];
  /**
   * compiler check after every edit: "auto" (C/C++ via compile_commands.json or the
   * local compiler, Java via javac), "off", or {".ext": "command {file}"}
   */
  syntaxCheck: 'auto' | 'off' | Record<string, string>;
  /** Java projects that must stay on an older Java: javac --release N in the post-edit check (e.g. 8) */
  javaRelease?: number;
  /**
   * an edit that adds syntax errors (missing brace, stray token…) to a file: "reject" (default)
   * takes it back and tells the model, "warn" keeps it and reports the errors
   */
  syntaxGate?: 'reject' | 'warn';
  /** "deny" (default): denyPatterns only; "allow": every command segment must match the allow-list */
  commandPolicy?: 'deny' | 'allow';
  /** extra allow-list regexes for commandPolicy "allow" */
  allowPatterns?: string[];
  /**
   * let the agent's own commands reach servers (curl, wget, Invoke-WebRequest, ssh, telnet…;
   * default false) – the build and test commands and their build tools are not affected
   */
  allowNetworkCommands?: boolean;
  /** remove KEY/TOKEN/SECRET/PASSWORD… variables from model commands' environment (default true) */
  scrubEnv?: boolean;
  /** environment variable names to keep even though they look secret */
  envPassthrough?: string[];
  /** OS-level sandbox for model commands: "off" (default), "auto" (bubblewrap when usable), "bwrap" (required) */
  osSandbox?: 'off' | 'auto' | 'bwrap';
  /** allow network inside the OS sandbox (default false) */
  osSandboxNetwork?: boolean;
  /** extra writable paths inside the OS sandbox (e.g. ~/.m2, ~/.gradle caches) */
  osSandboxWritable?: string[];
}

export interface EmbeddingsConfig {
  /** "auto" (default): use an embedding model if an endpoint lists one; "off": BM25 only */
  mode?: 'auto' | 'off';
  /** endpoint name serving the embedding model (default: search all / the first) */
  endpoint?: string;
  /** embedding model id (default: the first id that looks like one: *embed*, bge-, e5-, gte-) */
  model?: string;
  timeoutMs?: number;
}

export interface SkillsConfig {
  /** extra skill directories / files */
  paths: string[];
  /** skill names to ignore */
  disabled: string[];
  /** also read ~/.kurultay/skills, ~/.agents/skills, ~/.claude/skills */
  includeUser: boolean;
  /** max skills preloaded per worker (explicit selections not counted) */
  maxPreload: number;
}

export interface JiraConfig {
  /** e.g. https://jira.company.local (Server / Data Center) or https://company.atlassian.net (Cloud) */
  url: string;
  /** user name (Server/DC with password) or e-mail address (Cloud with an API token) */
  username?: string;
  password?: string;
  /** personal access token (Server/DC, sent as Bearer) or Cloud API token (sent with the e-mail as username) */
  token?: string;
  /** the word that marks a request in a comment on an issue handed to Kurultay (default "@kurultay") */
  mention?: string;
  /** replaces the built-in query (assigned to you, not done) */
  jql?: string;
  /** minutes between two looks at Jira in watch mode (default 5) */
  intervalMinutes?: number;
  /**
   * seconds between two looks at the issue Kurultay is working on (default 30): a changed
   * description or a new comment with the mention reaches the running work at once
   */
  pollSeconds?: number;
  /**
   * when no model answers, keep trying this many minutes (default 120); then a comment on the
   * issue, the next issue, and this one again on a later look – from where it stopped
   */
  maxWaitMinutes?: number;
  /** longest pause between two tries while no model answers (default 5 minutes) */
  retryMinutes?: number;
  /** analyse the repository (architecture, file summaries, notes) on its first issue (default true) */
  analyze?: boolean;
  /** analyse it again when this many files changed since (default 30) */
  reanalyzeFiles?: number;
  /**
   * optional: Jira project key → repository URL when issues of several projects live in
   * different repositories ("*" = any other project). In the app it is chosen already in the window
   * of Run and Queue. On the command line gitlab.repo is used without it, and a line "repo: <url>"
   * in the description overrides both for one issue.
   */
  repos?: Record<string, string>;
  /** write the result (merge request, summary, tests) as a comment on the issue (default true) */
  comment?: boolean;
  /**
   * end the branch name with a few English words for the work, written by a model from the issue
   * (kurultay/ABC-12-show-threat-id-column); the merge request is titled with them too (default true)
   */
  describeBranch?: boolean;
  /** move the issue to this status after the merge request was opened (e.g. "In Review"; default: leave it) */
  transition?: string;
}

export interface GitLabConfig {
  /** the server is Azure DevOps (activeGit says so): git is given the sign-in with its first request there (see signInFirst) */
  azure?: boolean;
  /** the repository the Jira work is done in, e.g. https://gitlab.company.local/team/app.git */
  repo?: string;
  /** GitLab base URL, e.g. https://gitlab.company.local (default: taken from the repository URL) */
  url?: string;
  /** user name and password for git over HTTPS */
  username?: string;
  password?: string;
  /** personal access token (scope api): opens the merge request through the API; without it git push options are used */
  token?: string;
  /** branch the merge request targets (default: the repository's default branch) */
  targetBranch?: string;
  /**
   * prefix of the branch Kurultay works on, joined with the issue key: "feature/" → feature/ABC-12
   * (default "kurultay/"). A "{key}" in it marks where the key goes: "feature/{key}-ai".
   */
  branchPrefix?: string;
  /** where the repositories are cloned (default ~/.kurultay/jira-work) */
  workDir?: string;
  /**
   * follow the merge request's CI pipeline (needs the token; default true): a pass – no waiting –
   * sees how it ended; a failure caused by the change is fixed on the same branch
   */
  followPipeline?: boolean;
  /** fix rounds for a failing pipeline, at most (default 2; 0 = only report it) */
  pipelineFixRounds?: number;
  /** how long a pipeline is followed before Kurultay stops looking (minutes, default 120) */
  pipelineWaitMinutes?: number;
  /**
   * follow the comments on the merge request (needs the token; default true): an unresolved
   * thread – or a comment with the mention – gets a round on the same branch; the thread is
   * answered and, when a commit addressed it, resolved
   */
  followMrComments?: boolean;
  /**
   * when the merge request of an issue's work is merged, its work tree goes by itself (needs the token; default true):
   * only when everything in it is in what was merged – else it is kept, and says why
   */
  cleanMerged?: boolean;
}

export interface ReviewConfig {
  /** the language the review's comments and summary are written in (default Turkish) */
  language?: string;
}

export interface KurultayConfig {
  endpoints: EndpointConfig[];
  models: Record<string, ModelOverride>;
  verify: VerifyConfig;
  orchestrator: OrchestratorConfig;
  index: IndexConfig;
  tools: ToolsConfig;
  skills: SkillsConfig;
  llm: LlmConfig;
  embeddings?: EmbeddingsConfig;
  /** MCP servers the agents get: {"servers": {"name": {"command": "...", "args": []}}} */
  mcp?: McpConfig;
  /** Jira: issues assigned to you that mention @kurultay are done and sent as merge requests (`kurultay jira`) */
  jira?: JiraConfig;
  /** GitLab access for the Jira work: clone, push, merge request */
  gitlab?: GitLabConfig;
  /**
   * Azure DevOps (Server 2022 and later, or Services) in place of GitLab: the same settings – url is
   * the collection address (https://server/tfs/DefaultCollection), token a personal access token.
   * The one with a token is used (GitLab when both have one); see activeGit.
   */
  azure?: GitLabConfig;
  /** merge request reviews (desktop: Review) */
  review?: ReviewConfig;
  /** where per-project state lives (relative to project root) */
  stateDir: string;
}

export const DEFAULT_CONFIG: Omit<KurultayConfig, 'endpoints'> = {
  models: {},
  verify: { build: '', test: '', lint: '', timeoutMs: 15 * 60_000 },
  orchestrator: {
    maxIterations: 4,
    maxStepsPerWorker: 0,
    maxConsecutiveErrors: 6,
    confirmMerge: false,
  },
  index: {
    include: [],
    exclude: [],
    maxFileBytes: 512 * 1024,
    summaryLanguage: 'en',
    repoMapTokens: 2048,
  },
  tools: {
    allowCommands: true,
    requireReadBeforeEdit: true,
    commandTimeoutMs: 10 * 60_000,
    syntaxCheck: 'auto',
    denyPatterns: [
      '\\brm\\s+-rf\\s+/(\\s|$)',
      '\\bmkfs\\b',
      '\\bdd\\s+if=',
      ':\\(\\)\\s*\\{\\s*:\\|:&\\s*\\};:',
      '\\bshutdown\\b',
      '\\breboot\\b',
      '\\bgit(?:\\s+(?:-[cC]\\s+\\S+|--?[\\w-]+(?:=\\S+)?))*\\s+push\\b',
      '\\bcurl\\b[^|]*\\|\\s*(ba)?sh',
    ],
  },
  skills: { paths: [], disabled: [], includeUser: true, maxPreload: 3 },
  llm: {
    timeoutMs: 10 * 60_000,
    answerWaitMs: 10 * 60_000,
    firstTokenTimeoutMs: 180_000,
    prefillMsPerToken: 2,
    idleTimeoutMs: 90_000,
    timeoutRetries: 0,
    timeoutCooldownMs: 120_000,
    samplingPresets: true,
  },
  stateDir: '.kurultay',
};

/** Per-user Kurultay folder (global config, capability cache, console history). KURULTAY_HOME overrides. */
/**
 * The main model, as the app shows it and the router prefers it: the one marked primary (ModelOverride.primary or
 * orchestrator.primaryModel), else the first model of the first server that is not only a helper. A model key
 * (`model@endpoint`) or, as written in orchestrator.primaryModel, a model name.
 */
export function primaryModelOf(cfg: Pick<KurultayConfig, 'endpoints' | 'models' | 'orchestrator'>): string | undefined {
  const marked = Object.entries(cfg.models ?? {}).find(([, m]) => m?.primary)?.[0] ?? cfg.orchestrator?.primaryModel;
  if (marked) return marked;
  const first = (cfg.endpoints ?? []).find((e) => !e.rolesOnly && !e.disabled);
  return first?.models?.[0] ? `${first.models[0]}@${first.name}` : undefined;
}

export function kurultayHome(): string {
  return process.env.KURULTAY_HOME || join(homedir(), '.kurultay');
}

/** A project's own configuration: kurultay.config.json in its folder, or config.json in its state folder. */
export const CONFIG_FILE_NAMES = ['kurultay.config.json'];

/** In a project's state folder under ~/.kurultay/projects: which folder it belongs to. */
export const PROJECT_MARK = 'project.json';

/** The folder Kurultay kept in a project up to 0.3.17 (and still keeps in folders it makes itself). */
export const LEGACY_STATE_DIR = '.kurultay';

const inside = (child: string, parent: string): boolean => {
  const rel = relative(resolve(parent), resolve(child));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
};

/** The name of a project's folder under ~/.kurultay/projects: its folder name and a mark of its whole path. */
export function projectSlug(root: string): string {
  const abs = resolve(root);
  const key = process.platform === 'win32' ? abs.toLowerCase() : abs;
  const name = (basename(abs) || 'project').replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 60);
  return `${name}-${createHash('sha256').update(key).digest('hex').slice(0, 10)}`;
}

/**
 * Where Kurultay keeps what it knows about a project – index, analysis, sessions, skills, rules.
 * Nothing is written into the user's project: the folder is ~/.kurultay/projects/<name>-<mark>.
 * A folder Kurultay made itself (under ~/.kurultay, or the clone folder of the Jira work) keeps
 * its state inside, so that it goes with the folder. `stateDir` of the configuration: a relative
 * name other than ".kurultay" keeps the state in the project under that name (the user's choice);
 * an absolute path is the place the project folders are kept in.
 */
export function projectStateDir(root: string, stateDir?: string, ownFolders: Array<string | undefined> = []): string {
  const abs = resolve(root);
  const d = stateDir?.trim();
  if (d && isAbsolute(d)) return join(d, projectSlug(abs));
  if (d && d !== LEGACY_STATE_DIR) return resolve(abs, d);
  if ([kurultayHome(), ...ownFolders].some((f) => f?.trim() && inside(abs, f.trim().replace(/^~(?=$|[\\/])/, homedir())))) return join(abs, LEGACY_STATE_DIR);
  return join(kurultayHome(), 'projects', projectSlug(abs));
}

/**
 * The state folder of a project for a caller that has no configuration at hand: the one its
 * configuration names, else the default place.
 */
export function stateDirFor(root: string): string {
  try {
    return loadConfig(root).config.stateDir;
  } catch {
    // no configuration that can be read: the default place (what an earlier version kept in the project moves there as well)
    const dir = projectStateDir(root);
    if (!inside(dir, root)) adoptLegacyState(root, dir);
    return dir;
  }
}

/**
 * A project of an earlier version has its state in <project>/.kurultay: moved to the state
 * folder once, and the folder in the project removed. What the state folder already has stays
 * (it is the newer one). Worktrees stay where git knows them. Returns what was moved.
 */
export function adoptLegacyState(root: string, target: string): string[] {
  const legacy = join(resolve(root), LEGACY_STATE_DIR);
  const moved: string[] = [];
  try {
    if (resolve(target) === legacy || inside(target, legacy) || !statSync(legacy).isDirectory()) return moved;
  } catch {
    return moved;
  }
  const move = (from: string, to: string, name: string): boolean => {
    try {
      if (!existsSync(to)) {
        mkdirSync(dirname(to), { recursive: true });
        try {
          renameSync(from, to);
        } catch {
          // another disk: copied, then removed
          cpSync(from, to, { recursive: true });
          rmSync(from, { recursive: true, force: true });
        }
        moved.push(name);
        return true;
      }
      if (statSync(from).isDirectory() && statSync(to).isDirectory()) {
        let all = true;
        for (const e of readdirSync(from)) all = move(join(from, e), join(to, e), `${name}/${e}`) && all;
        if (all) rmdirSync(from);
        return all;
      }
      // the state folder has it already: the newer one stays
      rmSync(from, { recursive: true, force: true });
      return true;
    } catch {
      return false;
    }
  };
  try {
    let all = true;
    for (const e of readdirSync(legacy)) {
      // git keeps the path of a worktree: one that exists stays where it is
      if (e === 'worktrees' && readdirSync(join(legacy, e)).length) {
        all = false;
        continue;
      }
      all = move(join(legacy, e), join(target, e), e) && all;
    }
    if (all) rmdirSync(legacy);
  } catch {
    /* what could not be moved stays in the project */
  }
  return moved;
}


/** ~/.kurultay/settings.json: every setting with a default (timeouts, Jira timings, limits). */
export function settingsPath(): string {
  return join(kurultayHome(), 'settings.json');
}

/**
 * What settings.json holds: every setting a user may change (src/settings-catalog.ts), with its
 * default. config.json keeps only what has to be entered – the models, Jira and GitLab access –
 * so it stays short. An empty text means "not set"; "auto" and 0 mean "Kurultay decides" where
 * the setting says so.
 */
export const SETTINGS_TEMPLATE = buildSettingsTemplate();

type Section = Record<string, number | boolean | string | string[] | Record<string, unknown>>;
export type SettingsTemplate = Record<string, unknown> & { llm: Section; jira: Section; agents: Section; verify: Section; gitlab: Section };

function buildSettingsTemplate(): SettingsTemplate {
  const out: Record<string, unknown> = {
    $comment:
      'Kurultay settings with their default values – the desktop app\'s Settings screen shows each one with an explanation (ⓘ). Change what you need; a line you delete takes its default again, an empty text means "not set". The models and the Jira / GitLab access are in config.json next to this file. Any setting may also go into config.json or a project\'s kurultay.config.json, which win over this file.',
  };
  for (const d of SETTINGS_CATALOG) setPath(out, d.path, structuredClone(d.default));
  // the mention word is entered with the Jira access; its default is kept here as before
  setPath(out, 'jira.mention', '@kurultay');
  return out as SettingsTemplate;
}

/**
 * settings.json with every setting: written with the defaults when there is none, completed with
 * the settings it does not have yet (new ones of a later version) – the values in it are never
 * changed. Returns its path when it was written.
 */
export function ensureSettingsFile(): string | undefined {
  const file = settingsPath();
  try {
    if (!existsSync(file)) {
      mkdirSync(kurultayHome(), { recursive: true });
      writeFileAtomic(file, JSON.stringify(SETTINGS_TEMPLATE, null, 2) + '\n');
      return file;
    }
    const cur = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    if (!cur || typeof cur !== 'object' || Array.isArray(cur)) return undefined; // a broken file is reported elsewhere, not replaced
    const next = structuredClone(cur) as Record<string, unknown>;
    let added = 0;
    for (const d of SETTINGS_CATALOG) {
      if (getPath(next, d.path) !== undefined) continue;
      // a section the user replaced with something that is not an object is left alone
      const keys = d.path.split('.');
      const blocked = keys.slice(0, -1).some((_, i) => {
        const p = getPath(next, keys.slice(0, i + 1).join('.'));
        return p !== undefined && (typeof p !== 'object' || Array.isArray(p) || p === null);
      });
      if (blocked) continue;
      setPath(next, d.path, structuredClone(d.default));
      added++;
    }
    if (!added) return undefined;
    writeFileAtomic(file, JSON.stringify(next, null, 2) + '\n');
    return file;
  } catch {
    return undefined; // a read-only home or a broken file: the defaults apply anyway
  }
}

/** Empty texts in settings.json mean "not set": left out, so the built-in default applies. */
function withoutEmpty(v: unknown): unknown {
  if (Array.isArray(v) || !v || typeof v !== 'object') return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (typeof x === 'string' && x.trim() === '') continue;
    out[k] = withoutEmpty(x);
  }
  return out;
}

/** settings.json, if there is one (a broken one is reported, not ignored). */
function readSettings(): Record<string, unknown> | undefined {
  const file = settingsPath();
  if (!existsSync(file)) return undefined;
  const v = readJson(file);
  return v && typeof v === 'object' && !Array.isArray(v) ? (withoutEmpty(v) as Record<string, unknown>) : undefined;
}

export function interpolateEnv(value: unknown): unknown {
  if (typeof value === 'string') {
    // ${X:-default} as in a shell: the default when X is unset or empty
    return value.replace(/\$\{([A-Z0-9_]+)(?::-([^}]*))?\}/gi, (_m, name: string, def?: string) => (def !== undefined && !process.env[name] ? def : process.env[name] ?? ''));
  }
  if (Array.isArray(value)) return value.map(interpolateEnv);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = interpolateEnv(v);
    return out;
  }
  return value;
}

function deepMerge<T>(base: T, over: unknown): T {
  if (!over || typeof over !== 'object' || Array.isArray(over)) return (over === undefined ? base : (over as T));
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(over as Record<string, unknown>)) {
    const b = (base as Record<string, unknown>)[k];
    out[k] = b && typeof b === 'object' && !Array.isArray(b) && v && typeof v === 'object' && !Array.isArray(v) ? deepMerge(b, v) : v;
  }
  return out as T;
}

export class ConfigError extends Error {}

export function validateConfig(cfg: KurultayConfig): void {
  if (!Array.isArray(cfg.endpoints) || cfg.endpoints.length === 0) {
    throw new ConfigError('The configuration needs at least one endpoint ("baseUrl" or "endpoints").');
  }
  const names = new Set<string>();
  for (const ep of cfg.endpoints) {
    if (!ep.name || !/^[A-Za-z0-9_.-]+$/.test(ep.name)) throw new ConfigError(`Invalid endpoint name: "${ep.name}"`);
    if (names.has(ep.name)) throw new ConfigError(`Duplicate endpoint name: ${ep.name}`);
    names.add(ep.name);
    try {
      const u = new URL(ep.baseUrl);
      if (!/^https?:$/.test(u.protocol)) throw new Error();
    } catch {
      throw new ConfigError(`Invalid baseUrl for endpoint "${ep.name}": ${ep.baseUrl}`);
    }
  }
  for (const k of ['timeoutMs', 'firstTokenTimeoutMs', 'prefillMsPerToken', 'idleTimeoutMs', 'timeoutRetries', 'timeoutCooldownMs'] as const) {
    const v = cfg.llm[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new ConfigError(`llm.${k} must be zero or a positive number (value: ${JSON.stringify(v)})`);
  }
  if (typeof cfg.llm.answerWaitMs !== 'number' || !(cfg.llm.answerWaitMs >= 60_000) || !Number.isFinite(cfg.llm.answerWaitMs)) throw new ConfigError(`llm.answerWaitMs must be at least 60000 ms, one minute (value: ${JSON.stringify(cfg.llm.answerWaitMs)})`);
  if (cfg.llm.timeoutMs < 1000) throw new ConfigError('llm.timeoutMs must be at least 1000 ms');
  for (const [key, m] of Object.entries(cfg.models ?? {})) {
    for (const r of m.roles ?? []) if (!ALL_ROLES.includes(r)) throw new ConfigError(`Unknown role "${r}" for model ${key} (valid: ${ALL_ROLES.join(', ')})`);
    if (m.rolesOnly && !m.roles?.length) throw new ConfigError(`Model ${key} has rolesOnly but no roles`);
  }
  for (const ep of cfg.endpoints) {
    for (const r of ep.roles ?? []) if (!ALL_ROLES.includes(r)) throw new ConfigError(`Unknown role "${r}" for endpoint ${ep.name} (valid: ${ALL_ROLES.join(', ')})`);
    if (ep.rolesOnly && !ep.roles?.length) throw new ConfigError(`Endpoint ${ep.name} has rolesOnly but no roles`);
  }
}

/** A project's own configuration file: in its folder, in its state folder, or (not moved yet) in the folder of an earlier version. */
function projectConfigFile(projectRoot: string): string | undefined {
  const root = resolve(projectRoot);
  return [...CONFIG_FILE_NAMES.map((n) => join(root, n)), join(projectStateDir(root), 'config.json'), join(root, LEGACY_STATE_DIR, 'config.json')].find((p) => existsSync(p) && resolve(p) !== resolve(kurultayHome(), 'config.json'));
}

export function findConfigFile(projectRoot: string, explicit?: string): string | undefined {
  if (explicit) return resolve(explicit);
  const own = projectConfigFile(projectRoot);
  if (own) return own;
  const home = join(kurultayHome(), 'config.json');
  if (existsSync(home)) return home;
  return undefined;
}

/**
 * `ownFolder`: the folder is one Kurultay (or its caller) made for this work and throws away with
 * it – an evaluation's copy of a project: its state stays inside it.
 */
export function loadConfig(projectRoot: string, explicit?: string, opts: { ownFolder?: boolean } = {}): { config: KurultayConfig; path: string } {
  const path = findConfigFile(projectRoot, explicit);
  if (!path || !existsSync(path)) {
    throw new ConfigError(
      `No configuration found. Copy config_template.json from the Kurultay folder to ${join(kurultayHome(), 'config.json')} and fill in the <...> values; or run "kurultay" for the guided setup, or "kurultay init" in the project root.`,
    );
  }
  const json = readJson(path);
  const unfilled = placeholdersIn(json);
  if (unfilled.length) {
    throw new ConfigError(`${path} still has values to fill in: ${unfilled.join(', ')} – replace each <...> with your value, or delete a section you do not use (jira, gitlab, helper).`);
  }
  let raw = normalizeRawConfig(json);
  // a project config without endpoints (build/test commands, rules) extends the user's config
  const home = join(kurultayHome(), 'config.json');
  const eps = (raw as { endpoints?: unknown[] } | null)?.endpoints;
  if (resolve(path) !== resolve(home) && (!Array.isArray(eps) || !eps.length) && existsSync(home)) {
    const base = normalizeRawConfig(readJson(home)) as Record<string, unknown>;
    raw = deepMerge(base, raw as Record<string, unknown>);
    (raw as { endpoints?: unknown[] }).endpoints = base.endpoints as unknown[];
  }
  // An explicit or user-level config with the models still gets the project's own settings
  // (build/test commands, rules): without them nothing is verified and no race runs.
  const project = projectConfigFile(projectRoot);
  if (project && resolve(project) !== resolve(path)) {
    const own = normalizeRawConfig(readJson(project)) as Record<string, unknown> | null;
    const ownEps = (own as { endpoints?: unknown[] } | null)?.endpoints;
    if (own && (!Array.isArray(ownEps) || !ownEps.length)) {
      const eps = (raw as { endpoints?: unknown[] }).endpoints;
      raw = deepMerge(raw as Record<string, unknown>, own);
      (raw as { endpoints?: unknown[] }).endpoints = eps;
    }
  }
  // settings.json under everything: the config files win over it
  const settings = readSettings();
  if (settings) raw = deepMerge(settings, raw as Record<string, unknown>);
  const config = withEnvTokens(parseConfig(raw));
  // the state folder as a whole path; what an earlier version kept in the project moves there once
  config.stateDir = projectStateDir(projectRoot, config.stateDir, [config.gitlab?.workDir, opts.ownFolder ? projectRoot : undefined]);
  if (!inside(config.stateDir, projectRoot)) adoptLegacyState(projectRoot, config.stateDir);
  else keepOutOfGit(config.stateDir, projectRoot);
  return { config, path: existsSync(path) ? path : (findConfigFile(projectRoot, explicit) ?? path) };
}

/**
 * Kurultay's state folder inside a git work tree (a Jira issue's work tree in Kurultay's own folder) is no change of
 * the work: a .gitignore of "*" in it hides it – and itself – from git, in every work tree of the repository, without
 * a line in the repository (its info/exclude is the person's when the tree is a work tree of their folder). Before,
 * a Local issue's Changes listed its thousands of files.
 */
export function keepOutOfGit(stateDir: string, root: string): void {
  try {
    if (!existsSync(join(root, '.git'))) return;
    const ignore = join(stateDir, '.gitignore');
    if (existsSync(ignore)) return;
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(ignore, '# Kurultay\'s own folder: not part of the work\n*\n');
  } catch {
    /* a folder that cannot be written: git shows it, the commit still leaves it out */
  }
}

/** Values of the template still written as <...> (the user has not filled them in), as paths like jira.url or models[1]. */
export function placeholdersIn(value: unknown, at = ''): string[] {
  if (typeof value === 'string') return /^<[^<>]*>$/.test(value.trim()) ? [at || '(value)'] : [];
  if (Array.isArray(value)) return value.flatMap((v, i) => placeholdersIn(v, `${at}[${i}]`));
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([k, v]) => (k.startsWith('$') ? [] : placeholdersIn(v, at ? `${at}.${k}` : k)));
  }
  return [];
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new ConfigError(`could not read ${path}: ${(e as Error).message}`);
  }
}

/**
 * Accepts the short form – one server, one key, a list of model names:
 *
 *   { "baseUrl": "http://10.0.0.5:8000/v1", "apiKey": "${KEY}",
 *     "models": ["qwen3-coder-30b", "gpt-oss-120b", { "id": "other", "apiKey": "${OTHER_KEY}" }] }
 *
 * and model entries inside `endpoints[].models` given as objects ({ id, apiKey, contextWindow… }).
 * Everything is normalised to `endpoints[]` with string model lists plus per-model
 * settings in the `models` map (keyed "model@endpoint"). Models without their own
 * apiKey use the endpoint's key.
 */
export function normalizeRawConfig(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const r: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
  const overrides: Record<string, Record<string, unknown>> = r.models && typeof r.models === 'object' && !Array.isArray(r.models) ? { ...(r.models as Record<string, Record<string, unknown>>) } : {};
  const list = Array.isArray(r.models) ? (r.models as unknown[]) : undefined;
  let endpoints = Array.isArray(r.endpoints) ? (r.endpoints as Array<Record<string, unknown>>).map((e) => ({ ...e })) : [];
  if (typeof r.baseUrl === 'string' && r.baseUrl.trim()) {
    const main: Record<string, unknown> = { name: typeof r.endpointName === 'string' && r.endpointName ? r.endpointName : 'main', baseUrl: r.baseUrl, models: list ?? [] };
    for (const k of ['apiKey', 'maxConcurrency', 'timeoutMs', 'firstTokenTimeoutMs', 'idleTimeoutMs', 'headers'] as const) if (r[k] !== undefined) main[k] = r[k];
    endpoints = [main, ...endpoints];
    for (const k of ['baseUrl', 'apiKey', 'endpointName', 'maxConcurrency', 'timeoutMs', 'firstTokenTimeoutMs', 'idleTimeoutMs', 'headers']) delete r[k];
  } else if (list) {
    if (endpoints.length !== 1 || r.baseUrl !== undefined) throw new ConfigError('A "models" list needs a top-level "baseUrl" (or exactly one entry in "endpoints").');
    endpoints[0].models = list;
  }
  // helper: a small extra model (e.g. on this PC) for the light work only – summaries, compaction
  // (an address left empty in the settings: no helper, its models are kept for the next address)
  if ((r.helper as { baseUrl?: unknown } | null | undefined)?.baseUrl === '') delete r.helper;
  if (r.helper !== undefined) {
    const h = r.helper as Record<string, unknown>;
    if (!h || typeof h !== 'object' || typeof h.baseUrl !== 'string' || !h.baseUrl.trim()) throw new ConfigError('"helper" needs a "baseUrl" (and usually "models")');
    const name = typeof h.name === 'string' && h.name ? h.name : 'helper';
    const roles = Array.isArray(h.roles) && h.roles.length ? (h.roles as unknown[]).map(String) : ['fast', 'summarizer'];
    const ep: Record<string, unknown> = { name, baseUrl: h.baseUrl, apiKey: h.apiKey ?? 'none', models: Array.isArray(h.models) ? h.models : [] };
    for (const k of ['maxConcurrency', 'timeoutMs', 'firstTokenTimeoutMs', 'idleTimeoutMs', 'headers'] as const) if (h[k] !== undefined) ep[k] = h[k];
    ep.roles = roles;
    ep.rolesOnly = true;
    endpoints.push(ep);
    delete r.helper;
  }
  for (const ep of endpoints) {
    if (!Array.isArray(ep.models)) continue;
    ep.models = (ep.models as unknown[])
      .map((m) => {
        if (typeof m === 'string') return m.trim();
        if (m && typeof m === 'object' && typeof (m as { id?: unknown }).id === 'string') {
          const { id, ...rest } = m as Record<string, unknown> & { id: string };
          const key = `${id.trim()}@${String(ep.name)}`;
          if (Object.keys(rest).length) overrides[key] = { ...(overrides[key] ?? {}), ...rest };
          return id.trim();
        }
        throw new ConfigError(`Invalid model entry in endpoint "${String(ep.name)}": ${JSON.stringify(m)} (use a name or {"id": "...", "apiKey": "..."})`);
      })
      .filter(Boolean);
  }
  r.endpoints = endpoints;
  r.models = overrides;
  return r;
}

/** GITLAB_TOKEN and AZURE_TOKEN stand for the token of their section when it has none (the section is made for it when there is none). */
export function withEnvTokens<T extends Pick<KurultayConfig, 'gitlab' | 'azure'>>(config: T, env: NodeJS.ProcessEnv = process.env): T {
  for (const [k, v] of [['gitlab', env.GITLAB_TOKEN], ['azure', env.AZURE_TOKEN]] as const) {
    if (!v?.trim() || config[k]?.token) continue;
    config[k] = { ...(config[k] ?? {}), token: v.trim() };
  }
  return config;
}

export type GitKind = 'gitlab' | 'azure';

/**
 * The git server the work uses – its kind and settings: the one whose token is set (GitLab when
 * both are; Settings lets only one be set up). Neither: GitLab, as before Azure DevOps came.
 */
export function activeGit(config: Pick<KurultayConfig, 'gitlab' | 'azure'>): { kind: GitKind; cfg: GitLabConfig } {
  const azure = config.azure?.token ? true : !config.gitlab?.token && !gitConfigured(config.gitlab) && gitConfigured(config.azure);
  if (!azure || config.gitlab?.token) return { kind: 'gitlab', cfg: config.gitlab ?? {} };
  // how the work goes (follow the pipeline and the comments, the clone folder) is set once, in the Git
  // tab, for whichever server is used: Azure takes those of the gitlab section it does not set itself
  const shared: GitLabConfig = {};
  for (const k of GIT_WORK_KEYS) if (config.gitlab?.[k] !== undefined) (shared as Record<string, unknown>)[k] = config.gitlab[k];
  return { kind: 'azure', cfg: { ...shared, ...(config.azure ?? {}), azure: true } };
}

/** the settings of the git work itself – not of a server – shared by GitLab and Azure DevOps */
const GIT_WORK_KEYS = ['followPipeline', 'pipelineFixRounds', 'pipelineWaitMinutes', 'followMrComments', 'cleanMerged', 'workDir', 'branchPrefix'] as const;

const gitConfigured = (g?: GitLabConfig) => !!(g?.url?.trim() || g?.repo?.trim() || g?.token);

export function parseConfig(raw: unknown): KurultayConfig {
  // a copy of the defaults: a section the file leaves out must not be the shared default object
  // (a change to one loaded config would show up in every later one)
  const merged = deepMerge({ ...structuredClone(DEFAULT_CONFIG), endpoints: [] } as KurultayConfig, normalizeRawConfig(interpolateEnv(raw)));
  merged.endpoints = (merged.endpoints || []).map((e) => ({ ...e, baseUrl: e.baseUrl.replace(/\/+$/, '') }));
  // "Kurultay decides" in settings.json: the same as leaving the setting out
  if ((merged.tools.editFormat as string | undefined) === 'auto') delete merged.tools.editFormat;
  if (merged.tools.readWindow === 0) delete merged.tools.readWindow;
  validateConfig(merged);
  return merged;
}

export function modelKey(model: string, endpoint: string): string {
  return `${model}@${endpoint}`;
}

export const SAMPLE_CONFIG = {
  $comment:
    'Kurultay configuration. One OpenAI-compatible endpoint (vLLM, llama.cpp server, Ollama, LM Studio, TGI, LiteLLM...) with one API key; list the model names below. A model that needs its own key: {"id": "name", "apiKey": "..."}. An empty list uses every model the endpoint reports. ${ENV_VAR} works in any value. More servers: add an "endpoints" array.',
  baseUrl: 'http://127.0.0.1:8000/v1',
  apiKey: '${KURULTAY_API_KEY:-none}',
  models: ['qwen3-coder-30b', 'gpt-oss-20b'],
  verify: { build: '', test: '', lint: '' },
  orchestrator: { maxIterations: 4, maxStepsPerWorker: 0, confirmMerge: false },
  index: { include: [], exclude: [], summaryLanguage: 'en', repoMapTokens: 2048 },
};

/** An MCP server the agents are given (Settings › Agents › MCP servers). */
export interface McpServerConfig {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  /** set false to keep the entry in the config without starting it */
  enabled?: boolean;
  /** per tools/call timeout */
  timeoutMs?: number;
  /** only expose these tools (default: all) */
  tools?: string[];
  /** tools that only read */
  readOnlyTools?: string[];
}

export interface McpConfig {
  servers: Record<string, McpServerConfig>;
}
