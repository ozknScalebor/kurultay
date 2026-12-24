// what the machine looks like while the tests run: memory, programs that came and went, the network
import { execFile, spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, openSync } from 'node:fs';
import os from 'node:os';
import net from 'node:net';
mkdirSync('state', { recursive: true });
const log = (f, t) => appendFileSync(`state/${f}`, `${new Date().toISOString()} ${t}\n`);
let known = new Map();
const list = () => new Promise((r) => execFile('powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine,WorkingSetSize | ConvertTo-Json -Compress'], { maxBuffer: 1e8, windowsHide: true }, (e, out) => { try { r(JSON.parse(out)); } catch { r([]); } }));
const reach = () => new Promise((r) => { const s = net.connect(443, 'api.github.com'); const t = setTimeout(() => { s.destroy(); r('NO NETWORK'); }, 4000); s.on('connect', () => { clearTimeout(t); s.destroy(); r('net ok'); }); s.on('error', (e) => { clearTimeout(t); r(`NET ${e.code}`); }); });
(async () => {
  for (;;) {
    const [ps, n] = await Promise.all([list(), reach()]);
    const now = new Map(ps.map((p) => [`${p.ProcessId}`, p]));
    if (ps.length) {
      for (const [k, p] of known) if (!now.has(k) && !/^(git|cmd|sh|bash|conhost|taskkill|chcp|powershell|curl)/i.test(p.Name)) log('gone.txt', `${p.Name} ${k} < ${p.ParentProcessId} ${(p.CommandLine ?? '').slice(0, 200)}`);
      known = now;
    }
    log('machine.txt', `free ${Math.round(os.freemem() / 1e6)} MB, ${ps.length} programs, ${n}, biggest ${ps.sort((a, b) => b.WorkingSetSize - a.WorkingSetSize).slice(0, 3).map((p) => `${p.Name} ${p.ProcessId} ${Math.round(p.WorkingSetSize / 1e6)}MB`).join(', ')}`);
    await new Promise((r) => setTimeout(r, 1500));
  }
})();
let round = 0;
const next = () => {
  if (++round > 3) { log('rounds.txt', 'ALL DONE'); return; }
  const out = openSync(`state/round-${round}.txt`, 'a');
  spawn(process.execPath, [...(process.argv[2] === 'opencode' ? [] : ['--import', './scripts/tmp/kills.mjs']), '--test', '--test-reporter=spec', '--test-timeout=600000', `dist/test/agents/${process.argv[2]}.test.js`], { stdio: ['ignore', out, out] }).on('exit', (c) => { log('rounds.txt', `round ${round} exit ${c}`); next(); });
};
next();
