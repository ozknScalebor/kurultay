/**
 * What Kurultay keeps beside Claude Code's own records: the words each conversation was given. Claude Code writes its
 * conversations down in a form of its own, which may change with every version – it goes on with them itself (`--resume`);
 * what was asked in them Kurultay has to know, and reads it here.
 */
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmdirSync, rmSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { configDir, tempDir } from './claude-settings.js';

const sayings = (home: string): string => join(home, 'said');
const fileOf = (home: string, id: string): string => join(sayings(home), `${id}.jsonl`);

/** a message goes to the conversation */
export function keepSaid(home: string, id: string, text: string): void {
  mkdirSync(sayings(home), { recursive: true });
  appendFileSync(fileOf(home, id), `${JSON.stringify({ text })}\n`, { mode: 0o600 });
}

/** the messages the conversation was given, the first first */
export function saidIn(home: string, id: string): string[] {
  if (!existsSync(fileOf(home, id))) return [];
  return readFileSync(fileOf(home, id), 'utf8').split('\n').flatMap((l) => {
    try {
      const { text } = JSON.parse(l) as { text?: unknown };
      return typeof text === 'string' ? [text] : [];
    } catch {
      return []; // (the last line, when the computer went off while it was written)
    }
  });
}

const list = (dir: string): string[] => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

/** the folders of Claude Code's records that have this conversation: each is named after the folder it worked in */
const foldersOf = (home: string, id: string): string[] => list(join(configDir(home), 'projects')).filter((d) => existsSync(join(configDir(home), 'projects', d, `${id}.jsonl`)));

/** has Claude Code this conversation in its records? */
export const hasConversation = (home: string, id: string): boolean => foldersOf(home, id).length > 0;

/** where Claude Code writes what it has to say of the MCP servers: the one thing it does not keep in the folder it is given, but in the person's own (and it has no switch for that) */
function logRoot(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  const own = 'claude-cli-nodejs';
  if (platform === 'win32') return join(env.LOCALAPPDATA || join(env.USERPROFILE || homedir(), 'AppData', 'Local'), own, 'Cache');
  const user = env.HOME || homedir();
  return platform === 'darwin' ? join(user, 'Library', 'Caches', own) : join(env.XDG_CACHE_HOME || join(user, '.cache'), own);
}

/**
 * What a conversation of Kurultay's left there goes: every line of such a file names its conversation, and only files of
 * this one are taken – the person's own Claude Code has its own beside them.
 */
export function clearLogs(home: string, id: string, cwd?: string, env = process.env, platform = process.platform): void {
  const root = logRoot(env, platform);
  // (named as its records are; of a conversation without any the folder's name begins like the place it worked in)
  const begins = cwd?.replace(/[^a-zA-Z0-9]/g, '-').slice(0, 60);
  const mine = new Set(foldersOf(home, id));
  for (const d of list(root).filter((x) => mine.has(x) || (!!begins && x.startsWith(begins)))) {
    for (const server of list(join(root, d)).filter((x) => x.startsWith('mcp-logs-'))) {
      const at = join(root, d, server);
      for (const f of list(at).filter((x) => x.endsWith('.jsonl') && begun(join(at, x)).includes(`"sessionId":"${id}"`))) {
        try {
          rmSync(join(at, f), { force: true });
        } catch {
          /* (held by another program: the next end takes it) */
        }
      }
      empty(at);
    }
    empty(join(root, d));
  }
  empty(root);
}

/** the first lines of a file */
function begun(file: string): string {
  try {
    const fd = openSync(file, 'r');
    try {
      const b = Buffer.alloc(8192);
      return b.toString('utf8', 0, readSync(fd, b, 0, b.length, 0));
    } finally {
      closeSync(fd);
    }
  } catch {
    return '';
  }
}

/** a folder goes when nothing is in it */
function empty(dir: string): void {
  try {
    rmdirSync(dir);
  } catch {
    /* something is, or it is not there */
  }
}

/** everything that is named after a conversation in a folder, as deep as `depth` */
async function removeNamed(dir: string, id: string, depth: number): Promise<void> {
  if (!depth || !existsSync(dir)) return;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === id || e.name.startsWith(`${id}.`) || e.name.startsWith(`${id}-`)) await rm(join(dir, e.name), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    else if (e.isDirectory()) await removeNamed(join(dir, e.name), id, depth - 1);
  }
}

/** the plans of a conversation: files with names of their own, which only its records tell */
function plansOf(home: string, id: string): string[] {
  const projects = join(configDir(home), 'projects');
  if (!existsSync(projects)) return [];
  const out = new Set<string>();
  for (const d of readdirSync(projects)) {
    const f = join(projects, d, `${id}.jsonl`);
    if (!existsSync(f)) continue;
    for (const m of readFileSync(f, 'utf8').matchAll(/[\\/]plans[\\/]+([\w.-]+?\.md)/g)) out.add(join(configDir(home), 'plans', m[1]!));
  }
  return [...out];
}

/** a conversation is over for good: its words, what its tools gave, its plans and the files it was told go from the disk */
export async function claudeForget({ home, id }: { home: string; id: string }): Promise<void> {
  const plans = plansOf(home, id);
  clearLogs(home, id);
  for (const f of [fileOf(home, id), ...plans]) await rm(f, { force: true, maxRetries: 5, retryDelay: 100 });
  // (projects/<folder>/<id>.jsonl and <id>/, file-history/<id>, session-env/<id>, todos/<id>-agent-<id>.json, tasks/<id> …)
  await removeNamed(configDir(home), id, 3);
  await removeNamed(tempDir(home), id, 4);
}
