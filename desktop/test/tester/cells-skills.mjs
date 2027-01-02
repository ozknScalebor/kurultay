// Ask and the skills: chosen with $ and +, by the words of a message, always; the skills of the repository and of the
// person's own folders; those the agent writes; in sessions, Jira works and reviews – and the Skills screen itself.
// What counts is what the real agent's request has in it, what is on the disk, and what the person is shown.
import { Buffer } from 'node:buffer';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { FILES, finding, FIXED, gate, git, NAMES, read, run, say, write } from './kit.mjs';
import { eq, hands, only, png, skill } from './cells-files.mjs';
import { ui } from './ui.mjs';

const moment = (ms = 700) => new Promise((r) => setTimeout(r, ms));
/** the folder of a project's own skills (outside the project) */
const ownDir = async (k, project = k.project) => (await k.call('skills.list', { scope: 'project', project })).dir;
/** the repository's folder of skills for Jira works done in a clone: it is there from the first work on that repository on */
let firsts = 0;
const repoDir = async (k) => {
  const at = async () => { const t = (await k.call('skills.all')).targets.find((x) => x.kind === 'jira'); return t && { id: t.id, dir: join(t.id, 'skills'), name: t.name }; };
  if (await at()) return at();
  const key = `SKF-${++firsts}`;
  k.jira.add(key, 'ilk iş', 'bir dosya');
  k.script = ({ user, step }) => (user.includes(key) ? [write('ilk.txt', 'ilk\n')][step] ?? say('Yazdım.') : undefined);
  await ui(k).runIssue(key, { where: 'git', mode: 'auto' });
  await k.issueIn(key, ['mr', 'done', 'failed', 'paused', 'yours'], 120_000);
  return k.until(at, 'the repository as a place for skills', 20_000);
};
/** every file under a folder whose path fits; folders that go meanwhile are no matter */
const under = (dir, re, out = []) => {
  let list = [];
  try { list = readdirSync(dir, { withFileTypes: true }); } catch { /* (gone) */ }
  for (const e of list) { const p = join(dir, e.name); if (e.isDirectory()) { if (!/^(node_modules|\.git|objects|bundled-agents)$/.test(e.name)) under(p, re, out); } else if (re.test(p)) out.push(p); }
  return out;
};
const times = (s, what) => s.split(what).length - 1;
/** the cell's skills away again: the other cells have theirs */
const noSkills = async (k) => { rmSync(join(k.home, 'skills'), { recursive: true, force: true }); rmSync(await ownDir(k), { recursive: true, force: true }); };
/** the card of the session that says which skills were used */
const used = (k) => k.w.locator('aside.details section', { hasText: 'SKILLS USED' }).locator('.sval').allTextContents();
const fillIn = (k) => {
  const { w } = k;
  return {
    name: w.getByLabel('Skill name'), md: w.getByLabel('SKILL.md'), where: w.getByLabel('Applies to'),
    save: () => w.getByRole('button', { name: 'Save', exact: true }).click(),
    /** the form of a new skill, its text there */
    fresh: async () => { await k.go('#/skills'); await k.go('#/skills/new'); await w.getByRole('heading', { name: 'New skill' }).waitFor(); await w.waitForFunction(() => document.querySelector('textarea[aria-label="SKILL.md"]')?.value.includes('description')); },
    open: async (name) => { await k.go('#/ask'); await k.go('#/skills'); await w.locator('.side a.q', { hasText: name }).first().click(); await w.getByRole('heading', { name, exact: true }).waitFor(); },
  };
};
const REPO = { ...FILES, '.agents/skills/depo-kurali/SKILL.md': '---\nname: depo-kurali\ndescription: deponun kendi kuralı\n---\nDEPO-KURALI-METNI: her dosyaya başlık koy.\n' };

/** Jira is asked again every second: what is added there comes soon */
export const setup = { settings: { jira: { pollSeconds: 1 } } };

export function cells({ agent, host }) {
  const all = [...inSessions(agent), ...written(agent), ...inJira(), ...inReviews(), ...screen(), ...asks()];
  return only(all.map((c) => ({ ...c, run: async (k, check) => { await noSkills(k).catch(() => undefined); await c.run(k, check); } })), { agent, host });
}

// ---------------------------------------------------------------------------------------------------- in a session
function inSessions(agent) {
  return [
    {
      name: '$name: picked from the list, given in full once, then only named; two in one message; an unknown one is text; changed meanwhile, given anew',
      features: ['skills-agent-named-dollar', 'box-skill-used-by-agent', 'skills-dollar-list', 'box-dollar-list', 'skills-used-card', 'skills-agent-changed-mid-conversation'],
      run: async (k, check) => {
        const b = hands(k);
        const { w } = k;
        skill(k, 'sayi-kurali', { body: 'SAYI-KURALI-METNI: sayıları yuvarla.' });
        skill(k, 'mavi-tonlar', { dir: await ownDir(k), body: 'RENK-KURALI-METNI: maviyi kullan.' });
        skill(k, 'kapali-kural', { body: 'KAPALI-METNI', enabled: false });
        k.script = ({ user }) => (/DOLAR-/.test(user) ? say('Kurala uydum.') : undefined);
        await b.fresh();
        await b.box.input.pressSequentially('DOLAR-1 şunu yap $sayi');
        const list = w.getByRole('listbox', { name: 'Skills' });
        await list.waitFor({ timeout: 5000 });
        await check('the list has the one that fits', async () => eq((await list.locator('.sv').allTextContents()), ['$sayi-kurali']));
        await b.box.input.press('Enter');
        await check('Enter writes it, and sends nothing', async () => eq([await b.box.input.inputValue(), (await k.hash()).slice(0, 5)], ['DOLAR-1 şunu yap $sayi-kurali ', '#/new']));
        await b.box.input.press('Enter');
        await w.waitForFunction(() => location.hash.startsWith('#/s/'));
        const id = decodeURIComponent(await k.sid());
        const s = await k.ended(id);
        const a = b.asked(/DOLAR-1/)[0];
        await check('the agent has its whole text, once', () => times(a.all, 'SAYI-KURALI-METNI') === 1 || times(a.all, 'SAYI-KURALI-METNI'));
        await check('… and only the name of the other, nothing of the one that is off', () => (a.user.includes('mavi-tonlar') && !a.user.includes('RENK-KURALI-METNI') && !a.user.includes('kapali-kural')) || a.user.slice(0, 1500));
        await check('the log says it', async () => /skill for this message: sayi-kurali \(named\)/.test(await b.log(id)) || (await b.log(id)).slice(-500));
        await check('SKILLS USED names it', async () => { await k.until(async () => (await used(k)).length, 'the card', 8000); return eq(await used(k), ['sayi-kurali']); });
        const send = async (t) => { const n = k.asked.length; await b.box.input.fill(t); await b.box.area.getByLabel('Send').click(); await k.until(() => k.asked.slice(n).some((x) => x.user.includes(t.slice(0, 7))), t); await k.ended(id); return k.asked.slice(n)[0]; };
        const two = await send('DOLAR-2 $sayi-kurali, ve $mavi-tonlar: ikisine de uy, $yok-boyle bir şey ve $kapali-kural');
        await check('again: named only; the new one in full', () => (times(two.user, 'SAYI-KURALI-METNI') === 0 && /Follow the skill sayi-kurali given earlier/.test(two.user) && times(two.user, 'RENK-KURALI-METNI') === 1) || two.user.slice(-900));
        await check('unknown and switched-off names stay text', () => two.user.endsWith('$yok-boyle bir şey ve $kapali-kural') && !two.user.includes('KAPALI-METNI'));
        // its text is changed on the Skills screen (its name and description stay)
        const f = fillIn(k);
        await f.open('sayi-kurali');
        await f.md.fill((await f.md.inputValue()).replace('SAYI-KURALI-METNI: sayıları yuvarla.', 'SAYI-KURALI-YENI: sayıları yuvarlama.'));
        await f.save();
        await k.toast(/Saved/);
        await k.go(`#/s/${encodeURIComponent(id)}`);
        await b.bubble(1).waitFor();
        const three = await send('DOLAR-3 $sayi-kurali yine');
        await check('its text was changed meanwhile: the agent gets the new one', () => three.user.includes('SAYI-KURALI-YENI') || three.user.slice(-600));
        await check('the project has nothing of them', () => b.clean() === '' || b.clean());
        void s;
      },
    },
    {
      name: '$name of one skill does not bring another one that only shares a word of its name',
      features: ['skills-agent-named-dollar', 'skills-agent-keywords-name-step'],
      run: async (k, check) => {
        const b = hands(k);
        skill(k, 'kod-kurallari', { body: 'KOD-KURALLARI-METNI' });
        skill(k, 'yazisma-kurallari', { body: 'YAZISMA-KURALLARI-METNI' });
        k.script = ({ user }) => (/BIRI-1/.test(user) ? say('Tamam.') : undefined);
        await b.fresh();
        const id = await b.begin('BIRI-1 $kod-kurallari ile bak');
        await k.ended(id);
        const a = b.asked(/BIRI-1/)[0];
        await check('the one that was named is given', () => times(a.user, 'KOD-KURALLARI-METNI') === 1);
        await check('the other one is not', async () => !a.user.includes('YAZISMA-KURALLARI-METNI') || `given in full too: ${/skills? for this message[^"]*/.exec(await b.log(id))?.[0]}`);
        await check('SKILLS USED names the one', async () => { await k.until(async () => (await used(k)).length, 'the card', 8000); return eq(await used(k), ['kod-kurallari']); });
      },
    },
    {
      name: 'words: a keyword with a Turkish ending, the name of a skill, the step of the work – the skill is given and the log says why',
      features: ['skills-agent-keywords-name-step', 'skills-deliver-tag', 'skills-used-card'],
      run: async (k, check) => {
        const b = hands(k);
        skill(k, 'para-kurali', { body: 'FATURA-METNI', keywords: '[fatura, iskonto]' });
        skill(k, 'rapor-duzeni', { body: 'RAPOR-METNI' });
        skill(k, 'inceleme-yolu', { body: 'ANALIZ-METNI', tag: 'analysis' });
        skill(k, 'teslim-yolu', { body: 'TESLIM-METNI', tag: 'deliver' });
        skill(k, 'gozden-gecir', { body: 'REVIEW-METNI', tag: 'review' });
        k.script = ({ user }) => (/KELIME-/.test(user) ? say('Tamam.') : undefined);
        const ask = async (t) => { await b.fresh(); const id = await b.begin(t); const s = await k.ended(id); return { a: k.asked.findLast((x) => x.user.includes(t.slice(0, 8))), log: JSON.stringify(s.turns[0].log), skills: s.turns[0].result?.skills ?? [], card: await used(k) }; };
        const has = (r) => ['FATURA', 'RAPOR', 'ANALIZ', 'TESLIM', 'REVIEW'].filter((x) => r.a.user.includes(`${x}-METNI`));
        const one = await ask('KELIME-1 faturaları topla');
        await check('"faturaları": the skill with the word fatura', () => (eq(has(one), ['FATURA']) === true && /para-kurali \(its words\)/.test(one.log)) || `${has(one)} ${one.log.slice(-300)}`);
        const two = await ask('KELIME-2 raporun başlığını büyüt');
        await check('"raporun": the skill of that name', () => (eq(has(two), ['RAPOR']) === true && /rapor-duzeni \(its name\)/.test(two.log)) || `${has(two)} ${two.log.slice(-300)}`);
        const three = await ask('KELIME-3 şu modülü analiz et');
        await check('"analiz et": the skill of that step', () => (eq(has(three), ['ANALIZ']) === true && /inceleme-yolu \(analysis\)/.test(three.log)) || `${has(three)} ${three.log.slice(-300)}`);
        const four = await ask("KELIME-4 değişikliği commit'le");
        await check('"commit\'le": the deliver skill', () => (eq(has(four), ['TESLIM']) === true && /teslim-yolu \(deliver\)/.test(four.log)) || `${has(four)} ${four.log.slice(-300)}`);
        await check('SKILLS USED says it', () => eq(four.card, ['teslim-yolu']));
        const five = await ask('KELIME-5 merhaba, nasılsın?');
        await check('no word of any: none is given, all but the review one are named', () => (!has(five).length && ['para-kurali', 'rapor-duzeni', 'inceleme-yolu', 'teslim-yolu'].every((n) => five.a.user.includes(`- ${n}:`)) && !five.a.user.includes('gozden-gecir')) || `${has(five)}`);
      },
    },
    {
      name: 'always: written on the Skills screen for this project – a new session follows it with no name said; off again, an open session is told anew',
      features: ['skills-always', 'skills-switch-off', 'skills-new', 'skills-agent-changed-mid-conversation', 'skills-used-card'],
      run: async (k, check) => {
        const b = hands(k);
        const { w } = k;
        const f = fillIn(k);
        k.script = ({ user }) => (/HEP-/.test(user) ? say('Kural: her zaman.') : undefined);
        await f.fresh();
        await f.name.fill('her-zaman');
        await f.md.fill((await f.md.inputValue()).replace(/^description: .*$/m, 'description: her işte geçerli').replace(/1\. First step\.[^]*$/, 'HER-ZAMAN-METNI: kısa yaz.\n'));
        await f.where.selectOption({ label: 'app (this project only)' });
        await w.getByLabel('Load it in every task').check();
        await f.save();
        await k.toast(/Saved/);
        const file = join(await ownDir(k), 'her-zaman', 'SKILL.md');
        await check('it is on the disk, for this project, always', () => (existsSync(file) && /^always: true$/m.test(readFileSync(file, 'utf8')) && /HER-ZAMAN-METNI/.test(readFileSync(file, 'utf8'))) || 'not there');
        await b.fresh();
        const id = await b.begin('HEP-1 merhaba');
        await k.ended(id);
        const a = b.asked(/HEP-1/)[0];
        await check('the first message has it in full', () => times(a.user, 'HER-ZAMAN-METNI') === 1 || a.user.slice(0, 900));
        await check('SKILLS USED names it', async () => { await k.until(async () => (await used(k)).length, 'the card', 8000); return eq(await used(k), ['her-zaman']); });
        const send = async (t) => { const n = k.asked.length; await k.go(`#/s/${encodeURIComponent(id)}`); await b.bubble(0).waitFor(); await b.box.input.fill(t); await b.box.area.getByLabel('Send').click(); await k.until(() => k.asked.slice(n).some((x) => x.user.includes(t.slice(0, 5))), t); await k.ended(id); return k.asked.slice(n)[0]; };
        const two = await send('HEP-2 devam');
        await check('the next message does not say it again', () => !two.user.includes('HER-ZAMAN-METNI'));
        await f.open('her-zaman');
        await w.getByLabel('Enabled', { exact: true }).uncheck();
        await f.save();
        await w.locator('.side a.q', { hasText: 'her-zaman' }).locator('.off').waitFor();
        const three = await send('HEP-3 devam');
        await check('switched off: the agent is told the rules anew, without it', () => (/The instructions changed since the start/.test(three.user) && !three.user.includes('HER-ZAMAN-METNI')) || three.user.slice(0, 600));
        await check('the log says it', async () => /the rules or skills changed – the agent is told them again/.test(await b.log(id)));
        const four = await send('HEP-4 $her-zaman');
        await check('its name does nothing now', () => !four.user.includes('HER-ZAMAN-METNI'));
        await check('… and it is not in the list of $', async () => { await b.box.input.fill(''); await b.box.input.pressSequentially('$her'); await moment(500); const n = await w.getByRole('listbox', { name: 'Skills' }).locator('.sv', { hasText: 'her-zaman' }).count(); await b.box.input.fill(''); return n === 0; });
      },
    },
    {
      name: 'the agent opens a skill by itself, its script too – nobody is asked, with "ask for everything" neither; the person\'s own folders, a folder of the settings, one too long to stand in the message',
      features: ['skills-agent-new-session', 'skills-settings', 'skills-repository-readonly'],
      own: { settings: { agents: { permissions: 'ask-all' } }, files: REPO },
      run: async (k, check) => {
        const b = hands(k);
        const user = process.env.HOME;
        const more = join(k.home, 'ekip becerileri');
        skill(k, 'betikli', { body: 'BETIKLI-METNI: scripts/kur.sh dosyasına bak.', files: { 'scripts/kur.sh': 'echo BETIK-ICERIGI\n' } });
        skill(k, 'cok-uzun', { always: true, body: `UZUN-BAS\n${'uzun kural satırı\n'.repeat(900)}UZUN-SON` });
        skill(k, 'ev-klasoru', { dir: join(user, '.claude', 'skills'), body: 'EV-METNI' });
        skill(k, 'ajan-klasoru', { dir: join(user, '.agents', 'skills'), body: 'AJAN-METNI' });
        skill(k, 'ekip-kurali', { dir: more, body: 'EKIP-METNI' });
        try {
          await k.call('settings.save', { values: { 'skills.paths': [more] } });
          const seen = [];
          k.script = ({ user: u, step, last }) => {
            if (!/ACAR-1/.test(u)) return undefined;
            const place = (n) => new RegExp(`- ${n}: [^\\n]*\\(([^()\\n]+SKILL\\.md)\\)`).exec(u)?.[1];
            const all = ['betikli', 'cok-uzun', 'ev-klasoru', 'ajan-klasoru', 'ekip-kurali', 'depo-kurali'].map((n) => [n, place(n)]);
            if (step) seen.push(last);
            const todo = [...all.filter(([, p]) => p).map(([, p]) => p), place('betikli') && join(dirname(place('betikli')), 'scripts', 'kur.sh')].filter(Boolean);
            return todo[step] ? read(todo[step]) : say(`Okudum: ${all.filter(([, p]) => p).map(([n]) => n).join(', ')}`);
          };
          await b.fresh();
          const id = await b.begin('ACAR-1 becerilere bak');
          const s = await k.until(async () => { const x = await k.session(id); return !x.running || x.ask ? x : undefined; }, 'the end or a question', 180_000);
          await check('nobody is asked', () => !s.ask || JSON.stringify(s.ask.questions.map((q) => q.question)));
          if (s.ask) { await k.call('sessions.stop', { id }); await k.ended(id); }
          await check('all of them are named with their file', () => eq(s.turns[0].answer, 'Okudum: betikli, cok-uzun, ev-klasoru, ajan-klasoru, ekip-kurali, depo-kurali'));
          const got = seen.join('\n');
          await check('the agent read each, and the script', () => ['BETIKLI-METNI', 'UZUN-SON', 'EV-METNI', 'AJAN-METNI', 'EKIP-METNI', 'DEPO-KURALI-METNI', 'BETIK-ICERIGI'].filter((x) => !got.includes(x)).join() || true);
          const u1 = b.asked(/ACAR-1/)[0].user;
          await check('the long one is not cut without a word', () => (/are too long to be given here – read each file before you start:\n- cok-uzun/.test(u1) && !u1.includes('UZUN-BAS')) || u1.slice(0, 500));
          await check('a reading is a step of the log', async () => /kur\.sh/.test(await b.log(id)));
          // not wanted: the person's folders off, one skill by its name
          await k.call('settings.save', { values: { 'skills.includeUser': false, 'skills.disabled': ['betikli'] } });
          k.script = ({ user: u }) => (/ACAR-/.test(u) ? say('tamam') : undefined);
          await b.fresh();
          const two = await b.begin('ACAR-2 $betikli yine bak');
          await k.ended(two);
          const u2 = b.asked(/ACAR-2/)[0].user;
          await check('switched off in the settings: the person\'s folders are not named, the others are', () => (!/ev-klasoru|ajan-klasoru/.test(u2) && u2.includes('ekip-kurali')) || u2.slice(-900));
          await check('a skill "not used" is not given, by its name neither', () => !u2.includes('BETIKLI-METNI') && !u2.includes('- betikli:'));
          await check('a skill "not used" is not offered by $', async () => { await b.box.input.fill(''); await b.box.input.pressSequentially('$beti'); await moment(700); const n = await k.w.getByRole('listbox', { name: 'Skills' }).locator('.sv').allTextContents(); await b.box.input.fill(''); return eq(n, []); });
          await check('a skill of a folder of the settings is offered by $', async () => { await b.box.input.fill(''); await b.box.input.pressSequentially('$ekip'); await moment(700); const n = await k.w.getByRole('listbox', { name: 'Skills' }).locator('.sv').allTextContents(); await b.box.input.fill(''); return n.some((x) => /ekip-kurali/.test(x)) || 'not in the list'; });
        } finally {
          for (const d of ['.claude', '.agents']) rmSync(join(user, d, 'skills'), { recursive: true, force: true });
        }
      },
    },
    {
      name: 'the build and test commands of a skill (build: and test: in its head) are told to the agent of a new session; commands set by hand win',
      features: ['skills-build-commands'],
      own: true,
      run: async (k, check) => {
        const b = hands(k);
        skill(k, 'derleme-yolu', { body: 'Derleme böyle yapılır.', build: 'node test.js --derle', test: 'node test.js --sina' });
        k.script = ({ user }) => (/KOMUT-/.test(user) ? say('Tamam.') : undefined);
        await b.fresh();
        await k.ended(await b.begin('KOMUT-1 merhaba'));
        const a = b.asked(/KOMUT-1/)[0].user;
        await check('the agent is told both (docs/configuration.md: "told to every new agent session", from a skill when none are set)', () => (/Build: `node test\.js --derle`/.test(a) && /Tests: `node test\.js --sina`/.test(a)) || `its instructions have no such line: ${[...a.matchAll(/^## .*$/gm)].map((x) => x[0]).join(' ')}`);
        await k.call('settings.save', { values: { 'verify.build': 'node test.js --elle' } });
        await b.fresh();
        await k.ended(await b.begin('KOMUT-2 merhaba'));
        const two = b.asked(/KOMUT-2/)[0].user;
        await check('set by hand in the settings: that one is told', () => /Build: `node test\.js --elle`/.test(two) && !/--derle/.test(two.split('Derleme böyle')[0]));
      },
    },
    {
      name: '$name and Stop at once – the next message has the skill, in full',
      features: ['skills-agent-stop-before-heard'],
      run: async (k, check) => {
        const b = hands(k);
        skill(k, 'erken-kural', { body: 'ERKEN-METNI' });
        skill(k, 'hep-kural', { body: 'HEP-KURAL-METNI', always: true });
        k.script = ({ user }) => (/ERKEN-/.test(user) ? say('Tamam.') : undefined);
        await b.fresh();
        const id = await b.begin('ERKEN-1 $erken-kural ile yap');
        await k.w.getByRole('button', { name: 'Stop', exact: true }).first().click();
        await k.ended(id, 30_000);
        const n = k.asked.length;
        await b.box.input.fill('ERKEN-2 $erken-kural ile yap');
        await b.box.area.getByLabel('Send').click();
        await k.until(() => k.asked.slice(n).some((x) => /ERKEN-2/.test(x.user)), 'the second message');
        await k.ended(id);
        const a = k.asked.slice(n).find((x) => /ERKEN-2/.test(x.user));
        await check('the skill\'s text is in the talk', () => a.all.includes('ERKEN-METNI') || a.user.slice(-600));
        await check('… and the one that is always given', () => a.all.includes('HEP-KURAL-METNI') || a.user.slice(0, 600));
        await check('the message before is told once', () => times(a.all, 'ERKEN-1') === 1 || times(a.all, 'ERKEN-1'));
      },
    },
    {
      name: `its own way: ${NAMES[agent]} opens a skill of the repository with its own tool – a readable step, nobody asked, not given twice`,
      features: ['skills-agent-own-skill-tool', 'skills-repository-readonly'],
      own: { files: { ...FILES, [`${{ opencode: '.opencode/skills', qwen: '.qwen/skills', claude: '.claude/skills' }[agent]}/baslik-duzeni/SKILL.md`]: '---\nname: baslik-duzeni\ndescription: deponun kendi kuralı\n---\nBASLIK-DUZENI-METNI: her dosyaya başlık koy.\n' } },
      run: async (k, check) => {
        const b = hands(k);
        // (OpenCode and Qwen Code: skill; Claude Code: Skill – each with its own word for the name)
        const own = { opencode: { name: 'skill', args: { name: 'baslik-duzeni' } }, qwen: { name: 'skill', args: { skill: 'baslik-duzeni' } }, claude: { name: 'Skill', args: { skill: 'baslik-duzeni' } } }[k.agent];
        k.script = ({ user, step, all }) => (/KENDI-1/.test(user) || (step === 0 && /KENDI-1/.test(all) && !/KENDI-2/.test(all)) ? [{ content: '', toolCall: { ...own, raw: true } }][k.asked.filter((x) => /KENDI-1/.test(x.all) && !/KENDI-2/.test(x.all)).length - 1] ?? say('Kural elimde.') : /KENDI-2|BASLIK-DUZENI-METNI/.test(user) ? say('Komutla da oldu.') : undefined);
        await b.fresh();
        const id = await b.begin('KENDI-1 kendin bak');
        const s = await k.until(async () => { const x = await k.session(id); return !x.running || x.ask ? x : undefined; }, 'the end or a question', 150_000);
        await check('nobody is asked', () => !s.ask || JSON.stringify(s.ask.questions.map((q) => q.question)));
        if (s.ask) { await k.call('sessions.stop', { id }); await k.ended(id); }
        const last = k.asked.findLast((x) => /KENDI-1/.test(x.all));
        await check('the tool gives the skill', () => times(last.all, 'BASLIK-DUZENI-METNI') === 1 || `${times(last.all, 'BASLIK-DUZENI-METNI')} times; ${last.all.slice(-500)}`);
        await check('the turn ended with its answer', () => /Kural elimde/.test(s.turns[0].answer ?? '') || JSON.stringify([s.turns[0].answer, s.turns[0].result]));
        await check('the log has a step that names it', async () => /baslik-duzeni/.test(JSON.stringify((await k.session(id)).turns[0].log.stages.flatMap((x) => x.lines).filter((l) => l.k !== 'info'))) || (await b.log(id)).slice(-500));
        const n = k.asked.length;
        await b.box.input.fill('/baslik-duzeni KENDI-2');
        await b.box.area.getByLabel('Send').click();
        await k.until(() => k.asked.length > n, 'the message with /name');
        const s2 = await k.ended(id);
        await check('/name: the turn is answered', () => /Komutla da oldu|Tamam/.test(s2.turns[1].answer ?? '') || JSON.stringify([s2.turns[1].answer, s2.turns[1].result]));
        await k.go('#/skills');
        await k.w.locator('.side a.q', { hasText: 'baslik-duzeni' }).click();
        await check('the Skills screen shows it as the repository\'s, not to be changed', async () => { await k.w.getByText(/This skill comes with the repository/).waitFor({ timeout: 8000 }); return (await k.w.getByLabel('SKILL.md').isDisabled()) && (await k.w.getByRole('button', { name: 'Save', exact: true }).count()) === 0; });
      },
    },
  ];
}

// ---------------------------------------------------------------------------------------------------- skills the agent writes
function written(agent) {
  const PLACE = { opencode: '.opencode/skills', qwen: '.qwen/skills', claude: '.claude/skills' }[agent];
  const body = (name, text) => `---\nname: ${name}\ndescription: ${name} ne zaman\n---\n# ${name}\n\n${text}\n`;
  return [
    {
      name: 'the agent writes a skill: for this project with a script, and for every project – nobody asked, on the Skills screen, not in the changes; then it changes one',
      features: ['skills-agent-writes-one', 'skills-list'],
      run: async (k, check) => {
        const b = hands(k);
        const places = (u) => ({ own: /The skills of this project are in (.+?); a skill for every project goes into (.+?)\. A skill is/.exec(u) });
        k.script = ({ user, all, step }) => {
          const [, own, every] = places(all).own ?? [];
          if (/YAZ-1/.test(user)) return own ? [write(join(own, 'derleme-yolu', 'SKILL.md'), body('derleme-yolu', 'DERLEME-1')), write(join(own, 'derleme-yolu', 'scripts', 'derle.sh'), 'make\n'), write(join(every, 'ortak-yol', 'SKILL.md'), body('ortak-yol', 'ORTAK-1'))][step] ?? say('İki beceri yazdım.') : say('yeri söylenmedi');
          if (/YAZ-2/.test(user)) return [read(join(own, 'derleme-yolu', 'SKILL.md')), write(join(own, 'derleme-yolu', 'SKILL.md'), body('derleme-yolu', 'DERLEME-2'))][step] ?? say('Değiştirdim.');
          return undefined;
        };
        const turn = async (id, n) => {
          const s = await k.until(async () => { const x = await k.session(id); return x.turns.length === n && (!x.running || x.ask) ? x : undefined; }, 'the end or a question', 180_000);
          await check(`nobody is asked (${n})`, () => !s.ask || JSON.stringify(s.ask.questions.map((q) => q.question)));
          if (s.ask) { await k.call('sessions.stop', { id }); return k.ended(id); }
          return s;
        };
        await b.fresh();
        const id = await b.begin('YAZ-1 derleme için bir beceri yaz');
        const s = await turn(id, 1);
        const own = await ownDir(k);
        await check('both are in Kurultay\'s skills, with the script', () => existsSync(join(own, 'derleme-yolu', 'SKILL.md')) && existsSync(join(own, 'derleme-yolu', 'scripts', 'derle.sh')) && existsSync(join(k.home, 'skills', 'ortak-yol', 'SKILL.md')) || `${s.turns[0].answer} ${existsSync(own) ? readdirSync(own) : 'none'}`);
        await check('nothing of them in the project, nor in the changes', () => b.clean() === '' && !s.turns[0].result?.files?.length || `${b.clean()} ${JSON.stringify(s.turns[0].result?.files)}`);
        await k.go('#/skills');
        await check('the Skills screen lists both, each with where it applies', async () => { await k.w.locator('.side a.q', { hasText: 'derleme-yolu' }).waitFor({ timeout: 8000 }); const t = (await k.w.locator('.side a.q').allInnerTexts()).map((x) => x.replace(/\s+/g, ' ')); return (t.some((x) => /derleme-yolu · app/.test(x)) && t.some((x) => /ortak-yol · every project/.test(x))) || t.join(' | '); });
        await k.go(`#/s/${encodeURIComponent(id)}`);
        await b.bubble(0).waitFor();
        await b.box.input.fill('YAZ-2 onu değiştir');
        await b.box.area.getByLabel('Send').click();
        await turn(id, 2);
        await check('an existing one is changed', () => /DERLEME-2/.test(readFileSync(join(own, 'derleme-yolu', 'SKILL.md'), 'utf8')) || readFileSync(join(own, 'derleme-yolu', 'SKILL.md'), 'utf8'));
      },
    },
    {
      name: `the agent writes a skill into ${PLACE} of the project – at the end of the turn it is in Kurultay's skills, the project as it was; the Skills screen open beside it shows it, and keeps what is being typed`,
      features: ['skills-agent-writes-in-own-place', 'skills-live-refresh'],
      run: async (k, check) => {
        const b = hands(k);
        const g = gate();
        k.script = ({ user, step }) => (/KENDIYER/.test(user) ? [write(`${PLACE}/surum-notu/SKILL.md`, body('surum-notu', 'SURUM-METNI')), write(`${PLACE}/surum-notu/references/ornek.md`, 'örnek\n', { after: g.p })][step] ?? say('Yazdım.') : undefined);
        await b.fresh();
        const id = await b.begin('KENDIYER sürüm notu becerisi yaz');
        // (Claude Code asks before it writes into its own .claude folder; the other two write inside the project)
        const asked = [];
        const allow = async (ms) => { if (await k.asks().waitFor({ timeout: ms }).then(() => true, () => false)) asked.push(await k.answer('Allow')); };
        await k.until(async () => { await allow(700); return b.asked(/KENDIYER/).some((x) => x.step >= 1); }, 'the first file', 150_000);
        // the person writes a skill of their own meanwhile
        const f = fillIn(k);
        await f.fresh();
        await f.name.fill('benimki');
        await f.md.fill('---\nname: benimki\ndescription: benim\n---\nUZUN UZUN YAZDIKLARIM\n');
        g.open();
        for (let i = 0; i < 60 && (await k.session(id)).running; i++) {
          if ((await k.session(id)).ask) { await k.call('sessions.reply', { id, answers: ['Allow'] }); }
          await moment(300);
        }
        const s = await k.session(id);
        const own = await ownDir(k);
        await check('it is in Kurultay\'s skills of the project, whole', () => existsSync(join(own, 'surum-notu', 'SKILL.md')) && existsSync(join(own, 'surum-notu', 'references', 'ornek.md')) || JSON.stringify(s.turns[0].result));
        await check('the project is as it was', () => b.clean() === '' && !existsSync(join(k.project, PLACE)) || b.clean());
        await check('the log says where it went', async () => /skill the agent wrote into the project is in Kurultay's skills/.test(await b.log(id)) || (await b.log(id)).slice(-500));
        await check('the changes of the turn do not show it', () => !s.turns[0].result?.files?.length || JSON.stringify(s.turns[0].result.files));
        await check('the open Skills screen has the new row', async () => { await k.w.locator('.side a.q', { hasText: 'surum-notu' }).waitFor({ timeout: 8000 }); return true; });
        await check('what the person was typing there is still there', async () => eq([await f.name.inputValue(), await f.md.inputValue()], ['benimki', '---\nname: benimki\ndescription: benim\n---\nUZUN UZUN YAZDIKLARIM\n']));
      },
    },
  ];
}

// ---------------------------------------------------------------------------------------------------- Jira works
let n = 700;
function inJira() {
  const jira = (k, text, title = 'Toplama yanlış') => { const key = `SKL-${++n}`; k.jira.add(key, title, text); return key; };
  return [
    {
      name: 'Jira Auto in a clone: the repository\'s skills of Kurultay and its own, by step, always, by a word of the issue and by $name of the first note – the work follows them and asks nothing',
      features: ['skills-jira-auto', 'skills-in-jira-run-note', 'skills-places-list', 'box-run-first-note'],
      hosts: ['gitlab', 'azure', 'plain'],
      own: { files: REPO },
      run: async (k, check) => {
        const u = ui(k);
        const { w } = k;
        const key = jira(k, 'add(2, 3) 5 olmalı, kuruş yuvarlaması da var.');
        const repo = await repoDir(k);
        skill(k, 'kod-yolu', { dir: repo.dir, body: 'KOD-METNI', tag: 'coding' });
        skill(k, 'para-kurali', { dir: repo.dir, body: 'KURUS-METNI', keywords: '[kuruş]' });
        skill(k, 'notta-gecen', { dir: repo.dir, body: 'NOTTA-METNI' });
        skill(k, 'hep-var', { body: 'HEPVAR-METNI', always: true });
        skill(k, 'inceleme-icin', { body: 'INCELEME-METNI', tag: 'review' });
        k.script = ({ user, step }) => (user.includes(key) ? [write('src/math.js', FIXED), run('node test.js')][step] ?? say(`Düzeltildi (${key}).`) : undefined);
        await k.go('#/skills/new');
        await check('the repository is a place a skill can apply to, with a name one understands', async () => { await w.waitForFunction(() => [...(document.querySelector('select[aria-label="Applies to"]')?.options ?? [])].some((o) => /\(Jira repository\)/.test(o.textContent))); const t = await w.getByLabel('Applies to').locator('option').allTextContents(); return t.filter((x) => /\(Jira repository\)/.test(x)).length === 1 || t.join(' | '); });
        await k.go(`#/jira/${key}`);
        await w.locator('main aside.details [data-issue-part="actions"]').getByRole('button', { name: 'Run' }).click();
        const dlg = w.getByRole('dialog', { name: `Run ${key}` });
        await dlg.locator('[data-where="git"]').click();
        if (k.plain) await dlg.getByLabel('Look for a repository').fill(k.host.repoUrl);
        await dlg.getByLabel('Branch', { exact: true }).locator('option', { hasText: 'main' }).first().waitFor({ state: 'attached', timeout: 30_000 });
        await dlg.locator('[data-mode="auto"]').click();
        const note = dlg.getByLabel('First note');
        await note.fill('');
        await note.pressSequentially('$not');
        const list = w.getByRole('listbox', { name: 'Skills' });
        await check('$ in the first note has the repository\'s skills', async () => { await list.waitFor({ timeout: 8000 }); return eq((await list.locator('.sv').allTextContents()).map((x) => x.split(' ')[0]), ['$notta-gecen']); });
        await note.press('Escape');
        await check('Esc closes the list and not the window', async () => (await dlg.isVisible()) && (await list.count()) === 0);
        await note.fill('$notta-gecen de geçerli, ÖZEL-NOT');
        await dlg.locator('[data-run]').click();
        await dlg.waitFor({ state: 'detached', timeout: 20_000 });
        const row = await k.issueIn(key, ['mr', 'done', 'failed', 'paused', 'yours'], 120_000);
        await check('the work ends at its request', () => ['mr', 'done'].includes(row.state) || `${row.state}: ${row.detail}`);
        const a = k.asked.find((x) => x.user.includes(key));
        const all = a?.all ?? '';
        for (const [what, text] of [['the skill of the step coding', 'KOD-METNI'], ['the one whose word the issue has', 'KURUS-METNI'], ['the one named in the note', 'NOTTA-METNI'], ['the one that is always given', 'HEPVAR-METNI']]) await check(`${what} is given in full, once`, () => times(all, text) === 1 || times(all, text));
        await check('the repository\'s own skill is named with its file', () => /- depo-kurali: [^\n]*SKILL\.md\)/.test(all) || all.slice(0, 600));
        await check('the review one is not', () => !all.includes('INCELEME-METNI') && !all.includes('inceleme-icin'));
        await check('the note is in the first turn', () => all.includes('ÖZEL-NOT'));
        await check('the issue\'s screen names the skills that were used', async () => {
          await k.go('#/ask');
          await k.go(`#/jira/${key}`);
          await k.until(async () => (await used(k)).length, 'the card', 10_000).catch(() => undefined);
          const t = await used(k);
          return ['kod-yolu', 'para-kurali', 'notta-gecen', 'hep-var'].every((x) => t.includes(x)) || `SKILLS USED: ${t.join(', ') || 'none'}`;
        });
      },
    },
    {
      name: 'Jira Auto in a work tree: a note with $name while the agent works – taken over at once, its skill with it, "In use", then "Done"; after the run another note goes on',
      features: ['skills-in-jira-note-box', 'box-issue-note', 'skills-jira-auto', 'box-auto-issue-readonly'],
      hosts: ['gitlab', 'azure'],
      run: async (k, check) => {
        const b = hands(k);
        const u = ui(k);
        const { w } = k;
        const key = jira(k, 'add(2, 3) 5 olmalı.');
        skill(k, 'proje-notu', { dir: await ownDir(k), body: 'PROJE-NOTU-METNI' });
        const g = gate();
        k.script = ({ user, step }) => {
          if (/SON-NOT/.test(user)) return [write('son.txt', 'son\n')][step] ?? say('Son not yapıldı.');
          if (/ARA-NOT/.test(user)) return [write('ara.txt', 'ara\n')][step] ?? say('Ara not yapıldı.');
          return user.includes(key) ? [write('src/math.js', FIXED), read('README.md', { after: g.p })][step] ?? say(`Düzeltildi (${key}).`) : undefined;
        };
        await u.runIssue(key, { where: 'local', place: 'tree', mode: 'auto' });
        await k.until(() => k.asked.some((x) => x.user.includes(key) && x.step >= 1), 'the work under way');
        await k.go(`#/jira/${key}`);
        const box = w.locator('.goalbox');
        const input = w.getByLabel('Add a note');
        await input.waitFor();
        await check('an Auto issue has no message box', async () => (await w.getByLabel('Message').count()) === 0);
        await input.pressSequentially('$proje');
        const list = w.getByRole('listbox', { name: 'Skills' });
        await check('$ in the note has the project\'s skill', async () => { await list.waitFor({ timeout: 8000 }); return eq((await list.locator('.sv').allTextContents()).map((x) => x.split(' ')[0]), ['$proje-notu']); });
        await input.press('Enter');
        await input.pressSequentially('ARA-NOT bunu da yaz');
        await b.choose(box, b.made('not eki.txt', 'NOT-EKI-ICERIK'));
        await b.chips(box, 1);
        await input.press('Enter');
        const goal = (t) => w.locator('aside .goal', { hasText: t });
        await check('the note stands in the list with its file', async () => { await goal('ARA-NOT').waitFor({ timeout: 10_000 }); return eq(await b.sentFiles(goal('ARA-NOT')), ['not eki.txt']); });
        setTimeout(() => g.open(), 1500);
        await k.until(() => k.asked.some((x) => /ARA-NOT/.test(x.user)), 'the note at the agent', 150_000);
        const a = k.asked.find((x) => /ARA-NOT/.test(x.user));
        await check('the agent has the note, the skill and the file', () => (times(a.all, 'PROJE-NOTU-METNI') === 1 && a.all.includes('NOT-EKI-ICERIK')) || `${times(a.all, 'PROJE-NOTU-METNI')} ${a.all.includes('NOT-EKI-ICERIK')}`);
        const row = await k.issueIn(key, ['mr', 'done', 'failed', 'paused'], 120_000);
        await check('the work ends at its request', () => row.state === 'mr' || `${row.state}: ${row.detail}`);
        await check('the note is done', async () => { await k.until(async () => /Done/.test(await goal('ARA-NOT').innerText()), 'it', 15_000); return true; });
        const mine = () => k.branches().filter((x) => x.includes(key) || x.includes(key.toLowerCase()));
        await check('the branch has the work and the note\'s', () => { const f = mine()[0] ? k.branchFiles(mine()[0]) : []; return f.includes('ara.txt') && f.includes('src/math.js') || `${k.branches()} ${f}`; });
        await check('no mark of Kurultay on the issue nor in the request', () => !k.jira.comments.some((c) => /\[\[file:/.test(c.body)) && !/\[\[file:/.test(JSON.stringify(k.world.gitlab.created)));
        // after the request is open: a further note is a further piece of work on the same branch
        await input.fill('SON-NOT bir dosya daha');
        await w.getByRole('button', { name: 'Add note', exact: true }).click();
        await goal('SON-NOT').waitFor({ timeout: 10_000 });
        await check('it says what it is now', async () => /Waiting|In use/.test(await goal('SON-NOT').innerText()) || (await goal('SON-NOT').innerText()));
        const run2 = w.locator('main aside.details [data-issue-part="actions"]').getByRole('button').first();
        await check('there is a way to go on with it', async () => (await run2.count()) > 0);
      },
    },
    {
      name: 'Jira Manual: the project\'s skills in the conversation; a skill the agent writes there is the project\'s, and stays when the work is cleaned',
      features: ['skills-jira-manual', 'skills-in-jira-manual-chat', 'skills-jira-clean', 'box-manual-chat'],
      hosts: ['gitlab', 'azure'],
      run: async (k, check) => {
        const b = hands(k);
        const u = ui(k);
        const { w } = k;
        const key = jira(k, 'add(2, 3) 5 olmalı.');
        const own = await ownDir(k);
        const had = b.kept().length;
        skill(k, 'elle-kurali', { dir: own, body: 'ELLE-METNI' });
        k.script = ({ user, all, step }) => {
          const at = /The skills of this project are in (.+?); a skill/.exec(all)?.[1];
          if (/ELLE-2/.test(user)) return [write(join(at ?? '/tmp/none', 'yeni-beceri', 'SKILL.md'), '---\nname: yeni-beceri\ndescription: yeni\n---\nYENI-BECERI-METNI\n')][step] ?? say('Beceri yazıldı.');
          if (/ELLE-1/.test(user)) return say('Kurala uydum.');
          return user.includes(key) ? [write('src/math.js', FIXED)][step] ?? say('Düzeltildi.') : undefined;
        };
        await u.runIssue(key, { where: 'local', place: 'tree', mode: 'manual' });
        await k.issueIn(key, ['yours', 'failed', 'paused'], 180_000);
        await k.go(`#/jira/${key}`);
        const { session } = await k.issue(key);
        await k.ended(session);
        await b.box.input.waitFor();
        await b.box.input.pressSequentially('$elle');
        const list = w.getByRole('listbox', { name: 'Skills' });
        await check('$ has the project\'s skill, not only the work tree\'s', async () => { await list.waitFor({ timeout: 8000 }); return eq((await list.locator('.sv').allTextContents()).map((x) => x.split(' ')[0]), ['$elle-kurali']); });
        await b.box.input.press('Enter');
        await b.box.input.pressSequentially('ELLE-1 buna göre bak');
        await b.choose(b.box.area, b.made('elle.png', png64()));
        await b.chips(b.box.area, 1);
        await b.box.input.press('Enter');
        const a = await b.first(/ELLE-1/);
        await k.ended(session);
        await check('the agent has the skill and the picture', () => (times(a.all, 'ELLE-METNI') === 1 && a.images.length === 1) || `${times(a.all, 'ELLE-METNI')} ${a.images.length}`);
        await b.box.input.fill('ELLE-2 bunu beceri olarak yaz');
        await b.box.input.press('Enter');
        await b.first(/ELLE-2/);
        const s = await k.until(async () => { const x = await k.session(session); return !x.running || x.ask ? x : undefined; }, 'the end or a question', 150_000);
        await check('nobody is asked about Kurultay\'s own folder', () => !s.ask || JSON.stringify(s.ask.questions.map((q) => q.question)));
        if (s.ask) { await k.call('sessions.stop', { id: session }); await k.ended(session); }
        await check('the skill is one of the project', () => existsSync(join(own, 'yeni-beceri', 'SKILL.md')) || readdirSync(own).join(', '));
        const dir = (await k.session(session)).project;
        await check('… and not in the work tree\'s changes', () => !/beceri/.test(git(dir, 'status', '--porcelain')) || git(dir, 'status', '--porcelain'));
        await k.sideTab('Git').catch(() => undefined);
        await w.locator('aside.details').getByRole('button', { name: 'Clean', exact: true }).first().click();
        const sure = w.getByRole('alertdialog', { name: `Clean ${key}?` });
        const words = (await sure.innerText()).replace(/\s+/g, ' ');
        await sure.getByRole('button', { name: /Clean|Delete/ }).last().click();
        await sure.waitFor({ state: 'detached', timeout: 20_000 });
        await k.until(() => !existsSync(dir), 'the work tree gone', 20_000);
        await check('cleaned: the project\'s skills stay', () => existsSync(join(own, 'yeni-beceri', 'SKILL.md')) && existsSync(join(own, 'elle-kurali', 'SKILL.md')) || `${words} → ${existsSync(own) ? readdirSync(own) : 'none'}`);
        await check('the attached file of the work is gone', async () => { await k.until(() => b.kept().length <= had, 'it', 10_000).catch(() => undefined); return b.kept().length <= had || `${had} before, ${b.kept().length} now`; });
      },
    },
    {
      name: 'Jira: what is attached to the issue – a picture, a document, a video; the agent gets the first two and is told of the third; one added in Jira meanwhile comes with the next message',
      features: ['box-issue-attachments', 'box-manual-chat'],
      hosts: ['gitlab', 'azure'],
      run: async (k, check) => {
        const b = hands(k);
        const u = ui(k);
        const { w } = k;
        const key = jira(k, 'Ekran görüntüsündeki gibi olsun.');
        const it = k.jira.issues.find((i) => i.key === key);
        const attach = (name, data, type) => k.jira.files.attach(it, name, data, { type });
        attach('ekran.png', png64(), 'image/png');
        attach('istek.txt', `ISTEK-BELGESI\n${'ayrıntı satırı\n'.repeat(1500)}ISTEK-SONU 9911\n`, 'text/plain');
        attach('kayıt.mp4', Buffer.alloc(3000), 'video/mp4');
        k.script = ({ user, step, last }) => {
          if (/EK-2/.test(user)) return say('Yenisini de gördüm.');
          if (!user.includes(key)) return undefined;
          const path = /name="istek\.txt"[^>]* text="([^"]+)"/.exec(user)?.[1];
          return step === 0 && path ? read(path) : say(`Belgenin sonu: ${/ISTEK-SONU \d+/.exec(last)?.[0] ?? 'yok'}`);
        };
        await k.call('jira.list', { refresh: true });
        await k.go(`#/jira/${key}`);
        const box = w.locator('[data-issue-part="files"]');
        await check('the screen shows all three under the description', async () => { await box.getByText('ATTACHMENTS · 3').waitFor({ timeout: 15_000 }); await k.until(async () => (await box.locator('.fchip.pic img').count()) === 1, 'the picture', 15_000); return true; });
        await u.runIssue(key, { where: 'local', place: 'tree', mode: 'manual' });
        const row = await k.issueIn(key, ['yours', 'failed', 'paused'], 180_000);
        const { session } = await k.issue(key);
        const s = await k.ended(session);
        const a = k.asked.find((x) => x.user.includes(key));
        await check('the picture is with the first message', () => a.images.length === 1 || `${a.images.length} on ${a.model}`);
        await check('the document\'s end was read by the agent, nobody asked', () => /ISTEK-SONU 9911/.test(s.turns[0].answer ?? '') && row.state === 'yours' || `${row.state} ${s.turns[0].answer}`);
        await check('the video is named, and why it is not read', () => /kayıt\.mp4 \(a video\)/.test(a.user) || a.user.slice(-600));
        // one more in Jira while the work goes on with the person: it comes into the conversation by itself (Jira is asked every `jira.pollSeconds`)
        attach('yeni.png', png64(0x10), 'image/png');
        const two = await k.until(async () => { const x = await k.session(session); return x.turns.length > 1 && !x.running ? x : undefined; }, 'the new file in the conversation', 75_000);
        await check('the picture added in Jira meanwhile comes into the conversation, and is named there', () => /Files attached to the issue in Jira that you do not have yet/.test(two.turns[1].text) && /yeni\.png/.test(two.turns[1].text) || two.turns[1].text.slice(0, 400));
        await check('the agent sees both', () => { const x = k.asked.at(-1); return x.images.length === 2 || `${x.images.length} pictures; ${x.user.slice(0, 500)}`; });
        await b.box.input.fill('EK-2 yenisine bak');
        await b.box.input.press('Enter');
        await b.first(/EK-2/);
        await k.ended(session);
        await check('the files stand in the conversation\'s first message', async () => (await b.sentFiles(b.bubble(0))).some((x) => /ekran\.png/.test(x)) || (await b.sentFiles(b.bubble(0))).join());
        await k.call('jira.clean', { key });
      },
    },
  ];
}
const png64 = (grey = 0x99) => png(200, 120, grey);

// ---------------------------------------------------------------------------------------------------- reviews
const REVIEWS = { reviews: true };
/** a merge request of a colleague with one fault in it */
const request = (k, iid, branch, title) => {
  k.host.commit(branch, { 'src/math.js': '// math\nexport const add = (a, b) => a * b;\n' }, title);
  k.host.open({ iid, title, description: 'Toplama.', author: 'ali', branch });
};
function inReviews() {
  return [
    {
      name: 'review of a merge request: the person\'s own review skill and the repository\'s – the agent has both, the screen and the closing comment name them; switched off, not used; the project\'s own of Kurultay',
      features: ['skills-review-mr', 'box-review-note-git'],
      hosts: ['gitlab', 'azure'],
      own: { ...REVIEWS, files: { ...FILES, '.agents/skills/depo-inceleme/SKILL.md': '---\nname: depo-inceleme\ndescription: deponun inceleme kuralı\ntag: review\n---\nDEPO-INCELEME-METNI\n' } },
      run: async (k, check) => {
        const b = hands(k);
        const { w } = k;
        // (written on the Skills screen, for every project; and the same place when Kurultay's folder is where it is by default)
        skill(k, 'sirket-inceleme', { body: 'SIRKET-INCELEME-METNI: çarpma yasak.', tag: 'review' });
        const home = join(process.env.HOME, '.kurultay', 'skills');
        skill(k, 'ev-inceleme', { dir: home, body: 'EV-INCELEME-METNI', tag: 'review' });
        skill(k, 'kapali-inceleme', { body: 'KAPALI-INCELEME-METNI', tag: 'review', enabled: false });
        skill(k, 'proje-inceleme', { dir: await ownDir(k), body: 'PROJE-INCELEME-METNI', tag: 'review' });
        skill(k, 'java-inceleme', { body: 'JAVA-INCELEME-METNI', tag: 'review', languages: '[java]' });
        request(k, 5, 'feat/topla', 'Toplama eklendi');
        const g = gate();
        k.script = ({ user, all, step }) => {
          if (/^You check/.test(user)) return undefined;
          if (!/REVIEW SKILLS|INCELEME-METNI/.test(all)) return undefined;
          return /NOT-5/.test(user) ? say('Nota da baktım: sorun yok.') : [read('src/math.js', { after: g.p }), finding('src/math.js', 2, 'major', 'Toplama çarpma yapıyor.')][step] ?? say('Bir bulgu var.');
        };
        await k.go('#/review');
        // (the app read the list when it opened – before this one was there)
        await k.call('reviews.list', { refresh: true });
        await k.go('#/ask');
        await k.go('#/review');
        await w.locator('.side a.item', { hasText: 'Toplama eklendi' }).waitFor({ timeout: 30_000 });
        await k.go(`#/review/${encodeURIComponent(k.host.id(5))}`);
        const box = w.locator('.rvnotes');
        const note = w.getByLabel('Add a note to the review');
        await note.waitFor();
        await check('the box of notes has no skills: + is the file chooser, $ opens nothing', async () => { await note.pressSequentially('$sir'); await moment(500); const open = await w.getByRole('listbox', { name: 'Skills' }).count(); await note.fill(''); return eq([open, await box.getByRole('button', { name: 'Add a file' }).count(), await box.getByRole('button', { name: 'Add', exact: true }).count()], [0, 1, 0]); });
        await note.fill('NOT-4 yuvarlamaya bak');
        await b.choose(box, b.made('kural.txt', 'NOT-BELGESI'), false);
        await b.chips(box, 1);
        await note.press('Enter');
        await box.locator('.rvpnote', { hasText: 'NOT-4' }).waitFor();
        await w.locator('main').getByRole('button', { name: 'Review', exact: true }).first().click();
        await k.until(() => k.asked.some((x) => /INCELEME-METNI/.test(x.all)), 'the review under way', 150_000);
        const a = k.asked.find((x) => /INCELEME-METNI/.test(x.all));
        rmSync(home, { recursive: true, force: true });
        await check('the agent has the repository\'s skill, and the one in ~/.kurultay/skills', () => a.all.includes('EV-INCELEME-METNI') && a.all.includes('DEPO-INCELEME-METNI') || ['EV', 'DEPO'].filter((x) => a.all.includes(`${x}-INCELEME-METNI`)).join());
        await check('… and every project\'s skill of the Skills screen when KURULTAY_HOME moved Kurultay\'s folder', () => a.all.includes('SIRKET-INCELEME-METNI') || 'the agent does not have it');
        await check('not the one that is off, nor the one for Java', () => !/KAPALI-INCELEME-METNI|JAVA-INCELEME-METNI/.test(a.all));
        await check('the note and its file are with it', () => a.all.includes('NOT-4') && a.all.includes('NOT-BELGESI') || 'missing');
        // one added while it runs: reviewed again with it
        await note.fill('NOT-5 bir de buna bak');
        await note.press('Enter');
        await box.locator('.rvpnote', { hasText: 'NOT-5' }).waitFor();
        g.open();
        await k.until(async () => { const r = await k.call('reviews.get', { id: k.host.id(5) }); return r.review && !r.running && r.review.findings?.length ? r : undefined; }, 'the draft', 180_000).catch(() => undefined);
        await check('the note added meanwhile reached the agent', () => k.asked.some((x) => /NOT-5/.test(x.user)) || 'no request with it');
        await check('the screen names the skills', async () => { await w.locator('main .chip', { hasText: 'depo-inceleme' }).first().waitFor({ timeout: 15_000 }); const t = await w.locator('main .chip').allInnerTexts(); return (t.some((x) => /ev-inceleme/.test(x)) && !t.some((x) => /kapali|java-inceleme/.test(x))) || t.join(' | '); });
        await check('a review skill of this project written in Kurultay is used too', () => a.all.includes('PROJE-INCELEME-METNI') || 'the agent does not have it, and no screen says so');
        await check('the finding stands there', async () => /Toplama çarpma yapıyor/.test(await w.locator('main').innerText()));
      },
    },
    {
      name: 'review of the project\'s own changes: every project\'s, the project\'s and the repository\'s review skills; a note with a file',
      features: ['skills-review-local', 'box-review-note-local'],
      own: { files: { ...FILES, '.agents/skills/depo-inceleme/SKILL.md': '---\nname: depo-inceleme\ndescription: deponun inceleme kuralı\ntag: review\n---\nDEPO-INCELEME-METNI\n' } },
      run: async (k, check) => {
        const b = hands(k);
        const { w } = k;
        skill(k, 'sirket-inceleme', { body: 'SIRKET-INCELEME-METNI', tag: 'review' });
        const home = join(process.env.HOME, '.kurultay', 'skills');
        skill(k, 'ev-inceleme', { dir: home, body: 'EV-INCELEME-METNI', tag: 'review' });
        skill(k, 'proje-inceleme', { dir: await ownDir(k), body: 'PROJE-INCELEME-METNI', tag: 'review' });
        writeFileSync(join(k.project, 'src/math.js'), '// math\nexport const add = (a, b) => a * b;\n');
        k.script = ({ user, all, step }) => (/^You check/.test(user) || !/INCELEME-METNI/.test(all) ? undefined : [finding('src/math.js', 2, 'major', 'Çarpma yanlış.', 'export const add = (a, b) => a + b;')][step] ?? say('Bir bulgu.'));
        await k.go(`#/review/local/${encodeURIComponent(k.project)}`);
        const box = w.locator('.rvnotes');
        const note = w.getByLabel('Add a note to the review');
        await note.fill('YEREL-NOT işarete bak');
        await b.choose(box, b.made('kural.png', png64(0x22)), false);
        await b.chips(box, 1);
        await box.getByRole('button', { name: 'Add note' }).click();
        await box.locator('.rvpnote', { hasText: 'YEREL-NOT' }).waitFor();
        await w.getByRole('button', { name: 'Review', exact: true }).click();
        await w.locator('.lrf').first().waitFor({ timeout: 180_000 });
        const a = k.asked.find((x) => /INCELEME-METNI/.test(x.all));
        rmSync(home, { recursive: true, force: true });
        await check('the project\'s, the repository\'s and the one in ~/.kurultay/skills are with the agent', () => ['EV', 'PROJE', 'DEPO'].filter((x) => !a.all.includes(`${x}-INCELEME-METNI`)).join() || true);
        await check('… and every project\'s skill of the Skills screen when KURULTAY_HOME moved Kurultay\'s folder', () => a.all.includes('SIRKET-INCELEME-METNI') || 'the agent does not have it');
        await check('the note and its picture too', () => (a.all.includes('YEREL-NOT') && a.images.length === 1) || `${a.all.includes('YEREL-NOT')} ${a.images.length}`);
        await check('the screen names the skills', async () => { const t = await w.locator('main .chip').allInnerTexts(); return ['ev-inceleme', 'proje-inceleme', 'depo-inceleme'].every((n2) => t.some((x) => x.includes(n2))) || t.join(' | '); });
        await box.getByRole('button', { name: /Delete note/ }).click();
        await check('the note deleted: gone with its file', async () => { await k.until(() => !b.kept().length, 'the file', 10_000); return (await box.locator('.rvpnote').count()) === 0; });
      },
    },
    {
      name: 'Fix with AI: the project\'s skills in + and $, $name typed by hand, a picture; a skill the agent writes there is kept when the work is closed',
      features: ['skills-in-fix-with-ai-chat', 'skills-fix-with-ai-agent', 'box-fix-chat'],
      hosts: ['gitlab', 'azure'],
      own: REVIEWS,
      run: async (k, check) => {
        const b = hands(k);
        const { w } = k;
        const own = await ownDir(k);
        skill(k, 'proje-duzeltme', { dir: own, body: 'PROJE-DUZELTME-METNI' });
        skill(k, 'genel-duzeltme', { body: 'GENEL-DUZELTME-METNI' });
        request(k, 6, 'feat/duzelt', 'Düzeltilecek');
        k.host.say(6, 'ayse', 'Toplama olmalı.', { path: 'src/math.js', line: 2 });
        k.script = ({ user, all, step }) => {
          const at = /The skills of this project are in (.+?); a skill/.exec(all)?.[1];
          if (/DUZELT-2/.test(user)) return [write(join(at ?? join(k.home, 'skills'), 'duzeltme-dersi', 'SKILL.md'), '---\nname: duzeltme-dersi\ndescription: ders\n---\nDERS\n')][step] ?? say('Ders yazıldı.');
          if (/DUZELT-1/.test(user)) return say('Kurala göre baktım.');
          return /Review comments on the/.test(user) ? say('Comment 1: do – toplama olsun') : undefined;
        };
        await k.go('#/review');
        // (the app read the list when it opened – before this one was there)
        await k.call('reviews.list', { refresh: true });
        await k.go('#/ask');
        await k.go('#/review');
        await w.locator('.side a.item', { hasText: 'Düzeltilecek' }).waitFor({ timeout: 30_000 });
        await k.go(`#/review/${encodeURIComponent(k.host.id(6))}`);
        await w.locator('[data-fix-ai]').click({ timeout: 30_000 });
        await b.box.input.waitFor({ timeout: 150_000 });
        const fix = async () => (await k.call('reviews.get', { id: k.host.id(6) })).fix.work;
        const sid = (await k.until(async () => (await fix())?.session, 'the work', 30_000));
        await k.ended(sid);
        await check('the box says what it is for', async () => /Write to the agent about these comments/.test(await b.box.input.getAttribute('placeholder')) || (await b.box.input.getAttribute('placeholder')));
        await b.box.input.pressSequentially('$');
        const list = w.getByRole('listbox', { name: 'Skills' });
        await list.waitFor({ timeout: 8000 });
        await check('$ offers every project\'s skills and this project\'s', async () => { const t = (await list.locator('.sv').allTextContents()).map((x) => x.split(' ')[0]).sort(); return eq(t, ['$genel-duzeltme', '$proje-duzeltme']); });
        await b.box.input.press('Escape');
        await b.box.input.fill('$proje-duzeltme DUZELT-1 buna göre');
        await b.choose(b.box.area, b.made('hata.png', png64(0x33)));
        await b.chips(b.box.area, 1);
        await b.box.area.getByLabel('Send').click();
        const a = await b.first(/DUZELT-1/);
        await k.ended(sid);
        await check('typed by hand it is given to the agent, the picture too', () => (times(a.all, 'PROJE-DUZELTME-METNI') === 1 && a.images.length === 1) || `${times(a.all, 'PROJE-DUZELTME-METNI')} ${a.images.length}`);
        await b.box.input.fill('DUZELT-2 bunu beceri olarak yaz');
        await b.box.area.getByLabel('Send').click();
        await b.first(/DUZELT-2/);
        const s = await k.until(async () => { const x = await k.session(sid); return !x.running || x.ask ? x : undefined; }, 'the end or a question', 150_000);
        if (s.ask) { await check('nobody is asked about Kurultay\'s own folder', () => JSON.stringify(s.ask.questions.map((q) => q.question))); await k.call('sessions.stop', { id: sid }); await k.ended(sid); }
        const made = [join(own, 'duzeltme-dersi'), join(k.home, 'skills', 'duzeltme-dersi')];
        const where = () => under(k.home, /duzeltme-dersi[\\/]SKILL\.md$/).map((x) => x.slice(k.home.length + 1));
        await check('the skill the agent wrote is one of the project', () => made.some((x) => existsSync(x)) || `written in ${where().join(', ') || 'nowhere'}`);
        await w.locator('[data-fix-stop]:not([disabled])').click();
        await w.getByRole('alertdialog', { name: 'Stop fixing?' }).getByRole('button', { name: 'Stop fixing' }).click();
        await k.until(async () => !(await fix()), 'the work closed', 20_000).catch(() => undefined);
await check('the work closed: the skill is still one of the person\'s', () => made.some((x) => existsSync(x)) || `it is gone (${where().join(', ') || 'nowhere'})`);
      },
    },
  ];
}

// ---------------------------------------------------------------------------------------------------- the Skills screen (no agent)
function screen() {
  const ONE = { by: false, agents: ['opencode'] };
  return [
    {
      name: 'Skills: a new skill with a name that is there already – the old one is not lost',
      features: ['skills-new-same-name'], ...ONE,
      run: async (k, check) => {
        const f = fillIn(k);
        const file = skill(k, 'ayni-ad', { body: 'ESKI-METIN: uzun emek.' });
        await f.fresh();
        await f.name.fill('ayni-ad');
        await f.md.fill('---\nname: ayni-ad\ndescription: yenisi\n---\nYENI-METIN\n');
        await f.save();
        await moment(1200);
        await check('saving asks or refuses: the old text is still there', () => readFileSync(file, 'utf8').includes('ESKI-METIN') || `overwritten; the window says: ${readFileSync(file, 'utf8').slice(0, 120)}`);
      },
    },
    {
      name: 'Skills: an import over a skill that is there, two that get one name, a folder without one, odd names',
      features: ['skills-import'], ...ONE,
      run: async (k, check) => {
        const { w } = k;
        const src = join(k.home, 'import');
        const pick = (p) => k.app.evaluate(({ dialog }, x) => { dialog.showOpenDialog = async () => (x ? { canceled: false, filePaths: [x] } : { canceled: true, filePaths: [] }); }, p);
        const press = async (p, re) => { await pick(p); await w.getByRole('button', { name: 'Import a folder' }).click(); if (re) await k.toast(re, 10_000); };
        await k.go('#/skills');
        await press(undefined);
        await moment(400);
        await check('the dialog cancelled: nothing', async () => (await w.locator('.toast').count()) === 0 || (await w.locator('.toast').allInnerTexts()).join(' | '));
        mkdirSync(join(src, 'bos'), { recursive: true });
        await check('a folder without a skill: said', async () => { await press(join(src, 'bos'), /no skill in/); return true; });
        skill(k, 'Build Kuralları', { dir: join(src, 'cok'), folder: 'Bir', body: 'BIR' });
        skill(k, 'ikinci', { dir: join(src, 'cok'), folder: 'iki', body: 'IKI', files: { 'scripts/a.sh': 'echo a\n', 'node_modules/x/i.js': 'x\n' } });
        await check('several at once, a name made valid', async () => { await press(join(src, 'cok'), /Imported for every project: build-kurallari, ikinci/); return existsSync(join(k.home, 'skills', 'ikinci', 'scripts', 'a.sh')) && !existsSync(join(k.home, 'skills', 'ikinci', 'node_modules')) && /^name: build-kurallari$/m.test(readFileSync(join(k.home, 'skills', 'build-kurallari', 'SKILL.md'), 'utf8')); });
        skill(k, 'Ayni Ad', { dir: join(src, 'cift'), folder: 'a', body: 'A' });
        skill(k, 'ayni-ad', { dir: join(src, 'cift'), folder: 'b', body: 'B' });
        await check('two that would get one name: nothing is copied, and it says which', async () => { await press(join(src, 'cift'), /would both be imported as ayni-ad/); return !existsSync(join(k.home, 'skills', 'ayni-ad')); });
        const file = skill(k, 'ikinci', { body: 'BENIM-DEGISTIRDIGIM' });
        await press(join(src, 'cok'));
        await moment(1200);
        await check('one that is there already is not overwritten without a word', () => readFileSync(file, 'utf8').includes('BENIM-DEGISTIRDIGIM') || 'overwritten');
      },
    },
    {
      name: 'Skills: a skill whose folder has another name – Delete deletes it, Save makes no second one',
      features: ['skills-delete', 'skills-edit-body'], ...ONE,
      run: async (k, check) => {
        const f = fillIn(k);
        const { w } = k;
        const at = (x) => existsSync(join(k.home, 'skills', x));
        skill(k, 'asil-ad', { folder: 'klasor-adi', body: 'METIN' });
        skill(k, 'ikinci-ad', { folder: 'baska-klasor', body: 'METIN' });
        await f.open('asil-ad');
        await f.md.fill((await f.md.inputValue()).replace('METIN', 'DEGISTI'));
        await f.save();
        await k.toast(/Saved/);
        await check('saved: still one skill of that name', async () => (await k.call('skills.all')).skills.filter((x) => x.name === 'asil-ad').length === 1 || `folders: ${readdirSync(join(k.home, 'skills')).join(', ')}`);
        await f.open('ikinci-ad');
        await w.getByRole('button', { name: 'Delete' }).click();
        await w.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
        await moment(1000);
        await check('deleted: it is gone when it says so', async () => !at('baska-klasor') || `the window says: ${(await w.locator('.toast').allInnerTexts()).join(' | ')}; the folder is there`);
      },
    },
    {
      name: 'Skills: what cannot be saved says why and keeps the text; renamed and moved, all files go along; other lines and Windows line ends stay',
      features: ['skills-save-refused', 'skills-rename', 'skills-move', 'skills-edit-body', 'skills-name-follows', 'skills-tag', 'skills-keywords'], ...ONE,
      run: async (k, check) => {
        const f = fillIn(k);
        const { w } = k;
        skill(k, 'dolu', { body: 'DOLU' });
        const old = skill(k, 'eski-ad', { body: 'GOVDE', languages: '[cpp]', build: 'make', files: { 'scripts/x.sh': 'echo x\n', 'references/r.md': 'r\n' } });
        writeFileSync(old, readFileSync(old, 'utf8').replace(/\n/g, '\r\n'));
        await f.open('eski-ad');
        for (const [what, name, text, re] of [['capitals and letters of Turkish', 'Büyük Ad', undefined, /is not a valid skill name/], ['a name that is taken', 'dolu', undefined, /there is already a skill called dolu/], ['no description', 'eski-ad', '---\nname: eski-ad\n---\nyeni gövde\n', /the skill needs a description/]]) {
          await f.name.fill(name);
          if (text) await f.md.fill(text);
          const was = await f.md.inputValue();
          await f.save();
          await check(`${what}: said, the text stays, nothing changed on the disk`, async () => { await k.toast(re, 8000); return (await f.md.inputValue()) === was && readFileSync(old, 'utf8').includes('GOVDE') && !existsSync(join(k.home, 'skills', 'Büyük Ad')); });
        }
        await f.open('dolu');
        await f.open('eski-ad');
        await f.name.fill('yeni-ad');
        await w.getByLabel('Keywords', { exact: true }).fill('Fatura, KURUŞ');
        await f.save();
        await k.toast(/Saved/);
        const now = join(k.home, 'skills', 'yeni-ad');
        await check('renamed: the folder with all its files, the old one gone', () => existsSync(join(now, 'scripts', 'x.sh')) && existsSync(join(now, 'references', 'r.md')) && !existsSync(join(k.home, 'skills', 'eski-ad')) || readdirSync(join(k.home, 'skills')).join());
        await check('lines without a field stay, the title follows, the words are small letters', () => { const t = readFileSync(join(now, 'SKILL.md'), 'utf8'); return (/^languages: \[cpp\]\r?$/m.test(t) && /^build: make\r?$/m.test(t) && /^# yeni-ad\r?$/m.test(t) && /^keywords: \[.*fatura.*kuruş.*\]\r?$/m.test(t)) || t; });
        // to the project, to the repository of the Jira works, and back to every project
        k.jira.add('SKT-1', 'bir iş', 'x');
        const repo = await repoDir(k);
        await f.open('yeni-ad');
        for (const [label, dir] of [['app (this project only)', await ownDir(k)], [`${repo.name} (Jira repository)`, repo.dir], ['Every project (global)', join(k.home, 'skills')]]) {
          await f.where.selectOption({ label });
          await f.save();
          await check(`moved to "${label}": only there, with its files`, async () => { await k.until(() => existsSync(join(dir, 'yeni-ad', 'scripts', 'x.sh')), 'it there', 8000); const n2 = (await k.call('skills.all')).skills.filter((x) => x.name === 'yeni-ad').length; return n2 === 1 || n2; });
          await w.waitForFunction(() => !!document.querySelector('select[aria-label="Applies to"]'));
          await moment(500);
        }
        await w.getByRole('radio', { name: 'Testing' }).click();
        await f.save();
        await check('another step: its group in the panel', async () => { await k.until(async () => /Testing/.test(await w.locator('.side .scroll').innerText()), 'the group', 8000); return /^tag: testing\r?$/m.test(readFileSync(join(now, 'SKILL.md'), 'utf8')); });
      },
    },
  ];
}

// ---------------------------------------------------------------------------------------------------- Ask (no agent)
function asks() {
  const ONE = { by: false, agents: ['opencode'] };
  const isAsk = (r) => /^Answer the question clearly/.test(String(r.messages[0]?.content ?? ''));
  const q = (k) => k.w.getByLabel('Question', { exact: true });
  const text = (r) => r.messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');
  return [
    {
      name: 'Ask: written while the answer comes – said, kept, sent after it; a $name is text; the model picked meanwhile stays picked; the sixth question back goes along, older ones not',
      features: ['ask-follow-up', 'box-ask-while-answering', 'skills-not-in-ask-and-review-notes', 'ask-model-pick', 'box-ask-model', 'box-ask', 'ask-send', 'ask-open-new'], ...ONE,
      run: async (k, check) => {
        const b = hands(k);
        const { w } = k;
        skill(k, 'ask-kurali', { body: 'ASK-KURALI-METNI' });
        let g = gate();
        const seen = [];
        k.other = (r, user) => { if (!isAsk(r)) return undefined; seen.push({ all: text(r), user, model: r.model, images: r.images ?? [] }); return /YAVAS/.test(user) ? { content: 'yavaş cevap', after: g.p } : { content: `cevap ${seen.length}` }; };
        await k.go('#/ask');
        await q(k).fill('');
        await q(k).press('Enter');
        await moment(300);
        await check('nothing written: nothing asked', async () => (await k.hash()) === '#/ask' && !seen.length);
        await q(k).pressSequentially('$ask-kurali SORU-1 nedir?');
        await check('$ opens no list', async () => (await w.getByRole('listbox', { name: 'Skills' }).count()) === 0);
        await q(k).press('Enter');
        await w.waitForFunction(() => /^#\/ask\/./.test(location.hash));
        await w.locator('.answer').first().waitFor({ timeout: 30_000 });
        await check('the name is plain text for the model', () => seen[0].user.includes('$ask-kurali SORU-1') && !seen[0].all.includes('ASK-KURALI-METNI'));
        await q(k).fill('YAVAS SORU-2');
        await q(k).press('Enter');
        await k.until(() => seen.some((x) => /SORU-2/.test(x.user)), 'the second question');
        const model = w.locator('.composer').getByLabel('Model');
        await model.selectOption('beta');
        await q(k).fill('SORU-3 bekleyen söz');
        await q(k).press('Enter');
        await check('a toast says that the answer is still coming', async () => { await k.toast(/still coming/, 8000); return true; });
        await check('… and the words stay', async () => eq(await q(k).inputValue(), 'SORU-3 bekleyen söz'));
        g.open();
        await w.locator('.answer', { hasText: 'yavaş cevap' }).waitFor({ timeout: 20_000 });
        await moment(400);
        await check('the model picked while the answer came is still picked', async () => eq(await model.inputValue(), 'beta'));
        await q(k).press('Enter');
        await k.until(() => seen.some((x) => /SORU-3/.test(x.user)), 'the third question');
        g = gate();
        for (let i = 4; i <= 9; i++) {
          await w.waitForFunction((n2) => document.querySelectorAll('main .turn .answer').length === n2, i - 1, { timeout: 20_000 });
          await q(k).fill(`SORU-${i} devam`);
          await q(k).press('Enter');
          await k.until(() => seen.some((x) => x.user.includes(`SORU-${i}`)), `question ${i}`);
        }
        const last = seen.findLast((x) => x.user.includes('SORU-9'));
        await check('the last six answered questions go along, the older ones not', () => (last.all.includes('SORU-3') && last.all.includes('SORU-8') && !last.all.includes('SORU-2')) || [1, 2, 3, 4, 5, 6, 7, 8].filter((i) => last.all.includes(`SORU-${i}`)).join());
        void b;
      },
    },
    {
      name: 'Ask: two questions at once, each answer in its own; the chosen model gone from the settings; an unknown address; no model – said, the words back',
      features: ['ask-two-at-once', 'ask-model-pick', 'ask-open-old', 'ask-no-answer', 'ask-history-list', 'ask-stream', 'ask-answer-show', 'box-ask'], ...ONE, own: true,
      run: async (k, check) => {
        const { w } = k;
        const [g1, g2] = [gate(), gate()];
        // (questions of days before, as the app keeps them)
        mkdirSync(join(k.home, 'ask'), { recursive: true });
        const ago = (d) => new Date(Date.now() - d * 86_400_000).toISOString();
        for (const [id, d, t] of [['dun1', 1, 'DUNKU soru'], ['eski1', 9, 'ESKI soru']]) writeFileSync(join(k.home, 'ask', `${id}.json`), JSON.stringify({ id, title: t, at: ago(d), turns: [{ q: t, a: `${t} cevabı`, model: 'alfa', at: ago(d) }] }));
        k.other = (r, user) => (isAsk(r) ? (/IKI-A/.test(user) ? { content: '**A cevabı**', after: g1.p } : /IKI-B/.test(user) ? { content: 'B cevabı', after: g2.p } : { content: 'cevap' }) : undefined);
        await k.go('#/ask');
        await q(k).fill('IKI-A ilk');
        await q(k).press('Enter');
        await w.waitForFunction(() => /^#\/ask\/./.test(location.hash));
        const a = await k.hash();
        await w.getByRole('button', { name: 'New question' }).click();
        await w.waitForFunction(() => location.hash === '#/ask');
        await w.locator('.composer').getByLabel('Model').selectOption('beta');
        await q(k).fill('IKI-B ikinci');
        await q(k).press('Enter');
        await w.waitForFunction(() => /^#\/ask\/./.test(location.hash));
        await check('the list has its days: today, yesterday, a date', async () => { const d = await w.locator('.side .day').allInnerTexts(); return (d.length === 3 && /today/i.test(d[0]) && /yesterday/i.test(d[1]) && /\d{4}/.test(d[2])) || d.join(' | '); });
        await check('both are marked as running in the list', async () => { await k.until(async () => (await w.locator('.side a.q .smark').count()) === 2, 'two marks', 8000); return true; });
        g2.open();
        await w.locator('.answer', { hasText: 'B cevabı' }).waitFor({ timeout: 20_000 });
        await check('the answer is in its own question only, the other still thinks', async () => { const t = await w.locator('main .conv').innerText(); await w.evaluate((h) => (location.hash = h), a); await w.locator('main .bubble', { hasText: 'IKI-A' }).waitFor(); const u = await w.locator('main .conv').innerText(); return (!/A cevabı/.test(t) && /Thinking/.test(u) && !/B cevabı/.test(u)) || `${t} / ${u}`; });
        g1.open();
        await w.locator('.answer strong, .answer b', { hasText: 'A cevabı' }).waitFor({ timeout: 20_000 });
        // the model of the second question is taken out of the settings
        await k.call('settings.save', { access: { ...k.access(), models: ['alfa'] } });
        await w.locator('.side a.q', { hasText: 'IKI-B' }).click();
        await w.locator('main .bubble', { hasText: 'IKI-B' }).waitFor();
        await moment(500);
        await check('its choice says something: not an empty field', async () => { const t = await w.locator('.composer').getByLabel('Model').evaluate((e) => e.selectedOptions[0]?.textContent ?? ''); return t.trim() !== '' || 'the field "Model" is empty'; });
        await q(k).fill('IKI-C devam');
        await q(k).press('Enter');
        await check('asked all the same, a model that is there answers', async () => { await k.until(async () => (await w.locator('main .turn .answer').count()) === 2, 'the answer', 20_000); return true; });
        await k.go('#/ask/yok-boyle');
        await check('an unknown address says so', async () => { await w.getByText('no such question').waitFor({ timeout: 8000 }); return true; });
        for (const m of ['alfa', 'beta']) k.down.add(m);
        k.other = (r) => (isAsk(r) ? { status: 503, error: 'the model server is overloaded' } : undefined);
        await k.go('#/ask');
        await q(k).fill('IKI-D cevapsız');
        await q(k).press('Enter');
        await check('no model answers for a minute: the person is told that the server does not answer, not only "Thinking"', async () => { for (const end = Date.now() + 60_000; Date.now() < end; await moment(1000)) { const t = (await w.locator('main .turn').last().innerText()).replace(/\s+/g, ' '); if (!/^IKI-D cevapsız Thinking/.test(t)) return true; } return (await w.locator('main .turn').last().innerText()).replace(/\s+/g, ' '); });
        k.down.clear();
        k.other = (r) => (isAsk(r) ? { content: 'şimdi oldu' } : undefined);
        await check('the server is back: the answer comes by itself', async () => { await w.locator('.answer', { hasText: 'şimdi oldu' }).waitFor({ timeout: 150_000 }); return true; });
      },
    },
    {
      name: 'Ask: the app is killed while an answer comes – after the start the question is there, not running, with a reason; asked again it works',
      features: ['ask-app-closed-while-answering', 'ask-counts-usage'], ...ONE, own: true,
      run: async (k, check) => {
        const { w } = k;
        k.other = (r, user) => (isAsk(r) ? (/OLDU-1/.test(user) && !/OLDU-2/.test(user) ? { content: 'geç', after: new Promise(() => undefined) } : { content: 'cevap verdim' }) : undefined);
        await k.go('#/ask');
        await q(k).fill('OLDU-1 yarıda kalan');
        await q(k).press('Enter');
        await w.waitForFunction(() => /^#\/ask\/./.test(location.hash));
        const at = await k.hash();
        await moment(800);
        const p = k.app.process();
        p.kill('SIGKILL');
        await new Promise((r) => (p.exitCode !== null || p.signalCode !== null ? r() : p.once('exit', r)));
        await moment(500);
        await k.open();
        await k.go(at);
        await k.w.locator('main .bubble', { hasText: 'OLDU-1' }).waitFor({ timeout: 20_000 });
        await moment(500);
        await check('it does not think any more', async () => (await k.w.getByText('Thinking …').count()) === 0);
        await check('… and says why there is no answer', async () => { const t = (await k.w.locator('main .turn').innerText()).replace(/\s+/g, ' ').trim(); return t !== 'OLDU-1 yarıda kalan' || 'nothing stands under the question'; });
        await q(k).fill('OLDU-2 tekrar');
        await q(k).press('Enter');
        await check('asked again: answered', async () => { await k.w.locator('.answer', { hasText: 'cevap verdim' }).waitFor({ timeout: 30_000 }); return true; });
        const m = (await k.call('models.list')).models;
        await check('the model that answered has its use counted', () => m.some((x) => x.usage && ('requests' in x.usage || 'pct' in x.usage)) || JSON.stringify(m.map((x) => x.usage)));
      },
    },
  ];
}
