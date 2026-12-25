// One scenario: a project session on a real agent with a scripted model; Stop is pressed; how long until the turn is over.
// usage: node stop.mjs <agent> <scenario> [waitMs]
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { pathToFileURL } from 'node:url';
const REPO = process.env.KREPO ?? '/home/user/kurultay';
const imp = (p) => import(pathToFileURL(join(REPO, 'dist', p)).href);
const [agent, scenario, waitArg] = process.argv.slice(2);
const WAIT = Number(waitArg ?? 25_000);
const win = process.platform === 'win32';
const base = realpathSync.native(mkdtempSync(join(tmpdir(), `k-stop-${agent}-`)));
process.env.KURULTAY_HOME = join(base, 'home');
mkdirSync(process.env.KURULTAY_HOME, { recursive: true });
const root = join(base, 'project');
mkdirSync(join(root, 'src'), { recursive: true });
writeFileSync(join(root, 'src', 'a.txt'), 'one\n');
writeFileSync(join(root, 'README.md'), '# p\n');
const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
git('init', '-q');
if (process.env.IGNORE) writeFileSync(join(root, '.gitignore'), 'build/\n');
const files = Number(process.env.FILES ?? 20_000);
const fill = () => {
  for (let d = 0; d < Math.ceil(files / 200); d++) {
    const dir = join(root, 'build', `d${d}`);
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 200; i++) writeFileSync(join(dir, `f${i}.txt`), `line ${d} ${i}\n`.repeat(40));
  }
};
// the person deletes the folder in Explorer: what is held stays, tried again
const gone = () => { try { rmSync(join(root, 'build'), { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch (e) { delErr = e.code; } };
let delErr;
const node = (js) => `node -e "${js}"`;
const cmds = {
  // a command that just runs
  sleep: node('setTimeout(()=>{},300000)'),
  // a command that ignores a polite end
  stubborn: node("process.on('SIGTERM',()=>{});process.on('SIGINT',()=>{});setInterval(()=>{},1000)"),
  // a command that leaves a program behind which keeps its output open (a build daemon)
  daemon: node("require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},120000)'],{detached:true,stdio:['ignore','inherit','inherit']}).unref()"),
  // the same, while the command itself still runs
  daemonrun: node("require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},120000)'],{detached:true,stdio:['ignore','inherit','inherit']}).unref();setTimeout(()=>{},300000)"),
  // walks the build folder again and again
  walk: node("const fs=require('fs');const w=d=>{for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=d+'/'+e.name;e.isDirectory()?w(p):fs.readFileSync(p)}};for(;;){try{w('build')}catch(e){}}"),
};
const shell = (command) => (agent === 'opencode' ? { name: 'bash', args: { command, description: 'run it', timeout: 600000 } } : { name: 'run_shell_command', args: { command, is_background: false, description: 'run it', timeout: 600000 } });
const readFile = (p) => (agent === 'opencode' ? { name: 'read', args: { filePath: p } } : { name: 'read_file', args: { file_path: p } });
const grep = (pattern, path) => (agent === 'opencode' ? { name: 'grep', args: { pattern, path } } : { name: 'grep_search', args: { pattern, path } });
const glob = (pattern, path) => (agent === 'opencode' ? { name: 'glob', args: { pattern, path } } : { name: 'glob', args: { pattern, path } });
let release = () => {};
const held = new Promise((r) => (release = r));
let first, before = () => {}, during = () => {}, startOn = /./, pauseBefore = 1500;
if (scenario.startsWith('cmd-')) { const c = cmds[scenario.slice(4)]; first = { content: '', toolCall: shell(c) }; startOn = /node -e|run it/; if (scenario === 'cmd-walk') { before = fill; during = () => gone(); } }
else if (scenario === 'model') { first = { content: 'never', after: held }; startOn = undefined; }
else if (scenario === 'read-hang') { before = () => execFileSync('mkfifo', [join(root, 'pipe.txt')]); first = { content: '', toolCall: readFile(join(root, 'pipe.txt')) }; startOn = /read|pipe/i; }
else if (scenario === 'grep-del') { before = fill; first = { content: '', toolCall: grep('nothing-like-this', join(root, 'build')) }; startOn = /grep|nothing|search/i; pauseBefore = 0; during = () => gone(); }
else if (scenario === 'glob-del') { before = fill; first = { content: '', toolCall: glob('**/*.txt', join(root, 'build')) }; startOn = /glob|txt/i; pauseBefore = 0; during = () => gone(); }
// a search whose program hangs (an antivirus, a held folder): rg replaced by one that does not end
else if (scenario === 'grep-hang') { first = { content: '', toolCall: grep('nothing-like-this', root) }; startOn = /grep|nothing|search/i; }
// git that hangs while Kurultay records the folder: before the agent starts / after Stop
else if (scenario === 'git-slow-before' || scenario === 'git-slow-after') {
  const bin = join(base, 'bin'); mkdirSync(bin, { recursive: true });
  const real = execFileSync(win ? 'where' : 'which', ['git'], { encoding: 'utf8' }).split(/\r?\n/)[0];
  const flag = join(base, 'slow');
  writeFileSync(join(bin, 'git'), `#!/bin/sh\nif [ -f '${flag}' ]; then case " $* " in *" add -A "*) sleep 20;; esac; fi\nexec '${real}' "$@"\n`);
  chmodSync(join(bin, 'git'), 0o755);
  process.env.PATH = bin + delimiter + process.env.PATH;
  if (scenario === 'git-slow-before') { before = () => writeFileSync(flag, ''); first = { content: 'x' }; startOn = null; }
  else { first = { content: '', toolCall: shell(cmds.sleep) }; startOn = /node -e|run it/; during = () => writeFileSync(flag, ''); }
}
else throw new Error('no such scenario ' + scenario);

const { startMockServer } = await imp('src/mock/server.js');
const { DesktopService } = await imp('src/desktop/service.js');
// when each part ends, from the Stop on
const marks = {}; let stopAt = 0; const mark = (n) => { if (stopAt) marks[n] = Date.now() - stopAt; };
const { AgentRuntime } = await imp('src/agents/driver.js');
const prompt0 = AgentRuntime.prototype.prompt;
AgentRuntime.prototype.prompt = async function (...a) { try { const r = await prompt0.apply(this, a); mark('agentEnded'); return r; } catch (e) { mark('agentFailed'); throw e; } };
const { FolderSnapshot } = await imp('src/agents/snapshot.js');
const since0 = FolderSnapshot.prototype.since; let gits = 0;
FolderSnapshot.prototype.since = async function (...a) { mark('compareBegan'); const r = await since0.apply(this, a); mark('compareEnded'); return r; };
const raw0 = FolderSnapshot.prototype.raw;
FolderSnapshot.prototype.raw = async function (...a) { gits++; return raw0.apply(this, a); };
let calls = 0;
const mock = await startMockServer([{ id: 'm1', quality: 'good', tools: true, ctx: 200_000, handler: (r) => {
  if (!r.tools?.length) return { content: 'title' };
  calls++;
  const at = r.messages.map((m) => m.role).lastIndexOf('user');
  const step = r.messages.slice(at + 1).filter((m) => m.role === 'tool').length;
  if (process.env.DUMP) console.error(JSON.stringify(r.messages.slice(-1)).slice(0, 600));
  if (/second message/.test(JSON.stringify(r.messages[at]))) return { content: 'here again' };
  return step === 0 ? first : { content: 'Done.' };
} }]);
writeFileSync(join(process.env.KURULTAY_HOME, 'config.json'), JSON.stringify({ endpoints: [{ name: 'e', baseUrl: mock.url, apiKey: 'K', models: ['m1'] }], skills: { includeUser: false }, agents: { session: agent, permissions: 'auto', askBefore: 'never' } }));
before();
git('add', 'src', 'README.md'); git('commit', '-qm', 'init');
const svc = new DesktopService({});
const get = (id) => svc.call('sessions.get', { id });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lines = (s) => (s.turns.at(-1).log?.stages ?? []).flatMap((x) => x.lines.map((l) => l.what));
const t00 = Date.now();
const { id } = await svc.call('sessions.start', { project: root, text: 'do it', agent });
let s;
// answers what the agent asks
const answer = async () => { s = await get(id); if (s.ask) await svc.call('sessions.reply', { id, answers: ['Allow'] }).catch(() => undefined); return s; };
const end = Date.now() + 60_000;
const ran = () => (startOn === undefined ? calls > 0 : startOn === null ? lines(s).some((l) => /starting|recording/.test(l)) : lines(s).some((l) => startOn.test(l) && !/works on it/.test(l)) && calls > 0 && !s.ask);
do { await sleep(startOn && pauseBefore === 0 ? 5 : 50); await answer(); } while (!ran() && s.running && Date.now() < end);
if (pauseBefore) await sleep(pauseBefore);
await answer();
const wasRunning = s.running;
during();
const t0 = Date.now(); stopAt = t0; const gits0 = gits;
const r = await svc.call('sessions.stop', { id });
const replied = Date.now() - t0;
let ended;
while (Date.now() - t0 < WAIT) { s = await get(id); if (!s.running) { ended = Date.now() - t0; break; } await sleep(20); }
const out = { delErr, buildLeft: existsSync(join(root, 'build')), agent, scenario, files, ignored: !!process.env.IGNORE, marks: { ...marks }, gitPerFile: gits - gits0, changed: s.turns.at(-1).result?.files?.length, wasRunning, stop: r.ok, stopAnsweredMs: replied, endedAfterMs: ended ?? `NOT in ${WAIT}`, status: s.status, error: s.turns.at(-1).result?.error, last: lines(s).slice(-3) };
if (ended === undefined) {
  // what still works meanwhile: a second Stop, a new message
  const t1 = Date.now();
  out.secondStop = (await svc.call('sessions.stop', { id }).catch((e) => ({ error: e.message })));
  await sleep(2000); s = await get(id); out.runningAfterSecond = s.running;
  out.remove = await svc.call('sessions.remove', { id }).then(() => 'ok', (e) => e.message);
} else {
  await svc.call('sessions.send', { id, text: 'second message' }).catch((e) => (out.sendError = e.message));
  const t1 = Date.now();
  while (Date.now() - t1 < 20_000) { s = await get(id); if (!s.running && s.turns.length === 2) break; await sleep(50); }
  out.next = `${s.status} in ${Date.now() - t1} ms: ${s.turns.at(-1).answer ?? s.turns.at(-1).result?.error}`;
}
release();
const t2 = Date.now();
await Promise.race([svc.dispose(), sleep(20_000)]);
out.disposeMs = Date.now() - t2;
console.log(JSON.stringify(out));
if (process.env.GITHUB_ACTIONS) console.log(`::notice title=${agent} ${scenario} ${files}${process.env.IGNORE ? ' ignored' : ''}::${JSON.stringify({ ended: out.endedAfterMs, marks: out.marks, git: out.gitPerFile, changed: out.changed, was: wasRunning, status: out.status, err: out.error, delErr, left: out.buildLeft, next: out.next, close: out.disposeMs })}`);
process.exit(0);
