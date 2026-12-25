import child from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';

/** What git says on Windows when it starts while another git process writes the repository's config (2.56.1). */
export const refusedText = (dir = process.cwd()): string => `warning: unable to access '${dir.replace(/\\/g, '/')}/.git/config': Permission denied\nfatal: unknown error occurred while reading the configuration files\n`;

/**
 * As on Windows while the repository's config is written again and again: every git command of the app is refused once,
 * before it did anything, and answers the next time. What `fn` gives, and the commands that were refused. (The tests' own
 * git is left alone: it is started with execFileSync.)
 */
export async function eachRefusedOnce<T>(fn: () => Promise<T>): Promise<{ r: T; refused: string[] }> {
  const real = { execFile: child.execFile, spawnSync: child.spawnSync, spawn: child.spawn };
  const waiting = new Set<string>();
  const refused: string[] = [];
  const refuse = (file: unknown, args: string[], cwd?: string): boolean => {
    // (the stand-in servers' git)
    if (file !== 'git' || args[0] === 'http-backend') return false;
    const one = [cwd, ...args].join('\0');
    if (waiting.delete(one)) return false;
    waiting.add(one);
    refused.push(args.join(' '));
    return true;
  };
  type Opts = { cwd?: string; encoding?: string } | undefined;
  const pass = (name: keyof typeof real, a: unknown[]) => (real[name] as (...x: unknown[]) => unknown)(...a);
  Object.assign(child, {
    execFile: (...a: unknown[]) => {
      const opts = a[2] as Opts;
      if (!refuse(a[0], a[1] as string[], opts?.cwd)) return pass('execFile', a);
      const as = (text: string) => (opts?.encoding === 'buffer' ? Buffer.from(text) : text);
      setImmediate(() => (a.at(-1) as (...r: unknown[]) => void)(Object.assign(new Error('Command failed'), { code: 128 }), as(''), as(refusedText(opts?.cwd))));
      return {};
    },
    spawnSync: (...a: unknown[]) => {
      const cwd = (a[2] as Opts)?.cwd;
      return refuse(a[0], a[1] as string[], cwd) ? { status: 128, stdout: Buffer.alloc(0), stderr: Buffer.from(refusedText(cwd)) } : pass('spawnSync', a);
    },
    spawn: (...a: unknown[]) => {
      const cwd = (a[2] as Opts)?.cwd;
      return refuse(a[0], a[1] as string[], cwd) ? real.spawn(process.execPath, ['-e', `process.stderr.write(${JSON.stringify(refusedText(cwd))}); process.exitCode = 128;`], a[2] as object) : pass('spawn', a);
    },
  });
  syncBuiltinESMExports();
  try {
    return { r: await fn(), refused };
  } finally {
    Object.assign(child, real);
    syncBuiltinESMExports();
  }
}
