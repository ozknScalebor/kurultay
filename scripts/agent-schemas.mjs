#!/usr/bin/env node
/* global setTimeout, fetch */
/**
 * The settings of each bundled agent, as Settings › Agents › Agent Core shows them: written to
 * agents/schemas/<id>.json from the agent's pinned version itself, never by hand.
 *
 *   OpenCode  – the Config schema of `opencode serve` (GET /doc: types, values, nesting), with the
 *               descriptions the binary annotates its config with
 *   Qwen Code – getSettingsSchema() of the package (label, category, default, description, options)
 *   Goose     – the environment-variable reference of its documentation at the pinned tag
 *               (github.com/aaif-goose/goose, documentation/docs/guides/environment-variables.md)
 *   Cline     – the options of `cline --help` (its ACP mode takes its settings as options)
 *
 * Run after `npm run fetch-agents` (the agents in vendor/agents) whenever agents.lock.json changes:
 *   node scripts/agent-schemas.mjs [--only opencode,qwen,goose,cline,omp]
 * Goose needs the network once (GitHub); the others run offline. The test of the schemas checks
 * that each file names the pinned version.
 */
import { execFileSync, spawn } from 'node:child_process';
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
const only = (process.argv.find((a) => a.startsWith('--only='))?.slice(7) ?? process.argv[process.argv.indexOf('--only') + 1] ?? '').split(',').filter((x) => /^(opencode|qwen|goose|cline|omp)$/.test(x));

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
  const m = [...expr.matchAll(/\.annotate\(\{(?:[^{}"]|"(?:[^"\\]|\\.)*")*?description:"((?:[^"\\]|\\.)*)"/g)].at(-1);
  return m ? JSON.parse(`"${m[1]}"`) : undefined;
}

/** the struct an expression stands for: inline `A({…})` or a name defined as one elsewhere */
function innerStruct(text, expr) {
  const inline = expr.match(/^(?:c\()?A\(\{/);
  if (inline) return structAt(expr, expr.indexOf('{')).entries;
  const ref = expr.match(/^c\(([A-Za-z_$][\w$]*)\)/) ?? expr.match(/^([A-Za-z_$][\w$]*)$/);
  if (!ref) return undefined;
  const at = text.search(new RegExp(`[,;\\s]${ref[1].replace(/\$/g, '\\$')}=A\\(\\{`));
  if (at < 0) return undefined;
  return structAt(text, text.indexOf('{', at)).entries;
}

async function opencode() {
  const bin = binOf('opencode');
  const home = scratch();
  // the types and values: the server's own OpenAPI document
  const port = 48000 + Math.floor(Math.random() * 1000);
  const p = spawn(bin, ['serve', '--port', String(port), '--hostname', '127.0.0.1'], { cwd: home, env: { ...offlineEnv(home), OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_LSP_DOWNLOAD: '1' }, stdio: 'ignore' });
  let doc;
  try {
    for (let i = 0; i < 60 && !doc; i++) {
      await new Promise((r) => setTimeout(r, 500));
      doc = await new Promise((resolve) => {
        const req = request({ host: '127.0.0.1', port, path: '/doc' }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { try { resolve(JSON.parse(b)); } catch { resolve(undefined); } }); });
        req.on('error', () => resolve(undefined));
        req.end();
      });
    }
  } finally {
    p.kill();
  }
  if (!doc) throw new Error('opencode serve did not give its /doc');
  const schemas = doc.components.schemas;
  const resolveRef = (s) => (s?.$ref ? schemas[s.$ref.split('/').pop()] : s);
  // the descriptions: the binary's config struct (Effect Schema, annotated)
  const text = execFileSync('strings', ['-n', '20', bin], { maxBuffer: 1 << 30, encoding: 'latin1' }).split('\n').find((l) => /small_model:c\(o\)\.annotate/.test(l)) ?? '';
  const at = text.search(/[,;\s]\w+=A\(\{\$schema:/);
  const top = at >= 0 ? structAt(text, text.indexOf('{', at)).entries : [];
  const described = new Map();
  const walkDesc = (entries, prefix, depth) => {
    for (const [k, expr] of entries) {
      const path = prefix ? `${prefix}.${k}` : k;
      const d = descriptionOf(expr);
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
      return { type: 'json' };
    }
    if (s.type === 'boolean') return { type: 'boolean' };
    if (s.type === 'integer' || s.type === 'number') return { type: 'number', ...(s.minimum !== undefined ? { min: s.minimum } : {}) };
    if (s.type === 'string') return { type: 'text' };
    if (s.type === 'array' && resolveRef(s.items)?.type === 'string') return { type: 'list' };
    return { type: 'json' };
  };
  const walk = (props, prefix, depth) => {
    for (const [k, raw] of Object.entries(props)) {
      const s = resolveRef(raw);
      const key = prefix ? `${prefix}.${k}` : k;
      // a fixed object of a few settings is opened (compaction.auto…); maps and big structures stay one JSON setting
      if (depth < 1 && s?.type === 'object' && s.properties && !s.additionalProperties && Object.keys(s.properties).length <= 12) { walk(s.properties, key, depth + 1); continue; }
      const t = typeOf(raw);
      const description = described.get(key) ?? s?.description;
      const def = description?.match(/\((?:default|Defaults to):?\s*([^)]+)\)/i)?.[1]?.trim();
      settings.push({ key, group: prefix || 'general', ...t, ...(description ? { description: description.replace(/^@deprecated\s*/i, 'Deprecated. ') } : {}), ...(def !== undefined ? { default: def } : {}) });
    }
  };
  walk(schemas.Config.properties, '', 0);
  write('opencode', settings.filter((s) => s.key !== '$schema'), 'opencode serve: GET /doc (components.schemas.Config) and the config annotations of the binary');
}

// ------------------------------------------------------------------ Qwen Code

async function qwen() {
  const dir = join(VENDOR, 'qwen', 'node_modules', '@qwen-code', 'qwen-code', 'chunks');
  const { readdirSync } = await import('node:fs');
  const chunk = readdirSync(dir).find((f) => f.endsWith('.js') && /getSettingsSchema/.test(readFileSync(join(dir, f), 'utf8')) && /export\{[^}]*getSettingsSchema/.test(readFileSync(join(dir, f), 'utf8')));
  if (!chunk) throw new Error('getSettingsSchema not found in the Qwen Code package');
  const m = await import(pathToFileURL(join(dir, chunk)).href);
  const schema = m.getSettingsSchema();
  const settings = [];
  const walk = (o, prefix) => {
    for (const [k, v] of Object.entries(o)) {
      const key = prefix ? `${prefix}.${k}` : k;
      if (v.type === 'object' && v.properties && Object.keys(v.properties).length) { walk(v.properties, key); continue; }
      const type = v.type === 'enum' ? 'enum' : v.type === 'boolean' ? 'boolean' : v.type === 'number' ? 'number' : v.type === 'string' ? 'text' : v.type === 'array' ? (v.items?.type === 'string' || !v.items ? 'list' : 'json') : 'json';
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

// ------------------------------------------------------------------ Goose

async function goose() {
  const tag = `v${versionOf('goose')}`;
  const url = `https://raw.githubusercontent.com/aaif-goose/goose/${tag}/documentation/docs/guides/environment-variables.md`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  const md = await res.text();
  const settings = [];
  let group = 'General';
  const clean = (s) => s.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/`/g, '').replace(/<br\s*\/?>/g, ' ').replace(/\*\*/g, '').trim();
  for (const line of md.split('\n')) {
    const h = line.match(/^#{2,3}\s+(.+)/);
    if (h) group = clean(h[1]);
    const row = line.match(/^\|\s*`([A-Z][A-Z0-9_]+)`\s*\|(.*)\|\s*$/);
    if (!row) continue;
    const cells = row[2].split('|').map(clean);
    const [purpose = '', values = '', def = ''] = cells;
    if (settings.some((s) => s.key === row[1])) continue;
    const opts = values.match(/^"[^"]+"(?:,\s*"[^"]+")+$/) ? values.split(',').map((x) => x.trim().replace(/^"|"$/g, '')) : undefined;
    const type = /^(true|false|"true", "false"|Boolean)/i.test(values) || /^(true|false)$/i.test(def) ? 'boolean' : opts ? 'enum' : /integer|number|seconds|\d/i.test(values) && !/[a-z]{4,}/i.test(values.replace(/integer|number|seconds|positive|minutes/gi, '')) ? 'number' : 'text';
    settings.push({ key: row[1], group, type, description: purpose, ...(values ? { values } : {}), ...(def && !/^none$|^-$|^n\/a$/i.test(def) ? { default: def } : {}), ...(opts ? { options: opts } : {}) });
  }
  write('goose', settings, `${url}`);
}

// ------------------------------------------------------------------ Cline

async function cline() {
  const home = scratch();
  const help = execFileSync(binOf('cline'), ['--help'], { env: { ...offlineEnv(home), CLINE_TELEMETRY_DISABLED: '1', CLINE_NO_AUTO_UPDATE: '1' }, encoding: 'utf8' });
  const lines = help.split('\n');
  const settings = [];
  let cur;
  for (const line of lines) {
    const m = line.match(/^\s{2}(?:-\w,\s)?--([\w-]+)(?:\s<([\w-]+)>)?\s{2,}(.*)$/);
    if (m) {
      cur = { key: m[1], group: 'Options', type: m[2] ? (/count|seconds/.test(m[2]) ? 'number' : 'text') : 'boolean', description: m[3].trim() };
      settings.push(cur);
      continue;
    }
    if (cur && /^\s{20,}\S/.test(line)) cur.description += ` ${line.trim()}`;
    else if (!line.trim() || /^\S/.test(line)) cur = undefined;
  }
  for (const s of settings) {
    const d = s.description.match(/\(default:\s*([^)]+)\)/);
    if (d) s.default = d[1].trim();
    const opts = s.description.match(/:\s*([a-z]+(?:\|[a-z]+)+)/);
    if (opts) { s.type = 'enum'; s.options = opts[1].split('|'); }
  }
  write('cline', settings.filter((s) => !['help', 'version'].includes(s.key)), 'cline --help');
}

// ------------------------------------------------------------------ Oh My Pi

/** its settings registry (every domain's register() calls), read by the Bun it ships with, in a scratch home */
async function omp() {
  const dir = join(VENDOR, 'omp');
  const pkg = join(dir, 'node_modules', '@oh-my-pi', 'pi-coding-agent', 'src', 'config', 'all-settings.ts');
  const home = scratch();
  const script = join(home, 'schema.ts');
  const descriptors = join(dir, 'node_modules', '@oh-my-pi', 'pi-catalog', 'src', 'provider-models', 'descriptors.ts');
  writeFileSync(script, `import { orderedSettings } from ${JSON.stringify(pathToFileURL(pkg).href)};
import { PROVIDER_DESCRIPTORS } from ${JSON.stringify(pathToFileURL(descriptors).href)};
const TYPES = { boolean: 'boolean', number: 'number', enum: 'enum', string: 'text', array: 'list', record: 'json' };
const plain = (v) => (v === undefined || typeof v === 'function' ? undefined : JSON.parse(JSON.stringify(v)));
console.log(JSON.stringify({ providers: PROVIDER_DESCRIPTORS.map((d) => d.providerId).sort(), settings: orderedSettings().map((s) => {
  const d = s.definition;
  const ui = d.ui ?? {};
  const text = d.description ?? ui.description;
  return { key: s.id, group: ui.tab ? ui.tab[0].toUpperCase() + ui.tab.slice(1) : 'Other', type: TYPES[d.type] ?? 'json', ...(ui.label ? { label: ui.label } : {}), ...(text ? { description: text } : {}), ...(plain(d.default) !== undefined ? { default: plain(d.default) } : {}), ...(d.values ? { options: [...d.values] } : {}) };
}) }));`);
  const out = JSON.parse(execFileSync(binOf('omp'), [script], { cwd: home, env: offlineEnv(home), encoding: 'utf8', maxBuffer: 64 << 20 }));
  // its built-in model providers: Kurultay switches every one off (some look for models on the internet at start)
  write('omp', out.settings, 'the settings registry of @oh-my-pi/pi-coding-agent (src/config/all-settings.ts), read with its Bun', { providers: out.providers });
}

const jobs = { opencode, qwen, goose, cline, omp };
for (const id of only.length ? only : Object.keys(jobs)) {
  try {
    await jobs[id]();
  } catch (e) {
    console.error(`${id}: ${e.message}`);
    process.exitCode = 1;
  }
}
