/**
 * What an agent keeps of a conversation beside the conversation itself: a long output of a command is cut for the model
 * and written whole into a file (the text of an attached document, when the command printed it), and OpenCode's
 * database keeps the bytes of rows it deleted until something is written over them.
 *
 * The database is looked at in a thread of its own (SQLite in Node does not give the time back while it works). Where
 * Node has no SQLite (before 22.5; the app's has it), the agent's own deletion is all there is.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

/** a larger database is not written anew: the agent of another conversation would wait for it too long */
const REWRITE_BYTES = 1024 ** 3;

interface Job { db: string; id?: string; outputs?: string }

function inThread<T>(job: Job): Promise<T | undefined> {
  return new Promise((resolve) => {
    const w = new Worker(new URL(import.meta.url), { workerData: { records: job }, stdout: true, stderr: true });
    let said: T | undefined;
    w.once('message', (m: T) => { said = m; });
    w.once('error', () => resolve(undefined));
    w.once('exit', () => resolve(said));
  });
}

const databaseOf = (data: string): string => join(data, 'opencode.db');

/** the files with whole outputs of this conversation (and of its sub-agents'): asked before it is deleted, only it says which they are */
export async function opencodeOutputs(data: string, id: string): Promise<string[]> {
  const outputs = join(data, 'tool-output');
  if (!existsSync(outputs) || !existsSync(databaseOf(data))) return [];
  return ((await inThread<string[]>({ db: databaseOf(data), id, outputs })) ?? []).map((n) => join(outputs, n));
}

/** nothing of what was deleted stays in the database's file */
export async function opencodeRewrite(data: string): Promise<void> {
  const db = databaseOf(data);
  if (existsSync(db) && statSync(db).size <= REWRITE_BYTES) await inThread({ db });
}

/** what is written in the files named after a conversation, and in the folders named after it (its sub-agents) */
function* recordsOf(dir: string, id: string, depth: number, mine = false): Generator<string> {
  if (!depth || !existsSync(dir)) return;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const its = mine || e.name === id || e.name.startsWith(`${id}.`);
    if (e.isDirectory()) yield* recordsOf(join(dir, e.name), id, depth - 1, its);
    else if (its) yield readFileSync(join(dir, e.name), 'utf8');
  }
}

/** Qwen Code: the outputs the conversation's own record names, in tmp/<project>/ */
export function qwenOutputs(qhome: string, id: string): string[] {
  const tmp = join(qhome, 'tmp');
  if (!existsSync(tmp)) return [];
  const names = new Set<string>();
  for (const text of recordsOf(join(qhome, 'projects'), id, 5)) for (const m of text.matchAll(/[\w-]+\.output\b/g)) names.add(m[0]);
  if (!names.size) return [];
  return readdirSync(tmp, { withFileTypes: true }).filter((d) => d.isDirectory()).flatMap((d) => readdirSync(join(tmp, d.name)).filter((f) => names.has(f)).map((f) => join(tmp, d.name, f)));
}

/** Qwen Code: what a program of it that was ended by force left about itself, sessions/<pid>-….json – the conversation it had, by its id */
export function qwenPrograms(qhome: string, id: string): string[] {
  const dir = join(qhome, 'sessions');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => join(dir, f)).filter((f) => {
    // (it takes its own away when it ends by itself: perhaps just now)
    try { return readFileSync(f, 'utf8').includes(`"${id}"`); } catch { return false; }
  });
}

export async function removeFiles(files: string[]): Promise<void> {
  for (const f of files) await rm(f, { force: true, maxRetries: 5, retryDelay: 100 });
}

/** a conversation and its sub-agents' */
const TALK = 'WITH RECURSIVE talk(id) AS (SELECT ? UNION SELECT s.id FROM session s JOIN talk ON s.parent_id = talk.id)';

/** when OpenCode made a file: its name begins with the time, in 36 bits (they last two years) */
function madeAt(file: string, name: string): number {
  const at = /^tool_([0-9a-f]{9})[0-9a-f]{3}/.exec(name);
  const [all, now] = [2 ** 36, Date.now() + 86_400_000];
  return at ? now - ((now - parseInt(at[1], 16)) % all + all) % all : statSync(file).mtimeMs;
}

/** the whole of a long output and another piece of it: one begins somewhere in the other */
const HEAD = 1000;
const samePiece = (a: string, b: string): boolean => a.length >= HEAD && b.length >= HEAD && (a.includes(b.slice(0, HEAD)) || b.includes(a.slice(0, HEAD)));

/**
 * The files the conversation names – and those nothing names: a command that ends while OpenCode begins the file of its
 * output gets a second one, and only that is written down (1.19.6); a program that was ended wrote none down. Such a
 * file is the conversation's when it was made during one of its calls. When a call of another conversation went on at
 * that moment too, what is in it decides.
 */
function outputsOf(db: DatabaseSync, id: string, dir: string): string[] {
  const start = "json_extract(data, '$.state.time.start')";
  const end = "json_extract(data, '$.state.time.end')";
  const names = (which: string): Set<string> => new Set(db.prepare(`${TALK} SELECT data FROM part WHERE session_id ${which} (SELECT id FROM talk) AND instr(data, 'tool-output') > 0`).all(id)
    .flatMap((r) => [...String(r.data).matchAll(/tool-output[\\/]+([\w-]+)/g)].map((m) => m[1])));
  const files = readdirSync(dir);
  const named = names('IN');
  const calls = db.prepare(`${TALK} SELECT ${start} start, ${end} end, substr(json_extract(data, '$.state.metadata.output'), 1, ${HEAD}) shown
    FROM part WHERE session_id IN (SELECT id FROM talk) AND ${start} IS NOT NULL`).all(id) as Array<{ start: number; end: number | null; shown: string | null }>;
  const during = (at: number) => calls.filter((c) => c.start <= at && at <= (c.end ?? Infinity));
  const left = files.filter((f) => !named.has(f)).map((name) => ({ name, at: madeAt(join(dir, name), name) })).filter((f) => during(f.at).length);
  const theirs = left.length ? names('NOT IN') : undefined;
  const others = db.prepare(`${TALK} SELECT 1 FROM part WHERE session_id NOT IN (SELECT id FROM talk) AND time_created <= ? AND ${start} <= ? AND coalesce(${end}, ?) >= ? LIMIT 1`);
  const read = (name: string): string => readFileSync(join(dir, name), 'utf8');
  const its = left.filter(({ name, at }) => !theirs!.has(name) && (!others.get(id, at, at, at, at)
    || [...during(at).map((c) => c.shown ?? ''), ...files.filter((f) => named.has(f)).map(read)].some((piece) => samePiece(piece, read(name)))));
  return [...files.filter((f) => named.has(f)), ...its.map((f) => f.name)];
}

const job = !isMainThread && (workerData as { records?: Job } | null)?.records;
if (job) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(job.db);
  try {
    db.exec('PRAGMA busy_timeout = 10000');
    if (job.id) parentPort!.postMessage(outputsOf(db, job.id, job.outputs!));
    else {
      db.exec('VACUUM');
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      parentPort!.postMessage(true);
    }
  } finally {
    db.close();
  }
}
