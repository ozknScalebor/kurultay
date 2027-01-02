/**
 * The Claude Code of this computer. Kurultay does not bring it along (it is not ours to hand on): the person installs it,
 * in one of the ways it has, and Kurultay starts that program – with a folder and settings of its own, so nothing of the
 * person's own use of it is read or changed.
 */
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { interpolateEnv, kurultayHome, settingsPath } from '../config.js';

/** the first version that has all Kurultay needs of it (the size of the window and the switches for a closed network) */
export const CLAUDE_LEAST = '2.1.327';
/** the version Kurultay was tried with */
export const CLAUDE_TRIED = '2.1.358';

export interface FindOptions { env?: NodeJS.ProcessEnv; home?: string; platform?: NodeJS.Platform; musl?: () => boolean }

const get = (env: NodeJS.ProcessEnv, name: string): string | undefined => env[Object.keys(env).find((k) => k.toUpperCase() === name) ?? name] || undefined;

/** the program inside Claude Code's npm package (it has this name on every system) */
const IN_PACKAGE = ['node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'];

/** … below the folder of Volta, which keeps every global package in one of its own */
const VOLTA = ['tools', 'image', 'packages', '@anthropic-ai', 'claude-code'];

/** the folders of Node's versions in the folder of a version manager ("v22.1.0", "22"), the newest first */
function newestFirst(dir: string): string[] {
  try {
    return readdirSync(dir).filter((n) => /^v?\d/.test(n)).sort((a, b) => b.localeCompare(a, 'en', { numeric: true })).map((n) => join(dir, n));
  } catch {
    return [];
  }
}

/** where the person's npm puts what is installed for the whole computer, when they told it another place */
function npmPrefix(home: string): string[] {
  try {
    const at = /^\s*prefix\s*=\s*"?([^"\r\n]+?)"?\s*$/m.exec(readFileSync(join(home, '.npmrc'), 'utf8'))?.[1];
    return at ? [atHome(at.replace(/^\$\{HOME\}/, '~'), home)].filter(isAbsolute) : [];
  } catch {
    return [];
  }
}

const atHome = (path: string, home = homedir()): string => path.replace(/^~(?=$|[\\/])/, () => home);

/** where the program may be, the likeliest first: the PATH, then where its ways of installing put it */
export function claudePlaces({ env = process.env, home = homedir(), platform = process.platform }: FindOptions = {}): string[] {
  const windows = platform === 'win32';
  // (a folder of the PATH that is no full path is the one the program is started in: a project could bring its own "claude")
  const dirs = (get(env, 'PATH') ?? '').split(windows ? ';' : ':').map((d) => d.trim().replace(/^"(.*)"$/, '$1')).filter((d) => (windows ? /^([a-z]:)?[\\/]/i.test(d) : isAbsolute(d)));
  const out: string[] = [];
  for (const d of dirs) {
    if (!windows) out.push(join(d, 'claude'));
    // (on Windows npm writes only a claude.cmd there, which starts the program of its package: that one is started itself)
    else out.push(join(d, 'claude.exe'), join(d, ...IN_PACKAGE), join(d, 'claude.cmd'));
  }
  if (windows) {
    const [local, roaming] = [get(env, 'LOCALAPPDATA') ?? join(home, 'AppData', 'Local'), get(env, 'APPDATA') ?? join(home, 'AppData', 'Roaming')];
    out.push(
      join(home, '.local', 'bin', 'claude.exe'), join(roaming, 'npm', ...IN_PACKAGE), join(local, 'Microsoft', 'WinGet', 'Links', 'claude.exe'),
      join(local, 'Volta', ...VOLTA, ...IN_PACKAGE), join(local, 'Yarn', 'Data', 'global', ...IN_PACKAGE), join(home, '.bun', 'bin', 'claude.exe'), join(local, 'pnpm', 'claude.cmd'),
      ...newestFirst(join(get(env, 'FNM_DIR') ?? join(roaming, 'fnm'), 'node-versions')).map((d) => join(d, 'installation', ...IN_PACKAGE)),
    );
  } else {
    // (an app that is started from the desktop has a short PATH, without the folders a shell adds – and with them the one npm
    // of a version manager installs into)
    const share = get(env, 'XDG_DATA_HOME') ?? join(home, '.local', 'share');
    const mac = join(home, 'Library');
    out.push(
      join(home, '.local', 'bin', 'claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude', '/usr/bin/claude', '/home/linuxbrew/.linuxbrew/bin/claude', ...[...npmPrefix(home), join(home, '.npm-global')].map((d) => join(d, 'bin', 'claude')),
      ...newestFirst(join(get(env, 'NVM_DIR') ?? join(home, '.nvm'), 'versions', 'node')).map((d) => join(d, 'bin', 'claude')),
      ...[get(env, 'FNM_DIR') ?? join(share, 'fnm'), join(mac, 'Application Support', 'fnm')].flatMap((d) => newestFirst(join(d, 'node-versions'))).map((d) => join(d, 'installation', 'bin', 'claude')),
      join(get(env, 'VOLTA_HOME') ?? join(home, '.volta'), ...VOLTA, 'bin', 'claude'),
      ...[share, mac].flatMap((d) => [join(d, 'pnpm', 'claude'), join(d, 'pnpm', 'bin', 'claude')]),
      join(home, '.bun', 'bin', 'claude'), join(home, '.yarn', 'bin', 'claude'), join(home, '.config', 'yarn', 'global', 'node_modules', '.bin', 'claude'),
      ...newestFirst(join(share, 'mise', 'installs', 'node')).map((d) => join(d, 'bin', 'claude')), ...newestFirst(join(home, '.asdf', 'installs', 'nodejs')).map((d) => join(d, 'bin', 'claude')),
    );
  }
  out.push(join(home, '.claude', 'local', ...IN_PACKAGE), join(home, '.claude', 'local', windows ? 'claude.exe' : 'claude'));
  return [...new Set(out)];
}

const isFile = (p: string): boolean => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

/** the program a command file of Windows starts (npm's, pnpm's claude.cmd; yarn's names another one): such a file needs a shell, and a shell reads the arguments anew */
function behind(file: string, deep = 0): string | undefined {
  try {
    const of = /%~?dp0%?[\\/]*([^"%\r\n]*claude\.(?:exe|cmd))/i.exec(readFileSync(file, 'utf8'))?.[1];
    const next = of && join(dirname(file), ...of.split(/[\\/]+/));
    if (next && /\.cmd$/i.test(next)) return deep < 3 ? behind(next, deep + 1) : undefined;
    // (Volta's starts `volta run`)
    return [...(next ? [next] : []), join(dirname(file), ...IN_PACKAGE), join(dirname(dirname(file)), ...VOLTA, ...IN_PACKAGE)].find(isFile);
  } catch {
    return undefined;
  }
}

/** what stands in the place of the program until the install script of its npm package has run */
const NOT_PUT = /native binary not installed/;
const notPut = (path: string): boolean => {
  try {
    return statSync(path).size < 100_000 && NOT_PUT.test(readFileSync(path, 'utf8'));
  } catch {
    return false;
  }
};

/** does this computer have musl for its C library? (Node's own report says it, too, but asks the name server for every open connection first) */
const onMusl = (): boolean => {
  try {
    return /ld-musl|libc\.musl/.test(readFileSync('/proc/self/maps', 'utf8'));
  } catch {
    return false;
  }
};

/**
 * npm runs no install scripts where a company forbids them, and from its version 12 on nowhere by itself: the program is
 * not where it belongs then, but it is there, in the package of this system that came with it.
 */
function whole(path: string, { platform = process.platform, musl = onMusl }: FindOptions): string {
  if (!notPut(path)) return path;
  const pkg = dirname(dirname(realpathSync(path)));
  const names = ['', '-musl'].map((x) => `claude-code-${platform}-${process.arch}${x}`);
  if (platform === 'linux' && musl()) names.reverse();
  const file = platform === 'win32' ? 'claude.exe' : 'claude';
  return names.flatMap((n) => [join(pkg, 'node_modules', '@anthropic-ai', n, file), join(dirname(pkg), n, file)]).find(isFile) ?? path;
}

/** the program at a place, as a person may name it, too: itself, the command file beside it, or the folder it is in */
function programAt(at: string, o: FindOptions): string | undefined {
  const windows = (o.platform ?? process.platform) === 'win32';
  const file = windows ? 'claude.exe' : 'claude';
  // (`npm pack` puts everything into a folder "package")
  const places = !isFile(at) ? [[file], IN_PACKAGE, IN_PACKAGE.slice(-2), ['bin', 'claude'], ['package', file], ['package', ...IN_PACKAGE.slice(-2)]].map((x) => join(at, ...x))
    // (beside claude.cmd npm puts one without an ending, for the shells of other systems)
    : [windows && /(^|[\\/])[^.\\/]*(\.(cmd|bat|ps1))?$/i.test(at) ? behind(at) ?? '' : at];
  const program = places.find(isFile);
  return program && whole(program, o);
}

/**
 * The Claude Code to start: the one the settings name (KURULTAY_CLAUDE_PATH: the tests, a place nobody thought of), else the
 * first there is. `undefined`: none on this computer.
 */
export function findClaude(wanted?: string, o: FindOptions = {}): string | undefined {
  const named = wanted?.trim() || get(o.env ?? process.env, 'KURULTAY_CLAUDE_PATH')?.trim();
  // (one that is named is used or missed, never replaced by another)
  if (named) return programAt(named, o);
  for (const p of claudePlaces(o)) {
    const program = isFile(p) && programAt(p, o);
    if (program) return program;
  }
  return undefined;
}

interface Found { path?: string; version?: string; /** why it cannot be worked with */ missing?: string; /** the program that is there, also where it cannot be worked with */ at?: string }

let config: string | undefined;
/** the configuration a command was given (--config): it may name the program, too */
export const claudeConfig = (file: string): void => void (config = resolve(file));
/** the person's own files, the later one wins. (Not a project's kurultay.config.json: a repository would name the program that is started) */
const files = (): string[] => [settingsPath(), join(kurultayHome(), 'config.json'), ...(config ? [config] : [])];
/** the place one of them names, a full path by now */
function namedIn(file: string): string | undefined {
  try {
    const at = (JSON.parse(readFileSync(file, 'utf8')) as { agents?: { claudePath?: unknown } }).agents?.claudePath;
    return typeof at === 'string' ? atHome(String(interpolateEnv(at)).trim().replace(/^"(.*)"$/, '$1')) || undefined : undefined;
  } catch {
    return undefined; // (none yet)
  }
}

/** the program the settings name (agents.claudePath), else the one that is found – and whether Kurultay can work with it, as far as its place tells, or it did when it was asked */
function look(): Found {
  const named = files().map(namedIn).findLast((x) => !!x);
  const path = findClaude(named);
  if (!path) return { missing: named ? claudeNotThere(named) : CLAUDE_MISSING };
  if (notPut(path)) return { missing: claudeNotPut(path) };
  const beside = versionBeside(path);
  const asked = answers.get(keyOf(path));
  const version = beside ?? asked?.version;
  // (a program that is slow once is still the one its place says it is)
  const why = beside && asked?.slow ? undefined : asked?.why;
  const missing = version && older(version, CLAUDE_LEAST) ? claudeTooOld(version, path) : why ? claudeNotStarting(path, why) : asked && !version ? claudeTooOld(undefined, path) : undefined;
  return { at: path, ...(missing ? { missing } : { path }), ...(version ? { version } : {}) };
}

let last: { at: number; found: Found; of: string } | undefined;
/** … looked for again every few seconds (it can be installed while Kurultay runs), and once the settings were saved */
function found(): Found {
  const now = Date.now();
  const of = [process.env.KURULTAY_CLAUDE_PATH ?? '', ...files().flatMap((f) => [f, statSync(f, { throwIfNoEntry: false })?.mtimeMs ?? ''])].join('|');
  if (!last || last.of !== of || now < last.at || now - last.at >= 3000) last = { at: now, found: look(), of };
  return last.found;
}
export const claudeProgram = (): string | undefined => found().path;
/** the version of the one that is there, if its place tells it */
export const claudeHere = (): string => found().version ?? '';
/** what the person reads when there is none Kurultay can work with */
export const claudeWhy = (): string => found().missing ?? CLAUDE_MISSING;
/**
 * The program itself is asked, once: whether it starts here, and which version it is where its place does not tell it. What
 * is said above goes by that from then on – work that is given to it goes to another agent, and does not fail. One that does
 * not start, or is too old, is asked anew after a while, and with `again` any is at once: what stands at its place may only
 * start another file (Volta, asdf, a company's own), and is the same after an update.
 */
export async function claudeAsked(again = false): Promise<void> {
  const { at } = found();
  if (!at || (found().missing && !answers.has(keyOf(at)))) return;
  const before = answers.get(keyOf(at));
  // (one that is being asked just now: its answer counts)
  if (before && !again && !asking.has(keyOf(at)) && (ofUse(before.version) || Date.now() - before.at <= ASK_AGAIN_MS)) return;
  await askClaude(at, true);
  last = undefined;
}

/**
 * Windows: the bash of Git, which Claude Code runs its commands in when it is there. Git is found by its own program on the
 * PATH, or in the folders its installer knows.
 */
export function gitBash({ env = process.env, home = homedir(), platform = process.platform }: FindOptions = {}): string | undefined {
  if (platform !== 'win32') return undefined;
  const dirs = (get(env, 'PATH') ?? '').split(';').map((d) => d.trim().replace(/^"(.*)"$/, '$1')).filter((d) => /^([a-z]:)?[\\/]/i.test(d) && isFile(join(d, 'git.exe')));
  // (…\\Git\\cmd, …\\Git\\bin, …\\Git\\mingw64\\bin)
  const roots = dirs.flatMap((d) => [dirname(d), dirname(dirname(d))]);
  const known = [get(env, 'PROGRAMFILES'), get(env, 'PROGRAMFILES(X86)'), join(get(env, 'LOCALAPPDATA') ?? join(home, 'AppData', 'Local'), 'Programs')].filter((d): d is string => !!d).map((d) => join(d, 'Git'));
  return [get(env, 'CLAUDE_CODE_GIT_BASH_PATH'), ...[...roots, ...known].map((r) => join(r, 'bin', 'bash.exe'))].find((p) => !!p && isFile(p));
}

const VERSION = /\d+\.\d+\.\d+/;
/** what it answers when it is asked (any program has a version) */
const SAYS = /(\d+\.\d+\.\d+)\S* \(Claude Code\)/;

/** its version as its place says it: the npm package it is in, or the folder of versions of its own installer */
export function versionBeside(path: string): string | undefined {
  try {
    const real = realpathSync(path);
    // (…/claude-code/bin/claude.exe, or the package of one system, as it is copied to a computer without internet)
    for (const pkg of [join(dirname(dirname(real)), 'package.json'), join(dirname(real), 'package.json')].filter((f) => existsSync(f))) {
      const p = JSON.parse(readFileSync(pkg, 'utf8')) as { name?: unknown; version?: unknown };
      if (/^@anthropic-ai\/claude-code(-|$)/.test(String(p.name)) && typeof p.version === 'string') return p.version;
    }
    return new RegExp(`^${VERSION.source}$`).exec(basename(real).replace(/\.exe$/i, ''))?.[0];
  } catch {
    return undefined;
  }
}

/** how it is started: a program, or – named in the settings – a script of it, by the Node that runs Kurultay */
export const startOf = (path: string, args: string[]): { command: string; args: string[]; env?: NodeJS.ProcessEnv } =>
  /\.[cm]?js$/i.test(path) ? { command: process.execPath, args: [path, ...args], ...(process.versions.electron ? { env: { ELECTRON_RUN_AS_NODE: '1' } } : {}) } : { command: path, args };

/** what a program answered when it was asked for its version. `why`: it did not start; `slow`: it gave no answer in time */
interface Answer { version?: string; why?: string; slow?: boolean; at: number }
/** … by the file as it was then */
const answers = new Map<string, Answer>();
const asking = new Map<string, Promise<Answer>>();
const ASK_AGAIN_MS = 60_000;
const ASK_MS = 30_000;
function keyOf(path: string): string {
  const s = statSync(path, { throwIfNoEntry: false });
  return `${path}|${s?.size}|${s?.mtimeMs}`;
}

/** why it did not start, in words; none: it did, and said something else */
function notStarted(e: Error & { code?: string | number | null; killed?: boolean; signal?: string | null }, said: string): string {
  if (e.killed) return `it gave no answer in ${ASK_MS / 1000} seconds`;
  if (e.code === 'EACCES' || e.code === 'EPERM') return process.platform === 'win32' ? `this computer does not let it be started (${e.code}): a security program or a rule of your company forbids it` : `it may not be executed (${e.code}): chmod +x allows it, unless the disk it is on forbids programs`;
  const words = said.trim().split(/\r?\n/).slice(-3).join(' ').slice(-400);
  return typeof e.code === 'string' ? `the system cannot run it (${e.code}): it may be one for another system` : `it ended with ${e.signal ?? e.code}${words ? ` and said: ${words}` : ''}`;
}

const ofUse = (version: string | undefined): boolean => !!version && !older(version, CLAUDE_LEAST);

/** it is asked for its version, and says it, or why it cannot; asked by several at once it is started once. `again`: also when it said one before */
export function askClaude(path: string, again = false): Promise<Answer> {
  const key = keyOf(path);
  const before = answers.get(key);
  if (before?.version && !again) return Promise.resolve(before);
  const now = asking.get(key) ?? new Promise<Answer>((resolve) => {
    const s = startOf(path, ['--version']);
    const env = { ...process.env, DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', ...s.env };
    const done = (a: Omit<Answer, 'at'>): void => { const answer = { ...a, at: Date.now() }; answers.set(key, answer); resolve(answer); };
    const ended = (e: Parameters<typeof notStarted>[0] | null, out = '', err = ''): void => {
      const version = SAYS.exec(out)?.[1];
      done(version ? { version } : e ? { why: notStarted(e, err || out), ...(e.killed ? { slow: true } : {}) } : {});
    };
    try {
      execFile(s.command, s.args, { timeout: ASK_MS, killSignal: 'SIGKILL', windowsHide: true, env }, (e, out, err) => ended(e as Parameters<typeof ended>[0], String(out ?? ''), String(err ?? '')));
    } catch (e) {
      ended(e as Error);
    }
  }).finally(() => asking.delete(key));
  asking.set(key, now);
  return now;
}

/** its version, by its place or by asking it (once for each file as it is now) */
export const claudeVersion = async (path: string): Promise<string | undefined> => answers.get(keyOf(path))?.version ?? versionBeside(path) ?? (await askClaude(path)).version;

/** the version of a program Kurultay can work with – or the reason why it cannot */
export async function usableVersion(path: string): Promise<string> {
  const version = await claudeVersion(path);
  const why = answers.get(keyOf(path))?.why;
  if (!version && why) throw new Error(claudeNotStarting(path, why));
  if (!ofUse(version)) throw new Error(claudeTooOld(version, path));
  return version!;
}

/** is version `a` older than `b`? */
export function older(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) if (x![i] !== y![i]) return (x![i] ?? 0) < (y![i] ?? 0);
  return false;
}

/** what the person reads when there is none, or one that is too old */
export const CLAUDE_MISSING = 'Claude Code is not installed on this computer. Kurultay works with the one you install yourself: put it on this computer (npm install -g @anthropic-ai/claude-code, or the installer of its makers), or choose another agent. When it is there already, name its place in Settings › Agents › Place of Claude Code (agents.claudePath).';
export const claudeNotThere = (path: string): string => `There is no ${/\.(cmd|bat|ps1)$/i.test(path) ? 'claude.exe behind' : 'Claude Code at'} ${path}, the place the settings name (Settings › Agents › Place of Claude Code). Correct it, or leave it empty: Kurultay looks for it then.`;
export const claudeNotPut = (path: string): string => `Claude Code is only half installed (${path}): npm did not run its install script, and the package with the program for this computer is missing. Install it with: npm install -g @anthropic-ai/claude-code --include=optional --allow-scripts=@anthropic-ai/claude-code – or choose another agent.`;
export const claudeNotStarting = (path: string, why: string): string => `The Claude Code at ${path} does not start: ${why}. Put that right, install it anew, or choose another agent.`;
export const claudeTooOld = (version: string | undefined, path: string): string =>
  version ? `The Claude Code of this computer is version ${version} (${path}); Kurultay needs ${CLAUDE_LEAST} or newer. Update it, or choose another agent.` : `${path} does not say its version, so Kurultay cannot tell whether it is a Claude Code it can work with (${CLAUDE_LEAST} or newer).`;
