// The real window, the real agent AND real models: two GLM models on one Z.AI key (GitHub Actions only: the key is a secret
// there). Nothing is scripted, so a check says what must be true of any good answer: the tests of the project pass, the
// branch is on the server, a planted fault is found – and whatever the models do, the window must stay right.
// KURULTAY_GLM_MODELS=first,second · KURULTAY_GLM_HELPER · ZAI_API_KEY · ZAI_BASE_URL
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startFaultProxy } from '../../../scripts/fault-proxy.mjs';
import { askPerson, FILES, finding, git, NAMES, read, run, say, write } from './kit.mjs';
import { ui } from './ui.mjs';

const [ONE, TWO] = (process.env.KURULTAY_GLM_MODELS || 'glm-4.7,glm-4.5-air').split(',').map((x) => x.trim());
const HELPER = process.env.KURULTAY_GLM_HELPER || 'glm-5.3-flash';
const base = process.env.ZAI_BASE_URL || 'https://api.z.ai/api/paas/v4';
const key = process.env.ZAI_API_KEY ?? '';
// (the window and its agents get the key from the settings only)
delete process.env.ZAI_API_KEY;
const MIN = 60_000;
const files = {
  ...FILES,
  'src/sepet.js': "import { add } from './math.js';\n\n/** sepetin toplamı: [{ fiyat, adet }] */\nexport function toplam(urunler) {\n  let t = 0;\n  for (const u of urunler) t = add(t, u.fiyat * u.adet);\n  return t;\n}\n",
};
const llm = { baseUrl: base, apiKey: key, models: [ONE, TWO], helper: { baseUrl: base, apiKey: key, models: [HELPER] } };
// (no key: a scripted model that does everything right, to try the cells themselves)
const dry = !key;
// (GitLab: the stand-in with requests and comments makes no new request – the review cells have it on a computer of their own)
export const setup = { files, ...(dry ? { models: [{ id: ONE }, { id: TWO }] } : { llm }), settings: { agents: { permissions: 'auto' } } };
const SUB = "export const sub = (a, b) => a - b;\n";
function rehearse(k) {
  if (!dry) return;
  const good = '// math\nexport const add = (a, b) => a + b;\n';
  const test = (k2, more) => `import assert from 'node:assert';\nimport { add${more ? `, ${more}` : ''} } from './src/math.js';\nassert.strictEqual(add(2, 3), 5);\n${more === 'sub' ? 'assert.strictEqual(sub(5, 3), 2);\n' : ''}console.log('ok');\n`;
  k.script = (o) => {
    const u = o.user;
    const at = (...list) => (typeof list[o.step] === 'string' ? say(list[o.step]) : list[o.step]);
    if (/ortalama\d+\.js/.test(u) && /# Review comments on the merge request/.test(u)) return say('Comment 1: do – sınır yanlış.');
    if (/# What I chose/.test(u)) { const f = /src\/ortalama\d+\.js/.exec(o.all)[0]; return at(write(f, 'export function ortalama(urunler) {\n  if (!urunler.length) return 0;\n  let t = 0;\n  for (const u of urunler) t += u.fiyat;\n  return t / urunler.length;\n}\n'), 'Düzeltildi.'); }
    if (/Ortalama fiyat/.test(o.all)) { const f = /src\/ortalama\d+\.js/.exec(o.all)?.[0]; return at(read(f), finding(f, 4, 'major', 'Son adımda urunler[i] yok.'), 'Bakıldı.'); }
    if (/You review a change in a project/.test(u)) return at(finding('src/sepet.js', 6, 'major', 'Adetle çarpılmalı.'), 'Bakıldı.');
    if (/Bölme \d+/.test(o.all)) return say('Bakıldı.');
    if (/README eksik/.test(u)) return at(write('README.md', '# app\n\nTestler: node test.js\n'), 'Eklendi.');
    if (/APP-\d+|başarısız|toplama yapmıyor|açıklama ekle|devam et/.test(u)) return at(read('src/math.js'), read('src/sepet.js'), read('test.js'), write('src/math.js', good), run('node test.js'), 'math.js düzeltildi.');
    if (/sub\(a, b\)/.test(u)) return at(write('src/math.js', good + SUB), write('test.js', test(k, 'sub')), run('node test.js'), 'Hata src/math.js dosyasındaydı; sub eklendi.');
    if (/PARA/.test(u)) return at(askPerson('Para birimi?', ['TL', 'EUR']), write('src/para.js', `export const PARA = "${/EUR/.test(o.last) ? 'EUR' : 'TL'}";\n`), 'Yazıldı.');
    if (/yalnızca plan/.test(u)) return say('Plan:\n1. src/math.js içine mul ekle\n2. test.js içinde sına');
    if (/planı uygula/.test(u)) return at(write('src/math.js', `${good}export const mul = (a, b) => a * b;\n`), run('node test.js'), 'Bitti.');
    if (/Hiçbir dosyayı değiştirme/.test(u)) return at(read('src/sepet.js'), 'src/math.js içindeki add ile toplar.');
    const one = /src\/(bir|iki)\.js/.exec(u);
    if (one) return at(write(one[0], `export const ${one[1]} = 1;\n`), 'Yazıldı.');
    return undefined;
  };
}

const flat = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const steps = (t) => (t?.log?.stages ?? []).flatMap((s) => s.lines).map((l) => [l.what, ...(l.logs ?? [])].join(' '));
const passes = (dir) => { try { execFileSync(process.execPath, ['test.js'], { cwd: dir, encoding: 'utf8', stdio: 'pipe', timeout: 30_000 }); return true; } catch (e) { return `node test.js: ${flat(e.stderr || e.message).slice(0, 300)}`; } };
const clean = (k) => { git(k.project, 'checkout', '-q', '-f', 'main'); git(k.project, 'reset', '-q', '--hard', 'origin/main'); git(k.project, 'clean', '-qfdx'); };
const lastOf = (s) => s.turns.at(-1);
/** chosen in the composer, as a person does */
async function model(k, id) {
  await k.w.getByRole('button', { name: 'Model', exact: true }).click();
  await k.w.getByRole('dialog', { name: 'Choose the model' }).locator(`.pickrow[data-model="${id}"]`).click();
}
/** the turn to its end: whatever the agent asks is allowed, a question of its own gets its first answer */
async function toEnd(k, id, ms = 12 * MIN, pick) {
  const asked = [];
  for (const end = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 500))) {
    const s = await k.session(id);
    if (!s.running && !s.pending?.length) return { s: await k.ended(id, ms), asked };
    if (s.ask || s.question) {
      const box = k.asks();
      if (await box.isVisible().catch(() => false)) {
        const words = flat(await box.innerText());
        if (asked.at(-1) !== words) asked.push(words);
        if (!(await pick?.(box, words))) await box.getByRole('button').first().click({ timeout: 5000 }).catch(() => undefined);
      }
    }
    if (Date.now() > end) throw new Error(`the turn goes on for ${ms / MIN} minutes: ${await k.says()}`);
  }
}
/** what must be true of every turn, whatever the model said */
async function sound(k, check, s, want = {}) {
  const t = lastOf(s);
  await check('the turn ended well', () => (s.status !== 'failed' && !t.result?.error) || `${s.status}: ${t.result?.error}`);
  await check('it has an answer, shown in the window', async () => (!!t.answer?.trim() && flat(await k.w.locator('.turn').last().innerText()).length > 20) || 'no answer');
  await check('no tool call is left as text in the answer', () => !/<tool_call>|<\|tool|<function=|"tool_calls"/.test(t.answer) || t.answer.slice(0, 300));
  await check(`${NAMES[k.agent]} did it`, () => s.turns.some((x) => steps(x).some((w) => w.includes(NAMES[k.agent]))) || steps(t).slice(0, 4).join(' | ').slice(0, 400));
  if (want.model) await check(`on ${want.model}`, async () => flat(await k.w.locator('.turn').last().locator('.meta').innerText()).includes(want.model) || flat(await k.w.locator('.turn').last().locator('.meta').innerText()));
  await check('the steps that failed have a reason', () => { const bad = (t.log?.stages ?? []).flatMap((x) => x.lines).filter((l) => l.status === 'fail' && !(l.logs ?? []).join('').trim()); return !bad.length || bad.map((l) => l.what).join(' | ').slice(0, 400); });
}

const cell = (name, features, go, own) => ({ name, features, run: async (k, check) => { rehearse(k); await go(k, check); }, ...(own ? { own } : {}) });
let last = 300;
let issue = 500;

export function cells({ host }) {
  const all = [
    cell(`session: a failing test is repaired on ${ONE}, then more on ${TWO}, in one conversation`, ['glm.session', 'glm.switch'], async (k, check) => {
      clean(k);
      const id = await k.start('node test.js başarısız oluyor. Nedenini bul, düzelt ve testin geçtiğini göster.', { before: () => model(k, ONE) });
      const a = await toEnd(k, id);
      await sound(k, check, a.s, { model: ONE });
      await check('the test passes in the folder', () => passes(k.project));
      await check('the window says which file changed', async () => /math\.js/.test(JSON.stringify(lastOf(a.s).result?.files ?? [])) || JSON.stringify(lastOf(a.s).result));
      await model(k, TWO);
      await k.send('Şimdi src/math.js içine sub(a, b) ekle: a - b. test.js içinde de sub(5, 3) === 2 olduğunu sına ve testi çalıştır. Az önce hangi dosyada hata vardı, onu da söyle.');
      await k.until(async () => (await k.session(id)).turns.length === 2, 'the second turn');
      const b = await toEnd(k, id);
      await sound(k, check, b.s, { model: TWO });
      await check('sub is there and the tests pass', () => (/sub/.test(k.fileOf('src/math.js')) && /sub/.test(k.fileOf('test.js')) && passes(k.project)) || k.fileOf('src/math.js'));
      await check('the second model knows what the first one did', () => /math/.test(lastOf(b.s).answer) || lastOf(b.s).answer.slice(0, 400));
    }),
    cell('Git: the message written by the model, commit on a new branch, push, merge request', ['glm.commit-message', 'glm.git'], async (k, check) => {
      const u = ui(k);
      clean(k);
      const id = await k.start('src/math.js içindeki add toplama yapmıyor: düzelt.', { before: () => model(k, TWO) });
      const a = await toEnd(k, id);
      await sound(k, check, a.s, { model: TWO });
      await k.sideTab('Git');
      await u.stage();
      const words = await u.gpanel().locator('textarea').inputValue();
      await check('the message is a Conventional Commit, nothing around it', () => (/^(fix|feat|refactor|chore|test|docs)(\([^)]*\))?!?: \S/.test(words) && !/```|^\s*(here|işte)/i.test(words)) || words.slice(0, 300));
      const before = k.branches();
      const c = await u.commit('new');
      await check('Commit asks for the branch', () => (c.asked && !!c.name) || JSON.stringify(c));
      const p = await u.press('git.request');
      await check('the merge request is made', () => !p.error || p.error);
      await k.until(() => k.branches().length > before.length, 'the branch on the server', MIN).catch(() => undefined);
      const mine = k.branches().filter((b) => !before.includes(b));
      await check('the branch is on the server with the work', () => (mine.length === 1 && k.branchFiles(mine[0]).includes('src/math.js')) || mine.join(', '));
    }),
    cell('the agent asks with its question tool, the answer is used', ['glm.question'], async (k, check) => {
      clean(k);
      const id = await k.start('src/para.js dosyasını yazacaksın: `export const PARA = "...";`. Yazmadan ÖNCE soru sorma aracınla bana para birimini sor, seçenekler: TL ve EUR. Yanıtım gelince dosyayı yaz, başka bir şey yapma.', { before: () => model(k, ONE) });
      const a = await toEnd(k, id, 10 * MIN, async (box) => { const b = box.getByRole('button', { name: 'EUR' }); if (!(await b.count())) return false; await b.first().click(); await box.getByRole('button', { name: /^(Send|Answer|Submit)/ }).click({ timeout: 1500 }).catch(() => undefined); return true; });
      await sound(k, check, a.s, { model: ONE });
      await check('the question came into the window', () => a.asked.some((x) => /TL/.test(x) && /EUR/.test(x)) || a.asked.join(' || ') || 'nothing was asked');
      await check('the file has the answer', () => /EUR/.test(k.fileOf('src/para.js') ?? '') || k.fileOf('src/para.js') || 'no file');
    }),
    cell('Plan: nothing is written before the yes, then it is done', ['glm.plan'], async (k, check) => {
      clean(k);
      const id = await k.start('Önce yalnızca plan yap, hiçbir şeyi değiştirme: src/math.js içine mul(a, b) eklenecek, test.js içinde de sınanacak.', { before: () => model(k, ONE) });
      let held;
      const a = await toEnd(k, id, 12 * MIN, async (box, words) => { held ??= git(k.project, 'status', '--porcelain'); if (!/start the changes/i.test(words)) return false; await box.getByRole('button', { name: /^Start/ }).first().click(); return true; });
      held ??= git(k.project, 'status', '--porcelain');
      const planned = k.fileOf('src/math.js');
      await sound(k, check, a.s, { model: ONE });
      await check('nothing was written while it planned', () => !(held ?? '').trim() || held);
      if (!/mul/.test(planned)) {
        await k.send('Tamam, planı uygula ve testi çalıştır.');
        await k.until(async () => (await k.session(id)).turns.length === 2, 'the second turn');
        const b = await toEnd(k, id);
        await sound(k, check, b.s);
      }
      await check('the plan is done', () => /mul/.test(k.fileOf('src/math.js')) || k.fileOf('src/math.js'));
    }),
    cell('Stop in the middle, then "go on"', ['glm.stop'], async (k, check) => {
      clean(k);
      const id = await k.start('src/ klasöründeki her dosyayı oku, her fonksiyona bir satırlık açıklama ekle, sonra testi düzelt ve çalıştır.', { before: () => model(k, TWO) });
      await k.until(async () => steps(lastOf(await k.session(id))).length > 3, 'the first steps', 5 * MIN);
      const t0 = Date.now();
      await k.w.locator('.activity').getByRole('button', { name: 'Stop', exact: true }).click();
      await k.ended(id, MIN);
      await check('Stop ends it within ten seconds', () => Date.now() - t0 < 10_000 || `${Date.now() - t0} ms`);
      await k.send('Kaldığın yerden devam et ve bitir.');
      await k.until(async () => (await k.session(id)).turns.length === 2, 'the second turn');
      const b = await toEnd(k, id);
      await sound(k, check, b.s);
      await check('the test passes', () => passes(k.project));
    }),
    cell('Ask: a question about the code, no file changes', ['glm.ask'], async (k, check) => {
      clean(k);
      const id = await k.start('Hiçbir dosyayı değiştirme. src/sepet.js içindeki toplam ne yapıyor ve hangi dosyadaki fonksiyonu kullanıyor?', { before: () => model(k, ONE) });
      const a = await toEnd(k, id);
      await sound(k, check, a.s, { model: ONE });
      await check('it names the file', () => /math/.test(lastOf(a.s).answer) || lastOf(a.s).answer.slice(0, 300));
      await check('nothing changed', () => !git(k.project, 'status', '--porcelain') || git(k.project, 'status', '--porcelain'));
    }),
    ...[['auto', ONE, 'tree'], ['auto', TWO, 'clone'], ['manual', TWO, 'tree']].map(([mode, m, place]) => cell(`Jira ${mode} · ${place === 'tree' ? 'work tree' : 'git clone'} · ${m}`, [`glm.jira-${mode}`], async (k, check) => {
      const u = ui(k);
      clean(k);
      const id = `APP-${++issue}`;
      k.jira.add(id, 'Toplama yanlış sonuç veriyor', 'add(2, 3) 5 olmalı ama -1 dönüyor. src/math.js içinde düzelt, node test.js geçmeli.');
      await k.call('jira.list', { refresh: true });
      await k.go(`#/jira/${id}`);
      await k.w.locator('aside.details, main').getByLabel('Model for this issue').first().selectOption(m);
      await k.until(async () => (await k.issue(id)).model === m, 'the model is kept');
      const before = k.branches();
      await u.runIssue(id, place === 'tree' ? { where: 'local', place: 'tree', mode } : { where: 'git', mode });
      if (mode === 'auto') {
        const r = await k.issueIn(id, ['mr', 'done', 'failed', 'paused', 'nochange', 'yours'], 20 * MIN);
        await check('the issue ends at its request', () => r.state === 'mr' || `${r.state}: ${r.detail}`);
      } else {
        const sid = await k.until(async () => (await k.issue(id)).session, 'its conversation', 2 * MIN);
        const a = await toEnd(k, sid, 15 * MIN);
        await sound(k, check, a.s);
        await k.sideTab('Git');
        await u.stage();
        await u.commit('new');
        const p = await u.press('git.request');
        await check('the request is made', () => !p.error || p.error);
        await k.issueIn(id, ['mr'], MIN);
      }
      const mine = k.branches().filter((b) => !before.includes(b));
      await check('one branch on the server, with the repair', () => (mine.length === 1 && /a \+ b/.test(git(k.host.bare, 'show', `${mine[0]}:src/math.js`))) || mine.join(', ') || 'none');
      await check('the issue has the link', () => k.jira.comments.some((c) => c.key === id && /merge_requests|pullrequest/i.test(c.body)) || JSON.stringify(k.jira.comments.filter((c) => c.key === id)).slice(0, 300));
      await check('no thought of the model in the comments', () => !/<\/?think>|<tool_call>/.test(JSON.stringify(k.jira.comments)) || 'a thought');
      await check('the person\'s folder is as it was', () => !git(k.project, 'status', '--porcelain') || git(k.project, 'status', '--porcelain'));
    })),
    ...[ONE, TWO].map((m) => cell(`review on ${m}: a planted fault is found, published, repaired with Fix with AI`, ['glm.review', 'glm.fix'], async (k, check) => {
      clean(k);
      const n = ++last;
      const branch = `is/${n}`;
      const title = `Ortalama fiyat ${n}`;
      const code = `/** ürünlerin ortalama fiyatı; ürün yoksa 0 */\nexport function ortalama(urunler) {\n  let t = 0;\n  for (let i = 0; i <= urunler.length; i++) t += urunler[i].fiyat;\n  return t / urunler.length;\n}\n`;
      k.host.commit(branch, { [`src/ortalama${n}.js`]: code }, `feat: ortalama ${n}`);
      k.host.open({ iid: n, title, author: 'ayse', branch, description: 'Ürünlerin ortalama fiyatını döner; ürün yoksa 0.' });
      await k.call('reviews.list', { refresh: true });
      const id = k.host.id(n);
      await k.go(`#/review/${encodeURIComponent(id)}`);
      await k.w.locator('.issuehead h1', { hasText: title }).waitFor({ timeout: 30_000 });
      const pick = k.w.getByLabel('Model for this review', { exact: true });
      await pick.locator(`option[value="${m}"]`).waitFor({ state: 'attached', timeout: 20_000 });
      await pick.selectOption(m);
      await k.w.locator('aside.details').getByRole('button', { name: 'Review', exact: true }).click();
      await k.w.locator('[aria-label="Review progress"]').waitFor({ timeout: 30_000 });
      const d = await k.until(async () => { const x = await k.call('reviews.get', { id }); return x.running ? undefined : x; }, 'the end of the review', 20 * MIN);
      await check('the review ended well', () => !d.review?.error || d.review.error);
      const draft = k.w.locator('.rvsection[aria-label="Kurultay review"]');
      await draft.waitFor({ timeout: 30_000 });
      const places = await draft.locator('.rvf .rvloc').allInnerTexts();
      await check('the planted fault has a finding on its line (or beside it)', () => places.some((p) => p.includes(`ortalama${n}.js`) && Math.abs(Number(/:(\d+)/.exec(p)?.[1]) - 4) <= 1) || places.join(', ') || 'no finding');
      await check('no thought, no tool call in the findings', async () => { const t = await draft.innerText(); return !/<\/?think>|<tool_call>|```json/.test(t) || t.slice(0, 400); });
      if (!places.length) return;
      await draft.getByRole('button', { name: /^Publish \d+ comments?$/ }).click();
      const posts = await k.until(async () => { const p = k.host.posts().filter((x) => x.iid === n); return p.length >= places.length ? p : undefined; }, 'the comments on the server', MIN);
      await check('every finding is a comment on the server', () => posts.length >= places.length || `${posts.length} of ${places.length}`);
      await k.until(async () => { const x = await k.call('reviews.get', { id }); return !x.publishing; }, 'the end of publishing', MIN);
      const fix = k.w.locator('[data-fix-ai]');
      await k.call('reviews.list', { refresh: true });
      if (!(await fix.filter({ hasText: /\(\d+\)/ }).waitFor({ timeout: 30_000 }).then(() => true, () => false))) return void (await check('Fix with AI is offered', () => 'no button with a number'));
      await fix.click();
      const list = k.w.locator('.fixlist');
      await list.locator('[data-fix]').first().waitFor({ timeout: 2 * MIN });
      const idle = (ms) => k.until(async () => { const x = (await k.call('reviews.get', { id })).fix?.work; return x && !x.running ? x : undefined; }, 'the end of the agent\'s turn', ms);
      await idle(15 * MIN);
      for (const row of await list.locator('[data-fix]').all()) { const b = row.getByRole('button', { name: 'Do it', exact: true }); if ((await b.getAttribute('aria-pressed')) !== 'true') await b.click(); }
      await k.w.waitForFunction(() => { const b = document.querySelector('[data-fix-do]'); return b && !b.disabled; }, null, { timeout: 30_000 });
      await k.w.locator('[data-fix-do]').click();
      await new Promise((r) => setTimeout(r, 3000));
      await idle(15 * MIN);
      const gp = k.w.locator('aside.details .gitp');
      await gp.locator('.gfile').first().waitFor({ timeout: 30_000 });
      await gp.getByRole('button', { name: 'Stage all' }).click();
      const c0 = await gp.locator('.gcommit').count();
      await gp.locator('.btn.primary', { hasText: /^Commit \d+ files?$/ }).click();
      await k.w.waitForFunction((x) => document.querySelectorAll('aside.details .gitp .gcommit').length > x, c0, { timeout: 60_000 });
      await k.w.waitForFunction(() => !document.querySelector('[data-git-act="git.push"]')?.disabled, null, { timeout: 30_000 });
      await gp.locator('[data-git-act="git.push"]').click();
      const box = k.w.getByRole('alertdialog', { name: /^(Push and answer|Answer) – / });
      await box.waitFor({ timeout: 30_000 });
      await box.locator('footer .btn.primary').click();
      await box.waitFor({ state: 'detached', timeout: 2 * MIN });
      await k.w.locator('[data-fix-ended]').waitFor({ timeout: 2 * MIN }).catch(() => undefined);
      const now = git(k.host.bare, 'show', `refs/heads/${branch}:src/ortalama${n}.js`);
      await check('the repair is on the request\'s branch', () => !/i <= urunler\.length/.test(now) || now);
      await check('the repaired code is right', async () => { const f = join(k.home, `ortalama${n}.mjs`); writeFileSync(f, now); try { return execFileSync(process.execPath, ['--input-type=module', '-e', `import { ortalama } from ${JSON.stringify(new URL(`file://${f.replaceAll('\\', '/').replace(/^(?=[A-Za-z]:)/, '/')}`).href)}; console.log(ortalama([{ fiyat: 2 }, { fiyat: 4 }]), ortalama([]));`], { encoding: 'utf8' }).trim() === '3 0' || 'another result'; } catch (e) { return flat(e.stderr).slice(0, 300); } });
      await check('the comments have an answer', () => k.host.replies(n).size > 0 || 'no reply');
    }, { reviews: true })),
    cell('local review of what is not committed: the planted fault is found', ['glm.local-review'], async (k, check) => {
      clean(k);
      writeFileSync(join(k.project, 'src/sepet.js'), files['src/sepet.js'].replace('u.fiyat * u.adet', 'u.fiyat + u.adet'));
      await k.call('projects.add', { path: k.project });
      await k.go(`#/review/local/${encodeURIComponent(k.project)}`);
      await k.w.locator('section.card.lrscope').getByRole('button', { name: 'Review', exact: true }).click({ timeout: 30_000 });
      await k.w.locator('[aria-label="Review progress"]').waitFor({ timeout: 30_000 });
      await k.w.locator('[aria-label="Review progress"]').waitFor({ state: 'detached', timeout: 20 * MIN });
      const found = await k.w.locator('.rvf').allInnerTexts();
      await check('a finding at the changed line', () => found.some((f) => /sepet\.js:(6|7|5)/.test(f)) || found.join(' || ').slice(0, 500) || 'no finding');
      clean(k);
    }),
    cell('two sessions, a Jira issue and a review at once on one key', ['glm.together'], async (k, check) => {
      const u = ui(k);
      clean(k);
      const n = ++last;
      k.host.commit(`is/${n}`, { [`src/bol${n}.js`]: '/** a / b; b 0 ise hata fırlatır */\nexport const bol = (a, b) => a / b;\n' }, `feat: bol ${n}`);
      k.host.open({ iid: n, title: `Bölme ${n}`, author: 'ali', branch: `is/${n}`, description: 'b 0 ise hata fırlatmalı.' });
      await k.call('reviews.list', { refresh: true });
      const jira = `APP-${++issue}`;
      k.jira.add(jira, 'README eksik', 'README.md içine "Testler: node test.js" satırını ekle. Başka dosyaya dokunma.');
      await u.runIssue(jira, { where: 'git', mode: 'auto' });
      const a = await k.start('src/bir.js yaz: export const bir = 1; – başka bir şey yapma.', { before: () => model(k, ONE) });
      const b = await k.start('src/iki.js yaz: export const iki = 2; – başka bir şey yapma.', { before: () => model(k, TWO) });
      await k.go(`#/review/${encodeURIComponent(k.host.id(n))}`);
      await k.w.locator('aside.details').getByRole('button', { name: 'Review', exact: true }).click();
      const [x, y] = [await k.ended(a, 20 * MIN), await k.ended(b, 20 * MIN)];
      await check('both sessions did their file', () => (/bir/.test(k.fileOf('src/bir.js') ?? '') && /iki/.test(k.fileOf('src/iki.js') ?? '')) || `${lastOf(x).result?.error} ${lastOf(y).result?.error}`);
      const r = await k.issueIn(jira, ['mr', 'done', 'failed', 'paused', 'nochange', 'yours'], 20 * MIN);
      await check('the issue has its request', () => r.state === 'mr' || `${r.state}: ${r.detail}`);
      const d = await k.until(async () => { const v = await k.call('reviews.get', { id: k.host.id(n) }); return v.running ? undefined : v; }, 'the end of the review', 20 * MIN);
      await check('the review ended well', () => !d.review?.error || d.review.error);
      clean(k);
    }),
  ];
  // (the model that fails: the requests go through a proxy that answers 503, or nothing, for the first model)
  // (a scripted model has no proxy between)
  if (!dry) for (const mode of ['error', 'hang']) all.push(cell(`${ONE} ${mode === 'error' ? 'answers 503' : 'stops answering'} in the middle: the work goes on with ${TWO}`, ['glm.fallback'], async (k, check) => {
    clean(k);
    const id = await k.start('node test.js başarısız: nedenini bul, düzelt, testi çalıştır ve sonucu söyle.');
    const a = await toEnd(k, id, 20 * MIN, undefined);
    await sound(k, check, a.s);
    await check('the test passes', () => passes(k.project));
    await check('the window says what happened', () => steps(lastOf(a.s)).some((x) => x.includes(TWO)) || steps(lastOf(a.s)).filter((x) => /glm/i.test(x)).join(' | ').slice(0, 500) || 'nothing of models');
  }, async () => {
    if (dry) return {};
    const p = await startFaultProxy({ routes: Object.fromEntries([ONE, TWO, HELPER].map((m) => [m, { base, key }])), faulty: ONE, mode, after: 2 });
    return { llm: { baseUrl: p.url, apiKey: 'x', models: [ONE, TWO], helper: { baseUrl: p.url, apiKey: 'x', models: [HELPER] } } };
  }));
  return all.filter((c) => (host === 'azure' ? /jira|review|git$|together/.test(c.features.join()) : !c.features.includes('glm.together')));
}
