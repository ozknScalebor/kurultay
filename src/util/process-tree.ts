import { execFile } from 'node:child_process';
import { join } from 'node:path';

export interface ProcessRow {
  pid: number;
  ppid: number;
  /** when it started (ms), where the list says so (Windows) */
  at?: number;
}

/**
 * The processes below `pid`, a parent always before its children. `at`: when `pid` itself started – with the start times
 * of the list only what began after its parent counts: Windows keeps the parent's id when the parent is gone and gives
 * ids out again, so by id alone a program that has nothing to do with it can look like its child.
 */
export function descendants(list: ProcessRow[], pid: number, at?: number): number[] {
  const out: number[] = [];
  const seen = new Set([pid]);
  let level: ProcessRow[] = [{ pid, ppid: 0, at }];
  while (level.length) {
    const next: ProcessRow[] = [];
    for (const parent of level) {
      for (const p of list) {
        if (p.ppid !== parent.pid || seen.has(p.pid)) continue;
        if (parent.at !== undefined && p.at !== undefined && p.at < parent.at) continue;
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

const rows = (out: string): ProcessRow[] =>
  out.split('\n').map((l) => l.trim().split(/\s+/).map(Number)).filter((n) => n.length >= 2 && n.every((x) => Number.isFinite(x))).map(([pid, ppid, at]) => ({ pid: pid!, ppid: ppid!, ...(at !== undefined ? { at } : {}) }));

const end = (pid: number) => {
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    /* already gone */
  }
};

/**
 * End a process that does not listen any more, at once, and what it started (a build, a server): those would run on
 * without it. `at`: when it was started. Resolves when the process itself was ended; on Windows, where reading the list
 * of the processes takes a second or more, the ones below it follow (`rest`).
 */
export async function endTree(pid: number, at: number): Promise<{ rest: Promise<void> }> {
  if (process.platform === 'win32') {
    end(pid);
    return { rest: processes().then((list) => descendants(list, pid, at).forEach(end)) };
  }
  // (read before it ends: the children of an ended process are another one's)
  const below = descendants(await processes(), pid);
  end(pid);
  below.forEach(end);
  return { rest: Promise.resolve() };
}
