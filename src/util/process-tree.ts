import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sleep } from './async.js';

export interface ProcessRow {
  pid: number;
  ppid: number;
  /** when it started (ms), where the list says so (Windows) */
  at?: number;
}

/**
 * The processes below `pid`, a parent always before its children. `at`: when `pid` itself started – with the start times
 * of the list only what began after its parent counts: Windows keeps the parent's id when the parent is gone and gives
 * ids out again, so by id alone a program that has nothing to do with it can look like its child. (`ended`: when it was
 * ended – what began after that is the child of another one that was given its id)
 */
export function descendants(list: ProcessRow[], pid: number, at?: number, ended?: number): number[] {
  const out: number[] = [];
  const seen = new Set([pid]);
  let level: ProcessRow[] = [{ pid, ppid: 0, at }];
  while (level.length) {
    const next: ProcessRow[] = [];
    for (const parent of level) {
      for (const p of list) {
        if (p.ppid !== parent.pid || seen.has(p.pid)) continue;
        if (parent.at !== undefined && p.at !== undefined && p.at < parent.at) continue;
        if (parent.pid === pid && ended !== undefined && p.at !== undefined && p.at > ended) continue;
        seen.add(p.pid);
        next.push(p);
        out.push(p.pid);
      }
    }
    level = next;
  }
  return out;
}

const read = (cmd: string, args: string[], timeout: number) =>
  new Promise<string>((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (_err, out) => resolve(String(out ?? '')));
  });

/** every process of this computer (none: the list could not be read) */
async function processes(): Promise<ProcessRow[]> {
  if (process.platform === 'win32') {
    const ps = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    // (ticks since the year 1, in UTC: no date format of the computer's language in it)
    const out = await read(ps, ['-NoProfile', '-NonInteractive', '-Command', "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, $(if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().Ticks } else { 0 }) }"], 20_000);
    return rows(out).map((p) => ({ ...p, at: p.at ? p.at / 10_000 - 62_135_596_800_000 : undefined }));
  }
  return rows(await read('ps', ['-A', '-o', 'pid=,ppid='], 5000));
}

/**
 * A process may have to be ended in a moment, with what it started: on Windows the first list after the computer was
 * started takes seconds (8 on a slow one – PowerShell comes from the disk), the next ones a third of a second.
 */
export function readySoon(): void {
  if (process.platform === 'win32') void processes();
}

const rows = (out: string): ProcessRow[] =>
  out.split('\n').map((l) => l.trim().split(/\s+/).map(Number)).filter((n) => n.length >= 2 && n.every((x) => Number.isFinite(x))).map(([pid, ppid, at]) => ({ pid: pid!, ppid: ppid!, ...(at !== undefined ? { at } : {}) }));

const send = (pid: number, signal: NodeJS.Signals): boolean => {
  try {
    process.kill(pid, signal);
    return true;
  } catch {
    return false;
  }
};

/** how long programs that are asked to end have to do so, before they are ended */
const GENTLY_MS = 1500;

/**
 * End a process that is not to go on, and what it started (a build, a server, git's helper for the network): those would
 * run on without it. `at`: when it was started. `gently`: they are asked first – git takes its lock files and a half-made
 * clone away then (Windows has no such thing: there a process is ended or not). Resolves when all of them are ended; the
 * process itself is ended at once (on Windows reading the list of the processes takes a second or more).
 */
export async function endTree(pid: number, at: number, gently = false): Promise<void> {
  if (process.platform === 'win32') {
    // (nothing can be held here: what one of them started while the list was read is in the next one, below a process that is gone)
    const gone = new Map<number, { from?: number; to: number }>();
    const end = (p: number, from?: number) => {
      send(p, 'SIGKILL');
      gone.set(p, { from, to: Date.now() + 20 });
    };
    end(pid, at);
    for (let more = 1, look = 0; more && look < 10; look++) {
      const list = await processes();
      const began = new Map(list.map((p) => [p.pid, p.at]));
      const left = new Set([...gone].flatMap(([p, t]) => descendants(list, p, t.from, t.to)).filter((p) => !gone.has(p)));
      for (const p of left) end(p, began.get(p));
      // (a list that could not be read is asked for once more)
      more = left.size || (!list.length && !look ? 1 : 0);
    }
    return;
  }
  // (read before it ends: the children of an ended process are another one's)
  let all = [pid, ...descendants(await processes(), pid)];
  // (held first, until none of them is new: what one starts while the list is read would be nobody's child afterwards)
  for (let more = all; more.length; ) {
    for (const p of more) send(p, 'SIGSTOP');
    more = descendants(await processes(), pid).filter((p) => !all.includes(p));
    all.push(...more);
  }
  if (gently) {
    for (const signal of ['SIGTERM', 'SIGCONT'] as const) for (const p of all) send(p, signal);
    for (const until = Date.now() + GENTLY_MS; Date.now() < until; await sleep(20)) if (!(all = all.filter((p) => isRunning(p))).length) return;
    // (what they started meanwhile)
    const list = await processes();
    all = [...new Set(all.flatMap((p) => [p, ...descendants(list, p)]))];
  }
  for (const p of all) send(p, 'SIGKILL');
}

/** still there (one that ended and that its parent did not look at yet is not) */
export function isRunning(pid: number): boolean {
  if (!send(pid, 0 as unknown as NodeJS.Signals)) return false;
  if (process.platform !== 'linux') return true;
  try {
    return !/^\d+ \(.*\) Z/s.test(readFileSync(`/proc/${pid}/stat`, 'utf8'));
  } catch {
    return false;
  }
}
