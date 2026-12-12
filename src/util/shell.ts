import { spawn, type ChildProcess } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';

/** How a shell command runs. */
export interface ShellOptions {
  /** environment to use instead of process.env (e.g. scrubbed of secrets) */
  env?: NodeJS.ProcessEnv;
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
