/**
 * OpenCode's records – the conversations of a project, a database in the agent's folder – before it works with them and
 * when a conversation is deleted.
 *
 * Only one program at a time may make them ready: of three that began at once in a new folder one ended with an error.
 * And OpenCode 2 takes over the conversations of OpenCode 1 while it already works: the newest comes last and is "not
 * found" until then, and two that take over at the same time write over what was said since. So it is started once for
 * that alone, in each folder and for each version, and everything else waits.
 */
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { sleep } from '../util/async.js';
import { agentEnv } from './fence.js';
import { bareSettings } from './opencode-settings.js';
import { opencodeBehind, opencodeDrop, opencodeOutputs, opencodeRewrite, opencodeTalk, removeFiles } from './records.js';

interface Store { home: string; bin: string; version: string; say?: (text: string) => void; /** a lock untouched for so long is nobody's (tests) */ untouchedMs?: number }

const dataOf = (home: string): string => join(home, 'data', 'opencode');

/** its folders are in the agent's own */
export function opencodeFolders(home: string): Record<string, string> {
  const env = { XDG_CONFIG_HOME: join(home, 'config'), XDG_DATA_HOME: join(home, 'data'), XDG_CACHE_HOME: join(home, 'cache'), XDG_STATE_HOME: join(home, 'state') };
  for (const dir of Object.values(env)) mkdirSync(dir, { recursive: true });
  // (a server for all windows, which would stay when Kurultay is closed: never)
  const own = join(env.XDG_CONFIG_HOME, 'opencode');
  mkdirSync(own, { recursive: true });
  if (!existsSync(join(own, 'service.json'))) writeFileSync(join(own, 'service.json'), '{"disabled":true}\n');
  return env;
}

/**
 * OpenCode runs commands in a program of its own (opencode-pty), one for each server, from the first command on. It works
 * in the project's folder, and says in state/opencode/pty/<id>/service.json which process it is, as long as it is there.
 */
export function opencodeTerminals(home: string): number[] {
  const dir = join(home, 'state', 'opencode', 'pty');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((id) => {
    try {
      const { pid } = JSON.parse(readFileSync(join(dir, id, 'service.json'), 'utf8')) as { pid?: unknown };
      return typeof pid === 'number' && pid > 0 ? [pid] : [];
    } catch {
      return []; // (it begins, or it just ended)
    }
  });
}

/** the environment for OpenCode beside a conversation: no way out of the computer */
function alone(home: string): NodeJS.ProcessEnv {
  const nowhere = 'http://127.0.0.1:9';
  return { ...agentEnv(process.env), ...opencodeFolders(home), HTTP_PROXY: nowhere, HTTPS_PROXY: nowhere, ALL_PROXY: nowhere, NO_PROXY: '127.0.0.1,localhost', ...bareSettings() };
}

/** the version whose records are ready stands in it */
const markOf = (home: string): string => join(home, 'records-ready');
const isReady = (o: Store): boolean => {
  try {
    return readFileSync(markOf(o.home), 'utf8').trim() === o.version;
  } catch {
    return false;
  }
};

/** … and who is told meanwhile: every session that waits for it */
const going = new Map<string, { done: Promise<{ left?: string }>; told: Set<Store['say']> }>();

/** The records of a folder are ready for this version. `left`: why conversations of an earlier version could not be taken over (they are still there). */
export function opencodeReady(o: Store): Promise<{ left?: string }> {
  if (isReady(o)) return Promise.resolve({});
  let g = going.get(o.home);
  if (!g) {
    const told = new Set<Store['say']>();
    g = { told, done: one({ ...o, say: (text) => { for (const say of told) say?.(text); } }).finally(() => going.delete(o.home)) };
    going.set(o.home, g);
  }
  g.told.add(o.say);
  return g.done;
}

/** the app and the command line may begin at the same time: one of them does it */
async function one(o: Store): Promise<{ left?: string }> {
  mkdirSync(o.home, { recursive: true });
  const lock = `${markOf(o.home)}.lock`;
  let [at, same] = [0, 0];
  // (counted, not by the clock: while the computer sleeps nobody touches it)
  for (let looks = 1; !locked(lock); looks++) {
    const then = touched(lock);
    [at, same] = [then, then === at ? same + 1 : 0];
    if (!holds(lock, same * LOOK_MS, o.untouchedMs)) rmSync(lock, { force: true });
    else await sleep(LOOK_MS);
    if (looks === 30) o.say?.('another Kurultay makes the records of OpenCode ready for this project – this one waits for it');
  }
  const alive = setInterval(() => {
    try { utimesSync(lock, new Date(), new Date()); } catch { /* somebody took it away: the next look at it says so */ }
  }, 2000);
  try {
    return isReady(o) ? {} : await takeOver(o);
  } finally {
    clearInterval(alive);
    rmSync(lock, { force: true });
  }
}

const LOOK_MS = 100;

/** the lock is this program's now; false: another one has it */
function locked(lock: string): boolean {
  let f: number;
  try {
    f = openSync(lock, 'wx');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw e;
  }
  try {
    writeFileSync(f, String(process.pid));
    closeSync(f);
  } catch (e) {
    // (a full disk: an empty lock stayed, and nobody could work here any more)
    try { closeSync(f); } catch { /* closed */ }
    rmSync(lock, { force: true });
    throw e;
  }
  return true;
}

const touched = (lock: string): number => {
  try { return statSync(lock).mtimeMs; } catch { return 0; }
};

/** The program that wrote the lock still works on it: it runs, and touches it every two seconds. Untouched for `ms`, its number is another program's by now. */
function holds(lock: string, ms: number, most = 30_000): boolean {
  try {
    const pid = Number(readFileSync(lock, 'utf8'));
    // (just made: its number is not in it yet)
    if (!pid) return ms < 2000;
    // (this program itself does it once: `going`)
    if (pid === process.pid || ms >= most) return false;
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // (gone: another one may have made it anew by now)
    return ['EPERM', 'ENOENT'].includes((e as NodeJS.ErrnoException).code!);
  }
}

interface Takeover { status?: string; error?: unknown; progress?: { label?: string; numerator?: number; denominator?: number } }

/** OpenCode's server, started for this alone and asked until it has done it */
async function takeOver(o: Store): Promise<{ left?: string }> {
  const data = dataOf(o.home);
  const earlier = existsSync(join(data, 'opencode.db'));
  const password = randomBytes(24).toString('hex');
  const p = spawn(o.bin, ['serve', '--stdio', '--port', '0'], { cwd: o.home, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...alone(o.home), OPENCODE_PASSWORD: password } });
  let [out, err] = ['', ''];
  p.stdout.setEncoding('utf8').on('data', (d: string) => { out += d; });
  p.stderr.setEncoding('utf8').on('data', (d: string) => { err = (err + d).slice(-4000); });
  p.stdin.on('error', () => { /* it is gone: said below */ });
  let gone: string | undefined;
  const over = new Promise<void>((r) => {
    p.once('error', (e) => { gone = e.message; r(); });
    p.once('exit', (code, signal) => { gone ??= `it ended (${signal ?? code})${err.trim() ? `: ${err.trim().split('\n').slice(-5).join('\n')}` : ''}`; r(); });
  });
  const failed = (why: string): Error => new Error(`OpenCode could not make its records ready in ${o.home}: ${why}`);
  try {
    const t0 = Date.now();
    while (!out.includes('\n')) {
      if (gone) throw failed(gone);
      if (Date.now() - t0 > 120_000) throw failed('it did not start');
      await sleep(20);
    }
    const url = new URL('/api/experimental/migration/v1', (JSON.parse(out.slice(0, out.indexOf('\n'))) as { url: string }).url);
    let told = 0;
    for (let quiet = 0; ; ) {
      if (gone) throw failed(gone);
      const at = await ask(url, `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`).catch((e: Error) => {
        // (busy with it: it answers a little later)
        if (++quiet > 20) throw failed(gone ?? e.message);
        return undefined;
      });
      if (at) quiet = 0;
      if (at?.status === 'completed') break;
      if (at?.status === 'error') return { left: typeof at.error === 'string' ? at.error : JSON.stringify(at.error ?? 'unknown') };
      const { numerator: n, denominator: all } = at?.progress ?? {};
      if (earlier && Date.now() - Math.max(t0, told) > 3000) {
        o.say?.(`OpenCode ${o.version} takes over the earlier conversations of this project${n !== undefined && all ? ` (${n} of ${all})` : ''}`);
        told = Date.now();
      }
      await sleep(50);
    }
  } finally {
    p.stdin.end();
    const hangs = setTimeout(() => p.kill('SIGKILL'), 10_000);
    await over;
    clearTimeout(hangs);
  }
  if (earlier) {
    // (an earlier version wrote the commands of the conversations in its log)
    rmSync(join(data, 'log'), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    // what it wrote anew leaves as much empty room in the file: nobody else has it open now
    await opencodeRewrite(data);
  }
  writeFileSync(markOf(o.home), `${o.version}\n`);
  return {};
}

function ask(url: URL, authorization: string): Promise<Takeover> {
  return new Promise((resolve, reject) => {
    const req = request(url, { headers: { authorization }, timeout: 10_000 }, (res) => {
      let b = '';
      res.setEncoding('utf8').on('data', (d: string) => { b += d; });
      res.once('error', reject);
      res.once('end', () => {
        try {
          if (res.statusCode !== 200) throw new Error(`it answers ${res.statusCode}`);
          resolve(JSON.parse(b) as Takeover);
        } catch (e) {
          reject(e as Error);
        }
      });
    });
    req.once('timeout', () => req.destroy(new Error('it does not answer')));
    req.once('error', reject);
    req.end();
  });
}

/** OpenCode would go on with it without what was said in the meantime (see opencodeBehind) */
export const opencodeMissed = (home: string, id: string): Promise<boolean> => opencodeBehind(dataOf(home), id);

/** A conversation goes from the records: its messages, its sub-agents' and the outputs of their commands. */
export async function opencodeForget(o: Store, id: string): Promise<void> {
  const data = dataOf(o.home);
  if (!existsSync(join(data, 'opencode.db'))) return;
  await opencodeReady(o);
  // (first: when it does not work it is tried again, and only the conversation says which they are)
  const talk = await opencodeTalk(data, id);
  await removeFiles(await opencodeOutputs(data, id));
  await new Promise<void>((resolve, reject) => {
    execFile(o.bin, ['session', 'delete', '--standalone', id], { cwd: o.home, timeout: 60_000, windowsHide: true, env: alone(o.home) }, (e, _out, err) => {
      // (one it could not take over, or that was deleted before: what is left of it goes below)
      if (e && !/session not found/i.test(err)) reject(e);
      else resolve();
    });
  });
  // the takeover left the conversation as OpenCode 1 had it, and OpenCode 2 does not know of that
  await opencodeDrop(data, talk);
  await opencodeRewrite(data);
}
