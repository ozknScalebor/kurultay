import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ConfigError, ensureSettingsFile, kurultayHome, normalizeRawConfig, parseConfig, placeholdersIn, SETTINGS_TEMPLATE, settingsPath } from '../config.js';
import { errorMessage } from '../util/async.js';
import { gitlabBase } from '../integrations/gitlab-mr.js';
import { azureBase } from '../integrations/azure.js';
import { deletePath, getPath, isUnset, OBSOLETE_SETTINGS, SETTINGS_CATALOG, setPath, type SettingDef } from '../settings-catalog.js';
import { replaceFile } from '../util/replace-file.js';

/**
 * Settings screen of the desktop app: ~/.kurultay/config.json holds what has to be entered (the
 * model server, Jira and GitLab access), ~/.kurultay/settings.json every value with a default.
 * The screen edits the short form of config.json; whatever else the file holds (more servers,
 * per-model settings, MCP…) is kept as it is.
 */

/** the aliases of a model list: {id, alias} entries */
function aliasesOf(list: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of Array.isArray(list) ? list : []) {
    const o = m && typeof m === 'object' ? (m as Record<string, unknown>) : undefined;
    if (o && typeof o.id === 'string' && typeof o.alias === 'string' && o.alias.trim()) out[o.id.trim()] = o.alias.trim();
  }
  return out;
}

export interface AccessForm {
  baseUrl: string;
  apiKey: string;
  models: string[];
  /** a short name to show for a model (model name → alias); the server is asked by the model's own name */
  aliases?: Record<string, string>;
  helper: { baseUrl: string; models: string[] };
  jira: { url: string; token: string; username: string; mention: string };
  /** the GitLab address (gitlab.url) and the access token; a repository and target branch of an earlier version stay in config.json as they are */
  gitlab: { url: string; token: string };
  /** Azure DevOps in place of GitLab: the collection address (azure.url) and a personal access token – only one of the two is set up */
  azure?: { url: string; token: string };
  /** a token given by the environment (GITLAB_TOKEN, AZURE_TOKEN): that server is the one used, the other cannot be set up */
  envTokens?: { gitlab: boolean; azure: boolean };
}

/**
 * The servers' form as the window sends it – each part there with its text: anything else is refused before a file is
 * written (a form with parts missing would have written a config.json without the model server).
 */
export function accessFormOf(v: unknown): AccessForm {
  const o = (x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : undefined);
  const text = (x: unknown) => typeof x === 'string';
  const names = (x: unknown) => Array.isArray(x) && x.every((n) => typeof n === 'string');
  const a = o(v);
  const helper = o(a?.helper);
  const jira = o(a?.jira);
  const gitlab = o(a?.gitlab);
  const azure = a?.azure === undefined ? undefined : o(a.azure);
  const ok = !!a && text(a.baseUrl) && text(a.apiKey) && names(a.models) && !!helper && text(helper.baseUrl) && names(helper.models)
    && !!jira && ['url', 'token', 'username', 'mention'].every((k) => text(jira[k])) && !!gitlab && text(gitlab.url) && text(gitlab.token)
    && (a.azure === undefined || (!!azure && text(azure.url) && text(azure.token)))
    && (a.aliases === undefined || (!!o(a.aliases) && Object.values(o(a.aliases)!).every(text)));
  if (!ok) throw new Error('the form of the servers is not complete – nothing was saved');
  return a as unknown as AccessForm;
}

/** The General tab: the settings a user changes, in the units the screen shows. */
export interface GeneralForm {
  firstTokenSeconds: number;
  silenceSeconds: number;
  totalMinutes: number;
  jiraEveryMinutes: number;
  jiraReadSeconds: number;
  waitForModelsMinutes: number;
}

export type Theme = 'dark' | 'light';
export type SendKey = 'ctrl-enter' | 'enter';

/** ui.sendKey as the composer uses it: Ctrl+Enter when it says so, else Enter (the default: Shift+Enter makes a new line) */
export const sendKeyOf = (v: unknown): SendKey => (v === 'ctrl-enter' ? 'ctrl-enter' : 'enter');

/** the preferences of the app's own look and feel (settings.json "ui") */
export interface UiPrefs {
  sendKey?: SendKey;
  modelInfo?: boolean;
  /** the text size of a diff's window (px), its A− / A+ */
  diffText?: number;
  /** the size of a diff's window (px), as it was last made by dragging its corner */
  diffBox?: { w: number; h: number };
}

/** a diff's text: 10–24 px, 13 by default */
export const DIFF_TEXT = { min: 10, max: 24, base: 13 } as const;
export const diffTextOf = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(DIFF_TEXT.max, Math.max(DIFF_TEXT.min, Math.round(v))) : DIFF_TEXT.base);
/** a diff window's size: at least 480 × 320 px; none (the default size) when not given as two numbers */
export const diffBoxOf = (v: unknown): { w: number; h: number } | undefined => {
  const b = v as { w?: unknown; h?: unknown } | undefined;
  if (!b || typeof b.w !== 'number' || typeof b.h !== 'number' || !Number.isFinite(b.w) || !Number.isFinite(b.h)) return undefined;
  return { w: Math.max(480, Math.round(b.w)), h: Math.max(320, Math.round(b.h)) };
};

/** One setting on the screen: its description and its value in the screen's units. */
export type SettingField = SettingDef & {
  /** number (screen units), boolean, enum value, text, list of texts, or JSON text */
  value: unknown;
  /** where the value comes from: config.json wins over settings.json */
  from: 'settings.json' | 'config.json' | 'default';
};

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
  /** size of the work area's text in percent (Settings › Editor; 100: the default) */
  textSize: number;
  /** what sends a message (Settings › Editor): Ctrl+Enter (the default; Enter makes a new line) or Enter (Shift+Enter makes a new line) */
  sendKey: SendKey;
  /** the models' lines in the rail (Model info) are open; closed by default */
  modelInfo: boolean;
  /** a diff window's text size (px) and its size when it was made larger or smaller */
  diffText: number;
  diffBox?: { w: number; h: number };
  /** every setting with a default (settings.json), described for the screen */
  fields: SettingField[];
  /** settings of an earlier version that are no longer used (Kurultay's own agent): taken out of settings.json at the next save */
  obsolete: string[];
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
  // settings.json has every setting (new ones of a later version are added with their default)
  ensureSettingsFile();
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
  const azure = obj(raw.azure);
  const T = (path: string) => Number(getPath(SETTINGS_TEMPLATE, path));
  const general: GeneralForm = {
    firstTokenSeconds: num(settings, raw, 'llm.firstTokenTimeoutMs', T('llm.firstTokenTimeoutMs')) / 1000,
    silenceSeconds: num(settings, raw, 'llm.idleTimeoutMs', T('llm.idleTimeoutMs')) / 1000,
    totalMinutes: num(settings, raw, 'llm.timeoutMs', T('llm.timeoutMs')) / 60_000,
    jiraEveryMinutes: num(settings, raw, 'jira.intervalMinutes', T('jira.intervalMinutes')),
    jiraReadSeconds: num(settings, raw, 'jira.pollSeconds', T('jira.pollSeconds')),
    waitForModelsMinutes: num(settings, raw, 'jira.maxWaitMinutes', T('jira.maxWaitMinutes')),
  };
  const theme = str(obj(settings.ui).theme) === 'light' ? 'light' : 'dark';
  const textSize = textSizeOf(obj(settings.ui).textSize);
  const sendKey = sendKeyOf(obj(settings.ui).sendKey);
  const modelInfo = obj(settings.ui).modelInfo === true;
  const diffText = diffTextOf(obj(settings.ui).diffText);
  const diffBox = diffBoxOf(obj(settings.ui).diffBox);
  const fields: SettingField[] = SETTINGS_CATALOG.map((d) => {
    const inConfig = getPath(raw, d.path);
    const inSettings = getPath(settings, d.path);
    const from = !isUnset(d, inConfig) ? 'config.json' : !isUnset(d, inSettings) ? 'settings.json' : 'default';
    const stored = from === 'config.json' ? inConfig : from === 'settings.json' ? inSettings : d.default;
    return { ...d, value: toScreen(d, stored), from };
  });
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
      aliases: aliasesOf(raw.models ?? ep0.models),
      helper: { baseUrl: filled(str(helper.baseUrl)), models: strings(helper.models).map(filled).filter(Boolean) },
      jira: { url: filled(str(jira.url)), token: filled(str(jira.token)), username: filled(str(jira.username)), mention: str(jira.mention) },
      // the address: config.json's, else settings.json's, else the server of an earlier version's test repository
      gitlab: { url: filled(str(gitlab.url)) || str(getPath(settings, 'gitlab.url')) || (gitlabBase({ repo: filled(str(gitlab.repo)) }) ?? ''), token: filled(str(gitlab.token)) },
      azure: { url: filled(str(azure.url)) || str(getPath(settings, 'azure.url')) || (azureBase({ repo: filled(str(azure.repo)) }) ?? ''), token: filled(str(azure.token)) },
      envTokens: { gitlab: !!process.env.GITLAB_TOKEN?.trim(), azure: !!process.env.AZURE_TOKEN?.trim() },
    },
    general,
    theme,
    textSize,
    sendKey,
    modelInfo,
    diffText,
    ...(diffBox ? { diffBox } : {}),
    fields,
    obsolete: obsoleteIn(settings),
  };
}

/** the settings of an earlier version a settings.json still has (dotted paths) */
export function obsoleteIn(settings: Record<string, unknown>): string[] {
  return OBSOLETE_SETTINGS.filter((p) => getPath(settings, p) !== undefined);
}

/** settings.json without the settings of an earlier version; written only when it had some */
function dropObsolete(): void {
  const file = settingsPath();
  let s: Record<string, unknown>;
  try {
    s = readJson(file);
  } catch {
    return;
  }
  const old = obsoleteIn(s);
  if (!old.length) return;
  for (const p of old) deletePath(s, p);
  writeJson(file, s);
}

/** the text sizes the Editor tab offers, in percent of the default */
export const TEXT_SIZES = [80, 90, 100, 110, 125, 150];

export function textSizeOf(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v);
  return TEXT_SIZES.includes(n) ? n : 100;
}

/** A stored value as the screen shows it. */
export function toScreen(d: SettingDef, v: unknown): unknown {
  switch (d.type) {
    case 'number': {
      const n = typeof v === 'number' && Number.isFinite(v) ? v : Number(d.default);
      return d.scale ? n / d.scale : n;
    }
    case 'boolean':
      return typeof v === 'boolean' ? v : d.default === true;
    case 'enum':
      // a value the list does not have (syntaxCheck as a map of commands) is shown as "custom"
      if (typeof v === 'string') {
        // written by hand in another case ("english"): the option it names
        const o = d.options?.find((x) => x.value === v) ?? d.options?.find((x) => x.value.toLowerCase() === v.trim().toLowerCase());
        if (o) return o.value;
      }
      return v === undefined ? d.default : 'custom';
    case 'list':
      return Array.isArray(v) ? v.map(String) : [];
    case 'json':
      return v && typeof v === 'object' ? JSON.stringify(v, null, 2) : '{}';
    default:
      return typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v);
  }
}

/** A screen value as it is stored; an error text when it cannot be. */
export function fromScreen(d: SettingDef, v: unknown): { value: unknown } | { error: string } {
  switch (d.type) {
    case 'number': {
      const n = typeof v === 'number' ? v : Number(String(v ?? '').trim());
      if (String(v ?? '').trim() === '' || !Number.isFinite(n)) return { error: `${d.label}: a number is needed` };
      if (d.min !== undefined && n < d.min) return { error: `${d.label}: at least ${d.min}` };
      if (d.max !== undefined && n > d.max) return { error: `${d.label}: at most ${d.max}` };
      const stored = d.scale ? n * d.scale : n;
      return { value: d.scale && d.scale >= 1000 ? Math.round(stored) : stored };
    }
    case 'boolean':
      return { value: v === true || v === 'true' };
    case 'enum': {
      const t = String(v ?? '');
      if (!d.options?.some((o) => o.value === t)) return { error: `${d.label}: one of ${d.options?.map((o) => o.value).join(', ')}` };
      return { value: t };
    }
    case 'list': {
      const items = Array.isArray(v) ? v.map(String) : String(v ?? '').split(/\r?\n/);
      return { value: items.map((x) => x.trim()).filter(Boolean) };
    }
    case 'json': {
      const t = String(v ?? '').trim() || '{}';
      try {
        const j = JSON.parse(t) as unknown;
        if (!j || typeof j !== 'object' || Array.isArray(j)) return { error: `${d.label}: a JSON object { … } is needed` };
        return { value: j };
      } catch (e) {
        return { error: `${d.label}: not valid JSON (${errorMessage(e)})` };
      }
    }
    default:
      return { value: String(v ?? '').trim() };
  }
}

/**
 * The screen's setting values into settings.json. A setting the user's config.json also has is
 * taken out of config.json – otherwise the value on the screen would not count. Values that
 * cannot be stored are reported and left as they were.
 */
export function applyFields(settings: Record<string, unknown>, raw: Record<string, unknown>, values: Record<string, unknown>): { settings: Record<string, unknown>; raw: Record<string, unknown>; problems: string[]; rawChanged: boolean } {
  const out = structuredClone(Object.keys(settings).length ? settings : SETTINGS_TEMPLATE) as Record<string, unknown>;
  const cfg = structuredClone(raw);
  const problems: string[] = [];
  let rawChanged = false;
  for (const [path, v] of Object.entries(values)) {
    const d = SETTINGS_CATALOG.find((x) => x.path === path);
    if (!d) continue;
    if (d.type === 'enum' && v === 'custom') continue; // kept as written in the file
    const r = fromScreen(d, v);
    if ('error' in r) {
      problems.push(r.error);
      continue;
    }
    setPath(out, path, r.value);
    if (getPath(cfg, path) !== undefined) {
      deletePath(cfg, path);
      rawChanged = true;
    }
  }
  return { settings: out, raw: cfg, problems, rawChanged };
}

/** A file is replaced in one step: a crash never leaves half a configuration behind. */
function writeJson(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
  replaceFile(tmp, file);
}

/** The names of the screen as config.json's list of models: one given as an object keeps its settings, its short name is the screen's. */
function keepModels(old: unknown, names: string[], aliases?: Record<string, string>): unknown[] {
  const byId = new Map((Array.isArray(old) ? old : []).filter((m) => obj(m).id).map((m) => [str(obj(m).id), m] as const));
  return names.map((n) => n.trim()).filter(Boolean).map((n) => {
    const kept = byId.get(n) ?? n;
    if (!aliases) return kept;
    // the alias set on the screen (none: taken away); a model with nothing but its id is written as its name
    const entry: Record<string, unknown> = { ...(typeof kept === 'string' ? {} : obj(kept)), id: n };
    const alias = aliases[n]?.trim();
    if (alias) entry.alias = alias;
    else delete entry.alias;
    return Object.keys(entry).length > 1 ? entry : n;
  });
}

/**
 * Only the list of models (and their short names) into config.json: a model added or removed on the screen counts at
 * once, and nothing else that is typed there and not saved yet goes with it. A config.json that cannot be read is
 * not replaced.
 */
export function saveModels(names: string[], aliases: Record<string, string>): void {
  const raw = readJson(userConfigPath());
  const long = Array.isArray(raw.endpoints) && raw.endpoints.length > 0 && !raw.baseUrl;
  const first = obj(long ? (raw.endpoints as unknown[])[0] : undefined);
  if (!filled(str(long ? first.baseUrl : raw.baseUrl))) throw new ConfigError('the model server address is missing: enter it and save first');
  const unique = [...new Set(names.map((n) => n.trim()))];
  const next = long
    ? { ...raw, endpoints: [{ ...first, models: keepModels(first.models, unique, aliases) }, ...(raw.endpoints as unknown[]).slice(1)] }
    : { ...raw, models: keepModels(raw.models, unique, aliases) };
  writeJson(userConfigPath(), next);
}

/**
 * The raw config.json with the screen's values. Empty sections are left out; models given as
 * objects ({"id", "apiKey"…}) keep their settings when their name stays.
 */
export function applyAccess(raw: Record<string, unknown>, a: AccessForm): Record<string, unknown> {
  const out: Record<string, unknown> = { ...raw };
  if (Array.isArray(raw.endpoints) && raw.endpoints.length && !raw.baseUrl) {
    // the long form: the screen edits the first server
    const eps = [...(raw.endpoints as unknown[])];
    const e0: Record<string, unknown> = { ...obj(eps[0]), baseUrl: a.baseUrl.trim(), models: keepModels(obj(eps[0]).models, a.models, a.aliases) };
    if (a.apiKey.trim()) e0.apiKey = a.apiKey.trim();
    else delete e0.apiKey;
    eps[0] = e0;
    out.endpoints = eps;
  } else {
    out.baseUrl = a.baseUrl.trim();
    if (a.apiKey.trim()) out.apiKey = a.apiKey.trim();
    else delete out.apiKey;
    out.models = keepModels(raw.models, a.models, a.aliases);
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
  // one git server: GitLab or Azure DevOps – the one with a token is used, so both cannot have one
  if (a.azure && a.gitlab.token.trim() && a.azure.token.trim()) throw new Error('GitLab and Azure DevOps cannot both have a token: the one with a token is the git server Kurultay uses – remove one');
  section('gitlab', { url: String(a.gitlab.url ?? '').replace(/\/+$/, ''), token: a.gitlab.token });
  if (a.azure) section('azure', { url: String(a.azure.url ?? '').replace(/\/+$/, ''), token: a.azure.token });
  return out;
}

export function applyGeneral(settings: Record<string, unknown>, g: Partial<GeneralForm>, theme?: Theme, textSize?: number): Record<string, unknown> {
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
  set('jira.intervalMinutes', g.jiraEveryMinutes);
  set('jira.pollSeconds', g.jiraReadSeconds);
  set('jira.maxWaitMinutes', g.waitForModelsMinutes);
  if (theme) out.ui = { ...obj(out.ui), theme };
  if (textSize !== undefined) out.ui = { ...obj(out.ui), textSize: textSizeOf(textSize) };
  return out;
}

export interface SaveResult {
  view: SettingsView;
  /** what is still missing or wrong (the files were written anyway) */
  problems: string[];
}

/** Write the screen's values: config.json (access) and settings.json (general, theme). */
export function saveSettings(input: { access?: AccessForm; general?: Partial<GeneralForm>; theme?: Theme; textSize?: number; ui?: UiPrefs; values?: Record<string, unknown> }): SaveResult {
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
  if (input.general || input.theme || input.textSize !== undefined || input.ui) {
    ensureSettingsFile();
    let s: Record<string, unknown> = {};
    try {
      s = readJson(settingsPath());
    } catch {
      /* replaced */
    }
    const next = applyGeneral(s, input.general ?? {}, input.theme, input.textSize);
    const ui: Record<string, unknown> = { ...obj(next.ui) };
    if (input.ui?.sendKey !== undefined) ui.sendKey = sendKeyOf(input.ui.sendKey);
    if (typeof input.ui?.modelInfo === 'boolean') ui.modelInfo = input.ui.modelInfo;
    if (input.ui?.diffText !== undefined) ui.diffText = diffTextOf(input.ui.diffText);
    if (input.ui?.diffBox !== undefined) ui.diffBox = diffBoxOf(input.ui.diffBox);
    if (Object.keys(ui).length) next.ui = ui;
    writeJson(settingsPath(), next);
  }
  if (input.values && Object.keys(input.values).length) {
    ensureSettingsFile();
    let s: Record<string, unknown> = {};
    let raw: Record<string, unknown> = {};
    try {
      s = readJson(settingsPath());
    } catch {
      /* replaced */
    }
    try {
      raw = readJson(userConfigPath());
    } catch {
      /* a broken config.json is not touched */
    }
    const r = applyFields(s, raw, input.values);
    problems.push(...r.problems);
    writeJson(settingsPath(), r.settings);
    if (r.rawChanged) writeJson(userConfigPath(), r.raw);
  }
  // what belonged to Kurultay's own agent goes with the first save (the screen said so before)
  dropObsolete();
  return { view: readSettingsView(), problems };
}

/** the user's Agent Core values of one agent (settings.json: agentCore.<id>) */
export function readAgentCore(id: string): Record<string, unknown> {
  try {
    return { ...obj(obj(readJson(settingsPath()).agentCore)[id]) };
  } catch {
    return {};
  }
}

/** the user's Agent Core values of one agent, written (none: the entry goes) */
export function writeAgentCore(id: string, values: Record<string, unknown>): void {
  ensureSettingsFile();
  let s: Record<string, unknown> = {};
  try {
    s = readJson(settingsPath());
  } catch {
    /* replaced */
  }
  const core = { ...obj(s.agentCore) };
  if (Object.keys(values).length) core[id] = values;
  else delete core[id];
  if (Object.keys(core).length) s.agentCore = core;
  else delete s.agentCore;
  writeJson(settingsPath(), s);
}
