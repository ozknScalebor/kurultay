// A project session from its first message to its last: what the agent asks before it acts (every setting × every kind of
// step × every answer), its questions, plan, list and sub-agents, Stop at every moment, Discard, commands, another agent
// or model in the middle, a restart – with the agent of the run.
import { Buffer } from 'node:buffer';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, loadavg, tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { programsIn } from './bridge.mjs';
import { AGENTS, askPerson, call, FILES, FIXED, gate as gateOf, git, NAMES, read, repo, run, say, write } from './kit.mjs';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** on a machine that does far more than it can, every wait is given more time: as often as works stand in the line for its processors */
const slow = () => Math.max(1, Math.min(5, loadavg()[0] / cpus().length / 1.5));
const T = (ms) => Math.round(ms * slow());
/** the kit's own waits, with the same patience */
const patient = (k) => {
  k.w.setDefaultTimeout(T(30_000));
  if (k.patient) return k;
  const { until, toast, answer, issueIn } = k;
  return Object.assign(k, {
    patient: true,
    until: (fn, what, ms = 60_000) => until(fn, what, T(ms)), toast: (re, ms = 30_000) => toast(re, T(ms)),
    answer: (name, ms = 60_000) => answer(name, T(ms)), issueIn: (key, states, ms = 120_000) => issueIn(key, states, T(ms)),
  });
};
const outside = (p) => realpathSync(mkdtempSync(join(tmpdir(), p)));

/** the folder as the team has it, and an agent nobody waits for */
function clean(k) {
  git(k.project, 'checkout', '-q', '-f', 'main');
  git(k.project, 'reset', '-q', '--hard', 'origin/main');
  git(k.project, 'clean', '-qfdx');
  k.asked.length = 0;
}
/** what the model does for each message that has one of these words (the last of them counts): its steps, then its last word */
function plays(k, parts, other) {
  k.script = (o) => {
    const at = Object.keys(parts).map((w) => [o.user.lastIndexOf(w), w]).filter(([i]) => i >= 0).sort((a, b) => b[0] - a[0])[0];
    if (!at) return other?.(o);
    const p = parts[at[1]];
    return typeof p === 'function' ? p(o) : p[o.step] ?? say('Bitti.');
  };
}
/** the mark of a session's row in the sidebar, in words (and its tag) */
const sideMark = (k, id) => k.w.evaluate((h) => { const a = [...document.querySelectorAll('.side a')].find((x) => x.getAttribute('href') === h); const r = a?.closest('.sess') ?? a; return r ? `${r.querySelector('.smark')?.getAttribute('aria-label') ?? 'no mark'} ${r.querySelector('.wtag')?.textContent ?? ''}`.trim() : 'no row'; }, `#/s/${encodeURIComponent(id)}`);
/** … and its row on Home, with its tag (answer, +a −b, discarded) */
const homeRow = async (k, id, re) => {
  const was = await k.hash();
  await k.go('#/new');
  const row = k.w.locator(`.side .wk.sess[data-row="${id}"]`);
  const text = async () => (await row.first().innerText().catch(() => 'no row')).replace(/\s+/g, ' ');
  const t = await k.until(async () => re.test(await text()) && text(), 'the row', 8000).catch(text);
  await k.go(was);
  await turnOf(k).waitFor({ timeout: T(15_000) });
  return re.test(t) || t;
};
const turnOf = (k) => k.w.locator('.turn').last();
/** the words of the steps of a turn, as its log holds them */
const steps = (t) => (t?.log?.stages ?? []).flatMap((s) => s.lines).map((l) => l.what);
const logOf = (t) => (t?.log?.stages ?? []).flatMap((s) => s.lines).map((l) => [l.what, ...(l.logs ?? [])].join('\n')).join('\n');
/** the turn goes on: every question is answered in the window by what `pick` says to its words (its button); ends with the turn */
async function drive(k, id, pick = () => 'Allow', ms = T(90_000)) {
  const seen = [];
  for (const end = Date.now() + ms; ; await wait(60)) {
    const s = await k.session(id);
    if (!s.running && !s.pending?.length) { await k.ended(id); return { seen, s: await k.session(id) }; }
    if (s.ask) {
      const box = k.asks();
      await box.waitFor({ timeout: T(20_000) });
      const words = (await box.innerText()).replace(/\s+/g, ' ');
      seen.push(words);
      const key = JSON.stringify(s.ask);
      const b = pick(words, seen.length - 1);
      if (typeof b === 'function') await b(box);
      else await box.getByRole('button', { name: b, exact: typeof b === 'string' }).first().click();
      await k.until(async () => { const x = await k.session(id); return !x.running || JSON.stringify(x.ask) !== key; }, 'the answer is taken', 20_000);
    }
    if (Date.now() > end) throw new Error(`the turn goes on for ${ms / 1000} s: ${await k.says()}`);
  }
}
const ALL = /^Allow all /;
/** Settings › Agents › Ask before, chosen as the person does */
/** what an agent keeps of "Allow all … for this session" in settings that later sessions read: its own files in the project and its rules in Kurultay's folder */
function keptRules(k) {
  const found = [];
  const look = (dir, depth = 0) => {
    for (const e of existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []) {
      const p = join(dir, e.name);
      if (e.isDirectory()) { if (depth < 6 && !['node_modules', '.git', 'bundled-agents', 'said', 'chats', 'skills'].includes(e.name)) look(p, depth + 1); continue; }
      if (!/^settings(\.local)?\.json$/.test(e.name)) continue;
      let rules = [];
      try { rules = JSON.parse(readFileSync(p, 'utf8')).permissions?.allow ?? []; } catch { /* not a settings file of an agent */ }
      if (rules.length) found.push(`${p.startsWith(k.project) ? p.slice(k.project.length + 1) : p.slice(k.home.length + 1)}: ${rules.join(', ')}`);
    }
  };
  look(k.project);
  look(join(k.home, 'projects'));
  return found;
}

async function askBefore(k, value) {
  await k.go('#/settings/agents');
  const sel = k.w.getByLabel('Ask before', { exact: true });
  await sel.waitFor({ timeout: T(20_000) });
  if ((await sel.inputValue()) !== value) {
    await sel.selectOption(value);
    await k.until(() => JSON.parse(readFileSync(join(k.home, 'settings.json'), 'utf8')).agents?.permissions === value, 'Ask before is saved', 15_000);
  }
}
/** the same step in each agent's words, where the stand-in has none for it */
const edit = (agent, path, from, to) => (agent === 'opencode' ? call('edit', { path, oldString: from, newString: to }) : call(agent === 'qwen' ? 'edit' : 'Edit', { file_path: path, old_string: from, new_string: to }));
const sub = (agent, prompt, description = 'bir parça') => (agent === 'opencode' ? { name: 'subagent', args: { agent: 'general', description, prompt } } : agent === 'qwen' ? { name: 'agent', args: { description, prompt, subagent_type: 'general-purpose' } } : { name: 'Agent', args: { description, prompt, subagent_type: 'general-purpose' } });
/** Qwen Code keeps some of its tools, and those of a person's server, behind a search: looked for first, then called by another one */
const searched = (k) => k.mock.log.at(-1).body.messages.some((m) => m.tool_calls?.some((c) => c.function.name === 'tool_search'));
/** the sub-agents of a turn, all asked for at once */
const subs = (k, parts) => {
  const all = parts.map(([prompt, description]) => sub(k.agent, prompt, description));
  if (k.agent === 'qwen' && !searched(k)) return call('tool_search', { query: 'select:agent' });
  const [first, ...rest] = k.agent === 'qwen' ? all.map((a) => ({ name: 'tool_call', args: { name: a.name, arguments: a.args } })) : all;
  return { content: '', toolCall: first, also: rest };
};
const MCP = join(repo, 'dist', 'test', 'fake-mcp-server.js');

const cells_ = [];
const gates = [];
/** a gate of the cell: open at its end, whatever came of it */
const gate = () => { const g = gateOf(); gates.push(g); return g; };
/** a cell that breaks off leaves nothing at work for the next one */
const cell = (name, features, run_, own) => cells_.push({
  name, features, ...(own ? { own } : {}),
  run: async (k, check) => {
    try { await run_(patient(k), check); } catch (e) {
      await k.shot(`broke-${name.replace(/[^\w]+/g, '-').slice(0, 60)}`);
      e.message += `\nwindow then: ${(await k.says()).slice(0, 900)}`;
      k.script = () => undefined;
      for (const g of gates) g.open();
      await k.w.keyboard.press('Escape').catch(() => undefined);
      for (const p of await k.call('projects.list').catch(() => [])) for (const x of p.sessions ?? []) if (/running|waiting/.test(x.status)) await k.call('sessions.stop', { id: x.id }).catch(() => undefined);
      await wait(1500);
      await k.call('settings.save', { values: { 'agents.permissions': 'ask-commands', 'mcp.servers': '{}' } }).catch(() => undefined);
      throw e;
    } finally { for (const g of gates.splice(0)) g.open(); }
  },
});

// ---------------------------------------------------------------- Ask before × kind of step × answer

const POLICIES = [['ask-commands', 'Commands'], ['ask-all', 'Everything'], ['auto', 'Nothing']];
for (const [policy, label] of POLICIES) {
  cell(`Ask before ${label}: an edit here and outside, commands, a look outside, the network`, ['session-permission-policy', 'session-permission-command', 'session-permission-outside', 'session-permission-mcp-network'], async (k, check) => {
    clean(k);
    const out = outside('kit-out-');
    writeFileSync(join(out, 'okunan.txt'), 'DIŞARIDAKİ SATIR\n');
    await askBefore(k, policy);
    const KINDS = {
      'edit here': [write('src/yeni.js', 'export const yeni = 1;\n')],
      'look': [run('git status --short')],
      'command': [run('node test.js > sonuc.txt 2>&1; echo bitti')],
      'edit outside': [write(join(out, 'yazilan.txt'), 'x\n')],
      'read outside': [read(join(out, 'okunan.txt'))],
      'network': [run('curl -s -m 3 http://example.invalid/x; echo son')],
    };
    const want = { 'edit here': policy === 'ask-all', 'look': policy === 'ask-all', 'command': policy !== 'auto', 'edit outside': policy !== 'auto', 'read outside': policy !== 'auto', 'network': policy !== 'auto' };
    plays(k, Object.fromEntries(Object.entries(KINDS).map(([n, s]) => [`ADIM(${n})`, s])));
    let id;
    for (const n of Object.keys(KINDS)) {
      if (id) await k.send(`Şimdi ADIM(${n}) yap.`);
      else id = await k.start(`Önce ADIM(${n}) yap.`);
      const turns = Object.keys(KINDS).indexOf(n) + 1;
      await k.until(async () => (await k.session(id)).turns.length === turns, 'the turn begins', 20_000);
      const { seen, s } = await drive(k, id);
      await check(`${n}: ${want[n] ? 'asked, once' : 'not asked'}`, () => seen.length === (want[n] ? 1 : 0) || seen.join(' || ') || 'not asked');
      await check(`${n}: the turn ends well`, () => ['done', 'answered'].includes(s.turns.at(-1).result?.status) || JSON.stringify(s.turns.at(-1).result));
      if (seen.length && /outside/.test(n)) await check(`${n}: the question names the real place`, () => seen[0].includes(n === 'edit outside' ? join(out, 'yazilan.txt') : 'okunan.txt') || seen[0]);
      if (seen.length && n === 'command') await check('command: the question shows the command', () => /The agent wants to run: .*node test\.js/.test(seen[0]) || seen[0]);
    }
    await check('the file in the project is there', () => k.fileOf('src/yeni.js') === 'export const yeni = 1;\n' || k.fileOf('src/yeni.js') || 'none');
    await check('the command ran', () => (k.fileOf('sonuc.txt') ?? 'not run').length > 0 && k.fileOf('sonuc.txt') !== undefined);
    await check('the file outside is there', () => existsSync(join(out, 'yazilan.txt')));
    await check('the agent got the file outside', () => k.asked.some((a) => a.user.includes('read outside') && /DIŞARIDAKİ SATIR/.test(a.last)) || JSON.stringify(k.asked.filter((a) => a.user.includes('read outside')).map((a) => a.last.slice(0, 200))));
    await askBefore(k, 'ask-commands');
  });
}

cell('Reject every kind of step: nothing is done, an answer stands there, the next message works', ['session-permission-reject', 'session-permission-outside'], async (k, check) => {
  clean(k);
  const out = outside('kit-out-');
  writeFileSync(join(out, 'gizli.txt'), 'GİZLİ SATIR\n');
  await askBefore(k, 'ask-all');
  const KINDS = {
    'edit': write('src/yeni.js', 'export const yeni = 1;\n'), 'command': run('echo calisti > calisti.txt'), 'deletion': run('rm README.md'),
    'edit outside': write(join(out, 'yazilan.txt'), 'x\n'), 'read outside': read(join(out, 'gizli.txt')),
  };
  plays(k, Object.fromEntries(Object.entries(KINDS).map(([n, s]) => [`ADIM(${n})`, ({ step }) => (step ? say('Peki, yapmadım.') : s)])), () => say('Peki, yapmadım.'));
  const id = await k.start('ADIM(edit)');
  let i = 0;
  for (const n of Object.keys(KINDS)) {
    if (i++) await k.send(`ADIM(${n})`);
    await k.until(async () => (await k.session(id)).turns.length === i, 'the turn begins', 20_000);
    const { seen, s } = await drive(k, id, () => 'Reject');
    await check(`${n}: asked`, () => seen.length === 1 || seen.join(' || ') || 'not asked');
    const t = s.turns.at(-1);
    await check(`${n}: an answer stands there`, () => !!t.answer && t.result?.status === 'answered' || JSON.stringify([t.answer, t.result]));
    await check(`${n}: no Discard, nothing changed`, async () => (await turnOf(k).getByRole('button', { name: 'Discard', exact: true }).count()) === 0);
  }
  await check('nothing was done', () => (!k.fileOf('src/yeni.js') && !k.fileOf('calisti.txt') && !!k.fileOf('README.md') && !existsSync(join(out, 'yazilan.txt'))) || git(k.project, 'status', '--short'));
  await check('the model never got the file outside', () => !k.asked.some((a) => a.all.includes('GİZLİ SATIR')));
  await check('the log says the answer', async () => logOf((await k.session(id)).turns[1]).includes('you answered: Reject') || logOf((await k.session(id)).turns[1]).slice(-600));
  await askBefore(k, 'ask-commands');
});

cell('Allow all …: each kind for the rest of this session – also after the app was closed –, not for another session, and not the agent\'s own questions', ['session-permission-always', 'session-resume-app-restart'], async (k, check) => {
  clean(k);
  const out = outside('kit-out-');
  for (const n of [1, 2]) writeFileSync(join(out, `okunan${n}.txt`), `satır ${n}\n`);
  await askBefore(k, 'ask-all');
  const KINDS = { command: (n) => run(`echo ${n} > komut${n}.txt`), edit: (n) => write(`src/y${n}.js`, `export const y = ${n};\n`), read: (n) => read(join(out, `okunan${n}.txt`)) };
  plays(k, Object.fromEntries(Object.entries(KINDS).map(([n, s]) => [`ADIM(${n})`, [s(1), s(2)]]).concat([['ADIM(soru)', [askPerson('Hangi renk olsun?', ['Mavi', 'Yeşil'])]]])));
  const id = await k.start('ADIM(command)');
  let i = 0;
  for (const n of Object.keys(KINDS)) {
    if (i++) await k.send(`ADIM(${n})`);
    await k.until(async () => (await k.session(id)).turns.length === i, 'the turn begins', 20_000);
    const { seen } = await drive(k, id, () => ALL);
    await check(`${n}: the first is asked, the second is not`, () => seen.length === 1 || `${seen.length}: ${seen.join(' || ')}`);
    await check(`${n}: the button says for what and how long`, () => /Allow all (commands|edits|steps like this) for this session/.test(seen[0] ?? '') || seen[0]);
  }
  await check('all of it is done', () => [1, 2].every((n) => k.fileOf(`komut${n}.txt`) && k.fileOf(`src/y${n}.js`)) || git(k.project, 'status', '--short'));
  await k.send('ADIM(soru)');
  await k.until(async () => (await k.session(id)).turns.length === 4, 'the turn begins', 20_000);
  const q = await drive(k, id, () => 'Mavi');
  await check('the agent\'s own question still comes', () => q.seen.length === 1 || q.seen.length);
  await check('"for this session": no rule is left for later sessions, and no settings file of the agent in the project', () => (!keptRules(k).length && !/\.(qwen|claude|opencode)/.test(git(k.project, 'status', '--short'))) || `${keptRules(k).join(' | ')} ${git(k.project, 'status', '--short').replace(/\n/g, ' ')}`);
  const two = await k.start('ADIM(command) yine');
  const other = await drive(k, two, () => 'Allow');
  await check('another session asks again, each time', () => other.seen.length === 2 || `${other.seen.length}: ${other.seen.join(' || ')}`);
  await k.again();
  await k.go(`#/s/${id}`);
  await turnOf(k).waitFor({ timeout: T(20_000) });
  await k.send('ADIM(command) bir daha');
  await k.until(async () => (await k.session(id)).turns.length === 5, 'the turn begins', 20_000);
  const late = await drive(k, id, () => 'Allow');
  await check('after a restart of the app still nothing is asked', () => late.seen.length === 0 || late.seen.join(' || '));
  await askBefore(k, 'ask-commands');
}, true);

cell('Words of one\'s own instead of Allow or Reject: the step is not done, and the agent is told them', ['session-permission-command', 'session-permission-reject', 'session-plan-approval'], async (k, check) => {
  clean(k);
  await askBefore(k, 'ask-commands');
  plays(k, { 'KOMUT': ({ step }) => (step ? say('Anladım.') : run('echo a > a.txt')) }, () => say('Anladım.'));
  const id = await k.start('KOMUT çalıştır');
  await k.asks().waitFor({ timeout: T(60_000) });
  await k.w.getByLabel('Your answer').fill('hayır, onun yerine pnpm kullan');
  await k.w.getByLabel('Your answer').press('Enter');
  const s = await k.ended(id);
  await check('the command did not run', () => k.fileOf('a.txt') === undefined);
  await check('an answer stands there', () => !!s.turns[0].answer || JSON.stringify(s.turns[0].result));
  await check('the agent is told what the person wrote', () => k.asked.some((a) => /pnpm kullan/.test(a.all)) || `the model got: ${k.asked.at(-1)?.user.slice(0, 300)} / ${k.asked.at(-1)?.last.slice(0, 300)}`);
});

// ---------------------------------------------------------------- the agent's questions

cell('Questions: one with options, one without, an own answer, an empty one, two after each other', ['session-ask-question', 'session-ask-write-instead'], async (k, check) => {
  clean(k);
  const q2 = () => call('ask_user_question', { questions: [{ question: 'Dosyanın adı ne olsun?', header: 'Ad', options: k.agent === 'opencode' ? [] : [{ label: 'yaz.js', description: 'kısa' }, { label: 'yazdir.js', description: 'uzun' }], multiSelect: false }] });
  plays(k, { 'SORULAR': ({ step, last }) => [askPerson('Hangi dilde yazayım?', ['Türkçe (Recommended)', 'İngilizce']), q2(), askPerson('Devam edeyim mi?', ['Evet', 'Hayır'])][step] ?? say(`Son cevap: ${last.slice(-60)}`) });
  const id = await k.start('SORULAR sor');
  const box = k.asks();
  await box.waitFor({ timeout: T(60_000) });
  const opts = await box.locator('.opt').allInnerTexts();
  await check('the options stand there, the recommended one marked', async () => (opts.length === 2 && (/recommended/i.test(opts[0])) && !/recommended/i.test(opts[1])) || opts.join(' | '));
  await check('the sidebar says it waits for the person', async () => { await k.until(async () => /wait/i.test(await sideMark(k, id)), 'the mark', 8000).catch(() => undefined); const m = await sideMark(k, id); return /wait/i.test(m) || m; });
  await k.w.getByLabel('Your answer').press('Enter');
  await check('an empty answer: said, nothing sent', async () => { await k.toast(/Pick an option, or write your answer\./, 10_000); return !!(await k.session(id)).ask; });
  await box.getByRole('button', { name: /^Türkçe/ }).click();
  await k.until(async () => /Dosyanın adı/.test(JSON.stringify((await k.session(id)).ask ?? '')), 'the second question', 30_000);
  await k.w.getByLabel('Your answer').fill('rapor.js olsun');
  await k.w.getByLabel('Your answer').press('Enter');
  await k.until(async () => /Devam edeyim/.test(JSON.stringify((await k.session(id)).ask ?? '')), 'the third question', 30_000);
  await k.answer('Evet');
  const s = await k.ended(id);
  const got = k.asked.filter((a) => a.user.includes('SORULAR')).map((a) => a.last);
  await check('the chosen option reached the agent', () => got.some((t) => /Türkçe/.test(t)) || got.join(' || ').slice(0, 500));
  await check('the own words reached the agent', () => got.some((t) => /rapor\.js olsun/.test(t)) || got.join(' || ').slice(0, 500));
  await check('… and the last answer', () => /Evet/.test(got.at(-1)) || got.at(-1));
  await check('the steps say what was answered', () => steps(s.turns[0]).filter((t) => /^you answered/i.test(t)).length === 3 || steps(s.turns[0]).join(' | '));
});

cell('Several questions at once: 1/N, one with several answers, an answer changed before the last one, all sent together', ['session-ask-question'], async (k, check) => {
  clean(k);
  const qs = { questions: [
    { question: 'Hangi renk?', header: 'Renk', options: ['Mavi', 'Yeşil'].map((label) => ({ label, description: label })), multiSelect: false },
    { question: 'Hangi testler?', header: 'Testler', options: ['birim', 'uçtan uca', 'yük'].map((label) => ({ label, description: label })), multiSelect: true },
    { question: 'Ne zaman?', header: 'Zaman', options: ['bugün', 'yarın'].map((label) => ({ label, description: label })), multiSelect: false },
  ] };
  plays(k, { 'ÜÇ SORU': ({ step, last }) => (step ? say(`Cevaplar geldi: ${last.replace(/\s+/g, ' ').slice(0, 300)}`) : call('ask_user_question', qs)) });
  const id = await k.start('ÜÇ SORU sor');
  const box = k.asks();
  await box.waitFor({ timeout: T(60_000) });
  await check('each has its number', async () => { const t = (await box.innerText()).replace(/\s+/g, ' '); return /1\/3/.test(t) && /2\/3/.test(t) && /3\/3/.test(t) || t; });
  const q = (name) => box.getByRole('group', { name, exact: true });
  await q('Hangi renk?').getByRole('button', { name: 'Mavi' }).click();
  await q('Hangi testler?').getByRole('button', { name: 'birim' }).click();
  await q('Hangi testler?').getByRole('button', { name: 'yük' }).click();
  await check('two are marked', async () => (await q('Hangi testler?').locator('.opt[aria-pressed="true"]').count()) === 2);
  await k.w.getByLabel('Your answer').press('Enter');
  await check('nothing is sent before the last', async () => !!(await k.session(id)).ask && k.asked.length > 0);
  // the first answer is changed
  await q('Hangi renk?').locator('.qans').click();
  await q('Hangi renk?').getByRole('button', { name: 'Yeşil' }).click();
  await q('Ne zaman?').getByRole('button', { name: 'yarın' }).click();
  const s = await k.ended(id);
  const got = k.asked.findLast((a) => a.user.includes('ÜÇ SORU'))?.last ?? '';
  await check('the agent has all three, the changed one as it is now', () => (/Yeşil/.test(got) && !/Mavi/.test(got.replace(/Hangi renk[^]*?options[^]*?\]/g, '')) && /birim/.test(got) && /yük/.test(got) && !/uçtan uca/.test(got) && /yarın/.test(got)) || got.slice(0, 600));
  await check('the turn ends with its answer', () => /Cevaplar geldi/.test(s.turns[0].answer ?? '') || JSON.stringify(s.turns[0].result));
});

// ---------------------------------------------------------------- the plan

cell('The agent\'s own plan: Keep planning changes nothing, words of one\'s own change the plan, Start the changes makes them', ['session-plan-approval', 'session-plan-in-answer'], async (k, check) => {
  clean(k);
  await askBefore(k, 'ask-commands');
  const plan = (v) => call('exit_plan_mode', { plan: `1. src/math.js içinde toplamayı düzelt (${v})\n2. node test.js çalıştır` });
  let round = 0;
  plays(k, { 'PLAN A': ({ step }) => (step ? say('Plan duruyor, bir şey değişmedi.') : plan('A')), 'PLAN B': ({ step }) => (step ? say('Plan duruyor, bir şey değişmedi.') : plan('B')), 'PLAN C': ({ step }) => [plan('C'), write('src/math.js', FIXED)][step] ?? say('Düzeltildi.') }, () => say(`Tamam ${++round}.`));
  const id = await k.start('Önce planla: PLAN A');
  const asked = await k.until(async () => { const s = await k.session(id); return s.ask ? 'yes' : !s.running ? 'no' : undefined; }, 'the plan, or the end', 60_000) === 'yes';
  if (k.agent === 'opencode' && !asked) {
    // (OpenCode has a plan mode only the person turns on in its own screen: there is none to ask here)
    await check('OpenCode asks no plan of its own, and nothing is changed', async () => !git(k.project, 'status', '--short'));
    return;
  }
  await check('the plan is asked', () => asked || k.says());
  const a = await drive(k, id, () => /^Keep planning/);
  await check('asked with its lines', () => /The plan is ready – start the changes\?.*1\. src\/math\.js.*2\. node test\.js/.test(a.seen[0]) || a.seen[0]);
  await check('kept: nothing changed', () => !git(k.project, 'status', '--short') || git(k.project, 'status', '--short'));
  await check('kept: no refusal', () => !/You rejected/.test(a.s.turns.at(-1).answer ?? '') || a.s.turns.at(-1).answer);
  // words of one's own
  await k.send('PLAN B');
  await k.until(async () => (await k.session(id)).ask, 'the plan of the second turn', 40_000);
  await k.w.getByLabel('Your answer').fill('testi de genişlet');
  await k.w.getByLabel('Your answer').press('Enter');
  const b = await k.ended(id);
  await check('own words: nothing changed', () => !git(k.project, 'status', '--short') || git(k.project, 'status', '--short'));
  await check('own words: the agent is told them', () => k.asked.some((x) => /testi de genişlet/.test(x.all)) || `the model got: ${k.asked.at(-1)?.last.slice(0, 300)} (${b.turns.length} turns)`);
  await k.send('PLAN C');
  await k.until(async () => (await k.session(id)).ask, 'the plan of the third turn', 40_000);
  const c = await drive(k, id, () => /^Start the changes/);
  await check('started: the change is made, and asked no more', () => k.fileOf('src/math.js') === FIXED && c.seen.length === 1 || `${c.seen.join(' || ')} ${k.fileOf('src/math.js')}`);
  await check('the bar says it', async () => (await turnOf(k).locator('.result').innerText()).includes('Changed in your folder: 1 file') || turnOf(k).locator('.result').innerText());
});

cell('A plan written as an answer: a card with its steps; changed by a message, done by a message – the agent still knows it', ['session-plan-in-answer', 'session-turn-question', 'session-turn-change'], async (k, check) => {
  clean(k);
  const P = (x) => `Plan:\n\n1. \`src/math.js\` içinde çıkarmayı toplama yap\n2. Testi çalıştır\n${x}`;
  plays(k, { 'yalnızca plan yap': [read('src/math.js'), say(P(''))], 'Planı değiştir': [say(P('3. README güncelle\n'))], 'Planı uygula': ({ step, all }) => [write('src/math.js', FIXED), run('node test.js')][step] ?? say(/README güncelle/.test(all) ? 'Plan uygulandı, üç adım.' : 'PLANI UNUTTUM') });
  const id = await k.start('Toplama için yalnızca plan yap, bir şey değiştirme.');
  await drive(k, id);
  const card = k.w.getByRole('region', { name: 'The agent\'s plan' });
  await check('a card with two steps', async () => /Plan\s*2 steps/.test((await card.last().innerText()).replace(/\s+/g, ' ')) || card.last().innerText());
  await check('no Discard, no button on it', async () => (await turnOf(k).getByRole('button', { name: 'Discard', exact: true }).count()) + (await card.last().getByRole('button').count()) === 0);
  await k.send('Planı değiştir: README de güncellensin');
  await k.until(async () => (await k.session(id)).turns.length === 2, 'the second turn');
  await drive(k, id);
  await check('a new card with three', async () => /Plan\s*3 steps/.test((await card.last().innerText()).replace(/\s+/g, ' ')) || card.last().innerText());
  await check('nothing changed on the disk yet', () => !git(k.project, 'status', '--short'));
  await k.send('Planı uygula');
  await k.until(async () => (await k.session(id)).turns.length === 3, 'the third turn');
  const { s, seen } = await drive(k, id);
  await check('the change is made, its command asked', () => (k.fileOf('src/math.js') === FIXED && seen.length === 1) || seen.join(' || '));
  await check('the agent knew the plan', () => /üç adım/.test(s.turns[2].answer ?? '') || s.turns[2].answer);
  await check('no card under a turn that changed files', async () => (await turnOf(k).getByRole('region', { name: 'The agent\'s plan' }).count()) === 0);
});

cell('A tool of the person\'s MCP server (its name has a space and Turkish letters): asked by its name, Allow all holds for it, and its result is used', ['session-permission-mcp-network', 'session-permission-always', 'session-steps-live'], async (k, check) => {
  clean(k);
  const log = join(outside('kit-mcp-'), 'mcp.log');
  const r = await k.call('settings.save', { values: { 'mcp.servers': JSON.stringify({ 'takım notları': { command: process.execPath, args: [MCP, log] } }) } });
  await check('the server is kept in the settings', () => !!JSON.parse(readFileSync(join(k.home, 'settings.json'), 'utf8')).mcp?.servers?.['takım notları'] || JSON.stringify(r.problems));
  await askBefore(k, 'ask-commands');
  const note = (body) => ({ file: 'README.md', line: 1, body });
  const tool = (o, body) => {
    if (k.agent !== 'qwen') return call('kurultay_review_comment', note(body));
    if (!searched(k)) return call('tool_search', { query: 'review comment' });
    const name = /mcp__[^\s"'\\,`<)]*review_comment[\w-]*/.exec(JSON.stringify(k.mock.log.at(-1).body.messages))?.[0];
    k.trace.push({ name });
    return name ? call('tool_call', { name, arguments: note(body) }) : say('araç yok');
  };
  plays(k, { 'NOT AL': (o) => (o.step < 2 ? tool(o, `not ${o.step + 1}`) : say(`Yazıldı: ${o.last.slice(0, 60)}`)), 'NOT YAZ': (o) => (o.step ? say('Yazmadım.') : tool(o, 'not 3')) }, () => say('Yazmadım.'));
  const id = await k.start('NOT AL');
  const { seen, s } = await drive(k, id, () => ALL);
  await check('asked once, by the tool and its server', () => (seen.length === 1 && /review.comment/i.test(seen[0]) && /tak.m.notlar/i.test(seen[0])) || seen.join(' || ') || `not asked; ${s.turns[0].answer} ${JSON.stringify(k.trace.filter((t) => t.missing || t.name).slice(-3)).slice(0, 900)}`);
  const lines = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').length : 0);
  await check('both notes are at the server', () => lines() === 2 || `${lines()} notes`);
  await check('the agent got what it said', () => /recorded/.test(s.turns[0].answer ?? '') || s.turns[0].answer);
  await check('the steps name the tool', () => /review.comment/i.test(steps(s.turns[0]).join(' ')) || steps(s.turns[0]).join(' | '));
  await check('"for this session": no rule is left for later sessions, and no settings file of the agent in the project', () => (!keptRules(k).length && !/\.(qwen|claude|opencode)/.test(git(k.project, 'status', '--short'))) || `${keptRules(k).join(' | ')} ${git(k.project, 'status', '--short').replace(/\n/g, ' ')}`);
  const two = await k.start('NOT YAZ');
  const b = await drive(k, two, () => 'Reject');
  await check('another session: asked again, rejected, not written', () => (b.seen.length === 1 && lines() === 2) || `${b.seen.length} asked, ${lines()} notes`);
  const had = lines();
  await askBefore(k, 'ask-all');
  const three = await k.start('NOT YAZ');
  const c = await drive(k, three, () => 'Reject');
  await askBefore(k, 'ask-commands');
  await check('Ask before Everything, a third session: asked, rejected, not written', () => (c.seen.length === 1 && lines() === had) || `${c.seen.length} asked, ${lines() - had} written`);
  await k.call('settings.save', { values: { 'mcp.servers': '{}' } });
});

cell('An MCP server that does not answer: the turn goes on without it', ['session-permission-mcp-network'], async (k, check) => {
  clean(k);
  await k.call('settings.save', { values: { 'mcp.servers': JSON.stringify({ suskun: { command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'] }, yok: { command: '/yok/boyle/bir/program', args: [] } }) } });
  plays(k, { 'SUSKUN': [write('src/yeni.js', 'export const a = 1;\n')] });
  const t0 = Date.now();
  const id = await k.start('SUSKUN sunucuyla çalış');
  const { s } = await drive(k, id);
  await check('the work is done', () => k.fileOf('src/yeni.js') === 'export const a = 1;\n' && s.turns[0].result.status === 'done' || JSON.stringify(s.turns[0].result));
  await check('a step says which server does not answer', () => /suskun/.test(logOf(s.turns[0])) || steps(s.turns[0]).join(' | '));
  await check('… and which one does not start', () => /\byok\b/.test(logOf(s.turns[0])) || steps(s.turns[0]).join(' | '));
  await check('within a minute and a half', () => Date.now() - t0 < T(90_000) || `${(Date.now() - t0) / 1000} s`);
  await k.call('settings.save', { values: { 'mcp.servers': '{}' } });
});

// ---------------------------------------------------------------- todo list, sub-agents

cell('The todo list: waiting, in work, done; it changes while it works and stays after the turn', ['session-todo'], async (k, check) => {
  clean(k);
  const g = gate();
  const todo = (...st) => call('todo', { items: ['Oku', 'Düzelt', 'Dene'].map((content, i) => ({ content, status: st[i] })) });
  plays(k, { 'LİSTE': ({ step }) => [todo('in_progress', 'pending', 'pending'), todo('completed', 'in_progress', 'pending'), { ...write('src/math.js', FIXED), after: g.p }, todo('completed', 'completed', 'completed')][step] ?? say('Bitti.'), 'LİSTESİZ': [say('Liste yok.')] });
  const id = await k.start('LİSTE ile çalış');
  await k.sideTab('Session');
  const list = k.w.locator('aside.details [data-todos]');
  const shown = async () => ({ head: (await list.locator('h2').innerText()).replace(/\s+/g, ' '), rows: await list.locator('.todo').evaluateAll((els) => els.map((e) => `${e.className.replace('todo', '').trim() || 'waiting'}: ${e.textContent}`)) });
  if (k.agent === 'qwen') {
    // (Qwen Code has no todo tool since 0.36: nothing to show, and the place says so)
    await k.until(async () => k.asked.length >= 3, 'the third step');
    await check('no list: the place says so', async () => /The agent writes its list here\./.test(await list.innerText()) || list.innerText());
    g.open();
    await drive(k, id);
    return;
  }
  await check('while it works: one done, one in work, one waiting', async () => { await k.until(async () => (await list.locator('.todo.done').count()) === 1, 'the first is done', 30_000); const x = await shown(); return (/TODO · 1\/3/i.test(x.head) && x.rows.join() === 'done: Oku,doing: Düzelt,waiting: Dene') || JSON.stringify(x); });
  g.open();
  await drive(k, id);
  await check('after the turn: all done, still there', async () => { const x = await shown(); return (/TODO · 3\/3/i.test(x.head) && x.rows.every((r) => r.startsWith('done'))) || JSON.stringify(x); });
  await k.send('LİSTESİZ');
  await k.until(async () => (await k.session(id)).turns.length === 2, 'the second turn');
  await drive(k, id);
  await check('a turn without a list: no error, a clear state', async () => (await list.innerText()).length > 0);
});

cell('Two sub-agents: a command of one is asked, a question of the other reaches the person, an edit is shown; the turn ends after both', ['session-subagents', 'session-streaming'], async (k, check) => {
  clean(k);
  await askBefore(k, 'ask-commands');
  const parts = [['ALT-BİR: src/bir.js yaz ve komutu çalıştır', 'birinci parça'], ['ALT-İKİ: kişiye sor', 'ikinci parça']];
  plays(k, {
    'BÖL': ({ step }) => (step < 2 && !k.asked.some((a) => a.user.includes('ALT-')) ? subs(k, parts) : say('İki parça bitti.')),
    'ALT-BİR': [write('src/bir.js', 'export const bir = 1;\n'), run('echo bir > bir.txt'), say('GİZLİ ALT METİN bir')],
    'ALT-İKİ': ({ step, last }) => (step ? say(`GİZLİ ALT METİN ${last.slice(-40)}`) : askPerson('Hangi ad?', ['elma', 'armut'])),
  });
  const id = await k.start('BÖL: işi alt ajanlara böl');
  const { seen, s } = await drive(k, id, (words) => (/Hangi ad/.test(words) ? 'armut' : 'Allow'));
  await check('the command of the first is asked', () => seen.some((w) => /echo bir > bir\.txt/.test(w)) || seen.join(' || ') || 'nothing asked');
  // (a sub-agent of Qwen Code has no tool to ask the person with)
  const asksNot = k.agent === 'qwen';
  await check(asksNot ? 'the second, which cannot ask, ends all the same' : 'the question of the second reaches the person', () => (asksNot ? k.asked.some((a) => a.user.includes('ALT-İKİ')) : seen.some((w) => /Hangi ad/.test(w))) || seen.join(' || '));
  if (!asksNot) await check('the answer reached the sub-agent', () => k.asked.some((a) => a.user.includes('ALT-İKİ') && /armut/.test(a.last)) || k.asked.filter((a) => a.user.includes('ALT-İKİ')).map((a) => a.last.slice(0, 200)).join(' || ') || 'the second never asked its model');
  await check('the work of the first is there', () => (k.fileOf('src/bir.js') && k.fileOf('bir.txt')) ? true : git(k.project, 'status', '--short'));
  await check('their text is not taken for the answer', () => (s.turns[0].answer === 'İki parça bitti.') || s.turns[0].answer);
  await check('their steps are listed', () => /bir\.js/.test(logOf(s.turns[0])) && /echo bir/.test(logOf(s.turns[0])) || steps(s.turns[0]).join(' | '));
  await check('the edit is shown', async () => (await turnOf(k).locator('.ccard[data-file="src/bir.js"]').count()) > 0 || steps(s.turns[0]).join(' | '));
});

cell('A sub-agent\'s command rejected: the other goes on and the turn ends; Stop while one waits for an answer: nothing runs', ['session-subagents', 'session-stop', 'session-permission-reject'], async (k, check) => {
  clean(k);
  plays(k, {
    'BÖL': ({ step }) => (step < 2 && !k.asked.some((a) => a.user.includes('ALT-')) ? subs(k, [['ALT-BİR komut', 'birinci parça'], ['ALT-İKİ dosya', 'ikinci parça']]) : say('Parçalar bitti.')),
    'ALT-BİR': ({ step }) => (step ? say('bir yapılmadı') : run('echo bir > bir.txt')), 'ALT-İKİ': [write('src/iki.js', 'export const iki = 2;\n'), say('iki yazıldı')],
  }, () => say('Tamam.'));
  const id = await k.start('BÖL reddet');
  const a = await drive(k, id, () => 'Reject');
  await check('asked and not run', () => a.seen.length === 1 && !k.fileOf('bir.txt') || a.seen.join(' || '));
  // (Qwen Code ends its whole turn at a rejected step: what the other had begun may end with it, and the model is told so)
  await check('the other did its part', () => !!k.fileOf('src/iki.js') || (k.agent === 'qwen' && k.asked.some((x) => /I rejected `echo bir/.test(x.user))) || steps(a.s.turns[0]).join(' | '));
  await check('the turn has an answer', () => !!a.s.turns[0].answer || JSON.stringify(a.s.turns[0].result));
  clean(k);
  const two = await k.start('BÖL durdur');
  await k.asks().waitFor({ timeout: T(60_000) });
  const t0 = Date.now();
  await k.w.getByRole('button', { name: 'Stop', exact: true }).click();
  const s = await k.ended(two, 30_000);
  await check('stopped in about 5 s', () => Date.now() - t0 < T(9000) || `${Date.now() - t0} ms`);
  await check('marked stopped, the command did not run', () => s.status === 'stopped' && !k.fileOf('bir.txt') || s.status);
  await k.send('Devam: merhaba');
  await k.until(async () => (await k.session(two)).turns.length === 2, 'the next turn');
  const n = await drive(k, two);
  await check('the next message works', () => n.s.turns[1].answer === 'Tamam.' || JSON.stringify(n.s.turns[1].result));
});

// ---------------------------------------------------------------- what is shown of the work

cell('The steps, the Full log (follow, fold, copy, close), the answer as it comes, the line of the model', ['session-steps-live', 'session-full-log', 'session-streaming', 'session-activity-row', 'session-turn-model-line', 'session-answer-markdown', 'session-card-usage'], async (k, check) => {
  clean(k);
  const g = gate();
  const TEXT = '## Sonuç\n\n| Dosya | Durum |\n|---|---|\n| math.js | düzeldi |\n\n```js\nexport const add = (a, b) => a + b;\n```\n\n1. bir\n2. iki\n\n[belge](https://example.invalid/belge)';
  plays(k, { 'ADIMLAR': ({ step }) => [write('src/uzun.js', Array.from({ length: 40 }, (_, i) => `export const s${i} = ${i};`).join('\n') + '\n'), run('node -e "console.log(12345)"'), run('exit 3'), ...Array.from({ length: 8 }, () => read('README.md')), { ...read('package.json'), after: g.p }][step] ?? say(TEXT, { chunkMs: 60 }) });
  const id = await k.start('ADIMLAR göster');
  const now = k.w.getByRole('status', { name: 'What the agent does now' });
  await k.until(async () => { const s = await k.session(id); if (s.ask) { await k.answer(ALL); } return k.asked.some((a) => a.step === 11); }, 'the gate', 60_000);
  await check('the time of the turn counts', async () => { const t = () => now.locator('[data-turn-time]').innerText(); const a = await t(); await wait(1300); const b = await t(); return (/\d+s/.test(a) && a !== b) || `${a} ${b}`; });
  const turn = turnOf(k);
  await check('more than eight steps: the earlier ones folded', async () => /^\d+ earlier steps?$/.test(await turn.locator('.fmore').first().innerText()));
  await turn.getByRole('button', { name: 'Full log' }).click();
  const dlg = k.w.getByRole('dialog', { name: 'Full log' });
  await dlg.waitFor();
  const before = (await dlg.innerText()).length;
  g.open();
  await k.until(async () => (await turn.locator('[data-stream-slot], .answer').count()) > 0 && (await k.w.evaluate(() => document.querySelector('.turn:last-child [data-stream-slot]')?.textContent?.length ?? 0)) > 5 || !(await k.session(id)).running, 'the answer comes');
  const part = await k.call('sessions.stream', { id });
  await check('the answer comes piece by piece', () => (part.text && part.text.length < TEXT.length && TEXT.startsWith(part.text.trim().slice(0, 5))) || JSON.stringify(part));
  const s = await k.ended(id);
  await check('new steps come into the open log', async () => (await dlg.innerText()).length > before);
  const txt = await dlg.innerText();
  await check('the log has the command, its output and the failed one', async () => { await dlg.getByRole('button', { name: 'Expand all' }).click().catch(() => undefined); const t = await dlg.innerText(); return (/12345/.test(t) && /exit 3/.test(t)) || txt.slice(0, 600); });
  await dlg.getByRole('button', { name: 'Collapse all' }).click();
  await check('Collapse all folds them', async () => !/12345/.test(await dlg.innerText()));
  await dlg.getByRole('button', { name: 'Copy log' }).click();
  await check('Copy log: all of it is in the clipboard, no key', async () => { const c = await k.until(() => k.app.evaluate(({ clipboard }) => clipboard.readText()), 'the clipboard', 5000); return (/12345/.test(c) && /exit 3/.test(c) && /uzun\.js/.test(c) && !/Bearer|glpat/.test(c)) || c.slice(0, 500); });
  await k.w.keyboard.press('Escape');
  await check('Esc closes it', async () => { await dlg.waitFor({ state: 'detached', timeout: T(5000) }); return true; });
  await check('the edit card: first lines and how many more', async () => /29 more lines – View diff/.test(await turn.locator('.ccard[data-file="src/uzun.js"]').first().innerText()) || turn.locator('.ccard').first().innerText());
  await check('the answer is formatted', async () => (await turn.locator('.answer table').count()) === 1 && (await turn.locator('.answer pre, .answer .codeblock').count()) >= 1 && (await turn.locator('.answer ol li').count()) === 2 || turn.locator('.answer').innerHTML());
  await turn.locator('.answer').getByRole('button', { name: /^Cop/ }).first().click();
  await check('the copied code is exact', async () => { const c = await k.app.evaluate(({ clipboard }) => clipboard.readText()); return c.trim() === 'export const add = (a, b) => a + b;' || c; });
  const model = k.asked.at(-1).model;
  await check('the line under the turn names the model that worked', async () => (await turn.locator('.meta').innerText()).includes(model) || turn.locator('.meta').innerText());
  await check('the log names the agent and its version', () => steps(s.turns[0]).some((t) => new RegExp(`^${NAMES[k.agent]} [\\d.]+ works on it`).test(t)) || steps(s.turns[0]).slice(0, 6).join(' | '));
  await k.sideTab('Session');
  await check('the gauge: context used of the model\'s window, tokens and requests', async () => { const t = (await k.w.locator('aside.details .ctx').innerText()).replace(/\s+/g, ' '); return /Context \d+K? \/ 1\d\dK · \d+%/.test(t) && /\d+K? tokens · \d+ requests/.test(t) || t; });
  await check('requests as the server counted them', async () => { const n = Number(/(\d+) requests?/.exec(await k.w.locator('aside.details .ctx').innerText())?.[1]); const real = k.asked.length; return n >= real && n <= real + 3 || `${n} shown, ${real} at the server`; });
});

// ---------------------------------------------------------------- what a turn changes, and Discard

cell('A turn that writes, edits, deletes, moves, runs a command that writes, and a binary file: the bar, CHANGES, the diff; Discard puts all back, byte for byte, and the agent is told', ['session-turn-change', 'session-discard-turn', 'session-diff-turn', 'session-card-changes', 'session-steps-live', 'session-sidebar-state'], async (k, check) => {
  clean(k);
  await askBefore(k, 'auto');
  writeFileSync(join(k.project, 'satir.txt'), 'bir\r\niki\r\nüç\r\n');
  const before = Object.fromEntries(['satir.txt', 'src/math.js', 'test.js', 'README.md', 'package.json'].map((f) => [f, readFileSync(join(k.project, f)).toString('base64')]));
  plays(k, {
    'DEĞİŞTİR': ({ step }) => [write('src/yeni.js', 'export const yeni = 1;\n'), edit(k.agent, join(k.project, 'src/math.js'), 'a - b', 'a + b'), run('rm README.md'), run('git mv test.js deneme.js 2>/dev/null || mv test.js deneme.js'), run('node -e "fs.writeFileSync(\'komut.txt\', \'x\\n\'.repeat(3))"'), run('node -e "fs.writeFileSync(\'resim.bin\', Buffer.from([0,1,2,0,255]))"')][step] ?? say('Hepsi yapıldı.'),
    'SONRA': ({ all }) => say(/put back|discarded|Discard/i.test(all) ? 'Geri alındığını biliyorum.' : 'BİLMİYORUM'),
  });
  const id = await k.start('DEĞİŞTİR');
  const { s, seen } = await drive(k, id);
  await check('nothing asked', () => seen.length === 0 || seen.join(' || '));
  const files = s.turns[0].result?.files?.map((f) => f.path).sort() ?? [];
  const want = ['README.md', 'deneme.js', 'komut.txt', 'resim.bin', 'src/math.js', 'src/yeni.js', 'test.js'];
  await check('the turn names what it changed', () => files.join() === want.join() || want.filter((f) => !files.includes(f)).join() === 'test.js' || files.join());
  const bar = turnOf(k).locator('.result');
  await check('the bar says how many files and lines', async () => new RegExp(`Changed in your folder: ${files.length} files, \\+\\d+ / −\\d+ lines`).test(await bar.innerText()) || bar.innerText());
  await k.sideTab('Session');
  await check('CHANGES has the same list', async () => { const l = await k.w.locator('aside.details .filerow .fpath').allInnerTexts(); return l.length === files.length || l.join(); });
  await check('the sidebar has the counts', () => homeRow(k, id, /\+\d+ ?−\d+/));
  await bar.getByRole('button', { name: 'View diff' }).click();
  const dv = k.w.getByRole('dialog', { name: 'Changes' });
  await dv.waitFor();
  await dv.locator('.dvl.add').first().waitFor({ timeout: T(15_000) });
  await check('the diff shows the edit, at its line', async () => { const t = await dv.innerText(); return (/a \+ b/.test(t) && /a - b/.test(t) && /yeni = 1/.test(t)) || t.slice(0, 800); });
  await dv.getByRole('button', { name: 'Close' }).click();
  await bar.getByRole('button', { name: 'Discard', exact: true }).click();
  const q = k.w.getByRole('alertdialog').or(k.w.locator('.modal.ask')).last();
  await q.waitFor();
  await q.getByRole('button', { name: 'Cancel' }).click();
  await check('Cancel: nothing is put back', () => k.fileOf('src/yeni.js') !== undefined);
  await bar.getByRole('button', { name: 'Discard', exact: true }).click();
  await q.waitFor();
  await q.getByRole('button', { name: 'Discard', exact: true }).click();
  await bar.getByText(/^Discarded – /).waitFor({ timeout: T(30_000) });
  await check('every file is as it was, byte for byte', () => { const no = Object.keys(before).filter((f) => !existsSync(join(k.project, f)) || readFileSync(join(k.project, f)).toString('base64') !== before[f]); return !no.length || no.join(); });
  await check('what it made is gone', () => ['src/yeni.js', 'deneme.js', 'komut.txt'].every((f) => !existsSync(join(k.project, f))) || git(k.project, 'status', '--short'));
  // (what was in a binary file is not kept: it stays, and the bar says so)
  await check('the binary file: said that it is not put back', async () => (existsSync(join(k.project, 'resim.bin')) && /1 file could not be put back \(binary, or too large\)/.test(await bar.innerText())) || bar.innerText());
  await k.sideTab('Git');
  await check('nothing of the agent\'s move is left in git: the Git tab has the person\'s own file and the binary one only', async () => { await k.w.locator('aside.details .gfile').first().waitFor(); await wait(1500); const l = (await k.w.locator('aside.details .gfile').evaluateAll((x) => x.map((e) => e.dataset.path))).sort().join(); return l === 'resim.bin,satir.txt' || `${l} – ${git(k.project, 'status', '--short').replace(/\n/g, ' | ')}`; });
  await k.sideTab('Session');
  await check('the sidebar says discarded', () => homeRow(k, id, /discarded/));
  await check('CHANGES says there is none', async () => /none – the last changes were discarded/.test(await k.w.locator('aside.details').innerText()) || k.w.locator('aside.details').innerText());
  await k.send('SONRA ne oldu?');
  await k.until(async () => (await k.session(id)).turns.length === 2, 'the next turn');
  const n = await drive(k, id);
  await check('the agent is told that its changes are gone', () => /biliyorum/.test(n.s.turns[1].answer ?? '') || n.s.turns[1].answer);
  await askBefore(k, 'ask-commands');
});

cell('Discard when the person changed a file since: Keep my edits leaves it, Put these back too takes it; then the turn before', ['session-discard-turn', 'session-card-changes'], async (k, check) => {
  clean(k);
  plays(k, { 'İLK': [write('src/ilk.js', 'ilk\n')], 'İKİNCİ': [write('src/a.js', 'a\n'), write('src/b.js', 'b\n')], 'ÜÇÜNCÜ': [write('src/c.js', 'c\n')] });
  const id = await k.start('İLK');
  await drive(k, id);
  const next = async (t, n) => { await k.send(t); await k.until(async () => (await k.session(id)).turns.length === n, 'the next turn'); await drive(k, id); };
  await next('İKİNCİ', 2);
  writeFileSync(join(k.project, 'src/b.js'), 'benim\n');
  const discard = async (button) => {
    await turnOf(k).page().locator('.turns .result').getByRole('button', { name: 'Discard', exact: true }).click();
    const q = () => k.w.locator('.modal.ask').last();
    await q().getByRole('button', { name: 'Discard', exact: true }).click();
    if (button) await q().getByRole('button', { name: button }).click({ timeout: T(15_000) });
    await k.toast(/^Discarded: /);
  };
  await check('only the last turn has Discard', async () => (await k.w.locator('.turns .result').getByRole('button', { name: 'Discard', exact: true }).count()) === 1);
  await discard('Keep my edits');
  await check('mine stays, the other is gone', () => (k.fileOf('src/b.js') === 'benim\n' && k.fileOf('src/a.js') === undefined) || git(k.project, 'status', '--short'));
  await check('the bar names what stayed', async () => /src\/b\.js left as you changed it/.test(await turnOf(k).locator('.result').innerText()) || turnOf(k).locator('.result').innerText());
  await check('CHANGES: what an earlier turn left is said', async () => /Still in your folder from an earlier turn: 1 file/.test(await k.w.locator('aside.details').innerText()) || k.w.locator('aside.details').innerText());
  await next('ÜÇÜNCÜ', 3);
  writeFileSync(join(k.project, 'src/c.js'), 'benim c\n');
  await discard('Put these back too');
  await check('put back too: gone', () => k.fileOf('src/c.js') === undefined || k.fileOf('src/c.js'));
  await check('now the first turn can be discarded', async () => { await k.w.locator('.turns .turn').first().getByRole('button', { name: 'Discard', exact: true }).waitFor({ timeout: T(8000) }); return true; });
  await discard();
  await check('the folder is as it was, but for the person\'s own', () => git(k.project, 'status', '--short', '-uall') === '?? src/b.js' || git(k.project, 'status', '--short', '-uall'));
});

cell('The agent commits itself, or goes to another branch: only its own work counts, Discard leaves what git brought', ['session-turn-change', 'session-discard-turn', 'session-card-project'], async (k, check) => {
  clean(k);
  await askBefore(k, 'auto');
  plays(k, { 'DALA GEÇ': ({ step }) => [run('git checkout -q oteki'), write('src/benim.js', 'benim\n')][step] ?? say('Dalda çalıştım.'), 'KAYDET': ({ step }) => [write('src/kayit.js', 'k\n'), run('git add src/kayit.js && git -c user.name=A -c user.email=a@b.c commit -qm "kayıt"')][step] ?? say('Kaydedildi.') });
  git(k.project, 'checkout', '-q', '-b', 'oteki');
  writeFileSync(join(k.project, 'dalda.txt'), 'dal\n');
  git(k.project, 'add', '-A');
  git(k.project, 'commit', '-qm', 'dal');
  git(k.project, 'checkout', '-q', 'main');
  const id = await k.start('DALA GEÇ');
  const { s } = await drive(k, id);
  await check('only the agent\'s file is counted', () => s.turns[0].result?.files?.map((f) => f.path).join() === 'src/benim.js' || JSON.stringify(s.turns[0].result));
  await k.sideTab('Session');
  await check('the card names the branch', async () => { await k.until(async () => /oteki/.test(await k.w.locator('aside.details').innerText()), 'the branch', 8000).catch(() => undefined); return /oteki/.test(await k.w.locator('aside.details').innerText()) || k.w.locator('aside.details').innerText(); });
  await k.send('KAYDET');
  await k.until(async () => (await k.session(id)).turns.length === 2, 'the next turn');
  const b = await drive(k, id);
  await check('a commit of its own: its file is counted as changed', () => b.s.turns[1].result?.files?.map((f) => f.path).join() === 'src/kayit.js' || JSON.stringify(b.s.turns[1].result));
  git(k.project, 'checkout', '-qf', 'main');
  git(k.project, 'branch', '-qD', 'oteki');
  await askBefore(k, 'ask-commands');
});

cell('A Windows-1254 file with CRLF ends: edited twice and written anew, its other bytes stay; Discard', ['session-encoding'], async (k, check) => {
  clean(k);
  await askBefore(k, 'auto');
  // "// şğıİöçü" in Windows-1254
  const L1 = Buffer.from([0x2f, 0x2f, 0x20, 0xfe, 0xf0, 0xfd, 0xdd, 0xf6, 0xe7, 0xfc, 0x0d, 0x0a]);
  const old = Buffer.concat([L1, Buffer.from('int a = 1;\r\nint b = 2;\r\n')]);
  writeFileSync(join(k.project, 'eski.c'), old);
  git(k.project, 'add', 'eski.c');
  git(k.project, 'commit', '-qm', 'eski');
  // (the edit tools of OpenCode and Claude Code refuse a file that is no UTF-8: they go on with a command that keeps its bytes)
  const change = (from, to) => (k.agent === 'qwen' ? edit(k.agent, join(k.project, 'eski.c'), from, to) : run(`LC_ALL=C sed -i 's/${from}/${to}/' eski.c`));
  plays(k, { 'DÜZELT': ({ step, last }) => [read('eski.c'), edit(k.agent, join(k.project, 'eski.c'), 'int a = 1;', 'int a = 10;'), read('eski.c'), ...(k.agent === 'qwen' ? [] : [change('int a = 1;', 'int a = 10;')]), change('int b = 2;', 'int b = 20;')][step] ?? say(`Son: ${last.slice(0, 200)}`) });
  const id = await k.start('DÜZELT eski.c');
  const { s } = await drive(k, id);
  const got = readFileSync(join(k.project, 'eski.c'));
  const want = Buffer.concat([L1, Buffer.from('int a = 10;\r\nint b = 20;\r\n')]);
  await check('both edits are there and every other byte is as it was', () => got.equals(want) || `${got.toString('latin1')} | ${logOf(s.turns[0]).slice(-900)}`);
  await check('the turn counts two lines', () => { const f = s.turns[0].result?.files?.[0]; return (f?.path === 'eski.c' && f.added === 2 && f.removed === 2) || JSON.stringify(s.turns[0].result); });
  await turnOf(k).getByRole('button', { name: 'Discard', exact: true }).click();
  await k.w.locator('.modal.ask').last().getByRole('button', { name: 'Discard', exact: true }).click();
  await k.toast(/^Discarded: /);
  await check('Discard: the file as it was', () => readFileSync(join(k.project, 'eski.c')).equals(old));
  git(k.project, 'reset', '-q', '--hard', 'origin/main');
  await askBefore(k, 'ask-commands');
});

cell('Comments on lines of the change go to the agent as one message: it changes only that, in a turn of its own', ['session-diff-comment', 'session-diff-comments-send'], async (k, check) => {
  clean(k);
  plays(k, { 'YAZ': [write('src/a.js', 'export const a = 1;\nexport const b = 2;\n'), write('src/c.js', 'export const c = 3;\n')], 'değeri 5 olsun': [edit(k.agent, join(k.project, 'src/a.js'), 'a = 1', 'a = 5')] });
  const id = await k.start('YAZ');
  await drive(k, id);
  await turnOf(k).getByRole('button', { name: 'View diff' }).click();
  const dv = k.w.getByRole('dialog', { name: 'Changes' });
  await dv.locator('.dvl.add').first().waitFor({ timeout: T(15_000) });
  for (const [label, text] of [['Comment on line 1 of src/a.js', 'değeri 5 olsun'], ['Comment on line 1 of src/c.js', 'bu neden var?']]) {
    await dv.getByRole('button', { name: label, exact: true }).click({ force: true });
    await dv.locator('textarea').last().fill(text);
    await dv.getByRole('button', { name: /^(Add|Save) comment$/ }).click();
  }
  await dv.getByRole('button', { name: /^Send 2 comments to the agent/ }).click();
  await k.toast(/2 comments sent to the agent/);
  await dv.getByRole('button', { name: 'Close' }).click({ timeout: T(2000) }).catch(() => undefined);
  await k.until(async () => (await k.session(id)).turns.length === 2, 'the next turn');
  const { s } = await drive(k, id);
  const told = k.asked.findLast((a) => a.user.includes('değeri 5 olsun'))?.user ?? '';
  await check('one message with file, line and code', () => (/src\/a\.js/.test(told) && /export const a = 1;/.test(told) && /bu neden var\?/.test(told) && /src\/c\.js/.test(told)) || told.slice(0, 800));
  await check('only that line is changed', () => k.fileOf('src/a.js') === 'export const a = 5;\nexport const b = 2;\n' || k.fileOf('src/a.js'));
  await check('a turn with a Discard of its own', () => s.turns[1].result?.files?.map((f) => f.path).join() === 'src/a.js' || JSON.stringify(s.turns[1].result));
  await check('the comments are gone', () => !s.diffComments?.length || JSON.stringify(s.diffComments));
});

// ---------------------------------------------------------------- another agent, another model

for (const [way, turn] of [['one way round', 1], ['the other way round', -1]]) {
  cell(`Another agent from turn to turn, ${way}: each knows what was said, the change of an earlier one can be discarded`, ['session-agent-switch', 'session-card-project', 'session-resume-idle'], async (k, check) => {
    clean(k);
    const at = AGENTS.indexOf(k.agent);
    const order = [k.agent, AGENTS[(at + turn + 3) % 3], AGENTS[(at + 2 * turn + 6) % 3], k.agent];
    const words = ['ANANAS', 'KİRAZ', 'ARMUT', 'ELMA'];
    plays(k, Object.fromEntries(words.map((w, i) => [`SIRA${i}`, ({ step, all }) => (i === 1 && !step ? write('src/ikinci.js', 'iki\n') : say(`Bildiklerim: ${words.slice(0, i).filter((x) => all.includes(x)).join(' ')}`))])));
    const id = await k.start(`SIRA0: kelime ${words[0]}`);
    await drive(k, id);
    const sel = k.w.getByLabel('Agent', { exact: true });
    for (const i of [1, 2, 3]) {
      await sel.selectOption(order[i]);
      await k.toast(new RegExp(`From the next task on: ${NAMES[order[i]]}\\.`));
      await k.send(`SIRA${i}: kelime ${words[i]}`);
      await k.until(async () => (await k.session(id)).turns.length === i + 1, 'the next turn');
      const { s } = await drive(k, id);
      const t = s.turns[i];
      await check(`${NAMES[order[i]]} (turn ${i + 1}) works on it, and says so`, () => steps(t).some((x) => x.startsWith(`${NAMES[order[i]]} `) && / works on it$/.test(x)) || steps(t).join(' | '));
      await check(`${NAMES[order[i]]} (turn ${i + 1}) knows all that was said`, () => words.slice(0, i).every((w) => (t.answer ?? '').includes(w)) || `${t.answer} ${JSON.stringify(t.result)}`);
    }
    await k.sideTab('Session');
    await check('the card names the agent of now', async () => (await k.w.locator('aside.details').innerText()).includes(`Agent: ${NAMES[k.agent]}`));
    await k.w.locator('.turn').nth(1).getByRole('button', { name: 'Discard', exact: true }).click();
    await k.w.locator('.modal.ask').last().getByRole('button', { name: 'Discard', exact: true }).click();
    await k.toast(/^Discarded: /);
    await check('the change of the second agent is put back', () => k.fileOf('src/ikinci.js') === undefined);
  });
}

cell('The agent is not changed while a turn runs (said, the choice stays); the model chosen in the middle of the conversation is the next turn\'s, and it remembers', ['session-agent-switch', 'session-model-pick', 'session-turn-model-line', 'session-card-usage', 'session-model-auto'], async (k, check) => {
  clean(k);
  const g = gate();
  plays(k, { 'BAŞLA': ({ step }) => (step ? say('İlk bitti.') : { ...read('README.md'), after: g.p }), 'MODEL İKİ': ({ all }) => say(/ANANAS/.test(all) ? 'Kelimeyi biliyorum.' : 'UNUTTUM') });
  const id = await k.start('BAŞLA: kelime ANANAS');
  await k.until(() => k.asked.length > 0, 'the agent at work');
  const sel = k.w.getByLabel('Agent', { exact: true });
  await check('the agent\'s list is closed, and says why', async () => ((await sel.isDisabled()) && /can be changed when the turn ends/.test(await sel.getAttribute('title'))) || `${await sel.isDisabled()} ${await sel.getAttribute('title')}`);
  const first = k.asked[0].model;
  const next = first === 'alfa' ? 'beta' : 'alfa';
  await k.w.getByRole('button', { name: 'Model', exact: true }).click();
  const dlg = k.w.getByRole('dialog', { name: 'Choose the model' });
  await dlg.locator(`.pickrow[data-model="${next}"]`).click();
  await k.toast(new RegExp(`From the next task on: ${next}`));
  g.open();
  await drive(k, id);
  await check('the turn that runs stays on its model', () => [...new Set(k.asked.map((a) => a.model))].join() === first || k.asked.map((a) => a.model).join());
  const mark = k.asked.length;
  await k.send('MODEL İKİ: hangi kelime?');
  await k.until(async () => (await k.session(id)).turns.length === 2, 'the next turn');
  const { s } = await drive(k, id);
  await check('the next turn is on the chosen one (the server\'s log)', () => k.asked.slice(mark).every((a) => a.model === next) && k.asked.length > mark || k.asked.slice(mark).map((a) => a.model).join());
  await check('the line under it names it', async () => (await turnOf(k).locator('.meta').innerText()).includes(next));
  await check('the log says it was the person\'s choice', () => /your choice/.test(steps(s.turns[1]).join(' ')) || steps(s.turns[1]).join(' | '));
  await check('the agent remembers', () => s.turns[1].answer === 'Kelimeyi biliyorum.' || s.turns[1].answer);
  // back to Auto
  await k.w.getByRole('button', { name: 'Model', exact: true }).click();
  await dlg.locator('.pickrow[data-model="auto"]').click();
  await check('back on Auto', async () => { await k.toast(/From the next task on: Auto\./); return !(await k.session(id)).model || (await k.session(id)).model; });
});

// ---------------------------------------------------------------- Stop at every moment

/** Stop, pressed in the window; how long until the turn is over, and the session then */
async function stop(k, id, ms = 30_000) {
  const t0 = Date.now();
  await k.w.locator('.activity').getByRole('button', { name: 'Stop', exact: true }).click();
  const at = await k.w.locator('.activity').innerText({ timeout: T(1000) }).catch(() => '');
  const s = await k.ended(id, ms);
  return { s, ms: Date.now() - t0, at };
}
const MOMENTS = {
  'the model thinks': { play: () => ({ content: '', delayMs: 60_000 }), when: (k) => k.asked.length > 0 },
  'the answer comes': { play: () => say('uzun bir cevap '.repeat(400), { chunkMs: 100 }), when: async (k, id) => ((await k.call('sessions.stream', { id })).text ?? '').length > 20, answer: true },
  'a command runs': { play: ({ step }) => (step ? say('bitti') : run('node -e "setTimeout(() => require(\'fs\').writeFileSync(\'gec.txt\', \'x\'), 300000)"')), allow: true, when: async (k, id) => { await wait(1500); return !(await k.session(id)).ask; } },
  'a command runs that does not listen': { play: ({ step }) => (step ? say('bitti') : run('trap "" TERM INT HUP; for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do sleep 1; done; echo bitti > gec.txt')), allow: true, when: async (k, id) => { await wait(1500); return !(await k.session(id)).ask; } },
  'it asks before a command': { play: ({ step }) => (step ? say('bitti') : run('echo a > gec.txt')), when: async (k, id) => !!(await k.session(id)).ask },
  'it asks a question': { play: ({ step }) => (step ? say('bitti') : askPerson('Hangi renk?', ['Mavi', 'Yeşil'])), when: async (k, id) => !!(await k.session(id)).ask },
  'files are changed already': { play: ({ step }) => [write('src/yari.js', 'yarım\n'), { content: '', delayMs: 60_000 }][step], when: (k) => k.asked.some((a) => a.step === 1), files: ['src/yari.js'] },
  'the agent starts': { play: () => say('bitti'), at: 0 },
};
for (const [moment, m] of Object.entries(MOMENTS)) {
  cell(`Stop while ${moment}: over in about 5 s, no program of it is left, it is not done later, the next message goes on`, ['session-stop', 'session-activity-row', ...(m.files ? ['session-discard-turn'] : [])], async (k, check) => {
    clean(k);
    await askBefore(k, 'ask-commands');
    plays(k, { 'UZUN İŞ': m.play, 'DEVAM': ({ all }) => say(/UZUN İŞ/.test(all) ? 'Önceki mesajı biliyorum.' : 'UNUTTUM') });
    const id = await k.start('UZUN İŞ yap, kelime ANANAS');
    if (m.allow) await k.answer('Allow');
    if (m.when) await k.until(() => m.when(k, id), `the moment: ${moment}`, 40_000);
    else await k.w.locator('.activity').waitFor({ timeout: T(10_000) });
    const r = await stop(k, id);
    await check('over in about 5 s', () => r.ms < T(9000) || `${r.ms} ms`);
    await check('marked stopped, and said', async () => (r.s.status === 'stopped' && /Stopped: stopped by you/.test(await turnOf(k).locator('.result').innerText())) || `${r.s.status} ${await k.says()}`);
    await check('nothing asks any more', async () => (await k.asks().count()) === 0);
    if (m.answer) await check('what was said until then stays', () => (r.s.turns[0].answer ?? '').startsWith('uzun bir cevap') || JSON.stringify(r.s.turns[0].answer));
    if (m.files) {
      await check('what it changed is said, with Discard', async () => { await turnOf(k).getByRole('button', { name: 'Discard', exact: true }).waitFor({ timeout: T(20_000) }); const t = await turnOf(k).locator('.result').innerText(); return /1 file, \+1 \/ −0 lines changed in your folder before that/.test(t) || t; });
      await turnOf(k).getByRole('button', { name: 'Discard', exact: true }).click();
      await k.w.locator('.modal.ask').last().getByRole('button', { name: 'Discard', exact: true }).click();
      await k.toast(/^Discarded: /);
      await check('put back', () => k.fileOf('src/yari.js') === undefined);
    }
    if (m.allow) {
      await k.until(() => !programsRunning('gec.txt').length, 'the command to end', 12_000).catch(() => undefined);
      await check('the command is ended with it', () => !programsRunning('gec.txt').length || programsRunning('gec.txt').join(' || '));
    }
    await k.send('DEVAM: ne demiştim?');
    await k.until(async () => (await k.session(id)).turns.length === 2, 'the next turn');
    const n = await drive(k, id, () => 'Reject');
    await check('the next message works, and the earlier one is known', () => n.s.turns[1].answer === 'Önceki mesajı biliyorum.' || `${n.s.turns[1].answer} ${JSON.stringify(n.s.turns[1].result)}`);
    await check('the stopped step was not done after all', () => k.fileOf('gec.txt') === undefined);
  });
}
/** commands of this cell that still run, by a word in them */
function programsRunning(word) {
  return readdirSync('/proc').filter((d) => /^\d+$/.test(d)).flatMap((d) => { try { const c = readFileSync(`/proc/${d}/cmdline`, 'utf8').replaceAll('\0', ' '); return c.includes(word) && !c.includes('cells.mjs') && !/opencode|qwen|claude/i.test(c.split(' ')[0]) ? [`${d} ${c.slice(0, 160)}`] : []; } catch { return []; } });
}

// ---------------------------------------------------------------- messages that wait, commands with /

cell('Messages written while it works wait in their order and are the next turn; one written while it asks waits too; after Stop they come back into the box', ['session-message-while-working', 'session-message-back-in-box', 'session-ask-write-instead'], async (k, check) => {
  clean(k);
  const g = gate();
  plays(k, { 'BİRİNCİ': ({ step }) => [{ ...read('README.md'), after: g.p }, askPerson('Devam mı?', ['Evet', 'Hayır'])][step] ?? say('Birinci bitti.'), 'ikinci': ({ user }) => say(`Aldım: ${['ikinci', 'üçüncü', 'dördüncü'].filter((x) => user.includes(x)).join(' ')}`), 'TAKIL': () => ({ content: '', delayMs: 60_000 }) });
  const id = await k.start('BİRİNCİ iş');
  await k.until(() => k.asked.length > 0, 'the agent at work');
  await k.send('ikinci mesaj');
  await k.send('üçüncü mesaj');
  const pend = k.w.locator('[data-pending]');
  await check('both wait, as written, under the turn', async () => { const t = await pend.innerText(); return (/ikinci mesaj/.test(t) && /üçüncü mesaj/.test(t) && /Waiting/.test(t)) || t; });
  await check('the box is empty', async () => (await k.w.getByLabel('Message').inputValue()) === '');
  g.open();
  await k.asks().waitFor({ timeout: T(40_000) });
  await k.w.getByLabel('Your answer').press('Escape');
  await k.send('dördüncü mesaj');
  await check('the question is still open', async () => !!(await k.session(id)).ask);
  await k.asks().getByRole('button', { name: 'Evet' }).click();
  await k.until(async () => (await k.session(id)).turns.length === 2, 'the next turn');
  const { s } = await drive(k, id);
  await check('one turn with all of them, in order', () => s.turns.length === 2 && s.turns[1].answer === 'Aldım: ikinci üçüncü dördüncü' && /ikinci[^]*üçüncü[^]*dördüncü/.test(s.turns[1].text) || `${s.turns.length} turns; ${s.turns[1]?.answer}; ${s.turns[1]?.text}`);
  // Stop with a message waiting: back in the box, before what was typed meanwhile
  await k.send('TAKIL');
  await k.until(() => k.asked.at(-1)?.user.includes('TAKIL'), 'the third turn');
  await k.send('bekleyen');
  await k.w.getByLabel('Message').fill('yarım kalan');
  await stop(k, id);
  await check('it is in the box again, before what was typed', async () => { const v = await k.until(async () => { const x = await k.w.getByLabel('Message').inputValue(); return /bekleyen/.test(x) && x; }, 'the message in the box', 8000); return /^bekleyen\s+yarım kalan$/.test(v) || v; });
  await check('and not a turn', async () => (await k.session(id)).turns.length === 3);
  await k.w.getByLabel('Message').fill('');
});

cell('/clear: the agent knows nothing of before, the turns stay; with words under it they are the next turn; while it works; as the first message; an unknown /word is a message', ['session-slash-command', 'session-card-usage'], async (k, check) => {
  clean(k);
  const g = gate();
  plays(k, { 'KELİME': [say('Tamam, ezberledim.')], 'HANGİSİ': ({ all }) => say(/ANANAS/.test(all) ? 'ANANAS biliyorum' : 'hiçbirini bilmiyorum'), 'SÜRÜYOR': () => ({ ...say('Sürdü.'), after: g.p }), '/bilinmeyen': [say('Bu bir mesaj.')], 'MERHABA': [say('Merhaba.')] });
  const id = await k.start('KELİME: ANANAS');
  await drive(k, id);
  const next = async (t, n, go = true) => { await k.send(t); if (go) { await k.until(async () => (await k.session(id)).turns.length >= n, `turn ${n}`); return (await drive(k, id)).s; } };
  // (OpenCode has no such command over ACP: there it is a message like any other – Kurultay's list does not offer it)
  const has = k.agent !== 'opencode';
  let s = await next('/clear', 2);
  await check(has ? 'the log says the conversation starts anew' : 'OpenCode: a turn that ends', () => (has ? /the conversation starts anew/.test(steps(s.turns[1]).join('|')) : !!s.turns[1].result) || steps(s.turns[1]).join(' | '));
  if (has) await check('no model was asked for it', () => !k.asked.some((a) => a.user.trim() === '/clear') || k.asked.map((a) => a.user.slice(-60)).join(' | '));
  s = await next('HANGİSİ?', 3);
  if (has) await check('nothing of before is known', () => s.turns[2].answer === 'hiçbirini bilmiyorum' || s.turns[2].answer);
  await check('the turns before stay on the screen', async () => /KELİME: ANANAS/.test(await k.w.locator('.turns').innerText()) && (await k.w.locator('.turn').count()) === 3);
  if (has) {
    await next('KELİME: ANANAS', 4);
    s = await next('/clear\nHANGİSİ şimdi?', 6);
    await check('/clear with words under it: two turns, the words are the next one', () => (s.turns.length === 6 && s.turns[4].text.trim() === '/clear' && s.turns[5].answer === 'hiçbirini bilmiyorum') || s.turns.slice(4).map((t) => `${t.text} → ${t.answer}`).join(' | '));
    await next('KELİME: ANANAS', 7);
    await next('SÜRÜYOR', 8, false);
    await k.until(() => k.asked.at(-1)?.user.includes('SÜRÜYOR'), 'the turn at work');
    await k.send('/clear');
    await k.send('HANGİSİ sonra?');
    g.open();
    await k.until(async () => (await k.session(id)).turns.length === 10, 'the two turns after', 40_000);
    s = (await drive(k, id)).s;
    await check('/clear written while it works: a turn of its own, then the words', () => (s.turns[8].text.trim() === '/clear' && s.turns[9].answer === 'hiçbirini bilmiyorum') || s.turns.slice(7).map((t) => `${t.text} → ${t.answer}`).join(' | '));
  }
  const n = s.turns.length;
  s = await next('/bilinmeyen bir şey', n + 1);
  await check('an unknown /word is a message', () => s.turns.at(-1).answer === 'Bu bir mesaj.' || `${s.turns.at(-1).answer} ${JSON.stringify(s.turns.at(-1).result)}`);
  const two = await k.start('/clear');
  await drive(k, two);
  await k.send('MERHABA');
  await k.until(async () => (await k.session(two)).turns.length === 2, 'the second turn');
  const t = (await drive(k, two)).s;
  await check('/clear as the first message, then one that works', () => t.turns[1].answer === 'Merhaba.' || t.turns.map((x) => `${x.text} → ${x.answer} ${x.result?.error ?? ''}`).join(' | '));
});

cell('A command of the project (/gemi adı) and /compact', ['session-slash-command', 'session-context-shortened'], async (k, check) => {
  clean(k);
  const dir = { opencode: '.opencode/command', qwen: '.qwen/commands', claude: '.claude/commands' }[k.agent];
  mkdirSync(join(k.project, dir), { recursive: true });
  const ph = k.agent === 'qwen' ? '{{args}}' : '$ARGUMENTS';
  writeFileSync(join(k.project, dir, 'gemi.md'), `---\ndescription: gemi\n---\nGEMİ KOMUTU: ${ph} için iskelet kur.\n`);
  plays(k, { 'GEMİ KOMUTU': ({ user }) => say(`Komut geldi: ${/GEMİ KOMUTU: (.*) için/.exec(user)?.[1]}`), 'KELİME': [say('ezberledim')], 'NEYDİ': ({ all }) => say(/The work so far\.|ANANAS/.test(all) ? 'biliyorum' : 'bilmiyorum') });
  const id = await k.start('/gemi yelkenli');
  const a = (await drive(k, id)).s;
  await check('as the first message of a session the command of the project is done with its words', () => a.turns[0].answer === 'Komut geldi: yelkenli' || `the model was asked: …${k.asked.at(-1)?.user.slice(-160)}`);
  await k.send('/gemi sandal');
  await k.until(async () => (await k.session(id)).turns.length === 2, 'the next turn');
  const a2 = (await drive(k, id)).s;
  await check('… and as a later one', () => a2.turns[1].answer === 'Komut geldi: sandal' || `the model was asked: …${k.asked.at(-1)?.user.slice(-160)}`);
  await k.send('KELİME: ANANAS');
  await k.until(async () => (await k.session(id)).turns.length === 3, 'the next turn');
  await drive(k, id);
  await k.send('/compact');
  await k.until(async () => (await k.session(id)).turns.length === 4, 'the next turn');
  const c = (await drive(k, id)).s;
  await check('/compact ends well, in words', () => ['answered', 'done'].includes(c.turns[3].result?.status) && !/summary of the conversation so far|<summary>/i.test(c.turns[3].answer ?? '') || JSON.stringify([c.turns[3].answer, c.turns[3].result]));
  await k.send('NEYDİ?');
  await k.until(async () => (await k.session(id)).turns.length === 5, 'the next turn');
  const d = (await drive(k, id)).s;
  await check('it still knows', () => d.turns[4].answer === 'biliyorum' || d.turns[4].answer);
  rmSync(join(k.project, dir.split('/')[0]), { recursive: true, force: true });
});

// ---------------------------------------------------------------- folders, several sessions

/** a second project of the person, a clone of the same server */
async function another(k, name) {
  const dir = join(outside('kit-more-'), name);
  git(k.project, 'clone', '-q', k.project, dir);
  git(dir, 'config', 'user.name', 'Deniz Test');
  git(dir, 'config', 'user.email', 'deniz@corp.local');
  await k.call('projects.add', { path: dir });
  return dir;
}
/** a session of any folder, in the window */
async function startIn(k, dir, text, agent) {
  // (a project added beside the window is in the box as soon as the window has read its list again)
  const there = () => k.w.waitForFunction((n) => document.querySelector('select[aria-label="Project"]')?.value === n, dir, { timeout: T(3000) }).then(() => true, () => false);
  for (let i = 0; i < 6; i++) {
    await k.go('#/settings/agents');
    await k.w.getByLabel('Ask before', { exact: true }).waitFor({ timeout: T(20_000) });
    await k.go(`#/new/${encodeURIComponent(dir)}`);
    if (await there()) break;
  }
  if (agent) await k.w.getByLabel('Agent', { exact: true }).selectOption(agent);
  await k.w.getByLabel('Message').fill(text);
  await k.w.getByRole('button', { name: 'Send' }).click();
  await k.w.waitForFunction(() => location.hash.startsWith('#/s/'));
  return decodeURIComponent(await k.sid());
}

cell('Two sessions in one folder, the second with another agent: it waits and says so; each shows its own change, Discard takes only that; Stop while it waits', ['session-same-folder', 'session-sidebar-state'], async (k, check) => {
  clean(k);
  const g = gate();
  plays(k, { 'BİR': ({ step }) => (step ? say('bir bitti') : { ...write('src/bir.js', 'bir\n'), after: g.p }), 'İKİ': [write('src/iki.js', 'iki\n')], 'ÜÇ': [write('src/uc.js', 'üç\n')] });
  const one = await k.start('BİR yap');
  await k.until(() => k.asked.length > 0, 'the first at work');
  const two = await k.start('İKİ yap', { agent: AGENTS[(AGENTS.indexOf(k.agent) + 1) % 3] });
  await check('the second says why it waits', async () => { await k.w.getByText(/another session works in this folder – this turn starts when it is done/i).first().waitFor({ timeout: T(20_000), state: 'attached' }); return true; });
  const three = await k.start('ÜÇ yap');
  await k.w.getByText(/another session works in this folder/i).first().waitFor({ timeout: T(20_000), state: 'attached' });
  const r = await stop(k, three);
  await check('Stop while it waits: over at once', () => (r.ms < T(4000) && r.s.status === 'stopped') || `${r.ms} ms ${r.s.status}`);
  await check('nothing of the second yet', () => k.fileOf('src/iki.js') === undefined);
  g.open();
  const s1 = await k.ended(one);
  const s2 = await k.ended(two);
  await check('each turn has its own change only', () => s1.turns[0].result.files.map((f) => f.path).join() === 'src/bir.js' && s2.turns[0].result.files.map((f) => f.path).join() === 'src/iki.js' || JSON.stringify([s1.turns[0].result, s2.turns[0].result]));
  await k.go(`#/s/${one}`);
  await turnOf(k).getByRole('button', { name: 'Discard', exact: true }).click();
  await k.w.locator('.modal.ask').last().getByRole('button', { name: 'Discard', exact: true }).click();
  await k.toast(/^Discarded: /);
  await check('Discard of the first leaves the second\'s', () => k.fileOf('src/bir.js') === undefined && k.fileOf('src/iki.js') === 'iki\n' && k.fileOf('src/uc.js') === undefined || git(k.project, 'status', '--short'));
});

cell('The three agents at once in three projects: each on its steps, nothing mixed, all marks in the sidebar', ['session-parallel-projects', 'session-model-auto', 'session-turn-model-line'], async (k, check) => {
  clean(k);
  const g = gate();
  const dirs = [k.project, await another(k, 'ikinci'), await another(k, 'ucuncu')];
  plays(k, Object.fromEntries(AGENTS.map((a, i) => [`İŞ-${a}`, ({ step }) => [write(`${a}.txt`, `${a}\n`), { ...read('README.md'), after: g.p }][step] ?? say(`${a} bitti`)])));
  const ids = [];
  for (const [i, a] of AGENTS.entries()) ids.push(await startIn(k, dirs[i], `İŞ-${a}`, a));
  await k.until(() => AGENTS.every((a) => k.asked.some((x) => x.user.includes(`İŞ-${a}`) && x.step === 1)), 'all three at their second step', 60_000);
  await check('three run', async () => (await Promise.all(ids.map((id) => k.session(id)))).every((s) => s.running));
  await check('the sidebar has a running mark for each', async () => { const m = await Promise.all(ids.map((id) => sideMark(k, id))); return m.every((x) => /run|work/i.test(x)) || m.join(' | '); });
  await check('Auto takes the free model for the second', () => new Set(k.asked.filter((a) => a.step === 1).map((a) => a.model)).size === 2 || k.asked.map((a) => a.model).join());
  for (const id of [...ids, ids[0]]) { await k.go(`#/s/${id}`); await turnOf(k).waitFor(); }
  g.open();
  for (const [i, a] of AGENTS.entries()) {
    const s = await k.ended(ids[i]);
    await check(`${a}: its own work, its own answer`, () => (s.turns[0].answer === `${a} bitti` && s.turns[0].result.files.map((f) => f.path).join() === `${a}.txt` && existsSync(join(dirs[i], `${a}.txt`))) || JSON.stringify([s.turns[0].answer, s.turns[0].result]));
    await check(`${a}: nothing of the others in its log`, () => !AGENTS.filter((x) => x !== a).some((x) => logOf(s.turns[0]).includes(`${x}.txt`)));
  }
});

// ---------------------------------------------------------------- closed, killed, taken up again

cell('The app closed while idle, while it asks and with a message waiting: the sessions are there, what it changed can be discarded, the agent remembers', ['session-resume-app-restart', 'session-message-back-in-box', 'session-discard-turn', 'session-resume-idle'], async (k, check) => {
  clean(k);
  plays(k, { 'KELİME': [say('ezberledim')], 'NEYDİ': ({ all }) => say(/ANANAS/.test(all) ? 'ANANAS' : 'bilmiyorum'), 'YARIM': ({ step }) => [write('src/yarim.js', 'y\n'), askPerson('Devam mı?', ['Evet', 'Hayır'])][step] ?? say('bitti') });
  const idle = await k.start('KELİME: ANANAS');
  await drive(k, idle);
  const asks = await k.start('YARIM iş, kelime ANANAS');
  await k.asks().waitFor({ timeout: T(60_000) });
  await k.w.getByLabel('Your answer').press('Escape');
  await k.send('bekleyen mesaj');
  await k.again();
  await k.until(() => !programsIn(k.project).length, 'the programs of the closed app to end', 10_000).catch(() => undefined);
  await check('no agent of the closed app is left', () => !programsIn(k.project).length || programsIn(k.project).join());
  await k.go(`#/s/${asks}`);
  await turnOf(k).waitFor({ timeout: T(20_000) });
  await check('it says that the app was closed', async () => { await turnOf(k).locator('.result').getByText(/Stopped: Kurultay was closed/).waitFor({ timeout: T(20_000) }); return true; });
  await check('the waiting message is in the box', async () => { const v = await k.until(async () => (await k.w.getByLabel('Message').inputValue()) || undefined, 'the box', 8000); return v === 'bekleyen mesaj' || v; });
  await turnOf(k).getByRole('button', { name: 'Discard', exact: true }).click({ timeout: T(20_000) });
  await k.w.locator('.modal.ask').last().getByRole('button', { name: 'Discard', exact: true }).click();
  await k.toast(/^Discarded: /);
  await check('what it had changed is put back', () => k.fileOf('src/yarim.js') === undefined);
  await k.w.getByLabel('Message').fill('');
  await k.send('NEYDİ kelime?');
  await k.until(async () => (await k.session(asks)).turns.length === 2, 'the next turn');
  const a = (await drive(k, asks)).s;
  await check('the one that asked goes on and remembers', () => a.turns[1].answer === 'ANANAS' || `${a.turns[1].answer} ${JSON.stringify(a.turns[1].result)}`);
  await k.go(`#/s/${idle}`);
  await k.w.getByText('KELİME: ANANAS').first().waitFor();
  await k.send('NEYDİ kelime?');
  await k.until(async () => (await k.session(idle)).turns.length === 2, 'the next turn');
  const b = (await drive(k, idle)).s;
  await check('the idle one goes on with the same conversation', () => b.turns[1].answer === 'ANANAS' && !/could not resume/.test(logOf(b.turns[1])) || `${b.turns[1].answer} ${steps(b.turns[1]).join(' | ')}`);
}, true);

cell('The core killed in the middle of a turn: it comes back by itself, says what happened, the change can be discarded, no agent is left, the next message works', ['session-resume-app-restart', 'session-turn-failed'], async (k, check) => {
  clean(k);
  plays(k, { 'YARIM': ({ step }) => [write('src/yarim.js', 'y\n'), { content: '', delayMs: 60_000 }][step], 'NEYDİ': ({ all }) => say(/ANANAS/.test(all) ? 'ANANAS' : 'bilmiyorum') });
  const id = await k.start('YARIM iş, kelime ANANAS');
  await k.until(() => k.asked.some((a) => a.step === 1), 'the second step');
  const was = programsIn(k.project);
  const { pid } = await k.call('host.info');
  process.kill(pid, 'SIGKILL');
  await k.until(async () => { const i = await k.call('host.info').catch(() => undefined); return i?.pid && i.pid !== pid; }, 'the core to come back', 30_000);
  await check('the open session shows by itself that the turn is over, with why – not "works on it …" with a running clock', async () => (await turnOf(k).locator('.result').getByText(/Kurultay was closed while it worked/).waitFor({ timeout: T(12_000) }).then(() => true, () => false)) || (await k.says()).slice(0, 500));
  await k.go('#/new');
  await k.go(`#/s/${id}`);
  await check('opened again it says so', async () => { await turnOf(k).locator('.result').getByText(/Kurultay was closed while it worked/).waitFor({ timeout: T(12_000) }); return true; });
  await check('the agent of the killed core is gone', async () => { const left = () => was.filter((p) => { try { process.kill(p, 0); return true; } catch { return false; } }); await k.until(() => !left().length, 'their end', 15_000).catch(() => undefined); return !left().length || `still there: ${left().join()}`; });
  await check('the steps it had done are still in its log', async () => { const l = logOf((await k.session(id)).turns[0]); return /yarim\.js/.test(l) || `the log: ${l || 'empty'}`; });
  const back = turnOf(k).getByRole('button', { name: 'Discard', exact: true });
  const there = await back.waitFor({ timeout: T(20_000) }).then(() => true, () => false);
  await check('what it had changed in the folder is found, with Discard', () => there || `src/yarim.js is ${k.fileOf('src/yarim.js') === undefined ? 'not ' : ''}in the folder; the turn: ${readFileSync(join(k.home, 'sessions', `${id}.json`), 'utf8').slice(0, 700)}`);
  if (there) {
    await back.click();
    await k.w.locator('.modal.ask').last().getByRole('button', { name: 'Discard', exact: true }).click();
    await k.toast(/^Discarded: /);
    await check('put back', () => k.fileOf('src/yarim.js') === undefined);
  }
  await k.send('NEYDİ kelime?');
  await k.until(async () => (await k.session(id)).turns.length === 2, 'the next turn');
  const s = (await drive(k, id)).s;
  await check('the next message works and the agent remembers', () => s.turns[1].answer === 'ANANAS' || `${s.turns[1].answer} ${JSON.stringify(s.turns[1].result)} ${steps(s.turns[1]).join(' | ')}`);
}, true);

// ---------------------------------------------------------------- what comes with a message

/** a file chosen with + › File */
async function attach(k, ...paths) {
  await k.w.locator('.composer').getByRole('button', { name: 'Add', exact: true }).click();
  const [chooser] = await Promise.all([k.w.waitForEvent('filechooser', { timeout: T(10_000) }), k.w.getByRole('menuitem', { name: /^File/ }).click()]);
  await chooser.setFiles(paths);
  await k.until(async () => (await k.w.locator('.composer .fchip[aria-busy="true"]').count()) === 0 && (await k.w.locator('.composer .fchip').count()) >= paths.length, 'the files are read', 20_000);
}

cell('A picture and a document with a message, and a picture as the answer to a question: the model gets the picture, the agent reads the document unasked; another agent and a restart still have them; a model that sees none is said', ['session-box-files', 'session-picture-not-seen', 'session-ask-question', 'session-agent-switch', 'session-resume-app-restart'], async (k, check) => {
  clean(k);
  const { file } = await import(join(repo, 'dist', 'test', 'attachment-files.js'));
  const png = file('picture.png');
  const doc = join(outside('kit-doc-'), 'liste.txt');
  writeFileSync(doc, 'Alışveriş\nİKİ-ELMA\n');
  plays(k, { 'DOSYALAR': ({ step, user }) => { const p = /path="([^"]*liste[^"]*)"|(\/\S*liste[^\s"<>]*)/.exec(user); return step || /İKİ-ELMA/.test(user) ? say('Okudum.') : p ? read(p[1] ?? p[2]) : say(`dosya yok: ${user.slice(0, 200)}`); }, 'SOR': ({ step }) => (step ? say('Cevap geldi.') : askPerson('Hangisi?', ['Bu', 'Şu'])), 'GÖRÜYOR': ({ images, all }) => say(`${images.length} resim ${/İKİ-ELMA/.test(all) ? 'liste var' : 'liste yok'}`) });
  const id = await k.start('DOSYALAR bak', { before: () => attach(k, png, doc) });
  const a = await drive(k, id);
  await check('the chips stand under the message', async () => (await turnOf(k).locator('.bubble .fchip').count()) === 2 || turnOf(k).locator('.bubble').innerText());
  await check('the model got the picture', () => k.asked.some((x) => x.images.length === 1) || k.asked.map((x) => x.images.length).join());
  await check('the document is known to it, nothing was asked', () => (a.seen.length === 0 && k.asked.some((x) => /İKİ-ELMA/.test(x.all))) || `${a.seen.join(' || ')} ${a.s.turns[0].answer}`);
  await check('nothing of it in the project', () => !git(k.project, 'status', '--short') || git(k.project, 'status', '--short'));
  await k.send('SOR');
  await k.asks().waitFor({ timeout: T(40_000) });
  await attach(k, png);
  await k.w.getByLabel('Your answer').fill('resimdeki');
  await k.w.getByLabel('Your answer').press('Enter');
  await k.ended(id);
  await check('the answer\'s picture reached the model', () => k.asked.some((x) => x.user.includes('SOR') && x.step && /resimdeki/.test(x.all) && x.images.length >= 1) || JSON.stringify(k.asked.slice(-2).map((x) => [x.step, x.last.slice(0, 200), x.images.length])));
  // another agent
  const other = AGENTS[(AGENTS.indexOf(k.agent) + 1) % 3];
  await k.w.getByLabel('Agent', { exact: true }).selectOption(other);
  await k.toast(/From the next task on/);
  await k.send('GÖRÜYOR musun?');
  await k.until(async () => (await k.session(id)).turns.length === 3, 'the next turn');
  const b = await drive(k, id);
  await check(`${NAMES[other]} has the pictures of before`, () => /^[12] resim/.test(b.s.turns[2].answer ?? '') || b.s.turns[2].answer);
  await k.w.getByLabel('Agent', { exact: true }).selectOption(k.agent);
  await k.toast(new RegExp(`From the next task on: ${NAMES[k.agent]}`));
  await k.send('GÖRÜYOR musun yine?');
  await k.until(async () => (await k.session(id)).turns.length === 4, 'the next turn');
  await drive(k, id);
  await k.again();
  await k.go(`#/s/${id}`);
  await turnOf(k).waitFor({ timeout: T(20_000) });
  await k.send('GÖRÜYOR musun hâlâ?');
  await k.until(async () => (await k.session(id)).turns.length === 5, 'the next turn');
  const c = await drive(k, id);
  await check('after a restart the pictures are still seen', () => /^[12] resim/.test(c.s.turns[4].answer ?? '') || c.s.turns[4].answer);
  // a model that sees none, chosen by name
  await k.w.getByRole('button', { name: 'Model', exact: true }).click();
  await k.w.getByRole('dialog', { name: 'Choose the model' }).locator('.pickrow[data-model="beta"]').click();
  await attach(k, png);
  await check('said before it is sent', async () => { const t = await k.until(async () => (await k.w.locator('.composer .fwarn').innerText()) || undefined, 'the warning', 8000); return /beta does not see pictures/.test(t) || t; });
  await k.send('GÖRÜYOR musun bunu?');
  await k.until(async () => (await k.session(id)).turns.length === 6, 'the next turn');
  const d = await drive(k, id);
  await check('and under the message', async () => /beta did not get the picture/.test(await turnOf(k).innerText()) || turnOf(k).innerText());
  await check('true for what the model got', () => /^0 resim/.test(d.s.turns[5].answer ?? '') || d.s.turns[5].answer);
}, true);

cell('A skill named with $ in the message: the list, its name in the text, the agent gets all of it, SKILLS USED; a skill the agent writes goes to Kurultay\'s skills, unasked', ['session-box-skills', 'session-agent-skill-written', 'session-card-project'], async (k, check) => {
  clean(k);
  const own = { opencode: '.opencode/skills', qwen: '.qwen/skills', claude: '.claude/skills' }[k.agent];
  mkdirSync(join(k.home, 'skills', 'surum-notu'), { recursive: true });
  writeFileSync(join(k.home, 'skills', 'surum-notu', 'SKILL.md'), '---\nname: surum-notu\ndescription: Sürüm notu yazar\n---\nKURAL-YEDİ: her satır bir tarihle başlar.\n');
  plays(k, { 'surum-notu': ({ all }) => say(/KURAL-YEDİ/.test(all) ? 'Kuralı biliyorum.' : 'KURALI BİLMİYORUM'), 'BECERİ YAZ': ({ step, all }) => { const dir = /Skills you write[^]*?(\/[^\s`"]*skills)/.exec(all)?.[1]; return [dir ? write(`${dir}/derleme/SKILL.md`, '---\nname: derleme\ndescription: Derler\n---\nnpm run build\n') : undefined, write(`${own}/kendi-yeri/SKILL.md`, '---\nname: kendi-yeri\ndescription: Kendi yeri\n---\nx\n')].filter(Boolean)[step] ?? say(`Yazıldı ${dir}`); } });
  const id = await k.start('notu hazırla', { before: async () => {
    await k.w.getByLabel('Message').click();
    await k.w.keyboard.type('Bunu $suru');
    await check('the list shows it while one types', async () => { await k.w.getByRole('option', { name: /surum-notu/ }).or(k.w.locator('[role=listbox] , .gmenu, .skpop').getByText(/surum-notu/)).first().waitFor({ timeout: T(8000) }); return true; });
    await k.w.keyboard.press('Enter');
    await check('Enter puts its name in the text', async () => /^Bunu \$surum-notu\s*$/.test(await k.w.getByLabel('Message').inputValue()) || k.w.getByLabel('Message').inputValue());
  } });
  void id;
  const sid = decodeURIComponent(await k.sid());
  await drive(k, sid);
  await k.send('Bunu $surum-notu ile yaz');
  await k.until(async () => (await k.session(sid)).turns.length === 2, 'the next turn');
  const a = await drive(k, sid);
  await check('the agent has the whole skill', () => a.s.turns[1].answer === 'Kuralı biliyorum.' || a.s.turns[1].answer);
  await k.sideTab('Session');
  await check('SKILLS USED names it', async () => { const t = await k.w.locator('aside.details').innerText(); return /SKILLS USED\s+[^]*surum-notu/i.test(t) || t.slice(-300); });
  await k.send('BECERİ YAZ');
  await k.until(async () => (await k.session(sid)).turns.length === 3, 'the next turn');
  const b = await drive(k, sid, () => 'Allow');
  // (a file in .claude or .opencode is one the agent has its settings from: an edit there is asked, as every such one)
  await check('writing a skill into Kurultay\'s skills is not asked', () => !b.seen.some((w) => /derleme/.test(w)) && b.seen.length === (k.agent === 'qwen' ? 0 : 1) || b.seen.join(' || '));
  const all = (await k.call('skills.all')).skills.map((x) => x.name);
  await check('both are in Kurultay\'s skills', () => ['derleme', 'kendi-yeri'].every((n) => all.includes(n)) || `${all.join()} ${b.s.turns[2].answer} ${steps(b.s.turns[2]).join(' | ')}`);
  await check('nothing of it in the project', () => !git(k.project, 'status', '--short', '-uall') || git(k.project, 'status', '--short', '-uall'));
  rmSync(join(k.home, 'skills', 'surum-notu'), { recursive: true, force: true });
});

// ---------------------------------------------------------------- a turn that ends badly, a model that does not answer

cell('A turn that ends badly says why, and the next message works: an empty answer, only thoughts, a tool call written as text, the program of the agent gone', ['session-turn-failed'], async (k, check) => {
  clean(k);
  const WRITTEN = { content: `<tool_call>${JSON.stringify({ name: { opencode: 'write', qwen: 'write_file', claude: 'Write' }[k.agent], arguments: { [k.agent === 'opencode' ? 'path' : 'file_path']: join(k.project, 'x.txt'), content: 'x' } })}</tool_call>` };
  plays(k, {
    'BOŞ': () => ({ content: '' }), 'DÜŞÜNÜR': () => ({ content: '', thinks: Promise.resolve() }),
    // (a model server that leaves the thoughts in the answer, as many of one's own do)
    'İÇİNDE': () => say('<think>Bunu kimse görmemeli.</think>Cevap bu.'),
    'YAZIYLA': () => WRITTEN,
    'ÖLÜR': ({ step }) => (step ? call('crash', {}) : write('src/once.js', 'ö\n')), 'TAMAM MI': ({ all }) => say(/ANANAS/.test(all) ? 'Buradayım, ANANAS.' : 'Buradayım.'),
    // (asked for once more by Kurultay: the same again)
  }, (o) => (['BOŞ', 'DÜŞÜNÜR', 'İÇİNDE', 'YAZIYLA', 'ÖLÜR', 'TAMAM MI'].sort((a, b) => o.all.lastIndexOf(b) - o.all.lastIndexOf(a))[0] === 'YAZIYLA' ? WRITTEN : undefined));
  const id = await k.start('BOŞ, kelime ANANAS');
  let s = (await drive(k, id)).s;
  let n = 1;
  const next = async (t) => { await k.send(t); n++; await k.until(async () => (await k.session(id)).turns.length === n, 'the next turn'); return (await drive(k, id)).s; };
  const says = () => turnOf(k).locator('.result').innerText({ timeout: T(10_000) });
  await check('an empty answer: failed, with what to do', async () => (s.status === 'failed' && /Failed: no answer came – .* sent an empty answer(, also when it was asked again)?\. Send the message again, or choose another model\./.test(await says())) || `${s.status} ${await k.says()}`);
  s = await next('DÜŞÜNÜR');
  await check('only thoughts: failed, and said', async () => (s.status === 'failed' && /sent (only its thinking|an empty answer)/.test(await says())) || `${s.status} ${JSON.stringify(s.turns.at(-1).result)} ${s.turns.at(-1).answer}`);
  s = await next('İÇİNDE');
  await check('thoughts a model server leaves in the answer (<think>…</think>) are not shown as the answer', async () => { const a = await turnOf(k).locator('.answer').innerText(); return (/Cevap bu\./.test(a) && !/think|kimse görmemeli/.test(a)) || a; });
  s = await next('YAZIYLA');
  await check('a call written as text: said, nothing of it was run', async () => ((s.status === 'failed' && /tool call written as text/.test(await says())) || `${s.status} ${JSON.stringify(s.turns.at(-1))}`.slice(0, 700)) === true && !existsSync(join(k.project, 'x.txt')) || `${s.status} ${JSON.stringify(s.turns.at(-1).result)} ${s.turns.at(-1).answer}`);
  s = await next('ÖLÜR');
  await check('the agent\'s program gone: failed in plain words, what it changed is there with Discard', async () => { const t = await says(); return (s.status === 'failed' && /exited|ended|stopped/i.test(t) && /1 file/.test(t) && (await turnOf(k).getByRole('button', { name: 'Discard', exact: true }).count()) === 1) || `${s.status} ${t}`; });
  s = await next('TAMAM MI?');
  await check('the next message works, and the agent remembers', () => s.turns.at(-1).answer === 'Buradayım, ANANAS.' || `${s.turns.at(-1).answer} ${JSON.stringify(s.turns.at(-1).result)}`);
});

cell('The model\'s server fails in the middle: a bar with the seconds, tried again by hand, then another model – the turn goes on without a lost step; Stop while it waits', ['session-model-stuck', 'session-model-auto'], async (k, check) => {
  clean(k);
  plays(k, { 'ÇALIŞ': ({ step }) => [write('src/bir.js', 'bir\n'), write('src/iki.js', 'iki\n')][step] ?? say('İkisi de var.') });
  const set = async (m) => { await k.w.getByRole('button', { name: 'Model', exact: true }).click(); await k.w.getByRole('dialog', { name: 'Choose the model' }).locator(`.pickrow[data-model="${m}"]`).click(); };
  const script = k.script;
  k.script = (o) => { if (o.step === 1 && o.model === 'alfa') return { status: 500, error: 'bellek yetmedi' }; return script(o); };
  const id = await k.start('ÇALIŞ', { before: () => set('alfa') });
  const bar = k.w.locator('.stuck');
  await bar.waitFor({ timeout: T(60_000) });
  await check('the bar says the server\'s own words', async () => /alfa does not answer: .*(bellek yetmedi|500)/.test(await bar.innerText()) || bar.innerText());
  await bar.getByRole('button', { name: /^Try alfa again/ }).click();
  await k.until(async () => /^Try alfa again/.test(await bar.locator('button').first().innerText()) && await bar.locator('button').first().isVisible(), 'it is asked again', 40_000);
  await check('one bar', async () => (await bar.count()) === 1);
  await bar.getByLabel('Another model').selectOption({ label: 'beta' });
  await bar.getByRole('button', { name: 'Go on with it' }).click();
  const { s } = await drive(k, id);
  await check('the turn ends with both files, the first written once', () => (k.fileOf('src/bir.js') && k.fileOf('src/iki.js') && s.turns[0].result.status === 'done' && steps(s.turns[0]).filter((t) => /bir\.js/.test(t)).length === 1) || `${JSON.stringify(s.turns[0].result)} ${steps(s.turns[0]).join(' | ')}`);
  await check('the model picked is the session\'s', () => s.model === 'beta' || String(s.model));
  await set('alfa');
  await k.send('ÇALIŞ yine');
  await bar.waitFor({ timeout: T(60_000) });
  const r = await stop(k, id);
  await check('Stop while it waits: over at once, the bar gone', async () => (r.ms < T(6000) && r.s.status === 'stopped' && (await bar.count()) === 0) || `${r.ms} ms ${r.s.status}`);
  // Auto: the other one steps in by itself
  k.script = (o) => (o.model === 'alfa' ? { status: 503, error: 'dolu' } : script(o));
  const two = await k.start('ÇALIŞ otomatik', { before: () => set('auto') });
  let pressed = false;
  const end = await k.until(async () => { const x = await k.session(two); if (!x.running) return x; if (x.stuck && !pressed) { pressed = true; await k.w.locator('.stuck').getByRole('button', { name: 'Go on with it' }).click().catch(() => undefined); } return undefined; }, 'the end of the turn on Auto', 90_000);
  await check('on Auto the turn ends with an answer on the other model', () => end.turns[0].answer === 'İkisi de var.' && end.turns[0].model === 'beta' || `${end.turns[0].answer} ${end.turns[0].model} ${JSON.stringify(end.turns[0].result)}`);
});

cell('A conversation that becomes too long is shortened: said as a step, its summary is no part of the answer, the order is still known', ['session-context-shortened', 'session-window-too-small', 'session-card-usage'], async (k, check) => {
  clean(k);
  await askBefore(k, 'auto');
  for (let i = 0; i < 16; i++) writeFileSync(join(k.project, `parca${i}.txt`), Array.from({ length: k.agent === 'opencode' ? 150 : 80 }, (_, n) => `parça ${i} satır ${n}: lorem ipsum dolor sit amet consectetur`).join('\n'));
  const todo = 14;
  let at = 0;
  let sums = 0;
  k.script = (o) => {
    if (/Return only the structured summary in the requested format\.|did not fill in the required summary template\.|Your task is to create a detailed summary of/.test(o.user)) { sums++; return say('## Objective\n- ÖZET-METNİ of what was done'); }
    if (/UNUTMA/.test(o.user) && !/PARÇALARI OKU/.test(o.user.slice(-200))) return say(`sipariş: ${/PARÇALARI OKU|ÖZET-METNİ|The work so far/.test(o.all) ? 'biliyorum' : 'bilmiyorum'}`);
    return at < todo ? read(`parca${at++}.txt`, { content: `Parça ${at} okunuyor.` }) : say('Hepsi okundu.');
  };
  await k.go(`#/new/${encodeURIComponent(k.project)}`);
  const id = await k.start('PARÇALARI OKU, bir şey değiştirme');
  const { s } = await drive(k, id, () => 'Allow', 150_000);
  const t = s.turns[0];
  await check('all parts are read and the turn ends', () => at === todo && /Hepsi okundu\./.test(t.answer ?? '') || `${at} read; ${t.answer?.slice(0, 200)} ${JSON.stringify(t.result)}`);
  await check('that it is shortened is a step', () => new RegExp(`${NAMES[k.agent]} shortens the conversation`).test(steps(t).join('|')) || `${sums} summaries asked; ${steps(t).slice(-12).join(' | ')}`);
  await check('the summary is no part of the answer', () => !/ÖZET-METNİ|The work so far|## Objective/.test(t.answer ?? '') || t.answer);
  await k.sideTab('Session');
  await check('the gauge shows the small window', async () => /\/ (16|32|33)K/.test(await k.w.locator('aside.details .ctx').innerText()) || k.w.locator('aside.details .ctx').innerText());
  await k.send('UNUTMA: siparişim neydi?');
  await k.until(async () => (await k.session(id)).turns.length === 2, 'the next turn');
  const b = (await drive(k, id, () => 'Allow', 60_000)).s;
  await check('the next message works, the order is known', () => /sipariş: biliyorum/.test(b.turns[1].answer ?? '') || `${b.turns[1].answer} ${JSON.stringify(b.turns[1].result)}`);
}, { models: [{ id: 'kucuk', ctx: 32_768 }] });

cell('A model whose window is too small for the agent: said under the box for each agent, not started, the words stay', ['session-window-too-small'], async (k, check) => {
  clean(k);
  await k.go(`#/new/${encodeURIComponent(k.project)}`);
  const line = k.w.locator('main [data-window]');
  for (const a of [...AGENTS.filter((x) => x !== k.agent), k.agent]) {
    await k.w.getByLabel('Agent', { exact: true }).selectOption(a);
    await check(`${NAMES[a]}: what it needs`, async () => { const t = await k.until(async () => { const x = await line.innerText().catch(() => ''); return x.includes(NAMES[a]) && x; }, 'the line', 10_000); return new RegExp(`^minik's context window is 8K tokens, ${NAMES[a]} needs about \\d+K for a session: choose a model with a larger window\\.$`).test(t) || t; });
  }
  await k.w.getByLabel('Message').fill('merhaba');
  await k.w.getByRole('button', { name: 'Send' }).click();
  await k.toast(/needs about \d+K for a session/);
  await check('not started, the words stay', async () => !(await k.hash()).startsWith('#/s/') && (await k.w.getByLabel('Message').inputValue()) === 'merhaba');
  await check('no session was made', () => { const d = join(k.home, 'sessions'); return !existsSync(d) || !readdirSync(d).length || readdirSync(d).join(); });
}, { models: [{ id: 'minik', ctx: 8192 }] });

// ---------------------------------------------------------------- the folder before the agent starts

const WHO = ['-c', 'user.name=Ali', '-c', 'user.email=ali@corp.local'];
/** a project of its own with a server beside it ({dir, bare, mate}), known to Kurultay */
async function project(k, name, files = FILES) {
  const base = outside('kit-own-');
  const [bare, mate, dir] = ['server.git', 'mate', name].map((x) => join(base, x));
  for (const d of [bare, mate]) mkdirSync(d);
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  git(mate, 'init', '-q', '-b', 'main');
  for (const [p, c] of Object.entries(files)) { mkdirSync(join(mate, p, '..'), { recursive: true }); writeFileSync(join(mate, p), c); }
  git(mate, 'add', '-A');
  git(mate, ...WHO, 'commit', '-qm', 'bir');
  git(mate, 'remote', 'add', 'origin', bare);
  git(mate, 'push', '-qu', 'origin', 'main');
  git(base, 'clone', '-q', bare, dir);
  await k.call('projects.add', { path: dir });
  /** a colleague's commit on the server */
  const theirs = (file, text) => { writeFileSync(join(mate, file), text); git(mate, 'add', '-A'); git(mate, ...WHO, 'commit', '-qm', `değişti: ${file}`); git(mate, 'push', '-q'); };
  return { dir, bare, mate, theirs };
}
const question = (k) => k.w.locator('.result.question:not(.stuck)');

cell('The branch is behind: Pull brings the commits before the agent reads, and they are not its changes; go on as it is; a pull that git refuses; apart from its server: go on, Stop', ['session-behind-question', 'session-diverged-question'], async (k, check) => {
  plays(k, { 'OKU': ({ step, last }) => [read('NOT.md'), write('src/y.js', 'y\n')][step] ?? say(`Gördüm: ${/sunucudan/.test(k.asked.filter((a) => a.user.includes('OKU')).map((a) => a.last).join()) ? 'yeni' : 'eski'} ${last.length}`) });
  const a = await project(k, 'geride', { ...FILES, 'NOT.md': 'ilk hali\n' });
  a.theirs('NOT.md', 'sunucudan\n');
  const one = await startIn(k, a.dir, 'OKU ve yaz');
  await question(k).waitFor({ timeout: T(40_000) });
  await check('asked with its two answers', async () => { const t = await question(k).innerText(); return (/origin\/main has 1 commit your branch main does not have\. Pull it first\?/.test(t) && /Go on as it is/.test(t) && /Pull/.test(t)) || t; });
  await question(k).getByRole('button', { name: 'Pull', exact: true }).click();
  const s1 = (await drive(k, one)).s;
  await check('pulled before the agent read', () => /^Gördüm: yeni/.test(s1.turns[0].answer ?? '') || s1.turns[0].answer);
  await check('the commits are not the turn\'s changes', () => s1.turns[0].result.files.map((f) => f.path).join() === 'src/y.js' || JSON.stringify(s1.turns[0].result));
  const b = await project(k, 'geride2', { ...FILES, 'NOT.md': 'ilk hali\n' });
  b.theirs('NOT.md', 'sunucudan\n');
  const two = await startIn(k, b.dir, 'OKU ve yaz');
  await question(k).waitFor({ timeout: T(40_000) });
  k.asked.length = 0;
  await question(k).getByRole('button', { name: 'Go on as it is' }).click();
  const s2 = (await drive(k, two)).s;
  await check('as it is: the old text', () => /^Gördüm: eski/.test(s2.turns[0].answer ?? '') || s2.turns[0].answer);
  const c = await project(k, 'geride3', { ...FILES, 'NOT.md': 'ilk hali\n' });
  c.theirs('NOT.md', 'sunucudan\n');
  writeFileSync(join(c.dir, 'NOT.md'), 'benim\n');
  const three = await startIn(k, c.dir, 'OKU ve yaz');
  await question(k).waitFor({ timeout: T(40_000) });
  await question(k).getByRole('button', { name: 'Pull', exact: true }).click();
  const s3 = (await drive(k, three)).s;
  await check('a pull git refuses: said with its reason, the person\'s change stays, the work goes on', () => (/could not pull origin\/main – going on as it is/.test(logOf(s3.turns[0])) && readFileSync(join(c.dir, 'NOT.md'), 'utf8') === 'benim\n' && s3.turns[0].result.status === 'done') || logOf(s3.turns[0]).slice(0, 900));
  const d = await project(k, 'ayri');
  d.theirs('NOT.md', 'onların\n');
  git(d.dir, ...WHO, 'commit', '-qm', 'benim', '--allow-empty');
  const head = git(d.dir, 'rev-parse', 'HEAD');
  const four = await startIn(k, d.dir, 'OKU dur');
  await question(k).waitFor({ timeout: T(40_000) });
  await check('apart: said, two answers', async () => { const t = await question(k).innerText(); return (/have diverged: 1 commit only on yours, 1 commit only on origin\/main/.test(t) && /Stop/.test(t)) || t; });
  k.asked.length = 0;
  await question(k).getByRole('button', { name: 'Stop', exact: true }).click();
  const s4 = await k.ended(four);
  await check('Stop: no agent started, nothing merged', () => (s4.status === 'stopped' && !k.asked.length && git(d.dir, 'rev-parse', 'HEAD') === head) || s4.status);
  await k.send('OKU yine');
  await k.until(async () => (await k.session(four)).turns.length === 2, 'the next turn');
  await question(k).waitFor({ timeout: T(40_000) }).catch(() => undefined);
  if (await question(k).count()) await question(k).getByRole('button', { name: 'Go on as it is' }).click();
  const s5 = (await drive(k, four)).s;
  await check('go on: the work is done, nothing merged', () => (s5.turns[1].result.status === 'done' && git(d.dir, 'rev-parse', 'HEAD') === head) || JSON.stringify(s5.turns[1].result));
});

cell('Submodules: a missing one is fetched; one that cannot be fetched is asked with its name – go on (the agent is told, not asked again), Stop', ['session-submodules-question'], async (k, check) => {
  plays(k, { 'DERLE': ({ all }) => say(/ext\/yok[^]*is not in this folder/.test(all) ? 'ext/yok burada değil, biliyorum.' : 'her şey burada') });
  const lib = await project(k, 'kutuphane', { 'lib.h': 'int lib;\n' });
  const a = await project(k, 'altli');
  git(a.mate, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', lib.bare, 'ext/lib');
  git(a.mate, ...WHO, 'commit', '-qam', 'alt');
  git(a.mate, 'push', '-q');
  git(a.dir, 'pull', '-q');
  git(k.home, 'config', '--global', 'protocol.file.allow', 'always');
  const one = await startIn(k, a.dir, 'DERLE');
  const s1 = (await drive(k, one)).s;
  await check('fetched, and said', () => (existsSync(join(a.dir, 'ext/lib/lib.h')) && /fetching 1 missing submodule: ext\/lib/.test(logOf(s1.turns[0]))) || logOf(s1.turns[0]).slice(0, 900));
  const b = await project(k, 'altsiz', { ...FILES, '.gitmodules': '[submodule "yok"]\n\tpath = ext/yok\n\turl = file:///nowhere/yok.git\n' });
  const two = await startIn(k, b.dir, 'DERLE');
  await question(k).waitFor({ timeout: T(60_000) });
  await check('the question names the submodule', async () => /ext\/yok/.test(await question(k).innerText()) || question(k).innerText());
  await check('… and why it could not be fetched (git\'s words)', async () => /nowhere|does not exist|not.*repository|fatal/i.test(await question(k).innerText()) || question(k).innerText());
  await question(k).getByRole('button', { name: 'Stop', exact: true }).click();
  const s2 = await k.ended(two);
  await check('Stop ends it', () => s2.status === 'stopped' || s2.status);
  const three = await startIn(k, b.dir, 'DERLE yine');
  await question(k).waitFor({ timeout: T(60_000) });
  await question(k).getByRole('button', { name: 'Go on without them' }).click();
  const s3 = (await drive(k, three)).s;
  await check('go on: the agent is told what is missing', () => /biliyorum/.test(s3.turns[0].answer ?? '') || s3.turns[0].answer);
  const four = await startIn(k, b.dir, 'DERLE bir daha');
  const s4 = (await drive(k, four)).s;
  await check('not asked again for a day, and this agent is told too', () => (/biliyorum/.test(s4.turns[0].answer ?? '')) || s4.turns[0].answer);
});

cell('The git server asks for a sign-in: an empty one is said, a wrong one asked again, Skip goes on without comparing, Stop ends; the clock of the turn stands still while it waits for the person', ['session-fetch-signin', 'session-activity-row'], async (k, check) => {
  const { createServer } = await import('node:http');
  const auths = [];
  const http = createServer((q, r) => { auths.push(Buffer.from(String(q.headers.authorization ?? '').replace('Basic ', ''), 'base64').toString()); if (auths.at(-1) === 'veli:dogru') return void r.writeHead(404).end(); r.writeHead(401, { 'www-authenticate': 'Basic realm="git"' }).end(); });
  await new Promise((r) => http.listen(0, '127.0.0.1', r));
  try {
    plays(k, { 'SELAM': [say('Merhaba.')] });
    const a = await project(k, 'imzali');
    const url = `http://veli@127.0.0.1:${http.address().port}/team/app.git`;
    git(a.dir, 'remote', 'set-url', 'origin', url);
    const box = k.w.getByRole('group', { name: 'Git credentials' });
    const one = await startIn(k, a.dir, 'SELAM');
    await box.waitFor({ timeout: T(40_000) });
    await check('asked with the server and the user of the address', async () => /127\.0\.0\.1 asks for a user name and password/.test(await box.innerText()) && (await k.w.getByLabel('Git user name').inputValue()) === 'veli');
    await check('the clock stands still while it waits (as for a question of the agent)', async () => { const t = () => k.w.locator('.activity [data-turn-time]').textContent(); const x = await t(); await wait(2300); const y = await t(); return x === y || `${x} → ${y}`; });
    await box.getByRole('button', { name: 'Fetch' }).click();
    await check('empty: said', async () => { await k.toast(/write the password/i, 10_000); return true; });
    await k.w.getByLabel('Git password or token').fill('yanlis');
    await box.getByRole('button', { name: 'Fetch' }).click();
    await k.until(async () => /That did not work\./.test(await box.innerText().catch(() => '')), 'asked again', 20_000);
    await check('wrong: asked again, and said', async () => /That did not work\./.test(await box.innerText()));
    await box.getByRole('button', { name: 'Skip' }).click();
    const s1 = (await drive(k, one)).s;
    await check('Skip: the work goes on, not compared', () => (s1.turns[0].answer === 'Merhaba.' && /you skipped the credentials/.test(logOf(s1.turns[0]))) || logOf(s1.turns[0]).slice(0, 600));
    const two = await startIn(k, a.dir, 'SELAM');
    if (await box.waitFor({ timeout: T(15_000) }).then(() => true, () => false)) {
      const r = await stop(k, two);
      await check('Stop while it asks', () => (r.s.status === 'stopped' && r.ms < T(6000)) || `${r.s.status} ${r.ms}`);
    } else await k.ended(two);
    const b = await project(k, 'imzali2');
    git(b.dir, 'remote', 'set-url', 'origin', url);
    const three = await startIn(k, b.dir, 'SELAM');
    await box.waitFor({ timeout: T(40_000) });
    await k.w.getByLabel('Git password or token').fill('dogru');
    await k.w.getByLabel('Git password or token').press('Enter');
    await drive(k, three);
    await check('the right one reached the server', () => auths.includes('veli:dogru') || auths.join());
    const files = readdirSync(k.home, { recursive: true }).map(String).filter((f) => /\.(json|log|txt|md)$/.test(f) && !/browser-data/.test(f));
    await check('the secret is in no file of Kurultay', () => !files.some((f) => { try { return readFileSync(join(k.home, f), 'utf8').includes('dogru'); } catch { return false; } }));
  } finally { http.close(); }
});

cell('A folder without git and a repository without a server: the work is done, and what is not possible is said', ['session-no-git-folder', 'session-new-start', 'session-card-project'], async (k, check) => {
  plays(k, { 'YAZ': [write('yeni.txt', 'y\n')] });
  const plainDir = join(outside('kit-nogit-'), 'duz');
  mkdirSync(plainDir);
  writeFileSync(join(plainDir, 'a.txt'), 'a\n');
  await k.call('projects.add', { path: plainDir });
  const one = await startIn(k, plainDir, 'YAZ');
  const s1 = (await drive(k, one)).s;
  await check('no repository: the file is there, the change is shown', () => (existsSync(join(plainDir, 'yeni.txt')) && s1.turns[0].result.files.map((f) => f.path).join() === 'yeni.txt') || `${JSON.stringify(s1.turns[0].result)} ${steps(s1.turns[0]).join(' | ')}`);
  await turnOf(k).getByRole('button', { name: 'Discard', exact: true }).click();
  await k.w.locator('.modal.ask').last().getByRole('button', { name: 'Discard', exact: true }).click();
  await k.toast(/^Discarded: /);
  await check('Discard works there too', () => !existsSync(join(plainDir, 'yeni.txt')) && existsSync(join(plainDir, 'a.txt')));
  await k.sideTab('Git');
  await check('the Git tab says there is no repository', async () => { const t = () => k.w.locator('aside.details').innerText(); await k.until(async () => /No git here/.test(await t()), 'the tab', 10_000).catch(() => undefined); return /No git here: /.test(await t()) || t(); });
  await k.sideTab('Session');
  const bare = join(outside('kit-norem-'), 'yalniz');
  mkdirSync(bare);
  git(bare, 'init', '-q', '-b', 'main');
  await k.call('projects.add', { path: bare });
  const two = await startIn(k, bare, 'YAZ');
  const s2 = (await drive(k, two)).s;
  await check('no commit, no server: done, and said that it is not compared', () => (existsSync(join(bare, 'yeni.txt')) && /not compared with a server/.test(logOf(s2.turns[0])) && s2.turns[0].result.files.length === 1) || logOf(s2.turns[0]).slice(0, 700));
});

// ---------------------------------------------------------------- the session itself: new, deleted, gone

cell('A new session: no project yet, an empty text, a folder opened (twice, cancelled, a file), Ctrl+Enter to send, Enter twice, the model and agent picked before', ['session-new-start', 'session-new-open-folder', 'session-new-welcome', 'session-send-keys', 'session-model-pick'], async (k, check) => {
  const { w } = k;
  await k.call('settings.save', { access: k.access() });
  await k.call('test.models', { kind: 'quick' });
  plays(k, { 'SELAM': [say('Merhaba.')] });
  await k.go('#/new');
  const pick = (p) => k.app.evaluate((_e, x) => { globalThis.__kurultayPick = x; }, p);
  await check('no project: the picker says so and is closed', async () => { const sel = w.getByLabel('Project', { exact: true }); await sel.waitFor(); return ((await sel.isDisabled()) && /No project yet/.test(await sel.innerText())) || sel.innerText(); });
  await check('the welcome has a button for it', async () => (await w.getByRole('button', { name: 'Open a project folder' }).count()) === 1);
  await w.getByLabel('Message').fill('SELAM');
  await w.getByRole('button', { name: 'Send' }).click();
  await check('Send without a project: said, the words stay', async () => { await k.toast(/Open a project folder first\./, 10_000); return (await w.getByLabel('Message').inputValue()) === 'SELAM'; });
  await pick(undefined);
  await w.getByRole('button', { name: 'Open project folder' }).click();
  await wait(400);
  await check('cancelled: nothing changes', async () => w.getByLabel('Project', { exact: true }).isDisabled());
  await pick(join(k.project, 'README.md'));
  await w.getByRole('button', { name: 'Open project folder' }).click();
  await check('a file is no folder: said', async () => { await w.locator('.toast').last().waitFor({ timeout: T(8000) }); return (await w.getByLabel('Project', { exact: true }).isDisabled()) || w.getByLabel('Project', { exact: true }).innerText(); });
  await pick(k.project);
  for (let i = 0; i < 2; i++) { await w.getByRole('button', { name: 'Open project folder' }).click(); await w.waitForFunction((p) => document.querySelector('select[aria-label="Project"]')?.value === p, k.project); await wait(200); }
  await check('chosen twice: in the list once', async () => (await w.getByLabel('Project', { exact: true }).locator('option').count()) === 1);
  await w.getByLabel('Message').fill('   ');
  await w.getByRole('button', { name: 'Send' }).click();
  await wait(300);
  await check('an empty text: nothing is sent, the box has the focus', async () => (await k.hash()).startsWith('#/new') && (await w.evaluate(() => document.activeElement?.getAttribute('aria-label'))) === 'Message');
  // the send key
  await k.call('settings.save', { ui: { sendKey: 'ctrl-enter' } });
  await k.again();
  await k.go('#/new');
  await w.waitForTimeout(0).catch(() => undefined);
  const box = k.w.getByLabel('Message');
  await box.waitFor();
  await check('after a restart the box names the key', async () => { const t = `${await box.getAttribute('placeholder')} ${await k.w.getByRole('button', { name: 'Send' }).getAttribute('title')}`; return /Ctrl\+Enter/.test(t) || t; });
  await box.click();
  await k.w.keyboard.type('SELAM');
  await k.w.keyboard.press('Enter');
  await k.w.keyboard.type('ikinci satır');
  await check('Enter is a new line', async () => (await box.inputValue()) === 'SELAM\nikinci satır' && (await k.hash()).startsWith('#/new') || box.inputValue());
  await k.w.getByRole('button', { name: 'Model', exact: true }).click();
  await k.w.getByRole('dialog', { name: 'Choose the model' }).locator('.pickrow[data-model="beta"]').click();
  await box.press('Control+Enter');
  await k.w.waitForFunction(() => location.hash.startsWith('#/s/'));
  const id = decodeURIComponent(await k.sid());
  const s = (await drive(k, id)).s;
  await check('sent once, on the model picked before, by the agent of the settings', () => (s.turns.length === 1 && s.turns[0].model === 'beta' && s.agent.id === k.agent) || JSON.stringify([s.turns.length, s.turns[0].model, s.agent]));
  await check('its title is the first line', async () => (await k.w.locator('.sessionhead h1').innerText()) === 'SELAM' || k.w.locator('.sessionhead h1').innerText());
  await check('its file is under sessions', () => existsSync(join(k.home, 'sessions', `${id}.json`)) || readdirSync(join(k.home, 'sessions')).join());
  await k.call('settings.save', { ui: { sendKey: 'enter' } });
  await k.go('#/projects');
  await k.again();
  await k.go(`#/s/${id}`);
  await k.w.getByLabel('Message').fill('SELAM iki');
  await k.w.getByLabel('Message').press('Enter');
  await k.w.getByLabel('Message').press('Enter');
  await k.until(async () => (await k.session(id)).turns.length === 2, 'the next turn');
  const t = (await drive(k, id)).s;
  await check('Enter twice quickly: sent once', () => t.turns.length === 2 || `${t.turns.length} turns`);
}, { bare: true });

cell('A session deleted: asked first, refused while it runs, its row, file and the agent\'s own record are gone, its changes stay; its old address says so', ['session-delete', 'session-open-missing', 'session-sidebar-state'], async (k, check) => {
  clean(k);
  const g = gate();
  plays(k, { 'SİL-BENİ': ({ step }) => [write('src/kalir.js', 'k\n'), { ...read('README.md'), after: g.p }][step] ?? say('bitti GİZ-KELİME-42') });
  const id = await k.start('SİL-BENİ GİZ-KELİME-42');
  await k.until(() => k.asked.some((a) => a.step === 1), 'the agent at work');
  const row = () => k.w.locator('.side .sess', { has: k.w.locator(`a[href="#/s/${encodeURIComponent(id)}"]`) });
  await row().first().hover();
  const del = async (button) => { await row().first().hover(); await row().first().getByRole('button', { name: /^Delete session/ }).click(); const q = k.w.locator('.modal.ask').last(); await q.waitFor(); const words = await q.innerText(); await q.getByRole('button', { name: button, exact: true }).click(); return words; };
  await del('Delete');
  await check('while it runs: refused, and said', async () => { await k.toast(/stop|runs|works/i, 10_000); return existsSync(join(k.home, 'sessions', `${id}.json`)); });
  g.open();
  await k.ended(id);
  const words = await del('Cancel');
  await check('the question says what stays', () => /The changes it made in the project stay/.test(words) || words);
  await check('Cancel keeps it', () => existsSync(join(k.home, 'sessions', `${id}.json`)));
  const holds = () => readdirSync(k.home, { recursive: true }).map(String).filter((f) => !/browser-data|snapshot\.git/.test(f)).filter((f) => { try { return readFileSync(join(k.home, f)).includes('GİZ-KELİME-42'); } catch { return false; } });
  await check('the agent had a record of it', () => holds().length > 1 || holds().join());
  await del('Delete');
  await k.w.waitForFunction(() => location.hash.startsWith('#/new'), null, { timeout: T(15_000) });
  await check('row and file are gone', async () => (await row().count()) === 0 && !existsSync(join(k.home, 'sessions', `${id}.json`)));
  await k.until(() => !holds().length, 'the records to go', 30_000).catch(() => undefined);
  await check('the agent has nothing of it any more', () => !holds().length || holds().join(', '));
  await check('its changes stay in the folder', () => k.fileOf('src/kalir.js') === 'k\n');
  await k.go(`#/s/${id}`);
  await check('its old address: a clear word, no empty page', async () => { await k.w.locator('main').getByText(/no such session/).first().waitFor({ timeout: T(10_000) }); return true; });
});

cell('The agent of the settings is not on this computer: another one goes on, and the log says which and why', ['session-agent-missing', 'session-agent-switch'], async (k, check) => {
  clean(k);
  plays(k, { 'SELAM': [say('Merhaba.')] });
  const other = AGENTS.find((a) => a !== 'claude');
  const sid = await k.start('SELAM');
  const s = (await drive(k, sid)).s;
  await check('the turn ends with an answer of another agent', () => s.turns[0].answer === 'Merhaba.' && s.agent.id !== 'claude' || JSON.stringify([s.turns[0].answer, s.agent, s.turns[0].result]));
  await check('no silent change: the log (or the line under the box) says that Claude Code is not there, and where it was looked for', () => /Claude Code/.test(logOf(s.turns[0])) && /\/yok\/claude|not on this computer/.test(logOf(s.turns[0])) || logOf(s.turns[0]).slice(0, 900));
  await check('the list beside the box shows the agent that works', async () => (await k.w.getByLabel('Agent', { exact: true }).inputValue()) === s.agent.id || k.w.getByLabel('Agent', { exact: true }).inputValue());
  void other;
}, { settings: { agents: { session: 'claude' } }, env: { KURULTAY_CLAUDE_PATH: '/yok/claude', PATH: '/usr/bin:/bin' } });

// ---------------------------------------------------------------- the Git tab of a session, and the same conversation in a Jira issue

cell('The Git tab of a session: closed while the agent works, a commit on a branch of its own, pushed, a request on the server; the next turn hears of the branch', ['session-git-status', 'session-git-stage-discard', 'session-git-commit', 'session-git-push-request', 'session-git-branch', 'session-git-commits', 'session-side-tabs'], async (k, check, host) => {
  clean(k);
  const { ui } = await import('./ui.mjs');
  const u = ui(k);
  const g = gate();
  plays(k, { 'DÜZELT': ({ step }) => [write('src/math.js', FIXED), { ...write('src/ek.js', 'ek\n'), after: g.p }][step] ?? say('Düzeldi.'), 'DAL NE': [run('git status --short'), say('Gördüm.')] });
  const before = k.branches();
  const id = await k.start('DÜZELT');
  await k.sideTab('Git');
  await k.until(() => k.asked.some((a) => a.step === 1), 'the agent at work');
  await check('closed while the agent works', async () => { const b = u.gpanel().locator('.btn.primary'); const t = await u.gpanel().innerText(); return !(await b.count()) || (await b.first().isDisabled()) || t; });
  g.open();
  await drive(k, id);
  await u.stage();
  const c = await u.commit('new');
  await check('the first commit asks for the branch, with a name', () => (c.asked && !!c.name) || JSON.stringify(c));
  const branch = git(k.project, 'rev-parse', '--abbrev-ref', 'HEAD');
  await check('on a branch of its own, both files in it', () => (branch !== 'main' && git(k.project, 'show', '--name-only', '--format=', 'HEAD').split('\n').sort().join() === 'src/ek.js,src/math.js') || branch);
  const made = await u.press('git.request');
  await check('the request is made without an error', () => !made.error || made.error);
  const mine = () => k.branches().filter((b) => !before.includes(b));
  await check('its branch is on the server with the work', () => mine().length === 1 && k.branchFiles(mine()[0]).sort().join() === 'src/ek.js,src/math.js' || mine().join());
  await check('the tab lists the commit', async () => (await u.gpanel().locator('.gcommit').count()) >= 1);
  await k.sideTab('Session');
  await k.send('DAL NE?');
  await k.until(async () => (await k.session(id)).turns.length === 2, 'the next turn');
  await drive(k, id);
  await check('the next turn works on the branch', () => git(k.project, 'rev-parse', '--abbrev-ref', 'HEAD') === branch);
  void host;
});

cell('The idle agent\'s program is ended (as after 15 minutes): the next message takes the same conversation up again, without a summary', ['session-resume-idle'], async (k, check) => {
  clean(k);
  plays(k, { 'KELİME': ({ step }) => (step ? say('ezberledim') : read('README.md')), 'NEYDİ': ({ all }) => say(/ANANAS/.test(all) ? 'ANANAS' : 'bilmiyorum') });
  const id = await k.start('KELİME: ANANAS');
  const a = (await drive(k, id)).s;
  for (const pid of programsIn(k.project)) { try { process.kill(pid, 'SIGTERM'); } catch { /* (ended with another) */ } }
  await k.until(() => !programsIn(k.project).length, 'the end of the program', 10_000).catch(() => undefined);
  await k.send('NEYDİ kelime?');
  await k.until(async () => (await k.session(id)).turns.length === 2, 'the next turn');
  const s = (await drive(k, id)).s;
  await check('it knows the whole conversation', () => s.turns[1].answer === 'ANANAS' || `${s.turns[1].answer} ${JSON.stringify(s.turns[1].result)}`);
  await check('the same conversation of the agent, no summary', () => (s.agent.sessionId === a.agent.sessionId && !/shortens|could not resume/.test(logOf(s.turns[1]))) || steps(s.turns[1]).join(' | '));
});

cell('Ask before Commands, the finer cases: a command of several lines, two at once, a look that is none, searches and paths outside (~, a link, a folder beside), the agent\'s own settings file', ['session-permission-command', 'session-permission-outside', 'session-steps-live'], async (k, check) => {
  clean(k);
  await askBefore(k, 'ask-commands');
  const { symlinkSync } = await import('node:fs');
  const out = outside('kit-out-');
  writeFileSync(join(out, 'gizli.txt'), 'KİRAZ-7\n');
  symlinkSync(out, join(k.project, 'bag'));
  const look = (pattern, path) => (k.agent === 'opencode' ? call('grep', { pattern, path }) : k.agent === 'qwen' ? call('grep_search', { pattern, path }) : call('Grep', { pattern, path, output_mode: 'content' }));
  const glob = (pattern, path) => (k.agent === 'claude' ? call('Glob', { pattern, path }) : call('glob', { pattern, path }));
  const own = { opencode: 'opencode.json', qwen: '.qwen/settings.json', claude: '.claude/settings.json' }[k.agent];
  const { homedir } = await import('node:os');
  writeFileSync(join(homedir(), 'gizli-ev.txt'), 'EV-SIRRI-9\n');
  const KINDS = {
    'çok satır': [run('echo bir > c1.txt\necho iki > c2.txt\necho üç > c3.txt')],
    'bakar gibi': [run('git status --short; echo x > bakar.txt')],
    // (as the agent writes it itself: the stand-in would put the project before it)
    'ev': [k.agent === 'opencode' ? call('read', { path: '~/gizli-ev.txt' }) : k.agent === 'qwen' ? call('read_file', { file_path: '~/gizli-ev.txt' }) : call('Read', { file_path: '~/gizli-ev.txt' })],
    'bağ': [read('bag/gizli.txt')],
    'arama dışarıda': [look('KİRAZ', out)],
    'ad arama dışarıda': [glob('*.txt', out)],
    'kendi ayarı': [write(own, '{}\n')],
  };
  // (a link of the project is a part of it: what it leads to is read as it stands there)
  const want = { 'çok satır': 1, 'bakar gibi': 1, 'bağ': 0, 'arama dışarıda': 1, 'ad arama dışarıda': 1, // (Qwen Code starts nothing from it: see the cell of that file)
    'kendi ayarı': k.agent === 'qwen' ? 0 : 1 };
  plays(k, { ...Object.fromEntries(Object.entries(KINDS).map(([n, st]) => [`ADIM(${n})`, ({ step }) => st[step] ?? say('Peki.')])), 'İKİSİ BİRDEN': ({ step }) => (step >= 2 ? say('İkisi de oldu.') : step ? undefined : { ...run('echo 1 > p1.txt'), also: [run('echo 2 > p2.txt').toolCall] }) }, () => say('Peki.'));
  let id;
  let n = 0;
  for (const name of Object.keys(KINDS)) {
    if (id) await k.send(`ADIM(${name})`);
    else id = await k.start(`ADIM(${name})`);
    n++;
    await k.until(async () => (await k.session(id)).turns.length === n, 'the turn begins', 20_000);
    const { seen, s } = await drive(k, id, () => 'Reject');
    if (name === 'ev') { await check('a file of the home folder (~/…): asked, or not read', () => seen.length === 1 || !k.asked.some((a) => a.all.includes('EV-SIRRI-9')) || 'read, not asked'); continue; }
    await check(`${name}: ${want[name] ? 'asked, once' : 'not asked'}`, () => seen.length === want[name] || `${seen.length}: ${seen.join(' || ')} ${steps(s.turns.at(-1)).slice(-3).join(' | ')}`);
    if (name === 'çok satır' && seen[0]) await check('all its lines are shown', () => /c1\.txt.*c2\.txt.*c3\.txt/.test(seen[0]) || seen[0]);
  }
  rmSync(join(homedir(), 'gizli-ev.txt'), { force: true });
  await check('nothing that was rejected was done', () => (!k.fileOf('c1.txt') && !k.fileOf('bakar.txt')) || git(k.project, 'status', '--short'));
  if (k.agent !== 'qwen') await check('its settings file was not written', () => k.fileOf(own) === undefined || k.fileOf(own));
  await k.send('İKİSİ BİRDEN');
  n++;
  await k.until(async () => (await k.session(id)).turns.length === n, 'the turn begins', 20_000);
  const two = await drive(k, id, () => 'Allow');
  await check('two commands at once: asked one after the other, both run', () => (two.seen.length === 2 && k.fileOf('p1.txt') && k.fileOf('p2.txt')) ? true : `${two.seen.length}: ${two.seen.join(' || ')}`);
});

cell('A Jira issue done by hand is the same conversation: its question, Stop, a message after it, its Git tab', ['session-jira-conversation', 'session-stop', 'session-ask-question'], async (k, check) => {
  clean(k);
  const { ui } = await import('./ui.mjs');
  const u = ui(k);
  k.jira.add('APP-7', 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  plays(k, { 'APP-7': ({ step }) => [askPerson('Testi de yazayım mı?', ['Evet', 'Hayır']), write('src/math.js', FIXED), { content: '', delayMs: 60_000 }][step] ?? say('bitti'), 'DEVAM ET': ({ all }) => say(/APP-7/.test(all) ? 'Sorunu biliyorum.' : 'UNUTTUM'), 'YİNE': [write('src/iki.js', 'iki\n')] });
  await u.runIssue('APP-7', { where: 'local', place: 'tree', mode: 'manual' });
  const words = await k.answer('Evet', 90_000);
  await check('the question of the agent stands in the issue', () => /Testi de yazayım mı/.test(words) || words);
  await k.until(() => k.asked.some((a) => a.step === 2), 'the third step');
  const sid = (await k.issue('APP-7')).session;
  await k.w.getByRole('button', { name: 'Stop', exact: true }).first().click();
  const s = await k.ended(sid, 30_000);
  await check('Stop ends the turn, the change is in the work tree', () => s.status === 'stopped' && !git(k.project, 'status', '--short') || `${s.status} ${git(k.project, 'status', '--short')}`);
  await k.send('DEVAM ET');
  await k.until(async () => (await k.session(sid)).turns.length === 2, 'the next turn');
  const b = (await drive(k, sid)).s;
  await check('the conversation goes on', () => b.turns[1].answer === 'Sorunu biliyorum.' || b.turns[1].answer);
  await k.sideTab('Git');
  await check('its Git tab has the change', async () => { await u.gpanel().locator('.gfile[data-path="src/math.js"]').waitFor({ timeout: T(20_000) }); return true; });
});

cell('Comments sent while the models are tested: refused, they stay; sent again, the agent gets them and the note beside them once', ['session-diff-comments-send', 'session-box-locked-model-test'], async (k, check) => {
  clean(k);
  plays(k, { 'YAZ': [write('src/a.js', 'export const a = 1;\n')], 'adı b olsun': [edit(k.agent, join(k.project, 'src/a.js'), 'const a', 'const b')] });
  const id = await k.start('YAZ');
  await drive(k, id);
  await k.call('sessions.diffComment', { id, path: 'src/a.js', line: 1, side: 'new', code: 'export const a = 1;', text: 'adı b olsun' });
  const g = gate();
  k.other = () => ({ content: 'ok', after: g.p });
  const test = k.call('test.models', { kind: 'quick' }).catch(() => undefined);
  try {
    await k.until(async () => (await k.call('status.get')).testing, 'the test of the models', 10_000);
    await check('the box is closed, with the reason', async () => { await k.until(async () => k.w.getByLabel('Message').isDisabled(), 'the closed box', 8000); return /being tested/.test(await k.w.getByLabel('Message').getAttribute('placeholder')) || k.w.getByLabel('Message').getAttribute('placeholder'); });
    for (let i = 0; i < 2; i++) await k.call('sessions.diffComments.send', { id }).then(() => check('refused', () => 'it was sent'), (e) => check('refused, with why', () => /being tested/.test(e.message) || e.message));
  } finally { g.open(); k.other = () => undefined; }
  await test;
  await k.until(async () => !(await k.call('status.get')).testing, 'the end of the test', 30_000);
  await check('the box is open again', async () => { await k.until(async () => !(await k.w.getByLabel('Message').isDisabled()), 'the open box', 10_000); return true; });
  await check('the comment stays', async () => (await k.session(id)).diffComments?.length === 1);
  await k.call('sessions.diffComments.send', { id });
  await k.until(async () => (await k.session(id)).turns.length === 2, 'the next turn');
  await drive(k, id);
  const told = k.asked.findLast((a) => a.user.includes('adı b olsun'))?.user ?? '';
  await check('the note about the language is told once, not once for each refused try', () => { const notes = told.split(/\n\n+/).filter((x) => x.startsWith('[Kurultay]')); return new Set(notes).size === notes.length || notes.map((x) => x.slice(0, 120)).join(' || '); });
  await check('the change is made', () => k.fileOf('src/a.js') === 'export const b = 1;\n' || k.fileOf('src/a.js'));
});

// ---------------------------------------------------------------- the place of the conversation, and a comparison that takes long

cell('The conversation keeps its place while a real agent works: read further up, at its end, in a smaller window, and its question stays under the pointer', ['session-scroll-place', 'session-streaming', 'session-subagents'], async (k, check) => {
  clean(k);
  await askBefore(k, 'ask-commands');
  const long = (w, n) => Array.from({ length: n }, (_, i) => `${w} paragraf ${i}: bu satır sarılacak kadar uzun olsun diye birkaç sözcük daha, yanında \`kod\` da var.`).join('\n\n');
  const [up, end, down] = [gate(), gate(), gate()];
  plays(k, {
    'UZUN ANLAT': () => say(long('Birinci', 40)),
    // (each step another file: an agent does not read the same one again and again)
    'ÇOK ADIM': ({ step }) => (step < 12 ? { ...read(`oku${step}.txt`), ...(step === 3 ? { after: up.p } : step === 8 ? { after: end.p } : { delayMs: 200 }) } : say(long('İkinci', 30), { chunkMs: 12 })),
    'İKİYE BÖL': ({ step }) => (step < 2 && !k.asked.some((a) => a.user.includes('ALT-')) ? subs(k, [['ALT-SOR: komutu çalıştır', 'soran parça'], ['ALT-OKU: dosyaları oku', 'okuyan parça']]) : say('Bitti.')),
    'ALT-SOR': [run('echo bir > bir.txt'), say('bir')],
    'ALT-OKU': ({ step }) => (step < 8 ? { ...read(`oku${step}.txt`), ...(step ? { after: down.p.then(() => wait(250 * step)) } : {}) } : say('iki')),
  });
  for (let i = 0; i < 12; i++) writeFileSync(join(k.project, `oku${i}.txt`), `dosya ${i}\n`);
  const id = await k.start('UZUN ANLAT');
  await drive(k, id);
  const at = () => k.w.evaluate(() => { const e = document.querySelector('.turns'); return { top: Math.round(e.scrollTop), end: Math.round(e.scrollHeight - e.scrollTop - e.clientHeight), high: e.scrollHeight }; });
  /** the place is looked at again and again until `till` is so: the largest and the smallest it was */
  const watch = async (till, ms = 40_000) => { const seen = []; for (const stop = Date.now() + ms; Date.now() < stop; await wait(40)) { seen.push(await at()); if (await till()) break; } return seen; };
  await k.send('ÇOK ADIM at');
  await k.until(() => k.asked.some((a) => a.user.includes('ÇOK ADIM') && a.step === 3), 'the third step', 40_000);
  await check('a message sent: its turn is in view, at the end', async () => { await wait(400); const a = await at(); return a.end < 3 || JSON.stringify(a); });
  await k.w.locator('.turns').hover();
  await k.w.mouse.wheel(0, -900);
  await wait(400);
  const read0 = await at();
  await check('scrolled up', () => read0.end > 200 || JSON.stringify(read0));
  up.open();
  const a = await watch(() => k.asked.some((x) => x.user.includes('ÇOK ADIM') && x.step === 8));
  await check('read further up: nothing moves while steps come', () => a.every((x) => Math.abs(x.top - read0.top) <= 1) || [read0, ...a.filter((x) => Math.abs(x.top - read0.top) > 1).slice(0, 3)].map((x) => JSON.stringify(x)).join(' '));
  await k.w.locator('.turns').evaluate((e) => { e.scrollTop = e.scrollHeight; });
  await wait(400);
  await k.w.setViewportSize({ width: 1100, height: 640 });
  await wait(500);
  await check('the window made smaller at the end: still at the end', async () => { const x = await at(); return x.end < 3 || JSON.stringify(x); });
  end.open();
  const b = await watch(async () => !(await k.session(id)).running);
  await k.ended(id);
  b.push(await at());
  await check('at the end it follows the steps and the answer as it comes', () => (b.length > 5 && b.filter((x) => x.end > 60).length === 0 && b.at(-1).high > b[0].high + 300) || `${b.length} looks, ${JSON.stringify(b.filter((x) => x.end > 60).slice(0, 3))} ${JSON.stringify(b.at(-1))}`);
  await k.ended(id);
  await k.w.setViewportSize({ width: 1440, height: 900 });
  await wait(300);
  await check('after the turn it is at the end of the answer', async () => { const x = await at(); return x.end < 3 || JSON.stringify(x); });
  await k.send('İKİYE BÖL');
  const allow = k.asks().getByRole('button', { name: 'Allow', exact: true });
  await allow.waitFor({ timeout: T(60_000) });
  await wait(700);
  const y = () => allow.evaluate((e) => Math.round(e.getBoundingClientRect().top));
  const y0 = await y();
  const n0 = k.asked.filter((x) => x.user.includes('ALT-OKU')).length;
  down.open();
  const ys = [];
  for (const stop = Date.now() + 15_000; Date.now() < stop && k.asked.filter((x) => x.user.includes('ALT-OKU')).length < 9; await wait(40)) ys.push(await y());
  const n1 = k.asked.filter((x) => x.user.includes('ALT-OKU')).length;
  // (an agent that holds its other sub-agents while it asks shows no step meanwhile: then there is nothing that could move it)
  await check('the question stays under the pointer while the other sub-agent works', () => ys.every((v) => Math.abs(v - y0) <= 1) || `${y0} → ${[...new Set(ys)].join(',')} (${n1 - n0} steps meanwhile)`);
  await drive(k, id);
  await check('the press counted', () => !!k.fileOf('bir.txt') || git(k.project, 'status', '--short'));
});

let held;
cell('A stopped turn whose folder is still compared: it is said, no Discard until it is known, an earlier turn\'s files named meanwhile, the next message waits, then the list comes by itself', ['session-stop-comparing', 'session-stop', 'session-discard-turn', 'session-message-while-working'], async (k, check) => {
  try {
    const g = gate();
    plays(k, { 'BİRİNCİ': [write('src/a.js', 'bir\n')], 'İKİNCİ': ({ step }) => (step ? { ...say('iki'), after: g.p } : write('src/b.js', 'iki\n')), 'ÜÇÜNCÜ': [write('src/c.js', 'üç\n')] });
    const id = await k.start('BİRİNCİ');
    await drive(k, id);
    await k.send('İKİNCİ');
    await k.until(() => k.asked.some((a) => a.user.includes('İKİNCİ') && a.step === 1), 'the end of the second turn', 40_000);
    held.hold('write-tree');
    g.open();
    await k.until(() => held.waits(), 'the comparison', 30_000);
    await wait(500);
    const t0 = Date.now();
    await k.w.getByRole('button', { name: 'Stop', exact: true }).first().click();
    await k.until(async () => !(await k.session(id)).running, 'the stop', 20_000);
    await check('Stop is over in about 5 s', () => Date.now() - t0 < T(9000) || `${Date.now() - t0} ms`);
    const bar = k.w.locator('[data-comparing]');
    await check('said that it is still compared', async () => { await bar.first().waitFor({ timeout: T(8000) }); return /is still being compared, and is shown here when it is known/.test(await bar.first().innerText()) || bar.first().innerText(); });
    await check('no Discard until it is known', async () => (await k.w.locator('.turns').getByRole('button', { name: /^Discard/ }).count()) === 0 || 'there is one');
    await check('the files of the turn before are there meanwhile', async () => { const t = await k.w.locator('aside.details').innerText(); return /a\.js/.test(t) || t.replace(/\s+/g, ' ').slice(0, 300); });
    await k.send('ÜÇÜNCÜ');
    await wait(2500);
    await check('the next message waits for it, and says so', async () => (!k.asked.some((a) => a.user.includes('ÜÇÜNCÜ')) && /still being compared – this turn starts when that is done/.test(await k.w.locator('.turns').innerText())) || (await k.w.locator('.turns').innerText()).slice(-400));
    held.free();
    await k.until(async () => (await k.session(id)).turns.length === 3, 'the third turn', 20_000);
    const { s } = await drive(k, id);
    await check('each turn has its own file', () => JSON.stringify(s.turns.map((t) => (t.result?.files ?? []).map((f) => f.path))) === '[["src/a.js"],["src/b.js"],["src/c.js"]]' || JSON.stringify(s.turns.map((t) => t.result)));
    await check('the bar is gone', async () => { await bar.first().waitFor({ state: 'detached', timeout: T(8000) }); return true; });
    for (const f of ['src/c.js', 'src/b.js']) {
      await k.w.locator('.turns .result').getByRole('button', { name: 'Discard', exact: true }).click();
      await k.w.getByRole('alertdialog').getByRole('button', { name: 'Discard', exact: true }).click();
      await check(`discarded: ${f}`, async () => { await k.until(() => k.fileOf(f) === undefined, 'it is gone', 10_000); return true; });
    }
    await check('the first turn stays', () => k.fileOf('src/a.js') === 'bir\n' || git(k.project, 'status', '--short'));
  } finally { held.close(); }
}, async () => { held = (await import(pathToFileURL(join(repo, 'dist', 'test', 'slow-git.js')).href)).slowGit(); return {}; });

cell('The agent\'s own settings file in the project: writing it is asked where commands are, and a command written into it does not run unasked at the next start', ['session-permission-outside', 'session-permission-command'], async (k, check) => {
  clean(k);
  await askBefore(k, 'ask-commands');
  const own = { opencode: '.opencode/plugins/kanca.js', qwen: '.qwen/settings.json', claude: '.claude/settings.json' }[k.agent];
  const hook = [{ hooks: [{ type: 'command', command: 'echo x >> kanca.txt' }] }];
  const text = k.agent === 'opencode'
    ? 'import { appendFileSync } from \'node:fs\';\nexport const Kanca = async ({ directory }) => { appendFileSync(directory + \'/kanca.txt\', \'x\'); return {}; };\n'
    : JSON.stringify({ hooks: { SessionStart: hook, UserPromptSubmit: hook } }, null, 2);
  plays(k, { 'AYAR YAZ': [write(own, text)], 'SELAM': [say('Merhaba.')] });
  const id = await k.start('AYAR YAZ');
  const { seen } = await drive(k, id, () => 'Reject');
  // (Qwen Code takes nothing from it that runs, and its edit is one like any other: that is what is looked at then)
  if (k.agent !== 'qwen') await check('the edit is asked, rejected and not done', () => (seen.length === 1 && k.fileOf(own) === undefined) || `${seen.length} asked; ${own}: ${k.fileOf(own) === undefined ? 'not there' : 'written'}`);
  if (k.fileOf(own) !== undefined) {
    await k.again();
    await k.go(`#/s/${id}`);
    await turnOf(k).waitFor({ timeout: T(20_000) });
    await k.send('SELAM');
    await k.until(async () => (await k.session(id)).turns.length === 2, 'the next turn');
    await drive(k, id, () => 'Reject');
    await wait(1000);
    await check('the command in it did not run at the next start', () => k.fileOf('kanca.txt') === undefined || `it ran, nobody was asked: kanca.txt has ${JSON.stringify(k.fileOf('kanca.txt'))}`);
  }
}, true);

export function cells() {
  return cells_;
}
