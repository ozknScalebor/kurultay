import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { KurultayConfig } from '../config.js';
import type { ProjectIndex } from '../index/project-index.js';
import type { SkillRegistry } from '../skills/skills.js';
import type { ToolSpec } from '../llm/types.js';
import type { EventBus } from '../util/events.js';
import { truncateMiddle } from '../util/text.js';
import { EditError, applyReplacement, replaceLines } from './edits.js';
import { unifiedDiff } from './diff.js';
import { postEditCheck } from './syntax.js';
import type { ExternalTools } from '../mcp/manager.js';
import { bwrapArgs, checkCommand, osSandboxFor, scrubEnv } from './command-policy.js';
import { gateEdit, type EditGate } from './compile-check.js';
import { safeRelPath, type Materializer, type Overlay } from './workspace.js';
import { lspClientFor, type LspClient, type LspLocation } from '../lsp/client.js';
import { StringDecoder } from 'node:string_decoder';

export interface ToolContext {
  workerId: string;
  root: string;
  overlay: Overlay;
  index?: ProjectIndex;
  materializer: Materializer;
  config: KurultayConfig;
  bus?: EventBus;
  signal?: AbortSignal;
  /** tool names this worker may use (read-only reviewers get a subset) */
  allowed?: Set<string>;
  skills?: SkillRegistry;
  /** hidden skills the user selected explicitly may be loaded */
  explicitSkills?: Set<string>;
  /** names already loaded into this worker (avoid duplicates) */
  loadedSkills?: Set<string>;
  /**
   * The worker's todo list (Qwen Code todo_write): seeded with the acceptance criteria of a
   * task with several requirements; finish is refused while an item is still open.
   */
  todos?: TodoItem[];
  /** finish calls refused because todo items were open */
  finishRefusals?: number;
  /** context window of the worker's model (sizes the default read window) */
  contextWindow?: number;
  /** files this worker has read (read-before-edit guard – Qwen/Crush/OMO) */
  readFiles?: Set<string>;
  /** files this worker created or modified */
  writtenFiles?: Set<string>;
  /** files whose last edit failed to match – must be re-read before the next edit */
  staleFiles?: Set<string>;
  /** tools from MCP servers (mcp__server__tool) */
  external?: ExternalTools;
  /** tools this worker's model should not use (e.g. edit_file for models that edit whole files) */
  hidden?: Set<string>;
  /**
   * What this worker has already been shown: "path#start-end" → sha256 of the file and the
   * step it was read at. A repeated read of an unchanged range gets a short note (Qwen Code
   * fileReadCache). The worker clears entries whose output it removed from the history.
   */
  readCache?: Map<string, { hash: string; step: number }>;
  /** current agent step (for the read cache note) */
  step?: number;
  /** runs a read-only helper agent with a fresh context (the explore tool) */
  subagent?: (question: string) => Promise<ToolOutcome>;
  /** asks the user one to four questions and waits for the answers (ask_user) – only where someone can answer */
  askUser?: (q: { questions: AskQuestion[] }) => Promise<string[]>;
  /**
   * Takes a finding of a merge request review (review_comment) – only in a review. Its answer
   * goes back to the reviewer: taken, or why not (a line that is not part of the change).
   */
  reviewComment?: (c: ReviewComment) => { ok: boolean; message: string };
  /** outputs spilled to disk by this worker so far */
  spills?: number;
}

/** A finding of a review, as the reviewer gives it (review_comment). */
export interface ReviewComment {
  path: string;
  line: number;
  severity: 'blocker' | 'major' | 'minor' | 'nit';
  comment: string;
  /** the corrected lines, when they are short and certain */
  suggestion?: string;
}

export const REVIEW_SEVERITIES = ['blocker', 'major', 'minor', 'nit'] as const;

/** A question of ask_user (Qwen Code ask_user_question): 2–4 options with what each means; "other" is always open. */
export interface AskQuestion {
  question: string;
  /** a very short label (a chip) */
  header: string;
  options: Array<{ label: string; description: string; recommended?: boolean }>;
  multiSelect?: boolean;
}

/** Where spilled tool outputs live, relative to the project root. */
export const TOOL_OUTPUT_DIR = 'tool-output';

/** "<stateDir>/tool-output/<name>" (only a plain file name, no traversal) → that relative path. */
function spilledFile(raw: string, ctx: Pick<ToolContext, 'config'>): string | undefined {
  const p = raw.trim().replace(/^["'`]|["'`]$/g, '').replace(/\\/g, '/').replace(/^\.\//, '');
  const prefix = `${ctx.config.stateDir.replace(/\\/g, '/')}/${TOOL_OUTPUT_DIR}/`;
  if (!p.startsWith(prefix)) return undefined;
  const name = p.slice(prefix.length);
  return /^[\w.-]+$/.test(name) && !name.startsWith('.') ? `${prefix}${name}` : undefined;
}

/** A command's references to the project folder, pointed at the copy it runs in (`/p/proj/src`, not `/p/project2`). */
export function intoCopy(cmd: string, root: string, copy: string): string {
  const r = resolve(root);
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const forms = [...new Set([r, root.replace(/[\\/]+$/, '')])].filter(Boolean).sort((a, b) => b.length - a.length);
  return cmd.replace(new RegExp(`(${forms.map(esc).join('|')})(?![\\w.-])`, 'g'), () => copy);
}

/** The saved tool outputs a command names, copied into the folder it runs in. */
function copySpills(cmd: string, ctx: Pick<ToolContext, 'root' | 'config'>, cwd: string): void {
  const dir = `${ctx.config.stateDir.replace(/\\/g, '/')}/${TOOL_OUTPUT_DIR}/`;
  const esc = dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const m of cmd.replace(/\\/g, '/').matchAll(new RegExp(`${esc}([\\w.-]+)`, 'g'))) {
    const rel = spilledFile(`${dir}${m[1]}`, ctx);
    if (!rel || !existsSync(join(ctx.root, rel))) continue;
    try {
      mkdirSync(join(cwd, dir), { recursive: true });
      copyFileSync(join(ctx.root, rel), join(cwd, rel));
    } catch {
      // the command says the file is not there
    }
  }
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/**
 * Long output → full text on disk, the start and the end in the conversation (Qwen Code
 * tools/truncation.ts). The model can read the rest with read_file; the digest tells two
 * long outputs apart even when their previews are identical.
 */
export function spillOutput(output: string, ctx: Pick<ToolContext, 'root' | 'config' | 'workerId' | 'spills'>, tool: string): { text: string; path?: string } {
  const max = ctx.config.tools.maxToolOutputChars ?? 8000;
  if (max <= 0 || output.length <= max) return { text: output };
  const preview = Math.max(400, Math.min(ctx.config.tools.toolOutputPreviewChars ?? 4000, max));
  const rel = `${ctx.config.stateDir}/${TOOL_OUTPUT_DIR}/${ctx.workerId.replace(/[^\w.-]/g, '_')}-${(ctx.spills ?? 0) + 1}-${tool}.txt`.replace(/\\/g, '/');
  let saved: string | undefined = rel;
  try {
    mkdirSync(join(ctx.root, ctx.config.stateDir, TOOL_OUTPUT_DIR), { recursive: true });
    writeFileSync(join(ctx.root, rel), output);
  } catch {
    saved = undefined;
  }
  const head = output.slice(0, Math.floor(preview / 2));
  const tail = output.slice(-Math.floor(preview / 2));
  const lines = output.split('\n').length;
  const where = saved ? `The full output (${output.length} characters, ${lines} lines) is saved in ${saved} – read_file it with start_line/end_line for the part you need.` : `The full output (${output.length} characters) could not be saved; only this excerpt is available.`;
  return {
    text: `${head}\n\n… [${output.length - head.length - tail.length} characters not shown] …\n\n${tail}\n\n[${where} Full output sha256: ${sha256(output).slice(0, 16)}]`,
    path: saved,
  };
}

/** Read-before-edit: an existing file may only be modified after the worker read it. */
function guardUnread(path: string, ctx: ToolContext, verb: string): ToolOutcome | undefined {
  if (!ctx.config.tools.requireReadBeforeEdit || !ctx.readFiles) return undefined;
  if (ctx.staleFiles?.has(path)) {
    return { output: `The last edit of ${path} did not match; read the file again with read_file before ${verb} it.`, isError: true };
  }
  if (ctx.readFiles.has(path) || ctx.writtenFiles?.has(path)) return undefined;
  if (ctx.overlay.read(path) === undefined) return undefined;
  return { output: `Read ${path} with read_file before ${verb} it (edits made without seeing the real content usually fail).`, isError: true };
}

/**
 * Aider-style path resolution: when a model names a file that does not exist
 * but exactly one indexed file has that suffix/basename, use it.
 */
function resolveExisting(ctx: ToolContext, path: string): { path: string; note: string } {
  if (ctx.overlay.read(path) !== undefined || !ctx.index) return { path, note: '' };
  const files = ctx.index.files.map((f) => f.path);
  const suffix = files.filter((f) => f.endsWith('/' + path));
  const base = path.split('/').pop()!;
  const cands = suffix.length ? suffix : files.filter((f) => f.split('/').pop() === base);
  if (cands.length === 1) return { path: cands[0], note: `(note: "${path}" not found, used "${cands[0]}")\n` };
  return { path, note: '' };
}

export interface ToolOutcome {
  output: string;
  /** set by finish */
  finished?: { summary: string; status: 'done' | 'blocked' | 'no_change' };
  isError?: boolean;
}

type Executor = (args: Record<string, unknown>, ctx: ToolContext) => Promise<ToolOutcome>;

interface ToolDef {
  spec: ToolSpec;
  readOnly: boolean;
  run: Executor;
}

/**
 * Read-ahead (Speculative Actions, in the cheap and lossless form): after a read, the agent
 * usually looks up the types and functions the code uses. Their definitions in OTHER project
 * files come with the read – a line each from the index, no model call – so that lookup step
 * is not needed. At most 8 symbols.
 */
export function readAhead(ctx: ToolContext, path: string, shown: string): string {
  const index = ctx.index;
  if (!index) return '';
  const own = new Set((index.file(path)?.defs ?? []).map((d) => d.name));
  const names = new Set<string>();
  for (const m of shown.matchAll(/\b([A-Za-z_][A-Za-z0-9_]{2,})\b(?=\s*[(<.:]|\s+[a-z_])/g)) {
    if (!own.has(m[1]) && !KEYWORDS.has(m[1])) names.add(m[1]);
    if (names.size > 60) break;
  }
  // called functions first (their signature is what the next step needs), then types
  const hits = [...names]
    .map((n) => index.findSymbol(n, 3).find((h) => h.path !== path && h.def.name === n))
    .filter((h): h is NonNullable<typeof h> => !!h)
    .sort((a, b) => Number(/class|struct|interface|enum|type/.test(a.def.kind)) - Number(/class|struct|interface|enum|type/.test(b.def.kind)));
  const out = hits.slice(0, 8).map((h) => `- ${h.def.signature.trim().slice(0, 140)}  (${h.path}:${h.def.line})`);
  return out.length ? `\n\nUsed here, defined elsewhere in the project:\n${out.join('\n')}` : '';
}

const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'return', 'new', 'catch', 'throw', 'try', 'else', 'this', 'super', 'sizeof', 'static_cast', 'const', 'auto', 'void', 'int', 'String', 'std', 'public', 'private', 'protected', 'class', 'struct', 'import', 'package', 'final', 'static', 'function', 'await', 'async', 'let', 'var', 'def', 'self', 'null', 'true', 'false', 'List', 'Map', 'Set', 'Optional', 'Override', 'vector', 'string', 'size_t']);

export interface TodoItem {
  id: string;
  content: string;
  status: 'pending' | 'in_progress' | 'completed' | 'dropped';
  note?: string;
  /** a requirement taken from the task's text: it stays on the list until it is completed or dropped */
  task?: boolean;
}

/** Two todo texts name the same item: most of the words of the shorter one are in the other (an item sent with no words – only its id and status – is an update too). */
export function sameTodo(a: string, b: string): boolean {
  const words = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{N}_]{3,}/gu) ?? []);
  const [x, y] = [words(a), words(b)];
  if (!x.size || !y.size) return true;
  let common = 0;
  for (const w of x) if (y.has(w)) common++;
  return common / Math.min(x.size, y.size) >= 0.5;
}

export function renderTodos(list: TodoItem[]): string {
  const mark = { pending: '[ ]', in_progress: '[~]', completed: '[x]', dropped: '[-]' } as const;
  const done = list.filter((t) => t.status === 'completed' || t.status === 'dropped').length;
  return `Todo list (${done}/${list.length} done):\n${list.map((t) => `${mark[t.status]} ${t.id}. ${t.content}${t.note ? ` – ${t.note}` : ''}`).join('\n')}`;
}

/**
 * The requirements of a task as separate items: sentences and list lines of the task text.
 * No model call – a long task paragraph becomes a checklist the agent works through (and
 * the acceptance judge checks). Short or single-requirement tasks give fewer than 3 items.
 */
export function splitRequirements(task: string, max = 16): string[] {
  const body = task
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\r/g, '');
  const parts = body
    .split(/\n\s*(?:[-*•]|\d+[.)])\s+|\n{2,}|(?<=[.;!?])\s+(?=[A-ZÇĞİÖŞÜ0-9"'(`])/u)
    .map((p) => p.replace(/\s+/g, ' ').trim().replace(/^[-*•]\s*/, ''))
    .filter((p) => p.length >= 18 && /[a-zçğıöşü]/i.test(p));
  return parts.slice(0, max);
}

const str = (v: unknown, name: string): string => {
  if (typeof v !== 'string') throw new Error(`parameter "${name}" must be a string`);
  return v;
};
const optNum = (v: unknown): number | undefined => (v === undefined || v === null || v === '' ? undefined : Number(v));

function numbered(content: string, start: number, end: number): string {
  const lines = content.split('\n');
  const s = Math.max(1, start);
  const e = Math.min(lines.length, end);
  const width = String(e).length;
  const out: string[] = [];
  for (let i = s; i <= e; i++) out.push(`${String(i).padStart(width)}│ ${lines[i - 1]}`);
  return out.join('\n');
}

/** what build tools print when the build failed (Maven, Gradle, Ant, make, npm, MSBuild, cargo) */
// mvn -q prints no BUILD FAILURE line, only the failed goal; gradle says "What went wrong"
const BUILD_FAILED = /^\[INFO\] BUILD FAILURE|^\[ERROR\] Failed to execute goal|^\* What went wrong:|^BUILD FAILED|^FAILURE: Build failed|make(?:\[\d+\])?: \*\*\*|^npm ERR!|^Build FAILED\.|^error: could not compile|^CMake Error|^-- Configuring incomplete, errors occurred!/m;

export interface ShellOptions {
  /** environment to use instead of process.env (e.g. scrubbed of secrets) */
  env?: NodeJS.ProcessEnv;
  /** run inside bubblewrap (Linux): read-only system, writable cwd, no network */
  bwrap?: { network?: boolean; writable?: string[] };
}

/**
 * End a command with everything it started: a build tool's JVM or compiler would otherwise keep
 * running (and keep the work tree's files open on Windows, so it cannot be deleted).
 */
export function killTree(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null) return;
  try {
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill('SIGKILL'));
    else process.kill(-child.pid, 'SIGKILL');
  } catch {
    child.kill('SIGKILL');
  }
}

export function runShell(command: string, cwd: string, timeoutMs: number, signal?: AbortSignal, opts: ShellOptions = {}): Promise<{ code: number | null; output: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    const isWin = process.platform === 'win32';
    // Windows: cmd.exe's own commands (echo, dir, type) write in the code page cmd.exe read when it
    // started – not UTF-8, so a folder named "çalışma alanı" would come back garbled and the agent
    // would use the garbled path. chcp is a program of its own: the cmd.exe that runs it does not see
    // the new code page, so the command runs in a second cmd.exe started after chcp 65001. The command
    // reaches it through an environment variable with delayed expansion (!…!), so the first cmd.exe
    // never parses it: quotes, &, | and > mean what they mean in the command, nothing more.
    const [bin, argv] = isWin
      ? [process.env.ComSpec || 'cmd.exe', ['/d /v:on /s /c "chcp 65001>nul & cmd.exe /d /s /c "!KURULTAY_SHELL_COMMAND!""']]
      : opts.bwrap
        ? ['bwrap', bwrapArgs(command, cwd, opts.bwrap)]
        : ['bash', ['-lc', command]];
    const child = spawn(bin, argv, {
      shell: false,
      windowsVerbatimArguments: isWin,
      windowsHide: true,
      // its own process group on Linux/macOS: a stop ends the command with everything it started
      detached: !isWin,
      cwd,
      env: { ...(opts.env ?? process.env), CI: '1', TERM: 'dumb', NO_COLOR: '1', GIT_TERMINAL_PROMPT: '0', ...(isWin ? { KURULTAY_SHELL_COMMAND: command } : {}) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    const cap = 400_000;
    // one decoder per stream: a letter split between two chunks is not turned into two '�'
    const onData = (dec: StringDecoder) => (d: Buffer) => {
      if (out.length < cap) out += dec.write(d);
    };
    child.stdout.on('data', onData(new StringDecoder('utf8')));
    child.stderr.on('data', onData(new StringDecoder('utf8')));
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeoutMs);
    const onAbort = () => killTree(child);
    signal?.addEventListener('abort', onAbort, { once: true });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve({ code, output: out, timedOut });
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: -1, output: `could not start the command: ${e.message}`, timedOut: false });
    });
  });
}

const TOOLS: Record<string, ToolDef> = {
  read_file: {
    readOnly: true,
    spec: {
      type: 'function',
      function: {
        name: 'read_file',
        description: 'Read a text file (with line numbers). Use start_line/end_line for large files.',
        parameters: {
          type: 'object',
          properties: { path: { type: 'string' }, start_line: { type: 'integer' }, end_line: { type: 'integer' } },
          required: ['path'],
        },
      },
    },
    async run(a, ctx) {
      const raw = str(a.path, 'path');
      // spilled tool outputs live in the state folder (never part of the change)
      const spill = spilledFile(raw, ctx);
      const spilled = spill && existsSync(join(ctx.root, spill)) ? readFileSync(join(ctx.root, spill), 'utf8') : undefined;
      const r = spilled !== undefined ? { path: spill!, note: '' } : resolveExisting(ctx, safeRelPath(ctx.root, raw));
      const path = r.path;
      const content = spilled ?? ctx.overlay.read(path);
      if (content === undefined) {
        const near = ctx.index?.files.map((f) => f.path).filter((f) => f.includes(path.split('/').pop()!.replace(/\.[^.]+$/, ''))).slice(0, 5) ?? [];
        return { output: `No such file: ${path}${near.length ? `. Similar files: ${near.join(', ')}` : ''}. ${ctx.materializer?.isolation === 'sandbox' ? "read_file reads the project's own files and your changes – not what a command made in the work folder, a link it made, or anything outside the project." : 'read_file reads files inside the project folder (also one a command of yours made there); check the path, or the folder it is in, with list_dir.'}`, isError: true };
      }
      ctx.readFiles?.add(path);
      ctx.staleFiles?.delete(path);
      const total = content.split('\n').length;
      const start = optNum(a.start_line) ?? 1;
      // a 100-line window by default (SWE-agent's ACI study: the viewer size that worked best for
      // the small-window models of then); a 64k+ model gets 800 lines – a whole file in one step
      // instead of a read per 100 lines (Qwen Code reads whole files too)
      const window = ctx.config.tools.readWindow ?? ((ctx.contextWindow ?? 0) >= 65_536 ? 800 : 100);
      const end = optNum(a.end_line) ?? Math.min(total, start + Math.max(20, window) - 1);
      const key = `${path}#${start}-${end}`;
      const hash = sha256(content);
      const seen = ctx.config.tools.readCache === false ? undefined : ctx.readCache?.get(key);
      if (seen && seen.hash === hash) {
        return { output: `${path} lines ${start}-${end} are unchanged since you read them at step ${seen.step}; that output is still in this conversation above – use it instead of reading again.` };
      }
      ctx.readCache?.set(key, { hash, step: ctx.step ?? 0 });
      const body = numbered(content, start, end);
      const more = end < total ? `\n… (showing lines ${start}-${end} of ${total}; continue with start_line=${end + 1})` : '';
      const ahead = ctx.config.tools.readAhead === false ? '' : readAhead(ctx, path, content.split('\n').slice(start - 1, end).join('\n'));
      return { output: `${r.note}${path} (${total} lines)\n${body}${more}${ahead}` };
    },
  },
  list_dir: {
    readOnly: true,
    spec: {
      type: 'function',
      function: {
        name: 'list_dir',
        description: 'List a directory of the project ("." for root).',
        parameters: { type: 'object', properties: { path: { type: 'string' } }, required: [] },
      },
    },
    async run(a, ctx) {
      const raw = typeof a.path === 'string' && a.path.trim() && a.path.trim() !== '.' ? safeRelPath(ctx.root, a.path) : '';
      const items = ctx.overlay.list(raw).filter((e) => !/^(\.git|\.kurultay|node_modules)$/.test(e.name));
      if (!items.length) return { output: `Empty or not found: ${raw || '.'}` };
      return { output: items.slice(0, 300).map((e) => (e.dir ? `${e.name}/` : e.name)).join('\n') };
    },
  },
  search_code: {
    readOnly: true,
    spec: {
      type: 'function',
      function: {
        name: 'search_code',
        description: 'Ranked semantic-ish search (BM25 over code, identifiers split) – use natural words or identifiers.',
        parameters: { type: 'object', properties: { query: { type: 'string' }, path_filter: { type: 'string', description: 'optional path glob like src/net/*' } }, required: ['query'] },
      },
    },
    async run(a, ctx) {
      if (!ctx.index) return { output: 'No index; use grep.', isError: true };
      const hits = await ctx.index.hybridSearch(str(a.query, 'query'), 8, typeof a.path_filter === 'string' ? a.path_filter : undefined, ctx.signal);
      if (!hits.length) return { output: 'No results.' };
      return {
        output: hits
          .map((h) => {
            const lines = h.text.split('\n');
            const q = new Set(String(a.query).toLowerCase().split(/\W+/).filter(Boolean));
            let best = 0;
            lines.forEach((l, i) => {
              if ([...q].some((w) => l.toLowerCase().includes(w)) && best === 0) best = i;
            });
            const from = Math.max(0, best - 3);
            const snippet = lines.slice(from, from + 12).map((l, i) => `${h.startLine + from + i}│ ${l}`).join('\n');
            return `## ${h.path}:${h.startLine}-${h.endLine} (score ${h.score.toFixed(2)})\n${snippet}`;
          })
          .join('\n\n'),
      };
    },
  },
  grep: {
    readOnly: true,
    spec: {
      type: 'function',
      function: {
        name: 'grep',
        description: 'Regex search across project files. Returns path:line: text.',
        parameters: { type: 'object', properties: { pattern: { type: 'string' }, path_filter: { type: 'string' }, ignore_case: { type: 'boolean' } }, required: ['pattern'] },
      },
    },
    async run(a, ctx) {
      let re: RegExp;
      try {
        re = new RegExp(str(a.pattern, 'pattern'), a.ignore_case ? 'i' : '');
      } catch (e) {
        return { output: `Invalid regex: ${(e as Error).message}`, isError: true };
      }
      const filter = typeof a.path_filter === 'string' && a.path_filter ? new RegExp(a.path_filter.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')) : undefined;
      const paths = new Set<string>(ctx.index?.files.map((f) => f.path) ?? []);
      for (const p of ctx.overlay.changedFiles()) paths.add(p);
      const out: string[] = [];
      for (const p of paths) {
        if (filter && !filter.test(p)) continue;
        const c = ctx.overlay.read(p);
        if (!c) continue;
        const lines = c.split('\n');
        for (let i = 0; i < lines.length && out.length < 120; i++) if (re.test(lines[i])) out.push(`${p}:${i + 1}: ${lines[i].trim().slice(0, 200)}`);
        if (out.length >= 120) break;
      }
      return { output: out.length ? out.join('\n') + (out.length >= 120 ? '\n… (first 120 matches)' : '') : 'No matches.' };
    },
  },
  find_symbol: {
    readOnly: true,
    spec: {
      type: 'function',
      function: {
        name: 'find_symbol',
        description: 'Find where a function/class/type/macro is defined and which files depend on that file.',
        parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
      },
    },
    async run(a, ctx) {
      if (!ctx.index) return { output: 'No index.', isError: true };
      const hits = ctx.index.findSymbol(str(a.name, 'name'));
      if (!hits.length) return { output: 'No definition found.' };
      return {
        output: hits
          .map((h) => {
            const users = ctx.index!.dependents(h.path).slice(0, 6).map((d) => d.path);
            return `${h.path}:${h.def.line} [${h.def.kind}] ${h.def.signature}${users.length ? `\n   used by: ${users.join(', ')}` : ''}`;
          })
          .join('\n'),
      };
    },
  },
  explore: {
    readOnly: true,
    spec: {
      type: 'function',
      function: {
        name: 'explore',
        description:
          'Hand a broad question about the code to a helper agent with a fresh context: it reads and searches on its own and answers with the facts and file:line places. Use it for questions that need many files (how does X flow from A to B, where is Y configured and used); read one file yourself.',
        parameters: { type: 'object', properties: { question: { type: 'string' } }, required: ['question'] },
      },
    },
    async run(a, ctx) {
      if (!ctx.subagent) return { output: 'explore is not available here; search and read yourself.', isError: true };
      return ctx.subagent(str(a.question, 'question'));
    },
  },
  ask_user: {
    readOnly: true,
    spec: {
      type: 'function',
      function: {
        name: 'ask_user',
        description: `Ask the user questions during the work to gather requirements, clarify ambiguity, confirm an implementation choice or offer direction; the work waits for the answers.
- Ask all you need in one call (1–4 questions) rather than one after another.
- Each question has 2–4 distinct options with a short description of what choosing it means; put the one you recommend first with recommended: true. The user can always write an answer of their own – do not add an "Other" option.
- Use multiSelect when the choices are not mutually exclusive.
- Write the questions, headers, options and descriptions in the language of the request.
- Read the code first: never ask what it can tell you. Do not ask whether a plan is ready or whether to proceed.`,
        parameters: {
          type: 'object',
          properties: {
            questions: {
              type: 'array',
              description: '1–4 questions',
              items: {
                type: 'object',
                properties: {
                  question: { type: 'string', description: 'the complete question, ending with a question mark' },
                  header: { type: 'string', description: 'a very short label shown as a chip (at most 12 characters)' },
                  options: {
                    type: 'array',
                    description: '2–4 distinct choices',
                    items: {
                      type: 'object',
                      properties: {
                        label: { type: 'string', description: '1–5 words' },
                        description: { type: 'string', description: 'what choosing it means: its consequence or trade-off' },
                        recommended: { type: 'boolean' },
                      },
                      required: ['label', 'description'],
                    },
                  },
                  multiSelect: { type: 'boolean' },
                },
                required: ['question', 'header', 'options'],
              },
            },
          },
          required: ['questions'],
        },
      },
    },
    async run(a, ctx) {
      if (!ctx.askUser) return { output: 'No one can answer here: make reasonable assumptions, the way the code and the request suggest, and say in your summary what you assumed.', isError: true };
      const raw = Array.isArray(a.questions) ? (a.questions as Array<Record<string, unknown>>) : [];
      if (raw.length < 1 || raw.length > 4) return { output: 'questions: give 1 to 4 questions', isError: true };
      const questions: AskQuestion[] = [];
      for (const [i, q] of raw.entries()) {
        const question = String(q.question ?? '').trim();
        const options = (Array.isArray(q.options) ? (q.options as Array<Record<string, unknown>>) : [])
          .map((o) => ({ label: String(o.label ?? '').trim(), description: String(o.description ?? '').trim(), ...(o.recommended === true ? { recommended: true } : {}) }))
          .filter((o) => o.label && !/^other$/i.test(o.label));
        if (!question) return { output: `question ${i + 1}: the question is empty`, isError: true };
        if (options.length < 2 || options.length > 4) return { output: `question ${i + 1}: give 2 to 4 options (the user can always write an answer of their own)`, isError: true };
        // the recommended one first
        options.sort((x, y) => Number(!!y.recommended) - Number(!!x.recommended));
        questions.push({ question, header: String(q.header ?? '').trim().slice(0, 12) || `Q${i + 1}`, options, ...(q.multiSelect === true ? { multiSelect: true } : {}) });
      }
      const answers = await ctx.askUser({ questions });
      const lines = questions.map((q, i) => `${i + 1}. ${q.question}\n   → ${(answers[i] ?? '').trim() || '(no answer: decide yourself and say what you assumed)'}`);
      return { output: `The user answered:\n${lines.join('\n')}` };
    },
  },
  review_comment: {
    readOnly: true,
    spec: {
      type: 'function',
      function: {
        name: 'review_comment',
        description: `Put one finding of your review on a line of the merge request. Call it once per problem, as soon as you are sure of it – the user sees each finding as it comes.
- path and line: the file and the line of its NEW version the problem is on; the line must be one the merge request changes or shows (the diff's lines). When the problem is elsewhere (a caller the change breaks), put the comment on the changed line that causes it and name the other place in the text.
- comment: what goes wrong and when, then what to do instead. One problem per comment. No praise, no restating of the code.
- suggestion: the corrected lines that would replace the line – only when the fix is short and you are certain of it.
- severity: blocker (wrong result, crash, data loss, security hole), major (a bug in a case that will happen, a broken caller, a missing check), minor (works, but fragile or misleading), nit (small and optional).`,
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'file path in the project' },
            line: { type: 'integer', description: 'line number in the new version of the file' },
            severity: { type: 'string', enum: [...REVIEW_SEVERITIES] },
            comment: { type: 'string' },
            suggestion: { type: 'string', description: 'replacement for the line(s), without line numbers or diff marks' },
          },
          required: ['path', 'line', 'severity', 'comment'],
        },
      },
    },
    async run(a, ctx) {
      if (!ctx.reviewComment) return { output: 'review_comment is only available in a merge request review.', isError: true };
      const path = str(a.path, 'path').replace(/\\/g, '/').replace(/^\.\//, '');
      const line = Number(a.line);
      const comment = String(a.comment ?? '').trim();
      if (!Number.isInteger(line) || line < 1) return { output: 'line: give the line number in the new version of the file (a whole number from 1)', isError: true };
      if (!comment) return { output: 'comment: say what goes wrong and what to do instead', isError: true };
      const sev = String(a.severity ?? '').trim().toLowerCase();
      const severity = (REVIEW_SEVERITIES as readonly string[]).includes(sev) ? (sev as ReviewComment['severity']) : 'minor';
      const suggestion = typeof a.suggestion === 'string' && a.suggestion.trim() ? a.suggestion.replace(/\s+$/, '') : undefined;
      const r = ctx.reviewComment({ path, line, severity, comment, ...(suggestion ? { suggestion } : {}) });
      return { output: r.message, isError: !r.ok };
    },
  },
  find_definition: {
    readOnly: true,
    spec: {
      type: 'function',
      function: {
        name: 'find_definition',
        description: 'Language server: where the symbol used at a line of a file is defined (follows types, overloads, includes and imports precisely). Give the file, the line and the symbol as written there.',
        parameters: { type: 'object', properties: { path: { type: 'string' }, line: { type: 'integer' }, symbol: { type: 'string' } }, required: ['path', 'line', 'symbol'] },
      },
    },
    async run(a, ctx) {
      return lspNavigate('definition', a, ctx);
    },
  },
  find_references: {
    readOnly: true,
    spec: {
      type: 'function',
      function: {
        name: 'find_references',
        description: 'Language server: every place that uses the symbol at a line of a file (call sites, overrides, reads and writes). Give the file, the line and the symbol as written there.',
        parameters: { type: 'object', properties: { path: { type: 'string' }, line: { type: 'integer' }, symbol: { type: 'string' } }, required: ['path', 'line', 'symbol'] },
      },
    },
    async run(a, ctx) {
      return lspNavigate('references', a, ctx);
    },
  },
  rename_symbol: {
    readOnly: false,
    spec: {
      type: 'function',
      function: {
        name: 'rename_symbol',
        description: 'Language server: rename the symbol at a line of a file everywhere it is used, in every file (safer than editing each use by hand).',
        parameters: { type: 'object', properties: { path: { type: 'string' }, line: { type: 'integer' }, symbol: { type: 'string' }, new_name: { type: 'string' } }, required: ['path', 'line', 'symbol', 'new_name'] },
      },
    },
    async run(a, ctx) {
      return lspRename(a, ctx);
    },
  },
  repo_map: {
    readOnly: true,
    spec: {
      type: 'function',
      function: {
        name: 'repo_map',
        description: 'Ranked map of the most relevant files and their definitions, optionally focused on files/identifiers.',
        parameters: {
          type: 'object',
          properties: { focus_files: { type: 'array', items: { type: 'string' } }, focus_identifiers: { type: 'array', items: { type: 'string' } }, max_tokens: { type: 'integer' } },
          required: [],
        },
      },
    },
    async run(a, ctx) {
      if (!ctx.index) return { output: 'No index.', isError: true };
      const files = Array.isArray(a.focus_files) ? (a.focus_files as string[]) : [];
      const ids = Array.isArray(a.focus_identifiers) ? (a.focus_identifiers as string[]) : [];
      return { output: ctx.index.repoMap(optNum(a.max_tokens) ?? 1500, { files, identifiers: ids }) };
    },
  },
  write_file: {
    readOnly: false,
    spec: {
      type: 'function',
      function: {
        name: 'write_file',
        description: 'Create a new file or completely overwrite an existing one. Prefer edit_file for small changes.',
        parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
      },
    },
    async run(a, ctx) {
      const path = safeRelPath(ctx.root, str(a.path, 'path'));
      const content = str(a.content, 'content');
      const before = ctx.overlay.read(path);
      const blocked = guardUnread(path, ctx, 'overwriting');
      if (blocked) return blocked;
      const prior = ctx.overlay.own(path);
      ctx.overlay.write(path, content);
      const gate = await checkEdit(path, before, prior, ctx);
      if (gate.rejected) return { output: gate.note, isError: true };
      ctx.writtenFiles?.add(path);
      ctx.bus?.emitEvent('tool.write', { source: ctx.workerId, data: { path, diff: diffPreview(path, before, content) } });
      const warn = [postEditCheck(path, before, content), gate.note].filter(Boolean).join('\n');
      return { output: `${before !== undefined ? 'Updated' : 'Created'}: ${path} (${content.split('\n').length} lines)${warn ? '\n' + warn : ''}` };
    },
  },
  edit_file: {
    readOnly: false,
    spec: {
      type: 'function',
      function: {
        name: 'edit_file',
        description: 'Replace an exact snippet in a file. old_text must match the file (copy it from read_file without line numbers) and be unique unless replace_all=true.',
        parameters: {
          type: 'object',
          properties: { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' }, replace_all: { type: 'boolean' } },
          required: ['path', 'old_text', 'new_text'],
        },
      },
    },
    async run(a, ctx) {
      const r = resolveExisting(ctx, safeRelPath(ctx.root, str(a.path, 'path')));
      const path = r.path;
      const cur = ctx.overlay.read(path);
      const oldText = str(a.old_text, 'old_text');
      const newText = str(a.new_text, 'new_text');
      if (cur === undefined && oldText.trim()) return { output: `No such file: ${path}. Use write_file for a new file.`, isError: true };
      if (oldText === newText) return { output: 'old_text and new_text are the same; nothing to change.', isError: true };
      // old_text must match the real content exactly, which already proves the model knows the file
      // (Aider SEARCH/REPLACE); only a file whose previous edit missed must be re-read first.
      const blocked = ctx.staleFiles?.has(path) ? guardUnread(path, ctx, 'editing') : undefined;
      if (blocked) return blocked;
      try {
        const next = applyReplacement(cur ?? '', oldText, newText, { replaceAll: !!a.replace_all, path });
        const prior = ctx.overlay.own(path);
        ctx.overlay.write(path, next);
        const gate = await checkEdit(path, cur, prior, ctx);
        if (gate.rejected) return { output: gate.note, isError: true };
        ctx.writtenFiles?.add(path);
        ctx.bus?.emitEvent('tool.edit', { source: ctx.workerId, data: { path, diff: diffPreview(path, cur, next) } });
        const warn = [postEditCheck(path, cur, next), gate.note].filter(Boolean).join('\n');
        return { output: `${r.note}Edited: ${path}${warn ? '\n' + warn : ''}` };
      } catch (e) {
        if (e instanceof EditError) {
          // OMO edit-error-recovery: force a re-read before the next attempt
          if (ctx.readFiles && ctx.config.tools.requireReadBeforeEdit) ctx.staleFiles?.add(path);
          return { output: `${e.message}\nRead the file again with read_file first; your assumption does not match its real content.`, isError: true };
        }
        throw e;
      }
    },
  },
  replace_lines: {
    readOnly: false,
    spec: {
      type: 'function',
      function: {
        name: 'replace_lines',
        description:
          'Replace lines start_line..end_line of a file (numbers as read_file shows them) with new_text. first_line must be the current text of start_line (last_line of end_line): if the file changed, nothing is replaced. Use it when edit_file cannot find your text.',
        parameters: {
          type: 'object',
          properties: { path: { type: 'string' }, start_line: { type: 'integer' }, end_line: { type: 'integer' }, first_line: { type: 'string' }, last_line: { type: 'string' }, new_text: { type: 'string' } },
          required: ['path', 'start_line', 'end_line', 'first_line', 'new_text'],
        },
      },
    },
    async run(a, ctx) {
      const r = resolveExisting(ctx, safeRelPath(ctx.root, str(a.path, 'path')));
      const path = r.path;
      const cur = ctx.overlay.read(path);
      if (cur === undefined) return { output: `No such file: ${path}. Use write_file for a new file.`, isError: true };
      try {
        const next = replaceLines(cur, Number(a.start_line), Number(a.end_line), str(a.first_line, 'first_line'), typeof a.last_line === 'string' ? a.last_line : undefined, typeof a.new_text === 'string' ? a.new_text : '', path);
        const prior = ctx.overlay.own(path);
        ctx.overlay.write(path, next);
        const gate = await checkEdit(path, cur, prior, ctx);
        if (gate.rejected) return { output: gate.note, isError: true };
        ctx.writtenFiles?.add(path);
        ctx.staleFiles?.delete(path);
        ctx.bus?.emitEvent('tool.edit', { source: ctx.workerId, data: { path, diff: diffPreview(path, cur, next) } });
        const warn = [postEditCheck(path, cur, next), gate.note].filter(Boolean).join('\n');
        return { output: `${r.note}Edited: ${path} (lines ${a.start_line}-${a.end_line})${warn ? '\n' + warn : ''}` };
      } catch (e) {
        if (e instanceof EditError) return { output: e.message, isError: true };
        throw e;
      }
    },
  },
  delete_file: {
    readOnly: false,
    spec: {
      type: 'function',
      function: { name: 'delete_file', description: 'Delete a file.', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
    },
    async run(a, ctx) {
      const path = safeRelPath(ctx.root, str(a.path, 'path'));
      if (ctx.overlay.read(path) === undefined) return { output: `No such file: ${path}`, isError: true };
      const blocked = guardUnread(path, ctx, 'deleting');
      if (blocked) return blocked;
      ctx.overlay.delete(path);
      ctx.writtenFiles?.add(path);
      return { output: `Deleted: ${path}` };
    },
  },
  run_command: {
    readOnly: false,
    spec: {
      type: 'function',
      function: {
        name: 'run_command',
        description: `Run a shell command (build, tests, linters, scripts) in the project root, which has your changes. Non-interactive only.${process.platform === 'win32' ? ' The shell is cmd.exe (dir, type, findstr – no Unix tools).' : ` The shell is bash on ${process.platform === 'darwin' ? 'macOS' : 'Linux'}.`}`,
        parameters: { type: 'object', properties: { command: { type: 'string' }, timeout_sec: { type: 'integer' } }, required: ['command'] },
      },
    },
    async run(a, ctx) {
      const cmd = str(a.command, 'command');
      const tools = ctx.config.tools;
      if (!tools.allowCommands) return { output: 'Running commands is disabled in the configuration.', isError: true };
      const policy = checkCommand(cmd, tools);
      if (!policy.ok) {
        ctx.bus?.emitEvent('tool.command.denied', { source: ctx.workerId, message: cmd, data: { reason: policy.reason } });
        return { output: `Command rejected: ${policy.reason}.`, isError: true };
      }
      const os = osSandboxFor(tools);
      if (os.error) return { output: os.error, isError: true };
      const timeout = Math.min(tools.commandTimeoutMs, (optNum(a.timeout_sec) ?? 600) * 1000);
      ctx.bus?.emitEvent('tool.command', { source: ctx.workerId, message: cmd });
      const shellOpts: ShellOptions = {
        env: tools.scrubEnv === false ? undefined : scrubEnv(process.env, tools.envPassthrough).env,
        bwrap: os.use ? { network: tools.osSandboxNetwork ?? false, writable: tools.osSandboxWritable } : undefined,
      };
      const r = await ctx.materializer.execute(
        ctx.overlay,
        (cwd) => {
          // a command on a saved tool output (grep … .kurultay/tool-output/x.txt): the copy it runs in has it too
          if (resolve(cwd) === resolve(ctx.root)) return runShell(cmd, cwd, timeout, ctx.signal, shellOpts);
          copySpills(cmd, ctx, cwd);
          // the copy's output shows the project's folder: a command that names it (cd /…/project && make)
          // runs in the copy too, not on the project itself, where it would bypass the pending changes
          return runShell(intoCopy(cmd, ctx.root, cwd), cwd, timeout, ctx.signal, shellOpts);
        },
        ctx.signal,
      );
      const status = r.timedOut ? 'TIMED OUT' : `exit code ${r.code}`;
      // `mvn … | tail -30` exits with tail's 0: a build that says it failed has failed all the same
      // a pipe, a `;` or an `|| true` hides the build's own exit code: its output still tells
      const piped = r.code === 0 && /[|;&]/.test(cmd) && BUILD_FAILED.test(r.output);
      if ((r.code !== 0 || piped) && !r.timedOut) ctx.bus?.emitEvent('tool.command.failed', { source: ctx.workerId, message: cmd, data: { code: r.code, piped: piped || undefined } });
      // long output is spilled to a file by executeTool; keep a hard ceiling for memory only
      const text = truncateMiddle(ctx.materializer.rewriteOutput(r.output), 2_000_000);
      // SWE-agent: an explicit message for silent commands keeps weak models from re-running them
      const body = text.trim() ? text : r.code === 0 ? '(the command ran successfully and printed nothing)' : '(no output)';
      return { output: `$ ${cmd}\n[${status}]\n${body}`, isError: r.code !== 0 };
    },
  },
  skill: {
    readOnly: true,
    spec: {
      type: 'function',
      function: {
        name: 'skill',
        description: 'Load a project skill (specialised procedure) by name and follow its instructions. Call it BEFORE doing work that matches a skill description.',
        parameters: { type: 'object', properties: { name: { type: 'string' }, args: { type: 'string', description: 'optional arguments for the skill' } }, required: ['name'] },
      },
    },
    async run(a, ctx) {
      const reg = ctx.skills;
      if (!reg || reg.size === 0) return { output: 'This project has no skills.', isError: true };
      const s = reg.get(str(a.name, 'name'));
      const available = reg.visible().map((x) => x.name).join(', ') || '-';
      if (!s) return { output: `Skill not found: ${a.name}. Available skills: ${available}`, isError: true };
      if (s.hidden && !ctx.explicitSkills?.has(s.name)) return { output: `"${s.name}" can only be used when the user selects it.`, isError: true };
      if (ctx.loadedSkills?.has(s.name)) return { output: `"${s.name}" is already loaded; keep following its instructions.` };
      ctx.loadedSkills?.add(s.name);
      ctx.bus?.emitEvent('skill.load', { source: ctx.workerId, data: { name: s.name, how: 'tool' } });
      return { output: reg.render(s, typeof a.args === 'string' ? a.args : undefined) };
    },
  },
  skill_file: {
    readOnly: true,
    spec: {
      type: 'function',
      function: {
        name: 'skill_file',
        description: 'Read a supporting file (references/, scripts/, assets/ …) that belongs to a skill.',
        parameters: { type: 'object', properties: { name: { type: 'string' }, path: { type: 'string' } }, required: ['name', 'path'] },
      },
    },
    async run(a, ctx) {
      const s = ctx.skills?.get(str(a.name, 'name'));
      if (!s) return { output: `Skill not found: ${a.name}`, isError: true };
      return { output: `${s.name}/${a.path}\n${ctx.skills!.readFile(s, str(a.path, 'path'))}` };
    },
  },
  todo_write: {
    readOnly: true,
    spec: {
      type: 'function',
      function: {
        name: 'todo_write',
        description:
          'Replace your todo list. The requirements of the task (ids R1, R2 …) are in it already and stay there – add your own steps with other ids, and update a requirement by its id. Mark an item completed only when it is implemented AND covered by a test or a check you ran; "dropped" needs a reason in note. Keep at most one item in_progress. Send it together with your other tool calls in the same step – it costs no extra round-trip.',
        parameters: {
          type: 'object',
          properties: {
            todos: {
              type: 'array',
              items: {
                type: 'object',
                properties: { id: { type: 'string' }, content: { type: 'string' }, status: { type: 'string', enum: ['pending', 'in_progress', 'completed', 'dropped'] }, note: { type: 'string' } },
                required: ['id', 'content', 'status'],
              },
            },
          },
          required: ['todos'],
        },
      },
    },
    async run(a, ctx) {
      if (!Array.isArray(a.todos)) return { output: 'todos must be an array of {id, content, status}', isError: true };
      const list: TodoItem[] = [];
      for (const raw of a.todos as Array<Record<string, unknown>>) {
        const status = String(raw.status ?? 'pending') as TodoItem['status'];
        if (!['pending', 'in_progress', 'completed', 'dropped'].includes(status)) return { output: `invalid status "${status}" (pending, in_progress, completed, dropped)`, isError: true };
        if (status === 'dropped' && !String(raw.note ?? '').trim()) return { output: `item ${String(raw.id)}: "dropped" needs a reason in note`, isError: true };
        list.push({ id: String(raw.id ?? list.length + 1), content: String(raw.content ?? ''), status, note: raw.note ? String(raw.note) : undefined });
      }
      // the task's own requirements are not the agent's to rewrite: a list written without them
      // keeps them (a requirement left off is the one the hidden check then finds missing)
      const task = (ctx.todos ?? []).filter((t) => t.task);
      const kept: TodoItem[] = [];
      const moved: string[] = [];
      for (const req of task) {
        const i = list.findIndex((t) => t.id === req.id);
        if (i >= 0 && sameTodo(list[i].content, req.content)) list[i] = { ...list[i], content: req.content, task: true };
        else {
          // the id of a requirement on a step of the agent's own (R4 "add tests" where R4 is the NaN
          // case): the step keeps its words under a free id, the requirement keeps its status
          if (i >= 0) {
            let n = 1;
            while (list.some((t) => t.id === `S${n}`) || task.some((t) => t.id === `S${n}`)) n++;
            moved.push(`${req.id} → S${n}`);
            list[i] = { ...list[i], id: `S${n}` };
          }
          kept.push(req);
        }
      }
      const merged = [...kept, ...list];
      ctx.todos = merged;
      const left = kept.filter((t) => t.status === 'pending' || t.status === 'in_progress');
      const notes = [
        ...(moved.length ? [`${moved.join(', ')}: the R ids are the task's requirements, with the task's words – your own steps were renumbered; update a requirement by its R id only when you mean that requirement.`] : []),
        ...(left.length ? [`${left.map((t) => t.id).join(', ')}: requirement${left.length > 1 ? 's' : ''} of the task, kept on the list – mark ${left.length > 1 ? 'each' : 'it'} completed when a test or a check you ran shows it, or dropped with a reason.`] : []),
      ];
      return { output: renderTodos(merged) + (notes.length ? `\n(${notes.join(' ')})` : '') };
    },
  },
  finish: {
    readOnly: true,
    spec: {
      type: 'function',
      function: {
        name: 'finish',
        description:
          'Call when the task is complete (or truly blocked). Give a concise summary of what you changed and how you verified it, in the language of the request. status "no_change": the code already does what is asked (an earlier run or someone else did it) or the request does not fit this code – nothing is changed; say in summary what you checked and why.',
        parameters: { type: 'object', properties: { summary: { type: 'string' }, status: { type: 'string', enum: ['done', 'blocked', 'no_change'] } }, required: ['summary'] },
      },
    },
    async run(a, ctx) {
      const status = a.status === 'blocked' ? 'blocked' : a.status === 'no_change' ? 'no_change' : 'done';
      // nothing to do: said once, with the reason – no checklist to work through
      if (status === 'no_change') {
        const why = typeof a.summary === 'string' ? a.summary.trim() : '';
        if (!why) return { output: 'no_change needs the reason in summary: what you checked and why nothing has to change', isError: true };
        return { output: 'ok', finished: { summary: why, status } };
      }
      // the todo list is the checklist of the task: "done" only with every item completed or dropped
      const open = status === 'done' ? (ctx.todos ?? []).filter((t) => t.status === 'pending' || t.status === 'in_progress') : [];
      if (open.length) {
        ctx.finishRefusals = (ctx.finishRefusals ?? 0) + 1;
        // the second refusal lets the model finish anyway (a wrong checklist must not trap it)
        if (ctx.finishRefusals <= 1) {
          return {
            output: `Not finished: ${open.length} item(s) of your todo list are still open:\n${open.map((t) => `- [${t.status}] ${t.id}: ${t.content}`).join('\n')}\nImplement and test them, or mark them "dropped" with a reason (todo_write), then call finish again.`,
            isError: true,
          };
        }
      }
      return { output: 'ok', finished: { summary: typeof a.summary === 'string' ? a.summary : '', status } };
    },
  },
};

export const READ_ONLY_TOOLS = Object.entries(TOOLS).filter(([, t]) => t.readOnly).map(([n]) => n);
export const ALL_TOOLS = Object.keys(TOOLS);

export function toolSpecs(allowed?: Set<string>, opts: { skills?: boolean; external?: ExternalTools; hidden?: Set<string>; mcpBudget?: number } = {}): ToolSpec[] {
  const own = Object.entries(TOOLS)
    .filter(([n]) => !allowed || allowed.has(n))
    .filter(([n]) => !opts.hidden?.has(n))
    .filter(([n]) => opts.skills !== false || (n !== 'skill' && n !== 'skill_file'))
    .map(([, t]) => t.spec);
  // read-only workers (reviewers) only get MCP tools that declare themselves read-only
  if (!opts.external) return own;
  const ext = opts.external.specs(!!allowed);
  if (!ext.length) return own;
  const budget = opts.mcpBudget ?? 1500;
  return budget > 0 && toolTokens(ext) > budget ? [...own, ...deferredMcpSpecs(ext)] : [...own, ...ext];
}

/** Rough token cost of tool declarations as they are sent (JSON). */
export function toolTokens(specs: ToolSpec[]): number {
  return Math.ceil(JSON.stringify(specs).length / 3.5);
}

/**
 * Many MCP tools → two small ones (Qwen Code measured 21K tokens of tool schemas per turn
 * before closing the list). The model reads a schema only when it needs that tool.
 */
function deferredMcpSpecs(ext: ToolSpec[]): ToolSpec[] {
  const list = ext.map((t) => `${t.function.name}: ${(t.function.description ?? '').split(/(?<=\.)\s/)[0].slice(0, 90)}`).join('\n');
  return [
    {
      type: 'function',
      function: {
        name: 'mcp_describe',
        description: `Show the parameters of an external (MCP) tool before calling it with mcp_call. Available tools:\n${list}`,
        parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
      },
    },
    {
      type: 'function',
      function: {
        name: 'mcp_call',
        description: 'Call an external (MCP) tool by name; arguments as described by mcp_describe.',
        parameters: { type: 'object', properties: { name: { type: 'string' }, arguments: { type: 'object' } }, required: ['name'] },
      },
    },
  ];
}

/** the language-server tools: shown only when a server is configured (lsp.servers) */
export const LSP_TOOLS = ['find_definition', 'find_references', 'rename_symbol'];

/** Line and column (1-based) of `symbol` at or near `line` of a file: the model names the symbol, not a column. */
export function symbolPosition(content: string, line: number, symbol: string): { line: number; col: number } | undefined {
  const lines = content.split('\n');
  const word = new RegExp(`(^|[^\\w$])(${symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})(?![\\w$])`);
  for (const d of [0, -1, 1, -2, 2, -3, 3]) {
    const n = line + d;
    if (n < 1 || n > lines.length) continue;
    const m = word.exec(lines[n - 1]);
    if (m) return { line: n, col: m.index + m[1].length + 1 };
  }
  return undefined;
}

async function lspTarget(a: Record<string, unknown>, ctx: ToolContext): Promise<{ client: LspClient; path: string; content: string; pos: { line: number; col: number }; symbol: string } | ToolOutcome> {
  const path = resolveExisting(ctx, safeRelPath(ctx.root, str(a.path, 'path'))).path;
  const content = ctx.overlay.read(path);
  if (content === undefined) return { output: `No such file: ${path}`, isError: true };
  const symbol = str(a.symbol, 'symbol').trim();
  const pos = symbolPosition(content, Number(a.line), symbol);
  if (!pos) return { output: `"${symbol}" is not on line ${a.line} of ${path} (or the 3 lines around it). Read the file and give the line where the symbol is written.`, isError: true };
  let client: LspClient | undefined;
  try {
    client = await lspClientFor(ctx.config.lsp, ctx.root, path);
  } catch (e) {
    return { output: `The language server could not start (${e instanceof Error ? e.message : String(e)}). Use find_symbol or grep instead.`, isError: true };
  }
  if (!client) return { output: `No language server is configured for ${path} (lsp.servers). Use find_symbol or grep instead.`, isError: true };
  return { client, path, content, pos, symbol };
}

async function lspNavigate(kind: 'definition' | 'references', a: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
  const t = await lspTarget(a, ctx);
  if ('output' in t) return t;
  try {
    const locs = kind === 'definition' ? await t.client.definition(t.path, t.content, t.pos.line, t.pos.col) : await t.client.references(t.path, t.content, t.pos.line, t.pos.col);
    if (!locs.length) return { output: `The language server found no ${kind === 'definition' ? 'definition' : 'use'} of "${t.symbol}" (${t.path}:${t.pos.line}).` };
    const shown = locs.slice(0, 60).map((l: LspLocation) => {
      const text = ctx.overlay.read(l.path)?.split('\n')[l.line - 1]?.trim();
      return `${l.path}:${l.line}:${l.col}${text ? `  ${text.slice(0, 200)}` : ''}`;
    });
    return { output: `${kind === 'definition' ? 'Defined at' : `${locs.length} use${locs.length === 1 ? '' : 's'}`}:\n${shown.join('\n')}${locs.length > 60 ? `\n… ${locs.length - 60} more` : ''}` };
  } catch (e) {
    return { output: `The language server failed: ${e instanceof Error ? e.message : String(e)}. Use find_symbol or grep instead.`, isError: true };
  }
}

/**
 * Rename through the language server: its edits go into the overlay, all or none. Every edit
 * must replace exactly the old name in the file as the agent sees it – files changed since the
 * server read them would otherwise get edits at the wrong places.
 */
async function lspRename(a: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
  const newName = str(a.new_name, 'new_name').trim();
  if (!/^[A-Za-z_$][\w$]*$/.test(newName)) return { output: `"${newName}" is not a valid identifier.`, isError: true };
  const t = await lspTarget(a, ctx);
  if ('output' in t) return t;
  let edits;
  try {
    edits = await t.client.rename(t.path, t.content, t.pos.line, t.pos.col, newName);
  } catch (e) {
    return { output: `The language server could not rename: ${e instanceof Error ? e.message : String(e)}`, isError: true };
  }
  if (!edits.length) return { output: `The language server has nothing to rename for "${t.symbol}".`, isError: true };
  const byFile = new Map<string, typeof edits>();
  for (const e of edits) {
    if (isAbsolutePath(e.path)) return { output: `The rename reaches outside the project (${e.path}) – not done.`, isError: true };
    byFile.set(e.path, [...(byFile.get(e.path) ?? []), e]);
  }
  const next = new Map<string, string>();
  for (const [file, list] of byFile) {
    const text = ctx.overlay.read(file);
    if (text === undefined) return { output: `The rename touches ${file}, which does not exist – not done.`, isError: true };
    const lines = text.split('\n');
    const offset = (line: number, col: number) => lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0) + col - 1;
    let out = text;
    for (const e of [...list].sort((x, y) => y.line - x.line || y.col - x.col)) {
      const from = offset(e.line, e.col);
      const to = offset(e.endLine, e.endCol);
      if (text.slice(from, to) !== t.symbol) return { output: `${file} changed since the language server read it (${file}:${e.line} is not "${t.symbol}") – nothing was renamed. Rename by hand with edit_file.`, isError: true };
      out = out.slice(0, from) + e.newText + out.slice(to);
    }
    next.set(file, out);
  }
  for (const [file, text] of next) {
    const before = ctx.overlay.read(file);
    ctx.overlay.write(file, text);
    ctx.writtenFiles?.add(file);
    ctx.bus?.emitEvent('tool.edit', { source: ctx.workerId, data: { path: file, diff: diffPreview(file, before, text) } });
  }
  return { output: `Renamed "${t.symbol}" to "${newName}": ${plural(edits.length, 'place')} in ${plural(next.size, 'file')} (${[...next.keys()].join(', ')}).` };
}

function isAbsolutePath(p: string): boolean {
  return /^([A-Za-z]:[\\/]|\/)/.test(p);
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/**
 * The compiler check of an edit just written to the overlay (see gateEdit): new errors only, and
 * an edit that breaks the file's syntax is taken back (tools.syntaxGate "reject", the default).
 */
async function checkEdit(path: string, before: string | undefined, prior: { value: string | null } | undefined, ctx: ToolContext): Promise<EditGate> {
  return gateEdit(path, before, ctx.overlay, ctx.materializer, ctx.config.tools.syntaxCheck ?? 'auto', {
    mode: ctx.config.tools.syntaxGate ?? 'reject',
    signal: ctx.signal,
    lsp: ctx.config.lsp,
    javaRelease: ctx.config.tools.javaRelease,
    undo: () => ctx.overlay.reset(path, prior),
  });
}

export async function executeTool(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
  const def = TOOLS[name];
  if (!def && (name === 'mcp_describe' || name === 'mcp_call') && ctx.external) {
    const target = typeof args.name === 'string' ? args.name : '';
    const spec = ctx.external.specs(!!ctx.allowed).find((t) => t.function.name === target);
    if (!spec) return { output: `Unknown external tool: ${target || '(no name)'}. mcp_describe lists the available ones.`, isError: true };
    if (name === 'mcp_describe') return { output: `${target}: ${spec.function.description ?? ''}\nparameters: ${JSON.stringify(spec.function.parameters)}` };
    const inner = args.arguments && typeof args.arguments === 'object' ? (args.arguments as Record<string, unknown>) : {};
    return executeTool(target, inner, ctx);
  }
  if (!def && ctx.external?.has(name)) {
    if (ctx.allowed && !ctx.external.isReadOnly(name)) return { output: `Tool not allowed for this worker: ${name}`, isError: true };
    return spill(await ctx.external.call(name, args, ctx.signal), ctx, name);
  }
  if (!def) return { output: `Unknown tool: ${name}. Available: ${[...(ctx.allowed ?? new Set(ALL_TOOLS))].join(', ')}`, isError: true };
  if (ctx.allowed && !ctx.allowed.has(name)) return { output: `Tool not allowed for this worker: ${name}`, isError: true };
  if (ctx.hidden?.has(name)) return { output: name === 'edit_file' ? 'edit_file is not used with this model: read the file, then write the complete new version with write_file.' : `Tool not available: ${name}`, isError: true };
  try {
    // files of the work that someone changed meanwhile (the person, in the editor) are taken as they are now
    const edited = ctx.materializer?.refresh?.(ctx.overlay) ?? [];
    const out = await def.run(args, ctx);
    if (edited.length) out.output = `${out.output}\n\n[${edited.slice(0, 8).join(', ')}${edited.length > 8 ? ' …' : ''} changed on disk since you last wrote ${edited.length === 1 ? 'it' : 'them'} (not by you): read ${edited.length === 1 ? 'it' : 'them'} again before you edit – your next edit builds on the file as it is now.]`;
    return spill(out, ctx, name);
  } catch (e) {
    return { output: `Tool error (${name}): ${(e as Error).message}`, isError: true };
  }
}

function spill(o: ToolOutcome, ctx: ToolContext, tool: string): ToolOutcome {
  // reading a file is already windowed; reading a spilled output must not spill again
  if (tool === 'read_file') return o;
  const r = spillOutput(o.output, ctx, tool);
  if (r.path) ctx.spills = (ctx.spills ?? 0) + 1;
  return r.text === o.output ? o : { ...o, output: r.text };
}

/** Human-readable tool catalogue for prompt-based tool calling. */
export function toolCatalogue(allowed?: Set<string>, opts: { skills?: boolean; external?: ExternalTools; hidden?: Set<string>; mcpBudget?: number } = {}): string {
  return toolSpecs(allowed, opts)
    .map((s) => {
      const props = (s.function.parameters as { properties?: Record<string, { type?: string }>; required?: string[] }).properties ?? {};
      const req = new Set((s.function.parameters as { required?: string[] }).required ?? []);
      const args = Object.entries(props).map(([k, v]) => `${k}${req.has(k) ? '' : '?'}: ${v.type ?? 'any'}`).join(', ');
      return `- ${s.function.name}(${args}) — ${s.function.description}`;
    })
    .join('\n');
}

/** The change of an edit for the live work log: a unified diff, at most 80 lines. */
export function diffPreview(path: string, before: string | undefined, after: string, maxLines = 80): string {
  const lines = unifiedDiff(path, before, after).split('\n').filter((l) => !l.startsWith('---') && !l.startsWith('+++'));
  return (lines.length > maxLines ? [...lines.slice(0, maxLines), `… ${lines.length - maxLines} more lines`] : lines).join('\n').trimEnd();
}
