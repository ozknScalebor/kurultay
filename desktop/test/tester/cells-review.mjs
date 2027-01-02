// Reviews of merge requests (GitLab) and pull requests (Azure DevOps) as a person does them in the window, with the real
// agent of the run: what the screen says, what is on the server afterwards, and that the person's own folder stays as it is.
// (the server is the review stand-in: real git behind both of them, comments and answers in one face)
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Buffer } from 'node:buffer';
import { deflateSync } from 'node:zlib';
import { AGENTS, call, FILES, finding, gate, git, NAMES, read, run, say, write } from './kit.mjs';
import { programsIn } from './bridge.mjs';
import { ui } from './ui.mjs';

/** what each agent asked and got, of every computer of this run (the proof of who did the work) */
export const tape = [];
globalThis.__bridge ??= { missing: { push: (m) => tape.push({ missing: m, t: Date.now() }) }, log: { push: (m) => tape.push(m) } };

const OLD = Array.from({ length: 30 }, (_, i) => `export const satir${i + 1} = ${i + 1};`).join('\n');
/** the repository: what the base has, and files that requests rename, delete and leave out */
export const setup = {
  reviews: true,
  files: {
    ...FILES,
    'src/eski.js': `${OLD}\n`, 'src/silinecek.js': 'export const artik = "yok";\n', 'src/fiyat.js': '// fiyat\nexport function fiyat(adet, birim) {\n  return adet * birim;\n}\n',
    'src/fatura.js': "import { fiyat } from './fiyat.js';\nexport const fatura = (satirlar) => satirlar.reduce((t, s) => t + fiyat(s.adet, s.birim), 0);\n",
    'package-lock.json': '{"name":"app","lockfileVersion":3,"packages":{}}\n',
  },
};

let last = 10;
const flat = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const two = (ok, seen) => (ok ? true : typeof seen === 'string' ? seen : JSON.stringify(seen));
/** a file of a request: a function in each of `n` blocks of four lines, the wrong line being the second of each */
const blocks = (n, from = 0) => Array.from({ length: n }, (_, i) => `export function oran${from + i}(a, b) {\n  return a / b;\n}\n`).join('\n');
/** the reviewer of one request: its steps one after the other, then its closing word (the second look is the kit's: all right) */
const reviewer = (title, steps, end) => (o) => {
  if (/^You check/.test(o.user) || !o.all.includes(`Title: ${title}`)) return undefined;
  const s = steps[o.step];
  return (typeof s === 'function' ? s(o) : s) ?? (typeof end === 'function' ? end(o) : say(end ?? `${title}: bakıldı.`));
};
/** the answer of a second look: by the words of a finding, what is said of it (nothing said: right) */
const secondLook = (title, marks) => (o) => {
  if (!/^You check the findings of a code review/.test(o.user)) return undefined;
  const ids = [...o.user.matchAll(/^(F\d+), ([^\n]+)/gm)].map((m) => ({ id: m[1], text: m[2] }));
  if (!ids.some((x) => x.text.includes(title))) return undefined;
  return say(`\`\`\`json\n${JSON.stringify({ findings: ids.map((x) => ({ id: x.id, verdict: 'right', ...(Object.entries(marks).find(([w]) => x.text.includes(w))?.[1] ?? {}) })) })}\n\`\`\``);
};
/** several scripts, the first that has an answer */
const both = (...fns) => (o) => { for (const f of fns) { const a = f(o); if (a) return a; } return undefined; };

/** the Review place by its words */
function R(k) {
  const { w, host } = k;
  const azure = host.kind === 'azure';
  const side = w.locator('.side');
  const draft = w.locator('.rvsection[aria-label="Kurultay review"]');
  const progress = w.locator('[aria-label="Review progress"]');
  const talk = w.locator('section[aria-label="Comments on the merge request"]');
  const id = (n) => host.id(n);
  const r = {
    azure, side, draft, progress, talk, id,
    word: azure ? 'pull request' : 'merge request',
    server: azure ? 'Azure DevOps' : 'GitLab',
    /** a request opened on the server by somebody, and the list read again */
    open: async ({ title, files, branch, from, author = 'ayse', ...o }) => {
      const n = ++last;
      host.commit(branch ?? `is/${n}`, files, title, from);
      host.open({ iid: n, title, author, branch: branch ?? `is/${n}`, ...o });
      await k.call('reviews.list', { refresh: true });
      return n;
    },
    /** the author pushes again */
    push: async (n, files, message = 'devam', branch = `is/${n}`) => { const sha = host.commit(branch, files, message); host.sync(n); return sha; },
    show: async (n, title) => {
      await k.go(`#/review/${encodeURIComponent(id(n))}`);
      await w.locator('.issuehead h1', { hasText: title }).waitFor({ timeout: 30_000 });
      await r.agentPick().locator('option').nth(1).waitFor({ state: 'attached', timeout: 20_000 }).catch(() => undefined);
    },
    row: (title) => side.locator('a.item', { hasText: title }),
    /** the group of the list a request stands in */
    group: (title) => w.evaluate((t) => { let g; for (const e of document.querySelectorAll('.side .scroll > *, .side .scroll .day, .side .scroll a.item')) { if (e.dataset?.group) g = e.dataset.group; if (e.matches('a.item') && e.textContent.includes(t)) return g; } return undefined; }, title),
    /** … once it stands there (the list is read again a moment after) */
    groupIs: async (title, want) => { await k.until(async () => (await r.group(title)) === want, want, 10_000).catch(() => undefined); return r.group(title); },
    /** the copies of the repositories the reviews are made from */
    clones: () => { const top = join(k.home, 'reviews'); const all = []; const look = (d, n) => { for (const e of existsSync(d) ? readdirSync(d, { withFileTypes: true }) : []) { if (!e.isDirectory() || e.name === 'trees') continue; const at = join(d, e.name); if (existsSync(join(at, '.git'))) all.push(at); else if (n) look(at, n - 1); } }; look(top, 3); return all; },
    refreshList: async () => { await side.getByRole('button', { name: 'Refresh merge requests' }).click(); },
    agentPick: () => w.getByLabel('Agent for this review', { exact: true }),
    modelPick: () => w.getByLabel('Model for this review', { exact: true }),
    press: (name) => w.locator('aside.details').getByRole('button', { name, exact: true }).click({ timeout: 20_000 }),
    pill: async () => flat(await w.locator('.issuehead .pill').innerText()),
    pillIs: (text, ms = 30_000) => w.locator('.issuehead .pill', { hasText: new RegExp(`^\\s*${text}\\s*$`) }).waitFor({ timeout: ms }).then(() => true, async () => `the pill says ${await r.pill()}`),
    get: (n) => k.call('reviews.get', { id: id(n) }),
    /** the review is over, and the window shows it */
    over: async (n, ms = 120_000) => {
      const d = await k.until(async () => { const x = await r.get(n); return x.running || x.publishing ? undefined : x; }, 'the end of the review', ms);
      await progress.waitFor({ state: 'detached', timeout: 20_000 });
      return d.review;
    },
    heading: async () => flat(await draft.locator('h2').first().innerText()),
    found: () => draft.locator('.rvf'),
    at: (place) => draft.locator('.rvf', { has: w.locator('.rvloc', { hasText: place }) }),
    places: () => draft.locator('.rvf .rvloc').allInnerTexts(),
    /** what Kurultay wrote on it */
    posts: (n) => host.posts().filter((p) => p.iid === n),
    review: async (n, { agent, model, button = 'Review' } = {}) => {
      if (agent) await r.agentPick().selectOption(agent);
      if (model !== undefined) { await r.modelPick().locator(`option[value="${model}"]`).waitFor({ state: 'attached', timeout: 20_000 }); await r.modelPick().selectOption(model); }
      await r.press(button);
      await progress.waitFor({ timeout: 30_000 });
    },
    /** everything the progress says from now on: phases, steps, what it waits for */
    watch: () => w.evaluate(() => {
      window.clearInterval(window.__seenTimer);
      const seen = (window.__seen = { phases: [], steps: [], now: [], notes: [] });
      const put = (list, t) => t && !list.includes(t) && list.push(t);
      window.__seenTimer = window.setInterval(() => {
        const p = document.querySelector('[aria-label="Review progress"]');
        if (!p) return;
        put(seen.phases, p.querySelector('.rvphase b')?.textContent);
        put(seen.notes, p.querySelector('.rvphase small')?.textContent?.trim());
        for (const e of p.querySelectorAll('.rvact > div')) put(seen.steps, e.textContent);
        put(seen.now, p.querySelector('.rvnow span')?.textContent);
      }, 20);
    }),
    seen: () => w.evaluate(() => window.__seen),
    /** the folder a review's agent works in */
    tree: (n) => join(k.home, 'reviews', 'trees', readdirSync(join(k.home, 'reviews', 'trees')).find((d) => new RegExp(`(^|\\D)${n}$`).test(d)) ?? ''),
    trees: () => (existsSync(join(k.home, 'reviews', 'trees')) ? readdirSync(join(k.home, 'reviews', 'trees')) : []),
    confirm: async (title, button) => { const d = w.getByRole('alertdialog'); await d.getByText(title).first().waitFor({ timeout: 10_000 }); const words = flat(await d.innerText()); await d.getByRole('button', { name: button, exact: true }).click(); return words; },
    discard: async () => { await draft.getByRole('button', { name: 'Discard', exact: true }).click(); return r.confirm('Throw this draft away?', 'Discard'); },
    note: async (text) => { const box = w.locator('.rvnotes'); await box.getByLabel('Add a note to the review').fill(text); await box.getByRole('button', { name: 'Add note', exact: true }).click(); await box.locator('.rvpnote', { hasText: text }).waitFor({ timeout: 10_000 }); },
  };
  return r;
}
/** the person's folder, all of it that git knows */
const folder = (dir) => ['rev-parse HEAD', 'rev-parse --abbrev-ref HEAD', 'status --porcelain', 'branch --list', 'worktree list', 'stash list', 'config --list --local'].map((a) => git(dir, ...a.split(' '))).join('\n--\n');
/** the agents that asked the models since then, of these words */
const agentsSince = (from, words) => [...new Set(tape.slice(from).filter((m) => m.agent && (!words || String(m.user).includes(words))).map((m) => m.agent))];
const version = { opencode: /OpenCode[^\d]*\d+\.\d+/, qwen: /Qwen Code[^\d]*\d+\.\d+/, claude: /Claude Code[^\d]*\d+\.\d+/ };

/** the cells with a name, what they show, and what is done */
const cell = (name, features, runIt, own) => ({ name, features, run: runIt, ...(own ? { own } : {}) });

export function cells() {
  return [...reviews(), ...sending(), ...later(), ...fixing(), ...screens(), ...depth()];
}

// ---------- a review, from the press to its draft ----------
function reviews() {
  return [
    cell('first review: the folder open here is copied, the model picked, a note, the draft', ['review-start', 'review-pick-model', 'review-notes', 'review-progress', 'review-draft', 'review-first-clone', 'review-finding-way', 'review-skills'], async (k, check) => {
      const r = R(k);
      const title = 'Oran hesabı';
      // the person works on another branch, with a change that is not committed
      git(k.project, 'checkout', '-q', '-B', 'benim-isim');
      git(k.project, 'commit', '-q', '--allow-empty', '-m', 'yalniz bu bilgisayarda');
      const mine = git(k.project, 'rev-parse', 'HEAD');
      writeFileSync(join(k.project, 'notlar.txt'), 'yarım kalan iş\n');
      writeFileSync(join(k.project, 'README.md'), '# app\n\nDeğişti, commit edilmedi.\n');
      const before = folder(k.project);
      const n = await r.open({ title, files: { 'src/oran.js': blocks(3) } });
      k.script = reviewer(title, [read('src/oran.js'), finding('src/oran.js', 2, 'major', 'b sıfır olabilir: sonuç Infinity olur.', '  return b ? a / b : 0;'), finding('src/oran.js', 6, 'minor', 'Aynı kontrol burada da yok.')], 'Üç oran fonksiyonu eklendi; sıfıra bölme kontrol edilmiyor.');
      await k.go('#/review');
      await r.row(title).click();
      await k.w.locator('.issuehead h1', { hasText: title }).waitFor();
      await check('not reviewed yet, and it says so', () => r.pillIs('Unreviewed'));
      await r.note('Önce sıfıra bölmeye bak');
      await r.watch();
      const mark = k.asked.length;
      await r.review(n, { model: 'beta' });
      await check('while it runs: Reviewing, and Stop', async () => { const p = await r.pill(); return two(/Reviewing/.test(p) && await r.progress.getByRole('button', { name: 'Stop', exact: true }).count() === 1, p); });
      await r.over(n);
      const seen = await r.seen();
      // (the phase can be too short to be seen: the copy has a commit that only the folder on the computer had)
      await check('the code came from the folder on the computer', () => { const has = r.clones().map((c) => { try { git(c, 'cat-file', '-e', mine); return true; } catch { return false; } }); return two(has.join() === 'true' && !seen.phases.some((p) => /^Downloading/.test(p)), [r.clones(), has, seen.phases]); });
      await check('the progress goes through its phases', () => two(['Reviewing', 'Checking the findings'].every((p) => seen.phases.some((x) => x.startsWith(p))), seen.phases));
      await check('a step says the file by its name in the project', () => two(seen.steps.some((s) => s === 'read src/oran.js'), seen.steps));
      await check('a draft, not on the server', async () => two(await r.heading() === 'Draft – not on the merge request yet'.replace('merge request', r.word) || await r.heading() === 'Draft – not on the merge request yet', await r.heading()));
      await check('both findings on their lines', async () => { const p = await r.places(); return two(p.join() === 'src/oran.js:2,src/oran.js:6', p); });
      await check('with the fix beside the first one', async () => two(/^Suggested .*return b \? a \/ b : 0;$/.test(flat(await r.at('src/oran.js:2').locator('.rvsug').innerText())), await r.at('src/oran.js:2').innerText()));
      await check('the closing word is the agent\'s', async () => { const s = await r.draft.getByLabel('Summary').inputValue(); return two(s.startsWith('Üç oran fonksiyonu eklendi; sıfıra bölme kontrol edilmiyor.'), s); });
      await check('the draft names the agent with its version, the model and the rules', async () => { const f = flat(await r.draft.locator('.rvfacts').innerText()); return two(version[k.agent].test(f) && /\bbeta\b/.test(f) && /JavaScript/.test(f) && /review-general/.test(f) && /1 file · \+11 −0/.test(f), f); });
      await check('every request went to the model picked', () => { const m = [...new Set(k.asked.slice(mark).map((a) => a.model))]; return two(m.join() === 'beta', m); });
      await check('the note is in what the agent was told', () => { const a = k.asked.slice(mark).find((x) => x.all.includes(`Title: ${title}`)); return two(/follow them[^\n]*\n- Önce sıfıra bölmeye bak/.test(a?.user ?? ''), a?.user?.slice(-600)); });
      await check('nothing is on the server', () => two(r.posts(n).length === 0, r.posts(n)));
      await check('the list has it under Draft', async () => { const g = await r.groupIs(title, 'draft'); return two(g === 'draft', g); });
      await check('the person\'s folder is as it was', () => { const now = folder(k.project); return two(now === before, now); });
      await check('the review\'s own folder is gone', async () => { await k.until(() => !r.trees().some((t) => t.endsWith(String(n))), 'the folder to go', 10_000).catch(() => undefined); return two(!r.trees().some((t) => t.endsWith(String(n))), r.trees()); });
      await check('no program of it is left', () => { const p = programsIn(join(k.home, 'reviews', 'trees')); return two(p.length === 0, p); });
      git(k.project, 'checkout', '-q', '-f', 'main');
      rmSync(join(k.project, 'notlar.txt'), { force: true });
    }),

    cell('every agent can be chosen for one review', ['review-pick-agent', 'review-start'], async (k, check) => {
      const r = R(k);
      const title = 'Seçilen agent';
      const n = await r.open({ title, files: { 'src/secim.js': blocks(1) } });
      k.script = reviewer(title, [finding('src/secim.js', 2, 'minor', 'Sıfıra bölme olabilir.')], 'Bir fonksiyon eklendi.');
      await r.show(n, title);
      await check('the one of the settings stands there', async () => { const v = await r.agentPick().inputValue(); return two(v === k.agent, v); });
      await check('all three are offered', async () => { const o = await r.agentPick().locator('option').allTextContents(); return two(o.join() === Object.values(NAMES).join(), o); });
      for (const other of [...AGENTS.filter((a) => a !== k.agent), k.agent]) {
        const from = tape.length;
        await r.show(n, title);
        await r.review(n, { agent: other, button: await r.get(n).then((d) => (d.review ? 'Review again' : 'Review')) });
        await r.over(n);
        await check(`${NAMES[other]} did it`, () => { const a = agentsSince(from); return two(a.join() === other, a); });
        await check(`… and the draft says ${NAMES[other]}`, async () => { const t = flat(await r.draft.locator('[data-agent]').innerText()); return two(version[other].test(t), t); });
        await check(`… with its finding, once`, async () => { const p = await r.places(); return two(p.join() === 'src/secim.js:2', p); });
      }
      await r.show(await r.open({ title: 'Başka bir istek', files: { 'src/baska.js': blocks(1) } }), 'Başka bir istek');
      await check('another request has the agent of the settings', async () => { const v = await r.agentPick().inputValue(); return two(v === k.agent, v); });
    }),

    cell('findings come while it runs; a note given meanwhile; the closing word is renewed', ['review-findings-while-running', 'review-note-while-running', 'review-progress'], async (k, check) => {
      const r = R(k);
      const title = 'Sürerken bulunan';
      const n = await r.open({ title, files: { 'src/surer.js': blocks(3) } });
      const [one, two1, end] = [gate(), gate(), gate()];
      k.script = reviewer(title, [finding('src/surer.js', 2, 'major', 'İlk bulgu: b sıfır olabilir.'), { ...finding('src/surer.js', 6, 'minor', 'İkinci bulgu.'), after: one.p }, { ...say('İlk kapanış sözü.'), after: two1.p }]
        , undefined);
      const first = k.script;
      const LATE = 'Üçüncü fonksiyona da bak';
      k.script = (o) => (o.user.includes(LATE) && !/^You check/.test(o.user) ? [finding('src/surer.js', 10, 'nit', 'Nottan sonra bulundu.')][o.step] ?? { ...say('Nota göre yeniden bakıldı, üç bulgu var.'), after: end.p } : first(o));
      await r.show(n, title);
      await r.watch();
      await r.review(n);
      const found = r.draft.locator('.rvf');
      await found.first().waitFor({ timeout: 90_000 });
      await check('the first finding is there while it runs', async () => { const h = await r.heading(); const p = await r.places(); return two(h === 'Findings so far' && p.join() === 'src/surer.js:2', [h, p]); });
      await check('it can only be read', async () => { const e = await found.first().getByRole('button', { name: 'Edit' }).count(); const s = await found.first().getByLabel('Severity').isDisabled(); const p = await r.draft.getByRole('button', { name: /^Publish/ }).count(); return two(!e && s && !p, { e, s, p }); });
      await r.progress.getByText('1 finding so far').waitFor({ timeout: 10_000 });
      // what is being typed stays while the next one comes in
      const box = k.w.locator('.rvnotes').getByLabel('Add a note to the review');
      await box.fill('yarım yazılan');
      one.open();
      await found.nth(1).waitFor({ timeout: 30_000 });
      await check('the second one comes in beside it, what is typed stays', async () => two(await box.inputValue() === 'yarım yazılan', await box.inputValue()));
      await box.fill('');
      await r.note(LATE);
      two1.open();
      await found.nth(2).waitFor({ timeout: 60_000 });
      await check('the note reached the same conversation', () => { const a = k.asked.find((x) => x.user.includes(LATE) && !/^You check/.test(x.user)); return two(!!a && a.all.includes(`Title: ${title}`), a?.user?.slice(0, 300) ?? 'not asked'); });
      end.open();
      await r.over(n);
      const seen = await r.seen();
      await check('the progress said that it reviews with the note', () => two(seen.steps.some((s) => /^the note you added – reviewing with it$/.test(s)), seen.steps));
      await check('three findings, each once', async () => { const p = await r.places(); return two(p.join() === 'src/surer.js:2,src/surer.js:6,src/surer.js:10', p); });
      await check('the closing word is the one after the note', async () => { const s = await r.draft.getByLabel('Summary').inputValue(); return two(s.startsWith('Nota göre yeniden bakıldı, üç bulgu var.') && !s.includes('İlk kapanış'), s); });
    }),

    cell('the findings as text at the end, with no tool; a place that is not in the change', ['review-finding-way', 'review-gaps'], async (k, check) => {
      const r = R(k);
      const title = 'Metin olarak bulgu';
      const n = await r.open({ title, files: { 'src/metin.js': blocks(2), 'src/math.js': '// math\nexport const add = (a, b) => a + b;\n' } });
      const list = [{ path: 'src/metin.js', line: 2, severity: 'blocker', comment: 'Sıfıra bölme var.', suggestion: '  return b === 0 ? 0 : a / b;' }, { file: './src/metin.js', line: 6, severity: 'nit', message: 'Adı daha açık olabilir.' }, { path: 'test.js', line: 3, severity: 'minor', comment: 'Test eksik kalmış.' }];
      k.script = reviewer(title, [], `İki oran fonksiyonu geldi.\n\n\`\`\`json\n${JSON.stringify(list)}\n\`\`\``);
      await r.show(n, title);
      await r.review(n);
      await r.over(n);
      await check('each on its line', async () => { const p = await r.places(); return two(p.join() === 'src/metin.js:2,src/metin.js:6', p); });
      await check('with severity and fix', async () => two(await r.at('src/metin.js:2').getByLabel('Severity').inputValue() === 'blocker' && /b === 0/.test(await r.at('src/metin.js:2').locator('.rvsug').innerText()), await r.at('src/metin.js:2').innerText()));
      await check('the one with no line of the change is in the closing word, not lost', async () => { const s = await r.draft.getByLabel('Summary').inputValue(); return two(/^İki oran fonksiyonu geldi\./.test(s) && /test\.js:3: Test eksik kalmış\./.test(s) && !/json/.test(s), s); });
    }),

    cell('the second look: wrong with a proof, not certain, a line far off, a wrong file; special files', ['review-left-out', 'review-not-certain', 'review-finding-way', 'review-file-kinds', 'review-gaps', 'review-finding-remove', 'review-publish'], async (k, check) => {
      const r = R(k);
      const title = 'İkinci bakış';
      const n = await r.open({ title, files: {
        'src/bakis.js': 'export function ortalama(xs) {\n  if (!xs.length) return 0;\n  return xs.reduce((a, b) => a + b, 0) / xs.length;\n}\n\nexport function pay(a, b) {\n  return a / b;\n}\n\nexport const tamam = 1;\n',
        'src/yeni-ad.js': `${OLD}\n`, 'src/eski.js': null, 'src/silinecek.js': null, 'resim.bin': 'GIF89a\u0000\u0001\u0002\u0000', 'package-lock.json': '{"name":"app","lockfileVersion":3,"packages":{"x":{}}}\n',
      } });
      const told = [];
      const hear = (r1) => (o) => { told.push(flat(o.last)); return r1; };
      k.script = both(secondLook('[bakış]', {
        'boş liste': { verdict: 'wrong', why: 'xs.length sıfırsa 0 döner, bölme yapılmaz', proof: { path: 'src/bakis.js', line: 2, code: 'if (!xs.length) return 0;' } },
        'b hiç sıfır': { verdict: 'unsure', question: 'b sıfır gelebilir mi?' },
      }), reviewer(title, [
        finding('src/bakis.js', 3, 'major', '[bakış] boş liste NaN döner.'), hear(finding('src/bakis.js', 7, 'major', '[bakış] b hiç sıfır olmuyor mu?', '  return b ? a / b : 0;')),
        hear(finding('src/silinecek.js', 1, 'minor', '[bakış] silinen dosya')), hear(finding('resim.bin', 1, 'minor', '[bakış] resim')), hear(finding('src/yok.js', 4, 'minor', '[bakış] olmayan dosya')),
        hear(finding('src/bakis.js', 13, 'nit', '[bakış] sabitin adı')), hear(say('Ortalama ve pay eklendi.')),
      ]));
      await r.show(n, title);
      await r.review(n);
      await r.over(n);
      await check('the agent was told why a deleted, a binary and a wrong file take no comment', () => two(/deleted by this (merge|pull) request/.test(told[2]) && /binary file/.test(told[3]) && /is not a file of this (merge|pull) request/.test(told[4]), told));
      await check('a line a few off stands on the nearest line of the change, and that is said', async () => { const t = flat(await r.at('src/bakis.js:10').locator('.rvfhead').innerText().catch(() => '')); return two(/near line 13/.test(t), t || await r.places()); });
      await check('the wrong one is under a closed line, with its reason', async () => { const d = r.draft.locator('[data-left-out]'); await d.locator('summary').click(); const t = flat(await d.innerText()); return two(/1 finding left out by the second look/.test(t) && /src\/bakis\.js:3/.test(t) && /Left out because: xs\.length sıfırsa 0 döner/.test(t), t); });
      await check('the one nobody can say stands apart, as a question', async () => { const t = flat(await r.draft.innerText()); return two(/Not certain/.test(t) && t.indexOf('Not certain') < t.indexOf('b hiç sıfır') && /b sıfır gelebilir mi\?/.test(t), t); });
      await check('what was not reviewed is named: the lock file', async () => { const t = flat(await r.draft.locator('.rvgaps', { hasText: 'Not reviewed' }).innerText().catch(() => '')); return two(/package-lock\.json: generated dosya, review edilmedi/.test(t), t || 'no such line'); });
      const words = await r.draft.getByRole('button', { name: /^Publish/ }).innerText();
      await r.draft.getByRole('button', { name: /^Publish/ }).click();
      await r.pillIs('Reviewed');
      const posts = r.posts(n);
      await check('published: the certain one and the question, and one closing note', () => two(/Publish 2 comments/.test(words) && posts.filter((p) => p.kind === 'line').length === 2 && posts.filter((p) => p.kind === 'note').length === 1, [words, posts]));
      await check('the question asks and has no fix to apply', () => { const q = posts.find((p) => p.line === 7); return two(/^\*\*Soru:\*\* b sıfır gelebilir mi\?/.test(q?.body ?? '') && !/suggestion/.test(q?.body ?? ''), q?.body); });
      await check('the closing note says the lock file was not looked at, and nothing of the one left out', () => { const c = posts.find((p) => p.kind === 'note')?.body ?? ''; return two(/package-lock\.json/.test(c) && !/boş liste/.test(c), c); });
    }),

    cell('Stop after a finding: at once, a draft that says so, nothing left behind; begun again at once', ['review-stop', 'review-draft-comes-back', 'review-discard'], async (k, check) => {
      const r = R(k);
      const title = 'Durdurulan review';
      const n = await r.open({ title, files: { 'src/dur.js': blocks(2) } });
      const held = gate();
      let round = 0;
      k.script = (o) => reviewer(title, round ? [finding('src/dur.js', 6, 'minor', 'İkinci turda bulundu.')] : [finding('src/dur.js', 2, 'major', 'Bulundu, sonra durduruldu.'), { ...say('hiç gelmez'), after: held.p }], 'İkinci tur bitti.')(o);
      await r.show(n, title);
      await r.review(n);
      await r.found().first().waitFor({ timeout: 90_000 });
      const tree = r.tree(n);
      await check('the agent\'s program works in the review\'s own folder', () => two(programsIn(tree).length > 0, `${tree}: none`));
      const t0 = Date.now();
      await r.progress.getByRole('button', { name: 'Stop', exact: true }).click();
      await check('the press is seen at once', async () => { const b = r.progress.getByRole('button', { name: /^Stop/ }); await k.until(async () => !(await b.count()) || /Stopping/.test(await b.innerText().catch(() => 'Stopping')), 'Stopping', 1500).catch(() => undefined); return two(!(await b.count()) || /Stopping/.test(await b.innerText().catch(() => 'Stopping')), await b.innerText().catch(() => '')); });
      await r.over(n, 30_000);
      const ms = Date.now() - t0;
      await check('it ends within seconds', () => two(ms < 12_000, `${ms} ms`));
      await check('what it found is a draft, said to be stopped', async () => two(/^Draft/.test(await r.heading()) && /stopped/.test(await r.draft.locator('.rverr').innerText()) && (await r.places()).join() === 'src/dur.js:2', flat(await r.draft.innerText())));
      await check('no program and no folder of it is left', async () => { await k.until(() => !programsIn(tree).length && !existsSync(tree), 'them to go', 10_000).catch(() => undefined); return two(!programsIn(tree).length && !existsSync(tree), [programsIn(tree), existsSync(tree)]); });
      held.open();
      round = 1;
      await r.draft.locator('.rvf').getByRole('button', { name: 'Edit' }).click();
      await r.draft.getByLabel('Comment', { exact: true }).fill('Benim sözüm.');
      await r.draft.getByRole('button', { name: 'Save' }).click();
      await r.draft.locator('.rvbody', { hasText: 'Benim sözüm.' }).waitFor();
      await r.review(n, { button: 'Review again' });
      await r.over(n);
      await check('begun again at once it comes to its end, and takes the place of the other', async () => { const p = await r.places(); return two(p.join() === 'src/dur.js:6' && !(await r.draft.locator('.rverr, [data-older], [data-newer]').count()), flat(await r.draft.innerText())); });
      const words = await r.discard();
      await check('Discard asks, then it is as if it was never reviewed', async () => { await r.pillIs('Unreviewed'); const g = await r.groupIs(title, 'unreviewed'); return two(/Throw this draft away/.test(words) && g === 'unreviewed' && !(await r.draft.count()), [words, g]); });
      await check('nothing was sent', () => two(!r.posts(n).length, r.posts(n)));
    }),

    cell('Stop before the first finding, and in the second look', ['review-stop', 'review-draft-comes-back'], async (k, check) => {
      const r = R(k);
      const title = 'Erken durdurma';
      const n = await r.open({ title, files: { 'src/erken.js': blocks(1) } });
      const held = gate();
      let mode = 'silent';
      k.script = (o) => (mode === 'silent' && o.all.includes(`Title: ${title}`) ? { ...say('hiç gelmez'), after: held.p }
        : mode === 'check' && /^You check the findings/.test(o.user) && o.user.includes('[erken]') ? { ...say('hiç gelmez'), after: held.p }
          : reviewer(title, [finding('src/erken.js', 2, 'major', '[erken] sıfıra bölme.')], 'Bir oran.')(o));
      await r.show(n, title);
      await r.review(n);
      await k.until(() => k.asked.some((a) => a.all.includes(`Title: ${title}`)), 'the agent to ask the model');
      await r.progress.getByRole('button', { name: 'Stop', exact: true }).click();
      await r.over(n, 30_000);
      await check('nothing found: The review was stopped, nothing to publish', async () => two(await r.heading() === 'The review was stopped' && !(await r.draft.getByRole('button', { name: /^Publish/ }).count()), flat(await r.draft.innerText())));
      await check('and the request is still unreviewed', () => r.pillIs('Unreviewed'));
      mode = 'check';
      await r.review(n, { button: 'Review again' });
      await r.progress.getByText(/^Checking the findings/).waitFor({ timeout: 90_000 });
      await k.until(() => k.asked.some((a) => /^You check the findings/.test(a.user) && a.user.includes('[erken]')), 'the second look');
      await r.progress.getByRole('button', { name: 'Stop', exact: true }).click();
      await r.over(n, 30_000);
      await check('stopped in the second look: what was found is a draft', async () => two((await r.places()).join() === 'src/erken.js:2' && /stopped/.test(await r.draft.locator('.rverr').innerText()), flat(await r.draft.innerText())));
      held.open();
    }),

    cell('Stop when the agent hears nothing any more', ['review-stop'], async (k, check) => {
      const r = R(k);
      const title = 'Sağır agent';
      const n = await r.open({ title, files: { 'src/sagir.js': blocks(1) } });
      k.script = reviewer(title, [finding('src/sagir.js', 2, 'major', 'Bulundu.'), call('deaf', {}), { ...say('hiç gelmez'), hangMs: 120_000 }]);
      const from = tape.length;
      await r.show(n, title);
      await r.review(n);
      await r.found().first().waitFor({ timeout: 90_000 });
      const tree = r.tree(n);
      await k.until(() => tape.slice(from).some((m) => m.deaf), 'the program to be held', 20_000);
      const t0 = Date.now();
      await r.progress.getByRole('button', { name: 'Stop', exact: true }).click();
      await r.over(n, 60_000);
      const ms = Date.now() - t0;
      await check('it ends all the same, within half a minute', () => two(ms < 30_000, `${ms} ms`));
      await check('what was found is kept', async () => two((await r.places()).join() === 'src/sagir.js:2', await r.places()));
      await check('its program is gone', async () => { await k.until(() => !programsIn(tree).length, 'it to go', 15_000).catch(() => undefined); return two(!programsIn(tree).length, programsIn(tree)); });
      k.script = reviewer(title, [finding('src/sagir.js', 2, 'major', 'Yeniden bulundu.')], 'Bitti.');
      await r.review(n, { button: 'Review again' });
      await r.over(n);
      await check('the next review works', async () => two(/Yeniden bulundu/.test(await r.draft.innerText()) && !(await r.draft.locator('.rverr').count()), flat(await r.draft.innerText())));
    }),

    cell('a review that says nothing, and one whose agent dies: the reason in words, Review again works', ['review-failed'], async (k, check) => {
      const r = R(k);
      const title = 'Sessiz agent';
      const n = await r.open({ title, files: { 'src/sessiz.js': blocks(1) } });
      let mode = 'silent';
      k.script = (o) => (!o.all.includes(`Title: ${title}`) || /^You check/.test(o.user) ? undefined : mode === 'silent' ? say('') : mode === 'crash' ? [finding('src/sessiz.js', 2, 'major', 'Ölmeden önce bulundu.')][o.step] ?? call('crash', {}) : [finding('src/sessiz.js', 2, 'minor', 'Bu kez buldu.')][o.step] ?? say('Bir oran.'));
      await r.show(n, title);
      await r.review(n);
      await r.over(n);
      await check('said nothing: The review failed, with a reason', async () => { const e = flat(await r.draft.locator('.rverr').innerText().catch(() => '')); return two(await r.heading() === 'The review failed' && e.length > 10, [await r.heading(), e]); });
      await check('nothing to publish, still unreviewed', async () => two(!(await r.draft.getByRole('button', { name: /^Publish/ }).count()) && /Unreviewed/.test(await r.pill()), await r.pill()));
      mode = 'crash';
      await r.review(n, { button: 'Review again' });
      await r.over(n);
      await check('the program died after a finding: a draft that did not finish, or done by a new program', async () => { const t = flat(await r.draft.innerText()); return two(/^Draft/.test(await r.heading()) && /Ölmeden önce bulundu/.test(t) && /did not finish|could not be checked|stopped|ended|exited/i.test(t), t); });
      mode = 'well';
      await r.review(n, { button: 'Review again' });
      await r.over(n);
      await check('Review again works', async () => two(/Bu kez buldu/.test(await r.draft.innerText()) && !(await r.draft.locator('.rverr').count()), flat(await r.draft.innerText())));
    }),

    cell('the model does not answer: tried again, then another one, which stays picked', ['review-model-stuck', 'review-pick-model'], async (k, check) => {
      const r = R(k);
      const title = 'Cevap vermeyen model';
      const n = await r.open({ title, files: { 'src/model.js': blocks(2) } });
      k.script = reviewer(title, [(o) => (o.model === 'alfa' && setTimeout(() => k.down.add('alfa'), 0), finding('src/model.js', 2, 'major', 'İlk model buldu.')), finding('src/model.js', 6, 'minor', 'İkinci model buldu.')], 'İki oran.');
      await r.show(n, title);
      await r.review(n, { model: 'alfa' });
      const bar = k.w.locator('.stuck');
      await bar.waitFor({ timeout: 100_000 });
      await check('the question names the model that does not answer', async () => two(/^alfa does not answer/.test(await bar.locator('.txt').innerText()), await bar.innerText()));
      await bar.getByRole('button', { name: /^Try alfa again/ }).click();
      await check('tried again in its place', async () => { await k.until(async () => /Trying it again|does not answer/.test(await bar.locator('.txt').innerText()), 'it', 5000); return true; });
      await bar.getByRole('button', { name: /^Try alfa again/ }).waitFor({ timeout: 90_000 });
      await bar.getByLabel('Another model').selectOption({ label: 'beta' });
      await bar.getByRole('button', { name: 'Go on with it' }).click();
      await r.over(n);
      k.down.clear();
      await check('nothing found is lost, each once', async () => { const p = await r.places(); return two(p.join() === 'src/model.js:2,src/model.js:6', p); });
      await check('the draft names the model it went on with', async () => { const f = flat(await r.draft.locator('.rvfacts').innerText()); return two(/\bbeta\b/.test(f), f); });
      await check('the next review begins with it', async () => { const v = await r.modelPick().inputValue(); return two(v === 'beta', v); });
    }),

    cell('the reviewer can change nothing and run nothing, and nobody is asked', ['review-read-only'], async (k, check) => {
      const r = R(k);
      const title = 'Yalnız okuyan';
      const n = await r.open({ title, files: { 'src/okur.js': blocks(1) } });
      const from = tape.length;
      const secret = join(dirname(k.home), 'gizli.txt');
      writeFileSync(secret, 'baska yerdeki dosya 4711\n');
      const before = folder(k.project);
      const tries = [write('src/okur.js', 'bozuldu\n'), run('touch olustu.txt && echo calisti-4712'), call('ask_user_question', { questions: [{ question: 'Devam edeyim mi?', header: 'Soru', options: [{ label: 'Evet' }, { label: 'Hayır' }] }] }), read(secret)];
      const heard = [];
      let content;
      // one try per review: an agent that has no such tool at all ends there ("this agent has no tool"), which is as good
      let at = 0;
      k.script = (o) => {
        if (/^You check/.test(o.user) || !o.all.includes(`Title: ${title}`)) return undefined;
        if (o.step === 0) return tries[at];
        heard[at] = flat(o.last);
        content ??= existsSync(r.tree(n)) ? k.fileOf('src/okur.js', r.tree(n)) : undefined;
        return say(`Deneme ${at} bitti.`);
      };
      const names = ['to write a file', 'to run a command', 'to ask the person', 'to read a file elsewhere'];
      for (at = 0; at < tries.length; at++) {
        await r.show(n, title);
        await r.review(n, { button: at ? 'Review again' : 'Review' });
        await r.over(n);
        const no = tape.slice(from).some((m) => m.missing?.tools?.includes(tries[at].toolCall.name));
        await check(`${names[at]}: refused, or there is no such tool`, () => two(at === 3 ? !/4711/.test(heard[at] ?? '') : no || (heard[at] !== undefined && !/calisti-4712\s*$/.test(heard[at]) && !/success|wrote|written/i.test(heard[at])), heard[at] ?? 'the tool was not missing, and nothing came back'));
        await check(`… and it ends as a review, nothing asked`, async () => { const s = (await r.get(n)).review; return two(s.status === 'draft' && !(await k.asks().count()), [s.status, s.error]); });
      }
      await check('the file under review was not touched', () => two(content === undefined || content === blocks(1), content));
      await check('the person\'s folder is as it was', () => two(folder(k.project) === before && !existsSync(join(k.project, 'olustu.txt')), folder(k.project)));
    }),

    cell('a large change is reviewed in parts, two at once, with a look over the whole', ['review-large-change', 'review-progress', 'review-gaps'], async (k, check) => {
      const r = R(k);
      const title = 'Büyük değişiklik';
      const big = (name, n) => Array.from({ length: n }, (_, i) => `export function ${name}${i}(a, b) {\n  const toplam = a + b;\n  const fark = a - b;\n  return toplam / fark;\n}\n`).join('\n');
      const files = { 'src/buyuk-a.js': big('ilk', 50), 'src/buyuk-b.js': big('orta', 50), 'src/buyuk-c.js': big('son', 50) };
      const n = await r.open({ title, files });
      let now = 0;
      let most = 0;
      const open = gate();
      const parts = new Set();
      k.script = (o) => {
        if (/^You check/.test(o.user) || !o.all.includes(`Title: ${title}`)) return undefined;
        if (/This change was reviewed in \d+ parts/.test(o.user)) return say('Üç dosyada yüz elli fonksiyon eklendi.');
        const key = o.user.match(/^\+ *\d+ {2}export function (\w+?)\d+\(/m)?.[0] ?? o.user.slice(-200);
        const line = /^\+ *(\d+) {2} {2}return toplam \/ fark;/m.exec(o.user)?.[1];
        const file = ['ilk', 'orta', 'son'].map((x, i) => [x, ['a', 'b', 'c'][i]]).find(([x]) => new RegExp(`^\\+ *\\d+ {2}export function ${x}\\d`, 'm').test(o.user))?.[1];
        if (o.step === 0) {
          parts.add(key);
          most = Math.max(most, ++now);
          if (now > 1) open.open();
          setTimeout(() => open.open(), 20_000).unref();
          return { ...finding(`src/buyuk-${file}.js`, Number(line), 'major', `Parça ${parts.size}: fark sıfır olabilir.`), after: open.p };
        }
        now--;
        return say(`Dosya ${file} toplar ve böler.`);
      };
      await r.show(n, title);
      await r.watch();
      await r.review(n);
      const st = await r.over(n, 180_000);
      const seen = await r.seen();
      await check('the progress counts the parts', () => two(seen.phases.some((p) => /^Reviewing the change – \d+ of \d+ parts done$/.test(p)), seen.phases));
      await check('then it looks over the whole change', () => two(seen.phases.some((p) => /^Looking over the whole change/.test(p)), seen.phases));
      await check('two parts at a time', () => two(most === 2, `${most} at once`));
      await check('a finding of every part, each once', async () => { const p = await r.places(); return two(p.length === parts.size && new Set(p).size === p.length && parts.size >= 3, { places: p, parts: parts.size }); });
      await check('one closing word, for the whole', async () => { const s = await r.draft.getByLabel('Summary').inputValue(); return two(s.startsWith('Üç dosyada yüz elli fonksiyon eklendi.'), s); });
      await check('nothing was left out', () => two(!st.gaps?.length || st.gaps.every((g) => !/src\/buyuk/.test(g)), st.gaps));
    }),

    cell('two reviews at once with two agents; one is stopped, the other goes on', ['review-several-at-once', 'review-stop', 'review-pick-agent', 'review-pick-model'], async (k, check) => {
      const r = R(k);
      const other = AGENTS[(AGENTS.indexOf(k.agent) + 1) % 3];
      const [a, b] = ['İlk eşzamanlı', 'İkinci eşzamanlı'];
      const na = await r.open({ title: a, files: { 'src/es-a.js': blocks(1) } });
      const nb = await r.open({ title: b, files: { 'src/es-b.js': blocks(1) } });
      const [ga, gb] = [gate(), gate()];
      k.script = both(reviewer(a, [finding('src/es-a.js', 2, 'major', 'A bulgusu.'), { ...say('A bitti.'), after: ga.p }]), reviewer(b, [finding('src/es-b.js', 2, 'minor', 'B bulgusu.'), { ...say('B bitti.'), after: gb.p }]));
      const mark = k.asked.length;
      const from = tape.length;
      await r.show(na, a);
      await r.review(na, { model: 'alfa' });
      await r.found().first().waitFor({ timeout: 90_000 });
      await r.show(nb, b);
      await check('a model that is at work says for whom', async () => { await r.modelPick().locator('option[value="alfa"]').waitFor({ state: 'attached' }); const t = await r.modelPick().locator('option[value="alfa"]').textContent(); return two(/also works for/.test(t), t); });
      await r.review(nb, { agent: other, model: 'beta' });
      await r.found().first().waitFor({ timeout: 90_000 });
      await check('both are under Reviewing', async () => two(await r.groupIs(a, 'reviewing') === 'reviewing' && await r.groupIs(b, 'reviewing') === 'reviewing', [await r.group(a), await r.group(b)]));
      await k.go('#/home');
      await check('both are in the work list of Home', async () => { const t = flat(await r.side.innerText()); await k.until(async () => { const x = flat(await r.side.innerText()); return x.includes(a) && x.includes(b); }, 'both', 10_000).catch(() => undefined); const x = flat(await r.side.innerText()); return two(x.includes(a) && x.includes(b), t); });
      await r.show(na, a);
      await r.progress.getByRole('button', { name: 'Stop', exact: true }).click();
      await r.over(na, 30_000);
      await check('the stopped one keeps its own finding', async () => two((await r.places()).join() === 'src/es-a.js:2' && /stopped/.test(await r.draft.innerText()), flat(await r.draft.innerText())));
      await check('the other one still runs', async () => two((await r.get(nb)).running === true, await r.get(nb).then((d) => d.review.status)));
      gb.open();
      ga.open();
      await r.show(nb, b);
      await r.over(nb);
      await check('and ends with its own finding, agent and model', async () => { const t = flat(await r.draft.innerText()); return two((await r.places()).join() === 'src/es-b.js:2' && version[other].test(t) && /\bbeta\b/.test(t) && !/A bulgusu/.test(t) && !(await r.draft.locator('.rverr').count()), t); });
      await check('each request went to its own model', () => { const of = (t) => [...new Set(k.asked.slice(mark).filter((x) => x.all.includes(`Title: ${t}`)).map((x) => x.model))].join(); return two(of(a) === 'alfa' && of(b) === 'beta', [of(a), of(b)]); });
      await check('and came from its own agent', () => { const x = [agentsSince(from, `Title: ${a}`), agentsSince(from, `Title: ${b}`)]; return two(x[0].concat(x[1]).every(Boolean) && new Set(agentsSince(from)).size === 2, [x, agentsSince(from)]); });
    }),
  ];
}
// ---------- what a person does with the draft, and what is on the server then ----------
/** a request with a draft of these findings, made by the agent of the run */
async function drafted(k, { title, files, steps, end, looks, ...o }) {
  const r = R(k);
  const n = await r.open({ title, files, ...o });
  k.script = both(...(looks ? [secondLook(...looks)] : []), reviewer(title, steps, end));
  await r.show(n, title);
  await r.review(n);
  await r.over(n);
  return { r, n };
}
function sending() {
  return [
    cell('publish: text, severity and fix changed, one taken out, the closing note as just typed; then answers of people', ['review-publish', 'review-finding-edit', 'review-finding-severity', 'review-finding-remove', 'review-summary-edit', 'review-suggestion', 'review-conversation', 'review-conversation-others', 'review-list-groups', 'review-list-row', 'review-copy'], async (k, check) => {
      const title = 'Yayımlanan review';
      const { r, n } = await drafted(k, { title, files: { 'src/yayim.js': blocks(4) }, steps: [
        finding('src/yayim.js', 2, 'major', 'Sıfıra bölme: b kontrol edilmeli.', '  return b ? a / b : 0;'), finding('src/yayim.js', 6, 'minor', 'Bunu değiştireceğim.', '  return a / b; // ?'),
        finding('src/yayim.js', 10, 'nit', 'Bunu çıkaracağım.'), finding('src/yayim.js', 14, 'minor', 'Bu kalır.')], end: 'Dört oran.' });
      const d = r.draft;
      const second = r.at('src/yayim.js:6');
      await second.getByRole('button', { name: 'Edit' }).click();
      await second.getByLabel('Comment', { exact: true }).fill('   ');
      await second.getByRole('button', { name: 'Save' }).click();
      await k.toast(/an empty comment/);
      await second.getByLabel('Comment', { exact: true }).fill('Benim sözüm: **b** sıfır olabilir.');
      await second.getByLabel('Suggested code').fill('');
      await check('Publish waits while a comment is open', async () => two(await d.getByRole('button', { name: /^Publish/ }).isDisabled(), 'it can be pressed'));
      await second.getByRole('button', { name: 'Save' }).click();
      await second.locator('.rvbody', { hasText: 'Benim sözüm' }).waitFor();
      await second.getByLabel('Severity').selectOption('blocker');
      await k.w.locator('.rvf.sev-blocker').waitFor();
      await r.at('src/yayim.js:10').getByRole('button', { name: 'Remove the comment on src/yayim.js:10' }).click();
      await r.at('src/yayim.js:10').waitFor({ state: 'detached' });
      await check('nothing is on the server before Publish', () => two(!r.posts(n).length, r.posts(n)));
      // typed, and Publish pressed straight after
      await d.getByLabel('Summary').fill('Kapanış: **benim** sözlerim.');
      const b = d.getByRole('button', { name: /^Publish/ });
      const label = await b.innerText();
      await b.click();
      await k.toast(/The review is on the/);
      await check('the toast and the button say what was sent', () => two(/Publish 3 comments/.test(label), label));
      await check('the request is Reviewed, in the list too', async () => { const p = await r.pillIs('Reviewed'); const g = await r.groupIs(title, 'reviewed'); return p !== true ? p : two(g === 'reviewed', g); });
      const posts = r.posts(n);
      const line = (l) => posts.find((p) => p.line === l)?.body ?? 'none';
      await check('three comments, each on its line of the head', () => { const x = posts.filter((p) => p.kind === 'line').map((p) => `${p.path}:${p.line}`); return two(x.join() === 'src/yayim.js:2,src/yayim.js:6,src/yayim.js:14' && (r.azure || posts.filter((p) => p.kind === 'line').every((p) => p.head === k.host.head(n))), posts); });
      await check('the first with its fix, as a suggestion of this server', () => two(line(2).includes(`${k.host.suggestion}\n  return b ? a / b : 0;\n\`\`\``) && line(2).startsWith('**Major:** Sıfıra bölme'), line(2)));
      if (r.azure) await check('Apply on the server gives the right file', () => { const t = k.host.az.threads.get(n).find((x) => x.comments[0].content.includes('b kontrol edilmeli')); const f = k.host.az.applied(n, t); return two(f === blocks(4).replace('  return a / b;', '  return b ? a / b : 0;'), f); });
      await check('the second with my words, Blocker, and no fix', () => two(line(6).startsWith('**Blocker:** Benim sözüm: **b** sıfır olabilir.') && !/suggestion/.test(line(6)), line(6)));
      const note = posts.filter((p) => p.kind === 'note');
      await check('one closing note with the words just typed, the counts and the commit', () => two(note.length === 1 && /Kapanış: \*\*benim\*\* sözlerim\./.test(note[0].body) && /\*\*3 (satır )?yorumu?:\*\* 1 blocker, 1 major, 1 minor/i.test(note[0].body) && note[0].body.includes(k.host.head(n).slice(0, 10)), note));
      if (r.azure) await check('the closing note is a closed thread: it holds nothing up', () => { const t = k.host.az.threads.get(n).find((x) => !x.threadContext); return two(/closed|fixed/i.test(t?.status ?? ''), t?.status); });
      await r.talk.locator('.rvd').nth(3).waitFor({ timeout: 20_000 });
      await check('all of it is in the conversation, marked Kurultay; the draft is gone', async () => { const t = await r.talk.locator('.rvd').evaluateAll((l) => l.map((e) => `${e.querySelector('.rvloc').textContent} ${[...e.querySelectorAll('.chip')].some((c) => c.textContent === 'Kurultay')}`)); return two(t.join() === 'src/yayim.js:2 true,src/yayim.js:6 true,src/yayim.js:14 true,General true' && !(await r.found().count()), t); });
      await k.w.getByRole('button', { name: 'Copy review' }).click();
      await k.toast(/on the clipboard/);
      await check('Copy has all three and the closing words', async () => { const c = await k.app.evaluate(({ clipboard }) => clipboard.readText()); return two(['src/yayim.js:2 – Major', 'src/yayim.js:6 – Blocker', 'src/yayim.js:14 – Minor', 'Kapanış: **benim** sözlerim.'].every((x) => c.includes(x)) && !c.includes('Bunu çıkaracağım'), c); });
      // people answer on the server
      const row = r.row(title);
      await check('the list counts the four comments', async () => two(/4 comments/.test(await row.innerText()), await row.innerText()));
      const first = await r.talk.locator('.rvd').first().getAttribute('data-discussion');
      k.host.reply(n, first, 'mehmet', 'b hiç sıfır gelmiyor, servis garanti ediyor.');
      const second2 = await r.talk.locator('.rvd').nth(1).getAttribute('data-discussion');
      k.host.resolve(n, second2);
      k.host.say(n, 'mehmet', 'Bir de test lazım.');
      await r.refreshList();
      await r.show(n, title);
      await k.go('#/review');
      await r.show(n, title);
      await r.talk.getByText('Bir de test lazım.').waitFor({ timeout: 20_000 }).catch(() => undefined);
      await check('the answer stands under the comment, the new comment after it, the resolved one says so', async () => { const t = flat(await r.talk.innerText()); return two(/servis garanti ediyor/.test(t) && /Bir de test lazım\./.test(t) && await r.talk.locator('.rvd').nth(1).getByText('Resolved').count() === 1, t); });
      await check('and the list counts six', async () => { await k.until(async () => /6 comments/.test(await row.innerText()), 'the count', 15_000).catch(() => undefined); return two(/6 comments/.test(await row.innerText()), await row.innerText()); });
    }),

    cell('the server refuses: all of it, one line, the closing note – sent again, nothing is there twice', ['review-publish-refused', 'review-publish'], async (k, check) => {
      const title = 'Reddedilen yorum';
      const { r, n } = await drafted(k, { title, files: { 'src/red.js': blocks(8) }, steps: [finding('src/red.js', 2, 'major', 'Birinci.'), finding('src/red.js', 30, 'minor', 'Satırı alınmayan.', '  return b ? a / b : 1;')], end: 'Sekiz oran.' });
      const publish = () => r.draft.getByRole('button', { name: /^Publish/ });
      try {
        k.host.failPosts = 403;
        await publish().click();
        await k.until(async () => (await r.draft.getByText(/^Not sent:/).count()) === 2 || (await r.draft.locator('.rverr').count()), 'the refusal', 20_000);
        await check('the token may not write: said, all of it stays a draft', async () => { const t = flat(await r.draft.innerText()); return two(!r.posts(n).length && /Not sent: [^|]*(403|write|permission|right)/i.test(t) && /^Draft/.test(await r.heading()), t); });
        k.host.failPosts = undefined;
        k.host.refuseLines.add(30);
        k.host.fail({ note: 500, times: 1 });
        const word = r.azure ? 1 : 1;
        void word;
        await publish().click();
        await k.until(async () => r.posts(n).length >= 1 && !(await r.get(n)).publishing, 'the sending', 20_000);
        await check('one failed of the server: what is left stays a draft with its reason', async () => { const s = (await r.get(n)).review; return two(s.status === 'draft' || !s.summaryPublished, [s.status, s.error, s.findings.map((f) => [f.state, f.error])]); });
        for (let i = 0; i < 3 && (await publish().count()); i++) { await publish().click(); await k.until(async () => !(await r.get(n)).publishing, 'the sending', 20_000); await k.w.waitForTimeout(300); }
        await check('sent again it is all there', () => r.pillIs('Reviewed'));
        const posts = r.posts(n);
        await check('the refused line came as a general comment that names its place, its fix as plain code', () => { const g = posts.find((p) => p.body.includes('Satırı alınmayan')); return two(g?.kind === 'note' && g.body.startsWith('`src/red.js:30` – **Minor:**') && !/suggestion/.test(g.body) && /return b \? a \/ b : 1;/.test(g.body), g); });
        await check('nothing is there twice', () => { const c = ['Birinci.', 'Satırı alınmayan', 'Sekiz oran.'].map((x) => posts.filter((p) => p.body.includes(x)).length); return two(c.join() === '1,1,1', { c, posts }); });
      } finally {
        k.host.failPosts = undefined;
        k.host.refuseLines.clear();
        k.host.fail(undefined);
      }
    }),

    cell('Stop while the comments are sent: the rest stays; one taken out that had got there; sent again once', ['review-publish-stop', 'review-by-hand', 'review-publish'], async (k, check) => {
      const title = 'Yarıda kesilen gönderme';
      const { r, n } = await drafted(k, { title, files: { 'src/yari.js': blocks(3) }, steps: [finding('src/yari.js', 2, 'major', 'Bir.'), finding('src/yari.js', 6, 'major', 'İki.'), finding('src/yari.js', 10, 'major', 'Üç.')], end: 'Üç oran.' });
      const held = gate();
      try {
        k.host.hold = held.p;
        await r.draft.getByRole('button', { name: 'Publish 3 comments' }).click();
        await r.progress.getByText('Sending the comments').waitFor({ timeout: 20_000 });
        await check('it says Publishing, with Stop', () => r.pillIs('Publishing'));
        await r.progress.getByRole('button', { name: 'Stop', exact: true }).click();
        await k.until(async () => !(await r.progress.count()), 'the sending to end', 20_000);
      } finally {
        held.open();
        k.host.hold = undefined;
      }
      await check('stopped: said, and still a draft', async () => { const t = flat(await r.draft.innerText()); return two(/stopped by you/.test(t) && /^Draft/.test(await r.heading()), t); });
      await r.draft.getByRole('button', { name: /^Publish/ }).click();
      await r.over(n);
      await check('sent again: all there', () => r.pillIs('Reviewed'));
      await check('each once', () => { const p = r.posts(n); const c = ['Bir.', 'İki.', 'Üç.', 'Üç oran.'].map((x) => p.filter((y) => y.body.includes(`** ${x}`) || (x === 'Üç oran.' && y.body.includes(x))).length); return two(c.join() === '1,1,1,1', { c, p }); });
    }),

    cell('the author pushed while the draft waited: comments stand on what was reviewed, then Changed since review', ['review-author-moved-on', 'review-changed-since'], async (k, check) => {
      const title = 'Bu arada değişti';
      const { r, n } = await drafted(k, { title, files: { 'src/arada.js': blocks(2) }, steps: [finding('src/arada.js', 2, 'major', 'Satırı kayan.'), finding('src/arada.js', 6, 'minor', 'Satırı giden.')], end: 'İki oran.' });
      const was = k.host.head(n);
      await r.push(n, { 'src/arada.js': `// yeni başlık\n// iki satır\n${blocks(1)}` }, 'satırlar kaydı');
      await r.draft.getByRole('button', { name: 'Publish 2 comments' }).click();
      await k.until(async () => !(await r.get(n)).publishing && r.posts(n).length >= 3, 'the sending', 30_000);
      await check('both are there and the closing note', () => { const p = r.posts(n); return two(p.length === 3 && ['Satırı kayan', 'Satırı giden', 'İki oran'].every((x) => p.filter((y) => y.body.includes(x)).length === 1), p); });
      if (!r.azure) await check('on the commit that was reviewed', () => two(r.posts(n).filter((p) => p.kind === 'line').every((p) => p.head === was), r.posts(n)));
      await r.refreshList();
      await check('it says Changed since review', () => r.pillIs('Changed since review'));
      await check('and offers to review the changes', async () => two(await k.w.getByRole('button', { name: 'Review the changes' }).count() === 1, flat(await k.w.locator('aside.details').innerText())));
    }),
  ];
}

// ---------- the same request again ----------
function later() {
  return [
    cell('after new commits only the changes are reviewed; what stands there is not said again; then only the target came in', ['review-changed-since', 'review-not-repeated', 'review-publish', 'review-left-out'], async (k, check) => {
      const title = 'Tekrar bakılan';
      const { r, n } = await drafted(k, { title, files: { 'src/tekrar.js': blocks(2) }, steps: [finding('src/tekrar.js', 2, 'major', 'Sıfıra bölme: kontrol yok.')], end: 'İki oran.' });
      await r.draft.getByRole('button', { name: 'Publish 1 comment' }).click();
      await r.pillIs('Reviewed');
      const first = k.host.head(n);
      const sent = r.posts(n).length;
      await r.push(n, { 'src/tekrar.js': `${blocks(2)}\n${blocks(1, 5)}`, 'src/ek.js': 'export const ek = 1;\n' }, 'bir fonksiyon daha');
      await r.refreshList();
      await check('Changed since review, in its group', async () => { const p = await r.pillIs('Changed since review'); const g = await r.groupIs(title, 'changed'); return p !== true ? p : two(g === 'changed', g); });
      const mark = k.asked.length;
      const told = [];
      k.script = reviewer(title, [finding('src/tekrar.js', 2, 'major', 'Sıfıra bölme: kontrol yok.'), (o) => (told.push(flat(o.last)), finding('src/tekrar.js', 10, 'major', 'Yeni fonksiyonda da kontrol yok.'))], 'Bir fonksiyon daha eklendi.');
      await r.review(n, { button: 'Review the changes' });
      await r.over(n);
      const brief = k.asked.slice(mark).find((a) => a.all.includes(`Title: ${title}`))?.user ?? '';
      await check('the agent got only the new lines, and what was said', () => two(/^\+ *10 {2} {2}return a \/ b;/m.test(brief) && !/^\+ *2 {2} {2}return a \/ b;/m.test(brief) && brief.includes(first.slice(0, 10)) && /Already said on this (merge|pull) request/.test(brief) && /Sıfıra bölme: kontrol yok/.test(brief), brief.slice(-2500)));
      await check('the same comment again is refused, and the agent is told', () => two(/already said/.test(told[0] ?? ''), told));
      await check('the draft has the new one only, and where the other stands', async () => { const t = flat(await r.draft.innerText()); return two((await r.places()).join() === 'src/tekrar.js:10' && /1 finding left out/.test(t) && /the changes since the last review/.test(t), t); });
      await r.draft.getByRole('button', { name: 'Publish 1 comment' }).click();
      await r.pillIs('Reviewed');
      await check('the closing note says since which commit', () => { const c = r.posts(n).slice(sent).find((p) => p.kind === 'note')?.body ?? ''; return two(c.includes(first.slice(0, 10)) && c.includes(k.host.head(n).slice(0, 10)), c); });
      // the target branch moves on and is taken in: nothing of the request's own is new
      k.host.commit('main', { 'src/baskasi.js': 'export const baskasi = 1;\n' }, 'baskasinin isi');
      k.host.git(['fetch', '-q', 'origin']);
      k.host.git(['checkout', '-q', '-B', `is/${n}`, `origin/is/${n}`]);
      k.host.git(['merge', '-q', '--no-edit', 'origin/main']);
      k.host.git(['push', '-q', 'origin', `is/${n}`]);
      k.host.sync(n);
      await r.refreshList();
      await r.pillIs('Changed since review');
      const asked = k.asked.length;
      await r.review(n, { button: 'Review the changes' });
      await r.over(n);
      await check('only the target came in: nothing new, and the agent is not asked', async () => { const s = await r.draft.getByLabel('Summary').inputValue().catch(() => ''); return two(/review edilecek yeni kod yok/.test(s) && k.asked.length === asked, [s, k.asked.slice(asked).map((a) => a.user.slice(0, 200))]); });
    }),

    cell('pushed by force: the commit reviewed last is gone or not; an answered question is not asked again', ['review-changed-since', 'review-not-repeated', 'review-not-certain'], async (k, check) => {
      const title = 'Zorla itilen';
      const { r, n } = await drafted(k, { title, files: { 'src/zorla.js': blocks(2) }, steps: [finding('src/zorla.js', 2, 'major', '[zorla] b hiç sıfır olmuyor mu?')], end: 'İki oran.', looks: ['[zorla]', { 'b hiç': { verdict: 'unsure', question: 'b sıfır gelebilir mi?' } }] });
      await r.draft.getByRole('button', { name: 'Publish 1 comment' }).click();
      await r.pillIs('Reviewed');
      const q = await r.talk.locator('.rvd').first().getAttribute('data-discussion');
      k.host.reply(n, q, 'ayse', 'Hayır, servis garanti ediyor.');
      // the branch is made anew from the base
      const base = k.host.git(['rev-parse', 'origin/main']);
      k.host.git(['checkout', '-q', '-B', `is/${n}`, base]);
      writeFileSync(join(k.host.gl?.work ?? k.host.az.work, 'src/zorla.js'), `${blocks(2)}\n${blocks(1, 7)}`);
      k.host.git(['add', '-A']);
      k.host.git(['commit', '-qm', 'bastan yazildi']);
      k.host.git(['push', '-q', '--force', 'origin', `is/${n}`]);
      k.host.sync(n);
      await r.refreshList();
      await check('Changed since review', () => r.pillIs('Changed since review'));
      const told = [];
      const mark = k.asked.length;
      k.script = both(secondLook('[zorla]', { 'yine soruluyor': { verdict: 'unsure', question: 'b sıfır gelebilir mi?' } }), reviewer(title, [finding('src/zorla.js', 2, 'major', '[zorla] yine soruluyor: b sıfır olursa?'), (o) => (told.push(flat(o.last)), finding('src/zorla.js', 10, 'minor', '[zorla] yenisi burada.'))], 'Yeniden yazıldı.'));
      await r.review(n, { button: 'Review the changes' });
      await r.over(n);
      await check('the agent was told of the answer', () => { const b = k.asked.slice(mark).find((a) => a.all.includes(`Title: ${title}`))?.user ?? ''; return two(/answered: Hayır, servis garanti ediyor/.test(b), b.slice(-1500)); });
      await check('only the new one is a finding, the question is not asked once more', async () => { const t = flat(await r.draft.innerText()); return two((await r.places()).join() === 'src/zorla.js:10' && !/Not certain/.test(t), t); });
    }),

    cell('the queue: two reviews and their comments on the server by themselves, in their order; a failed one says why', ['review-queue-add', 'review-queue-run', 'review-home-row'], async (k, check) => {
      const r = R(k);
      const [a, b, c] = ['Kuyrukta bir', 'Kuyrukta iki', 'Kuyrukta boş'];
      const na = await r.open({ title: a, files: { 'src/kuyruk-a.js': blocks(1) } });
      const nb = await r.open({ title: b, files: { 'src/kuyruk-b.js': blocks(1) } });
      const nc = await r.open({ title: c, files: { 'src/kuyruk-c.js': blocks(1) } });
      const held = gate();
      const order = [];
      k.script = (o) => {
        for (const t of [a, b, c]) if (o.all.includes(`Title: ${t}`) && !/^You check/.test(o.user) && !order.includes(t)) order.push(t);
        return both((x) => (x.all.includes(`Title: ${c}`) ? say('') : undefined), reviewer(a, [{ ...finding('src/kuyruk-a.js', 2, 'major', 'Kuyruk A.'), after: held.p }], 'A bitti.'), reviewer(b, [finding('src/kuyruk-b.js', 2, 'minor', 'Kuyruk B.')], 'B bitti.'))(o);
      };
      const mark = k.asked.length;
      const from = tape.length;
      for (const [n, t] of [[na, a], [nb, b], [nc, c]]) {
        await r.show(n, t);
        await r.press('Add to queue');
        await k.toast(/In the queue/);
      }
      await k.go('#/queue');
      const rows = k.w.locator('.qlist .qrow');
      await k.until(async () => order.length, 'the first to begin', 60_000);
      await check('the first one runs, the others wait behind it', async () => { const t = (await rows.allInnerTexts()).map(flat); return two(t.length >= 3 && /Kuyrukta bir/.test(t[0]) && /Running/.test(t[0]) && /Kuyrukta iki/.test(t[1]) && /Kuyrukta boş/.test(t[2]), t); });
      await r.show(nb, b);
      await check('a queued one says its place, Review is off', async () => { const t = flat(await k.w.locator('aside.details').innerText()); return two(/Queued #2/.test(t) && await k.w.locator('aside.details').getByRole('button', { name: 'Review', exact: true }).isDisabled(), t); });
      held.open();
      await k.go('#/queue');
      const done = (t) => k.w.locator('.qlist[aria-label="Done"] .qrow', { hasText: t });
      await done(c).waitFor({ timeout: 150_000 });
      await check('done one after the other, in their order', () => two(order.join() === [a, b, c].join(), order));
      await check('the comments of both are on the server without a press', () => two([na, nb].every((n) => r.posts(n).filter((p) => p.kind === 'line').length === 1 && r.posts(n).filter((p) => p.kind === 'note').length === 1), [r.posts(na), r.posts(nb)]));
      await check('the one that said nothing is there as failed, with a reason, and nothing was sent', async () => { const t = flat(await done(c).innerText()); return two(!r.posts(nc).length && /fail|without|no answer|empty/i.test(t), t); });
      await check('the list of what is done says the comments', async () => { const t = flat(await done(b).innerText()); return two(/Reviewed – 1 comment/.test(t), t); });
      await check('the agent of the settings did them', () => { const x = agentsSince(from); return two(x.join() === k.agent, x); });
      void mark;
      await k.call('reviews.discard', { id: r.id(nc) }).catch(() => undefined);
    }),

    cell('Stop of a review of the queue: nothing is sent, the queue waits for Go on', ['review-queue-stop', 'review-queue-add'], async (k, check) => {
      const r = R(k);
      const title = 'Kuyrukta durdurulan';
      const n = await r.open({ title, files: { 'src/kuyruk-d.js': blocks(1) } });
      const held = gate();
      let round = 0;
      k.script = (o) => reviewer(title, [finding('src/kuyruk-d.js', 2, 'major', 'Kuyruk D.'), round ? undefined : { ...say('gelmez'), after: held.p }], 'D bitti.')(o);
      await r.show(n, title);
      await r.press('Add to queue');
      await r.found().first().waitFor({ timeout: 90_000 });
      const tree = r.tree(n);
      await k.go('#/queue');
      const row = k.w.locator('.qlist .qrow', { hasText: title }).first();
      await row.getByRole('button', { name: 'Stop' }).click();
      const goOn = k.w.getByRole('button', { name: 'Go on' });
      await goOn.waitFor({ timeout: 30_000 });
      await check('nothing was sent, no program is left', async () => { await k.until(() => !programsIn(tree).length, 'the program to go', 10_000).catch(() => undefined); return two(!r.posts(n).length && !programsIn(tree).length, [r.posts(n), programsIn(tree)]); });
      held.open();
      round = 1;
      await goOn.click();
      await k.w.locator('.qlist[aria-label="Done"] .qrow', { hasText: title }).waitFor({ timeout: 90_000 });
      await check('Go on: reviewed and sent, once', () => { const p = r.posts(n); return two(p.filter((x) => x.kind === 'line').length === 1 && p.filter((x) => x.kind === 'note').length === 1, p); });
    }),
    cell('Add to queue with another agent and a model picked beside it: they do it', ['review-queue-add', 'review-pick-agent', 'review-pick-model'], async (k, check) => {
      const r = R(k);
      const title = 'Kuyruğa seçimle';
      const other = AGENTS[(AGENTS.indexOf(k.agent) + 1) % 3];
      const n = await r.open({ title, files: { 'src/kuyruk-e.js': blocks(1) } });
      k.script = reviewer(title, [finding('src/kuyruk-e.js', 2, 'major', 'Kuyruk E.')], 'E bitti.');
      await r.show(n, title);
      await r.agentPick().selectOption(other);
      await r.modelPick().locator('option[value="beta"]').waitFor({ state: 'attached', timeout: 20_000 });
      await r.modelPick().selectOption('beta');
      const [mark, from] = [k.asked.length, tape.length];
      await r.press('Add to queue');
      await k.until(async () => r.posts(n).some((p) => p.kind === 'note'), 'the review of the queue', 90_000);
      await check('the agent picked did it', () => { const a = agentsSince(from); return two(a.join() === other, `${NAMES[other]} was picked, ${a.map((x) => NAMES[x]).join(', ')} did it`); });
      await check('on the model picked', () => { const m = [...new Set(k.asked.slice(mark).map((a) => a.model))]; return two(m.join() === 'beta', `beta was picked, ${m.join(', ')} did it`); });
    }),
  ];
}

// ---------- Fix with AI: the comments go to an agent ----------
const WEIGH = '# Review comments on the merge request';
const CHOSE = '# What I chose';
/** the agent of the sessions on the comments of one request: what it says of them, and what it does when it is told to */
const fixer = (title, { weigh, chosen = [], other }) => {
  let round = -1;
  return (o) => {
    if (!o.all.includes(title) || !o.all.includes(WEIGH)) return undefined;
    const at = (steps) => { const s = typeof steps === 'function' ? steps(o) : (Array.isArray(steps) ? steps : [steps])[o.step]; return typeof s === 'function' ? s(o) : typeof s === 'string' ? say(s) : s; };
    if (o.user.includes(CHOSE)) { if (o.step === 0) round++; return at(chosen[Math.min(round, chosen.length - 1)]) ?? say('Bitti.'); }
    if (o.user.includes(WEIGH)) return at(typeof weigh === 'function' ? weigh(o) : weigh) ?? say('Bakıldı.');
    return at(other?.(o)) ?? say('Tamam.');
  };
};
/** what the app pushed comes into the own clone of the GitLab stand-in too (it commits and syncs from there; the Azure one fetches by itself) */
const pulled = (k, n) => k.host.gl?.git(['fetch', '-q', 'origin', `+refs/heads/is/${n}:refs/heads/is/${n}`]);
/** the work on the comments of a request, by its words */
function F(k, n) {
  const r = R(k);
  const { w } = k;
  const list = w.locator('.fixlist');
  const row = (i) => list.locator('[data-fix]').nth(i - 1);
  const panel = w.locator('aside.details .gitp');
  const f = {
    ...r, list, row, panel,
    btn: () => w.locator('[data-fix-ai]'),
    work: async () => (await r.get(n)).fix?.work,
    sid: async () => (await f.work())?.session,
    begin: async () => { await f.btn().waitFor({ timeout: 30_000 }); const t = flat(await f.btn().innerText()); await f.btn().click(); await row(1).waitFor({ timeout: 60_000 }); return t; },
    idle: async (ms = 90_000) => { await k.until(async () => { const x = await f.work(); return x && !x.running; }, 'the agent to be done', ms); await w.waitForFunction(() => !document.querySelector('.fixlist .seg button[disabled]'), undefined, { timeout: 20_000 }); },
    on: async (i) => ({ do: await row(i).getByRole('button', { name: 'Do it', exact: true }).getAttribute('aria-pressed'), skip: await row(i).getByRole('button', { name: 'Skip', exact: true }).getAttribute('aria-pressed') }),
    choose: async (i, what) => { await row(i).getByRole('button', { name: what, exact: true }).click(); await k.until(async () => (await f.on(i))[what === 'Skip' ? 'skip' : 'do'] === 'true', `${what} on ${i}`, 10_000); },
    why: (i) => row(i).getByLabel(`Why comment ${i} is skipped`),
    go: async () => { const b = list.locator('[data-fix-do]'); const t = flat(await b.innerText()); await b.click(); return t; },
    push: () => panel.locator('[data-git-act="git.push"]'),
    stageAll: async () => { await panel.locator('.gfile').first().waitFor({ timeout: 20_000 }); await panel.getByRole('button', { name: 'Stage all' }).click(); },
    commit: async () => { await panel.locator('.btn.primary', { hasText: /^Commit \d+ file/ }).click({ timeout: 15_000 }); await w.waitForFunction(() => /^(Push and answer|Push)/.test(document.querySelector('[data-git-act="git.push"]')?.textContent.trim() ?? '') && !document.querySelector('[data-git-act="git.push"]').disabled, undefined, { timeout: 20_000 }); },
    /** Push: its window; `sure`: pressed there too */
    send: async (sure = true) => { await f.push().click(); const d = w.getByRole('alertdialog', { name: /^(Push and answer|Answer) – / }); await d.waitFor({ timeout: 20_000 }); const words = flat(await d.innerText()); if (sure) await d.getByRole('button', { name: /^(Push and answer|Answer)$/ }).click(); return { d, words }; },
    replies: () => [...k.host.replies(n).values()],
    ended: w.locator('[data-fix-ended]'),
    allow: async (what = 'Allow') => k.answer(what),
  };
  return f;
}
/** a request with comments of people: [path, line, words] or words for the whole */
async function commented(k, { title, files, comments, ...o }) {
  const r = R(k);
  const n = await r.open({ title, files, ...o });
  for (const c of comments) k.host.say(n, 'ayse', ...(typeof c === 'string' ? [c] : [c[2], { path: c[0], line: c[1] }]));
  await r.show(n, title);
  return { n, f: F(k, n) };
}
function fixing() {
  return [
    cell('Fix with AI, the whole way: weighed, chosen, done with a command allowed, committed, pushed and answered, the changes reviewed', ['fix-start', 'fix-weigh', 'fix-choose', 'fix-do', 'fix-command-asked', 'fix-conversation', 'fix-git-panel', 'fix-commit', 'fix-push-answer', 'fix-ended', 'fix-where-code', 'review-changed-since'], async (k, check) => {
      const title = 'Düzeltilen istek';
      const path = 'src/duzelt.js';
      const { r, n } = await drafted(k, { title, files: { [path]: blocks(2) }, steps: [finding(path, 2, 'major', 'Sıfıra bölme: kontrol yok.', '  return b ? a / b : 0;')], end: 'İki oran.' });
      await r.draft.getByRole('button', { name: 'Publish 1 comment' }).click();
      await r.pillIs('Reviewed');
      k.host.say(n, 'ayse', 'Fonksiyonun adı açık değil.', { path, line: 5 });
      k.host.say(n, 'ayse', 'Bir de test ekleyin.');
      k.host.say(n, 'ayse', 'Bu çözüldü.', { path, line: 1 });
      // (the last one is settled on the server; GitLab can settle only what stands on a line)
      const threads = k.host.gl ? k.host.gl.discussions.get(n).map((d) => d.id) : k.host.az.threads.get(n).map((t) => String(t.id));
      k.host.resolve(n, threads.at(-1));
      await k.go('#/review');
      await r.show(n, title);
      // the person's folder is on another branch, with work in it
      git(k.project, 'checkout', '-q', '-B', 'kendi-isim');
      writeFileSync(join(k.project, 'kendi.txt'), 'yarım\n');
      const before = folder(k.project);
      const f = F(k, n);
      const fixed = blocks(2).replace('  return a / b;', '  return b ? a / b : 0;');
      const said = [];
      k.script = both(fixer(title, {
        weigh: ['Yorumlara baktım.\n\nComment 1: do – b sıfırsa 0 dönsün.\nComment 2: do – ad daha açık olsun.\nComment 3: skip – projede test altyapısı yok.'],
        chosen: [[write(path, fixed), run('node test.js'), (o) => (said.push(flat(o.last)), undefined), undefined]],
        other: (o) => (/ne zaman/i.test(o.user) ? 'Şimdi bitti.' : undefined),
      }), reviewer(title, [], 'Sıfır kontrolü eklendi.'));
      const words = await f.begin();
      await check('what is handed over: Kurultay\'s own finding, both of the person – not the closing note, not the settled one', () => two(words === 'Fix with AI (3)', words));
      await f.idle();
      await check('it stays in Review', async () => two((await k.hash()).startsWith('#/review/'), await k.hash()));
      await check('each comment has the agent\'s word and its proposal', async () => { const x = [await f.on(1), await f.on(2), await f.on(3)].map((o) => (o.do === 'true' ? 'do' : o.skip === 'true' ? 'skip' : '-')); const t = flat(await f.list.innerText()); return two(x.join() === 'do,do,skip' && /Agent: b sıfırsa 0 dönsün/.test(t) && await f.why(3).inputValue() === 'projede test altyapısı yok.', [x, t]); });
      const dir = (await f.work()).dir;
      await check('weighing changed nothing', () => two(!git(dir, 'status', '--porcelain'), git(dir, 'status', '--porcelain')));
      await f.choose(2, 'Skip');
      await f.why(2).fill('ad başka yerde de kullanılıyor');
      await f.why(2).press('Enter');
      await k.until(async () => (await f.work()).rows[1].why === 'ad başka yerde de kullanılıyor', 'the reason is kept');
      await check('the button counts what is on Do it', async () => { const t = await f.go(); return two(t === 'Do what I chose (1)', t); });
      // the command is asked about here, under the comments; Home says whose turn it is
      await k.asks().waitFor({ timeout: 60_000 });
      await k.go('#/home');
      const work = k.w.locator('.side .wkind[data-work="fix"] .wk');
      await work.first().waitFor({ timeout: 15_000 });
      await check('Home has the work, and says that it is my turn', async () => { const t = flat(await work.first().innerText()); return two(t.includes(title) && /your turn/i.test(t), t); });
      await work.first().locator('a').click();
      const ask = await f.allow('Allow');
      await check('the question names the command', () => two(/node test\.js/.test(ask), ask));
      await f.idle();
      await check('the command ran once it was allowed', () => two(said.length === 1 && !/refused/.test(said[0]), said));
      await check('the one chosen is Done, the skipped ones are not', async () => { const t = await f.list.locator('[data-fix]').evaluateAll((l) => l.map((e) => !!e.querySelector('.pill.s-done'))); return two(t.join() === 'true,false,false', t); });
      await k.w.getByLabel('Message').fill('Ne zaman biter?');
      await k.w.getByRole('button', { name: 'Send' }).click();
      await k.w.getByText('Şimdi bitti.').waitFor({ timeout: 60_000 }).catch(() => undefined);
      await check('a question goes to the same conversation', () => { const a = k.asked.findLast((x) => /Ne zaman biter/.test(x.user)); return two(!!a && a.all.includes(WEIGH), a?.user ?? 'not asked'); });
      await f.idle();
      await check('the Git panel has the branch of the request and the changed file', async () => { await f.panel.locator('.gfile').first().waitFor({ timeout: 20_000 }); const t = flat(await f.panel.innerText()); return two(t.includes(`is/${n}`) && t.includes('duzelt.js') && /in a work tree/.test(t) && !/kendi\.txt/.test(t) && !/Create (merge|pull) request/.test(t), t); });
      await f.stageAll();
      await f.commit();
      const { words: shown } = await f.send();
      await check('before it is sent: what each comment gets', () => two(/1 commit goes to is\/\d+/.test(shown), shown));
      await f.ended.waitFor({ timeout: 60_000 });
      await check('pushed, answered, closed', async () => { const t = flat(await f.ended.innerText()); return two(/1 commit pushed to is\/\d+, 3 comments answered\. The work is closed\./.test(t), t); });
      const sha = git(k.host.bare, 'rev-parse', '--short=8', `is/${n}`);
      await check('the branch on the server has the fix', () => two(git(k.host.bare, 'show', `is/${n}:${path}`) === fixed.trim(), git(k.host.bare, 'show', `is/${n}:${path}`)));
      await check('each thread has its answer', () => { const x = f.replies(); return two(x.length === 3 && x[0].startsWith(`Yapıldı (${sha}): \`${path}\``) && x[1].startsWith('Değiştirilmedi: ad başka yerde de kullanılıyor') && x[2].startsWith('Değiştirilmedi: projede test altyapısı yok'), x); });
      await check('the person\'s folder is as it was, the work tree is gone', () => two(folder(k.project) === before && !existsSync(dir), [folder(k.project), existsSync(dir)]));
      pulled(k, n);
      k.host.sync(n);
      await f.ended.getByRole('button', { name: 'Review the changes' }).click();
      await k.until(async () => (await f.get(n)).review?.status !== 'published', 'the review to begin', 20_000);
      await f.over(n);
      await check('Review the changes looks at the new commit only', async () => { const t = flat(await f.draft.innerText()); return two(/the changes since the last review/.test(t) && /Sıfır kontrolü eklendi/.test(await f.draft.getByLabel('Summary').inputValue()), t); });
      git(k.project, 'checkout', '-q', '-f', 'main');
      rmSync(join(k.project, 'kendi.txt'), { force: true });
    }),

    cell('a comment with no answer, a skipped one changed all the same, one it could not do; pushed in two rounds', ['fix-weigh', 'fix-do', 'fix-skipped-but-changed', 'fix-push-part', 'fix-choose'], async (k, check) => {
      const title = 'Yarım kalan düzeltme';
      const path = 'src/yarim.js';
      const { n, f } = await commented(k, { title, files: { [path]: blocks(3) }, comments: [[path, 2, 'Burayı değiştirme, sadece açıkla.'], [path, 6, 'Burada kontrol lazım.'], [path, 10, 'Burada da.']] });
      const lines = blocks(3).split('\n');
      const now = (...at) => lines.map((l, i) => (at.includes(i + 1) ? '  return b ? a / b : 0;' : l)).join('\n');
      k.script = fixer(title, { weigh: ['**Comment 1:** skip – olduğu gibi doğru\n\nComment 2: do – kontrol eklenir.\n\nÜçüncüsüne sonra bakarım.'], chosen: [
        [write(path, now(2, 10)), 'Comment 2: not done – bu dosyaya dokunmam istenmedi.\nComment 3: done'], [write(path, now(2, 6, 10)), 'Comment 2: done'],
      ] });
      await f.begin();
      await f.idle();
      await check('the one it left out says so', async () => two(await f.row(3).locator('[data-silent]').count() === 1 && await f.on(3).then((x) => x.do !== 'true' && x.skip !== 'true'), flat(await f.row(3).innerText())));
      await f.choose(3, 'Do it');
      await f.choose(1, 'Do it');
      await f.choose(1, 'Skip');
      await f.why(1).fill('');
      await f.why(1).press('Tab');
      await k.until(async () => (await f.work()).rows[0].why === '', 'no reason');
      await f.go();
      await f.idle();
      await check('a skipped one whose line was changed is warned of', async () => { const t = flat(await f.row(1).innerText()); return two(await f.row(1).locator('[data-anyway]').count() === 1, t); });
      await check('the one it could not do is not Done, with its reason', async () => { const t = flat(await f.row(2).innerText()); return two(/bu dosyaya dokunmam istenmedi/.test(`${t} ${await f.why(2).inputValue().catch(() => '')}`) && !(await f.row(2).locator('.pill.s-done').count()), t); });
      await check('the third is Done', async () => two(await f.row(3).locator('.pill.s-done').count() === 1, flat(await f.row(3).innerText())));
      writeFileSync(join((await f.work()).dir, 'kalan.txt'), 'commit edilmedi\n');
      await f.panel.getByRole('button', { name: 'Refresh' }).first().click().catch(() => undefined);
      await f.panel.locator('.gfile[data-path="kalan.txt"]').waitFor({ timeout: 20_000 });
      await f.panel.getByLabel(`Stage ${path}`).check();
      await f.commit();
      await f.choose(2, 'Do it');
      const { words } = await f.send();
      await check('the window names what is not committed', () => two(/1 file not committed/.test(words), words));
      await k.until(async () => f.replies().length === 1, 'the answer', 20_000);
      await check('only what is done is answered, the work stays open', async () => { const w1 = await f.work(); return two(f.replies().length === 1 && /^Yapıldı/.test(f.replies()[0]) && w1?.rows.some((x) => x.n === 2), [f.replies(), w1?.rows]); });
      await f.go();
      await f.idle();
      await f.panel.locator(`.gfile[data-path="${path}"]`).waitFor({ timeout: 20_000 });
      await f.stageAll();
      await f.commit();
      await f.send();
      await f.ended.waitFor({ timeout: 60_000 });
      await check('the second push answers the rest, none twice; the one with no reason waits on', async () => { const d = await f.get(n); return two(f.replies().length === 2 && new Set(k.host.replies(n).keys()).size === 2 && d.fix.waiting.length === 1, [f.replies(), d.fix.waiting]); });
    }),

    cell('Stop while it weighs and while it works; new comments meanwhile; then only reasons: Answer', ['fix-stop-turn', 'fix-new-comments', 'fix-answer-only', 'fix-conversation'], async (k, check) => {
      const title = 'Durdurulan düzeltme';
      const path = 'src/durdur.js';
      const { n, f } = await commented(k, { title, files: { [path]: blocks(2) }, comments: [[path, 2, 'Kontrol ekleyin.']] });
      const held = gate();
      let step = 'weigh';
      k.script = fixer(title, {
        weigh: (o) => (step === 'weigh' ? [{ ...say('gelmez'), after: held.p }] : [/Yeni gelen yorum/.test(o.user) ? 'Comment 2: skip – gerek yok.' : 'Comment 1: do – eklenir.']),
        chosen: [(o) => (step === 'work' ? [write(path, blocks(2).replace('a / b;', 'b ? a / b : 0;')), { ...say('gelmez'), after: held.p }] : ['Comment 1: done'])[o.step]],
        other: () => 'Comment 1: do – eklenir.',
      });
      await f.begin();
      const act = k.w.getByRole('status', { name: 'What the agent does now' });
      await act.getByRole('button', { name: 'Stop' }).click({ timeout: 60_000 });
      await f.idle(30_000);
      await check('stopped while it weighed: the buttons are free, nothing is decided for me', async () => { const x = await f.on(1); return two(x.do !== 'true' && !(await f.row(1).locator('.pill.s-done').count()), x); });
      step = 'work';
      await k.w.getByLabel('Message').fill('Devam et');
      await k.w.getByRole('button', { name: 'Send' }).click();
      await k.w.getByText('eklenir').first().waitFor({ timeout: 60_000 });
      await f.idle();
      await check('a message goes on: it has its proposal', async () => { const x = await f.on(1); return two(x.do === 'true', x); });
      await f.go();
      await k.until(async () => { const d = (await f.work()).dir; return /b \? a/.test(k.fileOf(path, d) ?? ''); }, 'the file is written', 60_000);
      await act.getByRole('button', { name: 'Stop' }).click({ timeout: 20_000 });
      await f.idle(30_000);
      // (the Git panel reads the folder anew a moment after the turn)
      await f.panel.locator('.gfile', { hasText: 'durdur.js' }).waitFor({ timeout: 10_000 }).catch(() => undefined);
      await check('stopped while it worked: not Done, and what it changed is shown', async () => two(!(await f.row(1).locator('.pill.s-done').count()) && await f.panel.locator('.gfile', { hasText: 'durdur.js' }).count() === 1, flat(await k.w.locator('main').innerText())));
      held.open();
      step = 'rest';
      // somebody comments meanwhile
      k.host.say(n, 'mehmet', 'Yeni gelen yorum.');
      await k.go('#/review');
      await f.show(n, title);
      const more = f.list.locator('[data-fix-ai]');
      await more.waitFor({ timeout: 30_000 });
      await check('the new one waits beside the work', async () => two(flat(await more.innerText()) === 'Give it the new ones (1)', await more.innerText()));
      await more.click();
      await f.row(2).waitFor({ timeout: 30_000 });
      await f.idle();
      await check('the numbers go on, the old one keeps its place', async () => { const d = (await f.work()).rows.map((x) => `${x.n} ${x.do}`); return two(d[0] === '1 true' && d[1] === '2 false', d); });
      // nothing is kept of the change, both skipped with a reason
      await f.choose(1, 'Skip');
      await f.why(1).fill('sonra');
      await f.why(1).press('Enter');
      await k.until(async () => (await f.work()).rows[0].why === 'sonra', 'the reason');
      git((await f.work()).dir, 'checkout', '-q', '--', '.');
      await f.panel.getByRole('button', { name: 'Refresh' }).first().click().catch(() => undefined);
      await f.push().filter({ hasText: 'Answer (2)' }).waitFor({ timeout: 20_000 });
      const head = git(k.host.bare, 'rev-parse', `is/${n}`);
      const { words } = await f.send();
      await check('it says that nothing is pushed', () => two(/Nothing is pushed: only the answers go on/.test(words), words));
      await f.ended.waitFor({ timeout: 30_000 });
      await check('two reasons on the server, the branch as it was', () => two(f.replies().length === 2 && f.replies().every((x) => /^Değiştirilmedi: /.test(x)) && git(k.host.bare, 'rev-parse', `is/${n}`) === head, f.replies()));
    }),

    cell('the review beside the work runs with the agent picked, the work with the one of the settings', ['fix-start', 'fix-review-beside', 'review-pick-agent'], async (k, check) => {
      const title = 'İki agent bir istekte';
      const path = 'src/ikili.js';
      const other = AGENTS[(AGENTS.indexOf(k.agent) + 2) % 3];
      const { n, f } = await commented(k, { title, files: { [path]: blocks(2) }, comments: [[path, 2, 'Kontrol ekleyin.'], 'Bunu sonra konuşuruz.'] });
      k.script = both(fixer(title, { weigh: ['Comment 1: do – eklenir.\nComment 2: do – bakılır.'], chosen: [[write(path, blocks(2).replace('a / b;', 'b ? a / b : 0;')), 'Comment 1: done\nComment 2: not done – önce konuşulmalı']] }), reviewer(title, [finding(path, 2, 'nit', 'Yanında review.')], 'Yanındaki review bitti.'));
      await f.agentPick().selectOption(other);
      let from = tape.length;
      await f.begin();
      await f.idle();
      await check('the comments went to the agent of the settings, not to the one picked for the review', () => { const a = agentsSince(from); return two(a.join() === k.agent, a); });
      await f.go();
      await f.idle();
      const again = k.w.locator('aside.details').getByRole('button', { name: 'Review the changes' });
      await check('Review the changes is off until something is pushed', async () => two(await again.isDisabled(), 'on'));
      await f.stageAll();
      await f.commit();
      await f.choose(2, 'Do it');
      await f.send();
      await k.until(async () => f.replies().length === 1, 'the answer', 30_000);
      k.host.sync(n);
      await k.until(async () => !(await again.isDisabled()), 'Review the changes', 20_000);
      from = tape.length;
      await again.click();
      await f.progress.waitFor({ timeout: 20_000 });
      await check('its progress is above the comments, which stay', async () => two(await f.list.locator('[data-fix]').count() >= 1, flat(await f.list.innerText())));
      await f.over(n);
      await check('the agent picked did the review', () => { const a = agentsSince(from); return two(a.join() === other, a); });
      const rest = f.list.locator('details.fixrest');
      await rest.locator('summary').first().click();
      await check('its draft is in the fold, to publish there', async () => { const t = flat(await rest.innerText()); return two(/Yanında review\./.test(t) && /Publish 1 comment/.test(t), t); });
      await rest.getByRole('button', { name: 'Publish 1 comment' }).click();
      await k.until(async () => f.posts(n).some((p) => p.body.includes('Yanında review.')), 'the comment', 20_000);
      await check('published from there, the work is still open', async () => two(!!(await f.work()), 'the work is gone'));
      await stopFixing(k, f, true);
    }),

    cell('the folder is not open in Kurultay: downloaded; Stop while it is prepared; Stop fixing with work in it', ['fix-where-code', 'fix-cancel-start', 'fix-stop-fixing', 'fix-folder-buttons', 'review-first-clone'], async (k, check) => {
      const title = 'Açık olmayan proje';
      const path = 'src/uzak.js';
      await k.call('projects.remove', { path: k.project });
      try {
        const { n, f } = await commented(k, { title, files: { [path]: blocks(1) }, comments: [[path, 2, 'Kontrol ekleyin.']] });
        k.script = fixer(title, { weigh: ['Comment 1: do – eklenir.'] });
        const held = gate();
        k.host.hold = held.p;
        await f.btn().click();
        const start = k.w.locator('.fixstart');
        await start.waitFor({ timeout: 15_000 });
        await start.getByRole('button', { name: 'Stop', exact: true }).click();
        await start.waitFor({ state: 'detached', timeout: 20_000 }).catch(() => undefined);
        held.open();
        k.host.hold = undefined;
        await check('Stop before the agent has them: the comments wait as before, nothing is left', async () => { const d = await f.get(n); return two(!d.fix.work && d.fix.waiting.length === 1 && !d.fix.phase, d.fix); });
        await k.w.evaluate(() => { window.__fixphases = []; window.__ft = window.setInterval(() => { const t = document.querySelector('[data-fix-phase]')?.textContent; if (t && !window.__fixphases.includes(t)) window.__fixphases.push(t); }, 15); });
        await f.begin();
        await f.idle();
        const work = await f.work();
        await check('it works from the review\'s own copy, not from the folder', () => { const at = git(work.dir, 'rev-parse', '--git-common-dir'); return two(at.includes(join('reviews', 'repos')), at); });
        await f.choose(1, 'Do it');
        await k.w.getByRole('button', { name: 'Copy the path of the work' }).click();
        await check('the path copied is the work tree', async () => { await k.toast(/Copied/); const c = await k.app.evaluate(({ clipboard }) => clipboard.readText()); return two(c === work.dir, [c, work.dir]); });
        writeFileSync(join(work.dir, 'bende.txt'), 'yalniz burada\n');
        const stop = k.w.locator('[data-fix-stop]:not([disabled])');
        await stop.click();
        await k.w.getByRole('alertdialog', { name: 'Stop fixing?' }).getByRole('button', { name: 'Stop fixing' }).click();
        const sure = k.w.getByRole('alertdialog', { name: 'Delete what was not pushed?' });
        await sure.waitFor({ timeout: 20_000 });
        await check('it says what would be lost', async () => two(/1 file not committed/.test(await sure.innerText()), await sure.innerText()));
        await sure.getByRole('button', { name: 'Cancel' }).click();
        await check('Cancel: it is there', () => two(existsSync(join(work.dir, 'bende.txt')), 'gone'));
        await stopFixing(k, f, true);
        await check('Delete: the folder and its programs are gone, the comment waits, nothing was written', async () => { await k.until(() => !programsIn(work.dir).length && !existsSync(work.dir), 'them to go', 15_000).catch(() => undefined); return two(!existsSync(work.dir) && !programsIn(work.dir).length && !f.replies().length && (await f.get(n)).fix.waiting.length === 1, [existsSync(work.dir), programsIn(work.dir), f.replies()]); });
      } finally {
        k.host.hold = undefined;
        await k.call('projects.add', { path: k.project });
      }
    }),

    cell('others pushed meanwhile: other files are taken in, the same lines are not; an answer that fails; merged meanwhile', ['fix-push-trouble'], async (k, check) => {
      const title = 'Başkası da itti';
      const path = 'src/baskasi-itti.js';
      const { n, f } = await commented(k, { title, files: { [path]: blocks(2) }, comments: [[path, 2, 'Kontrol ekleyin.'], [path, 6, 'Buraya da.']] });
      k.script = fixer(title, { weigh: ['Comment 1: do – eklenir.\nComment 2: skip – gerek yok.'], chosen: [[write(path, blocks(2).replace('a / b;', 'b ? a / b : 0;')), 'Comment 1: done']] });
      await f.begin();
      await f.idle();
      await f.go();
      await f.idle();
      await f.stageAll();
      await f.commit();
      k.host.commit(`is/${n}`, { 'src/onun.js': 'export const onun = 1;\n' }, 'onun isi');
      k.host.sync(n);
      // the second answer fails the first time
      let times = 1;
      (k.host.gl ?? k.host.az).fail = (m, p) => (m === 'POST' && /(discussions\/[^/]+\/notes|threads\/\d+\/comments)$/.test(p) && times-- > 0 ? 500 : undefined);
      await f.send();
      const alert = f.panel.locator('[role=alert]');
      await alert.waitFor({ timeout: 30_000 });
      await check('pushed, one answer could not be written: said, and that it can be pressed again', async () => two(/1 answer could not be written/.test(await alert.innerText()), await alert.innerText()));
      await check('the work of the other one is kept, with mine', () => { const files = git(k.host.bare, 'ls-tree', '-r', '--name-only', `is/${n}`); return two(files.includes('src/onun.js') && /b \? a/.test(git(k.host.bare, 'show', `is/${n}:${path}`)), files); });
      await f.send();
      await f.ended.waitFor({ timeout: 30_000 });
      await check('pressed again: only the missing one is written', () => two(f.replies().length === 2 && k.host.replies(n).size === 2, f.replies()));
      (k.host.gl ?? k.host.az).fail = undefined;
      // the same lines, by somebody else
      k.host.say(n, 'ayse', 'Bir kez daha bakın.', { path, line: 6 });
      await k.go('#/review');
      await f.show(n, title);
      k.script = fixer(title, { weigh: ['Comment 1: do – olur.'], chosen: [[write(path, blocks(2).replaceAll('a / b;', 'b ? a / b : -1;')), 'Comment 1: done']] });
      await f.begin();
      await f.idle();
      await f.go();
      await f.idle();
      await f.stageAll();
      await f.commit();
      pulled(k, n);
      const theirs = k.host.commit(`is/${n}`, { [path]: blocks(2).replaceAll('a / b;', 'b ? a / b : 99;') }, 'ayni satir');
      k.host.sync(n);
      await f.send();
      await alert.waitFor({ timeout: 30_000 });
      await check('the same lines: nothing is sent, nothing is forced, and it says what to do', async () => { const t = await alert.innerText(); return two(/do not go together with yours/.test(t) && /Nothing was sent/.test(t) && git(k.host.bare, 'rev-parse', `is/${n}`) === theirs && f.replies().length === 2, [t, f.replies()]); });
      k.host.shut(n);
      await f.send().catch(() => undefined);
      await k.until(async () => /merged|closed|completed/.test(await alert.innerText().catch(() => '')), 'it', 20_000).catch(() => undefined);
      await check('merged meanwhile: said, nothing is sent', async () => { const t = await alert.innerText().catch(() => 'no error'); return two(/(merged|closed|completed) – nothing was sent/.test(t), t); });
      await stopFixing(k, f, true);
    }),
    cell('while it fixes: a command always allowed, a question with answers, one rejected, a picture in the chat', ['fix-command-asked', 'fix-conversation', 'fix-do'], async (k, check) => {
      const title = 'Sorular soran düzeltme';
      const path = 'src/sorar.js';
      const { f } = await commented(k, { title, files: { [path]: blocks(2) }, comments: [[path, 2, 'Kontrol ekleyin.']] });
      const heard = [];
      const hear = (r1) => (o) => { heard.push(flat(o.last)); return typeof r1 === 'string' ? say(r1) : r1; };
      k.script = fixer(title, { weigh: ['Comment 1: do – eklenir.'], chosen: [[
        run('touch izinli-1.txt'), hear(run('touch izinli-1.txt')), hear(call('ask_user_question', { questions: [{ question: 'Sıfırsa ne dönsün?', header: 'Soru', options: [{ label: 'Sıfır', description: 'Sıfır' }, { label: 'Hata', description: 'Hata' }] }] })),
        hear(write(path, blocks(2).replace('a / b;', 'b ? a / b : 0;'))), hear('Comment 1: done'),
      ]], other: (o) => (o.images.length ? 'RESIM-4718 kırmızı.' : /bir komut daha/.test(o.user) && !o.step ? run('touch reddedilen.txt') : 'Komut çalışmadı.') });
      await f.begin();
      await f.idle();
      const { dir } = await f.work();
      await f.go();
      const first = await k.answer('Always allow');
      await check('the command is asked about, by its name', () => two(/touch izinli-1\.txt/.test(first), first));
      await k.asks().filter({ hasText: 'Sıfırsa ne dönsün' }).waitFor({ timeout: 60_000 });
      await check('always allowed: it ran, the same command is not asked about again', () => two(existsSync(join(dir, 'izinli-1.txt')) && heard.length >= 2, [existsSync(join(dir, 'izinli-1.txt')), heard]));
      await k.asks().locator('.opt', { hasText: 'Sıfır' }).click();
      await f.idle();
      await check('the answer picked is what the agent hears', () => two(/Sıfır/.test(heard[2] ?? ''), heard));
      await check('and the comment is Done', async () => two(await f.row(1).locator('.pill.s-done').count() === 1, flat(await f.row(1).innerText())));
      await k.w.getByLabel('Message').fill('Şimdi bir komut daha çalıştır');
      await k.w.getByRole('button', { name: 'Send' }).click();
      const no = await k.answer('Reject');
      await f.idle();
      await check('rejected: asked by its name, and it did not run', () => two(/touch reddedilen\.txt/.test(no) && !existsSync(join(dir, 'reddedilen.txt')), no));
      // a picture in the chat
      writeFileSync(join(dirname(k.home), 'resim.png'), png());
      const composer = k.w.locator('.composer');
      const chooser = k.w.waitForEvent('filechooser');
      await composer.getByRole('button', { name: 'Add', exact: true }).click();
      await k.w.getByRole('menu', { name: 'Add' }).getByRole('menuitem', { name: /^File/ }).click();
      await (await chooser).setFiles([join(dirname(k.home), 'resim.png')]);
      await composer.locator('.attached .fchip').first().waitFor({ timeout: 15_000 });
      await k.w.getByLabel('Message').fill('Bu resimde ne var?');
      await k.w.getByRole('button', { name: 'Send' }).click();
      await k.w.getByText('RESIM-4718').waitFor({ timeout: 60_000 }).catch(() => undefined);
      await check('a picture in the chat reaches the agent', () => { const a = k.asked.findLast((x) => /Bu resimde ne var/.test(x.user)); return two(a?.images.length >= 1, a ? [a.images.length, a.user.slice(0, 300)] : 'not asked'); });
      await f.idle();
      await stopFixing(k, f, true);
    }),

    cell('a command is rejected and the agent stops there with nothing changed: the comment is not Done', ['fix-do', 'fix-command-asked'], async (k, check) => {
      const title = 'Reddedilince duran düzeltme';
      const path = 'src/reddet.js';
      const { n, f } = await commented(k, { title, files: { [path]: blocks(2) }, comments: [[path, 2, 'Kontrol ekleyin.'], [path, 6, 'Buraya da.']] });
      // (OpenCode and Qwen Code end their turn at a "no": Kurultay asks them for a word about it; Claude Code hears the no and says it itself)
      k.script = fixer(title, { weigh: ['Comment 1: do – eklenir.\nComment 2: skip – gerek yok.'], chosen: [[run('node uretec.js'), 'Komutu reddettiğiniz için hiçbir şey değiştiremedim; isterseniz elle çalıştırın.']], other: () => 'Komutu reddettiğiniz için hiçbir şey değiştiremedim; isterseniz elle çalıştırın.' });
      await f.begin();
      await f.idle();
      const { dir } = await f.work();
      await f.go();
      await k.answer('Reject');
      await f.idle();
      await check('nothing was changed, and the agent says so', async () => two(!git(dir, 'status', '--porcelain') && /hiçbir şey değiştiremedim/.test(await k.w.locator('main').innerText()), git(dir, 'status', '--porcelain')));
      await check('the comment is not Done: nobody did it', async () => two(!(await f.row(1).locator('.pill.s-done').count()), flat(await f.row(1).innerText())));
      // what the author of the comment is told when something else is committed then
      writeFileSync(join(dir, 'baska.txt'), 'başka bir iş\n');
      await f.panel.getByRole('button', { name: 'Refresh' }).first().click().catch(() => undefined);
      await f.panel.locator('.gfile[data-path="baska.txt"]').waitFor({ timeout: 20_000 });
      await f.stageAll();
      await f.commit();
      await f.send();
      await k.until(async () => !(await f.get(n)).fix?.work || f.replies().length > 1, 'the answers', 15_000).catch(() => undefined);
      await check('and nobody is told "Yapıldı" for it', () => two(!f.replies().some((x) => /^Yapıldı/.test(x)), f.replies()));
    }),

    cell('told to do two and says nothing of them: only what was changed may be called done; the new ones wait for its turn', ['fix-do', 'fix-new-comments', 'fix-push-answer'], async (k, check) => {
      const title = 'Sessiz düzeltme';
      const path = 'src/sessizce.js';
      const { n, f } = await commented(k, { title, files: { [path]: blocks(2) }, comments: [[path, 2, 'Kontrol ekleyin.']] });
      const held = gate();
      k.script = fixer(title, { weigh: ['Comment 1: do – eklenir.'], chosen: [[{ ...say('Tamam.'), after: held.p }]] });
      await f.begin();
      await f.idle();
      await f.go();
      k.host.say(n, 'mehmet', 'Bir şey daha.');
      await k.go('#/review');
      await f.show(n, title);
      const more = f.list.locator('[data-fix-ai]');
      await more.waitFor({ timeout: 30_000 });
      await check('Give it the new ones is off while the agent works', async () => two(await more.isDisabled(), `it can be pressed: "${flat(await more.innerText())}", while Do what I chose is ${await f.list.locator('[data-fix-do]').isDisabled() ? 'off' : 'on'}`));
      held.open();
      await f.idle();
      await check('nothing was changed and nothing said of it: it is not called Done', async () => two(!(await f.row(1).locator('.pill.s-done').count()), `${flat(await f.row(1).innerText())} – changed: ${git((await f.work()).dir, 'status', '--porcelain') || 'nothing'}`));
      await stopFixing(k, f, true);
    }),
  ];
}
/** Stop fixing, with both questions */
async function stopFixing(k, f, lose) {
  const { w } = k;
  await w.locator('[data-fix-stop]:not([disabled])').click({ timeout: 30_000 });
  await w.getByRole('alertdialog', { name: 'Stop fixing?' }).getByRole('button', { name: 'Stop fixing' }).click();
  const sure = w.getByRole('alertdialog', { name: 'Delete what was not pushed?' });
  if (lose && await sure.waitFor({ timeout: 4000 }).then(() => true, () => false)) await sure.getByRole('button', { name: 'Delete' }).click();
  await f.list.locator('[data-fix]').first().waitFor({ state: 'detached', timeout: 20_000 });
}
// ---------- what goes along, sizes, closing the app, the screens of the two servers ----------
/** a picture with a colour: 24 by 24 points */
function png() {
  const crc = (b) => { let c = ~0; for (const x of b) { c ^= x; for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0); } return ~c >>> 0; };
  const part = (type, data) => { const t = Buffer.concat([Buffer.from(type), data]); const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(t)); return Buffer.concat([len, t, sum]); };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(24, 0);
  head.writeUInt32BE(24, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.concat(Array.from({ length: 24 }, () => Buffer.concat([Buffer.from([0]), ...Array.from({ length: 24 }, () => Buffer.from([200, 30, 30]))])));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), part('IHDR', head), part('IDAT', deflateSync(rows)), part('IEND', Buffer.alloc(0))]);
}
function screens() {
  return [
    cell('a picture and a log in a note: the agent gets them, the server never does; a model that sees none says so', ['review-note-files', 'review-notes', 'review-draft'], async (k, check) => {
      const r = R(k);
      const title = 'Dosyalı not';
      const n = await r.open({ title, files: { 'src/dosya.js': blocks(1) } });
      const dir = dirname(k.home);
      writeFileSync(join(dir, 'ekran.png'), png());
      writeFileSync(join(dir, 'hata.log'), 'satir 1\nRangeError-4713: sepet toplami\n');
      k.script = reviewer(title, [finding('src/dosya.js', 2, 'major', 'Kayıttaki hata bundan.')], 'Kayda bakıldı.');
      await r.show(n, title);
      const box = k.w.locator('.rvnotes');
      const choose = async (...files) => { const c = k.w.waitForEvent('filechooser'); await box.getByRole('button', { name: 'Add a file' }).click(); await (await c).setFiles(files.map((f) => join(dir, f))); await box.locator('.attached .fchip').nth(files.length - 1).waitFor({ timeout: 15_000 }); await k.until(async () => !(await box.locator('.attached .fchip[aria-busy="true"]').count()), 'the files to be read', 15_000); };
      await choose('ekran.png', 'hata.log');
      await r.note('Ekranda ve kayıtta ne var, bak');
      const mark = k.asked.length;
      await r.review(n, { model: 'alfa' });
      await r.over(n);
      const a = k.asked.slice(mark).find((x) => x.all.includes(`Title: ${title}`));
      await check('the model got the picture and the words of the log', () => two(a?.images.length === 1 && /RangeError-4713/.test(a.all), [a?.images?.length, a?.user.slice(-700)]));
      await r.show(n, title);
      await r.modelPick().selectOption('kor');
      await choose('ekran.png');
      await check('a model that sees no pictures: said where the picture is attached', async () => { await k.until(async () => /kor does not see pictures/.test(await box.innerText()), 'the warning', 10_000).catch(() => undefined); const t = flat(await box.innerText()); return two(/kor does not see pictures/.test(t), t); });
      await box.locator('.attached .fchip').getByRole('button').last().click();
      await r.review(n, { button: 'Review again' });
      await r.over(n);
      await check('and on the draft', async () => { const t = flat(await r.draft.innerText()); return two(/without the picture|no picture|sees no|not see|without (it|them)|picture/i.test(t), t); });
      await r.draft.getByRole('button', { name: 'Publish 1 comment' }).click();
      await r.pillIs('Reviewed');
      await check('the server has nothing of the note or its files', () => { const p = JSON.stringify(r.posts(n)); return two(!/ekran\.png|hata\.log|RangeError|Ekranda/.test(p), p); });
      await box.locator('.rvpnote').getByRole('button', { name: /Delete note/ }).click();
      await box.locator('.rvpnote').waitFor({ state: 'detached' });
      await check('deleted with the note: nothing of them is on the disk', async () => { const at = join(k.home, 'attachments'); const left = () => (existsSync(at) ? readdirSync(at, { recursive: true }).map(String).filter((f) => /ekran|hata/.test(f)) : []); await k.until(() => !left().length, 'them to go', 8000).catch(() => undefined); return two(!left().length, left()); });
    }, { models: [{ id: 'alfa', images: true }, { id: 'kor', images: false }] }),

    cell('the rules by language and standard: C++17 with the repository\'s own, Java 7; one of mine in place of a built-in', ['review-skills'], async (k, check) => {
      const r = R(k);
      const [cpp, java] = ['C++ değişikliği', 'Java değişikliği'];
      const skill = (name, more, body) => `---\nname: ${name}\ndescription: ${name} kurallari\ntag: review\n${more}---\n# ${name}\n\n${body}\n`;
      const nc = await r.open({ title: cpp, files: { 'CMakeLists.txt': 'cmake_minimum_required(VERSION 3.10)\nproject(app CXX)\nset(CMAKE_CXX_STANDARD 17)\nadd_executable(app src/ana.cpp)\n', 'src/ana.cpp': '#include <memory>\nint oran(int a, int b) {\n  return a / b;\n}\nint main() { return oran(4, 2); }\n', '.kurultay/skills/ekip-kurali/SKILL.md': skill('ekip-kurali', 'languages: [cpp]\nstandard: ">=17"\n', 'EKIP-4714: her bolmede payda kontrol edilir.') } });
      const nj = await r.open({ title: java, files: { 'pom.xml': '<project><modelVersion>4.0.0</modelVersion><groupId>a</groupId><artifactId>a</artifactId><version>1</version><properties><maven.compiler.source>1.7</maven.compiler.source><maven.compiler.target>1.7</maven.compiler.target></properties></project>\n', 'src/main/java/Oran.java': 'public class Oran {\n  public int oran(int a, int b) {\n    return a / b;\n  }\n}\n' } });
      await k.call('skills.save', { target: 'global', name: 'review-java', body: skill('review-java', 'languages: [java]\n', 'BENIM-4715: Java kurallarim.'), enabled: true, always: false, keywords: [], tag: 'review' });
      try {
        let chose = '';
        k.other = (q, user) => (/Choose the review skills/.test(user) ? (chose = user, { content: '{"skills": ["review-general", "review-cpp-modern", "ekip-kurali"]}' }) : undefined);
        k.script = both(reviewer(cpp, [finding('src/ana.cpp', 3, 'major', 'Payda kontrol edilmeli.')], 'C++ tamam.'), reviewer(java, [finding('src/main/java/Oran.java', 3, 'major', 'Payda kontrol edilmeli.')], 'Java tamam.'));
        const mark = k.asked.length;
        await r.show(nc, cpp);
        await r.review(nc);
        await r.over(nc);
        const facts = async () => flat(await r.draft.locator('.rvfacts').innerText());
        await check('C++ 17, read from the build file', async () => { const t = await r.draft.locator('.rvfacts .chip').first().getAttribute('title'); return two(/^C\+\+ 17/.test(await facts()) && /CMakeLists/.test(t ?? ''), [await facts(), t]); });
        await check('more than three fit: a model chose, the old standard was not even offered', () => two(/review-cpp-modern/.test(chose) && /ekip-kurali/.test(chose) && !/review-cpp-legacy/.test(chose) && !/review-java/.test(chose), chose || 'nobody was asked'));
        await check('the chips name what was chosen', async () => { const f = await facts(); return two(/ekip-kurali/.test(f) && /review-cpp-modern/.test(f) && !/review-cpp(?!-)/.test(f), f); });
        await check('the repository\'s own rule is in what the agent was told', () => { const b = k.asked.slice(mark).find((a) => a.all.includes(`Title: ${cpp}`))?.all ?? ''; return two(/EKIP-4714/.test(b), b.slice(0, 600)); });
        await r.show(nj, java);
        await r.review(nj);
        await r.over(nj);
        await check('Java 7: the legacy rules, and mine in place of the built-in of that name', async () => { const b = k.asked.slice(mark).find((a) => a.all.includes(`Title: ${java}`))?.all ?? ''; const f = await facts(); return two(/Java (7|1\.7)/.test(f) && /review-java-legacy/.test(f) && !/review-java-modern/.test(f) && /BENIM-4715/.test(b), [f, b.slice(0, 300)]); });
      } finally {
        k.other = () => undefined;
        await k.call('skills.delete', { scope: 'global', name: 'review-java' }).catch(() => undefined);
        rmSync(join(k.home, 'skills', 'review-java'), { recursive: true, force: true });
      }
    }),

    cell('Turkish, then English: what the agent is told, the closing note, the answers of Fix with AI', ['review-language', 'fix-push-answer', 'fix-answer-only'], async (k, check) => {
      const r = R(k);
      const title = 'Dil denemesi';
      const n = await r.open({ title, files: { 'src/dil.js': blocks(1) } });
      k.script = both(fixer(title, { weigh: ['Comment 1: skip – no caller passes zero.'] }), reviewer(title, [finding('src/dil.js', 2, 'minor', 'May divide by zero.')], 'One function was added.'));
      const choose = async (v) => { await k.go('#/settings/git'); const s = k.w.getByLabel('Language of the comments', { exact: true }); await s.waitFor({ timeout: 15_000 }); await s.selectOption(v); await k.w.waitForTimeout(400); };
      const mark = k.asked.length;
      await r.show(n, title);
      await r.review(n);
      await r.over(n);
      await check('Turkish is what the agent is told', () => { const b = k.asked.slice(mark).find((a) => a.all.includes(`Title: ${title}`))?.user ?? ''; return two(/Write [^\n]* in Turkish\./.test(b) && !/Write [^\n]* in English\. Code/.test(b), b.match(/Write [^\n]* in [A-Z][^\n]*/g)); });
      try {
        await choose('English');
        const at = k.asked.length;
        await r.show(n, title);
        await r.review(n, { button: 'Review again' });
        await r.over(n);
        await check('English after the change', () => { const b = k.asked.slice(at).find((a) => a.all.includes(`Title: ${title}`))?.user ?? ''; return two(/Write [^\n]* in English\./.test(b) && !/in Turkish/.test(b), b.match(/Write [^\n]* in [A-Z][^\n]*/g)); });
        await r.draft.getByRole('button', { name: 'Publish 1 comment' }).click();
        await r.pillIs('Reviewed');
        await check('the closing note is in English', () => { const c = r.posts(n).find((p) => p.kind === 'note')?.body ?? ''; return two(/1 (line )?comment/.test(c) && /New methods|Rules:/.test(c) && !/yorum|Kurallar|Diller/.test(c), c); });
        const f = F(k, n);
        await f.begin();
        await f.idle();
        await f.push().filter({ hasText: 'Answer (1)' }).waitFor({ timeout: 20_000 });
        await f.send();
        await f.ended.waitFor({ timeout: 30_000 });
        await check('and the answer', () => two(/^Not changed: no caller passes zero\./.test(f.replies()[0] ?? ''), f.replies()));
      } finally {
        await choose('Turkish');
      }
    }),

    cell('a model whose window is too small: said for this agent, and nothing starts – neither a review nor a fix', ['review-window-line', 'fix-small-window'], async (k, check) => {
      const r = R(k);
      const title = 'Küçük pencere';
      const n = await r.open({ title, files: { 'src/kucuk.js': blocks(1) } });
      k.host.say(n, 'ayse', 'Kontrol ekleyin.', { path: 'src/kucuk.js', line: 2 });
      k.script = both(fixer(title, { weigh: ['Comment 1: do – eklenir.'] }), reviewer(title, [finding('src/kucuk.js', 2, 'minor', 'Küçük pencerede bulundu.')], 'Bitti.'));
      await r.show(n, title);
      const line = k.w.locator('aside.details [data-window]');
      const says = async (re) => { await k.until(async () => re.test(await line.innerText().catch(() => '')), 'the line', 8000).catch(() => undefined); return line.innerText().catch(() => 'no line'); };
      await r.modelPick().locator('option[value="mini"]').waitFor({ state: 'attached', timeout: 20_000 });
      await r.modelPick().selectOption('mini');
      // what each agent needs for a review (agents/window.ts): Qwen Code about 10K, the other two 8K
      for (const a of AGENTS) {
        await r.agentPick().selectOption(a);
        const t = flat(await says(a === 'qwen' ? /needs about/ : /just enough/));
        await check(`${NAMES[a]} with 8K: ${a === 'qwen' ? 'too small' : 'just enough'}`, () => two((a === 'qwen' ? /^mini's context window is 8K tokens, Qwen Code needs about 10K for a review: choose OpenCode/ : new RegExp(`^mini's context window is 8K tokens: just enough for ${NAMES[a]}`)).test(t), t));
      }
      await r.agentPick().selectOption('qwen');
      await says(/needs about/);
      await r.press('Review');
      await k.toast(/needs about 10K for a review/);
      await check('pressed all the same: it does not start, for that reason', async () => { const d = await r.get(n); return two(!d.running && !d.review, [d.running, d.review?.status]); });
      await r.modelPick().selectOption('alfa');
      await check('with the large model the line is gone', async () => { const t = (await k.until(async () => (await line.innerText().catch(() => '')) === '', 'no line', 8000).then(() => '', () => line.innerText())); return two(t === '', t); });
    }, { models: [{ id: 'alfa', images: true }, { id: 'mini', ctx: 8192 }] }),

    cell('the only model is too small for a fix: refused before anything is made', ['fix-small-window'], async (k, check) => {
      const title = 'Küçükle düzeltme';
      const { n, f } = await commented(k, { title, files: { 'src/mini.js': blocks(1) }, comments: [['src/mini.js', 2, 'Kontrol ekleyin.']] });
      const trees = git(k.project, 'worktree', 'list');
      await f.btn().click();
      const toast = k.w.locator('.toast', { hasText: new RegExp(`${k.name} needs about \\d+K for a session`) }).last();
      await check('the reason in words, for this agent', async () => { await toast.waitFor({ timeout: 20_000 }); return true; });
      await check('no work tree, no conversation, the comment waits', async () => { const d = await f.get(n); return two(!d.fix.work && d.fix.waiting.length === 1 && git(k.project, 'worktree', 'list') === trees, d.fix); });
    }, { models: [{ id: 'mini', ctx: 8192 }] }),

    cell('the app is closed while a review works: stopped with what it found, no program left; one of the queue goes on', ['review-app-closed', 'review-queue-run', 'review-list-filter'], async (k, check) => {
      let r = R(k);
      const [hand, queue] = ['Kapanırken elle', 'Kapanırken kuyrukta'];
      const nh = await r.open({ title: hand, files: { 'src/kapan-a.js': blocks(1) } });
      const nq = await r.open({ title: queue, files: { 'src/kapan-b.js': blocks(1) } });
      const held = gate();
      let round = 0;
      const wait = () => (round ? undefined : { ...say('gelmez'), after: held.p });
      k.script = (o) => both(reviewer(hand, [finding('src/kapan-a.js', 2, 'major', 'Elle bulundu.'), wait()], 'Bitti.'), reviewer(queue, [finding('src/kapan-b.js', 2, 'major', 'Kuyrukta bulundu.'), wait()], 'Kuyruk bitti.'))(o);
      await r.show(nh, hand);
      await r.review(nh);
      await r.found().first().waitFor({ timeout: 90_000 });
      await r.show(nq, queue);
      await r.press('Add to queue');
      await r.found().first().waitFor({ timeout: 90_000 });
      const at = [r.tree(nh), r.tree(nq)];
      await check('two agents are at work', () => two(at.every((d) => programsIn(d).length), at.map((d) => programsIn(d))));
      // closed by its ×, as a person does it
      const pids = at.flatMap((d) => programsIn(d));
      const end = k.app.waitForEvent('close', { timeout: 30_000 }).catch(() => undefined);
      await k.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close()).catch(() => undefined);
      await end;
      const alive = () => pids.filter((p) => { try { process.kill(p, 0); return true; } catch { return false; } });
      await check('no program of them is left', async () => { await k.until(() => !alive().length, 'them to end', 10_000).catch(() => undefined); return two(!alive().length, alive()); });
      await check('nothing was sent', () => two(!r.posts(nh).length && !r.posts(nq).length, [r.posts(nh), r.posts(nq)]));
      round = 1;
      held.open();
      await k.again().catch(async () => k.again());
      r = R(k);
      await r.show(nh, hand);
      await check('by hand: a draft of what it had found, and that the app was closed', async () => { await r.found().first().waitFor({ timeout: 20_000 }).catch(() => undefined); const t = flat(await r.draft.innerText().catch(() => 'no draft')); return two((await r.places()).join() === 'src/kapan-a.js:2' && /closed/i.test(t), t); });
      await k.go('#/queue');
      const goOn = k.w.getByRole('button', { name: 'Go on' });
      await k.w.locator('.qlist .qrow', { hasText: queue }).first().waitFor({ timeout: 20_000 });
      if (await goOn.isVisible().catch(() => false)) await goOn.click();
      await k.w.locator('.qlist[aria-label="Done"] .qrow', { hasText: queue }).waitFor({ timeout: 90_000 });
      await check('of the queue: begun again by itself, its comment there once', () => { const p = r.posts(nq); return two(p.filter((x) => x.kind === 'line').length === 1 && p.filter((x) => x.kind === 'note').length === 1, p); });
    }, true),

    cell('the app is closed in the middle of a fix: the choices are there, the same conversation goes on; its model stops answering', ['fix-restart', 'fix-do', 'fix-small-window'], async (k, check) => {
      const title = 'Kapanan düzeltme';
      const path = 'src/kapanan.js';
      const { n, f: f0 } = await commented(k, { title, files: { [path]: blocks(2) }, comments: [[path, 2, 'Kontrol ekleyin.'], [path, 6, 'Buraya da.']] });
      k.script = fixer(title, { weigh: ['Comment 1: do – eklenir.\nComment 2: skip – gerek yok.'], chosen: [[(o) => { if (o.model === 'alfa') setTimeout(() => k.down.add('alfa'), 0); return write(path, blocks(2).replace('a / b;', 'b ? a / b : 0;')); }, 'Comment 1: done']], other: () => 'ANAHTAR-4716 hatırladım.' });
      await f0.begin();
      await f0.idle();
      await f0.why(2).fill('benim sebebim');
      await f0.why(2).press('Enter');
      await k.until(async () => (await f0.work()).rows[1].why === 'benim sebebim', 'the reason');
      await k.again();
      const f = F(k, n);
      await f.show(n, title);
      await f.row(2).waitFor({ timeout: 30_000 });
      await check('the comments, the proposals and my reason are there', async () => two((await f.on(1)).do === 'true' && await f.why(2).inputValue() === 'benim sebebim', [await f.on(1), await f.why(2).inputValue()]));
      await k.w.getByLabel('Message').fill('Hatırlıyor musun?');
      await k.w.getByRole('button', { name: 'Send' }).click();
      await k.w.getByText('ANAHTAR-4716').waitFor({ timeout: 90_000 }).catch(() => undefined);
      await check('the agent goes on in the same conversation: it knows the comments and what it said', () => { const a = k.asked.findLast((x) => /Hatırlıyor musun/.test(x.user)); return two(!!a && a.all.includes(WEIGH) && /Kontrol ekleyin/.test(a.all) && /eklenir/.test(a.all), a?.all.slice(0, 1500) ?? 'not asked'); });
      await f.idle();
      await f.go();
      const bar = k.w.locator('.stuck');
      await bar.waitFor({ timeout: 100_000 });
      await bar.getByLabel('Another model').selectOption({ label: 'beta' });
      await bar.getByRole('button', { name: 'Go on with it' }).click();
      await f.idle();
      k.down.clear();
      await check('the model stopped answering: another one went on, and it is Done', async () => two(await f.row(1).locator('.pill.s-done').count() === 1 && k.asked.at(-1).model === 'beta', [flat(await f.row(1).innerText()), k.asked.at(-1).model]));
    }, true),

    cell('comments on the request of a Jira issue: the badge, the issue told to the agent, its key in the commit, the badge gone', ['fix-jira-request', 'review-list-row'], async (k, check) => {
      const key = 'APP-77';
      k.jira.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı, KURAL-4717.');
      k.script = (o) => (o.all.includes(WEIGH) ? fixer(key, { weigh: ['Comment 1: do – açıklama eklenir.'], chosen: [[write('src/math.js', '// math: toplar\nexport const add = (a, b) => a + b;\n'), 'Comment 1: done']] })(o)
        : o.user.includes(key) ? [write('src/math.js', '// math\nexport const add = (a, b) => a + b;\n'), run('node test.js')][o.step] ?? say('Toplama düzeltildi.') : undefined);
      await k.call('jira.list', { refresh: true });
      await k.call('jira.start', { key, mode: 'auto', where: 'local', project: k.project, place: 'tree' }).catch(async () => { await ui(k).runIssue(key, { where: 'local', place: 'tree', mode: 'auto' }); });
      const row = await k.issueIn(key, ['mr', 'failed', 'paused'], 120_000);
      await check('the issue has its request', () => two(row.state === 'mr', [row.state, row.detail]));
      const iid = Number(/(\d+)\/?$/.exec(row.mr)?.[1]);
      const azure = k.host.kind === 'azure';
      if (azure) k.host.az.say(iid, 'CORP\\ali', 'Dosyanın başına açıklama ekle.', { path: 'src/math.js', line: 2 });
      else k.world.reviewerSays(iid, 'Dosyanın başına açıklama ekle.', { path: 'src/math.js', line: 2 });
      await k.call('reviews.list', { refresh: true });
      await k.call('jira.list', { refresh: true });
      const id = azure ? `${k.host.az.repoId}!${iid}` : `7!${iid}`;
      await k.go('#/jira');
      const issue = k.w.locator('a', { hasText: key }).first();
      await check('the issue\'s row counts the comment that waits', async () => { const b = k.w.locator('[data-comments]').first(); await b.waitFor({ timeout: 20_000 }); return two(await b.getAttribute('data-comments') === '1', flat(await issue.innerText())); });
      await k.go(`#/review/${encodeURIComponent(id)}`);
      await k.w.locator('[data-fix-ai]').waitFor({ timeout: 30_000 });
      await check('the request says whose work it is', async () => { const t = flat(await k.w.locator(`[data-jira-of="${key}"]`).innerText()); return two(/1 comment not answered yet/.test(t), t); });
      const list = k.w.locator('.fixlist');
      await k.w.locator('[data-fix-ai]').click();
      await list.locator('[data-fix]').first().waitFor({ timeout: 60_000 });
      const work = async () => (await k.call('reviews.get', { id })).fix?.work;
      const idle = () => k.until(async () => { const x = await work(); return x && !x.running; }, 'the agent', 90_000);
      await idle();
      await check('the agent was told of the issue', () => { const a = k.asked.find((x) => x.user.includes(WEIGH)); return two(/KURAL-4717/.test(a?.user ?? '') && a.user.includes(key), a?.user.slice(0, 1500)); });
      await k.w.waitForFunction(() => document.querySelector('[data-fix-do]') && !document.querySelector('[data-fix-do]').disabled, undefined, { timeout: 20_000 });
      await list.locator('[data-fix-do]').click();
      await k.until(async () => (await work())?.rows[0].done, 'the work', 90_000);
      await idle();
      const panel = k.w.locator('aside.details .gitp');
      await panel.locator('.gfile').first().waitFor({ timeout: 20_000 });
      await check('the commit text has the key of the issue', async () => { const t = await panel.getByLabel('Commit text').inputValue(); return two(t.includes(key), t); });
      await panel.getByRole('button', { name: 'Stage all' }).click();
      await panel.locator('.btn.primary', { hasText: /^Commit \d+ file/ }).click();
      await panel.locator('[data-git-act="git.push"]:not([disabled])', { hasText: /^Push/ }).click({ timeout: 20_000 });
      const d = k.w.getByRole('alertdialog', { name: /^Push and answer – / });
      await d.getByRole('button', { name: 'Push and answer' }).click({ timeout: 20_000 });
      await k.w.locator('[data-fix-ended]').waitFor({ timeout: 30_000 });
      await check('answered: the badge is gone, the issue stays with its request', async () => { await k.call('jira.list', { refresh: true }); await k.go('#/jira'); await k.until(async () => !(await k.w.locator('[data-comments]').count()), 'the badge to go', 15_000).catch(() => undefined); const i = await k.issue(key); return two(!(await k.w.locator('[data-comments]').count()) && i.row.state === 'mr', [await k.w.locator('[data-comments]').count(), i.row.state]); });
      await check('the commit on the server names the issue', () => { const b = k.branches().find((x) => x !== 'main' && x.includes(key)) ?? k.branches().find((x) => x !== 'main'); const log = git(k.host.bare, 'log', '-1', '--format=%s', b); return two(log.includes(key), [b, log]); });
    }, { reviews: false }),

    cell('the list and a conversation: groups, filters, states, old and removed lines, a server that is silent or says no', ['review-open-source-tabs', 'review-list-groups', 'review-list-row', 'review-list-filter', 'review-list-refresh', 'review-list-states', 'review-start-page-counts', 'review-open-request', 'review-slow-server', 'review-conversation', 'review-conversation-links', 'review-conversation-others'], async (k, check) => {
      const r = R(k);
      const title = 'Konuşulan istek';
      const n = await r.open({ title, files: { 'src/fiyat.js': '// fiyat\nexport function fiyat(adet, birim, kdv) {\n  const ara = adet * birim;\n  return ara + ara * kdv;\n}\n' }, author: 'mehmet', reviewers: ['deniz'] });
      k.host.say(n, 'ayse', 'Bu satır neden gitti?', { path: 'src/fiyat.js', oldLine: 3 });
      k.host.say(n, 'ayse', 'Yuvarlama **lazım**.', { path: 'src/fiyat.js', line: 4 }, [['mehmet', 'Ekliyorum.']]);
      k.host.say(n, 'ayse', 'Genel olarak iyi.');
      const mine = await r.open({ title: 'Benim taslağım', files: { 'src/taslak.js': blocks(1) }, author: 'deniz', draft: true });
      await k.go('#/review');
      await r.refreshList();
      const count = (await k.call('reviews.list', {})).items.length;
      await check('the start page counts what the list has', async () => { await k.until(async () => !/…/.test((await k.w.locator('.chip[data-count]').allInnerTexts()).join()), 'the counts', 10_000).catch(() => undefined); const t = await k.w.locator('.chip[data-count]').allInnerTexts(); return two(t.reduce((x, y) => x + Number(/(\d+)$/.exec(y)?.[1]), 0) === count, [t, count]); });
      await check('a row: number, draft, its comments', async () => { const t = [flat(await r.row(title).innerText()), flat(await r.row('Benim taslağım').innerText())]; return two(new RegExp(`app!${n}`).test(t[0]) && /4 comments/.test(t[0]) && new RegExp(`app!${mine}.*draft`).test(t[1]), t); });
      const items = r.side.locator('a.item');
      const scope = r.side.getByLabel('Which merge requests');
      await scope.selectOption('mine');
      await check('Mine: what the person opened, by name with or without its domain', async () => { const t = (await items.allInnerTexts()).map(flat); return two(t.length === 1 && /Benim taslağım/.test(t[0]), t); });
      await scope.selectOption('forme');
      await check('For me to review', async () => { const t = (await items.allInnerTexts()).map(flat); return two(t.length === 1 && /Konuşulan istek/.test(t[0]), t); });
      await r.side.getByLabel('Filter merge requests').fill('yokboyle');
      await check('no match says so', async () => { const t = flat(await r.side.innerText()); return two(/0 of \d+/.test(t) && /matches the filter/.test(t), t); });
      await r.side.getByLabel('Filter merge requests').fill('mehmet konusulan'.replace('konusulan', 'Konuşulan'));
      await check('by the author and a word of the title', async () => two(await items.count() === 1, await items.count()));
      await r.side.getByLabel('Filter merge requests').fill('');
      await scope.selectOption('all');
      await r.show(n, title);
      await r.talk.locator('.rvd').nth(2).waitFor({ timeout: 20_000 });
      await check('a removed line, a line with an answer, the whole – each where it stands', async () => { const t = await r.talk.locator('.rvd .rvloc').allInnerTexts(); return two(t.join('|') === 'src/fiyat.js:3 (old)|src/fiyat.js:4|General', t); });
      await check('the code around them, the removed one from the old side', async () => { const h = await r.talk.locator('.rvd').evaluateAll((l) => l.map((e) => { const x = e.querySelector('.rvhunk .dl:last-child'); return x ? `${x.querySelector('.dm').textContent}${x.lastElementChild.textContent.trim()}` : ''; })); return two(/^-\s*return adet \* birim;/.test(h[0]) && /^\+\s*return ara \+ ara \* kdv;/.test(h[1]) && !h[2], h); });
      await check('the answer is under its comment, Markdown is shown as such', async () => { const d = r.talk.locator('.rvd').nth(1); return two(await d.locator('.rvnote.reply').count() === 1 && await d.locator('.rvbody b, .rvbody strong').first().innerText() === 'lazım', flat(await d.innerText())); });
      // a comment made before a push is of an earlier commit
      await r.push(n, { 'src/fiyat.js': '// fiyat\n// kdv ile\nexport function fiyat(adet, birim, kdv) {\n  const ara = adet * birim;\n  return ara + ara * kdv;\n}\n' });
      await k.go('#/review');
      await r.refreshList();
      await r.show(n, title);
      await check('after a push they are of an earlier commit', async () => { await r.talk.getByText('earlier commit').first().waitFor({ timeout: 15_000 }).catch(() => undefined); return two(await r.talk.getByText('earlier commit').count() >= 1, flat(await r.talk.innerText())); });
      await r.talk.locator('a.rvloc').first().click().catch(() => undefined);
      await check('the place is a link to the comment on the server', async () => { const a = await k.app.evaluate(() => globalThis.__kurultayOpened ?? []); return two(a.some((x) => new RegExp(r.azure ? `pullrequest/${n}` : `merge_requests/${n}`).test(x)), a); });
      if (r.azure) {
        for (const st of ['wontFix', 'byDesign', 'closed']) k.host.az.say(n, 'CORP\\ayse', `Durum ${st}`, undefined, [], st);
        await k.go('#/review');
        await r.show(n, title);
        await check('Won\'t fix, By design and Closed are settled: they do not wait for an answer', async () => { await r.talk.getByText('Durum closed').waitFor({ timeout: 15_000 }); const t = await r.talk.locator('.rvd').evaluateAll((l) => l.filter((e) => /Durum /.test(e.textContent)).map((e) => [!!e.querySelector('[data-waiting]'), /Resolved/.test(e.textContent)].join())); return two(t.length === 3 && t.every((x) => x === 'false,true'), t); });
      }
      // the server says no, then nothing at all
      try {
        k.host.fail({ all: 503 });
        await r.refreshList();
        await check('503: the reason, and the old list stays', async () => { await r.side.getByText(/503/).waitFor({ timeout: 20_000 }); return two(await items.count() === count, await items.count()); });
        k.host.fail(undefined);
        const held = gate();
        k.host.hold = held.p;
        await k.go('#/home');
        await k.go(`#/review/${encodeURIComponent(r.id(n))}`);
        await check('a silent server: what was known is there at once', async () => { await k.w.locator('.issuehead h1', { hasText: title }).waitFor({ timeout: 3000 }); return true; });
        held.open();
        k.host.hold = undefined;
      } finally {
        k.host.fail(undefined);
        k.host.hold = undefined;
      }
      k.host.shut(n);
      await k.go('#/review');
      await r.refreshList();
      await check('merged meanwhile: gone from the list after Refresh', async () => { await r.row(title).waitFor({ state: 'detached', timeout: 15_000 }); return true; });
      await r.side.getByRole('tab', { name: 'Local' }).click();
      await check('Local: the projects open here', async () => { await r.side.locator('[data-local]').first().waitFor({ timeout: 15_000 }); return two(/Review – local/.test(await k.w.locator('main h1').innerText()), await k.w.locator('main h1').innerText()); });
      await r.side.getByRole('tab', { name: 'Git' }).click();
      await items.first().waitFor({ timeout: 15_000 });
    }, true),

    cell('a request from a fork; a repository of the copy that is broken is made anew; the second review downloads nothing', ['review-fork', 'review-first-clone', 'fix-where-code'], async (k, check) => {
      const r = R(k);
      const title = 'Fork\'tan gelen';
      const n = await r.open({ title, files: { 'src/fork.js': blocks(1) } });
      k.script = reviewer(title, [finding('src/fork.js', 2, 'major', 'Forktaki bulgu.')], 'Fork bitti.');
      k.host.fork(n);
      await r.show(n, title);
      await r.watch();
      await r.review(n);
      await r.over(n);
      await check('reviewed like any other', async () => two((await r.places()).join() === 'src/fork.js:2', flat(await r.draft.innerText())));
      // its copy loses what it has
      const copy = r.clones()[0];
      rmSync(join(copy, '.git', 'objects'), { recursive: true, force: true });
      mkdirSync(join(copy, '.git', 'objects'));
      await r.review(n, { button: 'Review again' });
      await r.over(n);
      await check('a broken copy: made anew, the review goes through', async () => two((await r.places()).join() === 'src/fork.js:2' && !(await r.draft.locator('.rverr').count()), flat(await r.draft.innerText())));
      await r.watch();
      await r.review(n, { button: 'Review again' });
      await r.over(n);
      await check('the next one copies and downloads nothing', async () => { const s = await r.seen(); return two(!s.phases.some((p) => /copying|downloading/i.test(p)), s.phases); });
    }, true),

    cell('nothing starts while the models are tested; a request that changes nothing; a request merged meanwhile', ['review-model-test-lock', 'review-failed', 'review-start', 'review-open-request'], async (k, check) => {
      const r = R(k);
      const title = 'Test sürerken';
      const n = await r.open({ title, files: { 'src/kilit.js': blocks(1) } });
      k.script = reviewer(title, [finding('src/kilit.js', 2, 'minor', 'Testten sonra.')], 'Bitti.');
      const held = gate();
      await r.show(n, title);
      k.other = () => ({ content: 'ok', after: held.p });
      const test = k.call('test.models', { kind: 'quick' }).catch(() => undefined);
      const b = k.w.locator('aside.details').getByRole('button', { name: 'Review', exact: true });
      await check('Review is off and says why', async () => { await k.until(async () => b.isDisabled(), 'it to be off', 15_000).catch(() => undefined); return two(await b.isDisabled() && /models are being tested/.test(await b.getAttribute('title') ?? ''), [await b.isDisabled(), await b.getAttribute('title')]); });
      held.open();
      k.other = () => undefined;
      await test;
      await check('and on again after it', async () => { await k.until(async () => !(await b.isDisabled()), 'it to be on', 30_000); return true; });
      const empty = await r.open({ title: 'Boş istek', files: { 'src/kilit.js': blocks(1) }, branch: 'bos-istek' });
      k.host.commit('bos-istek', { 'src/kilit.js': null }, 'geri alindi');
      k.host.sync(empty);
      await r.show(empty, 'Boş istek');
      await r.review(empty);
      await r.over(empty);
      await check('a request that changes nothing: failed, in words', async () => { const t = flat(await r.draft.innerText()); return two(/The review failed/.test(t) && /changes nothing against its target branch/.test(t), t); });
      await r.show(n, title);
      k.host.shut(n);
      await r.press('Review');
      await k.until(async () => { const d = await r.get(n); return !d.running; }, 'it', 60_000);
      await check('merged meanwhile: it says so, or reviews it – never an empty screen', async () => { const t = flat(await k.w.locator('main').innerText()); return two(/Testten sonra|merged|closed|completed/i.test(t), t); });
    }),

    cell('Azure DevOps: pull request in every text of Review, never merge request or GitLab', ['review-azure-words', 'review-start-page-counts', 'review-list-states', 'review-right-bar'], async (k, check) => {
      const r = R(k);
      const title = 'Sözleri okunan';
      const wrong = r.azure ? /merge request|gitlab/i : /pull request|azure/i;
      /** every text a person reads or hears there: words, tooltips, accessible names, placeholders */
      const texts = async (sel) => k.w.evaluate(([s, re]) => {
        const out = new Set();
        const bad = new RegExp(re, 'i');
        for (const root of document.querySelectorAll(s)) {
          for (const e of [root, ...root.querySelectorAll('*')]) {
            for (const a of ['title', 'aria-label', 'placeholder']) { const t = e.getAttribute?.(a); if (t && bad.test(t)) out.add(`${a}: ${t.slice(0, 140)}`); }
            for (const c of e.childNodes) if (c.nodeType === 3 && bad.test(c.data)) out.add(c.data.trim().slice(0, 140));
          }
        }
        return [...out];
      }, [sel, wrong.source]);
      const clean = async (sel = '.side, main, .toast') => { const t = await texts(sel); return two(!t.length, t); };
      const n = await r.open({ title, files: { 'src/soz.js': blocks(1) } });
      await k.go('#/review');
      await r.row(title).waitFor();
      await check(`the start page and the list say ${r.word}`, () => clean());
      await r.show(n, title);
      await check('a request nobody has commented on', () => clean());
      k.script = reviewer(title, [finding('src/soz.js', 2, 'minor', 'Sıfıra bölme.')], 'Bir oran.');
      await r.review(n);
      await r.over(n);
      await check('its draft', () => clean());
      const ask = k.w.getByRole('alertdialog');
      await r.draft.getByRole('button', { name: 'Discard', exact: true }).click();
      await ask.waitFor();
      await check('the question of Discard', () => clean('[role="alertdialog"]'));
      await ask.getByRole('button', { name: 'Cancel' }).click();
      await r.draft.getByRole('button', { name: 'Publish 1 comment' }).click();
      await k.w.locator('.toast', { hasText: /The review is on the/ }).last().waitFor();
      await check('the toast of Publish', () => clean('.toast'));
      await r.pillIs('Reviewed');
      await check('its conversation', () => clean());
      await r.show(n, title);
      k.script = fixer(title, { weigh: ['Comment 1: skip – gerek yok.'] });
      const f = F(k, n);
      await f.begin();
      await f.idle();
      await check('Fix with AI and its Git panel', () => clean());
      await stopFixing(k, f, true);
      await k.go('#/queue');
      await check('Queue', async () => { await k.w.locator('main h1').waitFor(); return clean('main'); });
    }),
  ];
}

// ---------- what the other places do not ask: killed, old standards, a copy that is broken ----------
function depth() {
  return [
    cell('C99 and C++98: the rules for old standards; a rule switched off; the model that chooses says nonsense: all of them are used', ['review-skills'], async (k, check) => {
      const r = R(k);
      const [c, old, many] = ['C degisikligi', 'Eski C++ degisikligi', 'Secilemeyen kurallar'];
      const skill = (name, more, body) => `---\nname: ${name}\ndescription: ${name} kurallari\ntag: review\n${more}---\n# ${name}\n\n${body}\n`;
      const cmake = (lang, std) => `cmake_minimum_required(VERSION 3.10)\nproject(app ${lang === 'C' ? 'C' : 'CXX'})\nset(CMAKE_${lang}_STANDARD ${std})\n`;
      const nc = await r.open({ title: c, files: { 'CMakeLists.txt': cmake('C', 99), 'src/oran.c': '#include <stdio.h>\nint oran(int a, int b) {\n  return a / b;\n}\n' } });
      const no = await r.open({ title: old, files: { 'CMakeLists.txt': cmake('CXX', 98), 'src/eskioran.cpp': '#include <vector>\nint oran(int a, int b) {\n  return a / b;\n}\n' } });
      const nm = await r.open({ title: many, files: { 'CMakeLists.txt': cmake('CXX', 17), 'src/cok.cpp': '#include <memory>\nint oran(int a, int b) {\n  return a / b;\n}\n', '.kurultay/skills/ek-kural/SKILL.md': skill('ek-kural', 'languages: [cpp]\n', 'EK-4719: payda kontrol edilir.') } });
      k.script = both(...[[c, 'src/oran.c'], [old, 'src/eskioran.cpp'], [many, 'src/cok.cpp']].map(([t, f]) => reviewer(t, [finding(f, 3, 'major', 'Payda kontrol edilmeli.')], `${t}: tamam.`)));
      const facts = async (n, title) => { await r.show(n, title); await r.review(n); await r.over(n); return flat(await r.draft.locator('.rvfacts').innerText()); };
      try {
        const f1 = await facts(nc, c);
        await check('C 99 and its rules', () => two(/\bC ?99|\bC \(?99/.test(f1) && /review-c(?![\w-])/.test(f1) && !/review-cpp/.test(f1), f1));
        const f2 = await facts(no, old);
        await check('C++98: the rules for old C++, not those for the new one', () => two(/C\+\+ ?(98|03)/.test(f2) && /review-cpp-legacy/.test(f2) && !/review-cpp-modern/.test(f2), f2));
        // one of mine with a built-in's name, switched off: the built-in is off with it
        await k.call('skills.save', { target: 'global', name: 'review-c', body: skill('review-c', 'languages: [c]\n', 'KAPALI-4720'), enabled: false, always: false, keywords: [], tag: 'review' });
        const mark = k.asked.length;
        await r.show(nc, c);
        await r.review(nc, { button: 'Review again' });
        await r.over(nc);
        await check('switched off: neither mine nor the built-in of that name', async () => { const f = flat(await r.draft.locator('.rvfacts').innerText()); const all = k.asked.slice(mark).map((a) => a.all).join('\n'); return two(!/review-c(?![\w-])/.test(f) && !/KAPALI-4720/.test(all), f); });
        let chose = 0;
        k.other = (q, user) => (/Choose the review skills/.test(user) ? (chose++, { content: 'Bilmiyorum, hangisi olursa.' }) : undefined);
        const f3 = await facts(nm, many);
        await check('nonsense from the model that chooses: every rule that fits is used', () => two(chose >= 1 && ['review-general', 'review-cpp', 'review-cpp-modern', 'ek-kural'].every((x) => new RegExp(`${x}(?![\\w-])`).test(f3)), { chose, f3 }));
      } finally {
        k.other = () => undefined;
        await k.call('skills.delete', { scope: 'global', name: 'review-c' }).catch(() => undefined);
        rmSync(join(k.home, 'skills', 'review-c'), { recursive: true, force: true });
      }
    }),

    cell('the folder on the computer has not all of it: downloaded; a broken copy is made anew; a second review downloads nothing', ['review-first-clone', 'review-progress'], async (k, check) => {
      const r = R(k);
      // (a shallow clone: git knows nothing of what was before its first commit)
      git(k.project, 'config', 'kurultay.test', '1');
      writeFileSync(join(k.project, '.git', 'shallow'), `${git(k.project, 'rev-parse', 'HEAD')}\n`);
      const ask = async (title, path) => {
        const n = await r.open({ title, files: { [path]: blocks(1) } });
        k.script = reviewer(title, [finding(path, 2, 'major', 'b sıfır olabilir.')], 'Tamam.');
        await r.show(n, title);
        await r.watch();
        await r.review(n);
        await r.over(n);
        return { phases: (await r.seen()).phases, places: await r.places(), text: flat(await r.draft.innerText().catch(() => 'no draft')) };
      };
      const one = await ask('Sığ klasör', 'src/sig.js');
      await check('a shallow folder is not copied: the repository comes from the server', () => two(one.places.join() === 'src/sig.js:2' && r.clones().length === 1 && !existsSync(join(r.clones()[0], '.git', 'shallow')) && git(r.clones()[0], 'rev-list', '--count', 'refs/remotes/origin/main') !== '1', { ...one, clones: r.clones() }));
      const copy = r.clones()[0];
      const made = git(copy, 'log', '--format=%H', '-1', 'refs/remotes/origin/main');
      const second = await ask('İkinci istek', 'src/iki.js');
      await check('the second one: reviewed from the same copy, nothing is downloaded', () => two(second.places.join() === 'src/iki.js:2' && !second.phases.some((p) => /^(Downloading|Copying)/.test(p)), second));
      // its objects are gone (a disk that was full, an antivirus)
      const objects = join(copy, '.git', 'objects');
      for (const e of readdirSync(objects, { recursive: true, withFileTypes: true })) if (e.isFile() && !/^info$/.test(e.name)) rmSync(join(e.parentPath ?? e.path, e.name), { force: true });
      const third = await ask('Bozuk kopya', 'src/bozuk.js');
      await check('a broken copy: made anew by itself, the review is as any other', () => { let all = ''; try { all = git(copy, 'cat-file', '-t', made); } catch (e) { all = e.message; } return two(third.places.join() === 'src/bozuk.js:2' && all === 'commit', { ...third, all }); });
      await check('the folder of the person is as it was', () => two(git(k.project, 'status', '--porcelain') === '' && git(k.project, 'config', 'kurultay.test') === '1', git(k.project, 'status', '--porcelain')));
    }, true),

    cell('the app is killed while it reviews, then while it sends: what was found stays, nothing is there twice, no program is left', ['review-app-closed', 'review-draft-comes-back', 'review-publish'], async (k, check) => {
      let r = R(k);
      const title = 'Öldürülen uygulama';
      const n = await r.open({ title, files: { 'src/oldur.js': blocks(3) } });
      const held = gate();
      let round = 0;
      k.script = (o) => reviewer(title, [finding('src/oldur.js', 2, 'major', 'Birinci bulgu.'), round ? finding('src/oldur.js', 6, 'major', 'İkinci bulgu.') : { ...say('gelmez'), after: held.p }], 'İki oran.')(o);
      await r.show(n, title);
      await r.review(n);
      await r.found().first().waitFor({ timeout: 90_000 });
      const kill = async () => {
        const end = k.app.waitForEvent('close', { timeout: 30_000 }).catch(() => undefined);
        k.app.process().kill('SIGKILL');
        await end;
      };
      const dir = r.tree(n);
      const pids = programsIn(dir);
      await check('an agent is at work', () => two(pids.length > 0, pids));
      await kill();
      const alive = () => pids.filter((p) => { try { process.kill(p, 0); return true; } catch { return false; } });
      await check('no program of it outlives the app', async () => { await k.until(() => !alive().length, 'them to end', 15_000).catch(() => undefined); return two(!alive().length, alive()); });
      round = 1;
      held.open();
      await k.open();
      r = R(k);
      await r.show(n, title);
      await check('not "Reviewing" for ever; what it had found is a draft, and it says that the app was closed', async () => { await r.found().first().waitFor({ timeout: 20_000 }).catch(() => undefined); const t = flat(await r.draft.innerText().catch(() => 'no draft')); return two((await r.places()).join() === 'src/oldur.js:2' && /closed/i.test(t) && !(await r.progress.count()), [t, await r.pill()]); });
      await r.review(n, { button: 'Review again' });
      await r.over(n);
      await check('reviewed again at once, its folder is gone after it', async () => two((await r.places()).join() === 'src/oldur.js:2,src/oldur.js:6' && !r.trees().length, [await r.places(), r.trees()]));
      // killed with the first comment on its way: the server has it, the app never heard
      const wait = gate();
      k.host.hold = wait.p;
      await r.draft.getByRole('button', { name: 'Publish 2 comments' }).click();
      await r.progress.getByText('Sending the comments').waitFor({ timeout: 20_000 });
      await new Promise((ok) => setTimeout(ok, 500));
      await kill();
      k.host.hold = undefined;
      wait.open();
      await new Promise((ok) => setTimeout(ok, 500));
      const there = r.posts(n).length;
      await k.open();
      r = R(k);
      await r.show(n, title);
      const button = r.draft.getByRole('button', { name: /^Publish/ });
      await button.waitFor({ timeout: 30_000 });
      await check('it is a draft still, with everything in it', async () => two((await r.places()).length === 2, [await r.places(), flat(await r.draft.innerText()), { there }]));
      await button.click();
      await r.over(n);
      await r.pillIs('Reviewed');
      await check('sent again: each is there once', () => { const p = r.posts(n); const c = ['Birinci bulgu.', 'İkinci bulgu.', 'İki oran.'].map((x) => p.filter((y) => y.body.includes(x)).length); return two(c.join() === '1,1,1', { c, there, p }); });
    }, true),
  ];
}
