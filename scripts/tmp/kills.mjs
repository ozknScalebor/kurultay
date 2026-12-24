// loaded first in the tests and the agent: writes down every program started and every kill; KILLS=off also leaves the kills out
import cp from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const file = 'D:/a/kurultay/kurultay/state/kills.txt';
const off = (() => { try { return process.env.KILLS === 'off' || cp.execSync('if exist D:\\a\\kurultay\\kurultay\\kills-off echo yes', { windowsHide: true }).includes('yes'); } catch { return false; } })();
const log = (t) => { try { appendFileSync(file, `${new Date().toISOString()} [${process.pid}<${process.ppid}] ${t}\n`); } catch { /* nothing to do */ } };
log(`start ${process.argv.slice(1).join(' ').slice(-150)}`);
const from = () => (new Error().stack ?? '').split('\n').slice(3, 8).map((l) => l.trim().replace(/^at /, '').replace(/file:\/\/\S*\//, '')).join(' | ');
const isKill = (c) => /taskkill|wmic|Stop-Process/i.test(c);
for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync']) {
  const real = cp[name];
  const own = function (cmd, ...rest) {
    const text = `${cmd} ${Array.isArray(rest[0]) ? rest[0].join(' ') : ''}`;
    if (isKill(text)) {
      log(`KILL ${off ? '(left out) ' : ''}${text} FROM ${from()}`);
      if (off) return real.call(this, process.execPath, ...(name === 'exec' || name === 'execSync' ? [] : [['-e', '0']]), ...rest.slice(Array.isArray(rest[0]) ? 1 : 0));
    }
    const r = real.call(this, cmd, ...rest);
    if (r?.pid) log(`${name} ${r.pid} ${text.slice(0, 160).replace(/\s+/g, ' ')}`);
    return r;
  };
  Object.defineProperties(own, Object.getOwnPropertyDescriptors(real));
  cp[name] = own;
}
const realKill = process.kill.bind(process);
process.kill = (pid, sig) => {
  if (sig === 0) return realKill(pid, 0);
  log(`KILL ${off ? '(left out) ' : ''}process.kill ${pid} ${sig} FROM ${from()}`);
  return off ? true : realKill(pid, sig);
};
const handleKill = cp.ChildProcess.prototype.kill;
cp.ChildProcess.prototype.kill = function (sig) {
  log(`KILL child.kill ${this.pid} ${sig} exit=${this.exitCode}`);
  return handleKill.call(this, sig);
};
syncBuiltinESMExports();
