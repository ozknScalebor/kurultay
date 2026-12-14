import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';

/**
 * A command window in a folder (the button beside Search): cmd on Windows, the system's terminal
 * elsewhere. It starts in the open project's folder – or in the home folder when no project is
 * open – and has nothing of Kurultay in it: the environment of the user, without Electron's switch
 * that makes its exe run as Node.
 */

export interface TerminalCommand {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Windows: the arguments are the command line as written (cmd's own quoting) */
  verbatim?: boolean;
}

/** the terminals tried on Linux, in order ($TERMINAL first) */
const LINUX_TERMINALS = ['x-terminal-emulator', 'gnome-terminal', 'konsole', 'xfce4-terminal', 'mate-terminal', 'tilix', 'alacritty', 'kitty', 'xterm'];

/** a program on the PATH */
export function onPath(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (isAbsolute(name)) return existsSync(name) ? name : undefined;
  for (const dir of (env.PATH ?? '').split(delimiter).filter(Boolean)) {
    const p = join(dir, name);
    if (existsSync(p)) return p;
  }
  return undefined;
}

/** the folder a terminal opens in: the given one when it is a folder, else the home folder */
export function terminalFolder(path: string | undefined, home = homedir()): string {
  try {
    if (path && statSync(path).isDirectory()) return path;
  } catch {
    /* gone: the home folder */
  }
  return home;
}

/** What starts a terminal in `dir` on this platform. */
export function terminalCommand(dir: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, find: (name: string) => string | undefined = (n) => onPath(n, env)): TerminalCommand {
  const clean: NodeJS.ProcessEnv = { ...env };
  delete clean.ELECTRON_RUN_AS_NODE;
  delete clean.ELECTRON_NO_ATTACH_CONSOLE;
  if (platform === 'win32') {
    // "start" opens a console window of its own: a program Kurultay starts directly has none (no
    // console behind the app), and it would end with the app
    const cmd = env.ComSpec || 'cmd.exe';
    return { command: cmd, args: ['/d', '/s', '/c', `"start "Kurultay" /D "${dir}" "${cmd}" /K"`], cwd: dir, env: clean, verbatim: true };
  }
  if (platform === 'darwin') return { command: 'open', args: ['-a', 'Terminal', dir], cwd: dir, env: clean };
  for (const t of [...(env.TERMINAL ? [env.TERMINAL] : []), ...LINUX_TERMINALS]) {
    const p = find(t);
    if (p) return { command: p, args: [], cwd: dir, env: clean };
  }
  throw new Error(`no terminal program was found (tried ${[...(env.TERMINAL ? [env.TERMINAL] : []), ...LINUX_TERMINALS].join(', ')}) – set TERMINAL to yours`);
}

/** Start it, on its own: it stays open when Kurultay closes (Windows gives it a console window of its own). */
export function openTerminal(c: TerminalCommand, spawnImpl: typeof spawn = spawn): void {
  const p = spawnImpl(c.command, c.args, { cwd: c.cwd, env: c.env, detached: true, stdio: 'ignore', windowsHide: true, ...(c.verbatim ? { windowsVerbatimArguments: true } : {}) });
  p.on('error', () => undefined);
  p.unref();
}
