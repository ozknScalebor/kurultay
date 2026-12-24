// does `taskkill /T` end a process whose parent is long gone, when another process has the parent's old id?
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
const alive = (p) => { try { process.kill(p, 0); return true; } catch { return false; } };
const parents = new Map(); // old parent id -> its orphan
for (let i = 0; i < 40; i++) {
  const f = `orphan-${i}.txt`;
  spawnSync(process.execPath, ['-e', `const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1e3)'],{detached:true,stdio:'ignore'});c.unref();require('fs').writeFileSync('${f}',process.pid+' '+c.pid)`]);
  const [a, b] = readFileSync(f, 'utf8').split(' ').map(Number);
  parents.set(a, b);
}
console.log('orphans', [...parents].filter(([, b]) => alive(b)).length);
const ps = JSON.parse(execFileSync('powershell', ['-Command', 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name | ConvertTo-Json -Compress'], { encoding: 'utf8', maxBuffer: 1e8 }));
const ids = new Set(ps.map((p) => p.ProcessId));
console.log('processes', ps.length, 'highest id', Math.max(...ids), 'with a parent that is gone:', ps.filter((p) => !ids.has(p.ParentProcessId)).map((p) => `${p.Name}(${p.ProcessId}<${p.ParentProcessId})`).join(' '));
let hits = 0, tried = 0; const end = Date.now() + 8 * 60_000;
while (hits < 3 && Date.now() < end) {
  const batch = Array.from({ length: 20 }, () => spawn('cmd.exe', ['/c', 'pause'], { stdio: ['pipe', 'ignore', 'ignore'] }));
  tried += 20;
  for (const c of batch) {
    const orphan = parents.get(c.pid);
    if (orphan && alive(orphan)) {
      const r = spawnSync('taskkill', ['/pid', String(c.pid), '/T', '/F'], { encoding: 'utf8' });
      await new Promise((x) => setTimeout(x, 500));
      console.log(`id ${c.pid} used again; taskkill said: ${(r.stdout + r.stderr).trim().replace(/\s+/g, ' ')}; the unrelated orphan ${orphan} is ${alive(orphan) ? 'alive' : 'KILLED'}`);
      parents.delete(c.pid); hits++;
    }
  }
  for (const c of batch) c.kill();
  await new Promise((x) => setTimeout(x, 30));
}
console.log({ hits, tried });
for (const b of parents.values()) try { process.kill(b); } catch { /* gone */ }
