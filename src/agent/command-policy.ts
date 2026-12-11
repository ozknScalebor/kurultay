import { execFileSync } from 'node:child_process';
import type { ToolsConfig } from '../config.js';

/**
 * Safety net for commands written by models (run_command). Three layers, all
 * offline and dependency-free:
 *
 *  1. Policy: "deny" (default) refuses known-dangerous patterns; "allow" only
 *     accepts commands whose every segment (split on && || ; |) matches an
 *     allow-list entry – Codex / Claude Code style allow-lists for locked-down
 *     machines. Command substitution is refused in allow mode.
 *  2. Environment scrubbing: API keys, tokens and passwords of the user's shell
 *     are not passed to model commands (they can be printed back into prompts).
 *  3. OS sandbox (Linux bubblewrap): read-only system, writable sandbox copy and
 *     /tmp only, no network. "auto" uses it when bwrap is installed.
 */

export const DEFAULT_ALLOW = [
  // build systems / compilers
  '^(make|gmake|ninja|cmake|ctest|meson|scons|bazel|mvn|mvnw|\\./mvnw|gradle|gradlew|\\./gradlew|ant|sbt|cargo|go|dotnet|msbuild)\\b',
  '^(gcc|g\\+\\+|cc|c\\+\\+|clang|clang\\+\\+|javac|java|jar|javap|kotlinc|rustc|tsc|python3?|node|npx|npm|pnpm|yarn|pytest|ruff|eslint|prettier|clang-format|clang-tidy|cppcheck|valgrind|gdb)\\b',
  // read-only inspection
  '^(ls|cat|head|tail|wc|grep|rg|find|sed\\s+-n|awk|sort|uniq|diff|cmp|file|stat|du|tree|pwd|echo|printf|true|false|test|which|env|date|basename|dirname|realpath|xxd|od|nm|objdump|readelf|strings)\\b',
  '^git\\s+(status|diff|log|show|blame|ls-files|rev-parse|grep)\\b',
  // file housekeeping inside the sandbox
  '^(mkdir|touch|cp|mv|rm\\s+(-[rf]+\\s+)?(build|out|target|bin|obj|tmp|\\./)|chmod\\s+\\+x)\\b',
  '^(\\./|bin/|build/|out/|target/|scripts/)[\\w./-]+',
  '^cd\\s+[\\w./-]+$',
];

export interface PolicyResult {
  ok: boolean;
  reason?: string;
}

/** Split a shell line into simple command segments (outside quotes). */
export function commandSegments(cmd: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q: string | null = null;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (q) {
      if (ch === q) q = null;
      else if (ch === '\\' && q === '"' && i + 1 < cmd.length) {
        cur += ch;
        i++;
        cur += cmd[i];
        continue;
      }
      cur += ch;
    } else if (ch === '"' || ch === "'") {
      q = ch;
      cur += ch;
    } else if (ch === '\\') {
      cur += ch + (cmd[++i] ?? '');
    } else if (ch === ';' || ch === '\n' || ch === '|' || ch === '&') {
      if (ch === '&' && (cmd[i - 1] === '>' || cmd[i + 1] === '>' || /\d/.test(cmd[i + 1] ?? ''))) {
        cur += ch; // 2>&1, &>file
        continue;
      }
      if ((ch === '|' || ch === '&') && cmd[i + 1] === ch) i++; // && ||
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  // strip leading env assignments (FOO=1 make) and redirections; drop empties
  return out.map((s) => s.trim().replace(/^(\w+=(?:"[^"]*"|'[^']*'|\S*)\s+)+/, '').trim()).filter(Boolean);
}

/** Programs that reach servers on their own, as a command (not as a word inside one: grep curl is fine). */
const NETWORK = /(?:^|[;&|(]\s*|\b(?:sudo|exec|start|cmd\s+\/c)\s+)(?:curl|wget|invoke-webrequest|invoke-restmethod|iwr|irm|telnet|ncat|nc|ftp|tftp|scp|sftp|ssh|bitsadmin|certutil\s+-urlcache|test-netconnection|ping)(?:\.exe)?(?=\s|$)/i;

/** The words of a command segment, quotes taken off (a quoted word stays one word). */
function words(seg: string): string[] {
  // a backslash before a quote is a Windows path ("D:\"), not an escape
  return [...seg.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
}

/** a place whose deletion is never part of the work: the system root, the user's home, what lies above the project */
const VITAL = /^(?:\/+\*?|~\/?\*?|\$\{?HOME\}?\/?\*?|(?:\.\.\/?)+\*?|[A-Za-z]:[\\/]?\*?(?:\.\*)?|%(?:USERPROFILE|HOMEDRIVE|SYSTEMDRIVE|SYSTEMROOT|WINDIR)%[\\/]?\*?)$/i;

/**
 * A recursive delete of the system root, the home folder or what lies above the project – in any
 * spelling (rm -fr /, rm -r -f ~, sudo rm -Rf --no-preserve-root /*, rd /s /q C:\, del /s /q C:\*,
 * Remove-Item -Recurse $HOME) – and formatting a drive. Checked before the configurable rules.
 */
export function destructive(cmd: string): string | undefined {
  for (const seg of commandSegments(cmd)) {
    const w = words(seg.replace(/^(?:sudo|exec|nice|time|command)\s+/, ''));
    const tool = (w[0] ?? '').toLowerCase().replace(/\.exe$/, '');
    const args = w.slice(1);
    const targets = args.filter((a) => !/^-/.test(a) && !/^\/[a-z]$/i.test(a));
    if (tool === 'rm' && args.some((a) => /^-[a-z]*r/i.test(a) || a === '--recursive') && targets.some((t) => VITAL.test(t))) return 'a recursive delete of the system, the home folder or the folders above the project';
    if ((tool === 'rd' || tool === 'rmdir' || tool === 'del' || tool === 'erase') && args.some((a) => /^\/s$/i.test(a)) && targets.some((t) => VITAL.test(t))) return 'a recursive delete of a drive or the home folder';
    if ((tool === 'remove-item' || tool === 'ri') && args.some((a) => /^-r(ecurse)?$/i.test(a)) && targets.some((t) => VITAL.test(t) || /^\$env:(USERPROFILE|HOMEDRIVE|SystemDrive)\\?$/i.test(t))) return 'a recursive delete of a drive or the home folder';
    if (tool === 'format' && targets.some((t) => /^[A-Za-z]:$/.test(t))) return 'formatting a drive';
  }
  return undefined;
}

/** A path a command writes to that lies outside the project: absolute, the home folder, or above it. */
const OUTSIDE = (a: string) => !/^\/(?:dev\/null|tmp\/)/.test(a) && (/^(?:\/|~|\$\{?HOME\b|[A-Za-z]:[\\/]|\\\\)/.test(a) || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(a));

export function checkCommand(cmd: string, tools: Pick<ToolsConfig, 'denyPatterns' | 'commandPolicy' | 'allowPatterns' | 'allowNetworkCommands'>): PolicyResult {
  const harm = destructive(cmd);
  if (harm) return { ok: false, reason: `safety rule: ${harm}` };
  for (const pat of tools.denyPatterns) {
    if (new RegExp(pat, 'i').test(cmd)) return { ok: false, reason: `safety rule (${pat})` };
  }
  if ((tools.commandPolicy ?? 'deny') !== 'allow') {
    // the agent does not probe servers (repositories, proxies…) itself; a build tool may reach them
    if (!tools.allowNetworkCommands && commandSegments(cmd).some((seg) => NETWORK.test(seg))) {
      return { ok: false, reason: 'the agent may not reach servers with its own commands (curl, wget, ssh…); when the build cannot download its dependencies, that is a problem of the environment: say so in finish instead (tools.allowNetworkCommands allows it)' };
    }
    return { ok: true };
  }
  if (/\$\(|`|<\(|>\(/.test(cmd)) return { ok: false, reason: 'command substitution ($(…), `…`) is not allowed in allow-list mode' };
  if (/(^|[^<>&\d])>{1,2}\s*\/(?!dev\/null|tmp\/)/.test(cmd)) return { ok: false, reason: 'redirecting outside the project is not allowed in allow-list mode' };
  const allow = [...DEFAULT_ALLOW, ...(tools.allowPatterns ?? [])].map((p) => new RegExp(p));
  for (const seg of commandSegments(cmd)) {
    const bare = seg.replace(/^(sudo|exec|time|nice|timeout\s+\S+)\s+/, (m) => (m.startsWith('sudo') ? m : ''));
    if (!allow.some((re) => re.test(bare))) return { ok: false, reason: `not in the allow list: "${bare.slice(0, 80)}" (add it with tools.allowPatterns)` };
    // the housekeeping commands stay in the project: what they delete, copy, move or create
    const w = words(bare);
    if (/^(rm|cp|mv|mkdir|touch|chmod|ln)$/.test(w[0] ?? '') && w.slice(1).some((a) => !a.startsWith('-') && OUTSIDE(a))) return { ok: false, reason: `writing outside the project is not allowed in allow-list mode: "${bare.slice(0, 80)}"` };
  }
  return { ok: true };
}

/**
 * A name that holds a secret: one of its parts (split at _ - .) is a secret word (API_KEY,
 * DB_PASS, AWS_SECRET_ACCESS_KEY, GITLAB-TOKEN), or it ends in one (APIKEY, GHTOKEN, MYSQLPASSWORD).
 * Words that only contain one are not (MONKEY, KEYBOARD, AUTHOR, SESSIONNAME, PASSAGE_DIR).
 */
const SECRET_PART = /^(?:KEY|KEYS|TOKEN|TOKENS|SECRET|SECRETS|PASSWORD|PASSWD|PASS|PWD|PW|CREDENTIAL|CREDENTIALS|CREDS|PRIVATE|AUTH|COOKIE|SESSION|PAT|APIKEY)$/;
const SECRET_END = /(?:APIKEY|ACCESSKEY|PRIVATEKEY|TOKEN|SECRET|PASSWORD|PASSWD)$/;
const SAFE = new Set(['SSH_AUTH_SOCK_DISABLED', 'XAUTHORITY', 'PWD', 'OLDPWD']);
const secretName = (k: string) => {
  const up = k.toUpperCase();
  return up.split(/[_.-]+/).some((p) => SECRET_PART.test(p)) || SECRET_END.test(up);
};

/** Copy of the environment without secrets (names listed in keep are preserved). */
export function scrubEnv(env: NodeJS.ProcessEnv, keep: string[] = []): { env: NodeJS.ProcessEnv; removed: string[] } {
  const out: NodeJS.ProcessEnv = {};
  const removed: string[] = [];
  // git's numbered settings (GIT_CONFIG_COUNT, _KEY_n, _VALUE_n) are one set: half of it makes every
  // git command fail. "KEY" there is the name of a setting, not a secret – the set stays, unless one
  // of its settings carries a credential (an authorization header, say): then all of it goes
  const gitSet = (k: string) => /^GIT_CONFIG_(?:COUNT|KEY_\d+|VALUE_\d+)$/.test(k);
  const gitSecret = Object.entries(env).some(([k, v]) => /^GIT_CONFIG_KEY_\d+$/.test(k) && /extraheader|credential|password|token|authorization|sslkey/i.test(v ?? ''));
  for (const [k, v] of Object.entries(env)) {
    if (gitSet(k)) {
      if (gitSecret && !keep.includes(k)) removed.push(k);
      else out[k] = v;
    } else if (secretName(k) && !SAFE.has(k.toUpperCase()) && !keep.includes(k)) removed.push(k);
    else out[k] = v;
  }
  return { env: out, removed };
}

let bwrapOk: boolean | undefined;
export function bwrapAvailable(): boolean {
  if (bwrapOk === undefined) {
    if (process.platform !== 'linux') bwrapOk = false;
    else {
      try {
        // a real smoke test: user namespaces may be disabled even when the binary exists
        execFileSync('bwrap', ['--ro-bind', '/', '/', '--dev', '/dev', '--unshare-net', 'true'], { stdio: 'ignore', timeout: 5000 });
        bwrapOk = true;
      } catch {
        bwrapOk = false;
      }
    }
  }
  return bwrapOk;
}

/** bubblewrap argv that runs `bash -lc cmd` with only `cwd` (+extra) writable and no network. */
export function bwrapArgs(cmd: string, cwd: string, opts: { network?: boolean; writable?: string[] } = {}): string[] {
  const args = ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp', '--bind', cwd, cwd];
  for (const w of opts.writable ?? []) args.push('--bind-try', w, w);
  if (!opts.network) args.push('--unshare-net');
  args.push('--unshare-pid', '--die-with-parent', '--new-session', '--chdir', cwd, 'bash', '-lc', cmd);
  return args;
}

/** How a model command must be launched under the configured OS sandbox. */
export function osSandboxFor(tools: Pick<ToolsConfig, 'osSandbox'>): { use: boolean; error?: string } {
  const mode = tools.osSandbox ?? 'off';
  if (mode === 'off') return { use: false };
  if (bwrapAvailable()) return { use: true };
  return mode === 'bwrap' ? { use: false, error: 'tools.osSandbox="bwrap" but bubblewrap cannot run (not installed or user namespaces disabled)' } : { use: false };
}

/** Test hook. */
export function _setBwrapAvailable(v: boolean | undefined): void {
  bwrapOk = v;
}
