/** The contents of many files of a repository, read by ONE git process. */
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import { gitAgain } from './git-again.js';

/**
 * The contents with these names (an object's id, or `<commit>:<path>`), in their order: null for an empty name,
 * undefined for one that is not there or larger than `max`. `args`: git's options before the command. One process for
 * all: one for each took 40 ms on Windows, and a turn in which a folder of hundreds of files was deleted did not end for
 * half a minute – Stop seemed to do nothing. `signal`: ends it, by its reason.
 */
export async function* gitContents(args: string[], cwd: string, names: string[], max: number, signal?: AbortSignal): AsyncGenerator<Buffer | null | undefined> {
  // (a name is a line: one with a line break in it cannot be asked for)
  const asked = names.map((n) => (n.includes('\n') ? undefined : n));
  const lines = asked.filter(Boolean);
  let p: ChildProcessByStdio<Writable, Readable, Readable> | undefined;
  const stop = () => void p?.stdout.destroy();
  signal?.addEventListener('abort', stop, { once: true });
  const start = async () => {
    const git = (p = spawn('git', [...args, 'cat-file', '--batch'], { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }));
    let stderr = '';
    git.stderr.on('data', (d: Buffer) => (stderr = (stderr + String(d)).slice(-4000)));
    const ended = new Promise<number>((r) => git.on('close', (code) => r(code ?? 1)).on('error', () => r(1)));
    // (git that cannot be started, or ends early: the answers that are missing are "not there")
    git.on('error', () => git.stdout.destroy());
    git.stdin.on('error', () => undefined);
    git.stdin.end(lines.map((n) => `${n}\n`).join(''));
    if (signal?.aborted) stop();
    const answers = readBatch(git.stdout, max);
    const next = () => answers.next().catch(() => ({ done: true, value: undefined }));
    const first = await next();
    const code = first.done && !signal?.aborted ? await ended : 0;
    return { code, stderr, first: first as typeof first | undefined, next };
  };
  try {
    const answers = lines.length ? await gitAgain(start) : undefined;
    for (const name of asked) {
      if (!name) yield name === '' ? null : undefined;
      else {
        const r = answers!.first ?? (await answers!.next());
        answers!.first = undefined;
        signal?.throwIfAborted();
        yield r.done ? undefined : (r.value as Buffer | undefined);
      }
    }
  } finally {
    signal?.removeEventListener('abort', stop);
    p?.kill();
  }
}

/**
 * What `git cat-file --batch` answers, one content after the other: "<id> blob <size>", the bytes, a new line – or one
 * line that says there is none ("<id> missing"). A content too large to keep is read over, not held.
 */
export async function* readBatch(out: AsyncIterable<Buffer>, max: number): AsyncGenerator<Buffer | undefined> {
  let head = Buffer.alloc(0);
  /** the content that is being read: its parts, how much is still to come (with the new line after it) */
  let body: { parts: Buffer[] | undefined; size: number; left: number } | undefined;
  for await (const chunk of out) {
    let rest = chunk;
    while (rest.length) {
      if (!body) {
        const nl = rest.indexOf(10);
        if (nl < 0) {
          head = Buffer.concat([head, rest]);
          break;
        }
        const line = Buffer.concat([head, rest.subarray(0, nl)]).toString('utf8');
        head = Buffer.alloc(0);
        rest = rest.subarray(nl + 1);
        const m = /^[0-9a-f]{40,64} (\w+) (\d+)$/.exec(line);
        if (!m) {
          yield undefined;
          continue;
        }
        const size = Number(m[2]);
        body = { parts: m[1] === 'blob' && size <= max ? [] : undefined, size, left: size + 1 };
      }
      const part = rest.subarray(0, body.left);
      rest = rest.subarray(part.length);
      body.left -= part.length;
      body.parts?.push(part);
      if (body.left) continue;
      const { parts, size } = body;
      body = undefined;
      yield parts && Buffer.concat(parts).subarray(0, size);
    }
  }
}
