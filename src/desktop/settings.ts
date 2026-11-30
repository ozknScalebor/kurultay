import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ConfigError, ensureSettingsFile, kurultayHome, normalizeRawConfig, parseConfig, placeholdersIn, SETTINGS_TEMPLATE, settingsPath } from '../config.js';
import { errorMessage } from '../util/async.js';

/**
 * Settings screen of the desktop app: ~/.kurultay/config.json holds what has to be entered (the
 * model server, Jira and GitLab access), ~/.kurultay/settings.json every value with a default.
 * The screen edits the short form of config.json; whatever else the file holds (more servers,
 * per-model settings, MCP…) is kept as it is.
 */

export interface AccessForm {
  baseUrl: string;
  apiKey: string;
  models: string[];
  helper: { baseUrl: string; models: string[] };
  jira: { url: string; token: string; username: string; mention: string };
  gitlab: { repo: string; token: string; targetBranch: string };
}

/** The General tab: the settings a user changes, in the units the screen shows. */
export interface GeneralForm {
  firstTokenSeconds: number;
  silenceSeconds: number;
  totalMinutes: number;
  hedgeSeconds: number;
  jiraEveryMinutes: number;
  jiraReadSeconds: number;
  waitForModelsMinutes: number;
  reanalyseFiles: number;
  stepsPerAgent: number;
  fixRounds: number;
  commandMinutes: number;
  buildTestMinutes: number;
}

export type Theme = 'dark' | 'light';

export interface SettingsView {
  configPath: string;
  settingsPath: string;
  /** config.json exists */
  configured: boolean;
  /** values still written as <...> in config.json */
  unfilled: string[];
  /** config.json cannot be read or is not valid */
  error?: string;
  access: AccessForm;
  general: GeneralForm;
  theme: Theme;
}

export const userConfigPath = () => join(kurultayHome(), 'config.json');

function readJson(file: string): Record<string, unknown> {
  if (!existsSync(file)) return {};
  const v = JSON.parse(readFileSync(file, 'utf8')) as unknown;
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new ConfigError(`${file} is not a JSON object`);
  return v as Record<string, unknown>;
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const strings = (v: unknown) => (Array.isArray(v) ? v.map((m) => (typeof m === 'string' ? m : str(obj(m).id))).filter(Boolean) : []);
/** a value still written as <...> is shown empty (the screen asks for it) */
const filled = (v: string) => (/^<[^<>]*>$/.test(v.trim()) ? '' : v);

/** Number at path a.b in the settings (config.json wins over settings.json, as when Kurultay loads them). */
function num(settings: Record<string, unknown>, config: Record<string, unknown>, path: string, fallback: number): number {
  const get = (o: Record<string, unknown>) => path.split('.').reduce<unknown>((x, k) => obj(x)[k], o);
  const v = get(config) ?? get(settings);
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

export function readSettingsView(): SettingsView {
  const configPath = userConfigPath();
  let raw: Record<string, unknown> = {};
  let error: string | undefined;
  try {
    raw = readJson(configPath);
  } catch (e) {
    error = errorMessage(e);
  }
  let settings: Record<string, unknown> = {};
  try {
    settings = readJson(settingsPath());
  } catch (e) {
    error ??= errorMessage(e);
  }
  // models of the short form, or of the first endpoint
  const ep0 = obj(Array.isArray(raw.endpoints) ? raw.endpoints[0] : undefined);
  const helper = obj(raw.helper);
  const jira = obj(raw.jira);
  const gitlab = obj(raw.gitlab);
  const T = SETTINGS_TEMPLATE;
  const general: GeneralForm = {
    firstTokenSeconds: num(settings, raw, 'llm.firstTokenTimeoutMs', T.llm.firstTokenTimeoutMs) / 1000,
    silenceSeconds: num(settings, raw, 'llm.idleTimeoutMs', T.llm.idleTimeoutMs) / 1000,
    totalMinutes: num(settings, raw, 'llm.timeoutMs', T.llm.timeoutMs) / 60_000,
    hedgeSeconds: num(settings, raw, 'llm.hedgeMinMs', T.llm.hedgeMinMs) / 1000,
    jiraEveryMinutes: num(settings, raw, 'jira.intervalMinutes', T.jira.intervalMinutes),
    jiraReadSeconds: num(settings, raw, 'jira.pollSeconds', T.jira.pollSeconds),
    waitForModelsMinutes: num(settings, raw, 'jira.maxWaitMinutes', T.jira.maxWaitMinutes),
    reanalyseFiles: num(settings, raw, 'jira.reanalyzeFiles', T.jira.reanalyzeFiles),
    stepsPerAgent: num(settings, raw, 'orchestrator.maxStepsPerWorker', T.orchestrator.maxStepsPerWorker),
    fixRounds: num(settings, raw, 'orchestrator.maxIterations', T.orchestrator.maxIterations),
    commandMinutes: num(settings, raw, 'tools.commandTimeoutMs', T.tools.commandTimeoutMs) / 60_000,
    buildTestMinutes: num(settings, raw, 'verify.timeoutMs', T.verify.timeoutMs) / 60_000,
  };
  const theme = str(obj(settings.ui).theme) === 'light' ? 'light' : 'dark';
  return {
    configPath,
    settingsPath: settingsPath(),
    configured: existsSync(configPath),
    unfilled: error ? [] : placeholdersIn(raw),
    ...(error ? { error } : {}),
    access: {
      baseUrl: filled(str(raw.baseUrl) || str(ep0.baseUrl)),
      apiKey: filled(str(raw.apiKey) || str(ep0.apiKey)),
      models: strings(raw.models ?? ep0.models).map(filled).filter(Boolean),
      helper: { baseUrl: filled(str(helper.baseUrl)), models: strings(helper.models).map(filled).filter(Boolean) },
      jira: { url: filled(str(jira.url)), token: filled(str(jira.token)), username: filled(str(jira.username)), mention: str(jira.mention) },
      gitlab: { repo: filled(str(gitlab.repo)), token: filled(str(gitlab.token)), targetBranch: str(gitlab.targetBranch) },
    },
    general,
    theme,
  };
}

/** A file is replaced in one step: a crash never leaves half a configuration behind. */
function writeJson(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
  renameSync(tmp, file);
}

/**
 * The raw config.json with the screen's values. Empty sections are left out; models given as
 * objects ({"id", "apiKey"…}) keep their settings when their name stays.
 */
export function applyAccess(raw: Record<string, unknown>, a: AccessForm): Record<string, unknown> {
  const out: Record<string, unknown> = { ...raw };
  const keepModels = (old: unknown, names: string[]) => {
    const byId = new Map((Array.isArray(old) ? old : []).filter((m) => obj(m).id).map((m) => [str(obj(m).id), m] as const));
    return names.map((n) => n.trim()).filter(Boolean).map((n) => byId.get(n) ?? n);
  };
  if (Array.isArray(raw.endpoints) && raw.endpoints.length && !raw.baseUrl) {
    // the long form: the screen edits the first server
    const eps = [...(raw.endpoints as unknown[])];
    const e0: Record<string, unknown> = { ...obj(eps[0]), baseUrl: a.baseUrl.trim(), models: keepModels(obj(eps[0]).models, a.models) };
    if (a.apiKey.trim()) e0.apiKey = a.apiKey.trim();
    else delete e0.apiKey;
    eps[0] = e0;
    out.endpoints = eps;
  } else {
    out.baseUrl = a.baseUrl.trim();
    if (a.apiKey.trim()) out.apiKey = a.apiKey.trim();
    else delete out.apiKey;
    out.models = keepModels(raw.models, a.models);
  }
  const section = (name: string, values: Record<string, string>, keep = obj(raw[name])) => {
    const s: Record<string, unknown> = { ...keep };
    for (const [k, v] of Object.entries(values)) {
      if (v.trim()) s[k] = v.trim();
      else delete s[k];
    }
    const meaningful = Object.keys(s).filter((k) => !k.startsWith('$'));
    if (meaningful.length) out[name] = s;
    else delete out[name];
  };
  if (a.helper.baseUrl.trim()) out.helper = { ...obj(raw.helper), baseUrl: a.helper.baseUrl.trim(), models: keepModels(obj(raw.helper).models, a.helper.models) };
  else delete out.helper;
  section('jira', { url: a.jira.url, token: a.jira.token, username: a.jira.username, mention: a.jira.mention });
  if (!str(obj(out.jira).url)) delete out.jira;
  // the branch prefix is no longer set on the screen: an old one is dropped (branches are kurultay/<KEY>-<words>)
  section('gitlab', { repo: a.gitlab.repo, token: a.gitlab.token, branchPrefix: '' });
  // an empty target branch means "the default branch": kept as "" when the section exists
  if (out.gitlab) (out.gitlab as Record<string, unknown>).targetBranch = a.gitlab.targetBranch.trim();
  return out;
}

export function applyGeneral(settings: Record<string, unknown>, g: Partial<GeneralForm>, theme?: Theme): Record<string, unknown> {
  const out: Record<string, unknown> = structuredClone(Object.keys(settings).length ? settings : SETTINGS_TEMPLATE);
  const set = (path: string, v: number | undefined, scale = 1) => {
    if (v === undefined || !Number.isFinite(v) || v < 0) return;
    const keys = path.split('.');
    let o = out;
    for (const k of keys.slice(0, -1)) o = (o[k] = { ...obj(o[k]) });
    o[keys[keys.length - 1]] = Math.round(v * scale);
  };
  set('llm.firstTokenTimeoutMs', g.firstTokenSeconds, 1000);
  set('llm.idleTimeoutMs', g.silenceSeconds, 1000);
  set('llm.timeoutMs', g.totalMinutes, 60_000);
  set('llm.hedgeMinMs', g.hedgeSeconds, 1000);
  set('jira.intervalMinutes', g.jiraEveryMinutes);
  set('jira.pollSeconds', g.jiraReadSeconds);
  set('jira.maxWaitMinutes', g.waitForModelsMinutes);
  set('jira.reanalyzeFiles', g.reanalyseFiles);
  set('orchestrator.maxStepsPerWorker', g.stepsPerAgent);
  set('orchestrator.maxIterations', g.fixRounds);
  set('tools.commandTimeoutMs', g.commandMinutes, 60_000);
  set('verify.timeoutMs', g.buildTestMinutes, 60_000);
  if (theme) out.ui = { ...obj(out.ui), theme };
  return out;
}

export interface SaveResult {
  view: SettingsView;
  /** what is still missing or wrong (the files were written anyway) */
  problems: string[];
}

/** Write the screen's values: config.json (access) and settings.json (general, theme). */
export function saveSettings(input: { access?: AccessForm; general?: Partial<GeneralForm>; theme?: Theme }): SaveResult {
  const problems: string[] = [];
  if (input.access) {
    let raw: Record<string, unknown> = {};
    try {
      raw = readJson(userConfigPath());
    } catch {
      /* a broken file is replaced by the screen's values */
    }
    const next = applyAccess(raw, input.access);
    if (!str(next.baseUrl) && !(Array.isArray(next.endpoints) && next.endpoints.length)) problems.push('the model server address is missing');
    else {
      try {
        parseConfig(normalizeRawConfig(next));
      } catch (e) {
        problems.push(errorMessage(e));
      }
    }
    writeJson(userConfigPath(), next);
  }
  if (input.general || input.theme) {
    ensureSettingsFile();
    let s: Record<string, unknown> = {};
    try {
      s = readJson(settingsPath());
    } catch {
      /* replaced */
    }
    writeJson(settingsPath(), applyGeneral(s, input.general ?? {}, input.theme));
  }
  return { view: readSettingsView(), problems };
}
