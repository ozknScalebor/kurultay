// Fix with AI on the comments of a merge request (GitLab) or pull request (Azure DevOps): the agent of the run weighs each
// comment in a work tree of the request's branch, the person says Do it or Skip, the agent does it; committed, pushed and
// answered in the Git panel. Each cell has a request of its own; the person's folder must never change.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { askPerson, call, gate, git, NAMES, read, run, say, write } from './kit.mjs';
import { ui } from './ui.mjs';

const KARGO = '// kargo: 500 TL üstü ücretsiz\nexport function kargo(tutar) {\n  return tutar > 500 ? 0 : 40;\n}\n\nexport function kargoAdi(tutar) {\n  return tutar > 500 ? "ücretsiz" : "ücretli";\n}\n';
const SINIR = KARGO.replace('export function kargo(', 'export const SINIR = 500;\nexport function kargo(').replace('return tutar > 500 ? 0', 'return tutar > SINIR ? 0');
const BASE = {
  'README.md': '# mağaza\n\nSepet ve kargo.\n',
  'src/sepet.js': 'export const toplam = (u) => u.reduce((t, x) => t + x.fiyat, 0);\n',
  'test.js': "console.log('ok');\n",
  'package.json': '{"name":"magaza","type":"module","scripts":{"test":"node test.js"}}\n',
};
export const setup = { files: BASE, reviews: true };

const WEIGH = /# Review comments on the merge request/;
const CHOSE = /# What I chose/;
const READS = /^\[Kurultay\] .*in this turn you only read/;
const TWO = 'Comment 1: do – adı olan bir sabit daha okunur; SINIR eklerim.\nComment 2: skip – bu depoda test çatısı yok.';

/** a request of the cell's own: its branch on the server, and what the reviewers said */
let iid = 200;
function request(k, { files = { 'src/kargo.js': KARGO }, comments = [['500 sayısını adı olan bir sabite al.', { path: 'src/kargo.js', line: 3 }], ['Bir birim testi de ekle.']], title, author = 'ali', description = 'Kargo ücreti.' } = {}) {
  const n = ++iid;
  const branch = `feat/kargo-${n}`;
  k.host.commit(branch, files, `feat: kargo ${n}`, 'main');
  k.host.open({ iid: n, title: title ?? `Kargo ücreti ${n}`, description, author, branch, target: 'main', reviewers: ['deniz'] });
  k.host.sync(n);
  for (const [text, at, replies] of comments) k.host.say(n, 'ayse', text, at, replies);
  return { iid: n, branch, id: k.host.id(n), hash: `#/review/${encodeURIComponent(k.host.id(n))}` };
}
/** the person's folder as it is: nothing of it may change */
const folder = (dir) => [git(dir, 'status', '--porcelain', '-b'), git(dir, 'rev-parse', 'HEAD'), git(dir, 'stash', 'list')].join('\n');
const list = (k) => k.w.locator('.fixlist');
const row = (k, n) => list(k).locator('[data-fix]').nth(n - 1);
const btn = (at, name) => at.getByRole('button', { name, exact: true });
const on = async (k, n, name) => (await btn(row(k, n), name).getAttribute('aria-pressed')) === 'true';
const why = (k, n) => row(k, n).getByLabel(`Why comment ${n} is skipped`);
const panel = (k) => k.w.locator('aside.details .gitp');
const pushBtn = (k) => panel(k).locator('[data-git-act="git.push"]');
const doBtn = (k) => k.w.locator('[data-fix-do]');
const work = async (k, id) => (await k.call('reviews.get', { id })).fix?.work;
const is = (got, want) => JSON.stringify(got) === JSON.stringify(want) || got;
const has = (text, ...res) => res.every((re) => re.test(text)) || String(text).replace(/\s+/g, ' ').slice(0, 700);
const flat = (t) => t.replace(/\s+/g, ' ').trim();
const toasts = async (k) => (await k.w.locator('.toast').allInnerTexts()).join(' | ') || 'no toast';
/** its comments in Review, the list of requests read anew */
async function openRequest(k, r, n) {
  await k.call('reviews.list', { refresh: true }).catch(() => undefined);
  await k.go(r.hash);
  const b = k.w.locator('[data-fix-ai]');
  await b.filter({ hasText: n === undefined ? /\(\d+\)/ : `(${n})` }).waitFor({ timeout: 30_000 });
  return b;
}
/** Fix with AI pressed, and the agent's turn over */
async function weigh(k, r, n = 2) {
  await (await openRequest(k, r, n)).click();
  await list(k).locator('[data-fix]').first().waitFor({ timeout: 60_000 });
  return idle(k, r.id);
}
const idle = async (k, id, ms = 90_000) => {
  const x = await k.until(async () => { const v = await work(k, id); return v && !v.running ? v : undefined; }, 'the end of the agent\'s turn', ms);
  await k.w.waitForFunction(() => !document.querySelector('.fixlist .seg button[disabled]'), null, { timeout: 15_000 }).catch(() => undefined);
  return x;
};
async function choose(k, id) {
  await k.w.waitForFunction(() => { const b = document.querySelector('[data-fix-do]'); return b && !b.disabled; }, null, { timeout: 20_000 });
  await doBtn(k).click();
  await k.until(async () => (await work(k, id))?.running, 'its work', 20_000).catch(() => undefined);
  return idle(k, id);
}
async function commit(k, paths, all = 1) {
  const gp = panel(k);
  await gp.locator('.gfile').nth(all - 1).waitFor({ timeout: 20_000 });
  const before = await gp.locator('.gcommit').count();
  if (!paths) await gp.getByRole('button', { name: 'Stage all' }).click();
  else for (const p of paths) await gp.getByLabel(`Stage ${p}`).check();
  const b = gp.locator('.btn.primary', { hasText: /^Commit \d+ files?$/ });
  await b.click();
  const asked = await k.w.getByRole('alertdialog').waitFor({ timeout: 800 }).then(() => true, () => false);
  await k.w.waitForFunction((n) => document.querySelectorAll('aside.details .gitp .gcommit').length > n, before, { timeout: 20_000 });
  return asked;
}
/** Push and answer (or Answer) pressed: the window with the answers */
async function answers(k, r, text = /^(Push and answer|Answer) \(\d+\)$/) {
  await pushBtn(k).filter({ hasText: text }).waitFor({ timeout: 30_000 });
  await k.w.waitForFunction(() => !document.querySelector('[data-git-act="git.push"]')?.disabled, null, { timeout: 30_000 });
  await pushBtn(k).click();
  const box = k.w.getByRole('alertdialog', { name: new RegExp(`^(Push and answer|Answer) – !${r.iid}$`) });
  await box.waitFor({ timeout: 15_000 });
  return box;
}
const send = (box) => box.locator('footer .btn.primary').click();
const ended = (k) => k.w.locator('[data-fix-ended] .txt').innerText({ timeout: 40_000 });
/** programs that work in a folder */
const programs = (dir) => readdirSync('/proc').filter((d) => /^\d+$/.test(d)).filter((d) => { try { return readlinkSync(`/proc/${d}/cwd`) === dir && /opencode|qwen|claude/i.test(readFileSync(`/proc/${d}/cmdline`, 'utf8').replace(/\S*rm-guard\S*/g, '')); } catch { return false; } });
const replies = (k, r) => [...k.host.replies(r.iid).values()];
const tip = (k, r) => git(k.host.bare, 'rev-parse', `refs/heads/${r.branch}`);

/** what the bridge saw (k.trace is the first computer's only) */
const heard = [];
function tap() {
  const b = globalThis.__bridge;
  if (b && !b.fixTap) { const was = b.log.push; b.log.push = (m) => { heard.push(m); was(m); }; b.fixTap = true; }
  return heard.length;
}

export function cells({ agent, host }) {
  const OTHER = { opencode: 'qwen', qwen: 'claude', claude: 'opencode' }[agent];
  const MR = host === 'azure' ? 'pull request' : 'merge request';
  const MARK = host === 'azure' ? /pullrequest\// : /merge_requests\//;
  void MARK;
  return [
    {
      name: 'Do it and Skip: weighed without a change, done in a work tree, committed, pushed and answered – the person\'s folder is never touched',
      features: ['fix-start', 'fix-weigh', 'fix-choose', 'fix-do', 'fix-commit', 'fix-push-answer', 'fix-ended', 'fix-where-code', 'fix-git-panel', 'fix-answers-window'],
      run: async (k, check) => {
        const { w } = k;
        // the folder: another branch, with work that is not committed
        git(k.project, 'checkout', '-q', '-B', 'benim-dalim');
        writeFileSync(join(k.project, 'src/sepet.js'), '// benim\n');
        writeFileSync(join(k.project, 'not.txt'), 'benim\n');
        const before = folder(k.project);
        const r = request(k);
        // (Qwen Code ends its turn at what it may not do: Kurultay tells it to go on without it)
        k.script = ({ user, step }) => (READS.test(user) ? say(TWO) : WEIGH.test(user) ? [read('src/kargo.js'), write('src/kargo.js', SINIR)][step] ?? say(TWO) : CHOSE.test(user) ? [write('src/kargo.js', SINIR)][step] ?? say('SINIR eklendi.\n\nComment 1: done') : undefined);
        const mark = k.asked.length;
        const b = await openRequest(k, r, 2);
        await check('both comments wait', async () => (await w.locator('[data-discussion] [data-waiting]').count()) === 2 || w.locator('[data-discussion] [data-waiting]').count());
        await b.click();
        await check('it says that the agent weighs first and changes nothing', () => k.toast(/^2 comments with the agent: it weighs them first and changes nothing\.$/).then(() => true));
        const v = await idle(k, r.id);
        await check('the screen stays in Review', async () => (await k.hash()) === r.hash || k.hash());
        await check('the agent was given each comment with its code', () => has(k.asked.slice(mark).find((a) => WEIGH.test(a.user))?.user ?? '', /## Comment 1 on src\/kargo\.js line 3/, /» *3 \|   return tutar > 500 \? 0 : 40;/, /## Comment 2 on the merge request/));
        await check('the edit it tried while weighing was refused: no file changed, nobody asked', async () => (git(v.dir, 'status', '--porcelain') === '' && (await k.asks().count()) === 0) || git(v.dir, 'diff'));
        await check('its proposals are chosen, the reason is in the box', async () => is([await on(k, 1, 'Do it'), await on(k, 2, 'Skip'), await why(k, 2).inputValue()], [true, true, 'bu depoda test çatısı yok.']));
        await row(k, 1).getByRole('button', { name: 'src/kargo.js:3' }).click();
        await check('the lines of the comment open under it', async () => has(await row(k, 1).locator('.dl.at').innerText(), /tutar > 500 \? 0/));
        await check('the panel: the request\'s branch in a work tree, no Create, Push off until there is a commit', async () => {
          const t = flat(await panel(k).innerText());
          return (t.includes(r.branch) && /in a work tree, your folder stays as it is/.test(t) && (await pushBtn(k).isDisabled()) && (await w.getByRole('button', { name: /^Create (merge|pull) request$/ }).count()) === 0) || t.slice(0, 500);
        });
        // the person's own reason
        await why(k, 2).fill('testler ayrı depoda');
        await why(k, 2).press('Enter');
        await k.until(async () => (await work(k, r.id)).rows[1].why === 'testler ayrı depoda', 'the reason is kept', 10_000);
        await check('the button counts what is on Do it', async () => (await doBtn(k).innerText()).trim() === 'Do what I chose (1)' || doBtn(k).innerText());
        await choose(k, r.id);
        await check('the agent was told what was chosen and what to leave, with the reason', () => has(k.asked.findLast((a) => CHOSE.test(a.user))?.user ?? '', /only these:\n- Comment 1 \(src\/kargo\.js:3\)/, /Leave these as they are:\n- Comment 2 .*my reason: testler ayrı depoda/));
        await check('done, and the other one is the person\'s still', async () => is([await row(k, 1).getByText('Done', { exact: true }).count(), await on(k, 2, 'Skip'), await why(k, 2).inputValue()], [1, true, 'testler ayrı depoda']));
        await check('changed in the work tree only', () => (readFileSync(join(v.dir, 'src/kargo.js'), 'utf8') === SINIR && folder(k.project) === before) || folder(k.project));
        await check('the commit text is ready', async () => has(await panel(k).getByLabel('Commit text').inputValue(), new RegExp(`review comments of !${r.iid}`)));
        await check('Commit asks nothing', async () => !(await commit(k)) || 'it asked');
        await check('nothing is on the server yet', () => tip(k, r) === git(v.dir, 'rev-parse', 'HEAD~1') && replies(k, r).length === 0);
        const box = await answers(k, r);
        await check('the answers are shown first', async () => is([/1 commit goes to/.test(await box.innerText()), await box.getByLabel('Comment 1 done').isChecked(), await box.getByLabel('Comment 2 done').isChecked(), await box.getByLabel('Why comment 2 was not done').inputValue()], [true, true, false, 'testler ayrı depoda']));
        await btn(box, 'Cancel').click();
        await check('cancelled: nothing sent', () => replies(k, r).length === 0);
        await send(await answers(k, r));
        await check('the work closes and says what it did', async () => has(await ended(k), new RegExp(`^1 commit pushed to ${r.branch}, 2 comments answered\\. The work is closed\\.$`)));
        const sha = git(k.host.bare, 'rev-parse', '--short=8', r.branch);
        await check('each comment has its answer on the server', () => is(replies(k, r).map(flat).sort(), [`Değiştirilmedi: testler ayrı depoda — Kurultay`, `Yapıldı (${sha}): \`src/kargo.js\`. — Kurultay`].sort()));
        await check('the branch has the commit, main has not', () => git(k.host.bare, 'show', `${r.branch}:src/kargo.js`) === SINIR.trim() && !git(k.host.bare, 'ls-tree', '-r', '--name-only', 'main').includes('kargo'));
        await check('the work tree is gone, the folder is exactly as before', () => (!existsSync(v.dir) && folder(k.project) === before && git(k.project, 'worktree', 'list').split('\n').length === 1) || `${existsSync(v.dir)} ${folder(k.project)}`);
        await check('no program of the agent is left', () => k.until(() => !programs(v.dir).length, 'its end', 10_000).then(() => true));
        await check('no comment waits any more', () => w.waitForFunction(() => document.querySelectorAll('[data-discussion]').length === 2 && !document.querySelector('[data-waiting], [data-fix-ai]'), null, { timeout: 20_000 }).then(() => true));
        await check(`the words are those of a ${MR}`, async () => { const t = await w.locator('section[aria-label="Comments on the merge request"] h2').innerText(); return t === `On the ${MR}` || t; });
        rmSync(join(k.project, 'not.txt'));
        git(k.project, 'checkout', '-q', '-f', 'main');
      },
    },
    {
      name: 'The project is not open here: its repository is downloaded; every comment done in two rounds, a reply and a suggestion go along',
      features: ['fix-where-code', 'fix-start', 'fix-do', 'fix-choose'],
      own: { reviews: true, files: BASE },
      run: async (k, check) => {
        const { w } = k;
        await k.call('projects.remove', { path: k.project });
        const r = request(k, { comments: [['500 sayısını sabite al.', { path: 'src/kargo.js', line: 3 }, [['ali', 'Adı ne olsun?']]], ['Dosyanın başındaki açıklama eksik.', { path: 'src/kargo.js', line: 1 }], ['README\'ye de yaz.']] });
        const DOC = '# mağaza\n\nSepet ve kargo. 500 TL üstü ücretsiz.\n';
        let round = 0;
        k.script = ({ user, step }) => {
          if (WEIGH.test(user)) return say('Comment 1: do – SINIR adını veririm.\nComment 2: do – açıklamayı yazarım.\nComment 3: do – README\'ye eklerim.');
          if (!CHOSE.test(user)) return undefined;
          if (step === 0) round++;
          return round === 1 ? [write('src/kargo.js', SINIR)][step] ?? say('Comment 1: done') : [write('README.md', DOC), write('src/kargo.js', SINIR.replace('kargo: 500', 'kargo ücreti: 500'))][step] ?? say('Comment 2: done\nComment 3: done');
        };
        const mark = k.asked.length;
        const v = await weigh(k, r, 3);
        await check('the reply under the comment goes along', () => has(k.asked[mark].user, /500 sayısını sabite al\.\n\n[^\n]*: Adı ne olsun\?/));
        await check('it works in a tree of a downloaded repository', () => existsSync(join(v.dir, 'src/kargo.js')) && v.dir.startsWith(k.home));
        await btn(row(k, 2), 'Skip').click();
        await btn(row(k, 3), 'Skip').click();
        await k.until(async () => (await work(k, r.id)).todo === 1, 'one to do', 10_000);
        await choose(k, r.id);
        await check('the first is done, the others are not', async () => is((await work(k, r.id)).rows.map((x) => !!x.done), [true, false, false]));
        await btn(row(k, 2), 'Do it').click();
        await btn(row(k, 3), 'Do it').click();
        await k.until(async () => (await work(k, r.id)).todo === 2, 'two to do', 10_000);
        await choose(k, r.id);
        await check('the second round: all done', async () => is((await work(k, r.id)).rows.map((x) => !!x.done), [true, true, true]));
        git(v.dir, 'config', 'user.name', 'Deniz Test');
        git(v.dir, 'config', 'user.email', 'deniz@corp.local');
        await commit(k, undefined, 2);
        await send(await answers(k, r, /\(3\)/));
        await check('pushed and all three answered', async () => has(await ended(k), /1 commit pushed to .*, 3 comments answered/));
        await check('on the server: both files', () => is(git(k.host.bare, 'diff', '--name-only', `${r.branch}~1`, r.branch).split('\n'), ['README.md', 'src/kargo.js']));
        void w;
      },
    },
    {
      name: 'All skipped: only the reasons go on the request, nothing is pushed; one without a reason gets no word',
      features: ['fix-answer-only', 'fix-choose', 'fix-git-panel', 'fix-answers-window'],
      run: async (k, check) => {
        const r = request(k);
        k.script = ({ user }) => (WEIGH.test(user) ? say('Comment 1: skip – sınır tek yerde.\nComment 2: skip – test çatısı yok.') : undefined);
        await weigh(k, r);
        const before = tip(k, r);
        await check('nothing to do: the button is off', () => doBtn(k).isDisabled());
        await why(k, 2).fill('');
        await why(k, 2).press('Enter');
        await k.until(async () => (await work(k, r.id)).rows[1].why === '', 'the empty reason', 10_000);
        const box = await answers(k, r, /^Answer \(1\)$/);
        await check('the window says that nothing is pushed', async () => has(flat(await box.innerText()), /Nothing is pushed: only the answers go on/));
        await send(box);
        await check('the work closes', async () => has(await ended(k), /1 comment answered/));
        await check('one answer, no commit', () => is([replies(k, r).map(flat), tip(k, r)], [['Değiştirilmedi: sınır tek yerde. — Kurultay'], before]));
        await check('the one without a reason waits again', () => k.w.locator('[data-fix-ai]', { hasText: '(1)' }).waitFor({ timeout: 20_000 }).then(() => true, async () => flat(await k.w.locator('[data-discussion]').allInnerTexts().then((x) => x.join(' ')))));
      },
    },
    {
      name: 'The agent asks: a command allowed and one rejected, a question with answers – and the work is "your turn" meanwhile',
      features: ['fix-command-asked', 'fix-do'],
      run: async (k, check) => {
        const { w } = k;
        const r = request(k, { comments: [['500 sayısını sabite al.', { path: 'src/kargo.js', line: 3 }]] });
        const lasts = [];
        k.script = ({ user, step, last }) => {
          if (WEIGH.test(user)) return say('Comment 1: do – sabite alırım.');
          if (!CHOSE.test(user)) return undefined;
          lasts[step] = last;
          return [askPerson('Sabitin adı ne olsun?', ['SINIR', 'UCRETSIZ_SINIR']), write('src/kargo.js', SINIR), run('node test.js'), run('npm publish')][step] ?? say('Comment 1: done');
        };
        await weigh(k, r, 1);
        await k.until(() => doBtn(k).isEnabled(), 'the button');
        await doBtn(k).click();
        const box = k.asks();
        await box.waitFor({ timeout: 60_000 });
        await check('the question stands in the conversation, with its answers', async () => has(flat(await box.innerText()), /Sabitin adı ne olsun\?/, /SINIR/, /UCRETSIZ_SINIR/));
        await check('the conversation says that it waits for the answer', async () => has(flat(await w.locator('main').innerText()), /Waiting for your answer/));
        await check('the header of the request does not say "Working" meanwhile', async () => { const t = await w.locator('.issuehead .pill').innerText(); return !/Working/.test(t) || t; });
        await k.go('#/home');
        await check('the work list says: your turn', async () => has(flat(await w.locator('.side .wkind[data-work="fix"]').innerText({ timeout: 10_000 })), /your turn|asks|waiting/i));
        await k.go(r.hash);
        await box.waitFor({ timeout: 20_000 });
        await box.getByText('SINIR', { exact: true }).first().click();
        const ok = box.getByRole('button', { name: /^(Answer|Send|Submit|OK|Next)/ });
        if (await ok.count()) await ok.first().click();
        await k.until(() => lasts[1] !== undefined, 'the answer at the agent', 30_000);
        await check('the answer reached the agent', () => has(lasts[1], /SINIR/));
        const words = await k.answer('Allow');
        await check('the command is asked with its words', () => has(words, /node test\.js/));
        await k.until(() => lasts[3] !== undefined, 'the command', 30_000);
        await check('allowed, it ran', () => has(lasts[3], /ok/));
        await k.answer('Reject');
        await idle(k, r.id);
        // (OpenCode ends its turn at a rejected command; Kurultay tells it in a message of its own and it goes on)
        await check('rejected, it did not run, the agent was told and went on', () => has(`${lasts[4] ?? ''} ${k.asked.at(-1).all.slice(-1500)}`, /refused|reject|denied|not allow|doesn't want/i));
        await check('the comment is done', async () => (await work(k, r.id)).rows[0].done === true);
        await k.call('reviews.fixStop', { id: r.id, force: true });
      },
    },
    {
      name: 'The conversation: a message while it weighs waits its turn, a further change, another model, its diff and its Discard',
      features: ['fix-conversation', 'fix-git-panel'],
      run: async (k, check) => {
        const { w } = k;
        const r = request(k);
        const hold = gate();
        k.script = ({ user, step }) => {
          if (WEIGH.test(user)) return say(TWO, { after: hold.p });
          if (/Başka adı olabilir mi/.test(user)) return say('UCRETSIZ_SINIR da olur.');
          if (/README.ye bir satır/.test(user)) return [write('README.md', '# mağaza\n\nKargo sınırı var.\n'), write('yeni.txt', 'yeni\n')][step] ?? say('README yazıldı.');
          return undefined;
        };
        await (await openRequest(k, r, 2)).click();
        await list(k).locator('[data-fix]').first().waitFor({ timeout: 60_000 });
        await check('while it weighs the choices are closed', async () => (await btn(row(k, 1), 'Do it').isDisabled()) && doBtn(k).isDisabled());
        const mark = k.asked.length;
        await k.send('Başka adı olabilir mi?');
        await new Promise((ok) => setTimeout(ok, 500));
        await check('the message waits, it is not lost', async () => has(flat(await w.locator('main').innerText()), /Başka adı olabilir mi\?/));
        hold.open();
        await w.getByText('UCRETSIZ_SINIR da olur.').waitFor({ timeout: 60_000 });
        await idle(k, r.id);
        await check('the same conversation: it knows the comments', () => has(k.asked.slice(mark).find((a) => /Başka adı/.test(a.user))?.all ?? 'not asked', /# Review comments on the merge request/));
        await check('the proposals stand as they were', async () => is([await on(k, 1, 'Do it'), await on(k, 2, 'Skip')], [true, true]));
        await w.locator('button.modelbtn').click();
        await w.locator('.pickrow[data-model="beta"]').click();
        await k.until(async () => /beta/.test(await w.locator('button.modelbtn').innerText()), 'the other model', 10_000);
        await k.send('README\'ye bir satır ekle.');
        await w.getByText('README yazıldı.').waitFor({ timeout: 60_000 });
        const v = await idle(k, r.id);
        await check('the other model did it', () => has(k.asked.at(-1).model, /beta/));
        await check('changed in the work tree, the folder is as it was', () => existsSync(join(v.dir, 'yeni.txt')) && !existsSync(join(k.project, 'yeni.txt')));
        await check('the panel lists the changed and the new file', () => k.until(async () => { const t = await panel(k).locator('.gfile').evaluateAll((e) => e.map((x) => x.dataset.path)); return t.includes('README.md') && t.includes('yeni.txt'); }, 'both files', 15_000).then(() => true));
        await w.locator('.turns').getByRole('button', { name: 'View diff' }).last().click();
        await check('View diff shows what the turn changed', async () => { const d = w.locator('.modal').last(); await d.getByText('Kargo sınırı var.').first().waitFor({ timeout: 10_000 }); await w.keyboard.press('Escape'); return true; });
        await w.locator('.turns').getByRole('button', { name: 'Discard' }).last().click();
        await w.getByRole('alertdialog').getByRole('button', { name: 'Discard' }).click();
        await check('Discard puts the turn\'s files back', () => k.until(() => git(v.dir, 'status', '--porcelain') === '', 'the files', 15_000).then(() => true, () => git(v.dir, 'status', '--porcelain')));
        await k.call('reviews.fixStop', { id: r.id, force: true });
      },
    },
    {
      name: 'Stop while it weighs and while it works: nothing is marked done, and it can go on',
      features: ['fix-stop-turn', 'fix-do'],
      run: async (k, check) => {
        const { w } = k;
        const r = request(k);
        let hold = gate();
        let weighed = false;
        k.script = ({ user, step }) => (WEIGH.test(user) ? say(TWO, weighed ? {} : { after: hold.p }) : CHOSE.test(user) ? [write('src/kargo.js', SINIR), say('Comment 1: done', { after: hold.p })][step] : /Yorumları yeniden tart/.test(user) ? say(TWO) : undefined);
        await (await openRequest(k, r, 2)).click();
        await list(k).locator('[data-fix]').first().waitFor({ timeout: 60_000 });
        const mark = k.asked.length;
        void mark;
        await k.until(() => k.asked.some((a) => a.user.includes(`!${r.iid}:`)), 'the question at the model', 60_000);
        const stop = w.locator('.activity [data-stop]');
        await stop.waitFor({ timeout: 15_000 });
        let t0 = Date.now();
        await stop.click();
        await idle(k, r.id, 40_000);
        await check('stopped in seconds while it weighed', () => Date.now() - t0 < 12_000 || `${Date.now() - t0} ms`);
        await check('the buttons are free again, nothing is chosen or done', async () => is([(await work(k, r.id)).rows.map((x) => [x.do, x.done]), await btn(row(k, 1), 'Do it').isEnabled()], [[[null, null], [null, null]].map(() => [undefined, undefined]), true]));
        weighed = true;
        hold.open();
        await k.send('Yorumları yeniden tart.');
        await k.until(async () => (await work(k, r.id)).rows[0].do === true, 'the proposals', 60_000);
        await idle(k, r.id);
        await check('asked again in the conversation, its proposals are read', async () => is([await on(k, 1, 'Do it'), await on(k, 2, 'Skip')], [true, true]));
        hold = gate();
        await doBtn(k).click();
        const v = await work(k, r.id);
        await k.until(() => k.fileOf('src/kargo.js', v.dir) === SINIR, 'its change', 60_000);
        await k.until(() => k.asked.some((a) => CHOSE.test(a.user) && a.step >= 1 && a.user.includes('Comment 1')), 'the second step', 30_000);
        await stop.waitFor({ timeout: 15_000 });
        t0 = Date.now();
        await stop.click();
        await idle(k, r.id, 40_000);
        await check('stopped while it worked: not done', async () => is((await work(k, r.id)).rows.map((x) => !!x.done), [false, false]));
        await check('what it changed is shown', () => panel(k).locator('.gfile[data-path="src/kargo.js"]').waitFor({ timeout: 15_000 }).then(() => true));
        hold.open();
        await choose(k, r.id);
        await check('Do what I chose again: done', async () => (await work(k, r.id)).rows[0].done === true);
        await k.call('reviews.fixStop', { id: r.id, force: true });
      },
    },
    {
      name: 'A new comment while the work is there: handed to the same conversation, the numbers and choices go on',
      features: ['fix-new-comments'],
      run: async (k, check) => {
        const { w } = k;
        const r = request(k);
        k.script = ({ user }) => (WEIGH.test(user) ? say(/Comment 3/.test(user) ? 'Comment 3: do – kargoAdi için de kullanırım.' : TWO) : undefined);
        await weigh(k, r);
        await why(k, 2).fill('sonra');
        await why(k, 2).press('Enter');
        await k.until(async () => (await work(k, r.id)).rows[1].why === 'sonra', 'the reason', 10_000);
        k.host.say(r.iid, 'ayse', 'kargoAdi da aynı sınırı kullansın.', { path: 'src/kargo.js', line: 7 });
        k.host.sync(r.iid);
        await k.call('reviews.get', { id: r.id, refresh: true });
        const more = w.locator('[data-fix-ai]', { hasText: 'Give it the new ones (1)' });
        await check('the button for the new one comes', () => more.waitFor({ timeout: 20_000 }).then(() => true));
        const mark = k.asked.length;
        await more.click();
        await k.until(async () => (await work(k, r.id)).rows.length === 3, 'the third row', 60_000);
        await idle(k, r.id);
        await check('only the new one is handed over, as number 3, in the same conversation', () => { const a = k.asked.slice(mark).find((x) => WEIGH.test(x.user)); return has(a?.user ?? 'not asked', /## Comment 3 on src\/kargo\.js line 7/) === true && !/## Comment 1 /.test(a.user) && /## Comment 1 /.test(a.all) || (a?.user ?? '').slice(0, 300); });
        await check('the old choices stay', async () => is((await work(k, r.id)).rows.map((x) => [x.n, x.do, x.why ?? '']), [[1, true, ''], [2, false, 'sonra'], [3, true, '']]));
        await k.call('reviews.fixStop', { id: r.id, force: true });
      },
    },
    {
      name: 'The agent does one it was to skip, says nothing of one, could not do another: each row says so before anything is sent',
      features: ['fix-skipped-but-changed', 'fix-do', 'fix-weigh'],
      run: async (k, check) => {
        const r = request(k, { comments: [['500 sayısını sabite al.', { path: 'src/kargo.js', line: 3 }], ['Ad metni küçük harf olmasın.', { path: 'src/kargo.js', line: 7 }], ['Ücreti ayardan oku.', { path: 'src/kargo.js', line: 2 }]] });
        k.script = ({ user, step }) => (WEIGH.test(user) ? say('**Comment 1 (src/kargo.js:3):** do – sabite alırım.\n\nComment 2: skip – metin böyle isteniyor.')
          : CHOSE.test(user) ? [write('src/kargo.js', SINIR.replace('"ücretsiz" : "ücretli"', '"Ücretsiz" : "Ücretli"'))][step] ?? say('Comment 1: done\nComment 3: not done – ayar dosyası yok.') : undefined);
        await weigh(k, r, 3);
        await check('one the agent said nothing of says so, and nothing is chosen for it', async () => is([await row(k, 3).locator('[data-silent]').count(), await on(k, 3, 'Do it'), await on(k, 3, 'Skip')], [1, false, false]));
        await btn(row(k, 3), 'Do it').click();
        await k.until(async () => (await work(k, r.id)).todo === 2, 'two to do', 10_000);
        await choose(k, r.id);
        await check('done; its line changed though it is on Skip; not done, with why', async () => is([await row(k, 1).getByText('Done', { exact: true }).count(), (await row(k, 2).locator('[data-anyway]').innerText().catch(() => 'no word')).replace(/ – .*/, ''), await on(k, 3, 'Skip'), await why(k, 3).inputValue().catch(() => '')], [1, 'It is on Skip, but the agent changed the line it is on', true, 'ayar dosyası yok.']));
        await k.call('reviews.fixStop', { id: r.id, force: true });
      },
    },
    {
      name: 'The agent changes nothing and answers beside the point: the comment is not called Done',
      features: ['fix-do'],
      run: async (k, check) => {
        const r = request(k, { comments: [['500 sayısını sabite al.', { path: 'src/kargo.js', line: 3 }]] });
        k.script = ({ user }) => (WEIGH.test(user) ? say('Comment 1: do – sabite alırım.') : CHOSE.test(user) ? say('Bu dosyada ne yapmam gerektiğini anlayamadım, biraz daha açar mısınız?') : undefined);
        const v = await weigh(k, r, 1);
        await choose(k, r.id);
        await check('no file was changed', () => git(v.dir, 'status', '--porcelain') === '');
        await check('not Done, and it can be asked again', async () => is([await row(k, 1).getByText('Done', { exact: true }).count(), await doBtn(k).isEnabled()], [0, true]));
        await k.call('reviews.fixStop', { id: r.id, force: true });
      },
    },
    {
      name: 'Pushed while something is left: the work stays open and says why, the rest goes with a second push, nothing twice',
      features: ['fix-push-part', 'fix-push-answer', 'fix-commit'],
      run: async (k, check) => {
        const r = request(k);
        k.script = ({ user, step }) => (WEIGH.test(user) ? say('Comment 1: do – sabite alırım.') : CHOSE.test(user) ? [write('src/kargo.js', SINIR), write('test-kargo.js', "import './src/kargo.js';\n")][step] ?? say(/only these:\n- Comment 1/.test(user) ? 'Comment 1: done' : 'Comment 2: done') : undefined);
        const v = await weigh(k, r);
        await choose(k, r.id);
        await commit(k, ['src/kargo.js']);
        const box = await answers(k, r);
        await check('the window names the file that is not committed', async () => has(flat(await box.innerText()), /1 file not committed: it is not sent, and the work stays open/));
        await send(box);
        await check('pushed, and the work is open still', () => k.until(() => replies(k, r).length === 1, 'the answer', 30_000).then(async () => (await work(k, r.id)) !== undefined));
        await check('it says what is left', async () => { await panel(k).getByText(/The work stays open/).waitFor({ timeout: 20_000 }).catch(() => undefined); return has(flat(await panel(k).innerText()), /1 commit pushed to \S+, 1 comment answered\. The work stays open: 1 comment to go/); });
        await idle(k, r.id);
        await check('the answered one is no row any more', async () => is((await work(k, r.id)).rows.map((x) => x.n), [2]));
        await btn(list(k).locator('[data-fix]').first(), 'Do it').click();
        await choose(k, r.id);
        await commit(k);
        await send(await answers(k, r));
        await check('the second push closes it', async () => has(await ended(k), /1 commit pushed to .*, 1 comment answered\. The work is closed/));
        await check('two answers on the server, each once', () => replies(k, r).length === 2 || replies(k, r).map(flat));
        await check('both files are there, the work tree is gone', () => (git(k.host.bare, 'diff', '--name-only', `${r.branch}~2`, r.branch) === 'src/kargo.js\ntest-kargo.js' && !existsSync(v.dir)) || git(k.host.bare, 'log', '--oneline', '-3', r.branch));
      },
    },
    {
      name: 'Others pushed meanwhile: other files are taken in, the same lines stop it – nothing forced, no answer without its commit',
      features: ['fix-push-trouble', 'fix-push-cases'],
      run: async (k, check) => {
        const say1 = ({ user, step }) => (WEIGH.test(user) ? say('Comment 1: do – sabite alırım.') : CHOSE.test(user) ? [write('src/kargo.js', SINIR)][step] ?? say('Comment 1: done') : undefined);
        k.script = say1;
        const one = [['500 sayısını sabite al.', { path: 'src/kargo.js', line: 3 }]];
        const r = request(k, { comments: one });
        await weigh(k, r, 1);
        await choose(k, r.id);
        await commit(k);
        k.host.commit(r.branch, { 'README.md': '# mağaza\n\nBaşkası yazdı.\n' }, 'docs: readme', r.branch);
        k.host.sync(r.iid);
        const theirs = tip(k, r);
        await send(await answers(k, r));
        await check('another file: taken in, pushed and answered', async () => has(await ended(k), /pushed to .*, 1 comment answered/));
        await check('their commit is in it', () => git(k.host.bare, 'merge-base', '--is-ancestor', theirs, r.branch) === '' && git(k.host.bare, 'show', `${r.branch}:src/kargo.js`) === SINIR.trim());
        // the same lines
        const r2 = request(k, { comments: one });
        await weigh(k, r2, 1);
        await choose(k, r2.id);
        await commit(k);
        k.host.commit(r2.branch, { 'src/kargo.js': KARGO.replace('return tutar > 500 ? 0 : 40', 'return tutar >= 750 ? 0 : 50') }, 'feat: 750', r2.branch);
        k.host.sync(r2.iid);
        const their2 = tip(k, r2);
        await send(await answers(k, r2));
        const alert = panel(k).getByRole('alert');
        await check('the same lines: it says so, and what to do', async () => { await alert.filter({ hasText: /\S/ }).waitFor({ timeout: 30_000 }); return has(flat(await alert.innerText()), /has new commits on the server that do not go together/, /Nothing was sent/); });
        await check('nothing was sent, nothing forced', () => is([tip(k, r2), replies(k, r2).length], [their2, 0]));
        const v = await work(k, r2.id);
        await check('the work is as it was', () => git(v.dir, 'status', '--porcelain') === '' && readFileSync(join(v.dir, 'src/kargo.js'), 'utf8') === SINIR);
        await k.call('reviews.fixStop', { id: r2.id, force: true });
      },
    },
    {
      name: 'The server refuses: the push (a protected branch), then the answer; pressed again only what is missing goes; closed meanwhile: nothing',
      features: ['fix-push-trouble', 'fix-push-cases'],
      run: async (k, check) => {
        const one = [['500 sayısını sabite al.', { path: 'src/kargo.js', line: 3 }]];
        k.script = ({ user, step }) => (WEIGH.test(user) ? say('Comment 1: do – sabite alırım.') : CHOSE.test(user) ? [write('src/kargo.js', SINIR)][step] ?? say('Comment 1: done') : undefined);
        const r = request(k, { comments: one });
        await weigh(k, r, 1);
        await choose(k, r.id);
        await commit(k);
        const before = tip(k, r);
        const hook = join(k.host.bare, 'hooks/pre-receive');
        mkdirSync(dirname(hook), { recursive: true });
        writeFileSync(hook, '#!/bin/sh\necho "korumali dal" >&2\nexit 1\n');
        chmodSync(hook, 0o755);
        const alert = panel(k).getByRole('alert').filter({ hasText: /\S/ });
        try {
          await send(await answers(k, r));
          await alert.waitFor({ timeout: 30_000 });
          await check('the push is refused: said, no answer written', async () => (tip(k, r) === before && replies(k, r).length === 0 && has(flat(await alert.innerText()), /korumali dal|rejected|declined|refused/)) === true || flat(await alert.innerText()));
        } finally { rmSync(hook, { force: true }); }
        k.host.failPosts = 500;
        await send(await answers(k, r));
        await k.until(() => tip(k, r) !== before, 'the push', 30_000);
        await idle(k, r.id);
        await new Promise((ok) => setTimeout(ok, 800));
        await check('pushed, but the answer failed: said, and the work stays', async () => is([replies(k, r).length, !!(await work(k, r.id)), /not (be )?(answered|written|sent)|failed|500|refused/i.test(`${await panel(k).innerText()} ${await toasts(k)}`)], [0, true, true]));
        k.host.failPosts = undefined;
        const pushed = tip(k, r);
        await send(await answers(k, r));
        await check('again: only the answer goes', async () => has(await ended(k), /1 comment answered/) === true && tip(k, r) === pushed && replies(k, r).length === 1);
        // merged meanwhile
        const r2 = request(k, { comments: one });
        await weigh(k, r2, 1);
        await choose(k, r2.id);
        await commit(k);
        const was = tip(k, r2);
        k.host.shut(r2.iid);
        await send(await answers(k, r2));
        await check('merged meanwhile: nothing is sent, and it says why', async () => { await alert.waitFor({ timeout: 30_000 }); return (tip(k, r2) === was && replies(k, r2).length === 0 && has(flat(await alert.innerText()), /(is|was) (merged|completed|closed)|nothing was sent/)) === true || flat(await alert.innerText()); });
        await k.call('reviews.fixStop', { id: r2.id, force: true }).catch(() => undefined);
      },
    },
    {
      name: 'The app is closed after the weighing, and killed while it works: rows, choices and the conversation are there again',
      features: ['fix-restart', 'fix-choose'],
      own: { reviews: true, files: BASE },
      run: async (k, check) => {
        const r = request(k);
        const hold = gate();
        k.script = ({ user, step }) => (WEIGH.test(user) ? say(TWO) : CHOSE.test(user) ? [write('src/kargo.js', SINIR)][step] ?? say('Comment 1: done', hold.done ? {} : { after: hold.p }) : /Neredeydik/.test(user) ? say('Sınır sabitindeydik.') : undefined);
        const v = await weigh(k, r);
        await why(k, 2).fill('sonra');
        await why(k, 2).press('Enter');
        await k.until(async () => (await work(k, r.id)).rows[1].why === 'sonra', 'the reason', 10_000);
        await k.again();
        await k.go(r.hash);
        await list(k).locator('[data-fix]').first().waitFor({ timeout: 30_000 });
        await check('the rows and the choices are there after a restart', async () => is([await on(k, 1, 'Do it'), await on(k, 2, 'Skip'), await why(k, 2).inputValue()], [true, true, 'sonra']));
        const mark = k.asked.length;
        await k.send('Neredeydik?');
        await k.w.getByText('Sınır sabitindeydik.').waitFor({ timeout: 60_000 });
        await idle(k, r.id);
        await check('the same conversation goes on', () => has(k.asked.slice(mark).find((a) => /Neredeydik/.test(a.user))?.all ?? 'not asked', /# Review comments on the merge request/));
        // killed while the agent works
        await doBtn(k).click();
        await k.until(() => k.fileOf('src/kargo.js', v.dir) === SINIR, 'its change', 60_000);
        k.app.process().kill('SIGKILL');
        await new Promise((ok) => setTimeout(ok, 1500));
        await check('no program of the agent outlives the app', () => k.until(() => !programs(v.dir).length, 'its end', 15_000).then(() => true, () => `left: ${programs(v.dir).join(', ')}`));
        hold.done = true;
        hold.open();
        await k.again();
        await k.go(r.hash);
        await list(k).locator('[data-fix]').first().waitFor({ timeout: 30_000 });
        await check('not "working" for ever, and not done', async () => is([(await work(k, r.id)).running, (await work(k, r.id)).rows.map((x) => !!x.done)], [false, [false, false]]));
        await check('what it had changed is there', () => panel(k).locator('.gfile[data-path="src/kargo.js"]').waitFor({ timeout: 15_000 }).then(() => true));
        await choose(k, r.id);
        await check('Do what I chose goes on', async () => (await work(k, r.id)).rows[0].done === true);
      },
    },
    {
      name: 'Review the changes: after the push the new commits are reviewed by the picked agent; a review beside an open work hides nothing',
      features: ['fix-review-beside', 'fix-ended', 'fix-stop-review-changes'],
      run: async (k, check) => {
        const { w } = k;
        const r = request(k);
        k.script = ({ user, step }) => {
          if (WEIGH.test(user)) return say(TWO);
          if (CHOSE.test(user)) return [write('src/kargo.js', SINIR)][step] ?? say('Comment 1: done');
          if (/You review a /.test(user)) return [call('kurultay_review_comment', { path: 'src/kargo.js', line: 4, severity: 'minor', comment: 'kargoAdi da SINIR kullanmalı.' })][step] ?? say('Bir bulgu.');
          return undefined;
        };
        await weigh(k, r);
        await check('Review the changes is off until something is pushed', () => btn(w.locator('aside.details'), 'Review the changes').isDisabled());
        await choose(k, r.id);
        await commit(k);
        await send(await answers(k, r));
        await ended(k);
        // (the stand-in of GitLab knows a branch from its own folder: what was pushed is fetched there first)
        if (host !== 'azure') { k.host.git(['fetch', '-q', 'origin', `+refs/heads/${r.branch}:refs/heads/${r.branch}`]); k.host.sync(r.iid); }
        const mark = k.asked.length;
        await w.locator('[data-fix-ended]').getByRole('button', { name: 'Review the changes' }).click();
        await w.locator('[data-finding], .rvf').first().waitFor({ timeout: 90_000 });
        await check('the new commit is reviewed', () => has(k.asked.slice(mark).find((a) => /You review a /.test(a.user))?.user ?? 'no review', /SINIR/));
        await k.until(async () => !(await k.call('reviews.get', { id: r.id })).running, 'the end of the review', 60_000);
        await check('its finding is a draft on the screen', () => w.getByText(/kargoAdi da SINIR kullanmalı/).first().waitFor({ timeout: 15_000 }).then(() => true));
        // a new comment: the work again, the draft is beside it
        k.host.say(r.iid, 'ayse', 'README de güncellensin.');
        k.host.sync(r.iid);
        await k.call('reviews.get', { id: r.id, refresh: true });
        await weigh(k, r, 1);
        const rest = w.locator('details.fixrest');
        await rest.locator('summary').click();
        await check('the draft stands beside the work', async () => has(flat(await rest.innerText()), /kargoAdi da SINIR kullanmalı/));
        void OTHER; void NAMES;
        await k.call('reviews.fixStop', { id: r.id, force: true });
      },
    },
    {
      name: 'Stop fixing gives the comments back, asked twice when something would be lost; the work tree\'s buttons lead to it',
      features: ['fix-stop-fixing', 'fix-folder-buttons', 'fix-stop-review-changes'],
      run: async (k, check) => {
        const { w } = k;
        const r = request(k);
        const before = folder(k.project);
        k.script = ({ user }) => (WEIGH.test(user) ? say(TWO) : undefined);
        const v = await weigh(k, r);
        await w.getByRole('button', { name: 'Copy the path of the work' }).click();
        await check('the path that is copied is the work tree\'s', async () => (await k.app.evaluate(({ clipboard }) => clipboard.readText())) === v.dir || k.app.evaluate(({ clipboard }) => clipboard.readText()));
        await k.app.evaluate(({ shell }) => { globalThis.__opened = []; shell.openPath = async (p) => { globalThis.__opened.push(p); return ''; }; });
        await btn(w.locator('aside.details'), 'Work tree').click();
        await new Promise((ok) => setTimeout(ok, 500));
        await check('Work tree opens its folder', async () => { const o = await k.app.evaluate(() => [...(globalThis.__opened ?? []), ...(globalThis.__kurultayOpened ?? [])]); return o.includes(`folder:${v.dir}`) || o.includes(v.dir) || o; });
        writeFileSync(join(v.dir, 'elle.txt'), 'elle\n');
        await w.locator('[data-fix-stop]').click();
        await btn(w.getByRole('alertdialog', { name: 'Stop fixing?' }), 'Stop fixing').click();
        const sure = w.getByRole('alertdialog', { name: 'Delete what was not pushed?' });
        await check('it says what would be lost', async () => has(await sure.innerText({ timeout: 10_000 }), /1 file not committed\. It is lost\./));
        await btn(sure, 'Cancel').click();
        await check('cancelled: it is there', () => existsSync(join(v.dir, 'elle.txt')));
        await w.locator('[data-fix-stop]').click();
        await btn(w.getByRole('alertdialog', { name: 'Stop fixing?' }), 'Stop fixing').click();
        await btn(sure, 'Delete').click();
        await check('the comments wait again', () => w.locator('[data-fix-ai]', { hasText: 'Fix with AI (2)' }).waitFor({ timeout: 20_000 }).then(() => true));
        await check('the work tree is gone, nothing was written, the folder is as it was', () => is([existsSync(v.dir), replies(k, r).length, folder(k.project) === before], [false, 0, true]));
        await weigh(k, r);
        await check('Fix with AI again works', async () => (await on(k, 1, 'Do it')) === true);
        await k.call('reviews.fixStop', { id: r.id, force: true });
      },
    },
    {
      name: 'Stop while it is being prepared: nothing is left behind, the comments wait, and it can be started again; a request from a fork',
      features: ['fix-cancel-start', 'fix-start', 'fix-where-code'],
      run: async (k, check) => {
        const { w } = k;
        const r = request(k);
        k.script = ({ user }) => (WEIGH.test(user) ? say(TWO) : undefined);
        const b = await openRequest(k, r, 2);
        const hold = gate();
        const trees = git(k.project, 'worktree', 'list');
        k.host.hold = hold.p;
        await b.click();
        const phase = w.locator('[data-fix-phase]');
        await check('it says what it does', async () => has(await phase.innerText({ timeout: 10_000 }), /Reading the comments/));
        await w.locator('.fixstart').getByRole('button', { name: 'Stop' }).click();
        hold.open();
        k.host.hold = undefined;
        await check('stopped: the comments wait as before', () => w.locator('[data-fix-ai]', { hasText: 'Fix with AI (2)' }).waitFor({ timeout: 20_000 }).then(() => true));
        await check('no work, no tree', async () => { await k.until(() => git(k.project, 'worktree', 'list') === trees, 'the tree is gone', 8000).catch(() => undefined); return is([(await work(k, r.id)) ?? 'none', git(k.project, 'worktree', 'list')], ['none', trees]); });
        await weigh(k, r);
        await check('started again it works', async () => (await on(k, 1, 'Do it')) === true);
        await k.call('reviews.fixStop', { id: r.id, force: true });
        // its branch is in a fork: read from there, and pushed there
        const f = request(k, { comments: [['500 sayısını sabite al.', { path: 'src/kargo.js', line: 3 }]] });
        const fork = k.host.fork(f.iid);
        const was = git(fork, 'rev-parse', `refs/heads/${f.branch}`);
        k.script = ({ user, step }) => (WEIGH.test(user) ? say('Comment 1: do – sabite alırım.') : CHOSE.test(user) ? [write('src/kargo.js', SINIR)][step] ?? say('Comment 1: done') : undefined);
        await weigh(k, f, 1);
        await choose(k, f.id);
        await commit(k);
        await send(await answers(k, f));
        await check('a request from a fork: pushed and answered', async () => has(await ended(k), /1 commit pushed to .*, 1 comment answered/));
        // (the stand-in of Azure DevOps keeps the branch in the project, too: it must stay where it was)
        await check('the commit is in the fork, not in the project', () => is([git(fork, 'rev-parse', `refs/heads/${f.branch}~1`), (() => { try { return tip(k, f); } catch { return 'none'; } })()], [was, host === 'azure' ? was : 'none']));
      },
    },
    {
      name: 'Answers in English, with a small model\'s own form of words; the agent of the sessions is changed in between',
      features: ['fix-answers-window', 'fix-conversation', 'fix-weigh', 'fix-push-answer'],
      own: { reviews: true, files: BASE, settings: { review: { language: 'English' } } },
      run: async (k, check) => {
        const { w } = k;
        const r = request(k);
        // (an agent that takes the conversation over is given the earlier turns in the same message: what was chosen is asked first)
        k.script = ({ user, step }) => (CHOSE.test(user) ? [read('src/kargo.js'), write('src/kargo.js', SINIR)][step] ?? say('**Comment 1:** done') : WEIGH.test(user) ? say('### Comment 1\nDo: I would name it.\n\n| Comment 2 | skip | no test framework |') : undefined);
        await weigh(k, r);
        await check('the first is read from its heading', async () => (await on(k, 1, 'Do it')) || flat(await row(k, 1).innerText()));
        if (!(await on(k, 2, 'Skip'))) { await btn(row(k, 2), 'Skip').click(); }
        await why(k, 2).fill('no test framework here');
        await why(k, 2).press('Enter');
        await k.until(async () => (await work(k, r.id)).rows[1].why === 'no test framework here', 'the reason', 10_000);
        // another agent takes the conversation
        const pick = w.locator('main').getByLabel('Agent', { exact: true }).first();
        const other = (await pick.count()) > 0;
        if (other) await pick.selectOption(OTHER);
        const told = tap();
        await choose(k, r.id);
        if (other) await check('the other agent did it, and knows the comments', () => is([[...new Set(heard.slice(told).filter((t) => t.agent).map((t) => t.agent))], /Review comments on the merge request|Comment 1/.test(k.asked.at(-1).all)], [[OTHER], true]));
        await check('done', async () => (await work(k, r.id)).rows[0].done === true);
        await commit(k);
        await send(await answers(k, r));
        await ended(k);
        await check('the answers are in English', () => has(replies(k, r).map(flat).sort().join(' | '), /Done in [0-9a-f]{8}: `src\/kargo\.js`/, /Not changed: no test framework here/));
      },
    },
    {
      name: 'A model that does not answer while it weighs: another one goes on',
      features: ['fix-small-window', 'fix-weigh'],
      run: async (k, check) => {
        const { w } = k;
        const r = request(k);
        let down;
        k.script = ({ user, model }) => { if (!WEIGH.test(user)) return undefined; if (!down) { down = model; k.down.add(model); return { status: 503, error: 'the model server is overloaded' }; } return say(TWO); };
        await (await openRequest(k, r, 2)).click();
        const bar = w.locator('.result.wait.stuck');
        await check('the bar comes with the other model', async () => { await bar.waitFor({ timeout: 90_000 }); return has(flat(await bar.innerText()), /Go on with it/); });
        await btn(bar, 'Go on with it').click();
        await idle(k, r.id);
        await check('weighed by the other one', async () => is([await on(k, 1, 'Do it'), k.asked.at(-1).model !== down], [true, true]));
        k.down.clear();
        await k.call('reviews.fixStop', { id: r.id, force: true });
      },
    },
    {
      name: 'The window is too small for the agent: Fix with AI says so before anything is made',
      features: ['fix-small-window'],
      own: { reviews: true, files: BASE, models: [{ id: 'minik', ctx: 4096 }] },
      run: async (k, check) => {
        const r = request(k);
        k.script = ({ user }) => (WEIGH.test(user) ? say(TWO) : undefined);
        await (await openRequest(k, r, 2)).click();
        await check('it says that the context window is too small', () => k.toast(/context window|too small/i, 20_000).then(() => true, async () => toasts(k)));
        await check('nothing was made', async () => is([await work(k, r.id), git(k.project, 'worktree', 'list').split('\n').length], [undefined, 1]));
      },
    },
    {
      name: 'Comments on the request of a Jira issue: the badge counts them, the fix knows the issue, answered the badge goes',
      features: ['fix-jira-request'],
      own: { reviews: host === 'azure', files: BASE },
      run: async (k, check) => {
        const { w } = k;
        const u = ui(k);
        const key = `APP-${300 + iid}`;
        k.jira.add(key, 'Kargo ücreti', '500 TL üstü ücretsiz olsun.');
        k.script = ({ user, step }) => (WEIGH.test(user) ? say('Comment 1: do – sabite alırım.') : CHOSE.test(user) ? [write('src/kargo.js', SINIR)][step] ?? say('Comment 1: done') : user.includes(key) ? [write('src/kargo.js', KARGO)][step] ?? say('Kargo yazıldı.') : undefined);
        await u.runIssue(key, { where: 'local', place: 'tree', mode: 'auto' });
        const at = await k.issueIn(key, ['mr', 'failed', 'paused', 'done'], 120_000);
        await check('the issue has its request', () => at.state === 'mr' || `${at.state} ${at.detail}`);
        const n = Number(/(\d+)\D*$/.exec(at.mr ?? '')?.[1]);
        if (host === 'azure') k.host.say(n, 'ayse', '500 sayısını sabite al.', { path: 'src/kargo.js', line: 3 });
        else k.world.reviewerSays(n, '500 sayısını sabite al.', { path: 'src/kargo.js', line: 3 });
        const items = (await k.call('reviews.list', { refresh: true })).items;
        const item = items.find((x) => x.iid === n);
        if (!item) throw new Error(`no request ${n} among ${items.map((x) => x.iid)}`);
        const r = { iid: n, id: item.id, hash: `#/review/${encodeURIComponent(item.id)}`, branch: item.sourceBranch };
        const b = await openRequest(k, r, 1);
        await k.call('jira.list', { refresh: true });
        await k.go('#/jira');
        await check('the Jira row has the badge', () => w.locator('main [data-comments="1"]').first().waitFor({ timeout: 20_000 }).then(() => true));
        const conv = (await k.issue(key)).session;
        const mark = k.asked.length;
        await k.go(r.hash);
        await b.click();
        await list(k).locator('[data-fix]').first().waitFor({ timeout: 60_000 });
        await idle(k, r.id);
        await check('the agent is told of the issue', () => has(k.asked.slice(mark).find((a) => WEIGH.test(a.user))?.user ?? 'not asked', new RegExp(`The Jira issue it is for\\n${key}: Kargo ücreti`), /500 TL üstü ücretsiz olsun/));
        await choose(k, r.id);
        await commit(k);
        const made = (await work(k, r.id)).dir;
        await check('the commit names the issue', () => has(git(made, 'log', '-1', '--format=%B'), new RegExp(key)));
        await send(await answers(k, r));
        await check('pushed and answered', async () => has(await ended(k), /1 comment answered/));
        await k.go('#/jira');
        await check('the badge is gone', () => w.locator('main [data-comments]').first().waitFor({ state: 'detached', timeout: 20_000 }).then(() => true));
        await check('the issue\'s own conversation is untouched', async () => (await k.issue(key)).session === conv);
      },
    },
  ];
}
void execFileSync;
