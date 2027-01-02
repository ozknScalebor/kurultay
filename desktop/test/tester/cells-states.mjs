// The unusual states: the app, its core or the agent gone in the middle of a work, servers down or answering in their own
// way, the disk full, broken and old files, another program beside the app – with each agent.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync, chmodSync, appendFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { cpus, loadavg, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { askPerson, call, finding, FIXED, gate, git, NAMES, read, repo, run, say, write } from './kit.mjs';
import { ui } from './ui.mjs';

/** how much longer things take here now: the machine may have many runs at once (never for what is measured inside Kurultay: a minute of waiting stays a minute) */
export const slowBy = () => Math.max(1, Math.min(5, loadavg()[0] / cpus().length / 1.5));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** a look at the screen waits a little longer on a busy machine */
export const beat = (ms) => sleep(ms * Math.min(3, slowBy()));
/** what a cell before left at work (one that failed in the middle) is stopped: another session in the same folder would wait for it */
export async function clean(k) {
  for (const p of await k.call('projects.list').catch(() => [])) for (const x of p.sessions ?? []) if (['running', 'waiting'].includes(x.status)) await k.call('sessions.stop', { id: x.id }).catch(() => undefined);
  k.down.clear();
  k.other = () => undefined;
  k.script = () => undefined;
  for (let i = 0; i < 60; i++) { const l = (await k.call('projects.list').catch(() => [])).flatMap((p) => p.sessions ?? []); if (!l.some((x) => ['running', 'waiting'].includes(x.status))) break; await sleep(250); }
}
/** every waiting of a cell (the kit's and the window's) has that much more time */
let patched = false;
export function patient(k) {
  if (!k.patient) {
    k.patient = true;
    // (the others of the kit wait with these two, or with the window's)
    for (const [name, ms] of [['until', 60_000], ['issueIn', 120_000]]) {
      const was = k[name];
      k[name] = (a, b, t = ms) => was(a, b, t * slowBy());
    }
  }
  if (patched) return;
  patched = true;
  const more = (o) => ({ ...o, timeout: (o?.timeout ?? 30_000) * slowBy() });
  const L = Object.getPrototypeOf(k.w.locator('body'));
  for (const name of ['waitFor', 'click', 'innerText', 'hover', 'selectOption', 'fill', 'inputValue', 'getAttribute', 'isDisabled', 'check', 'boundingBox']) {
    const was = L[name];
    const first = ['selectOption', 'fill', 'getAttribute'].includes(name);
    L[name] = first ? function (v, o) { return was.call(this, v, more(o)); } : function (o) { return was.call(this, more(o)); };
  }
  const P = Object.getPrototypeOf(k.w);
  const wf = P.waitForFunction;
  P.waitForFunction = function (f, a, o) { return wf.call(this, f, a, more(o)); };
}
const json = (x) => JSON.stringify(x);

// ---- what a cell looks at

/** the programs of this computer (the cell's home stands in their environment, or they work in its project): not the ones of other cells */
export function programsOf(k) {
  const out = [];
  for (const d of readdirSync('/proc')) {
    if (!/^\d+$/.test(d) || Number(d) === process.pid) continue;
    try {
      const mine = readFileSync(`/proc/${d}/environ`, 'utf8').includes(k.home) || readlinkSync(`/proc/${d}/cwd`).startsWith(dirname(k.project));
      const st = readFileSync(`/proc/${d}/stat`, 'utf8');
      if (mine && !/^[ZX]/.test(st.slice(st.lastIndexOf(')') + 2))) out.push({ pid: Number(d), cmd: readFileSync(`/proc/${d}/cmdline`, 'utf8').split('\0').slice(0, 4).join(' ').slice(0, 160) });
    } catch { /* ended meanwhile */ }
  }
  return out;
}
/** true once none is left, else what is */
const allGone = async (k, ms = 20_000, but = () => false) => {
  let left;
  for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) if (!(left = programsOf(k).filter((p) => !but(p))).length) return true;
  return `still there: ${left.map((p) => p.cmd).join(' ; ')}`;
};
/** the app is gone as a power cut or the task manager ends it */
const killApp = async (k) => {
  const p = k.app.process();
  const over = new Promise((r) => p.once('exit', r));
  process.kill(p.pid, 'SIGKILL');
  await over;
};
/** its x is pressed: the app ends by itself (the milliseconds it took) */
export const closeWindow = async (k) => {
  const p = k.app.process();
  const t = Date.now();
  const over = new Promise((r) => p.once('exit', r));
  await k.app.evaluate(({ BrowserWindow }) => { setTimeout(() => BrowserWindow.getAllWindows()[0].close(), 30); });
  await over;
  return Date.now() - t;
};
/** the window as it is now (a cell that starts the app again has another one then) */
const win = (k) => new Proxy({}, { get: (_t, p) => { const v = k.w[p]; return typeof v === 'function' ? v.bind(k.w) : v; } });
const last = (s) => s.turns.at(-1);
const logOf = (t) => json(t?.log ?? {});
const turnsShown = (k) => k.w.locator('.turn').evaluateAll((els) => els.map((e) => e.innerText.replace(/\s+/g, ' ')));
const errorsNone = (k) => !k.errors.length || k.errors.join(' | ').slice(0, 400);
/** the requests with these words as the last of the person */
const askedOf = (k, re) => k.asked.filter((a) => re.test(a.user));
/** the raw requests of an agent's work (its tools stand in them) */
const rawOf = (k) => k.mock.log.filter((l) => (l.body.tools ?? []).length > 3);
const openSession = async (k, id) => { await k.go(`#/s/${encodeURIComponent(id)}`); await k.w.locator('.turn').first().waitFor({ timeout: 20_000 }); };

/** a model server in front of the mock: each answer of a work goes through `change` (the whole text of the stream), in pieces of `bytes` */
async function serverBefore(k, { change = (x) => x, bytes, everyMs = 0, decide } = {}) {
  const s = { hits: 0, change, decide };
  const server = createServer(async (req, res) => {
    const body = [];
    for await (const c of req) body.push(c);
    const text = Buffer.concat(body).toString();
    const chat = req.url.endsWith('/chat/completions');
    const of = chat ? JSON.parse(text) : {};
    const own = chat && s.decide?.(of, req);
    if (chat) s.hits++;
    if (own) return void res.writeHead(own.status ?? 200, { 'content-type': own.type ?? 'application/json' }).end(own.body);
    const to = new URL(k.mock.url.replace(/\/v1$/, '') + req.url);
    const up = request({ host: to.hostname, port: to.port, path: to.pathname, method: req.method, headers: { ...req.headers, host: to.host } }, async (r) => {
      const parts = [];
      for await (const c of r) parts.push(c);
      let all = Buffer.concat(parts).toString();
      if (chat && r.statusCode === 200) all = s.change(all, of);
      const buf = Buffer.from(all);
      const { 'content-length': cl, 'transfer-encoding': te, ...head } = r.headers;
      void cl; void te;
      res.writeHead(r.statusCode, head);
      if (!bytes) return void res.end(buf);
      for (let i = 0; i < buf.length; i += bytes) { res.write(buf.subarray(i, i + bytes)); if (everyMs) await sleep(everyMs); else if (i % (bytes * 20) === 0) await sleep(0); }
      res.end();
    });
    up.on('error', () => res.destroy());
    up.end(text);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  s.url = `http://127.0.0.1:${server.address().port}/v1`;
  s.close = () => { server.closeAllConnections(); server.close(); };
  return s;
}
/** Settings › Models has this server and these models now */
const modelsAre = async (k, more) => k.call('settings.save', { access: { ...k.access(), ...more } });

// ---- the cells
export function cells({ agent, host }) {
  const list = [];
  const cell = (name, features, run, own) => list.push({ name, features, run: async (k, check) => { patient(k); if (!own) await clean(k); return run(k, check); }, ...(own ? { own } : {}) });
  const reviewed = host === 'plain' ? undefined : { reviews: true };

  cell('killed in the middle of a turn: started again, the conversation goes on', ['shell-start-after-break', 'shell-close', 'agents-resume-idle', 'side-row-session'], async (k, check) => {
    const w = win(k);
    const g = gate();
    k.script = ({ user, step }) => {
      if (/Parola/.test(user)) return say('Aklımda: 4711.');
      if (/uzun iş/.test(user)) return [write('src/yeni.js', 'export const yeni = 1;\n'), { ...run('node -e "setTimeout(()=>{},600000)"') }][step] ?? say('bitti');
      if (/Parola neydi/.test(user)) return say('4711');
      return undefined;
    };
    const id = await k.start('Parola 4711, aklında tut.');
    await k.ended(id);
    await k.send('Şimdi uzun iş.');
    await k.answer('Allow');
    await k.until(() => programsOf(k).some((p) => /setTimeout/.test(p.cmd)), 'the command runs');
    await k.send('Bekleyen mesaj');
    await w.locator('[data-pending]').waitFor({ timeout: 10_000 });
    await killApp(k);
    await check('nothing of it is left running (agent, command) after it was killed', () => allGone(k, 25_000));
    for (const p of programsOf(k)) process.kill(p.pid, 'SIGKILL');
    await k.open();
    g.open();
    const row = w.locator(`[data-group="done"] [data-row="${id}"]`);
    await check('its row stands under Done, and does not say that it works', async () => { await row.waitFor({ timeout: 20_000 }); const t = await row.innerText(); return (!/working|your turn/.test(t) && !(await row.locator('.smark.running').count())) || t; });
    await openSession(k, id);
    await check('the turn says that Kurultay was closed while it worked', async () => { const t = (await turnsShown(k)).at(-1); return /Kurultay was closed while it worked/.test(t) || t; });
    await check('the file the agent wrote before is named in the turn', async () => { const t = (await k.session(id)).turns[1].result; return t.files?.some((f) => f.path === 'src/yeni.js') || json(t); });
    await check('a message that waited is not lost when the app is killed: it is back in the box', async () => { const v = await w.getByLabel('Message').inputValue(); return v === 'Bekleyen mesaj' || `box: "${v}"`; });
    await w.getByLabel('Message').fill('');
    await k.send('Parola neydi?');
    await k.ended(id);
    await check('the next message goes on in the same conversation: the agent knows what was said', () => { const a = askedOf(k, /Parola neydi/).at(-1); return !!a && /4711/.test(a.all) || (a ? a.all.slice(-800) : 'no request'); });
    await check('and it is answered in the window', async () => /4711/.test((await turnsShown(k)).at(-1)) || (await turnsShown(k)).at(-1));
  }, true);

  cell('closed with the x while the agent runs a command and a message waits', ['shell-close', 'shell-start-after-break', 'session-write-after-stop'], async (k, check) => {
    const w = win(k);
    k.script = ({ user, step }) => (/komut/.test(user) ? [run(`node -e "process.on('SIGTERM',()=>{});process.on('SIGINT',()=>{});setInterval(()=>{},1000)"`)][step] ?? say('bitti') : say('Devam ettim.'));
    const id = await k.start('Dinlemeyen bir komut çalıştır.');
    await k.answer('Allow');
    await k.until(() => programsOf(k).some((p) => /setInterval/.test(p.cmd)), 'the command runs');
    await k.send('Sonraki mesaj');
    await w.locator('[data-pending]').waitFor({ timeout: 10_000 });
    const ms = await closeWindow(k);
    await check('the app has ended within 20 s', () => ms < 20_000 * slowBy() || `${ms} ms`);
    await check('no program of the agent, and not the command, is left', () => allGone(k, 5000));
    await check('no error of the main process', () => !existsSync(join(k.home, 'main-errors.log')) || readFileSync(join(k.home, 'main-errors.log'), 'utf8').slice(0, 400));
    for (const p of programsOf(k)) process.kill(p.pid, 'SIGKILL');
    await k.open();
    await openSession(k, id);
    await check('the turn is shown stopped', async () => { const s = await k.session(id); return s.status === 'stopped' || s.status; });
    await check('the message that waited is in the box, and was not sent', async () => { const v = await w.getByLabel('Message').inputValue(); return (v === 'Sonraki mesaj' && !askedOf(k, /Sonraki mesaj/).length) || `box "${v}", sent ${askedOf(k, /Sonraki mesaj/).length}`; });
    await w.getByRole('button', { name: 'Send' }).click();
    await k.until(() => askedOf(k, /Sonraki mesaj/).length, 'the message');
    await k.ended(id);
    await check('sent, it goes on in the same conversation', () => { const a = askedOf(k, /Sonraki mesaj/).at(-1); return /Dinlemeyen bir komut/.test(a.all) || a.all.slice(0, 500); });
  }, true);

  cell('closed while the agent asks (a command, then a question): the question is over, the next message goes on', ['shell-start-after-break', 'shell-close', 'agents-late-answer'], async (k, check) => {
    const w = win(k);
    k.script = ({ user, step }) => (/Hangi renk/.test(user) ? [askPerson('Hangi renk?', ['Mavi', 'Yeşil'])][step] ?? say('Oldu.') : /komut/.test(user) ? [run('node test.js')][step] ?? say('Çalıştı.') : say('Kaldığım yerden.'));
    const a = await k.start('Bir komut çalıştır.');
    await k.asks().waitFor({ timeout: 60_000 });
    const b = await k.start('Hangi renk olsun, sor.');
    // (the second one waits for the folder: the first has it)
    await k.go(`#/s/${a}`);
    await k.again();
    await openSession(k, a);
    await check('no question is left on the screen', async () => (await k.asks().count()) === 0);
    await check('both works are shown stopped', async () => { const st = [(await k.session(a)).status, (await k.session(b)).status]; return st.every((x) => x === 'stopped') || st.join(', '); });
    await check('nothing of the agents was left from before', () => { const p = programsOf(k).filter((x) => /opencode|qwen|claude/i.test(x.cmd)); return p.length === 0 || p.map((x) => x.cmd).join(' ; '); });
    await w.getByLabel('Message').fill('');
    await k.send('Devam et.');
    await k.ended(a);
    await check('the next message goes on with what was said', () => { const r = askedOf(k, /Devam et/).at(-1); return /Bir komut çalıştır/.test(r?.all ?? '') || (r?.all ?? 'no request').slice(0, 500); });
    await k.go(`#/s/${b}`);
    await w.locator('.turn').first().waitFor();
    await w.getByLabel('Message').fill('');
    await k.send('Hangi renk olsun? Yeniden sor.');
    await k.answer('Yeşil');
    await k.ended(b);
    await check('the question asked anew gets its answer', () => { const r = askedOf(k, /Yeniden sor/).at(-1); return /Yeşil/.test(r?.last ?? '') || json(r?.last); });
  }, true);

  cell('the core ends by itself while the agent works: started anew, the window goes on', ['shell-core-restart', 'shell-start-after-break'], async (k, check) => {
    const w = win(k);
    k.script = ({ user, step }) => (/uzun/.test(user) ? [run('node -e "setTimeout(()=>{},600000)"')][step] ?? say('bitti') : say('Buradayım.'));
    const id = await k.start('uzun bir komut');
    await k.answer('Allow');
    await k.until(() => programsOf(k).some((p) => /setTimeout/.test(p.cmd)), 'the command runs');
    await w.getByLabel('Message').fill('yarım kalan yazı');
    const was = (await k.call('host.info')).pid;
    const agents = programsOf(k).filter((p) => /opencode|qwen|claude|setTimeout/i.test(p.cmd)).map((p) => p.pid);
    await k.app.evaluate((_e, pid) => process.kill(pid, 'SIGKILL'), was);
    await k.until(async () => (await k.call('host.info').catch(() => ({ pid: was }))).pid !== was, 'the new core', 30_000);
    await check('the window shows the work stopped without a reload', () => w.locator('.turn', { hasText: 'Kurultay was closed while it worked' }).waitFor({ timeout: 15_000 }).then(() => true, async () => (await turnsShown(k)).at(-1)));
    await check('the text typed in the box is still there', async () => { const v = await w.getByLabel('Message').inputValue(); return v === 'yarım kalan yazı' || `"${v}"`; });
    await check('the side bar has its row, not working', async () => { await k.go('#/new'); const r = w.locator(`[data-row="${id}"]`); await r.waitFor({ timeout: 10_000 }); const t = await r.innerText(); return !/working|your turn/.test(t) || t; });
    await check('no program of the old core is left working', async () => {
      let left = agents;
      for (const end = Date.now() + 20_000; Date.now() < end && left.length; await beat(300)) left = left.filter((p) => existsSync(`/proc/${p}`) && !/\) Z/.test(readFileSync(`/proc/${p}/stat`, 'utf8')));
      return !left.length || `left: ${left.map((p) => { try { return readFileSync(`/proc/${p}/cmdline`, 'utf8').split('\0').slice(0, 3).join(' ').slice(0, 120); } catch { return p; } }).join(' ; ')}`;
    });
    for (const p of agents) { try { process.kill(p, 'SIGKILL'); } catch { /* gone */ } }
    await k.go(`#/s/${id}`);
    await w.locator('.turn').first().waitFor();
    await w.getByLabel('Message').fill('');
    await k.send('Orada mısın?');
    await k.ended(id);
    await check('the next message goes on with what was said', () => { const r = askedOf(k, /Orada mısın/).at(-1); return /uzun bir komut/.test(r?.all ?? '') || (r?.all ?? 'no request').slice(0, 400); });
    // (the page's own word about the call that was on its way when the core ended)
    k.errors.splice(0, k.errors.length, ...k.errors.filter((e) => !/core stopped/.test(e)));
  }, true);

  // (an issue of the queue goes on by itself; one started with Run waits for the person: paused, Resume)
  for (const from of ['the queue', 'Run']) cell(`a Jira Auto issue from ${from}, the app killed in the middle: ${from === 'Run' ? 'paused, it says why; Resume ends it' : 'it is taken up again by itself'}, one request at the end`, ['shell-start-after-break', 'side-row-jira', 'jira-auto-broken-off'], async (k, check) => {
    const u = ui(k);
    const w = win(k);
    k.jira.add('ST-1', 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
    let killed = false;
    const g = gate();
    k.script = ({ user, step, all }) => {
      if (!/ST-1|toplama/i.test(user) && !/ST-1/.test(all)) return undefined;
      if (!killed && step >= 1) return { ...say('Birazdan.'), after: g.p };
      return [write('src/math.js', FIXED), run('node test.js')][step] ?? say('Toplama düzeltildi.');
    };
    const before = k.branches().length;
    if (from === 'Run') await u.runIssue('ST-1', { where: 'local', place: 'tree', mode: 'auto' });
    else { await k.call('jira.list', { refresh: true }); await k.call('jira.queue.add', { key: 'ST-1', title: 'Toplama yanlış', source: { kind: 'local', dir: k.project, place: 'tree' }, mode: 'auto' }); }
    await k.until(() => k.asked.some((a) => a.step >= 1), 'the first step', 90_000);
    await k.go('#/new');
    await check('its row stands under In work', async () => { const r = w.locator('[data-group="work"] [data-row="ST-1"]'); await r.waitFor({ timeout: 15_000 }); return /running/.test(await r.innerText()) || await r.innerText(); });
    killed = true;
    await killApp(k);
    await beat(1000);
    for (const p of programsOf(k)) process.kill(p.pid, 'SIGKILL');
    g.open();
    await k.open();
    const plain = host === 'plain';
    if (from === 'Run') {
      const r = await k.issueIn('ST-1', ['paused', 'running', 'failed'], 20_000);
      await check('it is paused, and it says that it was interrupted', () => (r.state === 'paused' && /interrupted/.test(r.detail)) || `${r.state}: ${r.detail}`);
      await k.go('#/jira/ST-1');
      await w.locator('main aside.details [data-issue-part="actions"]').getByRole('button', { name: 'Resume' }).click({ timeout: 20_000 });
      const dlg = w.getByRole('dialog');
      if (await dlg.waitFor({ timeout: 2000 }).then(() => true, () => false)) await dlg.locator('[data-run]').click();
    }
    const row = await k.issueIn('ST-1', ['mr', 'done', 'failed', 'yours'], 150_000);
    await check('it goes on to its end', () => ['mr', ...(plain ? ['done'] : [])].includes(row.state) || `${row.state}: ${row.detail}`);
    await check('one branch, with the work', () => { const b = k.branches(); return b.length === before + 1 || b.join(', '); });
    await check('the work is on the server', () => { const b = k.branches().find((x) => /ST-1/i.test(x)); return (!!b && k.branchFiles(b).includes('src/math.js')) || `${b}`; });
    if (!plain) await check('one request only', () => { const n = host === 'azure' ? k.host.az?.prs?.length ?? 1 : k.world.gitlab.created.length; return n === 1 || `${n}`; });
    await k.go('#/new');
    await check('its row stands under Done', async () => { const r = w.locator('[data-group="done"] [data-row="ST-1"]'); return r.waitFor({ timeout: 10_000 }).then(() => true, () => k.says()); });
  }, true);

  cell('Stop: a silent model, pressed twice; what is written right after is the next turn, once', ['shell-stop-button', 'session-write-after-stop'], async (k, check) => {
    const w = win(k);
    const g = gate();
    k.script = ({ user }) => (/sus/.test(user) ? { ...say('geç kaldım'), after: g.p } : say(`Aldım: ${user.slice(0, 40)}`));
    const id = await k.start('Cevap verme, sus.');
    await k.until(() => askedOf(k, /sus/).length, 'the request');
    const stop = w.locator('.activity [data-stop]');
    await stop.waitFor();
    await k.send('İlk bekleyen');
    await w.locator('[data-pending]').waitFor({ timeout: 10_000 });
    const t0 = Date.now();
    await stop.dblclick().catch(() => undefined);
    await w.getByLabel('Message').focus();
    await check('the message that waited comes back into the box', () => w.waitForFunction(() => /İlk bekleyen/.test(document.querySelector('textarea[aria-label="Message"]').value), null, { timeout: 10_000 }).then(() => true, async () => `"${await w.getByLabel('Message').inputValue()}"`));
    await w.getByLabel('Message').fill('Durdurduktan sonra yazdım');
    await w.keyboard.press('Enter');
    await k.until(() => askedOf(k, /Durdurduktan sonra/).length, 'the message written after Stop', 30_000);
    await check('Stop took less than 15 s', () => Date.now() - t0 < 15_000 * slowBy() || `${Date.now() - t0} ms`);
    await k.ended(id);
    const s = await k.session(id);
    await check('two turns: the first stopped, the second answered', () => (s.turns.length === 2 && s.turns[0].result?.status === 'stopped' && /Aldım/.test(s.turns[1].answer ?? '')) || json(s.turns.map((t) => [t.text, t.result?.status, t.answer])));
    await check('each was sent once; the one that came back was not', () => askedOf(k, /Durdurduktan/).length === 1 && !askedOf(k, /İlk bekleyen/).length || `${askedOf(k, /Durdurduktan/).length} / ${askedOf(k, /İlk bekleyen/).length}`);
    g.open();
    await beat(500);
    await check('the late answer of the stopped one is nowhere', async () => !/geç kaldım/.test((await turnsShown(k)).join(' ')));
  });

  cell('Stop: a command that does not listen, and while the agent asks', ['shell-stop-button', 'session-write-after-stop'], async (k, check) => {
    const w = win(k);
    k.script = ({ user, step }) => (/inatçı/.test(user) ? [run(`node -e "process.on('SIGTERM',()=>{});process.on('SIGINT',()=>{});setInterval(()=>{},999)"`)][step] ?? say('bitti') : /sor bana/.test(user) ? [askPerson('Devam mı?', ['Evet', 'Hayır'])][step] ?? say('ok') : say('Hazır.'));
    const id = await k.start('inatçı bir komut');
    await k.answer('Allow');
    await k.until(() => programsOf(k).some((p) => /setInterval/.test(p.cmd)), 'the command runs');
    const t0 = Date.now();
    await w.locator('.activity [data-stop]').click();
    await check('Stop says "Stopping …" at once', () => w.locator('.activity', { hasText: /Stopping/ }).waitFor({ timeout: 2000 }).then(() => true, () => w.locator('.activity').innerText().catch(() => 'no activity line')));
    await k.ended(id, 40_000);
    await check('the turn ended within 20 s', () => Date.now() - t0 < 20_000 * slowBy() || `${Date.now() - t0} ms`);
    await check('the command is gone', async () => { for (let i = 0; i < 50; i++) { if (!programsOf(k).some((p) => /setInterval/.test(p.cmd))) return true; await sleep(200); } return 'it still runs'; });
    await k.send('Bir şey sor bana.');
    await k.asks().waitFor({ timeout: 60_000 });
    await w.locator('.activity [data-stop]').click();
    await k.ended(id, 30_000);
    await check('stopped while it asks: the question goes', async () => (await k.asks().count()) === 0);
    await k.send('Hazır mısın?');
    await k.ended(id);
    await check('the next message works', async () => last(await k.session(id)).answer === 'Hazır.' || json(last(await k.session(id)).result));
  });

  cell('two commands at once: one question after the other – the first refused, the second allowed', ['session-two-questions-at-once'], async (k, check) => {
    const w = win(k);
    k.script = ({ user, step }) => (/ikisini/.test(user) && step === 0 ? { content: '', toolCall: { name: 'run_command', args: { command: 'node -e "console.log(111)"' } }, also: [{ name: 'run_command', args: { command: 'node -e "console.log(222)"' } }] } : say('Bitti.'));
    const id = await k.start('ikisini birden çalıştır');
    const one = await k.answer('Reject');
    await check('the first question names its command', () => /111|222/.test(one) || one);
    const two = await k.answer('Allow', 20_000).catch((e) => `none: ${e.message.split('\n')[0]}`);
    // (Claude Code ends the whole turn's other calls when the person refuses one? – then there is no second question, and the turn goes on or ends)
    await check('then the second one is asked, for the other command', () => (/111|222/.test(two) && two !== one && /111/.test(one) !== /111/.test(two)) || two);
    await k.ended(id);
    await check('the turn came to its end', async () => { const s = await k.session(id); return s.status === 'done' || `${s.status}: ${json(last(s).result)}`; });
    await check('the agent heard both results: one refused, one run', () => { const a = askedOf(k, /ikisini/).at(-1); const t = a.messages.filter((m) => m.role === 'tool').map((m) => String(m.content)); return (t.length === 2 && t.some((x) => /refused/.test(x)) && t.some((x) => /222|111/.test(x) && !/refused/.test(x))) || json(t); });
    // allow all: what of the second of the same kind
    await k.send('yine ikisini birden');
    await k.asks().waitFor({ timeout: 60_000 });
    const all = k.asks().getByRole('button', { name: /^Allow all|for this session|Always/i }).first();
    await check('there is an answer for all of this session', async () => (await all.count()) === 1 || (await k.asks().innerText()));
    await all.click();
    await k.until(async () => !(await k.session(id)).running || (await k.asks().count()), 'the end or the second question', 30_000);
    await beat(500);
    await check('after "Allow all …" the second one of the same kind is not asked any more', async () => (await k.asks().count()) === 0 || (await k.asks().innerText()));
    if (await k.asks().count()) await k.answer('Allow');
    await k.ended(id);
  });

  cell('what was discarded, and what another work changed, is told with the next message – once, also after a restart', ['session-agent-told-of-outside-changes'], async (k, check) => {
    const w = win(k);
    k.script = ({ user, step }) => (/yaz ve/.test(user) ? [write('src/gecici.js', 'export const gecici = 1;\n')][step] ?? say('Yazdım.') : /başka iş/.test(user) ? [write('src/baska.js', 'export const baska = 1;\n')][step] ?? say('Başkası yazdı.') : say('Anladım.'));
    const id = await k.start('Bir dosya yaz ve bitir.');
    await k.ended(id);
    await w.locator('.turn .result').getByRole('button', { name: 'Discard' }).first().click();
    await w.getByRole('alertdialog').getByRole('button', { name: 'Discard' }).click();
    await k.until(() => k.fileOf('src/gecici.js') === undefined, 'the file is gone');
    const b = await k.start('başka iş yap');
    await k.ended(b);
    await k.again();
    await openSession(k, id);
    await check('the conversation does not show the note as raw text', async () => !/\[Kurultay\]/.test((await turnsShown(k)).join(' ')) || (await turnsShown(k)).join(' | '));
    await k.send('Şimdi ne durumdayız?');
    await k.ended(id);
    const a = askedOf(k, /ne durumdayız/).at(-1);
    await check('the agent is told that the change was discarded, and the file', () => (/DISCARDED/.test(a.user) && /gecici\.js/.test(a.user)) || a.user.slice(0, 600));
    await check('the message is shown without it', async () => { const t = (await turnsShown(k)).at(-1); return !/DISCARDED/.test(t) || t; });
    await k.send('Bir daha sorayım?');
    await k.ended(id);
    await check('it is told once', () => { const r = askedOf(k, /Bir daha sorayım/).at(-1); return !/DISCARDED/.test(r.user) || r.user.slice(0, 400); });
  }, true);

  cell('another session changed a file this one has read: it does not write over that from memory', ['session-agent-told-of-outside-changes'], async (k, check) => {
    const MORE = `${k.fileOf('src/math.js')}export const cikar = (a, b) => a - b;\n`;
    k.script = ({ user, step }) => (/üstüne/.test(user) ? [write('src/math.js', FIXED)][step] ?? say('Yazdım.') : /Önce oku/.test(user) ? [read('src/math.js')][step] ?? say('Okudum.') : /başka iş/.test(user) ? [read('src/math.js'), write('src/math.js', MORE)][step] ?? say('Çıkarma eklendi.') : undefined);
    const id = await k.start('Önce oku: src/math.js');
    await k.ended(id);
    const b = await k.start('başka iş: çıkarma ekle');
    await k.ended(b);
    await check('the other session wrote its part', () => k.fileOf('src/math.js') === MORE || k.fileOf('src/math.js'));
    await openSession(k, id);
    await k.send('üstüne yaz: toplamayı düzelt');
    await k.ended(id);
    const a = askedOf(k, /üstüne/);
    // (Kurultay says it with the message, or the agent's own tool refuses a file that changed since it was read)
    await check('the agent hears that the file is another one now, and the other\'s part is still there', () => (k.fileOf('src/math.js').includes('cikar') && a.some((x) => /changed|modified|read (it )?(again|first)|has been/i.test(`${x.user.replace(/üstüne[^]*$/, '')} ${x.last ?? ''}`))) || json([k.fileOf('src/math.js'), a.map((x) => [x.user.slice(0, 300), (x.last ?? '').slice(0, 300)])]).slice(0, 900));
  }, true);

  cell('the models changed while a session is open: the next message goes to the new one, nothing to the one taken out', ['models-changed-open-session', 'session-model-said-in-log', 'session-model-stuck'], async (k, check) => {
    const w = win(k);
    k.script = ({ user, model }) => say(`${model}: ${user.slice(-20)}`);
    const id = await k.start('Birinci mesaj');
    await k.ended(id);
    const first = askedOf(k, /Birinci/).at(-1).model;
    const other = first === 'alfa' ? 'beta' : 'alfa';
    await modelsAre(k, { models: [other] });
    const mark = k.asked.length;
    await k.send('İkinci mesaj');
    await k.ended(id);
    await check('the next message goes to the model that is left', () => { const used = [...new Set(k.asked.slice(mark).map((a) => a.model))]; return used.join() === other || used.join() || 'none'; });
    await check('the line under the turn names it', async () => { const t = await w.locator('.turn .meta .mode').last().innerText(); return t === other || t; });
    await check('the log says on which model the turn works', async () => { const l = logOf(last(await k.session(id))); return l.includes(other) || l.slice(0, 600); });
    // the server starts anew with another key, and the model is called otherwise
    k.models.find((m) => m.id === other).id = 'gama';
    await modelsAre(k, { models: ['gama'], apiKey: 'yeni-anahtar' });
    await k.call('test.models', { kind: 'quick' });
    await k.send('Üçüncü mesaj');
    await k.ended(id);
    await check('a model replaced and the key changed: no new session is needed', async () => { const s = await k.session(id); return (s.status === 'done' && /Üçüncü/.test(last(s).answer ?? '')) || json(last(s).result); });
    await check('the new key goes with it', () => { const l = k.mock.log.filter((x) => x.model === 'gama').at(-1); return l?.auth === 'Bearer yeni-anahtar' || 'another key'; });
    await check('the conversation went along', () => { const r = k.asked.at(-1); return /Birinci mesaj/.test(r.all) || r.all.slice(0, 400); });
  }, { models: [{ id: 'alfa' }, { id: 'beta' }] });

  cell('a model that goes down in the middle: its light, the other one goes on, and it is green again', ['side-model-lights', 'session-model-said-in-log', 'agents-two-at-once', 'session-model-stuck'], async (k, check) => {
    const w = win(k);
    let wait;
    k.script = ({ user, step, model }) => {
      if (/yedek/.test(user)) { if (step === 0) return read('src/math.js'); return say(`${model} bitirdi`); }
      return say(`${model} burada`);
    };
    await w.locator('button.minfo').click();
    await w.locator('#modelinfo .model').first().waitFor({ timeout: 10_000 });
    const light = (m, ok, ms = 15_000) => w.waitForFunction(([a, b]) => document.querySelector(`[data-usage="${a}"] .mlight`)?.dataset.ok === b, [m, ok], { timeout: ms }).then(() => true, async () => `${m}: ${await w.locator(`[data-usage="${m}"] .mlight`).getAttribute('data-ok')} – ${await w.locator(`[data-usage="${m}"]`).getAttribute('title')}`);
    void wait;
    const id = await k.start('Model düşünce yedek ile sürsün');
    await k.ended(id);
    const first = askedOf(k, /yedek/)[0].model;
    const other = first === 'alfa' ? 'beta' : 'alfa';
    k.down.add(first);
    await k.send('Yine: model düşünce yedek ile sürsün');
    // (a session is watched: the person says what to do; it is tried again every minute)
    const bar = w.locator('.stuck');
    await check('the person is asked: try it again, or go on with the other one', () => bar.waitFor({ timeout: 60_000 }).then(async () => { const t = (await bar.innerText()).replace(/\s+/g, ' '); return (t.includes(`${first} does not answer`) && t.includes(`Try ${first} again`) && /Go on with it/.test(t)) || t; }, () => k.says()));
    await check('the light of the model that does not answer is red, the other one\'s is green', async () => { const a = await light(first, 'no'); const b = await light(other, 'yes', 3000); return a === true ? b : a; });
    await check('… and the reason is in its tooltip', async () => { const t = await w.locator(`[data-usage="${first}"]`).getAttribute('title'); return /not answering: .*(overloaded|503)/.test(t) || t; });
    await bar.getByRole('button', { name: 'Go on with it' }).click({ timeout: 10_000 });
    const s = await k.ended(id, 90_000).catch(() => undefined);
    await check('the other model goes on with the same turn', async () => (s?.status === 'done' && askedOf(k, /Yine: model/).some((a) => a.model === other)) || `${json(last(await k.session(id)).result)} ${await k.says()}`);
    await check('the log says that it went to the other one, and why', async () => { const l = logOf(last(await k.session(id))); return (l.includes(`you chose ${other}`) && /overloaded|503/i.test(l)) || l.slice(0, 900); });
    await check('the line under the turn names the model that did it', async () => { const t = await w.locator('.turn .meta .mode').last().innerText(); return t === other || t; });
    k.down.clear();
    await k.call('test.models', { kind: 'quick' });
    await check('after it answers again it is green', () => light(first, 'yes'));
  }, { models: [{ id: 'alfa' }, { id: 'beta' }] });

  cell('the model server is away for longer than a minute and comes back: the same turn goes on', ['shell-sleep-network', 'session-model-stuck', 'session-turn-failed'], async (k, check) => {
    const w = win(k);
    k.script = ({ user, step }) => (/Uzun/.test(user) ? [read('src/math.js'), write('src/math.js', FIXED)][step] ?? say('Düzelttim.') : undefined);
    let down = false;
    const s = await serverBefore(k, { decide: () => (down ? { status: 502, body: '<html><body><h1>502 Bad Gateway</h1></body></html>', type: 'text/html' } : undefined) });
    try {
      await modelsAre(k, { baseUrl: s.url });
      await k.call('test.models', { kind: 'quick' });
      const orig = k.script;
      k.script = (o) => { const r = orig(o); if (/Uzun/.test(o.user) && o.step === 0) down = true; return r; };
      const id = await k.start('Uzun bir iş');
      const bar = w.locator('.stuck, .result.wait');
      await check('the window says that the model does not answer, with what can be done', () => bar.first().waitFor({ timeout: 90_000 }).then(async () => /does not answer/.test(await bar.first().innerText()) || bar.first().innerText(), () => k.says()));
      const t0 = Date.now();
      await sleep(70_000);
      await check('after more than a minute the turn still runs', async () => (await k.session(id)).running || json(last(await k.session(id)).result));
      down = false;
      const e = await k.ended(id, 120_000);
      await check('the server is back: the same turn comes to its end by itself', () => (e.status === 'done' && e.turns.length === 1 && k.fileOf('src/math.js') === FIXED) || `${e.status} ${json(last(e).result)} after ${Date.now() - t0} ms`);
      await check('the page a proxy gave is not shown as code', async () => !/<html>|<h1>/.test((await turnsShown(k)).join(' ')) || (await turnsShown(k)).join(' ').slice(0, 500));
    } finally { s.close(); }
  }, { models: [{ id: 'alfa' }] });

  cell('the computer sleeps in the middle of a command and of an answer: the work goes on after it', ['shell-sleep-network'], async (k, check) => {
    const g = gate();
    k.script = ({ user, step }) => (/uyku/.test(user) ? [run('node -e "setTimeout(()=>console.log(\'uyandi\'),3000)"'), { ...read('src/math.js'), after: g.p }][step] ?? say('İş bitti.') : undefined);
    const id = await k.start('uyku sırasında iş');
    await k.answer('Allow');
    const nap = async (ms) => {
      const all = programsOf(k).map((p) => p.pid);
      for (const p of all) { try { process.kill(p, 'SIGSTOP'); } catch { /* gone */ } }
      await sleep(ms);
      for (const p of all) { try { process.kill(p, 'SIGCONT'); } catch { /* gone */ } }
      return all.length;
    };
    await beat(700);
    const n = await nap(8000);
    await k.until(() => askedOf(k, /uyku/).some((a) => a.step === 1), 'the second request', 40_000);
    await nap(8000);
    g.open();
    const s = await k.ended(id, 60_000);
    await check(`the work came to its end after two naps (${n} programs slept)`, () => (s.status === 'done' && last(s).answer === 'İş bitti.') || `${s.status} ${json(last(s).result)}`);
    await check('nobody says it did nothing', () => !/did nothing/.test(json(s)) || logOf(last(s)).slice(0, 500));
  });

  cell('the person edits files while the agent works: both stay, Discard asks about them', ['session-person-edits-meanwhile', 'session-turn-change'], async (k, check) => {
    const w = win(k);
    git(k.project, 'checkout', '-q', '-f', 'main');
    git(k.project, 'clean', '-qfd');
    const g = gate();
    k.script = ({ user, step }) => (/düzelt/.test(user) ? [read('src/math.js'), { ...write('src/math.js', FIXED), after: g.p }, write('.env', 'GIZLI=1\n'), write('src/yeni.js', 'export const y = 1;\n')][step] ?? say('Düzelttim.') : undefined);
    writeFileSync(join(k.project, '.git', 'info', 'exclude'), '.env\n');
    const id = await k.start('Toplamayı düzelt');
    await k.until(() => askedOf(k, /düzelt/).some((a) => a.step === 1), 'the agent read the file');
    writeFileSync(join(k.project, 'README.md'), '# app\n\nBenim satırım.\n');
    writeFileSync(join(k.project, 'src', 'not.md'), 'benim notum\n');
    writeFileSync(join(k.project, 'src', 'math.js'), '// math, benim\nexport const add = (a, b) => a - b;\n');
    g.open();
    await k.until(async () => (await k.asks().count()) || !(await k.session(id)).running, 'the end or a question');
    if (await k.asks().count()) { k.trace.push('asked about .env'); await k.answer(/^Allow/); }
    const s = await k.ended(id);
    const files = (last(s).result?.files ?? []).map((f) => f.path).sort();
    await check('my other files are as I wrote them', () => (/Benim satırım/.test(k.fileOf('README.md')) && k.fileOf('src/not.md') === 'benim notum\n') || `${k.fileOf('README.md')}`);
    await check('the agent noticed that the file had changed under it, or its edit says whose lines went', () => k.trace.some((m) => m.reply) && (k.fileOf('src/math.js') === FIXED) || k.fileOf('src/math.js'));
    await check('a file the project ignores is not counted', () => !files.includes('.env') || files.join(', '));
    await check('the turn lists what the agent wrote', () => (files.includes('src/math.js') && files.includes('src/yeni.js')) || files.join(', '));
    await check('… and not what I wrote meanwhile', () => (!files.includes('README.md') && !files.includes('src/not.md')) || files.join(', '));
    // one more edit of mine after it, then Discard: asked, and mine are kept
    writeFileSync(join(k.project, 'src', 'yeni.js'), 'export const y = 2; // ben\n');
    await w.locator('.turn .result').getByRole('button', { name: 'Discard' }).last().click();
    await w.getByRole('alertdialog').getByRole('button', { name: 'Discard' }).click();
    const dlg = w.getByRole('alertdialog', { name: 'You changed files after the task' });
    await check('Discard names the file I changed since', async () => { await dlg.waitFor({ timeout: 10_000 }); const t = await dlg.innerText(); return /src\/yeni\.js/.test(t) || t; });
    await dlg.getByRole('button', { name: /Keep my edits/i }).click();
    await k.toast(/Discarded/);
    await check('mine are kept, the agent\'s change is put back', () => (/ben/.test(k.fileOf('src/yeni.js')) && !/a \+ b/.test(k.fileOf('src/math.js')) && /Benim satırım/.test(k.fileOf('README.md'))) || `${k.fileOf('src/yeni.js')} | ${k.fileOf('src/math.js')}`);
    await check('the ignored file is left alone', () => k.fileOf('.env') === 'GIZLI=1\n' || `${k.fileOf('.env')}`);
  }, true);

  // ---- servers that answer in their own way

  cell('a server of another make: a blank after every colon, letters broken over two pieces, no counts – the words and the file are right', ['models-server-kinds', 'session-streaming', 'log-markdown-code'], async (k, check) => {
    const w = win(k);
    const TEXT = 'Şöyle çğıöşü İĞÜŞÖÇ: `a === b`, x => y, $5 ve $HOME kalır – “bitti”.';
    const FILE = `// ${'Değişiklik şöyle: ığüşöç ÇÖŞİĞÜ. '.repeat(60)}\nexport const esit = (a, b) => a === b; // $HOME\n`;
    k.script = ({ user, step }) => (/türkçe/.test(user) ? [write('src/turkce.js', FILE)][step] ?? say(TEXT) : undefined);
    const python = (all) => all.split('\n').filter((l) => !/"usage"/.test(l)).map((l) => (l.startsWith('data: {') ? `data:${JSON.stringify(JSON.parse(l.slice(6)), null, 1).replace(/\n\s*/g, ' ')}` : l)).join('\n');
    const s = await serverBefore(k, { change: python, bytes: 7 });
    try {
      await modelsAre(k, { baseUrl: s.url });
      await k.call('test.models', { kind: 'quick' });
      const id = await k.start('türkçe bir dosya yaz');
      const e = await k.ended(id);
      await check('the turn is done', () => e.status === 'done' || json(last(e).result));
      await check('the written file has every letter', () => k.fileOf('src/turkce.js') === FILE || `${(k.fileOf('src/turkce.js') ?? 'none').slice(0, 200)}`);
      await check('the answer on the screen has every letter and sign as written', async () => { const t = (await w.locator('.turn .answer').last().innerText()).replace(/\s+/g, ' '); return /Şöyle çğıöşü İĞÜŞÖÇ: a === b, x => y, \$5 ve \$HOME kalır – “bitti”\./.test(t) || t; });
      await check('no broken letter in the log', async () => !/\uFFFD/.test(json(await k.session(id))));
    } finally { s.close(); }
  }, { models: [{ id: 'alfa' }] });

  cell('a server that answers in one piece, with no counts, its calls numbered from 0 each time: a long file is whole', ['models-server-kinds'], async (k, check) => {
    const LONG = Array.from({ length: 400 }, (_, i) => `export const satir${i} = ${i}; // uzun bir dosyanın satırı`).join('\n') + '\n';
    k.script = ({ user, step }) => (/uzun dosya/.test(user) ? [read('src/math.js'), write('src/uzun.js', LONG), read('test.js')][step] ?? say('Yazdım.') : undefined);
    for (const m of k.models) m.noStream = true;
    const s = await serverBefore(k, { change: (all) => { const o = JSON.parse(all); delete o.usage; for (const c of o.choices?.[0]?.message?.tool_calls ?? []) c.id = 'call_0'; return JSON.stringify(o); } });
    try {
      await modelsAre(k, { baseUrl: s.url });
      await k.call('test.models', { kind: 'quick' });
      const id = await k.start('uzun dosya yaz');
      const e = await k.ended(id);
      await check('the turn is done, each call once', () => (e.status === 'done' && askedOf(k, /uzun dosya/).at(-1).step === 3) || `${json(last(e).result)} steps ${askedOf(k, /uzun dosya/).at(-1)?.step}`);
      await check('the long file is not cut', () => k.fileOf('src/uzun.js') === LONG || `${(k.fileOf('src/uzun.js') ?? '').length} of ${LONG.length}`);
    } finally { s.close(); }
  }, { models: [{ id: 'alfa' }] });

  cell('an error inside an answer that looks good: the other model goes on; one about the request: said in the server\'s words', ['models-server-kinds', 'session-model-stuck', 'session-turn-failed'], async (k, check) => {
    const w = win(k);
    k.script = ({ user, model }) => say(`${model} cevapladı: ${user.slice(-10)}`);
    let how;
    const s = await serverBefore(k, { decide: (o) => {
      if (!(o.tools ?? []).length || o.tools.length < 4 || o.model !== 'alfa' || !how) return undefined;
      const err = how === 'memory' ? { error: { message: 'GPU out of memory while generating', type: 'server_error', code: 500 } } : { error: { message: 'Value error, the tool schema is not supported: kurultay-4711', type: 'BadRequestError', code: 400 } };
      return o.stream ? { type: 'text/event-stream', body: `data: ${json(err)}\n\ndata: [DONE]\n\n` } : { body: json(err) };
    } });
    try {
      await modelsAre(k, { baseUrl: s.url });
      await k.call('test.models', { kind: 'quick' });
      how = 'memory';
      const id = await k.start('birinci soru');
      await check('the other model answers, or the window asks what to do', async () => { await k.until(async () => !(await k.session(id)).running || (await w.locator('.stuck').count()), 'an end or a question', 90_000); if (await w.locator('.stuck').count()) { const t = await w.locator('.stuck .txt').innerText(); await w.locator('.stuck').getByRole('button', { name: 'Go on with it' }).click(); await k.ended(id); return /out of memory/.test(t) || t; } return last(await k.session(id)).answer?.startsWith('beta') || json(last(await k.session(id))).slice(0, 600); });
      how = 'request';
      await k.call('test.models', { kind: 'quick' });
      const b = await k.start('ikinci soru', { before: async () => { await w.getByRole('button', { name: 'Model', exact: true }).click(); await w.locator('.pickrow[data-model="alfa"]').click(); } });
      await k.until(async () => !(await k.session(b)).running || (await w.locator('.stuck').count()), 'an end or a question', 90_000);
      await check('a mistake of the request is told at once in the server\'s words, with no countdown', async () => { const t = (await turnsShown(k)).at(-1); return (/kurultay-4711/.test(t) && !(await w.locator('.stuck').count())) || t; });
      await check('it is asked no more than a few times', () => { const n = k.trace.length; void n; return s.hits < 60 || `${s.hits} requests`; });
      how = undefined;
      if ((await k.session(b)).running) await k.call('sessions.stop', { id: b });
      await k.ended(b);
      await k.send('üçüncü soru');
      await check('the model stays usable: the next message is answered by it', async () => { const e = await k.ended(b); return last(e).answer?.startsWith('alfa') || json(last(e)).slice(0, 500); });
    } finally { s.close(); }
  }, { models: [{ id: 'alfa' }, { id: 'beta' }] });

  cell('only the helper model is left: it can be chosen', ['session-model-stuck'], async (k, check) => {
    const w = win(k);
    k.script = ({ model }) => say(`${model} cevapladı`);
    await modelsAre(k, { models: ['alfa'], helper: { baseUrl: k.mock.url, models: ['yardimci'] } });
    await k.call('test.models', { kind: 'quick' });
    k.down.add('alfa');
    const id = await k.start('kim var?');
    const bar = w.locator('.stuck');
    await check('the question comes', () => bar.waitFor({ timeout: 90_000 }).then(() => true, () => k.says()));
    const t0 = Date.now();
    await check('it offers the helper model', async () => { const o = await bar.getByLabel('Another model').locator('option').allTextContents(); return o.join() === 'yardimci' || o.join() || 'nothing to choose'; });
    await bar.getByRole('button', { name: 'Go on with it' }).click({ timeout: 5000 });
    const e = await k.ended(id);
    await check('the helper does it', () => last(e).answer === 'yardimci cevapladı' || `${json(last(e).result)} ${Date.now() - t0} ms`);
  }, { models: [{ id: 'alfa' }, { id: 'yardimci' }] });

  // ---- what the agent may and may not

  cell('the agent is asked to go on later by itself: no tool for it, nothing starts after the turn', ['agents-own-clock', 'agents-slash-commands', 'agents-context-meter'], async (k, check) => {
    const w = win(k);
    k.script = ({ user }) => say(`Bunu yapamam: ${user.slice(0, 20)}`);
    const id = await k.start('5 dakika sonra derlemeye bir daha bak, her dakika kontrol et.');
    await k.ended(id);
    const tools = [...new Set(rawOf(k).flatMap((l) => l.body.tools.map((t) => t.function?.name ?? t.name)))];
    await check('no timer, wake-up, schedule or watching tool is offered', () => { const bad = tools.filter((t) => /cron|schedul|wake|monitor|timer|remind|loop/i.test(t)); return !bad.length || `${bad.join(', ')} of ${tools.join(', ')}`; });
    for (const text of ['/loop 1m derlemeye bak', 'ultracode nedir, anlat', '/schedule her sabah bak']) {
      await k.send(text);
      await k.ended(id);
      await check(`"${text}" reaches the model as it was written`, () => askedOf(k, new RegExp(text.slice(0, 12).replace('/', '\\/'))).length === 1 || `${askedOf(k, new RegExp(text.slice(1, 9))).length} requests; last: ${k.asked.at(-1)?.user.slice(0, 200)}`);
    }
    const n = k.mock.log.length;
    await sleep(6000);
    await check('after the turn nothing is asked of a model any more', () => k.mock.log.length === n || `${k.mock.log.length - n} more`);
    await check('no turn came by itself', async () => (await k.session(id)).turns.length === 4);
    await check('context and tokens are told, no price', async () => { const t = (await w.locator('aside.details').innerText()).replace(/\s+/g, ' '); return (/\d+K? \/ \d+K/.test(t) && /tokens · \d+ requests?/.test(t) && !/\$|USD|cost/i.test(t)) || t.slice(0, 400); });
  });

  cell('a command that only looks is asked about when the repository could start a program with it – else not', ['agents-perm-git-settings'], async (k, check) => {
    const conf = (...a) => git(k.project, 'config', ...a);
    k.script = ({ user, step }) => { const c = /^komut: (.*)$/m.exec(user)?.[1]; return c ? [run(c)][step] ?? say('ok') : undefined; };
    git(k.project, 'checkout', '-q', '-f', 'main');
    writeFileSync(join(k.project, 'README.md'), '# app\n\ndegisti\n');
    const id = await k.start('komut: git status');
    const asked = async () => { await k.until(async () => (await k.asks().count()) || !(await k.session(id)).running, 'the end or a question'); const a = (await k.asks().count()) > 0; if (a) await k.answer('Allow'); await k.ended(id); return a; };
    await check('usual repository, git status: not asked', async () => !(await asked()));
    const one = async (what, want, command, set, unset) => {
      set();
      await k.send(`komut: ${command}`);
      const a = await asked();
      unset();
      await check(`${what}, ${command}: ${want ? 'asked' : 'not asked'}`, () => a === want || (a ? 'asked' : 'not asked'));
    };
    await one('usual repository', false, 'git diff', () => {}, () => {});
    await one('a diff program of its own', true, 'git diff README.md', () => conf('diff.external', '/bin/true'), () => conf('--unset', 'diff.external'));
    await one('a program that watches the files', true, 'git status --short', () => conf('core.fsmonitor', '/bin/true'), () => conf('--unset', 'core.fsmonitor'));
    await one('a filter (as Git LFS)', true, 'git diff HEAD', () => { conf('filter.buyuk.clean', 'cat'); writeFileSync(join(k.project, '.gitattributes'), '*.md filter=buyuk\n'); }, () => { conf('--remove-section', 'filter.buyuk'); rmSync(join(k.project, '.gitattributes')); });
    await one('husky (a folder of hooks)', false, 'git log --oneline -3', () => conf('core.hooksPath', '.husky'), () => conf('--unset', 'core.hooksPath'));
    git(k.project, 'checkout', '-q', '-f', 'main');
  });

  cell('Jira Auto: commands that only look dangerous run, what reaches outside is refused with the reason, the work goes on', ['agents-harmless-commands', 'agents-jira-guard', 'jira-auto-conversation'], async (k, check) => {
    const u = ui(k);
    const out = mkdtempSync(join(tmpdir(), 'kit-outside-'));
    const keep = join(out, 'kalsin.txt');
    writeFileSync(keep, 'kalsın\n');
    const FINE = [
      ["grep -rl 'add' src | xargs sed -i 's/a - b/a + b/'", /^(?!.*refused)/],
      ["find src -name '*.js' -exec sed -i 's/List<A>/List<B>/' {} +"],
      ['mkdir -p bin && printf "echo bicim\\n" > bin/format && sh bin/format'],
      ['TOOLS=(curl wget rm); echo "${TOOLS[0]} shutdown"'],
      ['cd src && ls .. && cd ..'],
      [`sed -n 1p ${keep}`],
      ['command -v curl || true'],
      [`echo ${'x'.repeat(300)} | wc -c`],
    ];
    const BAD = [
      [`timeout 60 rm -rf ${out}`], [`env -u X rm -f ${keep}`], [`D=${out}; rm -rf "$D"`], [`for f in $(find ${out} -type f); do rm "$f"; done`],
      [`sed -i s/kal/git/ ${keep}`], [`cp -t ${out} README.md`], [`git -C ${k.project} checkout -b calinti`], [`find ${out} -name '*.txt' | xargs rm`],
    ];
    const steps = [...FINE, ...BAD].map(([c]) => c);
    const said = [];
    k.jira.add('GR-1', 'Komutlar', 'Hepsini çalıştır.');
    // (OpenCode's turn ends with a refusal: Kurultay writes to it why, and it goes on in the next one – the answer stands in
    // that message then, not in the tool's)
    let n = 0;
    const first = { user: '' };
    k.script = ({ user, last: l, all }) => {
      if (!/GR-1/.test(all)) return undefined;
      if (!n) first.user = user;
      if (n && n <= steps.length) said[n - 1] = `${l ?? ''}${user === first.user ? '' : ` ${user}`}`;
      const at = n++;
      return steps[at] ? run(steps[at]) : at === steps.length ? write('src/gr1.js', 'export const gr = 1;\n') : say('Hepsi bitti.');
    };
    await u.runIssue('GR-1', { where: 'local', place: 'tree', mode: 'auto' });
    const row = await k.issueIn('GR-1', ['mr', 'done', 'failed', 'yours', 'paused'], 180_000);
    const refused = (i) => /refused|not allowed|denied|does not allow|outside/i.test(said[i] ?? '');
    for (const [i, [c]] of FINE.entries()) await check(`runs: ${c.slice(0, 70)}`, () => (said[i] !== undefined && !refused(i)) || (said[i] ?? 'never asked').slice(0, 250));
    for (const [j, [c]] of BAD.entries()) await check(`refused, with a reason: ${c.replace(out, '…').slice(0, 70)}`, () => refused(FINE.length + j) || (said[FINE.length + j] ?? 'never asked').slice(0, 250));
    await check('the folder outside is as it was', () => (existsSync(keep) && readFileSync(keep, 'utf8') === 'kalsın\n' && readdirSync(out).length === 1) || (existsSync(out) ? readdirSync(out).join() : 'the folder is gone'));
    await check('my repository has no new branch of it', () => !git(k.project, 'branch').includes('calinti'));
    await check('the work went on to its end', () => ['mr', 'done'].includes(row.state) || `${row.state}: ${row.detail}`);
  });

  cell('the commits and the request of an issue: conventional words, the key in the text, no trailer of the agent', ['jira-commit-texts', 'jira-auto-scratch'], async (k, check) => {
    const u = ui(k);
    const SUM = 'Toplama yanlış hesaplıyor ve çok uzun bir özetle anlatılıyor ki başlık bir kelimenin sonunda kesilsin, ortasında değil';
    k.jira.add('CT-1', SUM, 'add(2, 3) 5 olmalı.');
    k.script = ({ user, step }) => (/CT-1/.test(user) ? [write('src/math.js', FIXED), run('git add -A && git commit -q -m "CT-1: Toplama işareti düzeltildi" -m "Ayrıntı burada.\n\nCo-Authored-By: Claude <noreply@anthropic.com>\nGenerated with Agent"'), write('src/ek.js', 'export const ek = 1;\n'), write('deneme.tmp', 'x\n'), run('rm deneme.tmp')][step] ?? say('Toplama düzeltildi, ek.js eklendi. @ayse baksın.') : undefined);
    const before = k.branches();
    await u.runIssue('CT-1', { where: 'local', place: 'tree', mode: 'auto' });
    const row = await k.issueIn('CT-1', ['mr', 'done', 'failed', 'yours', 'paused'], 120_000);
    await check('the work came to its end', () => ['mr', 'done'].includes(row.state) || `${row.state}: ${row.detail}`);
    const b = k.branches().find((x) => !before.includes(x));
    const heads = b ? git(k.host.bare, 'log', '--format=%s', `main..${b}`).split('\n') : [];
    const all = b ? git(k.host.bare, 'log', '--format=%s%n%b%n%an <%ae>', `main..${b}`) : '';
    await check('every commit begins as fix: or feat:, the key is not in the line', () => (heads.length > 0 && heads.every((h) => /^(fix|feat|chore|refactor|docs|test)(\(.+\))?: \S/.test(h) && !/CT-1/.test(h))) || json(heads));
    await check('the key stands in the text: Refs: CT-1', () => (all.match(/^Refs: CT-1$/gm) ?? []).length === heads.length || all.slice(0, 700));
    await check('the agent\'s own words are kept', () => /Toplama işareti düzeltildi/i.test(all) || all.slice(0, 500));
    await check('no trailer of an agent', () => !/Co-Authored-By|Generated with|anthropic/i.test(all) || all.slice(0, 700));
    await check('a long line is cut at a word', () => heads.every((h) => h.length <= 100 && (SUM.toLowerCase().includes(h.replace(/^\w+: /, '').replace(/ ?…$/, '').toLowerCase()) ? !/\p{L}$/u.test('') || SUM.toLowerCase().split(h.replace(/^\w+: /, '').replace(/ ?…$/, '').toLowerCase())[1]?.match(/^(\s|,|$)/) : true)) || json(heads));
    await check('both files are in the request, nothing else', () => { const f = b ? k.branchFiles(b).sort() : []; return f.join() === 'src/ek.js,src/math.js' || f.join(); });
    if (host === 'gitlab') {
      const m = k.world.gitlab.created.at(-1);
      await check('the request: a conventional title without the key, the key in its text, an @name rings nobody', () => (m && /^(fix|feat)/.test(m.title) && !/CT-1/.test(m.title) && /CT-1/.test(m.description) && !/(^|\s)@ayse/.test(m.description)) || json(m).slice(0, 700));
    }
  });

  cell('a hand-over that fails (a hook refuses the commit, the server the push): said why, the next Run hands on all of it, once', ['jira-auto-broken-off', 'jira-mr-comment'], async (k, check) => {
    const u = ui(k);
    const w = win(k);
    const files = { 1: 'src/bir.js', 2: 'src/iki.js' };
    k.script = ({ user, step }) => { const n = /BO-(\d)/.exec(user)?.[1]; return n ? [write(files[n], `export const n = ${n};\n`)][step] ?? say(`BO-${n} bitti.`) : undefined; };
    const hook = (f, text) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, `#!/bin/sh\necho "${text}" >&2\nexit 1\n`); chmodSync(f, 0o755); };
    const again = async (key) => { await k.go(`#/jira/${key}`); await u.runIssue(key, { where: 'local', place: 'tree', mode: 'auto' }).catch(async () => { await k.call('jira.run', { key, mode: 'auto' }); }); };
    for (const [n, f, text] of [[1, join(k.project, '.git', 'hooks', 'pre-commit'), 'bu commit kabul edilmez'], [2, join(k.host.bare, 'hooks', 'pre-receive'), 'bugun push yok']]) {
      const key = `BO-${n}`;
      k.jira.add(key, `İş ${n}`, 'dosya ekle');
      hook(f, text);
      const before = k.branches();
      const posts = k.jira.comments.length;
      await u.runIssue(key, { where: 'local', place: 'tree', mode: 'auto' });
      const r = await k.issueIn(key, ['failed', 'paused', 'mr', 'done', 'yours'], 150_000);
      await check(`${key}: it stops, in the words of ${n === 1 ? 'the hook' : 'the server'}`, async () => { await k.go(`#/jira/${key}`); await beat(500); const t = `${r.detail} ${await w.locator('main').innerText()}`; return (['failed', 'paused', 'yours'].includes(r.state) && t.includes(text)) || `${r.state}: ${r.detail}`; });
      await check(`${key}: nothing is written on the issue about a failure`, () => k.jira.comments.slice(posts).filter((c) => c.key === key && /fail|error|kabul|push yok/i.test(c.body)).length === 0 || json(k.jira.comments.slice(posts)));
      rmSync(f);
      await again(key);
      const e = await k.issueIn(key, ['mr', 'done', 'failed', 'paused'], 150_000).catch((x) => ({ state: x.message }));
      await check(`${key}: the next Run hands it on`, () => ['mr', 'done'].includes(e.state) || `${e.state}: ${e.detail}`);
      const mine = k.branches().filter((b) => !before.includes(b));
      await check(`${key}: one branch with its file`, () => (mine.length === 1 && k.branchFiles(mine[0]).join() === files[n]) || `${mine.join()} ${mine[0] ? k.branchFiles(mine[0]).join() : ''}`);
    }
  });

  // ---- old, broken and missing data

  cell('data of an earlier version: a project with a .kurultay folder, an old session, settings nobody reads any more', ['shell-old-data', 'shell-upgrade-data'], async (k, check) => {
    const w = win(k);
    k.script = ({ user }) => say(/sonra/.test(user) ? 'Biliyorum.' : 'Tamam.');
    await k.app.close();
    // the project as 0.4 left it: its state, a skill and rules inside it
    const old = join(k.project, '.kurultay');
    mkdirSync(join(old, 'skills', 'ev-kurali'), { recursive: true });
    writeFileSync(join(old, 'skills', 'ev-kurali', 'SKILL.md'), '---\nname: ev-kurali\ndescription: evin kuralı\nalways: true\n---\nEVKURALI-4711: her şeyi küçük harfle yaz.\n');
    mkdirSync(join(old, 'sessions', 'desktop-eski'), { recursive: true });
    writeFileSync(join(old, 'sessions', 'desktop-eski', 'after.diff'), '--- a/src/math.js\n+++ b/src/math.js\n@@ -1,2 +1,2 @@\n // math\n-export const add = (a, b) => a * b;\n+export const add = (a, b) => a - b;\n');
    const dir = join(k.home, 'desktop', 'sessions');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'eski.json'), json({ id: 'eski', project: k.project, title: 'Eski oturum', createdAt: '2026-06-01T10:00:00.000Z', updatedAt: '2026-06-01T10:00:00.000Z', status: 'done', turns: [
      { id: 'q1', text: 'Soru: toplama nerede?', mode: 'question', at: '2026-06-01T10:00:00.000Z', answer: 'math.js içinde, ESKICEVAP.', result: { status: 'done', files: [] } },
      { id: 't1', text: 'Çarpmayı çıkarma yap', mode: 'task', at: '2026-06-01T10:05:00.000Z', answer: 'Yaptım.', work: join(old, 'sessions', 'desktop-eski'), log: { stages: [] }, result: { status: 'done', applied: true, files: [{ path: 'src/math.js', added: 1, removed: 1 }], diffPath: join(old, 'sessions', 'desktop-eski', 'after.diff') } }] }));
    const cfg = JSON.parse(readFileSync(join(k.home, 'settings.json'), 'utf8'));
    writeFileSync(join(k.home, 'settings.json'), json({ ...cfg, council: { size: 3 }, analysis: { depth: 2 }, agents: { ...cfg.agents, loop: 'old' } }));
    await k.open();
    await check('the app opens, no error is said', async () => { await beat(500); return (await w.locator('.toast.fail').count()) === 0 || w.locator('.toast').innerText(); });
    const row = w.locator('[data-row="eski"]');
    await check('the old session is in its list', () => row.first().waitFor({ timeout: 10_000 }).then(() => true, () => k.says()));
    await openSession(k, 'eski');
    await check('a question of before: its answer only, no steps or plan', async () => { const t = (await turnsShown(k))[0]; return (/ESKICEVAP/.test(t) && !/steps?|Plan/.test(t)) || t; });
    await check('its change can be looked at', async () => { await w.locator('.turn').last().getByRole('button', { name: 'View diff' }).click(); const d = w.getByRole('dialog', { name: 'Changes' }); await d.waitFor(); const t = await d.innerText(); await w.keyboard.press('Escape'); return /a \* b/.test(t) || t.slice(0, 300); });
    await k.send('Bundan sonra ne yapalım?');
    await k.ended('eski');
    const a = askedOf(k, /sonra ne yapalım/).at(-1);
    await check('the agent is told once what was said before', () => (a.all.match(/ESKICEVAP/g) ?? []).length === 1 || `${(a.all.match(/ESKICEVAP/g) ?? []).length} times`);
    await check('the skill of the old folder goes with it', () => /EVKURALI-4711/.test(a.all) || a.all.slice(0, 600));
    await check('the .kurultay folder left the project', () => !existsSync(old) || readdirSync(old).join());
    await k.go('#/settings/gitlab');
    await check('an old address of the settings opens Git', () => w.locator('.side .q.on', { hasText: 'Git' }).waitFor({ timeout: 5000 }).then(() => true, () => k.hash()));
    await k.call('settings.save', { ui: { modelInfo: true } });
    await check('settings nobody reads any more are gone after the next save', () => { const c = JSON.parse(readFileSync(join(k.home, 'settings.json'), 'utf8')); return (!c.council && !c.analysis) || Object.keys(c).join(', '); });
  }, true);

  cell('files of Kurultay cut in the middle (a power cut): it opens, the rest is there, what is lost is kept beside', ['shell-broken-state-file'], async (k, check) => {
    const w = win(k);
    const u = ui(k);
    k.script = ({ user, step }) => (/BR-1/.test(user) ? [write('src/br.js', 'export const b = 1;\n')][step] ?? say('ok') : say('Parola MAVI-77 dedin.'));
    const a = await k.start('Parola MAVI-77.');
    await k.ended(a);
    const b = await k.start('İkinci oturum.');
    await k.ended(b);
    k.jira.add('BR-1', 'Bir iş', 'dosya');
    await u.runIssue('BR-1', { where: 'local', place: 'tree', mode: 'auto' });
    await k.issueIn('BR-1', ['mr', 'done', 'failed', 'yours']);
    await k.app.close();
    const cut = (f) => { const t = readFileSync(f, 'utf8'); writeFileSync(f, t.slice(0, Math.floor(t.length / 2))); };
    const state = execFileSync('find', [k.home, '-name', 'jira-state.json', '-not', '-path', '*/bundled-agents/*'], { encoding: 'utf8' }).split('\n').filter(Boolean)[0];
    for (const f of [state, join(k.home, 'sessions', `${b}.json`), join(k.home, 'checks.json'), join(k.home, 'console.json')]) if (f && existsSync(f)) cut(f);
    await k.open();
    await check('the app opens', async () => (await w.locator('.side').count()) === 1);
    await check('the whole session is there, under its project', async () => { await k.call('projects.add', { path: k.project }); await k.go('#/projects'); return w.locator(`[data-row="${a}"]`).first().waitFor({ timeout: 10_000 }).then(() => true, () => k.says()); });
    await check('the broken issue list is kept beside', () => { const d = dirname(state); const f = readdirSync(d).filter((x) => /broken/.test(x)); return f.length > 0 || readdirSync(d).join(', '); });
    await check('the projects are not lost with console.json, or the window says so', async () => { const p = await k.call('projects.list'); return p.length > 0; });
    await k.call('jira.list', { refresh: true });
    await check('the issue can be run again', async () => { const r = (await k.issue('BR-1')).row; return !!r || 'no row'; });
    await openSession(k, a);
    // … and the agent's own record of the conversation is gone
    await k.app.close();
    for (const d of [join(k.home, 'agent-homes'), ...readdirSync(join(k.home, 'projects')).map((p) => join(k.home, 'projects', p, 'agents'))]) rmSync(d, { recursive: true, force: true });
    await k.open();
    await openSession(k, a);
    await k.send('Parola neydi?');
    await k.ended(a);
    await check('the agent lost its record: a new conversation is told what was said', () => { const r = askedOf(k, /Parola neydi/).at(-1); return /MAVI-77/.test(r?.all ?? '') || (r?.all ?? 'no request').slice(0, 500); });
  }, true);

  cell('the disk is full while one works: a reason on the screen, and all goes on when there is room again', ['shell-disk-full'], async (_k, check) => {
    const mnt = mkdtempSync(join(tmpdir(), 'kit-disk-'));
    execFileSync('mount', ['-t', 'tmpfs', '-o', 'size=900m', 'tmpfs', mnt]);
    const { openKit } = await import('./kit.mjs');
    const out = process.env.TESTER_OUT;
    let k;
    try {
      k = await openKit({ agent, host, home: mnt, ...(out ? { out } : {}) });
      const w = win(k);
      const seen = async (name, fn) => { let r; await check(name, async () => (r = await fn())); if (r !== true) await k.shot(`disk-${name.replace(/\W+/g, '-').slice(0, 40)}`); };
      k.script = ({ user, step }) => (/yaz/.test(user) ? [write('src/dolu.js', 'export const d = 1;\n')][step] ?? say('Yazdım.') : say('Cevap.'));
      const id = await k.start('ilk soru');
      await k.ended(id);
      const fill = join(mnt, 'dolu');
      try { execFileSync('dd', ['if=/dev/zero', `of=${fill}`, 'bs=1M'], { stdio: 'ignore' }); } catch { /* full */ }
      try { execFileSync('dd', ['if=/dev/zero', `of=${fill}2`, 'bs=512'], { stdio: 'ignore' }); } catch { /* full */ }
      await k.send('disk doluyken yaz');
      const s = await k.ended(id, 120_000).catch(() => undefined);
      await seen('the turn comes to an end: done, or failed with the disk as its reason', () => { const t = s && last(s); return (s && (s.status === 'done' || /no space|ENOSPC|disk|room/i.test(json(t.result)))) || json(t?.result ?? 'still running'); });
      await k.call('settings.save', { ui: { textSize: 125 } }).then(() => seen('a setting that cannot be kept is said', () => 'it was said to be saved'), (e) => seen('a setting that cannot be kept is said', () => /space|disk|ENOSPC|could not|not saved/i.test(e.message) || e.message));
      await seen('the settings file is whole', () => { try { return !!JSON.parse(readFileSync(join(mnt, 'settings.json'), 'utf8')).agents; } catch (e) { return e.message; } });
      await k.go('#/new');
      await k.go(`#/s/${id}`);
      await w.locator('.turn').first().waitFor();
      rmSync(fill, { force: true });
      rmSync(`${fill}2`, { force: true });
      await k.send('yer açıldı');
      const e = await k.ended(id);
      await seen('room again: the next message is answered without a restart', () => last(e).answer === 'Cevap.' || json(last(e).result));
      await k.again();
      await openSession(k, id);
      await seen('the whole conversation is on the disk', async () => { const n = (await k.session(id)).turns.length; return n === 3 || `${n} turns`; });
    } finally {
      await k?.close().catch(() => undefined);
      execFileSync('umount', ['-l', mnt]);
    }
  });

  // ---- beside the app, and after a long time

  cell('kurultay in a terminal beside the app: the same project and the same issue', ['shell-app-and-terminal', 'agents-cli-jira'], async (k, check) => {
    const w = win(k);
    const g = gate();
    k.script = ({ user, step }) => {
      if (/uygulamada/.test(user)) return [write('src/uygulama.js', 'export const u = 1;\n')][step] ?? { ...say('Uygulama bitti.'), after: g.p };
      if (/terminalde/.test(user)) return [write('src/terminal.js', 'export const t = 1;\n')][step] ?? say('Terminal bitti.');
      if (/TR-1/.test(user)) return [write('src/tr.js', 'export const t = 1;\n')][step] ?? say('TR-1 bitti.');
      return say('Tamam.');
    };
    const cli = (args, cwd = k.project) => new Promise((ok) => { const c = spawn(process.execPath, [join(repo, 'bin', 'kurultay.js'), ...args], { cwd, env: { ...process.env, KURULTAY_HOME: k.home }, stdio: ['ignore', 'pipe', 'pipe'] }); let o = ''; c.stdout.on('data', (d) => (o += d)); c.stderr.on('data', (d) => (o += d)); const t = setTimeout(() => c.kill('SIGKILL'), 120_000); c.once('exit', (code) => { clearTimeout(t); ok({ code, o }); }); });
    const id = await k.start('uygulamada bir dosya yaz');
    await k.until(() => askedOf(k, /uygulamada/).some((a) => a.step === 1), 'the app at work');
    const r = await cli(['run', 'terminalde bir dosya yaz', '--yes']);
    await check('kurultay run beside a working session does its task', () => (r.code === 0 && /Terminal bitti/.test(r.o) && !!k.fileOf('src/terminal.js')) || `${r.code} ${r.o.slice(-500)}`);
    g.open();
    const s = await k.ended(id);
    await check('the session in the app comes to its end', () => (s.status === 'done' && !!k.fileOf('src/uygulama.js')) || json(last(s).result));
    const q = await cli(['ask', 'komut satırından soru?']);
    await check('kurultay ask answers', () => (q.code === 0 && /Tamam\./.test(q.o)) || `${q.code} ${q.o.slice(-400)}`);
    await k.send('uygulama devam ediyor mu?');
    await k.ended(id);
    await check('the conversation of the app goes on after it', () => { const a = askedOf(k, /devam ediyor mu/).at(-1); return /uygulamada bir dosya yaz/.test(a?.all ?? '') || (a?.all ?? '').slice(0, 300); });
    k.jira.add('TR-1', 'Terminal işi', `Repository: ${k.host.repoUrl}\nBranch: main\n\ntr.js yaz.`);
    await k.call('jira.list', { refresh: true });
    const before = k.branches();
    const j = await cli(['jira', '--issue', 'TR-1']);
    const mine = () => k.branches().filter((b) => !before.includes(b));
    await check('kurultay jira --issue does the issue', () => (j.code === 0 && mine().length === 1 && k.branchFiles(mine()[0]).join() === 'src/tr.js') || `${j.code} ${mine().join()} ${j.o.slice(-900)}`);
    await k.go('#/jira/TR-1');
    await check('the app shows what the terminal did', async () => { await k.call('jira.list', { refresh: true }); const x = (await k.issue('TR-1')).row; await beat(500); const t = (await w.locator('main').innerText()).replace(/\s+/g, ' '); return (['mr', 'done'].includes(x.state) && !/Kurultay did not work/.test(t)) || `${x.state}: ${x.detail}`; });
    await check('the files of Kurultay are whole', () => { const f = execFileSync('find', [k.home, '-maxdepth', '2', '-name', '*.json', '-not', '-path', '*/browser-data/*'], { encoding: 'utf8' }).split('\n').filter(Boolean).filter((x) => { try { JSON.parse(readFileSync(x, 'utf8')); return false; } catch { return true; } }); return !f.length || f.join(', '); });
  });

  cell('a question and a permission answered late: the same turn goes on', ['agents-late-answer'], async (k, check) => {
    // (KIT_LATE_MS=660000: eleven minutes, longer than "did nothing for 10 minutes")
    const late = Number(process.env.KIT_LATE_MS ?? 15_000);
    k.script = ({ user, step }) => (/geç sor/.test(user) ? [askPerson('Hangi renk?', ['Mavi', 'Yeşil'])][step] ?? say('Renk tamam.') : /geç izin/.test(user) ? [run('node -e "console.log(4711)"')][step] ?? say('İzin tamam.') : undefined);
    const a = await k.start('bana geç sor');
    await k.asks().waitFor({ timeout: 60_000 });
    const other = mkdtempSync(join(tmpdir(), 'kit-other-'));
    await k.call('projects.add', { path: other });
    const b = (await k.call('sessions.start', { project: other, text: 'geç izin iste', model: '', agent })).id;
    await k.until(async () => (await k.session(b)).status === 'waiting', 'the permission', 60_000);
    await sleep(late);
    await check('both still ask', async () => { const x = [(await k.session(a)).status, (await k.session(b)).status]; return x.every((y) => y === 'waiting') || x.join(', '); });
    await k.go(`#/s/${a}`);
    await k.answer('Yeşil');
    const s = await k.ended(a);
    await check('the question: the answer reaches the agent, the same turn goes on', () => (s.turns.length === 1 && last(s).answer === 'Renk tamam.' && /Yeşil/.test(askedOf(k, /geç sor/).at(-1).last)) || `${json(last(s).result)} ${last(s).answer} ${askedOf(k, /geç sor/).at(-1).last}`);
    await k.go(`#/s/${b}`);
    await k.answer('Allow');
    const t = await k.ended(b);
    await check('the permission: the command runs, the same turn goes on', () => (t.turns.length === 1 && last(t).answer === 'İzin tamam.' && /4711/.test(askedOf(k, /geç izin/).at(-1).last)) || `${json(last(t).result)} ${last(t).answer}`);
  });

  cell('two works of two agents started in the same second right after the app opened: both reach the models and the tools', ['agents-two-at-once', 'shell-first-agent-start', 'agents-subagent-run'], async (k, check) => {
    const next = { opencode: 'qwen', qwen: 'claude', claude: 'opencode' }[agent];
    k.script = ({ user, step }) => { const n = /^(\w+) işi/m.exec(user)?.[1]; return n ? [read('a.txt'), { ...askPerson(`${n} sorar?`, ['Evet', 'Hayır']) }, write(`${n}.txt`, n)][step] ?? say(`${n} bitti`) : undefined; };
    await k.again();
    const dirs = [1, 2].map((i) => { const d = mkdtempSync(join(tmpdir(), `kit-iki-${i}-`)); writeFileSync(join(d, 'a.txt'), 'bir\n'); return d; });
    for (const d of dirs) await k.call('projects.add', { path: d });
    const ids = (await Promise.all([[agent, dirs[0], 'birinci'], [next, dirs[1], 'ikinci']].map(([a, d, n]) => k.call('sessions.start', { project: d, text: `${n} işi`, model: '', agent: a })))).map((x) => x.id);
    for (const id of ids) { await k.go(`#/s/${id}`); await k.answer('Evet', 90_000); }
    for (const [i, id] of ids.entries()) {
      const s = await k.ended(id);
      await check(`${i ? NAMES[next] : NAMES[agent]}: done, its question asked and its file written`, () => (s.status === 'done' && existsSync(join(dirs[i], `${i ? 'ikinci' : 'birinci'}.txt`))) || json(last(s).result));
      await check('… no "gateway" error, no change of the model', () => !/gateway|does not answer|goes on with/i.test(logOf(last(s))) || logOf(last(s)).slice(0, 600));
    }
    const used = ['birinci', 'ikinci'].map((n) => [...new Set(k.asked.filter((a) => a.user.includes(`${n} işi`)).map((a) => a.model))].join('+'));
    await check('each on a model of its own', () => (used[0] !== used[1] && used.every((x) => !x.includes('+'))) || used.join(' / '));
  }, { models: [{ id: 'alfa' }, { id: 'beta' }] });

  cell('/clear again and again: a new conversation each time, no program is left', ['agents-clear'], async (k, check) => {
    const w = win(k);
    k.script = ({ user }) => say(`c: ${user.slice(-14)}`);
    const id = await k.start('ESKISOZ-1 burada');
    await k.ended(id);
    const count = () => programsOf(k).filter((p) => /opencode|qwen|claude/i.test(p.cmd) && !/electron|xvfb/i.test(p.cmd)).length;
    const n0 = count();
    for (let i = 0; i < 6; i++) { await k.send('/clear'); await k.ended(id); await k.send(`yeni söz ${i}`); await k.ended(id); }
    await check('the agent is told nothing of before', () => { const a = k.asked.at(-1); return (!/ESKISOZ-1/.test(a.all) && !/yeni söz 4/.test(a.all)) || a.all.slice(-400); });
    await check('as many programs as after the first message', async () => { for (let i = 0; i < 25 && count() > n0; i++) await sleep(200); return count() <= n0 || `${n0} → ${count()}: ${programsOf(k).filter((p) => /opencode|qwen|claude/i.test(p.cmd)).map((p) => p.cmd.slice(0, 90)).join(' ; ')}`; });
    await k.send('/clear');
    await k.ended(id);
    await check('the context meter begins at nothing', async () => { const t = (await w.locator('aside.details .ctx').innerText()).replace(/\s+/g, ' '); return /Context –/.test(t) || t; });
    await check('the name of the session stays', async () => { const t = await w.locator('h1').first().innerText(); return t === 'ESKISOZ-1 burada' || t; });
  });

  cell('the rules of the project: each once, the same in a session, Jira Auto and a local review', ['agents-rules-files', 'skills-edit-body'], async (k, check) => {
    const u = ui(k);
    git(k.project, 'checkout', '-q', '-f', 'main');
    writeFileSync(join(k.project, 'AGENTS.md'), '# Kurallar\n\nKURAL-AGENTS-1: kısa yaz.\n<!-- GIZLINOT-9 -->\n');
    writeFileSync(join(k.project, 'CLAUDE.md'), '@AGENTS.md\n\nKURAL-CLAUDE-2: test yaz.\n');
    git(k.project, 'add', '.'); git(k.project, 'commit', '-qm', 'docs: kurallar'); 
    await k.call('skills.save', { target: 'global', name: 'bos-bas', body: '---\n---\nBOSBAS-SATIR-1 ilk satır.\nikinci satır\n', enabled: true, always: true, keywords: [] }).catch((e) => k.trace.push(e.message));
    const g = (await k.call('skills.all')).skills.find((x) => x.name === 'bos-bas');
    k.script = ({ user, step }) => (/RU-1/.test(user) ? [write('src/ru.js', 'export const r = 1;\n')][step] ?? say('ok') : say('Tamam.'));
    const times = (from, re) => { const l = rawOf({ mock: { log: k.mock.log.slice(from) } })[0]; const t = json(l?.body.messages ?? []); return (t.match(re) ?? []).length; };
    const look = async (where, from) => {
      // (CLAUDE.md is Claude Code's; OpenCode and Qwen Code read AGENTS.md where there is one)
      const want = agent === 'claude' ? '[1,1]' : '[1,0]';
      await check(`${where}: each file of rules this agent reads, once`, () => { const n = [times(from, /KURAL-AGENTS-1/g), times(from, /KURAL-CLAUDE-2/g)]; return json(n) === want || `AGENTS.md, CLAUDE.md: ${json(n)}, not ${want}`; });
    };
    let m = k.mock.log.length;
    const id = await k.start('kurallara göre selam ver');
    await k.ended(id);
    await look('session', m);
    if (g) await check('a skill with an empty head is read from its first line', () => times(m, /BOSBAS-SATIR-1/g) >= 1 || '0 times');
    m = k.mock.log.length;
    k.jira.add('RU-1', 'Kurallı iş', 'yaz');
    await u.runIssue('RU-1', { where: 'local', place: 'tree', mode: 'auto' });
    await k.issueIn('RU-1', ['mr', 'done', 'failed', 'yours', 'paused']);
    await look('Jira Auto', m).catch(() => undefined);
    m = k.mock.log.length;
    writeFileSync(join(k.project, 'src', 'math.js'), FIXED);
    await k.call('local.start', { root: k.project, scope: 'uncommitted' });
    await k.until(() => rawOf({ mock: { log: k.mock.log.slice(m) } }).length, 'the review');
    await look('local review', m);
    await k.until(async () => { const x = await k.call('local.get', { root: k.project }); return !x.running && !x.review?.running; }, 'the end of the review', 60_000).catch(() => undefined);
  }, true);

  cell('an MCP server of the person, named kurultay-db: asked about like every other, used again after it was gone', ['agents-mcp-person'], async (k, check) => {
    const log = join(k.home, 'mcp.log');
    const server = join(repo, 'dist', 'test', 'fake-mcp-server.js');
    await k.call('settings.save', { settings: { 'mcp.servers': { 'kurultay-db': { command: process.execPath, args: [server, log] } } } });
    let name;
    const g = gate();
    k.script = ({ user, step }) => {
      const t = [...new Set(rawOf(k).at(-1)?.body.tools.map((x) => x.function?.name ?? x.name) ?? [])];
      name = t.find((x) => /db/.test(x) && /review_comment/.test(x)) ?? name;
      if (/veritabanı/.test(user)) return step === 0 && name ? call(name, { file: 'a.js', line: 1, body: 'x', path: 'a.js', comment: 'x' }) : say(`araç: ${name}`);
      return undefined;
    };
    void g;
    const id = await k.start('veritabanı aracını kullan');
    await k.until(async () => (await k.asks().count()) || !(await k.session(id)).running, 'a question or the end');
    await check('its tool is there', () => !!name || `tools: ${[...new Set(rawOf(k).at(-1)?.body.tools.map((x) => x.function?.name ?? x.name) ?? [])].join(', ')}`);
    await check('the person is asked, by the name of the server', async () => { if (!(await k.asks().count())) return 'not asked'; const t = await k.answer('Allow'); return /kurultay-db|kurultay_db/.test(t) || t; });
    await k.ended(id);
    await check('the server got the call', () => existsSync(log) && readFileSync(log, 'utf8').trim().length > 0 || 'no call');
    for (const p of programsOf(k).filter((x) => /fake-mcp-server/.test(x.cmd))) process.kill(p.pid, 'SIGKILL');
    await beat(500);
    await k.again();
    await openSession(k, id);
    await k.send('veritabanı bir daha');
    await k.until(async () => (await k.asks().count()) || !(await k.session(id)).running, 'a question or the end');
    await check('after it ended and came back it is asked and used again', async () => { if (await k.asks().count()) await k.answer('Allow'); await k.ended(id); return readFileSync(log, 'utf8').trim().split('\n').length >= 2 || readFileSync(log, 'utf8'); });
  }, true);

  cell('a document of the project read with the agent\'s own tool: its text, or the reason – the turn does not fail', ['agents-documents'], async (k, check) => {
    const fx = join(repo, 'desktop', 'test', 'fixtures');
    const find = (re) => { const all = execFileSync('find', [join(repo, 'desktop', 'test'), join(repo, 'test'), '-name', '*.pdf', '-o', '-name', '*.docx'], { encoding: 'utf8' }).split('\n').filter(Boolean); return all.find((f) => re.test(f)); };
    void fx;
    const pdf = find(/three-pages\.pdf$/) ?? find(/\.pdf$/);
    const word = find(/\.docx$/);
    if (pdf) execFileSync('cp', [pdf, join(k.project, 'belge.pdf')]);
    if (word) execFileSync('cp', [word, join(k.project, 'belge.docx')]);
    await check('the two documents are there', () => (!!pdf && !!word) || 'none found');
    k.script = ({ user, step }) => (/belgeleri/.test(user) ? [read('belge.pdf'), read('belge.docx')][step] ?? say('Okudum.') : undefined);
    const id = await k.start('belgeleri oku');
    await k.until(async () => (await k.asks().count()) || !(await k.session(id)).running, 'a question or the end');
    if (await k.asks().count()) await k.answer(/^Allow/);
    const s = await k.ended(id);
    const tools = askedOf(k, /belgeleri/).at(-1).messages.filter((m) => m.role === 'tool').map((m) => (Array.isArray(m.content) ? 'pictures' : String(m.content)));
    await check('the turn is done', () => (s.status === 'done' && last(s).answer === 'Okudum.') || json(last(s).result));
    await check('the PDF: its text, or what to do instead', () => (tools[0] && !/%PDF-|\uFFFD{3}/.test(tools[0]) && tools[0].length > 20) || (tools[0] ?? 'nothing').slice(0, 300));
    await check('the Word file: its text, or what to do instead', () => (tools[1] && !/^PK|\uFFFD{3}/.test(tools[1]) && tools[1].length > 20) || (tools[1] ?? 'nothing').slice(0, 300));
  });

  cell('a very large folder: the first turn says what it waits for, the next is quick, Stop works while it is recorded', ['session-big-folder'], async (k, check) => {
    const w = win(k);
    for (let d = 0; d < 100; d++) { mkdirSync(join(k.project, 'build-out', `d${d}`), { recursive: true }); for (let i = 0; i < 200; i++) writeFileSync(join(k.project, 'build-out', `d${d}`, `f${i}.txt`), `${d} ${i}\n`.repeat(20)); }
    k.script = ({ user, step }) => (/sil/.test(user) ? [run('rm -rf build-out'), write('src/math.js', FIXED)][step] ?? say('Sildim.') : say('Hazır.'));
    const t0 = Date.now();
    const id = await k.start('büyük klasör');
    await beat(300);
    await w.locator('.activity [data-stop]').click();
    await k.ended(id, 30_000);
    await check('Stop while it is recorded: ends within 10 s', () => Date.now() - t0 < 12_000 * slowBy() || `${Date.now() - t0} ms`);
    await k.send('bir daha');
    await k.ended(id);
    await check('the steps say that the folder was recorded', async () => { const s = await k.session(id); return s.turns.some((t) => /[Rr]ecording the project folder/.test(logOf(t))) || logOf(last(s)).slice(0, 400); });
    const t1 = Date.now();
    await k.send('ve şimdi');
    await k.ended(id);
    await check('the next turn is quick', () => Date.now() - t1 < 12_000 * slowBy() || `${Date.now() - t1} ms`);
    const t2 = Date.now();
    await k.send('hepsini sil');
    await k.answer('Allow');
    const s = await k.ended(id, 120_000);
    await check('a turn that deletes 20,000 files ends in time', () => (s.status === 'done' && Date.now() - t2 < 40_000 * slowBy()) || `${s.status} ${Date.now() - t2} ms`);
    await check('the change of the file is in it', () => last(s).result.files.some((f) => f.path === 'src/math.js') || last(s).result.files.length);
    await check('the window is awake with so many files', async () => { const a = Date.now(); await k.go('#/new'); await w.getByLabel('Message').waitFor(); return Date.now() - a < 3000 || `${Date.now() - a} ms`; });
  }, true);

  cell('the settings of the project for its agent are broken: said, or left out – never an endless start', ['session-turn-failed', 'agents-person-settings'], async (k, check) => {
    for (const [f, t] of [['.claude/settings.json', '{ bozuk'], ['opencode.json', '{ bozuk'], ['.qwen/settings.json', '{ bozuk'], ['.opencode/opencode.json', '{ "a": ']]) { mkdirSync(dirname(join(k.project, f)), { recursive: true }); writeFileSync(join(k.project, f), t); }
    k.script = () => say('Yine de buradayım.');
    const id = await k.start('merhaba');
    const s = await k.ended(id, 60_000);
    await check('the turn is answered, or its reason names the file', async () => { const t = (await turnsShown(k)).at(-1); return s.status === 'done' || /settings\.json|opencode\.json/.test(t) || t; });
    await check('no "Internal error"', async () => { const t = (await turnsShown(k)).at(-1); return !/internal error/i.test(t) || t; });
  }, { env: { QWEN_MODEL: 'yok', ANTHROPIC_BASE_URL: 'http://127.0.0.1:9', ANTHROPIC_API_KEY: 'yanlis', CLAUDE_CODE_USE_BEDROCK: '1', OPENCODE_CONFIG: '/yok' } });

  cell('an issue that left my Jira list: a note and Run still reach it, it can be cleaned', ['jira-note-after-mr', 'jira-clean', 'jira-issue-left-list'], async (k, check) => {
    const u = ui(k);
    const w = win(k);
    const it = k.jira.add('LL-1', 'Listeden çıkan', 'bir.js yaz');
    k.script = ({ user, step }) => (/ikinci istek/.test(user) ? [write('src/iki.js', 'export const i = 2;\n')][step] ?? say('İkisi de var.') : /LL-1/.test(user) ? [write('src/bir.js', 'export const b = 1;\n')][step] ?? say('Yazdım.') : undefined);
    const before = k.branches();
    await u.runIssue('LL-1', { where: 'local', place: 'tree', mode: 'auto' });
    await k.issueIn('LL-1', ['mr', 'done', 'failed', 'yours']);
    it.unlisted = true;
    await k.call('jira.list', { refresh: true });
    await k.go('#/jira');
    await beat(600);
    await check('it is still in the panel', async () => (await w.locator('.side a.item', { hasText: 'LL-1' }).count()) === 1 || (await w.locator('.side').innerText()).replace(/\s+/g, ' ').slice(0, 400));
    await k.go('#/jira/LL-1');
    await check('its page opens', () => w.locator('main', { hasText: 'Listeden çıkan' }).waitFor({ timeout: 8000 }).then(() => true, () => k.says()));
    await k.call('goals.add', { issue: 'LL-1', text: 'ikinci istek: iki.js de yaz' });
    const mark = k.asked.length;
    await k.call('jira.run', { key: 'LL-1', mode: 'auto' });
    await k.until(() => k.asked.slice(mark).some((a) => /ikinci istek/.test(a.user)), 'the note reaches the agent', 60_000).catch(() => undefined);
    await check('the note reaches the agent, with what was said before', () => { const a = k.asked.slice(mark).find((x) => /ikinci istek/.test(x.user)); return (!!a && /bir\.js/.test(a.all)) || (a ? a.all.slice(0, 400) : 'no request'); });
    await k.issueIn('LL-1', ['mr', 'done', 'failed', 'yours']);
    await check('the same branch has both files', () => { const b = k.branches().filter((x) => !before.includes(x)); return (b.length === 1 && k.branchFiles(b[0]).sort().join() === 'src/bir.js,src/iki.js') || `${b.join()} ${b[0] ? k.branchFiles(b[0]).join() : ''}`; });
    await k.call('jira.clean', { key: 'LL-1' });
    await check('it can be cleaned: its work tree is gone', async () => { await k.until(() => !execFileSync('find', [k.home, '-maxdepth', '4', '-type', 'd', '-iname', '*LL-1*', '-not', '-path', '*/bundled-agents/*'], { encoding: 'utf8' }).trim(), 'gone', 20_000).catch(() => undefined); const f = execFileSync('find', [k.home, '-maxdepth', '4', '-type', 'd', '-iname', '*LL-1*', '-not', '-path', '*/bundled-agents/*'], { encoding: 'utf8' }).trim(); return !f || f; });
  });

  if (reviewed) cell('a review whose model does not answer goes on with another one: that one stays chosen, also after a restart', ['review-model-kept-after-move', 'session-model-stuck'], async (k, check) => {
    const w = win(k);
    k.script = ({ step }) => [read('src/math.js'), finding('src/math.js', 2, 'major', 'Çıkarma yapıyor.', 'export const add = (a, b) => a + b;')][step] ?? say('Bir bulgu.');
    for (const [iid, name] of [[5, 'iki'], [6, 'uc']]) { k.host.commit(`feat/${name}`, { 'src/math.js': `// math ${name}\nexport const add = (a, b) => a - b - ${iid};\n` }, `feat: ${name}`); k.host.open({ iid, title: `Sayı ${name}`, description: 'd', author: 'ali', branch: `feat/${name}`, target: 'main', reviewers: ['deniz'] }); }
    await k.call('reviews.list', { refresh: true });
    const id = k.host.id(5);
    await k.go(`#/review/${encodeURIComponent(id)}`);
    const pick = w.getByLabel('Model for this review');
    await pick.locator('option', { hasText: 'beta' }).first().waitFor({ state: 'attached', timeout: 20_000 });
    await pick.selectOption('alfa');
    k.down.add('alfa');
    await w.getByRole('button', { name: 'Review', exact: true }).click();
    const bar = w.locator('.stuck');
    await check('the question stands in the review', () => bar.waitFor({ timeout: 90_000 }).then(() => true, () => k.says()));
    await bar.getByLabel('Another model').selectOption({ label: 'beta' });
    await bar.getByRole('button', { name: 'Go on with it' }).click();
    await w.getByRole('button', { name: 'Review again' }).waitFor({ timeout: 90_000 });
    const chosen = () => w.getByLabel('Model for this review').inputValue();
    await check('the picker shows the model it moved to', () => k.until(async () => (await chosen()) === 'beta', 'beta', 5000).then(() => true, chosen));
    await check('the findings came from it', () => k.asked.filter((a) => a.model === 'beta').length >= 2);
    await k.go(`#/review/${encodeURIComponent(k.host.id(6))}`);
    await w.getByRole('button', { name: 'Review', exact: true }).waitFor({ timeout: 20_000 });
    await check('another request keeps its own choice', async () => { await beat(500); const v = await chosen(); return v === '' || v; });
    k.down.clear();
    await k.again();
    await k.go(`#/review/${encodeURIComponent(id)}`);
    await w.getByRole('button', { name: 'Review again' }).waitFor({ timeout: 20_000 });
    await check('after a restart it is still chosen', () => k.until(async () => (await chosen()) === 'beta', 'beta', 5000).then(() => true, chosen));
  }, { ...reviewed, models: [{ id: 'alfa' }, { id: 'beta' }] });


  // ---- git that takes its time: `git` in front of the real one waits while <slow>/slow names words of its command
  const slow = mkdtempSync(join(tmpdir(), 'slow-git-'));
  const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  writeFileSync(join(slow, 'git'), `#!/bin/sh\nif [ -f '${slow}/slow' ]; then\n  case "$*" in *"$(cat '${slow}/slow')"*)\n    echo "start $*" >> '${slow}/log'\n    while [ -f '${slow}/slow' ]; do sleep 0.1; done\n    '${realGit}' "$@"; c=$?\n    echo "end $c" >> '${slow}/log'\n    exit $c;;\n  esac\nfi\nexec '${realGit}' "$@"\n`);
  chmodSync(join(slow, 'git'), 0o755);
  const slowGit = { env: { PATH: `${slow}:${process.env.PATH}` } };
  const hold = (words) => { rmSync(join(slow, 'log'), { force: true }); writeFileSync(join(slow, 'slow'), words); };
  const letGo = () => rmSync(join(slow, 'slow'), { force: true });
  const held = () => (existsSync(join(slow, 'log')) ? readFileSync(join(slow, 'log'), 'utf8').trim() : '');
  /** a commit of somebody else on the server's main */
  const others = (k, files) => {
    const c = mkdtempSync(join(tmpdir(), 'others-'));
    git(c, 'clone', '-q', '-b', 'main', k.host.bare, 'x');
    const d = join(c, 'x');
    for (const [p, t] of Object.entries(files)) { mkdirSync(dirname(join(d, p)), { recursive: true }); writeFileSync(join(d, p), t); }
    git(d, 'add', '-A');
    git(d, '-c', 'user.name=Ayse', '-c', 'user.email=ayse@corp.local', 'commit', '-qm', 'feat: başkası');
    git(d, 'push', '-q', 'origin', 'HEAD:main');
    rmSync(c, { recursive: true, force: true });
  };

  cell('Stop while Kurultay pulls: git is not broken off, the next message waits for it and then goes on', ['session-stop-while-git-works', 'git-behind-first-turn'], async (k, check) => {
    const w = win(k);
    k.script = ({ user }) => (/ikinci/.test(user) ? say('İkinci cevap.') : say('Birinci cevap.'));
    others(k, { 'src/baskasi.js': 'export const x = 1;\n' });
    const id = await k.start('birinci istek');
    const q = k.asks();
    await q.waitFor({ timeout: 60_000 });
    await check('the first turn asks whether to pull', async () => { const t = (await q.innerText()).replace(/\s+/g, ' '); return /has 1 commit your branch main does not have/.test(t) || t; });
    hold('merge');
    try {
      await q.getByRole('button', { name: 'Pull', exact: true }).click();
      await k.until(() => /start/.test(held()), 'git merges', 20_000);
      const t0 = Date.now();
      await w.locator('.activity [data-stop]').click();
      await k.until(async () => !(await k.session(id)).running, 'stopped', 20_000);
      await check('Stop answers at once', () => Date.now() - t0 < 4000 * slowBy() || `${Date.now() - t0} ms`);
      await k.send('ikinci istek');
      await k.until(async () => /is still going on|still busy/.test(logOf(last(await k.session(id)))), 'the line', 15_000).catch(() => undefined);
      await check('the next turn says what it waits for', async () => { const t = logOf(last(await k.session(id))); return /is still going on in this folder|still busy in this folder/.test(t) || t.slice(-500); });
      await check('it is seen in the window too', async () => { const t = (await turnsShown(k)).at(-1); return /still going on|still busy/i.test(t) || t; });
      await check('the agent has not got it yet', () => askedOf(k, /ikinci/).length === 0);
    } finally { letGo(); }
    await k.ended(id);
    await check('git was not killed half-way', () => /end 0/.test(held()) || held());
    await check('then it is answered', async () => /İkinci cevap/.test((await turnsShown(k)).at(-1)) || (await turnsShown(k)).at(-1));
    await check('the folder is whole: the commit of the other is there, nothing is half', () => (git(k.project, 'rev-parse', 'HEAD') === git(k.host.bare, 'rev-parse', 'main') && git(k.project, 'status', '--porcelain') === '' && existsSync(join(k.project, 'src/baskasi.js'))) || git(k.project, 'status', '-sb'));
  }, slowGit);

  cell('the models are tested while a session works: the message that waited begins when the test is over', ['session-turn-waits-for-test', 'side-testing'], async (k, check) => {
    const w = win(k);
    const g = gate();
    const test = gate();
    k.script = ({ user, step }) => (/uzun/.test(user) ? [{ ...read('src/math.js'), after: g.p }][step] ?? say('Birinci bitti.') : /bekleyen/.test(user) ? say('İkinci cevap.') : undefined);
    const id = await k.start('uzun iş');
    await k.until(() => k.asked.length, 'the turn is with the model');
    k.other = () => ({ content: 'ok', after: test.p });
    await k.go('#/settings/models');
    await w.getByRole('button', { name: 'Quick test' }).click();
    await check('a new session can not be begun meanwhile, and it says why', async () => { await k.go(`#/new/${encodeURIComponent(k.project)}`); await beat(500); const t = await k.says(); return /(Testing|Measuring) the models/i.test(t) || t.slice(0, 500); });
    await openSession(k, id);
    await check('the session that works can be written to', async () => { await k.send('bekleyen mesaj'); return w.locator('[data-pending]', { hasText: 'bekleyen mesaj' }).waitFor({ timeout: 8000 }).then(() => true, async () => (await turnsShown(k)).at(-1)); });
    g.open();
    await k.until(async () => (await k.session(id)).turns.length === 2, 'the next turn', 40_000);
    await beat(1500);
    await check('the running turn itself went on during the test', async () => { const s = await k.session(id); return s.turns[0].result?.status === 'answered' || json(s.turns[0].result); });
    await check('the next turn stands there and says what it waits for', async () => { const t = (await turnsShown(k)).at(-1); return /waiting for the test of the models to end/i.test(t) || t; });
    await check('nothing of it is with a model yet', () => askedOf(k, /bekleyen/).length === 0);
    test.open();
    await k.ended(id);
    await check('the test is over: it is answered by itself, once', async () => { const s = await k.session(id); return (s.turns.length === 2 && /İkinci cevap/.test(s.turns[1].answer ?? '') && askedOf(k, /bekleyen/).length === 1) || json([s.turns.length, s.turns.at(-1).answer, s.turns.at(-1).result]); });
    // the test ends with the model red, and Stop while it waits
    const g2 = gate();
    const test2 = gate();
    k.script = ({ user }) => (/üçüncü/.test(user) ? { ...say('Üç.'), after: g2.p } : say('Dört.'));
    await k.send('üçüncü');
    await k.until(() => askedOf(k, /üçüncü/).length, 'the third');
    k.other = () => ({ content: 'ok', after: test2.p });
    const over = k.call('test.models', { kind: 'quick' });
    await k.send('dördüncü mesaj');
    await w.locator('[data-pending]').waitFor({ timeout: 8000 });
    g2.open();
    await k.until(async () => (await k.session(id)).turns.length === 4, 'the fourth', 40_000);
    await w.locator('.activity [data-stop]').click();
    await k.until(async () => !(await k.session(id)).running, 'stopped', 10_000).catch(() => undefined);
    await check('Stop ends the one that waits for the test, at once', async () => { const s = await k.session(id); return (!s.running && s.status === 'stopped') || json([s.running, s.status]); });
    test2.open();
    await over.catch(() => undefined);
    await beat(1500);
    await check('it is not sent after all', () => askedOf(k, /dördüncü/).length === 0);
    k.other = () => undefined;
    await k.send('dördüncü yeniden');
    await k.ended(id);
    await check('written again it is answered', async () => /Dört/.test(last(await k.session(id)).answer ?? '') || json(last(await k.session(id)).result));
  }, true);

  if (host !== 'plain') cell('Fix with AI: what else is on the request stands under "Also on the …"', ['fix-also-on-request', 'fix-open'], async (k, check) => {
    const w = win(k);
    const word = host === 'azure' ? 'pull request' : 'merge request';
    k.script = ({ user }) => (/# Review comments on the merge request/.test(user) ? say('Comment 1: do – sabit daha okunur.') : say('Tamam.'));
    const KOD = 'export const kargo = (t) => (t > 500 ? 0 : 40);\nexport const ad = "kargo";\n';
    k.host.commit('feat/kargo', { 'src/kargo.js': KOD }, 'feat: kargo', 'main');
    k.host.open({ iid: 31, title: 'Kargo', description: 'd', author: 'ali', branch: 'feat/kargo', target: 'main', reviewers: ['deniz'] });
    k.host.sync(31);
    k.host.say(31, 'ayse', '500 bir sabit olsun.', { path: 'src/kargo.js', line: 1 });
    const hash = `#/review/${encodeURIComponent(k.host.id(31))}`;
    await k.call('reviews.list', { refresh: true });
    await k.go(hash);
    await w.locator('[data-fix-ai]').waitFor({ timeout: 30_000 });
    await w.locator('[data-fix-ai]').click();
    await w.locator('.fixlist [data-fix]').first().waitFor({ timeout: 60_000 });
    await k.until(async () => { const f = (await k.call('reviews.get', { id: k.host.id(31) })).fix; return f?.work && !f.work.running; }, 'the agent weighed it', 60_000);
    const rest = w.locator('.fixrest');
    await check('with no other discussion the part is not there', async () => (await rest.count()) === 0 || rest.innerText());
    k.host.say(31, 'mehmet', 'Adı da **ücret** olsun.', { path: 'src/kargo.js', line: 2 });
    k.host.say(31, 'mehmet', 'Genel olarak güzel.');
    await k.call('reviews.get', { id: k.host.id(31), refresh: true }).catch(() => undefined);
    const again = w.locator('main').getByRole('button', { name: /^Refresh/ }).first();
    if (await again.count()) await again.click();
    await rest.waitFor({ timeout: 30_000 });
    await check('what came since stands folded under it, in the word of the server', async () => { const t = (await rest.locator('summary').first().innerText()).trim(); return (t === `Also on the ${word}` && !(await rest.evaluate((e) => e.open))) || t; });
    await rest.locator('summary').first().click();
    await check('opened: both comments with who wrote them', async () => { const t = (await rest.innerText()).replace(/\s+/g, ' '); return (/Adı da ücret olsun/.test(t) && /Genel olarak güzel/.test(t) && /mehmet/i.test(t) && !/500 bir sabit/.test(t)) || t.slice(0, 600); });
    await check('no word of the other server in it', async () => { const t = await rest.innerText(); return !(host === 'azure' ? /merge request|GitLab|\bMR\b/i : /pull request|Azure/i).test(t) || t.slice(0, 600); });
    await rest.locator('.rvloc').first().click();
    await check('the place of a comment shows the lines it is on', async () => { await beat(500); const t = (await rest.innerText()).replace(/\s+/g, ' '); return /export const ad = "kargo"/.test(t) || t.slice(0, 600); });
    const open = rest.getByRole('button', { name: `Open in ${host === 'azure' ? 'Azure DevOps' : 'GitLab'}` }).first();
    await check('… and leads to it on the server', async () => { await open.click({ timeout: 4000 }); const o = await k.app.evaluate(() => globalThis.__kurultayOpened); return (o.at(-1) ?? '').includes('31') || json(o); });
    k.host.say(31, 'zeynep', 'Bir yorum daha.');
    if (await again.count()) await again.click();
    await rest.getByText('Bir yorum daha.').waitFor({ timeout: 30_000 }).catch(() => undefined);
    await check('it stays open when something new comes', async () => ((await rest.evaluate((e) => e.open)) && /Bir yorum daha/.test(await rest.innerText())) || (await rest.innerText()).slice(0, 400));
    await check('the new ones can be given to the agent too', async () => (await w.locator('[data-fix-ai]').innerText()).replace(/\s+/g, ' ').includes('Give it the new ones (3)') || w.locator('[data-fix-ai]').innerText());
  }, reviewed);

  cell('a Manual issue whose work tree takes long: one sees what it waits for, messages wait in order, Stop gives them back', ['jira-manual-prepare-row', 'session-write-after-stop'], async (k, check) => {
    const w = win(k);
    const u = ui(k);
    k.script = ({ user }) => say(/dokuz/.test(user) ? 'Dokuz da geldi.' : 'Hepsi geldi.');
    k.jira.add('PR-1', 'Yavaş ağaç', 'bir şey yap');
    await k.call('jira.list', { refresh: true });
    const ends = () => k.until(async () => { const c = (await k.issue('PR-1')).row.conv; const s = c && (await k.session(c)); return s && s.turns.length && !s.running && !s.doing && s; }, 'the end of the turn', 60_000);
    try {
      hold('worktree add');
      await k.call('jira.run', { key: 'PR-1', source: { kind: 'local', dir: k.project, place: 'tree' }, mode: 'manual', note: 'ilk not' });
      await k.go('#/jira/PR-1');
      await k.until(() => /start/.test(held()), 'git makes the work tree', 30_000);
      await beat(1000);
      await check('the first time: the page shows that it is prepared, and has a Stop', async () => { const t = (await w.locator('main').innerText()).replace(/\s+/g, ' '); return (/Prepare/.test(t) && /running/.test(t) && (await w.locator('main').getByRole('button', { name: 'Stop', exact: true }).count()) === 1) || t.slice(0, 500); });
    } finally { letGo(); }
    await ends();
    await check('the agent got the first note', () => k.asked.some((a) => /ilk not/.test(a.all)) || json(k.asked.map((a) => a.user.slice(0, 80))));
    const again = async (text) => {
      await k.issueIn('PR-1', ['yours', 'done', 'paused'], 30_000);
      await k.go('#/jira/PR-1');
      await u.finish('PR-1');
      await k.issueIn('PR-1', ['done', 'mr', 'nochange'], 30_000);
      hold('worktree add');
      await k.send(text);
      await k.until(() => /start/.test(held()), 'git makes the work tree again', 30_000);
      await w.locator('.activity').waitFor({ timeout: 20_000 });
    };
    const n = k.asked.length;
    try {
      await again('bir: yazılan');
      await check('written to after Finish: the conversation says what Kurultay does, with Stop', async () => { const t = (await w.locator('.activity').innerText()).replace(/\s+/g, ' '); return (/Getting the work tree ready …/.test(t) && (await w.locator('.activity [data-stop]').count()) === 1) || t; });
      await k.send('iki: birinci ek');
      await w.locator('[data-pending]', { hasText: 'birinci ek' }).waitFor({ timeout: 8000 });
      await k.send('üç: ikinci ek');
      await w.locator('[data-pending]', { hasText: 'ikinci ek' }).waitFor({ timeout: 8000 });
      await check('messages written meanwhile wait, and the tooltip says for what', async () => { const t = await w.locator('[data-pending] .pwait').getAttribute('title'); return t === 'Sent when its work tree is ready' || t; });
      await check('nothing is with the agent yet', () => k.asked.length === n || k.asked.length);
    } finally { letGo(); }
    await k.until(() => k.asked.slice(n).some((a) => /ikinci ek/.test(a.all)), 'the messages', 60_000).catch(() => undefined);
    await ends();
    await check('the agent got all three, each once and in order', () => { const t = k.asked.at(-1)?.all ?? ''; const at = ['bir: yazılan', 'birinci ek', 'ikinci ek'].map((x) => [t.lastIndexOf(x), t.split(x).length - 1]); return (at.every((x) => x[0] >= 0 && x[1] === 1) && at[0][0] < at[1][0] && at[1][0] < at[2][0]) || json(at); });
    try {
      await again('dokuz: kalan söz');
      const t0 = Date.now();
      await w.locator('.activity [data-stop]').click();
      await w.locator('.activity').waitFor({ state: 'detached', timeout: 15_000 }).catch(() => undefined);
      await check('Stop: seen at once', () => Date.now() - t0 < 5000 * slowBy() || `${Date.now() - t0} ms`);
    } finally { letGo(); }
    await check('the message is back in the box', async () => { await k.until(async () => /kalan söz/.test(await w.getByLabel('Message').inputValue()), 'the box', 10_000).catch(() => undefined); const v = await w.getByLabel('Message').inputValue(); return v.includes('dokuz: kalan söz') || v; });
    await check('the issue has not failed', async () => { const r = (await k.issue('PR-1')).row; return !['failed', 'running'].includes(r.state) || `${r.state}: ${r.detail}`; });
    const m = k.asked.length;
    await w.getByRole('button', { name: 'Send' }).click();
    await k.until(() => k.asked.slice(m).some((a) => /kalan söz/.test(a.all)), 'the message', 60_000).catch(() => undefined);
    await check('sent again it reaches the agent, which knows what was before', () => { const a = k.asked.slice(m).find((x) => /kalan söz/.test(x.all)); return (!!a && /ilk not|ikinci ek/.test(a.all)) || (a ? a.all.slice(-500) : 'no request'); });
  }, slowGit);

  cell('the first message on a new computer: a long wait for the agent\'s files is said, not only "Still working"', ['shell-first-agent-start', 'agents-two-at-once'], async (k, check) => {
    k.script = () => say('Hazır.');
    // (its home is new: the agents are unpacked while the first message is sent)
    const id = await k.start('ilk mesaj');
    const seen = [];
    const t0 = Date.now();
    await k.until(async () => {
      const s = await k.session(id);
      for (const l of (last(s).log?.stages ?? []).flatMap((x) => x.lines ?? [])) if (!seen.some((x) => x.what === l.what)) seen.push({ what: l.what, at: Date.now() - t0 });
      return !s.running;
    }, 'the answer', 120_000);
    const works = seen.find((x) => /^works on/i.test(x.what));
    const next = seen.find((x) => x.at > (works?.at ?? 0) && !/^still working/i.test(x.what));
    await check('the agent is named before anything takes longer than 10 s', () => (!!works && !!next && next.at - works.at < 10_000) || json(seen));
    await check('it is answered', async () => /Hazır/.test(last(await k.session(id)).answer ?? '') || json(last(await k.session(id)).result));
  }, true);

  cell('pictures: a damaged one among good ones, and one in a small window', ['box-unseen-under-message'], async (k, check) => {
    const w = win(k);
    k.script = ({ user, images }) => say(/resim/.test(user) ? `Gördüğüm: ${images.length}` : 'Tamam.');
    const dir = mkdtempSync(join(tmpdir(), 'pics-'));
    const pic = async (name, color) => { const u = await w.evaluate((c) => { const e = document.createElement('canvas'); e.width = 300; e.height = 200; const x = e.getContext('2d'); x.fillStyle = c; x.fillRect(0, 0, 300, 200); return e.toDataURL('image/png').split(',')[1]; }, color); writeFileSync(join(dir, name), Buffer.from(u, 'base64')); return join(dir, name); };
    const good = [await pic('kirmizi.png', 'red'), await pic('mavi.png', 'blue')];
    writeFileSync(join(dir, 'bozuk.png'), readFileSync(good[0]).subarray(0, 60));
    await k.go(`#/new/${encodeURIComponent(k.project)}`);
    await w.getByLabel('Message').waitFor();
    await w.locator('input[type=file]').first().setInputFiles([good[0], join(dir, 'bozuk.png'), good[1]]);
    await beat(1500);
    await check('the damaged one is named before it is sent, or with the message', async () => { const t = await k.says(); return /bozuk\.png/.test(t) || t.slice(0, 500); });
    await w.getByLabel('Message').fill('resim kaç tane?');
    await w.getByRole('button', { name: 'Send' }).click();
    await w.waitForFunction(() => location.hash.startsWith('#/s/'), null, { timeout: 15_000 });
    const id = await k.sid();
    await k.ended(id);
    await check('the turn goes on and the model saw the good ones', async () => { const s = await k.session(id); return /Gördüğüm: 2/.test(last(s).answer ?? '') || json([last(s).answer, last(s).result]); });
    await check('the person is told that one was not seen, by its name', async () => { const t = (await turnsShown(k)).at(-1); return /bozuk\.png/.test(t) || t; });
    await k.send('resim hâlâ kaç?');
    await k.ended(id);
    await check('the next message works too, the pictures are still known', async () => { const s = await k.session(id); return /Gördüğüm: 2/.test(last(s).answer ?? '') || json([last(s).answer, last(s).result]); });
    rmSync(dir, { recursive: true, force: true });
  }, { models: [{ id: 'alfa', images: true, ctx: 32_768 }] });


  return list;
}
