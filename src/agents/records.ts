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
import { basename, join } from 'node:path';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

/** a larger database is not written anew: the agent of another conversation would wait for it too long */
const REWRITE_BYTES = 1024 ** 3;

interface Job { db: string; id?: string }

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

/** the files with whole outputs of this conversation (and of its sub-agents'): asked before it is deleted, it names them */
export async function opencodeOutputs(data: string, id: string): Promise<string[]> {
  if (!existsSync(join(data, 'tool-output')) || !existsSync(databaseOf(data))) return [];
  const names = (await inThread<string[]>({ db: databaseOf(data), id })) ?? [];
  return names.map((n) => join(data, 'tool-output', basename(n))).filter((f) => existsSync(f));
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

export async function removeFiles(files: string[]): Promise<void> {
  for (const f of files) await rm(f, { force: true, maxRetries: 5, retryDelay: 100 });
}

const job = !isMainThread && (workerData as { records?: Job } | null)?.records;
if (job) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(job.db);
  try {
    db.exec('PRAGMA busy_timeout = 10000');
    if (job.id) {
      const rows = db.prepare(`WITH RECURSIVE talk(id) AS (SELECT ? UNION SELECT s.id FROM session s JOIN talk ON s.parent_id = talk.id)
        SELECT data FROM part WHERE session_id IN (SELECT id FROM talk) AND instr(data, 'tool-output') > 0`).all(job.id) as Array<{ data: string }>;
      parentPort!.postMessage([...new Set(rows.flatMap((r) => [...String(r.data).matchAll(/tool-output[\\/]+([\w-]+)/g)].map((m) => m[1])))]);
    } else {
      db.exec('VACUUM');
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      parentPort!.postMessage(true);
    }
  } finally {
    db.close();
  }
}
