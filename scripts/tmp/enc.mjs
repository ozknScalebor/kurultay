import { pathToFileURL } from 'node:url';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
const dir = resolve('vendor/agents/qwen/node_modules/@qwen-code/qwen-code/chunks');
const file = readdirSync(dir).find((f) => /static async execute\(commandToExecute/.test(readFileSync(join(dir, f), 'utf8')));
const { ShellExecutionService: S } = await import(pathToFileURL(join(dir, file)));
writeFileSync('ığüşöçİ.txt', 'x');
writeFileSync('utf8.txt', 'ığüşöçİ ĞÜŞ\n');
for (const cmd of ['echo ığüşöçİ', 'dir /b *.txt', 'type utf8.txt', 'node -p "\'ığüşöçİ \'+process.stdout.isTTY"', 'git status --short', 'node -e "process.exit(3)"', 'findstr x nofile'])
  for (const pty of [true, false]) {
    const t = Date.now();
    const h = await S.execute(cmd, process.cwd(), () => {}, new AbortController().signal, pty, { terminalWidth: 80, terminalHeight: 24 });
    const r = await h.result;
    console.log('ENC', pty ? 'pty  ' : 'child', cmd, '=>', JSON.stringify(r.output.slice(0, 200)), r.exitCode, `${Date.now() - t} ms`);
  }
process.exit(0);
