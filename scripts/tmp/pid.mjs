// commands run as Qwen Code runs them (with and without its pseudo terminal), beside programs that have nothing to do
// with them: does one of those end though nobody ended it?
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
const usePty = process.argv[2] === 'pty';
const dir = resolve('vendor/agents/qwen/node_modules/@qwen-code/qwen-code/chunks');
const file = readdirSync(dir).find((f) => /ShellExecutionService\};?\s/.test(readFileSync(join(dir, f), 'utf8').match(/export\{[^}]*ShellExecutionService[^}]*\};?\s/)?.[0] ?? '') && /static async execute\(/.test(readFileSync(join(dir, f), 'utf8')));
const { ShellExecutionService: S } = await import(pathToFileURL(join(dir, file)));
const lost = [];
const mine = new Set();
let made = 0, ran = 0, method = '';
const until = Date.now() + 150_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const others = async () => {
  while (Date.now() < until) {
    const c = spawn('cmd.exe', ['/c', 'pause'], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
    made++;
    c.on('exit', (code, sig) => { if (!mine.has(c)) lost.push(`${c.pid} exit ${code} ${sig ?? ''}`); });
    setTimeout(() => { mine.add(c); c.kill(); }, 2500);
    await sleep(25);
  }
};
const commands = async () => {
  while (Date.now() < until) {
    const h = await S.execute('echo x', process.cwd(), () => {}, new AbortController().signal, usePty, { terminalWidth: 80, terminalHeight: 24 });
    const r = await h.result;
    method = r.executionMethod;
    if (r.exitCode !== 0) console.log('command', r.exitCode, r.error?.message);
    ran++;
  }
};
await Promise.all([others(), others(), commands(), commands(), commands()]);
await sleep(3500);
console.log(JSON.stringify({ usePty, method, commands: ran, others: made, endedByAnother: lost.length, lost: lost.slice(0, 10) }));
process.exit(0);
