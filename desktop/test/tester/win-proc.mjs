// The cells look at the programs of the computer as Linux tells them (/proc/<pid>/cmdline, cwd, environ, stat) and hold
// one with SIGSTOP. Windows has neither: with this file loaded they are there, made from win-procs.cs. Elsewhere: nothing.
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform === 'win32' && !globalThis.__winProc) {
  globalThis.__winProc = true;
  const exe = join(fs.mkdtempSync(join(tmpdir(), 'win-procs-')), 'procs.exe');
  execFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'), ['/nologo', '/platform:x64', `/out:${exe}`, join(dirname(fileURLToPath(import.meta.url)), 'win-procs.cs')], { stdio: 'pipe' });
  const text = (b) => Buffer.from(b ?? '', 'base64').toString('utf8');
  let all = new Map();
  const look = () => {
    const out = execFileSync(exe, { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });
    all = new Map(out.split('\n').filter(Boolean).map((l) => l.replace(/\r$/, '').split('\t')).map(([pid, ppid, cmd, cwd, env]) => [pid, { ppid, cmd: text(cmd), cwd: text(cwd).replace(/(?<!:)\\$/, ''), env: text(env) }]));
    return [...all.keys()];
  };
  const missing = (p) => Object.assign(new Error(`ENOENT: no such file or directory, '${p}'`), { code: 'ENOENT' });
  const at = (p) => /^[\\/]proc[\\/](\d+)(?:[\\/](\w+))?$/.exec(typeof p === 'string' ? p : '');
  const was = { readdirSync: fs.readdirSync, readFileSync: fs.readFileSync, readlinkSync: fs.readlinkSync, existsSync: fs.existsSync };
  const alive = (pid) => { try { process.kill(Number(pid), 0); return true; } catch (e) { return e.code === 'EPERM'; } };
  fs.readdirSync = (p, ...o) => (p === '/proc' ? look() : was.readdirSync(p, ...o));
  fs.existsSync = (p) => { const m = at(p); return m ? alive(m[1]) : was.existsSync(p); };
  fs.readlinkSync = (p, ...o) => {
    const m = at(p);
    if (!m) return was.readlinkSync(p, ...o);
    if (!all.has(m[1]) || !alive(m[1])) throw missing(p);
    return all.get(m[1]).cwd;
  };
  fs.readFileSync = (p, ...o) => {
    const m = at(p);
    if (!m) return was.readFileSync(p, ...o);
    if (!all.has(m[1])) look();
    const x = all.get(m[1]);
    if (!x || !alive(m[1])) throw missing(p);
    if (m[2] === 'environ') return x.env;
    if (m[2] === 'stat') return `${m[1]} (program) S ${x.ppid} 0 0 0`;
    // (its words, as a shell would part them)
    if (m[2] === 'cmdline') return `${[...x.cmd.matchAll(/"([^"]*)"|(\S+)/g)].map(([, q, w]) => q ?? w).join('\0')}\0`;
    throw missing(p);
  };
  const kill = process.kill.bind(process);
  process.kill = (pid, sig) => {
    if (sig !== 'SIGSTOP' && sig !== 'SIGCONT') return kill(pid, sig);
    execFileSync(exe, [sig === 'SIGSTOP' ? 'suspend' : 'resume', String(pid)], { windowsHide: true });
    return true;
  };
  syncBuiltinESMExports();
}
