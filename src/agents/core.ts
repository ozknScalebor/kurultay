/**
 * Settings › Agents › Agent Core: every setting of a bundled agent, from the schema generated
 * from its pinned version (agents/schemas/<id>.json, scripts/agent-schemas.mjs), with the
 * user's values (settings.json: agentCore.<id>, one entry per setting key) and the settings
 * Kurultay locks with their reason. The values reach the agent when it starts (specs.ts).
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startOf } from './claude-find.js';
import { CLAUDE_WAY, RUN_KEY, addedPrompt, claudeArgs, claudeEnv, claudeSettings, mcpConfig, type ClaudeWay } from './claude-settings.js';
import { PLUGIN } from './opencode-settings.js';
import { AGENTS, lockOf, type AgentId } from './specs.js';

export type CoreType = 'boolean' | 'number' | 'text' | 'enum' | 'list' | 'json';

export interface CoreSetting {
  key: string;
  group: string;
  type: CoreType;
  label?: string;
  description?: string;
  /** what the agent's documentation says it takes (Goose) */
  values?: string;
  default?: unknown;
  options?: string[];
  min?: number;
  /** the agent reads it only when it starts again (Qwen Code says so) */
  restart?: boolean;
}

export interface CoreSchema { agent: AgentId; version: string; source: string; settings: CoreSetting[] }

/** a setting as the screen shows it: with the user's value and, when Kurultay decides it, why */
export type CoreField = CoreSetting & { value?: unknown; locked?: string };

const SCHEMAS = fileURLToPath(new URL('../../../agents/schemas/', import.meta.url));
const cache = new Map<AgentId, CoreSchema>();

export function coreSchema(id: AgentId): CoreSchema {
  let s = cache.get(id);
  if (!s) {
    const file = join(SCHEMAS, `${id}.json`);
    s = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as CoreSchema) : { agent: id, version: AGENTS[id].version, source: '', settings: [] };
    cache.set(id, s);
  }
  return s;
}

/** every setting of the agent with the user's value and the locks */
export function coreFields(id: AgentId, values: Record<string, unknown> = {}): CoreField[] {
  const spec = AGENTS[id];
  return [...coreSchema(id).settings, ...earlier(id, values)].map((d) => {
    const locked = lockOf(spec, d.key);
    return { ...d, ...(locked ? { locked } : values[d.key] !== undefined ? { value: values[d.key] } : {}) };
  });
}

/** values kept from a version of the agent that had other settings: shown, so that they can be taken out */
function earlier(id: AgentId, values: Record<string, unknown>): CoreSetting[] {
  const known = new Set(coreSchema(id).settings.map((d) => d.key));
  const { title, version } = AGENTS[id];
  return Object.entries(values).filter(([key]) => !known.has(key)).map(([key, v]) => ({
    key, group: 'earlier version',
    type: typeof v === 'boolean' ? 'boolean' : typeof v === 'number' ? 'number' : typeof v === 'string' ? 'text' : Array.isArray(v) && v.every((x) => typeof x === 'string') ? 'list' : 'json',
    description: `Kept from an earlier version of ${title}: ${version} has no setting of this name. Where it has the same setting under a new name it takes the value over by itself.`,
  }));
}

/** a value from the screen as it is kept (and given to the agent); an error text when it cannot be */
export function coreValue(d: CoreSetting, v: unknown): { value: unknown } | { error: string } {
  const name = d.label ?? d.key;
  switch (d.type) {
    case 'boolean':
      return { value: v === true || v === 'true' };
    case 'number': {
      const n = typeof v === 'number' ? v : Number(String(v ?? '').trim());
      if (String(v ?? '').trim() === '' || !Number.isFinite(n)) return { error: `${name}: a number is needed` };
      if (d.min !== undefined && n < d.min) return { error: `${name}: at least ${d.min}` };
      return { value: n };
    }
    case 'enum': {
      const t = String(v ?? '');
      if (d.options?.length && !d.options.includes(t)) return { error: `${name}: one of ${d.options.join(', ')}` };
      return { value: t === 'true' ? true : t === 'false' ? false : t };
    }
    case 'list': {
      const items = Array.isArray(v) ? v.map(String) : String(v ?? '').split(/\r?\n/);
      return { value: items.map((x) => x.trim()).filter(Boolean) };
    }
    case 'json': {
      const t = typeof v === 'string' ? v.trim() : JSON.stringify(v);
      try {
        return { value: JSON.parse(t || 'null') as unknown };
      } catch {
        return { error: `${name}: not valid JSON` };
      }
    }
    default:
      return { value: String(v ?? '') };
  }
}

/**
 * The screen's changes into the kept values: a value per key, null takes the setting out (the
 * agent's own default). Locked and unknown keys are refused by name.
 */
export function applyCore(id: AgentId, kept: Record<string, unknown>, changes: Record<string, unknown>): { values: Record<string, unknown>; problems: string[] } {
  const out = { ...kept };
  const problems: string[] = [];
  const byKey = new Map([...coreSchema(id).settings, ...earlier(id, kept)].map((d) => [d.key, d]));
  for (const [key, v] of Object.entries(changes)) {
    const d = byKey.get(key);
    if (!d) {
      problems.push(`${key}: not a setting of ${AGENTS[id].title} ${AGENTS[id].version}`);
      continue;
    }
    const why = lockOf(AGENTS[id], key);
    if (why) {
      problems.push(`${key}: ${why}`);
      continue;
    }
    if (v === null || (v === '' && d.type !== 'text')) {
      delete out[key];
      continue;
    }
    const r = coreValue(d, v);
    if ('error' in r) problems.push(r.error);
    else out[key] = r.value;
  }
  return { values: out, problems };
}

/**
 * What the agent is started with – the files Kurultay writes for it, its options and the
 * environment it sets – for the user's values, with stand-ins for the gateway's address and key.
 */
export function coreLaunch(id: AgentId, values: Record<string, unknown>): { files: Array<{ name: string; text: string }>; args: string[]; env: Array<[string, string]> } {
  const spec = AGENTS[id];
  const home = mkdtempSync(join(tmpdir(), `k-core-${id}-`));
  try {
    let l = spec.prepare({
      installDir: '<agents>', home, baseUrl: 'http://127.0.0.1:<port>/v1', apiKey: '<the key of the run>',
      models: [{ id: 'auto', context: 32_768, output: 8192, tools: true }, { id: 'fast', context: 32_768, output: 8192, tools: true }],
      fenceEnv: {}, permissions: 'ask-commands', settings: values,
    });
    const files: Array<{ name: string; text: string }> = [];
    const walk = (dir: string) => {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        // (Kurultay's own part in it is no setting)
        if (f === PLUGIN) continue;
        if (statSync(p).isDirectory()) walk(p);
        else if (statSync(p).size < 512 * 1024) files.push({ name: relative(home, p).replace(/\\/g, '/'), text: readFileSync(p, 'utf8') });
      }
    };
    walk(home);
    // (started is a small program of Kurultay's: shown is what that starts Claude Code with)
    if (l.env[CLAUDE_WAY]) {
      const way = JSON.parse(l.env[CLAUDE_WAY]) as ClaudeWay;
      const env = claudeEnv(way, way.models[0]!);
      const at = (name: string): string => join(home, 'run', name);
      files.push({ name: 'run/settings.json', text: JSON.stringify(claudeSettings(way, env), null, 2) }, { name: 'run/mcp.json', text: JSON.stringify(mcpConfig([]), null, 2) }, { name: 'run/rules.md', text: addedPrompt() });
      const s = startOf(way.bin, claudeArgs(way, { settings: at('settings.json'), mcp: at('mcp.json'), prompt: at('rules.md') }, { id: '<conversation>', resume: false }));
      l = { command: s.command, args: [s.command, ...s.args], env: { ...env, ...s.env, ANTHROPIC_AUTH_TOKEN: l.env[RUN_KEY]! } };
    }
    const env = Object.entries(l.env).filter(([k]) => !/^(PATH|Path)$/.test(k)).map(([k, v]): [string, string] => [k, v.split(home).join('<agent folder>')]).sort((a, b) => a[0].localeCompare(b[0]));
    return { files, args: l.args.map((a) => a.split(home).join('<agent folder>')), env };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
