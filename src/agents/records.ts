/**
 * What an agent keeps of a conversation beside the conversation itself: the output of a command is written whole into a
 * file (the text of an attached document, when the command printed it), and OpenCode's database keeps the bytes of rows
 * it deleted until something is written over them – and the conversations of OpenCode 1 beside its own copy.
 *
 * The database is looked at in a thread of its own (SQLite in Node does not give the time back while it works). Where
 * Node has no SQLite (before 22.5; the app's has it), the agent's own deletion is all there is.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

/** a database with more in it is not written anew: the agent of another conversation would wait for it too long */
const REWRITE_BYTES = 1024 ** 3;

interface Job { db: string; what: 'talk' | 'outputs' | 'drop' | 'rewrite' | 'behind'; id?: string; ids?: string[]; data?: string }

/** `undefined`: this Node has no SQLite, or the database cannot be read */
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

/** a conversation and its sub-agents': asked before it is deleted, too */
export async function opencodeTalk(data: string, id: string): Promise<string[]> {
  return existsSync(databaseOf(data)) ? (await inThread<string[]>({ db: databaseOf(data), what: 'talk', id })) ?? [] : [];
}

/** the conversation went on in OpenCode 1 after OpenCode 2 took it over (an earlier Kurultay was used again): 2 has it without that, and does not say so */
export async function opencodeBehind(data: string, id: string): Promise<boolean> {
  return existsSync(databaseOf(data)) && (await inThread<boolean>({ db: databaseOf(data), what: 'behind', id })) === true;
}

/** the files with whole outputs of this conversation (and of its sub-agents'): asked before it is deleted, only it says which they are */
export async function opencodeOutputs(data: string, id: string): Promise<string[]> {
  if (!outputFiles(data).length || !existsSync(databaseOf(data))) return [];
  return (await inThread<string[]>({ db: databaseOf(data), what: 'outputs', id, data })) ?? [];
}

/** what is left of these conversations once OpenCode deleted them: as OpenCode 1 had them, before 2 took them over */
export async function opencodeDrop(data: string, ids: string[]): Promise<void> {
  if (ids.length && !(await inThread({ db: databaseOf(data), what: 'drop', ids }))) throw new Error('the conversation could not be deleted from the database of OpenCode');
}

/** nothing of what was deleted stays in the database's file */
export async function opencodeRewrite(data: string): Promise<void> {
  if (existsSync(databaseOf(data))) await inThread({ db: databaseOf(data), what: 'rewrite' });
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

/** when OpenCode made a file: its name begins with the time, in 36 bits (they last two years) */
function madeAt(file: string): number {
  const at = /^(?:tool|sh)_([0-9a-f]{9})[0-9a-f]{3}/.exec(basename(file));
  const [all, now] = [2 ** 36, Date.now() + 86_400_000];
  return at ? now - ((now - parseInt(at[1], 16)) % all + all) % all : statSync(file).mtimeMs;
}

/** where outputs are written: the ones of a command (each whole, for a week: shell/<project>/), and long ones of other tools */
function outputFiles(data: string): string[] {
  const inDir = (dir: string, folders = false): string[] => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((e) => (folders ? e.isDirectory() : e.isFile())).map((e) => join(dir, e.name)) : []);
  return [...inDir(join(data, 'tool-output')), ...inDir(join(data, 'shell'), true).flatMap((d) => inDir(d))];
}

/** the whole of a long output and another piece of it: one begins somewhere in the other */
const HEAD = 1000;
const samePiece = (a: string, b: string): boolean => a.length >= HEAD && b.length >= HEAD && (a.includes(b.slice(0, HEAD)) || b.includes(a.slice(0, HEAD)));

/** the tables with the conversations: OpenCode 2 has new ones, those of OpenCode 1 stay beside them with what was in them */
function shape(db: DatabaseSync): { has: Set<string>; talk: string; texts: string; tools: string } {
  const has = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => String(r.name)));
  const each = (of: Array<[table: string, sql: string]>): string => of.filter(([t]) => has.has(t)).map(([, sql]) => sql).join(' UNION ALL ');
  const sessions = each([['session_v2', 'SELECT id, parent_id FROM session_v2'], ['session', 'SELECT id, parent_id FROM session']]);
  return {
    has,
    talk: `WITH RECURSIVE talk(id) AS (SELECT ? UNION SELECT s.id FROM (${sessions}) s JOIN talk ON s.parent_id = talk.id)`,
    texts: each([['session_part', 'SELECT session_id, data FROM session_part'], ['session_message', 'SELECT session_id, data FROM session_message'], ['part', 'SELECT session_id, data FROM part']]),
    tools: each([
      ['session_part', "SELECT session_id, data FROM session_part WHERE type = 'tool'"],
      ['session_message', "SELECT m.session_id, c.value AS data FROM session_message m, json_each(m.data, '$.content') c WHERE m.type = 'assistant' AND json_extract(c.value, '$.type') = 'tool'"],
      ['part', "SELECT session_id, data FROM part WHERE json_extract(data, '$.type') = 'tool'"],
    ]),
  };
}

const talkOf = (db: DatabaseSync, id: string): string[] => db.prepare(`${shape(db).talk} SELECT id FROM talk`).all(id).map((r) => String(r.id));

/**
 * The files the conversation names – and those nothing names: only an output that was cut names its file, and a program
 * that was ended wrote none down. What a finished command of any conversation left like that nobody needs any more: the
 * agent was shown all of it. While a command of another conversation still runs, though, a file made since it began may be
 * its: then what is in it decides. (One that seems to run for a day was ended with the program, and nobody wrote it down.)
 */
function outputsOf(db: DatabaseSync, id: string, data: string): string[] {
  const { talk, texts, tools } = shape(db);
  const [start, end] = ["coalesce(json_extract(data, '$.time.ran'), json_extract(data, '$.time.created'), json_extract(data, '$.state.time.start'))", "coalesce(json_extract(data, '$.time.completed'), json_extract(data, '$.state.time.end'))"];
  const key = (f: string): string => basename(f).replace(/\.\w+$/, '');
  // (a row at a time, where Node can: all of them are the text of the whole project)
  const names = (which: string): Set<string> => {
    const found = new Set<string>();
    const rows = db.prepare(`${talk} SELECT data FROM (${texts}) WHERE session_id ${which} (SELECT id FROM talk) AND (instr(data, 'tool-output') OR instr(data, '/sh_') OR instr(data, '\\sh_') OR instr(data, '"shellID":"sh_'))`);
    for (const r of rows.iterate?.(id) ?? rows.all(id)) for (const m of String(r.data).matchAll(/(?:tool-output|shell)[\\/]+(?:[\w-]+[\\/]+)?((?:tool|sh)_[\w-]+)|"shellID":"(sh_\w+)"/g)) found.add((m[1] ?? m[2])!);
    return found;
  };
  const [named, theirs] = [names('IN'), names('NOT IN')];
  const calls = db.prepare(`${talk} SELECT DISTINCT ${start} start, ${end} "end", substr(coalesce(json_extract(data, '$.state.content[0].text'), json_extract(data, '$.state.metadata.output')), 1, ${HEAD}) shown
    FROM (${tools}) WHERE session_id IN (SELECT id FROM talk) AND ${start} IS NOT NULL`).all(id) as Array<{ start: number; end: number | null; shown: string | null }>;
  const running = db.prepare(`${talk} SELECT min(${start}) start FROM (${tools}) WHERE session_id NOT IN (SELECT id FROM talk) AND ${start} > ? AND ${end} IS NULL`).get(id, Date.now() - 86_400_000)?.start as number | null | undefined;
  return outputFiles(data).filter((f) => {
    if (named.has(key(f))) return true;
    if (theirs.has(key(f))) return false;
    const at = madeAt(f);
    if (running == null || at < running) return true;
    const text = readFileSync(f, 'utf8');
    return calls.some((c) => c.start <= at && at <= (c.end ?? 0) && (samePiece(c.shown ?? '', text) || (text.trim() !== '' && text.trim() === c.shown?.trim())));
  });
}

function behind(db: DatabaseSync, id: string): boolean {
  const { has } = shape(db);
  return has.has('kv') && has.has('message') && !!db.prepare("SELECT 1 FROM message WHERE session_id = ? AND time_created > (SELECT time_updated FROM kv WHERE key = 'migration.v1-v2') LIMIT 1").get(id);
}

function drop(db: DatabaseSync, ids: string[]): void {
  const { has } = shape(db);
  // (the messages and all else of a session go with it)
  db.exec('PRAGMA foreign_keys = ON; BEGIN IMMEDIATE');
  for (const [table, column] of [['session', 'id'], ['session_v2', 'id'], ['event', 'aggregate_id'], ['event_sequence', 'aggregate_id']]) {
    if (has.has(table!)) db.prepare(`DELETE FROM ${table} WHERE ${column} IN (${ids.map(() => '?').join(',')})`).run(...ids);
  }
  if (has.has('kv')) db.prepare(`DELETE FROM kv WHERE ${ids.map(() => 'instr(key, ?) > 0').join(' OR ')}`).run(...ids);
  db.exec('COMMIT');
}

const job = !isMainThread && (workerData as { records?: Job } | null)?.records;
if (job) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(job.db);
  try {
    db.exec('PRAGMA busy_timeout = 10000');
    let said: unknown = true;
    if (job.what === 'talk') said = talkOf(db, job.id!);
    else if (job.what === 'outputs') said = outputsOf(db, job.id!, job.data!);
    else if (job.what === 'behind') said = behind(db, job.id!);
    else if (job.what === 'drop') drop(db, job.ids!);
    else {
      const of = (name: string): number => Number(Object.values(db.prepare(`PRAGMA ${name}`).get()!)[0]);
      if ((of('page_count') - of('freelist_count')) * of('page_size') <= REWRITE_BYTES) db.exec('VACUUM');
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    }
    parentPort!.postMessage(said);
  } finally {
    db.close();
  }
}
