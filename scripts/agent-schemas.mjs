#!/usr/bin/env node
/* global Buffer */
/**
 * The settings of each bundled agent, as Settings › Agents › Agent Core shows them: written to
 * agents/schemas/<id>.json from the agent's pinned version itself, never by hand.
 *
 *   OpenCode  – the Config schema of `opencode serve` (GET /openapi.json: types, values, nesting), with
 *               the descriptions the binary annotates its config with
 *   Qwen Code – getSettingsSchema() of the package (label, category, default, description, options)
 *
 * Claude Code is the one of the computer, in whatever version: claude.json has the settings its makers document, for what
 * Kurultay leaves to the person – written by hand, after https://code.claude.com/docs/en/settings.
 *
 * Run after `npm run fetch-agents` (the agents in vendor/agents) whenever agents.lock.json changes:
 *   node scripts/agent-schemas.mjs [--only opencode,qwen]
 * Both run offline. The test of the schemas checks
 * that each file names the pinned version.
 */
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LOCK = JSON.parse(readFileSync(join(ROOT, 'agents.lock.json'), 'utf8'));
const VENDOR = process.env.KURULTAY_AGENTS_DIR || join(ROOT, 'vendor', 'agents');
const OUT = join(ROOT, 'agents', 'schemas');
const platform = process.platform === 'win32' ? 'win32-x64' : 'linux-x64';
const entry = (id) => LOCK.agents[id];
const binOf = (id) => join(VENDOR, id, (entry(id).npm ?? entry(id).download ?? entry(id).npmLock.platforms)[platform].bin);
const versionOf = (id) => entry(id).version;
const only = (process.argv.find((a) => a.startsWith('--only='))?.slice(7) ?? process.argv[process.argv.indexOf('--only') + 1] ?? '').split(',').filter((x) => /^(opencode|qwen)$/.test(x));

/** a scratch home: nothing of the agents' runs here lands in the user's */
const scratch = () => mkdtempSync(join(tmpdir(), 'k-schema-'));
const offlineEnv = (home) => ({ ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, 'c'), XDG_DATA_HOME: join(home, 'd'), XDG_CACHE_HOME: join(home, 'ca'), XDG_STATE_HOME: join(home, 's'), HTTPS_PROXY: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9', https_proxy: 'http://127.0.0.1:9', http_proxy: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1,localhost' });

function write(id, settings, source, extra = {}) {
  mkdirSync(OUT, { recursive: true });
  const missing = settings.filter((s) => !s.description);
  const file = join(OUT, `${id}.json`);
  writeFileSync(file, JSON.stringify({ agent: id, version: versionOf(id), source, ...extra, settings }, null, 2) + '\n');
  console.log(`${id} ${versionOf(id)}: ${settings.length} settings (${missing.length} without a description) → ${file}`);
}

// ------------------------------------------------------------------ OpenCode

/** the object literal of an Effect schema struct `A({...})` that starts at `i` (the "{"), as key → expression */
function structAt(text, i) {
  const out = [];
  let depth = 0;
  let key = '';
  let start = -1;
  let str = '';
  for (let j = i; j < text.length; j++) {
    const ch = text[j];
    if (str) {
      if (ch === '\\') j++;
      else if (ch === str) str = '';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { str = ch; continue; }
    if (ch === '{' || ch === '(' || ch === '[') {
      depth++;
      if (depth === 1) start = j + 1;
      continue;
    }
    if (ch === '}' || ch === ')' || ch === ']') {
      depth--;
      if (depth === 0) {
        if (key) out.push([key, text.slice(start, j).trim()]);
        return { entries: out, end: j };
      }
      continue;
    }
    if (depth === 1) {
      if (ch === ':' && !key) { key = text.slice(start, j).trim().replace(/^["']|["']$/g, ''); start = j + 1; }
      else if (ch === ',') { if (key) out.push([key, text.slice(start, j).trim()]); key = ''; start = j + 1; }
    }
  }
  return { entries: out, end: text.length };
}

/** the description an expression is annotated with at its end (`….annotate({description:"…"})`) */
function descriptionOf(expr) {
  const m = expr.match(/\.annotate\(\{description:(?:"((?:[^"\\]|\\.)*)"|`([^`\\]*)`)\}\)(?:\.pipe\([^()]*\))?$/);
  return m ? (m[2] ?? JSON.parse(`"${m[1]}"`)) : undefined;
}

/** the struct an expression stands for: inline `e({…})`, or a name that is a class or a value defined as one elsewhere */
function innerStruct(text, expr) {
  if (/^\w+\(\{/.test(expr)) return structAt(expr, expr.indexOf('{')).entries;
  const name = expr.match(/^([\w$]+)(?:\.|$)/)?.[1]?.replace(/\$/g, '\\$');
  const at = name ? text.search(new RegExp(`(?:\\bclass ${name} extends [\\w$]+\\("[^"]*"\\)|[,;\\s]${name}=[\\w$]+)\\(\\{`)) : -1;
  return at < 0 ? undefined : structAt(text, text.indexOf('({', at) + 1).entries;
}

async function opencode() {
  const bin = binOf('opencode');
  const home = scratch();
  // the types and values: the server's own OpenAPI document (it says where it listens in the first line it writes)
  const password = randomBytes(24).toString('hex');
  const p = spawn(bin, ['serve', '--stdio', '--port', '0'], { cwd: home, env: { ...offlineEnv(home), OPENCODE_PASSWORD: password, OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_MODELS_FETCH: '1' }, stdio: ['pipe', 'pipe', 'ignore'] });
  let doc;
  try {
    const url = await new Promise((resolve, reject) => {
      let said = '';
      p.stdout.on('data', (d) => { said += d; if (said.includes('\n')) resolve(JSON.parse(said.slice(0, said.indexOf('\n'))).url); });
      p.once('exit', () => reject(new Error('opencode serve ended')));
    });
    doc = await new Promise((resolve, reject) => {
      const req = request(new URL('/openapi.json', url), { headers: { authorization: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}` } }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } }); });
      req.on('error', reject);
      req.end();
    });
  } finally {
    p.stdin.end();
  }
  const schemas = doc.components.schemas;
  const resolveRef = (s) => (s?.$ref ? schemas[s.$ref.split('/').pop()] : s);
  // the descriptions: the binary's config struct (Effect Schema, annotated)
  const text = execFileSync('strings', ['-n', '20', bin], { maxBuffer: 1 << 30, encoding: 'latin1' }).split('\n').find((l) => l.includes('("Config.Info")({')) ?? '';
  const top = structAt(text, text.indexOf('("Config.Info")({') + '("Config.Info")('.length).entries;
  const described = new Map();
  const walkDesc = (entries, prefix, depth) => {
    for (const [k, expr] of entries) {
      const path = prefix ? `${prefix}.${k}` : k;
      // (one without a word of its own: what is said of the group it stands in)
      const d = descriptionOf(expr) ?? described.get(prefix);
      if (d) described.set(path, d);
      if (depth < 2) { const inner = innerStruct(text, expr); if (inner) walkDesc(inner, path, depth + 1); }
    }
  };
  walkDesc(top, '', 0);
  const settings = [];
  const typeOf = (s) => {
    s = resolveRef(s);
    if (!s) return { type: 'json' };
    if (s.enum) return { type: 'enum', options: s.enum.map(String) };
    if (s.anyOf) {
      const parts = s.anyOf.map(resolveRef);
      const en = parts.flatMap((x) => x.enum ?? (x.type === 'boolean' ? ['true', 'false'] : []));
      if (parts.every((x) => x.enum || x.type === 'boolean')) return { type: 'enum', options: [...new Set(en)] };
      // (a share or a number of tokens: written as it is)
      if (parts.every((x) => ['string', 'integer', 'number'].includes(x.type))) return { type: 'text' };
      return { type: 'json' };
    }
    if (s.type === 'boolean') return { type: 'boolean' };
    if (s.type === 'integer' || s.type === 'number') return { type: 'number', ...(s.minimum !== undefined ? { min: s.minimum } : s.exclusiveMinimum === 0 ? { min: 1 } : {}) };
    if (s.type === 'string') return { type: 'text' };
    if (s.type === 'array' && resolveRef(s.items)?.type === 'string') return { type: 'list' };
    return { type: 'json' };
  };
  const walk = (props, prefix, depth) => {
    for (const [k, raw] of Object.entries(props)) {
      const s = resolveRef(raw);
      const key = prefix ? `${prefix}.${k}` : k;
      // a fixed object of a few settings is opened (compaction.auto…); maps and big structures stay one JSON setting
      if (depth < 2 && s?.type === 'object' && s.properties && !s.additionalProperties && Object.keys(s.properties).length <= 12) { walk(s.properties, key, depth + 1); continue; }
      const t = typeOf(raw);
      const description = described.get(key) ?? s?.description;
      const def = description?.match(/(?:\(default:?\s*|\bDefaults to (?!the\b))([\w.-]+)/i)?.[1];
      settings.push({ key, group: prefix.split('.')[0] || 'general', ...t, ...(description ? { description: description.replace(/^@deprecated\s*/i, 'Deprecated. ') } : {}), ...(def !== undefined ? { default: def } : {}) });
    }
  };
  walk(schemas['Config.InfoEncoded'].properties, '', 0);
  write('opencode', settings.filter((s) => s.key !== '$schema'), 'opencode serve: GET /openapi.json (components.schemas["Config.InfoEncoded"]) and the config annotations of the binary');
}

// ------------------------------------------------------------------ Qwen Code

async function qwen() {
  const dir = join(VENDOR, 'qwen', 'node_modules', '@qwen-code', 'qwen-code', 'chunks');
  const { readdirSync } = await import('node:fs');
  // the package is minified: what a chunk exports has other names there (since 0.36), the function keeps its own
  const chunk = readdirSync(dir).find((f) => f.endsWith('.js') && /"getSettingsSchema"|export\{[^}]*getSettingsSchema/.test(readFileSync(join(dir, f), 'utf8')));
  const m = chunk ? await import(pathToFileURL(join(dir, chunk)).href) : {};
  const getSettingsSchema = m.getSettingsSchema ?? Object.values(m).find((f) => typeof f === 'function' && f.name === 'getSettingsSchema');
  if (!getSettingsSchema) throw new Error('getSettingsSchema not found in the Qwen Code package');
  const schema = getSettingsSchema();
  const settings = [];
  const walk = (o, prefix) => {
    for (const [k, v] of Object.entries(o)) {
      const key = prefix ? `${prefix}.${k}` : k;
      if (v.type === 'object' && v.properties && Object.keys(v.properties).length) { walk(v.properties, key); continue; }
      const type = v.type === 'enum' ? 'enum' : v.type === 'boolean' ? 'boolean' : v.type === 'number' || v.type === 'integer' ? 'number' : v.type === 'string' ? 'text' : v.type === 'array' ? (v.items?.type === 'string' || !v.items ? 'list' : 'json') : 'json';
      settings.push({
        key,
        group: v.category ?? 'General',
        type,
        ...(v.label ? { label: v.label } : {}),
        ...(v.description ? { description: v.description } : {}),
        ...(v.default !== undefined && typeof v.default !== 'function' ? { default: v.default } : {}),
        ...(type === 'enum' && Array.isArray(v.options) ? { options: v.options.map((o) => String(o.value ?? o)) } : {}),
        ...(v.requiresRestart ? { restart: true } : {}),
      });
    }
  };
  walk(schema, '');
  write('qwen', settings, `getSettingsSchema() of @qwen-code/qwen-code (${chunk})`);
}

const jobs = { opencode, qwen };
for (const id of only.length ? only : Object.keys(jobs)) {
  try {
    await jobs[id]();
  } catch (e) {
    console.error(`${id}: ${e.message}`);
    process.exitCode = 1;
  }
}
