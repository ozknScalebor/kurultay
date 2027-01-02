// Settings changed in the window (or by hand in their files), and what follows from them in a real work: the models and
// their servers, each agent's own settings (Agent Core), the Jira work, the git server and its requests, General.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, loadavg } from 'node:os';
import { join } from 'node:path';
import { answerOf, choose, clean, edit, esc, fileOf, fill, filesUnder, filesWith, kept, more, others, pickModel, quiet, rawOf, settings, sleep, startIn, steps, sub, temp, times } from './cells-agents.mjs';
import { bridged, textOf } from './bridge.mjs';
import { call, FIXED, finding, gate, git, NAMES, read, repo, run, say, write } from './kit.mjs';
import { ui } from './ui.mjs';
import { pathToFileURL } from 'node:url';

const { startMockServer } = await import(pathToFileURL(join(repo, 'dist', 'src', 'mock', 'server.js')).href);
void [sub, edit, startIn, read, others];

const PART = [];
/** on a machine that does far more than it can, every wait is given more time: as often as works stand in the line for its processors */
const slow = () => Math.max(1, Math.min(4, loadavg()[0] / cpus().length / 2));
const T = (ms) => Math.round(ms * slow());
/** the kit's own waits, with the same patience */
const patient = (k) => {
  if (k.patient) return k;
  const { until, toast, answer, issueIn } = k;
  return Object.assign(k, {
    patient: true,
    until: (fn, what, ms = 60_000) => until(fn, what, T(ms)), toast: (re, ms = 30_000) => toast(re, T(ms)),
    answer: (name, ms = 60_000) => answer(name, T(ms)), issueIn: (key, states, ms = 120_000) => issueIn(key, states, T(ms)),
  });
};
const cell = (name, features, runIt, own) => PART.push({ name, features, run: Object.assign((k, check) => runIt(patient(k), check), { toString: () => String(runIt) }), ...(own ? { own } : {}) });
export function cells({ host }) {
  // (a cell for one git server is left to the run of that one)
  return PART.filter((c) => !c.own?.hosts || c.own.hosts.includes(host));
}

/** config.json changed by hand, as a person does it in an editor */
const byHand = (k, fn) => { const f = join(k.home, 'config.json'); writeFileSync(f, JSON.stringify(fn(JSON.parse(readFileSync(f, 'utf8'))), null, 2)); };
const inSettings = (k, fn) => { const f = join(k.home, 'settings.json'); writeFileSync(f, JSON.stringify(fn(fileOf(k)), null, 2)); };
const body = (r) => r.body;
/** a field of an address, a key or a name (Settings › Models, Jira, Git), by the words over it */
const acc = (k, words) => k.w.locator('label.field', { hasText: words }).locator('input').first();
/** an issue run alone in a work tree; gives its row at the end */
async function auto(k, key, text, o = {}) {
  k.jira.add(key, o.title ?? 'Bir iş', text);
  await ui(k).runIssue(key, { where: 'local', place: 'tree', mode: 'auto' });
  return o.meanwhile ? undefined : k.issueIn(key, ['mr', 'done', 'failed', 'paused', 'nochange', 'waiting'], o.ms ?? 120_000);
}
const DO = ({ step, all }, key, text = 'Düzeltildi.') => (all.includes(key) ? [write(`src/${key.toLowerCase()}.js`, `export const k = '${key}';\n`)][step] ?? say(text) : undefined);

// ---------------------------------------------------------------- Agent Core

const CORE = {
  opencode: { count: 41, number: ['tool_output.max_lines', 7, 0], list: ['instructions', 'docs/kural.md'], text: ['shell', '/bin/bash'], search: ['instruction', 'instructions'], locked: 'providers', home: (v) => v.instructions, launch: /"max_lines": 7/ },
  qwen: { count: 437, number: ['model.maxToolCallsPerTurn', 3], list: ['context.includeDirectories', '/var/lib'], text: ['general.outputLanguage', 'Turkish'], search: ['vim keybindings', 'general.vimMode'], locked: 'tools.approvalMode', launch: /"maxToolCallsPerTurn": 3/ },
  claude: { count: 64, number: ['bashOutputMaxChars', 5000, 100], list: ['claudeMdExcludes', '**/eski/CLAUDE.md'], text: ['language', 'turkish'], search: ['answers in', 'language'], locked: 'includeCoAuthoredBy', launch: /turkish/ },
};
const openRow = async (card, key) => { const row = card.locator(`.corerow[data-key="${key}"]`); await row.waitFor({ state: 'attached' }); await row.evaluate((e) => { const d = e.closest('details'); if (d) d.open = true; }); return row; };

cell('Agent Core: this agent\'s own settings in their groups, found by words, saved in each kind, a wrong one named, shown in "What it starts with", and reset – the other agents\' stay', ['agents-core-settings', 'agents-core-tabs-groups', 'agents-core-search', 'agents-core-save', 'agents-core-launch', 'agents-core-reset'], async (k, check) => {
  const c = CORE[k.agent];
  const other = others(k.agent)[0];
  inSettings(k, (s) => ({ ...s, agentCore: { [other]: { [CORE[other].text[0]]: 'x-other' } } }));
  await settings(k, 'agents');
  const card = k.w.getByRole('region', { name: 'Agent Core' });
  await card.getByRole('tab', { name: k.name }).click();
  await card.locator(`.corerow[data-key="${c.text[0]}"]`).waitFor({ state: 'attached', timeout: T(20_000) });
  const find = card.getByLabel(`Find a setting of ${k.name}`, { exact: true });
  const ph = await find.getAttribute('placeholder');
  await check('how many settings it has', () => Math.abs(Number(/(\d+) settings/.exec(ph)?.[1]) - c.count) < c.count || ph);
  await check('what Kurultay decides is not among them, and one line says how many', async () => ((await card.locator(`.corerow[data-key="${c.locked}"]`).count()) === 0 && /\d+ settings? set by Kurultay/.test(await card.innerText())) || (await card.innerText()).slice(0, 400));
  await find.fill(c.search[0]);
  await check('found by the words of its explanation', async () => { await card.locator(`.corerow[data-key="${c.search[1]}"]`).waitFor({ timeout: T(5000) }); return true; });
  await find.fill('böyle bir ayar yok');
  await sleep(200);
  await check('nothing found: it is said', async () => ((await card.locator('.corerow:not([hidden])').count()) === 0 && /no setting|nothing|none/i.test(await card.innerText())) || `nothing is said: ${(await card.innerText()).replace(/\s+/g, ' ').slice(0, 300)}`);
  await find.fill('');
  const put = async ([key, v]) => { const row = await openRow(card, key); const box = row.locator('input:not([type=search]), textarea').first(); await box.fill(String(v)); await box.press('Tab'); return row; };
  if (c.number[2] !== undefined) { const r = await put([c.number[0], c.number[2]]); await check('a number below the least: refused under its field, not saved', async () => { await r.getByText(/at least|needed/).first().waitFor({ timeout: T(5000) }); return fileOf(k).agentCore?.[k.agent]?.[c.number[0]] === undefined || 'saved'; }); }
  await put(c.number);
  await put(c.text);
  await put(c.list);
  await kept(k, 'the three values', (s) => { const v = s.agentCore?.[k.agent] ?? {}; return v[c.number[0]] === c.number[1] && v[c.text[0]] === c.text[1] && [v[c.list[0]]].flat().join() === c.list[1]; }).catch(() => undefined);
  await check('a number, a text and a list are in the file', () => { const v = fileOf(k).agentCore?.[k.agent] ?? {}; return (v[c.number[0]] === c.number[1] && v[c.text[0]] === c.text[1] && Array.isArray(v[c.list[0]]) && v[c.list[0]].join() === c.list[1]) || JSON.stringify(v); });
  await card.getByRole('button', { name: 'What it starts with' }).click();
  const dlg = k.w.getByRole('alertdialog', { name: `What ${k.name} starts with` });
  await dlg.waitFor({ timeout: T(20_000) });
  const t = await dlg.textContent();
  await check('"What it starts with" has the changed values, and no key', () => (c.launch.test(t) && !/sk-|glpat/.test(t)) || t.slice(0, 600));
  await dlg.getByRole('button', { name: 'Close' }).first().click();
  // (only OpenCode is started with the rule of "Ask before" in its file; the others are asked by Kurultay while they work)
  if (k.agent === 'opencode') {
    inSettings(k, (s) => ({ ...s, agents: { ...s.agents, permissions: 'ask-all' } }));
    await sleep(500);
    await card.getByRole('button', { name: 'What it starts with' }).click();
    await dlg.waitFor({ timeout: T(20_000) });
    const all = (await dlg.textContent()).replace(/\s+/g, ' ');
    const rule = /"action": "edit"[^}]*|"edit"[^}]{0,80}/.exec(all)?.[0] ?? '';
    await check('"Ask before: Everything" is what it starts with, too', () => /ask/.test(rule) || `the rule for edits: ${rule || all.slice(0, 300)}`);
    await dlg.getByRole('button', { name: 'Close' }).first().click();
  }
  await card.getByRole('button', { name: 'Reset to defaults' }).click();
  const ask = k.w.getByRole('alertdialog', { name: `Reset ${k.name}?` });
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await check('Cancel: nothing is reset', () => !!fileOf(k).agentCore?.[k.agent] || 'gone');
  await card.getByRole('button', { name: 'Reset to defaults' }).click();
  await ask.getByRole('button', { name: 'Reset', exact: true }).click();
  await k.toast(new RegExp(`${k.name}: back to its defaults`));
  await check('reset: this agent\'s values are gone, the other\'s stay', () => (fileOf(k).agentCore?.[k.agent] === undefined && fileOf(k).agentCore?.[other]?.[CORE[other].text[0]] === 'x-other') || JSON.stringify(fileOf(k).agentCore));
  await check('no button to reset what is not changed', async () => { await sleep(300); const b = card.getByRole('button', { name: 'Reset to defaults' }); return !(await b.count()) || !(await b.isVisible()) || 'still there'; });
}, true);

cell('Agent Core: a changed setting changes what the agent does in its next session – its rules, its language, its limit of steps, how much of an output it gets; one it no longer knows is no harm', ['agents-core-effect', 'agents-core-earlier-version', 'agents-step-limit'], async (k, check) => {
  const raw = rawOf(k);
  mkdirSync(join(k.project, 'docs'), { recursive: true });
  writeFileSync(join(k.project, 'docs', 'kural.md'), 'KURAL-CORE: kısa yaz.\n');
  mkdirSync(join(k.project, 'eski'), { recursive: true });
  writeFileSync(join(k.project, 'eski', 'CLAUDE.md'), 'ESKI-KURAL\n');
  const values = { opencode: { instructions: ['docs/kural.md'], 'tool_output.max_lines': 12 }, qwen: { 'general.outputLanguage': 'Turkish', 'model.maxToolCallsPerTurn': 3 }, claude: { language: 'turkish', bashOutputMaxChars: 5000 } }[k.agent];
  inSettings(k, (s) => ({ ...s, agentCore: { [k.agent]: { ...values, 'eski.surum.ayari': 'x' } } }));
  k.script = ({ user, step }) => (/uzun çıktı/.test(user) ? [run('seq 1 9000')][step] ?? say('Gördüm.') : /çok adım/.test(user) ? (step < 6 ? read(['README.md', 'package.json', 'test.js', 'src/math.js', 'docs/kural.md', 'README.md'][step]) : say('Altısı bitti.')) : say('Tamam.'));
  await settings(k, 'agents');
  const card = k.w.getByRole('region', { name: 'Agent Core' });
  await card.getByRole('tab', { name: k.name }).click();
  await check('the one it no longer has stands in a group of its own, to be taken away', async () => { await card.locator('.corerow[data-key="eski.surum.ayari"]').waitFor({ state: 'attached', timeout: T(10_000) }); return /earlier version/i.test(await card.innerText()) || (await card.innerText()).slice(0, 500); });
  const id = await k.start('uzun çıktı al');
  await k.answer('Allow');
  let s = await k.ended(id);
  await check('the agent starts and answers', async () => /Gördüm/.test(await answerOf(k)) || JSON.stringify(s.turns[0].result));
  const first = raw.find((r) => r.tools.length);
  const out = textOf(raw.filter((r) => r.messages.at(-1)?.role === 'tool').at(-1)?.messages.at(-1)?.content);
  if (k.agent === 'opencode') {
    await check('"instructions": the file named there is among its rules', () => first.words.includes('KURAL-CORE') || 'not told');
    await check('"tool_output.max_lines": of 9000 lines it gets about twelve', () => (out.split('\n').length < 60 && out.includes('\n9000') !== out.includes('\n4000')) || `${out.split('\n').length} lines`);
  } else if (k.agent === 'qwen') await check('"outputLanguage": it is told to answer in Turkish', () => /Turkish/.test(first.words) || 'not told');
  else {
    await check('"language": it is told to answer in Turkish', () => /turkish/i.test(first.words) || 'not told');
    await check('"bashOutputMaxChars": of 44,000 characters it gets about 5000', () => out.length < 9000 || `${out.length} characters`);
  }
  s = await more(k, id, 'çok adım yap');
  if (k.agent === 'qwen') {
    await check('"maxToolCallsPerTurn 3": the turn ends with the reason, not as done', async () => (s.turns.at(-1).result?.status === 'failed' && /step limit/.test((await k.w.locator('.turn').last().innerText()))) || `${JSON.stringify(s.turns.at(-1).result)} ${(await k.w.locator('.turn').last().innerText()).slice(0, 300)}`);
    k.script = () => say('Devam ettim.');
    await more(k, id, 'devam et');
    await check('"go on" goes on', async () => /Devam ettim/.test(await answerOf(k)) || answerOf(k));
  } else await check('no limit of steps is set: all six are done', async () => /Altısı bitti/.test(await answerOf(k)) || answerOf(k));
}, true);

cell('"Ask before" changed while a session is open counts for its next message', ['agents-ask-before-setting', 'agents-ask-before', 'agents-mcp-servers'], async (k, check) => {
  k.script = ({ user, step }) => { const n = /komut (\d)/g.exec(user.split(/\n{2,}/).at(-1))?.[1]; return n ? [run(`node -e "require('fs').writeFileSync('k${n}.txt','x')"`)][step] ?? say('Bitti.') : undefined; };
  const id = await k.start('komut 1');
  await check('"Commands": asked', async () => /k1\.txt/.test(await k.answer('Allow')) || 'not asked');
  await k.ended(id);
  await choose(k, 'Ask before', 'auto', 'agents.permissions');
  await k.go(`#/s/${id}`);
  await k.w.locator('.turn').first().waitFor();
  await k.send('komut 2');
  await k.until(async () => (await k.session(id)).turns.length === 2, 'turn 2');
  let asked = await quiet(k, id);
  await check('changed to "Nothing": the next message of the open session asks nothing', () => !asked.length || `still asked: ${asked.join(' | ')}`);
  await choose(k, 'Ask before', 'ask-all', 'agents.permissions');
  k.script = ({ user, step }) => (/yaz 3/.test(user.split(/\n{2,}/).at(-1)) ? [write('y3.txt', 'x\n')][step] ?? say('Bitti.') : undefined);
  await k.go(`#/s/${id}`);
  await k.w.locator('.turn').nth(1).waitFor();
  await k.send('yaz 3');
  await k.until(async () => (await k.session(id)).turns.length === 3, 'turn 3');
  asked = await quiet(k, id);
  await check('changed to "Everything": its next edit is asked', () => asked.length === 1 || `asked ${asked.length}: ${asked.join(' | ')}`);
  await choose(k, 'Ask before', 'ask-commands', 'agents.permissions');
}, true);

// ---------------------------------------------------------------- the models

cell('models added and removed in the window while a work runs: the lists change at once, the work goes on with one that is left, the next is the primary', ['models-list-add-remove', 'models-sidebar-info', 'models-short-name'], async (k, check) => {
  const g = gate();
  k.script = ({ user, step, model }) => (/uzun iş/.test(user) ? [write('a.txt', '1\n'), { ...read('README.md'), after: g.p }][step] ?? say(`Bitti (${model}).`) : say(`Cevap ${model}.`));
  const id = await k.start('uzun iş');
  await k.until(() => k.asked.some((a) => a.step === 1), 'the work runs');
  await settings(k, 'models');
  await k.w.getByRole('button', { name: 'Remove model' }).first().click();
  await kept(k, 'one model', (c) => (c.models ?? c.endpoints?.[0]?.models ?? []).length === 1, 'config.json');
  await check('the table and the sidebar have one model left', async () => { await k.w.waitForFunction(() => document.querySelectorAll('.modelgrid [data-model]').length === 1, null, { timeout: T(10_000) }); return true; });
  g.open();
  const s = await k.ended(id);
  await k.go(`#/s/${id}`);
  await k.w.locator('.answer').first().waitFor();
  await check('the work that ran goes on with the model that is left', async () => /Bitti \((alfa|beta)\)/.test(await answerOf(k)) || `${await answerOf(k)} ${JSON.stringify(s.turns[0].result)}`);
  await more(k, id, 'yeni soru');
  await check('the next turn is on beta', async () => /Cevap beta/.test(await answerOf(k)) || answerOf(k));
  await settings(k, 'models');
  await k.w.getByRole('button', { name: '+ Add model' }).click();
  await k.w.getByLabel('Model name').last().fill('alfa');
  await k.w.getByLabel('Model name').last().press('Enter');
  await k.w.locator('.modelgrid [data-model="alfa"]').waitFor({ timeout: T(10_000) });
  await k.until(async () => (await k.call('status.get')).models.filter((m) => m.ok).length === 2, 'both answer', 60_000);
  await k.go(`#/new/${encodeURIComponent(k.project)}`);
  await pickModel(k, 'alfa');
  await check('the one added can be picked at once', async () => /alfa/.test(await k.w.getByRole('button', { name: 'Model', exact: true }).innerText()) || 'not');
  clean(k);
}, true);

cell('two model servers in config.json, values for a model and ${VAR} written by hand: both are used, the values reach the server, a save from the screen keeps all of it; one server down, the other works', ['models-several-servers', 'models-per-model-config', 'settings-env-vars', 'models-api-key'], async (k, check) => {
  const raw = rawOf(k);
  const answers = [];
  const two = await startMockServer([Object.assign(bridged({ id: 'gama', quality: 'good', tools: true, ctx: 131_072, handler: (r) => { if (r.messages[0]?.content !== 'You are the test agent.') return undefined; answers.push(r.body); return { content: 'İkinci sunucudan.' }; } }), { ctx: 131_072 })]);
  try {
    byHand(k, (c) => {
      const base = c.baseUrl ?? c.endpoints[0].baseUrl;
      const { baseUrl, models, apiKey, ...rest } = c;
      void [baseUrl, models, apiKey];
      return { ...rest, endpoints: [{ name: 'bir', baseUrl: '${KUR_BIR:-' + base + '}', apiKey: '${KUR_ANAHTAR}', models: [{ id: 'alfa', temperature: 0.33, maxOutputTokens: 3000, extraBody: { top_k: 17 }, primary: true }, { id: 'beta', disabled: true }] }, { name: 'iki', baseUrl: two.url, apiKey: 'sk-iki', models: ['gama'] }], ozel: { benim: 1 } };
    });
    await k.again();
    await k.until(async () => (await k.call('status.get')).models.some((m) => m.name === 'gama' || JSON.stringify(m).includes('gama')), 'the second server\'s model', 30_000);
    await k.call('test.models', { kind: 'quick' }).catch(() => undefined);
    k.script = () => say('Birinci sunucudan.');
    const id = await k.start('merhaba', { before: () => pickModel(k, 'alfa') });
    await k.ended(id);
    await check('the first server answers, its address from ${VAR:-default}', async () => /Birinci sunucudan/.test(await answerOf(k)) || answerOf(k));
    const b = body(raw.filter((r) => r.tools.length).at(-1) ?? {}) ?? {};
    await check('the values of the model are in the request', () => (b.temperature === 0.33 && b.top_k === 17 && (b.max_tokens ?? b.max_completion_tokens) <= 3000) || JSON.stringify({ temperature: b.temperature, top_k: b.top_k, max: b.max_tokens ?? b.max_completion_tokens }));
    await check('the key stands only in config.json', () => { const f = filesWith(k.home, 'sk-GERCEK-1').filter((x) => !x.endsWith('config.json')); return !f.length || f.join(', '); });
    k.down.add('alfa');
    await pickModel(k, 'gama@iki').catch(() => pickModel(k, 'gama'));
    await more(k, id, 'ikinci');
    await check('the second server\'s model works while the first is down', async () => (/İkinci sunucudan/.test(await answerOf(k)) && answers.length > 0) || answerOf(k));
    k.down.clear();
    // a save from the screen
    await settings(k, 'models');
    await k.w.getByLabel('Short name').first().fill('Alfacık');
    await k.w.getByLabel('Short name').first().press('Tab');
    await kept(k, 'the short name', (c) => JSON.stringify(c).includes('Alfacık'), 'config.json');
    const c = fileOf(k, 'config.json');
    const e1 = c.endpoints?.[0] ?? c;
    await check('after a save from the screen: both servers, the values, ${VAR} and what Kurultay does not know are still there', () => (c.endpoints?.length === 2 && c.endpoints[1].models?.[0] === 'gama' && /\$\{KUR_BIR/.test(e1.baseUrl) && e1.apiKey === '${KUR_ANAHTAR}' && e1.models[0].temperature === 0.33 && e1.models[0].extraBody.top_k === 17 && c.ozel?.benim === 1) || JSON.stringify(c).slice(0, 800));
    await check('the short name is in the sidebar', async () => { await k.w.locator('.side .status .minfo').click(); await k.w.locator('.side .status').getByText('Alfacık').first().waitFor({ timeout: T(10_000) }); return true; });
  } finally { await two.close(); }
}, { env: { KUR_ANAHTAR: 'sk-GERCEK-1' } });

cell('a helper server set in the window: the commit message comes from it, the work from the main one; gone, the main one writes it', ['models-helper-server'], async (k, check) => {
  const u = ui(k);
  let asked = 0;
  const two = await startMockServer([{ id: 'minik', quality: 'good', tools: true, ctx: 32_768, handler: (r) => { const t = textOf(r.messages.at(-1)?.content); if (/commit message/i.test(t)) { asked++; return { content: '```\nfix: minikten geldi\n```' }; } return undefined; } }]);
  try {
    await settings(k, 'models');
    await acc(k, 'Helper server').fill(two.url);
    await acc(k, 'Helper server').press('Tab');
    await acc(k, 'Helper models').fill('minik');
    await acc(k, 'Helper models').press('Tab');
    await kept(k, 'the helper', (c) => JSON.stringify(c.helper ?? {}).includes('minik'), 'config.json');
    await sleep(1500);
    k.script = ({ user, step, model }) => (/düzelt/.test(user) ? [write('src/math.js', FIXED)][step] ?? say(`Bitti (${model}).`) : undefined);
    const id = await k.start('toplamayı düzelt');
    await k.ended(id);
    await check('the work is on the main server', async () => /Bitti \(alfa\)/.test(await answerOf(k)) || answerOf(k));
    await k.sideTab('Git');
    await u.stage();
    const box = k.w.locator('[data-git] textarea');
    await check('the commit message is the helper\'s', async () => (asked > 0 && (await box.inputValue()) === 'fix: minikten geldi') || `${asked} requests, ${await box.inputValue()}`);
    await k.go(`#/new/${encodeURIComponent(k.project)}`);
    await k.w.getByRole('button', { name: 'Model', exact: true }).click();
    const dlg = k.w.getByRole('dialog', { name: 'Choose the model' });
    await check('the helper is not offered for a work', async () => (await dlg.locator('.pickrow[data-model^="minik"]').count()) === 0 || 'it is');
    await k.w.keyboard.press('Escape');
  } finally { await two.close(); }
  await k.go(`#/s/${(await k.call('status.get'), await k.sid()) ?? ''}`).catch(() => undefined);
  const r = await k.call('git.message', { project: k.project }).catch((e) => e.message);
  await check('the helper\'s server is gone: the main model writes it', () => /add the two numbers/.test(JSON.stringify(r)) || JSON.stringify(r));
  clean(k);
}, true);

cell('the total time per request (here 4 s): an answer of the work that takes longer is not cut', ['models-total-time'], async (k, check) => {
  k.script = () => say(`${Array.from({ length: 90 }, (_, i) => `kelime${i}`).join(' ')} SON.`, { chunkMs: 100 });
  const t0 = Date.now();
  const id = await k.start('uzun cevap');
  const s = await k.ended(id, 90_000);
  await check('it took longer than the limit', () => Date.now() - t0 > 5000 || `${Date.now() - t0} ms – the cell proves nothing`);
  await check('the whole answer is there ("Upper limit for one answer of a model" is for small requests only)', async () => /SON\./.test(await answerOf(k)) || `${await answerOf(k)} ${JSON.stringify(s.turns[0].result)}`);
}, { settings: { llm: { timeoutMs: 4000 } } });

// ---------------------------------------------------------------- the Jira work

cell('Settings › Jira and Agents for the Jira work: its model, its comments off, the status after the request, the branch\'s name, the repository chosen already', ['agents-jira-model', 'jira-write-comments', 'jira-transition', 'jira-repos', 'jira-advanced'], async (k, check) => {
  await fill(k, 'agents', 'Model of the Jira work', 'beta');
  await settings(k, 'jira');
  const box = k.w.getByLabel('Move the issue to', { exact: true });
  await box.fill('In Review');
  await box.press('Tab');
  const repos = k.w.getByLabel('Repository per Jira project', { exact: true });
  await repos.fill(JSON.stringify({ APP: k.host.repoUrl }));
  await repos.press('Tab');
  await k.w.locator('.setrow[data-path="jira.comment"]').getByRole('switch').or(k.w.locator('.setrow[data-path="jira.comment"] input[type=checkbox]')).first().click();
  await kept(k, 'the four', (s) => s.agents.jiraModel === 'beta' && s.jira.transition === 'In Review' && s.jira.comment === false && s.jira.repos.APP);
  inSettings(k, (s) => ({ ...s, gitlab: { ...s.gitlab, branchPrefix: 'is/{key}-deniz' } }));
  k.script = (r) => DO(r, 'APP-960') ?? DO(r, 'APP-961');
  let row = await auto(k, 'APP-960', 'Bir dosya ekle.');
  await check('done', () => row.state === 'mr' || `${row.state}: ${row.detail}`);
  await check('on the model of the settings', () => { const m = [...new Set(k.asked.filter((a) => a.all.includes('APP-960')).map((a) => a.model))]; return m.join() === 'beta' || m.join(); });
  await check('comments off: none was written', () => !k.jira.comments.some((c) => c.key === 'APP-960') || k.jira.comments.filter((c) => c.key === 'APP-960').map((c) => c.body.slice(0, 100)).join(' | '));
  await check('the issue was moved to "In Review"', async () => { await k.until(() => k.jira.transitions.some((t) => t.key === 'APP-960'), 'the move', 10_000).catch(() => undefined); return k.jira.transitions.filter((t) => t.key === 'APP-960').map((t) => t.to).join() === 'In Review' || JSON.stringify(k.jira.transitions); });
  await check('the branch is named as the settings say', () => k.branches().includes('is/APP-960-deniz') || k.branches().join());
  // a name that no model has: the field takes it (the server may be off now), the work says it and who works instead
  await fill(k, 'agents', 'Model of the Jira work', 'yok-boyle');
  await kept(k, 'the odd model', (s) => s.agents.jiraModel === 'yok-boyle');
  row = await auto(k, 'APP-961', 'İkincisi.');
  await k.go('#/jira/APP-961');
  await check('a model nobody has: the work says so, and which one works instead', async () => { await k.w.getByText(/yok-boyle \(the model chosen\) cannot be used now/).first().waitFor({ state: 'attached', timeout: T(10_000) }); return true; });
  // Run's window: the repository of the project is chosen already
  k.jira.add('APP-962', 'Üçüncü', 'x');
  await k.call('jira.list', { refresh: true });
  await k.go('#/jira/APP-962');
  await k.w.locator('main aside.details [data-issue-part="actions"]').getByRole('button', { name: 'Run' }).click();
  const dlg = k.w.getByRole('dialog', { name: 'Run APP-962' });
  await dlg.locator('[data-where="git"]').click();
  await dlg.getByLabel('Branch', { exact: true }).locator('option', { hasText: 'main' }).first().waitFor({ state: 'attached', timeout: T(30_000) });
  await check('Run\'s window has the repository of the settings and its branches', async () => { const t = await dlg.innerText(); const v = await dlg.getByLabel('Repository', { exact: true }).evaluate((e) => e.value ?? e.textContent).catch(() => ''); return new RegExp(esc(k.host.repoUrl.split('/').pop().replace(/\.git$/, '')), 'i').test(`${t} ${v}`) || t.slice(0, 400); });
  await k.w.keyboard.press('Escape');
}, true);

cell('a comment with the word of the settings reaches the running work within the time that is set; one without it does not; no model for the time that is set: paused, and it goes on later', ['jira-mention', 'jira-poll-seconds', 'jira-max-wait'], async (k, check) => {
  await settings(k, 'jira');
  for (const [label, v] of [['Read the running issue every (s)', '1'], ['Wait for the models (min)', '0']]) { const b = k.w.getByLabel(label, { exact: true }); await b.fill(v); await b.press('Tab'); }
  const word = acc(k, 'Request word in comments');
  await word.fill('@bot');
  await word.press('Tab');
  await kept(k, 'the word', (c) => JSON.stringify(c.jira ?? {}).includes('@bot'), 'config.json').catch(() => kept(k, 'the word', (s) => JSON.stringify(s.jira ?? {}).includes('@bot')));
  const g = gate();
  k.script = ({ user, step, all }) => {
    if (!/APP-97/.test(all)) return undefined;
    if (/EK-İSTEK/.test(user.split(/\n{2,}/).at(-1)) || (/EK-İSTEK/.test(user) && !k.didExtra)) { k.didExtra = true; return [write('ek.txt', 'ek\n')][step] ?? say('Ek de yapıldı.'); }
    return [write('ilk.txt', 'ilk\n'), { ...read('README.md'), after: g.p }][step] ?? say('İlk iş bitti.');
  };
  await auto(k, 'APP-970', 'İlk işi yap.', { meanwhile: true });
  await k.until(() => k.asked.some((a) => a.step === 1 && /APP-970/.test(a.all)), 'the work runs', 60_000);
  k.jira.say('APP-970', 'Bunu kimse okumasın: SESSİZ-YORUM');
  k.jira.say('APP-970', '@bot EK-İSTEK: ek.txt dosyasını da yaz.');
  await sleep(3500);
  g.open();
  const row = await k.issueIn('APP-970', ['mr', 'done', 'failed', 'paused', 'nochange'], 120_000);
  const b = k.branches().find((x) => /APP-970/i.test(x));
  await check('the request in the comment is done with the work', () => (row.state === 'mr' && b && k.branchFiles(b).includes('ek.txt')) || `${row.state} ${row.detail} ${b ? k.branchFiles(b).join() : ''}`);
  await check('the other comment did not reach the agent as a request', () => !k.asked.some((a) => /SESSİZ-YORUM/.test(a.user.split(/\n{2,}/).at(-1))) || 'it did');
  // every model down, and no waiting
  k.down.add('alfa').add('beta');
  const r2 = await auto(k, 'APP-971', 'İkinci işi yap.', { ms: 150_000 });
  await check('no model answers: paused, with why, and nothing half done is pushed', () => (['paused', 'waiting'].includes(r2.state) && /model/i.test(r2.detail) && !k.branches().some((x) => /APP-971/.test(x))) || `${r2.state}: ${r2.detail}`);
  k.down.clear();
}, true);

// ---------------------------------------------------------------- the git server

cell('a red pipeline: read by itself, the issue says it and its Run repairs it on the same branch – as often as the settings say; "0 rounds": only reported; off: not asked', ['git-follow-pipeline', 'git-fix-rounds', 'git-stop-following'], async (k, check) => {
  const asked = [];
  let status = 'failed';
  k.world.hooks.answer = ({ url }) => {
    const m = /\/pipelines\?sha=([0-9a-f]+)/.exec(url);
    if (m) { asked.push(m[1]); return { json: [{ id: 41, status, web_url: 'http://gitlab.local/pipelines/41' }] }; }
    if (/\/pipelines\?ref=/.test(url)) return { json: [] };
    if (/\/pipelines\/41\/jobs/.test(url)) return { json: [{ id: 5, name: 'build', failure_reason: 'script_failure' }] };
    if (/\/jobs\/5\/trace/.test(url)) return { status: 200, type: 'text/plain', bytes: Buffer.from('src/app-980.js:1:1: error: LAMBA-HATASI\nmake: *** [all] Error 1') };
    return undefined;
  };
  try {
    await settings(k, 'git');
    const n = k.w.getByLabel('Fix rounds for a failing pipeline', { exact: true });
    await n.fill('1');
    await n.press('Tab');
    await kept(k, 'one round', (s) => s.gitlab.pipelineFixRounds === 1);
    k.script = ({ user, step, all }) => (/pipeline of the merge request failed/.test(user) ? [write('src/onarim.js', 'export {};\n')][step] ?? say('Onarıldı.') : DO({ step, all }, 'APP-980') ?? DO({ step, all }, 'APP-981'));
    let row = await auto(k, 'APP-980', 'Bir lamba ekle.');
    await check('the request is there first', () => ['mr', 'waiting'].includes(row.state) || `${row.state}: ${row.detail}`);
    await k.call('jira.list', { refresh: true });
    row = await k.issueIn('APP-980', ['waiting'], 30_000).catch((e) => ({ detail: e.message }));
    await check('the issue says that its pipeline failed because of the change', () => /pipeline failed because of the change – Run fixes it \(fix round 1\)/.test(row.detail) || row.detail);
    const mark = k.asked.length;
    await ui(k).runIssue('APP-980', { where: 'local', place: 'tree', mode: 'auto' });
    await k.issueIn('APP-980', ['mr', 'waiting', 'failed'], 90_000);
    await k.until(() => k.asked.slice(mark).some((a) => /LAMBA-HATASI/.test(a.all)), 'the log at the agent', 30_000).catch(() => undefined);
    await check('Run: the agent gets the log of the failed job', () => k.asked.slice(mark).some((a) => /LAMBA-HATASI/.test(a.all)) || 'not in what it was told');
    await k.until(async () => !['running'].includes((await k.issue('APP-980')).row.state), 'its end', 60_000);
    const b = k.branches().filter((x) => /APP-980/i.test(x));
    await check('the repair is on the same branch, the same request', () => (b.length === 1 && k.branchFiles(b[0]).includes('src/onarim.js')) || `${b.join()} ${b[0] ? k.branchFiles(b[0]).join() : ''}`);
    await sleep(500);
    await k.call('jira.list', { refresh: true });
    await sleep(2500);
    row = (await k.issue('APP-980')).row;
    await check('still red after the one round: left to the person, no second repair offered', () => !/fix round 2/.test(row.detail) || row.detail);
    // not followed at all
    await settings(k, 'git');
    await k.w.locator('.setrow[data-path="gitlab.followPipeline"]').getByRole('switch').or(k.w.locator('.setrow[data-path="gitlab.followPipeline"] input[type=checkbox]')).first().click();
    await kept(k, 'off', (s) => s.gitlab.followPipeline === false);
    const before = asked.length;
    await auto(k, 'APP-981', 'Bir lamba daha.');
    await k.call('jira.list', { refresh: true });
    await sleep(2000);
    await check('off: the server is not asked about pipelines', () => asked.length === before || `${asked.length - before} times`);
  } finally { k.world.hooks.answer = undefined; }
}, { hosts: ['gitlab'] });

cell('comments on Kurultay\'s own request: counted on the issue, off: not; merged: the work tree and its branch go – kept when the settings say so', ['git-follow-comments', 'git-clean-merged'], async (k, check) => {
  k.script = (r) => DO(r, 'APP-985') ?? DO(r, 'APP-986');
  let row = await auto(k, 'APP-985', 'Bir dosya ekle.');
  const iid = Number(/(\d+)$/.exec(row.mr ?? '')?.[1]);
  await check('the request is there', () => (row.state === 'mr' && iid > 0) || `${row.state}: ${row.detail}`);
  k.world.reviewerSays(iid, 'Buna bir sabit koy.', { path: 'src/app-985.js', line: 1 });
  await k.call('jira.list', { refresh: true });
  await check('a new comment of a reviewer is counted on the issue', async () => { await k.until(async () => (await k.call('jira.list', {})).issues.find((i) => i.key === 'APP-985')?.comments === 1, 'the count', 20_000); await k.go('#/jira'); await k.w.locator('.table .tr', { hasText: 'APP-985' }).locator('[data-comments="1"]').waitFor({ timeout: T(15_000) }); return true; });
  await settings(k, 'git');
  await k.w.locator('.setrow[data-path="gitlab.followMrComments"]').getByRole('switch').or(k.w.locator('.setrow[data-path="gitlab.followMrComments"] input[type=checkbox]')).first().click();
  await kept(k, 'off', (s) => s.gitlab.followMrComments === false);
  await k.call('jira.list', { refresh: true });
  await sleep(2500);
  await check('off: no badge', async () => { const c = (await k.call('jira.list', {})).issues.find((i) => i.key === 'APP-985')?.comments; return !c || `${c}`; });
  // merged on the server: with "Clean up when merged" off the work tree stays, with it on it goes
  const clean_ = k.w.locator('.setrow[data-path="gitlab.cleanMerged"]').getByRole('switch').or(k.w.locator('.setrow[data-path="gitlab.cleanMerged"] input[type=checkbox]')).first();
  await clean_.click();
  await kept(k, 'clean off', (s) => s.gitlab.cleanMerged === false);
  const bare = k.host.bare;
  const dir = (await k.issue('APP-985')).folder?.path;
  const branch = row.branch ?? k.world.gitlab.mrs[iid].branch;
  const tree = git(bare, 'merge-tree', '--write-tree', 'main', branch).split('\n')[0];
  git(bare, 'update-ref', 'refs/heads/main', git(bare, '-c', 'user.name=Ali', '-c', 'user.email=ali@corp.local', 'commit-tree', tree, '-p', 'main', '-p', branch, '-m', `Merge ${branch}`));
  k.world.gitlab.mrs[iid].state = 'merged';
  await k.call('jira.list', { refresh: true });
  await sleep(4000);
  await check('"Clean up when merged" off: its work tree stays', () => (!!dir && existsSync(dir)) || `${dir} is gone`);
  await clean_.click();
  await kept(k, 'clean on', (s) => s.gitlab.cleanMerged !== false);
  await k.call('jira.list', { refresh: true });
  await check('on: it goes, and the issue is merged', async () => { await k.issueIn('APP-985', ['merged'], 30_000); await k.until(() => !existsSync(dir), 'the folder gone', 10_000); return true; });
}, { hosts: ['gitlab'] });

cell('stateDir of settings.json: another folder inside the project, then one outside of it – the sessions are kept there, git shows none of it, the agent works as before', ['general-state-dir'], async (k, check) => {
  k.script = ({ user, step }) => (/yaz/.test(user) ? [write('yeni.txt', 'yeni\n')][step] ?? say('Yazdım.') : say('Selam.'));
  const outside = temp('durum');
  for (const [what, dir] of [['inside', '.durum'], ['outside', outside]]) {
    inSettings(k, (s) => ({ ...s, stateDir: dir }));
    await k.again();
    await k.call('projects.add', { path: k.project }).catch(() => undefined);
    const id = await k.start('dosyayı yaz');
    const s = await k.ended(id);
    await check(`${what}: the agent works`, async () => (s.turns[0].result?.status === 'done' && existsSync(join(k.project, 'yeni.txt'))) || JSON.stringify(s.turns[0].result));
    const at = what === 'inside' ? join(k.project, dir) : dir;
    await check(`${what}: what it keeps of the session is in that folder`, () => (existsSync(at) && filesUnder(at).length > 0) || `${at} ${existsSync(at) ? 'is empty' : 'is not there'}`);
    await check(`${what}: git shows nothing of it`, () => { const t = git(k.project, 'status', '--porcelain'); return t.trim() === '?? yeni.txt' || t; });
    writeFileSync(join(k.project, 'yeni.txt'), 'x');
    git(k.project, 'clean', '-fq', 'yeni.txt');
  }
}, true);

cell('the language of reviews changed in the window: the agent is told it, for a local review too', ['git-review-language'], async (k, check) => {
  const raw = rawOf(k);
  k.script = ({ all, step }) => (/src\/math\.js/.test(all) ? [finding('src/math.js', 2, 'low', 'Name it better.')][step] ?? say('Done.') : undefined);
  writeFileSync(join(k.project, 'src/math.js'), FIXED);
  const seen = [];
  for (const lang of ['English', 'Turkish']) {
    await settings(k, 'git');
    await k.w.getByLabel('Language of the comments', { exact: true }).selectOption(lang);
    await kept(k, lang, (s) => s.review.language === lang);
    const n = raw.length;
    await k.call('local.start', { root: k.project, scope: 'uncommitted' });
    await k.until(async () => { const x = await k.call('local.get', { root: k.project }); return raw.length > n && x.review && !x.project.running; }, 'the end of the review', 60_000);
    // ("write them in English inside the sentence" is part of the Turkish instruction: only "Write … in <language>." counts)
    const told = (l) => raw.slice(n).some((r) => new RegExp(`Write (every|the|your|all|each|findings|comments)?[^.]{0,120} in ${l}\\.`).test(r.words));
    seen.push([lang, told(lang), told(lang === 'English' ? 'Turkish' : 'English')]);
  }
  await check('each review is told its language, and not the other one', () => seen.every(([, a, b]) => a && !b) || JSON.stringify(seen));
  clean(k);
});

// ---------------------------------------------------------------- General, and the files themselves

cell('files written by hand: an odd value kept and named, a key of config.json moved when it is changed, <…> still to fill in, a file that cannot be read put aside', ['settings-from-config', 'settings-banners', 'general-state-dir'], async (k, check) => {
  byHand(k, (c) => ({ ...c, jira: { ...c.jira, url: 'http://<jira-adresi>/' }, review: { language: 'English' }, 'bilinmeyen': { x: 1 } }));
  inSettings(k, (s) => ({ ...s, agents: { ...s.agents, permissions: 'kendi-degerim' }, benim: { y: 2 } }));
  await settings(k, 'agents');
  await check('an odd value of a choice: "custom (settings.json)"', async () => { const t = await k.w.getByLabel('Ask before', { exact: true }).evaluate((e) => e.selectedOptions[0]?.textContent); return /custom \(settings\.json\)/.test(t) || t; });
  await check('what stands in <…> is named as still to fill in', async () => /Still to fill in/.test(await k.w.locator('main').innerText()) || (await k.w.locator('main').innerText()).slice(0, 400));
  await settings(k, 'git');
  const lang = k.w.getByLabel('Language of the comments', { exact: true });
  await check('the value of config.json is the one shown', async () => (await lang.inputValue()) === 'English' || lang.inputValue());
  await lang.selectOption('Turkish');
  await kept(k, 'the language', (s) => s.review?.language === 'Turkish');
  await check('changed in the window: it is in settings.json only, all else is kept', () => { const c = fileOf(k, 'config.json'); const s = fileOf(k); return (c.review?.language === undefined && c.bilinmeyen?.x === 1 && s.benim?.y === 2) || JSON.stringify([c.review, c.bilinmeyen, s.benim]); });
  // a number Kurultay does not take (at least a minute), typed into the file: nothing works with it – the window says why
  const good = readFileSync(join(k.home, 'settings.json'), 'utf8');
  inSettings(k, (s) => ({ ...s, llm: { ...s.llm, answerWaitMs: 12_000 } }));
  await k.again();
  await k.go(`#/new/${encodeURIComponent(k.project)}`);
  await sleep(4000);
  await check('a value the program does not take: the first page says which one and why there are no models', async () => { const t = (await k.w.locator('body').innerText()).replace(/\s+/g, ' '); return /answerWaitMs/.test(t) || ((await k.w.locator('.side .mdots .mlight').count()) ? true : `no model is shown, and nothing says why: ${t.slice(0, 500)}`); });
  await settings(k, 'models');
  await check('… and Settings › Models says it', async () => { const t = (await k.w.locator('main').innerText()).replace(/\s+/g, ' '); return /answerWaitMs|at least/.test(t) || t.slice(0, 500); });
  writeFileSync(join(k.home, 'settings.json'), good);
  writeFileSync(join(k.home, 'settings.json'), '{ "ui": { bozuk');
  await k.again();
  await settings(k, 'agents');
  await check('settings.json that cannot be read: said, and kept under another name', async () => { const aside = readdirSync(k.home).filter((f) => /^settings\.json\.unreadable/.test(f)); const t = await k.w.locator('main').innerText(); return (aside.length === 1 && /settings\.json/.test(t)) || `${aside.join()} ${t.slice(0, 300)}`; });
}, true);

cell('General › "Find a setting": a word that fits nothing is said, and the other tabs keep their rows', ['settings-search-general', 'settings-open-tabs'], async (k, check) => {
  await settings(k, 'general');
  await k.w.getByLabel('Find a setting', { exact: true }).fill('böyle bir şey yok');
  await sleep(300);
  const t = await k.w.locator('main').innerText();
  await check('nothing fits: it is said', () => /no setting|nothing (fits|found)|not found/i.test(t) || `nothing is said: ${t.replace(/\s+/g, ' ').slice(0, 300)}`);
  await k.w.locator('.side a.q', { hasText: /^Jira$/ }).click();
  await k.w.getByRole('heading', { name: 'Settings · Jira' }).waitFor();
  await check('another tab opened with the text still there: all its rows are seen', async () => (await k.w.locator('.setrow[data-path="jira.transition"]').isVisible()) || 'its rows are hidden');
}, true);

cell('a model test stopped: what is done stays, the boxes open again; started again at the next start by itself', ['models-test-stop', 'models-startup-test', 'models-testing-closes-work'], async (k, check) => {
  await settings(k, 'models');
  let slow = true;
  k.other = () => (slow ? { content: 'PONG', delayMs: 4000 } : undefined);
  await k.w.getByRole('button', { name: /Quick test/ }).click();
  const stop = k.w.locator('main').getByRole('button', { name: 'Stop', exact: true });
  await stop.waitFor({ timeout: T(10_000) });
  await sleep(500);
  await stop.click();
  await k.until(async () => !(await k.call('test.status')).running, 'the end of the test', 15_000);
  slow = false;
  await check('the row says that it was not tested', async () => /not tested – stopped|stopped/.test(await k.w.locator('main').innerText()) || (await k.w.locator('.modelgrid').innerText()).slice(0, 400));
  await k.go(`#/new/${encodeURIComponent(k.project)}`);
  await check('a message can be written again', async () => { await k.until(() => k.w.getByLabel('Message').isEnabled(), 'the box', 10_000); return true; });
  k.script = () => say('Cevap.');
  const id = await k.start('merhaba');
  await k.ended(id);
  await check('… and is answered', async () => /Cevap/.test(await answerOf(k)) || answerOf(k));
  const n = k.mock.log?.length ?? 0;
  await k.again();
  await check('started again: what did not answer is tested by itself', async () => { await k.until(async () => { const s = await k.call('status.get'); return !s.testing && s.models.every((m) => m.ok); }, 'the models answer', 60_000); return true; });
  void n;
}, true);

cell('a new version is put in place while a work runs: asked first; Later keeps the work', ['general-update-restart'], async (k, check) => {
  const g = gate();
  k.script = () => say('Bitti.', { after: g.p });
  const id = await k.start('uzun iş');
  await k.until(() => k.asked.length > 0, 'the work runs');
  await settings(k, 'general');
  const t = await k.w.locator('main').innerText();
  await check('the version stands there, and when it was looked for', () => /\d+\.\d+\.\d+/.test(t) || t.slice(0, 300));
  await k.w.getByRole('button', { name: 'Check now' }).click();
  await k.until(async () => /up to date|newest|No newer/i.test(await k.w.locator('main').innerText()), 'the answer of the update page', 15_000).catch(() => undefined);
  await check('Check now: this is the newest', async () => /up to date|newest|No newer/i.test(await k.w.locator('main').innerText()) || (await k.w.locator('main').innerText()).slice(0, 400));
  g.open();
  await k.ended(id);
  await check('the work was not touched by it', async () => { await k.go(`#/s/${id}`); return /Bitti/.test(await answerOf(k)) || answerOf(k); });
}, true);

/** a model server that wants a key, in front of the kit's own */
async function keyed(k, key) {
  const { createServer } = await import('node:http');
  const seen = [];
  const s = createServer((req, res) => {
    const parts = [];
    req.on('data', (d) => parts.push(d)).on('end', async () => {
      seen.push([req.url, req.headers.authorization]);
      if (req.headers.authorization !== `Bearer ${key}`) return void res.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'Incorrect API key provided' } }));
      const base = new URL(k.mock.url);
      const r = await fetch(`${base.origin}${req.url}`, { method: req.method, headers: { 'content-type': 'application/json' }, ...(parts.length ? { body: Buffer.concat(parts) } : {}) }).catch(() => undefined);
      if (!r) return void res.writeHead(502).end();
      res.writeHead(r.status, { 'content-type': r.headers.get('content-type') ?? 'application/json' });
      for await (const c of r.body ?? []) res.write(c);
      res.end();
    });
  });
  await new Promise((ok) => s.listen(0, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${s.address().port}/v1`, seen, close: () => new Promise((ok) => { s.closeAllConnections?.(); s.close(ok); }) };
}

cell('the model server: a wrong address and a wrong key are said where they stand, put right the next message works – in the session that was open; the key reaches no file of the agent', ['models-server-address', 'models-api-key', 'models-error-row'], async (k, check) => {
  const server = await keyed(k, 'sk-DOGRU-9');
  const state = k.w.locator('.connstate[data-connection="server"]');
  const is = (st, re) => k.until(async () => (await state.getAttribute('data-state')) === st && re.test(await state.innerText()), `${st} ${re}`, 30_000).then(() => true, async () => `${await state.getAttribute('data-state')}: ${await state.innerText()}`);
  try {
    k.script = () => say('Cevap.');
    const id = await k.start('merhaba');
    await k.ended(id);
    await settings(k, 'models');
    await check('connected at first', () => is('ok', /Connected/));
    const addr = acc(k, 'Server (OpenAI');
    const was = await addr.inputValue();
    await addr.fill('http://127.0.0.1:9/v1');
    await addr.press('Tab');
    await check('an address nobody answers at: said under it, with why', () => is('fail', /Not connected – .{8,}/));
    await addr.fill(server.url);
    await addr.press('Tab');
    await check('a key that is missing: said', () => is('fail', /401|key|not authori|refused/i));
    const key = acc(k, 'API key');
    await check('the key is not readable on the screen', async () => (await key.getAttribute('type')) === 'password' || (await key.getAttribute('type')));
    await key.fill('sk-DOGRU-9');
    await key.press('Tab');
    await check('put right: connected', () => is('ok', /Connected/));
    await k.until(async () => { const s = await k.call('status.get'); return !s.testing && s.models.every((m) => m.ok); }, 'the models answer', 60_000);
    const n = server.seen.length;
    await k.go(`#/s/${id}`);
    await k.w.locator('.turn').first().waitFor();
    await more(k, id, 'bir daha');
    await check('the open session goes on through the new server, with the key', async () => (/Cevap/.test(await answerOf(k)) && server.seen.slice(n).some(([, a]) => a === 'Bearer sk-DOGRU-9')) || `${await answerOf(k)} ${JSON.stringify(server.seen.slice(n))}`);
    await check('the key stands only in config.json', () => { const f = filesWith(k.home, 'sk-DOGRU-9').filter((x) => !x.endsWith('config.json')); return !f.length || f.join(', '); });
    void was;
  } finally { await server.close(); }
}, true);

cell('Quick test and Full probe with one model that does not answer: its row says why, the other one is measured; it answers again: green', ['models-quick-test', 'models-full-probe', 'models-error-row', 'models-sidebar-info'], async (k, check) => {
  await settings(k, 'models');
  k.down.add('beta');
  const row = (m) => k.w.locator(`.modelgrid [data-model="${m}"]`);
  const ready = () => k.until(async () => !(await k.call('test.status')).running && (await k.w.getByRole('button', { name: /^Quick test/ }).isEnabled()), 'the end of the test', 90_000);
  await ready();
  for (const [what, name] of [['Quick test', /^Quick test/], ['Full probe', /^Full probe/]]) {
    // (a server that says it is overloaded is waited for by the full probe, for minutes: there beta is not loaded)
    if (what === 'Full probe') { k.down.clear(); k.other = (r) => (r.model === 'beta' ? { status: 404, error: 'the model beta is not loaded: unavailable' } : undefined); }
    await k.w.getByRole('button', { name }).click();
    await sleep(400);
    await ready();
    await check(`${what}: beta does not answer, and why`, async () => { const t = (await k.w.locator('.modelgrid').innerText()).replace(/\s+/g, ' '); return (/no/.test(await row('beta').innerText()) && /503|does not answer|overloaded|unavailable/i.test(`${t} ${await row('beta').getAttribute('title') ?? ''} ${await k.w.locator('main').innerText()}`)) || t.slice(0, 500); });
    await check(`${what}: alfa does`, async () => /yes/.test(await row('alfa').innerText()) || row('alfa').innerText());
  }
  await check('the side bar has one light on and one off', async () => (await k.w.locator('.side .mdots .mlight[data-ok="yes"]').count()) === 1 && (await k.w.locator('.side .mdots .mlight[data-ok="no"]').count()) === 1);
  k.other = () => undefined;
  await k.w.getByRole('button', { name: /^Quick test/ }).click();
  await sleep(400);
  await ready();
  await check('it answers again: both', async () => /yes/.test(await row('beta').innerText()) || row('beta').innerText());
}, true);

cell('the limits of small requests: a commit message that does not begin within "First token", or stops for longer than "Silence", is cut and said – the work itself is not touched by them', ['models-first-token-small', 'models-silence-small', 'models-advanced-timeouts'], async (k, check) => {
  await settings(k, 'models');
  for (const [label, v] of [['First token (small requests) (s)', '2'], ['Silence (small requests) (s)', '2']]) { const b = k.w.getByLabel(label, { exact: true }); await b.fill(v); await b.press('Tab'); }
  await kept(k, 'the two', (s) => s.llm.firstTokenTimeoutMs === 2000 && s.llm.idleTimeoutMs === 2000);
  inSettings(k, (s) => ({ ...s, llm: { ...s.llm, timeoutRetries: 0, prefillMsPerToken: 0 } }));
  await sleep(1000);
  k.script = ({ user, step }) => (/düzelt/.test(user) ? [{ ...write('src/math.js', FIXED), delayMs: 5000 }][step] ?? say('Düzelttim.') : undefined);
  const id = await k.start('toplamayı düzelt');
  const s = await k.ended(id);
  await check('the work waits for a model that begins after 5 s all the same', async () => /Düzelttim/.test(await answerOf(k)) || JSON.stringify(s.turns[0].result));
  k.other = (r) => (/commit message/i.test(textOf(r.messages.at(-1)?.content)) ? { content: 'fix: gec kaldi', delayMs: 15_000 } : undefined);
  git(k.project, 'add', '-A');
  const t0 = Date.now();
  const got = await k.call('git.message', { project: k.project }).then((x) => JSON.stringify(x), (e) => `error: ${e.message}`);
  const ms = Date.now() - t0;
  // (every model is asked once, and the next one when it is late)
  await check('a small request that does not begin: cut after 2 s a model, with a message and not for ever', () => (ms < 12_000 && !/gec kaldi/.test(got)) || `${ms} ms: ${got}`);
  k.other = undefined;
  clean(k);
}, true);

cell('Jira and the git server with a wrong token: said under the address and by Test, no work is lost; put right the lists are there again; the own query goes to Jira as it is written', ['jira-address', 'jira-token-user', 'jira-test', 'jira-jql', 'git-gitlab-address-token', 'git-gitlab-test', 'git-azure-address-token', 'git-azure-test'], async (k, check) => {
  const queries = [];
  k.world.hooks.answer = ({ url }) => { if (/\/rest\/api\/2\/search/.test(url)) queries.push(decodeURIComponent(url.replace(/\+/g, ' '))); return undefined; };
  try {
    k.jira.add('APP-990', 'Görünen iş', 'x');
    await settings(k, 'jira');
    const jql = k.w.getByLabel('Own Jira query (JQL)', { exact: true });
    await jql.fill('project = APP AND labels = "öncelik & hız"');
    await jql.press('Tab');
    await kept(k, 'the query', (s) => /öncelik/.test(s.jira.jql ?? ''));
    await k.call('jira.list', { refresh: true });
    await check('the own query is what Jira is asked', () => queries.some((q) => q.includes('project = APP AND labels = "öncelik & hız"')) || queries.slice(-2).join(' | ') || 'not asked');
    const url = k.w.getByPlaceholder('https://jira.company.local');
    const was = await url.inputValue();
    await url.fill('http://127.0.0.1:9');
    await url.press('Tab');
    const state = (kind) => k.w.locator(`.connstate[data-connection="${kind}"]`);
    const is = (kind, st) => k.until(async () => (await state(kind).getAttribute('data-state')) === st, `${kind} ${st}`, 30_000).then(() => true, async () => `${await state(kind).innerText()}`);
    await check('a wrong Jira address: said', () => is('jira', 'fail'));
    await check('… with why, in words', async () => /Not connected – .{8,}/.test(await state('jira').innerText()) || state('jira').innerText());
    await k.go('#/jira');
    await check('the Jira page says it, too, and does not go empty without a word', async () => { await k.until(async () => /not|reach|connect|answer/i.test(await k.w.locator('main').innerText()), 'words', 15_000).catch(() => undefined); const t = await k.w.locator('main').innerText(); return /(not|cannot|could not).*(reach|connect|answer|read)|ECONNREFUSED|refused/i.test(t) || t.slice(0, 400); });
    await settings(k, 'jira');
    await url.fill(was);
    await url.press('Tab');
    await check('put right: connected', () => is('jira', 'ok'));
    await k.go('#/jira');
    await check('the issues are there again', async () => { await k.w.locator('.table .tr', { hasText: 'APP-990' }).first().waitFor({ timeout: T(20_000) }); return true; });
    await settings(k, 'git');
    const kind = k.host.kind === 'azure' ? 'azure' : 'gitlab';
    const tok = k.w.getByPlaceholder(kind === 'azure' ? 'personal access token (Code: read & write)' : 'access token with scope api');
    const good = await tok.inputValue();
    await tok.fill('yanlis-anahtar');
    await tok.press('Tab');
    if (kind === 'azure') await check('a wrong Azure DevOps token: said', () => is('azure', 'fail'));
    await k.w.getByRole('button', { name: 'Test', exact: true }).first().click();
    await sleep(1500);
    if (kind === 'azure') await check('Test names the step that failed', async () => (await k.w.locator('.testpanel .r[data-st="fail"]').count()) > 0 || k.w.locator('.testpanel').innerText());
    await tok.fill(good || (kind === 'azure' ? 'az-token' : 'glpat-x'));
    await tok.press('Tab');
    await check('the right one: connected', () => is(kind, 'ok'));
  } finally { k.world.hooks.answer = undefined; }
}, { settings: {} });

cell('GitLab changed to Azure DevOps in the window and back: the one with a token is used, a work goes to it', ['git-choose-host', 'git-switch-host', 'git-azure-address-token', 'git-gitlab-address-token'], async (k, check) => {
  const az = k.world.azure;
  if (!az || az.error) throw new Error(`no stand-in Azure: ${az?.error}`);
  await settings(k, 'git');
  const subs = k.w.locator('.gitsubs');
  await check('GitLab has the token: the other side is closed', () => subs.getByRole('tab', { name: 'Azure DevOps' }).isDisabled());
  const gl = k.w.getByPlaceholder('access token with scope api');
  const token = JSON.parse(readFileSync(join(k.home, 'config.json'), 'utf8')).gitlab.token;
  await gl.fill('');
  await gl.press('Tab');
  await kept(k, 'no token', (c) => !c.gitlab?.token, 'config.json');
  await subs.getByRole('tab', { name: 'Azure DevOps' }).click();
  const coll = k.w.getByPlaceholder('https://server/tfs/DefaultCollection');
  await coll.fill(az.url ?? az.collection);
  await coll.press('Tab');
  const pat = k.w.getByPlaceholder('personal access token (Code: read & write)');
  await pat.fill('az-token');
  await pat.press('Tab');
  await kept(k, 'the token', (c) => c.azure?.token === 'az-token', 'config.json');
  await check('Azure DevOps is the one that is used', async () => /Azure DevOps is the git server Kurultay uses/.test(await k.w.locator('.gitnote').textContent()) || k.w.locator('.gitnote').textContent());
  await check('connected', async () => { const s = k.w.locator('.connstate[data-connection="azure"]'); return (await k.until(async () => (await s.getAttribute('data-state')) === 'ok', 'ok', 20_000).then(() => true, () => false)) || s.innerText(); });
  await check('the side bar names it', async () => { await k.go('#/review'); await sleep(1500); const t = await k.w.locator('body').innerText(); return /pull request/i.test(t) && !/merge request/i.test(t) || t.replace(/\s+/g, ' ').slice(0, 400); });
  await settings(k, 'git');
  await pat.fill('');
  await pat.press('Tab');
  await subs.getByRole('tab', { name: 'GitLab' }).click();
  await gl.fill(token);
  await gl.press('Tab');
  await kept(k, 'the GitLab token', (c) => c.gitlab?.token === token && !c.azure?.token, 'config.json');
  await check('and back to GitLab', async () => /GitLab is the git server Kurultay uses/.test(await k.w.locator('.gitnote').textContent()) || k.w.locator('.gitnote').textContent());
  k.script = (r) => DO(r, 'APP-995');
  const row = await auto(k, 'APP-995', 'Bir dosya ekle.');
  await check('a work after it goes to GitLab', () => (row.state === 'mr' && /merge_requests/.test(row.mr ?? '')) || `${row.state} ${row.detail} ${row.mr}`);
}, { hosts: ['gitlab'] });

cell('Editor: the light theme, a larger text and Ctrl+Enter are what the window does – also after a restart', ['editor-theme', 'editor-text-size', 'editor-send-key'], async (k, check) => {
  k.script = () => say('Cevap.');
  const look = () => k.w.evaluate(() => ({ bg: getComputedStyle(document.body).backgroundColor, px: [...document.querySelectorAll('.answer, .turn')].map((e) => parseFloat(getComputedStyle(e).fontSize))[0] }));
  const id = await k.start('merhaba');
  await k.ended(id);
  const before = await look();
  const px = () => k.w.locator('.turn .answer').first().evaluate((e) => parseFloat(getComputedStyle(e.querySelector('p') ?? e).fontSize));
  const p0 = await px();
  await k.go('#/settings/editor');
  await k.w.getByRole('radio', { name: 'Light' }).click();
  await k.w.getByRole('radio', { name: '150 %' }).click();
  await k.w.getByRole('radio', { name: 'Ctrl+Enter', exact: true }).click();
  await kept(k, 'the three', (s) => s.ui.theme === 'light' && s.ui.textSize === 150 && s.ui.sendKey === 'ctrl-enter');
  for (const when of ['at once', 'after a restart']) {
    if (when !== 'at once') await k.again();
    await k.go(`#/s/${id}`);
    await k.w.locator('.turn .answer').first().waitFor();
    const now = await look();
    await check(`${when}: light`, () => now.bg !== before.bg && (/rgb\((2[0-9][0-9])/.test(now.bg) || now.bg === 'rgba(0, 0, 0, 0)') || `${before.bg} → ${now.bg}`);
    const p1 = await px();
    await check(`${when}: the answer is larger`, () => p1 > p0 * 1.3 || `${p0} → ${p1}`);
    const box = k.w.getByLabel('Message');
    const n = (await k.session(id)).turns.length;
    await box.fill(`satır ${when}`);
    await box.press('Enter');
    await sleep(400);
    await check(`${when}: Enter makes a new line`, async () => ((await k.session(id)).turns.length === n && /\n/.test(await box.inputValue())) || 'sent');
    await box.press('Control+Enter');
    await k.until(async () => (await k.session(id)).turns.length === n + 1, 'the message', 10_000).catch(() => undefined);
    await check(`${when}: Ctrl+Enter sends`, async () => (await k.session(id)).turns.length === n + 1 || 'not sent');
    await k.ended(id);
  }
}, true);
/** what the i beside a setting says */
const explain = async (k, path) => { const i = k.w.locator(`.setrow[data-path="${path}"] button.info`); await i.scrollIntoViewIfNeeded(); await i.hover(); await sleep(250); const t = await k.w.evaluate(() => [...document.querySelectorAll('[role=tooltip], .tip')].map((e) => e.textContent).join(' ')); await k.w.mouse.move(2, 2); return t; };

cell('what the i of a setting says is what happens: the empty update file, the built-in Jira query, the places it names', ['settings-explain-i', 'general-update-settings', 'general-update-check', 'jira-jql', 'settings-open-file'], async (k, check) => {
  const queries = [];
  k.world.hooks.answer = ({ url }) => { if (/\/rest\/api\/2\/search/.test(url)) queries.push(decodeURIComponent(url.replace(/\+/g, ' '))); return undefined; };
  try {
    await k.call('jira.list', { refresh: true });
    await settings(k, 'jira');
    const said = await explain(k, 'jira.jql');
    await check('there is an explanation', () => /JQL/.test(said) || said || 'nothing is shown');
    await check('Own Jira query: "Empty: …" names the query that is asked', () => { const q = queries.at(-1) ?? ''; return /description ~/.test(said) === /description ~/.test(q) || `the i: ${/Empty: [^.]*/.exec(said)?.[0]} – asked: ${q.slice(0, 200)}`; });
  } finally { k.world.hooks.answer = undefined; }
  await settings(k, 'general');
  const url = k.w.getByLabel('Update file', { exact: true });
  const said = await explain(k, 'update.url');
  await url.fill('');
  await url.press('Tab');
  await sleep(800);
  await settings(k, 'general');
  const now = await k.w.getByLabel('Update file', { exact: true }).inputValue();
  // the bug window without a token names a place for it
  const place = await k.call('bug.place').catch((e) => ({ error: String(e.message ?? e) }));
  await check('the place the bug window names for the token is there (Settings › General › "update.token")', async () => !/update\.token.*Settings › General/.test(place.error ?? '') || (await k.w.locator('.setrow[data-path="update.token"]').count()) > 0 || `"${place.error}" – Settings › General has no such field`);
  await check('Update file: emptied it is empty ("Empty = no updates")', () => !/Empty = no updates/.test(said) || now === '' || `the i: "Empty = no updates", and there stands again: ${now.replace(/\/\/[^/]+/, '//…')}`);
}, { settings: {} });

cell('the models of a server with no name written in Settings; the picker opened in the first moment after the start fills when they come', ['models-list-add-remove', 'models-startup-test', 'models-sidebar-info'], async (k, check) => {
  k.script = ({ model }) => say(`Cevap ${model}.`);
  // (the model list of the server comes late, as from a slow one: the picker is opened before)
  byHand(k, (c) => (c.endpoints ? { ...c, endpoints: c.endpoints.map((e) => ({ ...e, models: undefined })) } : { ...c, models: undefined }));
  await k.again();
  await k.go(`#/new/${encodeURIComponent(k.project)}`);
  await k.w.getByRole('button', { name: 'Model', exact: true }).click();
  const dlg = k.w.getByRole('dialog', { name: 'Choose the model' });
  await dlg.waitFor();
  await k.until(async () => { const s = await k.call('status.get'); return !s.testing; }, 'the end of the first test', 40_000).catch(() => undefined);
  await sleep(1500);
  const open = await dlg.locator('.pickrow[data-model]').evaluateAll((l) => l.map((e) => e.dataset.model));
  await k.w.keyboard.press('Escape');
  await dlg.waitFor({ state: 'detached' }).catch(() => undefined);
  await settings(k, 'models');
  await sleep(1500);
  const table = await k.w.locator('.modelgrid [data-model]').evaluateAll((l) => l.map((e) => e.dataset.model));
  const side = await k.w.locator('.side .mdots .mlight').count();
  await k.go(`#/new/${encodeURIComponent(k.project)}`);
  await k.w.getByRole('button', { name: 'Model', exact: true }).click();
  await dlg.waitFor();
  await sleep(500);
  const again = await dlg.locator('.pickrow[data-model]').evaluateAll((l) => l.map((e) => e.dataset.model));
  await k.w.keyboard.press('Escape');
  await check('the table, the side bar and the picker have the same models', () => (table.filter(Boolean).length === side && side === again.filter((m) => m && m !== 'auto').length) || `table: ${table.join()}; side bar: ${side}; picker: ${again.join()}`);
  await check('the picker that was open has what one opened later has', () => open.join() === again.join() || `open since the start: ${open.join() || 'none'}; opened later: ${again.join()}`);
  const id = await k.start('merhaba');
  const s = await k.ended(id);
  await check('a session works', async () => /Cevap (alfa|beta)/.test(await answerOf(k)) || `${await answerOf(k)} ${JSON.stringify(s.turns[0].result)}`);
}, true);
void [call, git, existsSync, times, steps, NAMES];
