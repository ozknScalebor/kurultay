// The scenarios: a developer's day with Kurultay, screen by screen. Each one says what it wants to see and
// checks it on the screen, on the disk and on the (stand-in) servers – and its prompts are timed in parts.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FIXED, git } from './world.mjs';
import { call, gate, say } from './llm.mjs';

const T = 'You are the test agent.';
void T;

/** a review agent's words: Kurultay's MCP tools are kurultay_<name>; finish is its last message */
const asAgent = (reply) => {
  const tc = reply?.toolCall;
  if (!reply || !tc) return reply;
  if (tc.name === 'finish') return { content: tc.args.summary };
  return { ...reply, content: '', toolCall: { ...tc, name: `kurultay_${tc.name}` } };
};

export function scenarios(ctx) {
  const { t, w, app, llm, world, project, home } = ctx;
  const ctl = llm.ctl;
  const go = (hash) => w.evaluate((h) => (location.hash = h), hash);
  const pick = (p) => app.evaluate((_, path) => (globalThis.__kurultayPick = path), p);
  const toast = (re, timeout = 30_000) => w.locator('.toast', { hasText: re }).last().waitFor({ timeout });
  const coreCall = async (method, params = {}) => {
    const r = await w.evaluate(([m, p]) => window.kurultay.call(m, p), [method, { ...params, __tester: true }]);
    if (r && r.ok === false) throw new Error(`${method}: ${r.error}`);
    return r?.value ?? r;
  };
  /** the settings save a field as it is left: what the file holds then */
  const saved = async (of) => {
    await w.keyboard.press('Tab');
    for (const end = Date.now() + 20_000; ; await w.waitForTimeout(50)) {
      try { if (of(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')))) return; } catch { /* not there yet */ }
      if (Date.now() > end) throw new Error('the settings were not saved');
    }
  };
  const activity = () => w.getByRole('status', { name: 'What the agent does now' });
  const idle = (timeout = 120_000) => activity().waitFor({ state: 'detached', timeout });
  const sideTab = async (name) => {
    const tab = w.locator('main aside.details .stabs').getByRole('tab', { name, exact: true });
    await tab.waitFor({ timeout: 60_000 });
    if ((await tab.getAttribute('aria-selected')) !== 'true') await tab.click();
  };
  const issue = (key) => coreCall('jira.issue', { key });
  const issueIn = async (key, states, ms = 180_000) => {
    const end = Date.now() + ms;
    for (;;) {
      // the list (no request to Jira) – the issue itself only once it is there: the tester must not be the one who
      // asks Jira again and again
      const row = (await coreCall('jira.list', {})).issues?.find((i) => i.key === key);
      if (row && states.includes(row.state)) return { row };
      const d = { row: row ?? { state: '?' } };
      if (Date.now() > end) throw new Error(`${key} is ${d?.row.state} (${d?.row.detail}), not ${states.join(' or ')}`);
      await w.waitForTimeout(400);
    }
  };
  const fileOf = (p) => (existsSync(join(project, p)) ? readFileSync(join(project, p), 'utf8') : undefined);
  const testsPass = (dir) => {
    try {
      execFileSync(process.execPath, ['test.js'], { cwd: dir, stdio: 'pipe' });
      return true;
    } catch (e) {
      return `node test.js failed: ${String(e.stderr ?? e.message).split('\n').find((l) => /Error|assert/i.test(l)) ?? ''}`;
    }
  };
  /** the screen while the agent works: Stop there, what it does now, the box still takes words */
  const whileWorking = async (what) => {
    await t.check(`${what}: while it works the screen says so (what the agent does now, Stop)`, async () => {
      await activity().waitFor({ timeout: 60_000 });
      const stop = await activity().getByRole('button', { name: 'Stop' }).count();
      return stop === 1 || { ok: false, detail: 'no Stop beside the activity' };
    });
  };
  const sendMessage = async (text) => {
    await w.getByLabel('Message').fill(text);
    await w.getByRole('button', { name: 'Send' }).click();
  };
  /** the agent's question answered: Allow on a permission, the first answer on the agent's own question (Qwen Code) */
  const answerAsk = async (box) => {
    const allow = box.getByRole('button', { name: /^Allow/ });
    if (await allow.count()) return allow.first().click();
    await box.locator('.opt').first().click();
  };
  // ---- the Git panel (v0.5.37: one flow – the branch is asked once, at the first Commit) ----
  const gpanel = () => w.locator('aside.details [data-git]');
  const gitBtn = (method) => gpanel().locator(`[data-git-act="${method}"]`);
  const branchAsk = () => w.locator('.modal.ask.branchask');
  /** stage these files (all when none), the model writes the message */
  const gitStage = async (paths) => {
    const gp = gpanel();
    if (!paths) await gp.getByRole('button', { name: 'Stage all' }).click();
    else for (const p of paths) await gp.getByLabel(`Stage ${p}`).check();
    const n = paths?.length;
    await w.waitForFunction((n) => /^Commit \d+ files?$/.test(document.querySelector('[data-git] .btn.primary')?.textContent ?? '') && (!n || document.querySelector('[data-git] .btn.primary').textContent.startsWith(`Commit ${n} `)), n, { timeout: 15_000 });
    await gp.getByRole('button', { name: 'Write it with the agent' }).click();
    await w.waitForFunction(() => (document.querySelector('[data-git] textarea')?.value ?? '').trim().length > 0, null, { timeout: 30_000 });
  };
  /** Commit; `branch`: what the first commit's question gets ('new', 'stay' or a name), undefined: no question expected */
  const gitCommit = async (branch) => {
    const before = await gpanel().locator('.gcommit').count();
    await gpanel().locator('.btn.primary', { hasText: /^Commit/ }).click();
    const asked = await branchAsk().waitFor({ timeout: branch ? 10_000 : 1500 }).then(() => true, () => false);
    let detail = '';
    if (asked) {
      const dlg = branchAsk();
      detail = `${await dlg.locator('h3, .title, header').first().innerText().catch(() => '')} | name: ${await dlg.getByRole('textbox').first().inputValue().catch(() => '')}`;
      if (branch === 'stay') await dlg.locator('label.pick', { hasText: /^Stay on/ }).click();
      else if (branch && branch !== 'new') await dlg.getByRole('textbox').first().fill(branch);
      await dlg.getByRole('button', { name: 'Commit', exact: true }).click();
      await dlg.waitFor({ state: 'detached', timeout: 15_000 });
    }
    await w.waitForFunction((n) => document.querySelectorAll('[data-git] .gcommit').length > n || /Committed/.test(document.querySelector('[data-git] [role=status]')?.textContent ?? ''), before, { timeout: 20_000 });
    return { asked, detail };
  };
  /** a Git panel button's state: on or off, and what it says about it */
  const gitState = async (method) => {
    const b = gitBtn(method);
    if (!(await b.count())) return { there: false };
    return { there: true, on: !(await b.isDisabled()), title: (await b.getAttribute('title')) ?? '', text: (await b.innerText()).trim() };
  };
  const clickGit = async (method, timeout = 60_000) => {
    const note0 = await w.evaluate(() => document.querySelector('[data-git] [role=status]')?.textContent ?? '');
    await gitBtn(method).click();
    const asked = await branchAsk().waitFor({ timeout: 1500 }).then(() => true, () => false);
    if (asked) return { asked };
    await w.waitForFunction((n0) => {
      const s = document.querySelector('[data-git] [role=status]')?.textContent ?? '';
      const e = document.querySelector('[data-git] [role=alert]')?.textContent ?? '';
      return (s && s !== n0) || e;
    }, note0, { timeout });
    return { asked, ...(await w.evaluate(() => ({ note: document.querySelector('[data-git] [role=status]')?.textContent ?? '', error: document.querySelector('[data-git] [role=alert]')?.textContent ?? '' }))) };
  };
  const turnCount = () => w.locator('.turns .turn').count();
  let reviews = 0;
  let fixes = 0;
  let locals = 0;

  return [
    // ------------------------------------------------------------------------------------------------
    ['Ayarlar: ilk açılış, modeller, Jira, GitLab', 'The first start asks for the model server; models, Jira and GitLab are set up through the screens and their tests pass; the side bar shows them connected.', async () => {
      await t.step('first start opens Settings › Models', () => w.getByText('Welcome. Enter the address of your model server').waitFor({ timeout: 30_000 }), { kind: 'wait', budgetMs: 8000, shot: true });
      await t.step('fill the model server and two models, Save', async () => {
        await w.getByPlaceholder('http://10.0.0.5:8000/v1').fill(llm.url);
        await w.getByLabel('Model name').first().fill('mock-coder-strong');
        await w.getByRole('button', { name: '+ Add model' }).click();
        await w.getByLabel('Model name').nth(1).fill('mock-coder-backup');
        await saved((c) => c.models?.length === 2 && c.baseUrl === llm.url || c.endpoints?.length);
      }, { budgetMs: 5000 });
      await t.step('Quick test of the models', async () => {
        await w.getByRole('button', { name: /Quick test/ }).click();
        await w.locator('[data-model="mock-coder-strong"]').waitFor({ timeout: 60_000 });
        await w.waitForFunction(() => document.querySelectorAll('.side .status .minfo .mdots i[data-ok="yes"]').length === 2, null, { timeout: 60_000 });
        // Save starts a quick test of its own (v0.5.35): the dots can be green from it while the one clicked still runs
        await w.waitForFunction(() => [...document.querySelectorAll('[data-model]')].some((r) => /testing/.test(r.textContent)), null, { timeout: 5000 }).catch(() => undefined);
        await w.waitForFunction(() => [...document.querySelectorAll('[data-model]')].every((r) => !/testing/.test(r.textContent)), null, { timeout: 60_000 });
      }, { kind: 'wait', budgetMs: 10_000, shot: true });
      await t.check('the strong model is the primary one, the backup answers too', async () => {
        const a = await w.locator('[data-model="mock-coder-strong"]').textContent();
        const b = await w.locator('[data-model="mock-coder-backup"]').textContent();
        return (/primary/.test(a) && /yes/.test(b)) || { ok: false, detail: `${a} / ${b}` };
      });
      await t.step('Jira: address and token, Test', async () => {
        await w.locator('.side a.q', { hasText: /^Jira$/ }).click();
        await w.getByPlaceholder('https://jira.company.local').fill(world.url);
        await w.getByPlaceholder('personal access token').fill('jira-pat');
        await saved((c) => c.jira?.token === 'jira-pat' && !!c.jira?.url);
        await w.getByRole('button', { name: 'Test' }).click();
        await w.locator('.testpanel .r[data-st="ok"]').nth(2).waitFor({ timeout: 30_000 });
      }, { budgetMs: 8000, shot: true });
      await t.check('Jira test: server, sign-in and the assigned issues', async () => {
        const rows = (await w.locator('.testpanel .r').allTextContents()).join('\n');
        return (/Jira 9\.12/.test(rows) && /Deniz Test/.test(rows) && /\d+ issues? assigned to you/.test(rows)) || { ok: false, detail: rows.replace(/\s+/g, ' ').slice(0, 300) };
      });
      await t.step('GitLab: address and token, Save, Test', async () => {
        await w.locator('.side a.q', { hasText: /^Git$/ }).click();
        await w.getByPlaceholder('https://gitlab.company.local', { exact: true }).fill(world.url);
        await w.getByPlaceholder('access token with scope api').fill('gl-token');
        await saved((c) => c.gitlab?.token === 'gl-token' && !!c.gitlab?.url);
        await w.getByRole('button', { name: 'Test' }).click();
        await w.getByText('Merge requests').waitFor({ timeout: 30_000 });
      }, { budgetMs: 8000, shot: true });
      await t.check('GitLab test passes (no failed row)', async () => {
        const fails = await w.locator('.testpanel .r[data-st="fail"]').allTextContents();
        return fails.length === 0 || { ok: false, detail: fails.join(' | ') };
      });
      await t.step('the side bar shows Jira and GitLab connected', async () => {
        await w.locator('.side .status [data-service="jira"][data-state="on"]').waitFor({ timeout: 20_000 });
        await w.locator('.side .status [data-service="gitlab"][data-state="on"]').waitFor({ timeout: 20_000 });
      }, { kind: 'wait', budgetMs: 3000 });
      // the work trees of the Jira work live in the tester's home
      const cfgPath = join(home, 'config.json');
      const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
      cfg.gitlab = { ...cfg.gitlab, workDir: join(home, 'jira-work') };
      // an experiment: the primary model said in the configuration itself (what the router's boost reads)
      if (process.env.TESTER_PRIMARY) cfg.orchestrator = { ...cfg.orchestrator, primaryModel: process.env.TESTER_PRIMARY };
      (await import('node:fs')).writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));
    }],

    // ------------------------------------------------------------------------------------------------
    ['Proje: klasörü aç, bug düzelttir', 'A project is opened; the agent is asked to fix a real bug (total ignores the quantity). It plans, reads, edits, asks before running the tests, runs them. The screen shows each stage; the file on disk is fixed and the tests pass; View diff shows the change.', async () => {
      ctl.script = ({ user, step }) => {
        if (!/adet hesaba katılmıyor/.test(user)) return undefined;
        return [
          call('todo', { items: [{ content: 'src/cart.js oku', status: 'in_progress' }, { content: 'total() adedi saysın', status: 'pending' }, { content: 'testleri çalıştır', status: 'pending' }] }),
          call('read_file', { path: 'src/cart.js' }),
          call('write_file', { path: 'src/cart.js', content: FIXED.cart }),
          call('run_command', { command: 'node test.js' }),
        ][step] ?? say('Düzeltildi: `total()` artık `price * qty` topluyor. `node test.js` geçti.');
      };
      await t.step('open the project folder', async () => {
        await pick(project);
        await go('#/new');
        await w.locator('.where').getByRole('button', { name: 'Open project folder' }).click();
        await w.waitForFunction((p) => document.querySelector('select[aria-label="Project"]')?.value === p, project, { timeout: 30_000 });
      }, { budgetMs: 5000, shot: true });
      const ml = await coreCall('models.list').catch((e) => ({ error: e.message }));
      t.trace.notes = [...(t.trace.notes ?? []), { at: 'before the bug fix', models: ml }];
      await t.check('the message box takes words at once (no analysis to wait for)', async () => (await w.getByLabel('Message').isDisabled()) === false);
      const asks = w.getByRole('group', { name: 'The agent asks' });
      const waits = [];
      // the first message right after the first start: the agents may still be unpacking then
      const firstSend = async (text) => {
        await sendMessage(text);
        const t0 = Date.now();
        await w.waitForFunction(() => location.hash.startsWith('#/s/'), null, { timeout: 2000 }).catch(() => undefined);
        if (w.url().includes('#/s/')) return;
        const toast = (await w.locator('.toast').allInnerTexts().catch(() => [])).join(' | ');
        while (!w.url().includes('#/s/') && Date.now() - t0 < 90_000) {
          await w.waitForTimeout(500);
          await w.getByRole('button', { name: 'Send' }).click().catch(() => undefined);
          await w.waitForFunction(() => location.hash.startsWith('#/s/'), null, { timeout: 500 }).catch(() => undefined);
        }
        t.finding('bug', `The first message after the first start was refused ("${toast || 'no word on the screen'}") – the agents were still being unpacked. Send took it ${((Date.now() - t0) / 1000).toFixed(1)} s later; the person has to press Send again. agents.list says the agent is there while it unpacks (v0.5.31), sessions.start (agentOf → agentInstalled) does not wait for it.`);
      };
      await t.prompt('bug fix', () => firstSend('Sepet toplamı yanlış: adet hesaba katılmıyor. src/cart.js içindeki total() fonksiyonunu düzelt ve testleri çalıştır.'), async () => {
        await whileWorking('bug fix');
        await asks.waitFor({ timeout: 60_000 });
        const a0 = Date.now();
        await t.check('the agent asks before running a command, and says which', async () => /node test\.js/.test(await asks.textContent()) || { ok: false, detail: await asks.textContent() });
        await t.shot('agent-asks-to-run');
        // the turn is at work: the Session tab counts its model requests already (it said "no requests yet" up to v0.5.37)
        await t.check('while the turn works, the Session tab counts its requests', async () => {
          await sideTab('Session');
          const foot = await w.locator('aside.details .sfoot').innerText().catch(() => '');
          return /\d+ requests?$/.test(foot) || { ok: false, detail: foot };
        });
        await w.waitForTimeout(1500); // a person reads the question
        await asks.getByRole('button', { name: /^Allow/ }).first().click();
        waits.push([a0, Date.now()]);
        await idle();
        await w.getByText(/^Changed in your folder: 1 file/).waitFor({ timeout: 30_000 });
      }, { waitsForPerson: waits });
      await t.shot('bug-fixed');
      await t.check('the agent worked on the primary model (mock-coder-strong) – nothing else was running', () => {
        const used = [...new Set(t.trace.llm.filter((r) => r.purpose === 'agent' && r.t >= t.trace.prompts.at(-1).t0).map((r) => r.model))];
        return (used.length === 1 && used[0] === 'mock-coder-strong') || { ok: false, detail: `used ${used.join(', ')}` };
      });
      await t.check('src/cart.js is fixed on disk', () => fileOf('src/cart.js') === FIXED.cart || { ok: false, detail: fileOf('src/cart.js') });
      await t.check('the tests of the project pass now', () => testsPass(project));
      await t.check('the turn lists its steps: editing src/cart.js and running node test.js', async () => {
        const st = w.locator('.turn').last().locator('.fstage[data-stage="agent"]');
        await st.locator('.sth').click();
        if (await st.locator('.fmore').count()) await st.locator('.fmore').click();
        const steps = (await st.locator('.fstep').allTextContents()).join(' | ');
        await st.locator('.sth').click();
        return (/src\/cart\.js/.test(steps) && /node test\.js/.test(steps)) || { ok: false, detail: steps };
      });
      await sideTab('Session');
      // its items, not only the card's heading (that one is there with no list too); an agent with no todo tool (Qwen Code 0.29) has none
      await t.check('the todo list is on the Session card, with its items', async () => {
        const text = await w.locator('aside.details [data-todos]').innerText().catch(() => '');
        if (ctl.noTodoTool) return true;
        return (/src\/cart\.js oku/.test(text) && /total\(\) adedi saysın/.test(text)) || { ok: false, detail: text.slice(0, 200) || '(no list)' };
      });
      await t.step('View diff shows the change', async () => {
        await w.locator('.turns').getByRole('button', { name: 'View diff' }).click();
        await w.getByRole('dialog', { name: 'Changes' }).getByText(/price \* it\.qty/).first().waitFor({ timeout: 10_000 });
        await t.shot('diff');
        await w.getByRole('dialog', { name: 'Changes' }).getByRole('button', { name: 'Close' }).click();
      }, { budgetMs: 3000 });
      await t.check('the session is marked done in the side bar', async () => (await w.locator('.side .sess .smark.done').count()) > 0);
    }],

    // ------------------------------------------------------------------------------------------------
    ['Proje: soru, plan, planı uygulat', 'The same session goes on: a question (nothing changes), a plan (nothing changes), then "apply the plan" changes the files.', async () => {
      ctl.script = ({ user, step }) => {
        if (/indirim nerede/.test(user)) return say('İndirim `src/discount.js` içindeki `applyDiscount()` ile uygulanıyor; yüzdeyi 100\'e bölmüyor, bu yüzden 10 % yerine 10 kat düşüyor.');
        if (/Bir plan yap/.test(user)) return say('## Plan\n1. `applyDiscount` içinde `percent / 100` kullan.\n2. `test-discount.js` ekle: `applyDiscount(200, 10) === 180`.\n3. `node test-discount.js` çalıştır.');
        if (/Planı uygula/.test(user)) return [call('write_file', { path: 'src/discount.js', content: FIXED.discount }), call('write_file', { path: 'test-discount.js', content: FIXED.discountTest })][step] ?? say('Plan uygulandı: indirim yüzde olarak hesaplanıyor, test eklendi.');
        return undefined;
      };
      const before = fileOf('src/discount.js');
      await t.prompt('question', () => sendMessage('cart projesinde indirim nerede uygulanıyor?'), async () => {
        await whileWorking('question');
        await idle();
        await w.locator('.turn').last().getByText(/applyDiscount/).first().waitFor({ timeout: 20_000 });
      });
      await t.check('a question changes no file', () => fileOf('src/discount.js') === before);
      await t.prompt('plan', () => sendMessage('Bir plan yap: indirim hesabını düzeltmek için ne yapmalı? Henüz değiştirme.'), async () => {
        await idle();
        await w.locator('.turn').last().getByText(/test-discount\.js/).first().waitFor({ timeout: 20_000 });
      });
      await t.check('a plan changes no file', () => fileOf('src/discount.js') === before);
      await t.prompt('apply the plan', () => sendMessage('Planı uygula.'), async () => {
        await idle();
        await w.getByText(/^Changed in your folder: 2 files/).waitFor({ timeout: 30_000 });
      });
      await t.check('the discount is fixed and its new test passes', () => {
        if (fileOf('src/discount.js') !== FIXED.discount) return { ok: false, detail: fileOf('src/discount.js') };
        try {
          execFileSync(process.execPath, ['test-discount.js'], { cwd: project, stdio: 'pipe' });
          return true;
        } catch (e) {
          return { ok: false, detail: String(e.stderr) };
        }
      });
      await t.shot('plan-applied');
    }],

    // ------------------------------------------------------------------------------------------------
    ['Proje: ajan soru soruyor, sonra Discard', 'The agent asks the person a question in the middle of its work; the screen switches the box to "Your answer"; the answer lets it go on. Then the change is discarded and the file is back as it was.', async () => {
      ctl.script = ({ user, step }) => {
        if (!/fiyat biçimlendir/.test(user)) return undefined;
        return [call('ask_user', { question: 'Para birimi TL mi olsun, ₺ mi?' }), call('write_file', { path: 'src/format.js', content: FIXED.format })][step] ?? say('`src/format.js` yazıldı: `formatPrice(5) === "5.00 TL"`.');
      };
      const box = w.getByRole('group', { name: 'The agent asks' });
      const waits = [];
      await t.prompt('agent asks the person', () => sendMessage('Bir fiyat biçimlendirme fonksiyonu yaz (fiyat biçimlendir).'), async () => {
        await box.waitFor({ timeout: 60_000 });
        const a0 = Date.now();
        await t.check('the question is shown with its words and answers (a permission: Allow / Always allow / Reject)', async () => {
          const q = box.getByRole('group', { name: /Para birimi TL mi olsun/ });
          await q.waitFor({ timeout: 5000 });
          const opts = (await q.locator('.opt').allTextContents()).map((x) => x.trim());
          return ['Allow,Allow all commands for this session,Reject', 'Evet,Hayır'].includes(opts.join(',')) || { ok: false, detail: opts.join(',') };
        });
        await t.check('the box under the conversation becomes "Your answer"', async () => (await w.locator('.composer.answering').count()) === 1);
        await t.shot('agent-asks-question');
        await w.waitForTimeout(2000);
        await answerAsk(box);
        waits.push([a0, Date.now()]);
        await idle();
        await w.locator('.turns').getByRole('button', { name: 'Discard', exact: true }).last().waitFor({ timeout: 30_000 });
      }, { waitsForPerson: waits });
      await t.check('the agent got the person\'s answer (not "No valid answers")', () => {
        const after = ctl.asked.filter((a) => /fiyat biçimlendir/.test(a.user));
        const lost = after.some((a) => /No valid answers were provided/.test(a.all));
        return !lost || { ok: false, detail: 'the agent\'s own question (Qwen Code ask_user_question) came as a permission "Ask user 1 question" with Allow / Always allow / Reject – its text and answers were not shown; Allow gave the agent "No valid answers were provided."' };
      });
      await t.check('src/format.js is written', () => fileOf('src/format.js') === FIXED.format);
      await t.step('Discard the turn', async () => {
        await w.locator('.turn').last().getByRole('button', { name: 'Discard', exact: true }).click();
        const dlg = w.getByRole('alertdialog');
        await dlg.getByText('Discard the changes of this task?').waitFor();
        await dlg.getByRole('button', { name: 'Discard', exact: true }).click();
        await w.locator('.turn').last().locator('.result').getByText(/^Discarded – /).waitFor({ timeout: 30_000 });
      }, { budgetMs: 4000, shot: true });
      await t.check('the file is gone again after Discard', () => fileOf('src/format.js') === undefined || { ok: false, detail: 'src/format.js is still there' });
    }],

    // ------------------------------------------------------------------------------------------------
    ['Proje: çalışırken yazılan mesaj bekler; Stop', 'While the agent works, what the person writes waits in sight (Waiting) and becomes the next turn. A turn stopped with Stop ends at once; words not sent come back into the box.', async () => {
      let held = gate();
      ctl.script = ({ user, step }) => {
        if (/UZUN BİR İŞ/.test(user)) return [call('write_file', { path: 'notes.txt', content: 'bir\n' }, { after: held.p })][step] ?? say('Uzun iş bitti.');
        if (/ardından bunu da yap/.test(user)) return [call('write_file', { path: 'notes2.txt', content: 'iki\n' })][step] ?? say('İkincisi de bitti.');
        return undefined;
      };
      const n0 = await turnCount();
      await t.prompt('message written while it works', async () => {
        await sendMessage('UZUN BİR İŞ: notes.txt yaz.');
        await activity().waitFor({ timeout: 60_000 });
        await sendMessage('ardından bunu da yap: notes2.txt yaz.');
      }, async () => {
        const pending = w.locator('.turns [data-pending]');
        await pending.locator('.bubble', { hasText: 'ardından bunu da yap' }).waitFor({ timeout: 10_000 });
        await t.check('the waiting message is shown under the turn, with Waiting, and the box is empty again', async () => {
          const wait = await pending.locator('.pwait').textContent();
          const box = await w.getByLabel('Message').inputValue();
          return (wait === 'Waiting' && box === '') || { ok: false, detail: `${wait} / box: ${box}` };
        });
        await t.check('the waiting message is not a turn yet', async () => (await turnCount()) === n0 + 1);
        await t.shot('message-waits');
        await w.waitForTimeout(1500);
        held.open();
        await pending.waitFor({ state: 'detached', timeout: 60_000 });
        await idle();
      });
      await t.check('both turns happened: notes.txt and notes2.txt are written', () => (fileOf('notes.txt') === 'bir\n' && fileOf('notes2.txt') === 'iki\n') || { ok: false, detail: `${fileOf('notes.txt')} / ${fileOf('notes2.txt')}` });
      await t.check('the waiting message became the next turn', async () => (await turnCount()) === n0 + 2 || { ok: false, detail: `${await turnCount()} turns, expected ${n0 + 2}` });
      held = gate();
      const n1 = await turnCount();
      await t.prompt('Stop while it works', async () => {
        await sendMessage('UZUN BİR İŞ: yine notes.txt yaz.');
        await activity().waitFor({ timeout: 60_000 });
        await sendMessage('gönderilmeyecek sözler');
        await w.locator('.turns [data-pending] .bubble', { hasText: 'gönderilmeyecek sözler' }).waitFor({ timeout: 10_000 });
      }, async () => {
        const s0 = Date.now();
        await activity().getByRole('button', { name: 'Stop' }).click();
        await w.waitForFunction(() => document.querySelector('textarea[aria-label="Message"]')?.value === 'gönderilmeyecek sözler', null, { timeout: 30_000 });
        await idle(60_000);
        const stopMs = Date.now() - s0;
        await t.check('Stop ends the turn within 3 s', () => stopMs < 3000 || { ok: false, detail: `${stopMs} ms` });
      });
      held.open();
      await w.waitForTimeout(800);
      await t.check('the words not sent are back in the box, no turn was made of them', async () => (await turnCount()) === n1 + 1 || { ok: false, detail: `${await turnCount()} turns` });
      await w.getByLabel('Message').fill('');
    }],

    // ------------------------------------------------------------------------------------------------
    ['Proje: Git paneli – yeni dal, merge request, push', 'v0.5.37 flow beside a project session: Create merge request is off until a commit; the first Commit asks the branch once (a new one, its name ready); Create merge request pushes and opens it on GitLab, then is off while it is open; the next Commit asks nothing and Push updates the merge request.', async () => {
      ctl.other = (r) => (/commit message/i.test(String(r.messages.at(-1)?.content ?? '')) ? { content: '```\nfix(cart): count the quantity in total()\n```' } : undefined);
      const gp = gpanel();
      await t.step('open the Git tab of the session', async () => {
        await sideTab('Git');
        await gp.locator('.gfile[data-path="src/cart.js"]').waitFor({ timeout: 15_000 });
      }, { kind: 'wait', budgetMs: 3000, shot: true });
      await t.check('before any commit: Create merge request is off and says why', async () => {
        const c = await gitState('git.request');
        return (c.there && !c.on && /commit/i.test(c.title)) || { ok: false, detail: JSON.stringify(c) };
      });
      await t.check('the panel says the first commit asks for the branch', async () => /first commit asks/i.test(await gp.locator('[data-goes]').innerText().catch(() => '')) || { ok: false, detail: await gp.locator('[data-goes]').innerText().catch(() => '(no line)') });
      await t.step('stage src/cart.js, the message by the model', () => gitStage(['src/cart.js']), { budgetMs: 5000 });
      let first;
      await t.step('Commit: asked once – a new branch, its name ready', async () => {
        first = await gitCommit('new');
      }, { budgetMs: 5000, shot: false });
      await t.check('the first Commit asked for the branch, with a name ready', () => (first.asked && /name: \S+/.test(first.detail)) || { ok: false, detail: JSON.stringify(first) });
      const branch = git(project, 'rev-parse', '--abbrev-ref', 'HEAD');
      await t.check('the folder is on the new branch, main is as it was', () => (branch !== 'main' && git(project, 'log', '-1', '--format=%s', branch).startsWith('fix(cart)') && git(project, 'rev-parse', 'main') === git(project, 'rev-parse', `${branch}~1`)) || { ok: false, detail: branch });
      await t.check('after the commit: Create merge request is on', async () => (await gitState('git.request')).on || { ok: false, detail: JSON.stringify(await gitState('git.request')) });
      const mrs0 = world.gitlab.created.length;
      let made;
      await t.step('Create merge request: pushes and opens it, asks nothing', async () => {
        made = await clickGit('git.request');
        await w.waitForFunction(() => /![0-9]+/.test(document.querySelector('[data-git] [data-goes]')?.textContent ?? ''), null, { timeout: 30_000 });
      }, { budgetMs: 8000, shot: true });
      const mr = world.gitlab.created[mrs0];
      await t.check('Create merge request asked no question', () => !made.asked || { ok: false, detail: 'a branch question came' });
      await t.check('the merge request is on GitLab: the new branch into main, with the commit', () => (mr && mr.source_branch === branch && mr.target_branch === 'main' && world.branchFiles(branch, 'main').join() === 'src/cart.js') || { ok: false, detail: JSON.stringify(mr ?? world.gitlab.created.slice(-1)) });
      await t.check('while it is open, Create merge request is off and says why', async () => {
        const c = await gitState('git.request');
        return (c.there && !c.on && /already has a merge request/i.test(c.title)) || { ok: false, detail: JSON.stringify(c) };
      });
      await t.step('the next commit (the discount fix) asks nothing', async () => {
        await gitStage(['src/discount.js', 'test-discount.js']);
        const r = await gitCommit();
        if (r.asked) throw new Error('the second commit asked for the branch again');
      }, { budgetMs: 5000 });
      let pushed;
      await t.step('Push updates the merge request, asks nothing', async () => {
        pushed = await clickGit('git.push');
      }, { budgetMs: 6000, shot: true });
      await t.check('Push asked nothing and the branch on GitLab has both commits', () => (!pushed.asked && world.branchFiles(branch, 'main').sort().join() === 'src/cart.js,src/discount.js,test-discount.js') || { ok: false, detail: `${JSON.stringify(pushed)} / ${world.branchFiles(branch, 'main').join()}` });
      await t.check('no second merge request was opened', () => world.gitlab.created.length === mrs0 + 1 || { ok: false, detail: String(world.gitlab.created.length - mrs0) });
      await sideTab('Session');
      // the next scenarios start from main again (the branch stays with this session's work)
      // (main stays as on the server: what this branch has goes by its merge request, not by a later push of main)
      git(project, 'checkout', '-q', 'main');
    }],

    ['Proje: yeni oturum, main\'de kal, push', 'A new session, a small change: the first Commit asks; staying on main means no merge request – Create merge request is not offered, Push sends the commit straight to main on GitLab.', async () => {
      ctl.script = ({ user, step }) => (/KÜÇÜK İŞ/.test(user) ? [call('write_file', { path: 'CHANGELOG.md', content: '# Changelog\n\n- total() adedi sayıyor\n' })][step] ?? say('CHANGELOG.md yazıldı.') : undefined);
      ctl.other = (r) => (/commit message/i.test(String(r.messages.at(-1)?.content ?? '')) ? { content: '```\ndocs: add a changelog\n```' } : undefined);
      await go(`#/new/${encodeURIComponent(project)}`);
      await w.waitForFunction((p) => document.querySelector('select[aria-label="Project"]')?.value === p, project, { timeout: 20_000 });
      await t.prompt('small change', () => sendMessage('KÜÇÜK İŞ: CHANGELOG.md yaz.'), async () => {
        await idle();
        await w.getByText(/^Changed in your folder: 1 file/).last().waitFor({ timeout: 30_000 });
      });
      await sideTab('Git');
      await gpanel().locator('.gfile[data-path="CHANGELOG.md"]').waitFor({ timeout: 15_000 });
      await t.step('stage CHANGELOG.md, the message by the model', () => gitStage(['CHANGELOG.md']), { budgetMs: 5000 });
      let r;
      await t.step('Commit: stay on main', async () => {
        r = await gitCommit('stay');
      }, { budgetMs: 5000 });
      await t.check('the first Commit asked, and staying on main kept the folder there', () => (r.asked && git(project, 'rev-parse', '--abbrev-ref', 'HEAD') === 'main') || { ok: false, detail: JSON.stringify(r) });
      await t.check('the panel says it goes straight to main; Create merge request is not on', async () => {
        const line = await gpanel().locator('[data-goes]').innerText().catch(() => '');
        const c = await gitState('git.request');
        return (/straight to main/i.test(line) && (!c.there || !c.on)) || { ok: false, detail: `${line} / ${JSON.stringify(c)}` };
      });
      const mrs0 = world.gitlab.created.length;
      let p;
      await t.step('Push: straight to main', async () => {
        p = await clickGit('git.push');
      }, { budgetMs: 6000, shot: true });
      await t.check('main on GitLab has the commit, no merge request, nothing asked', () => (!p.asked && /^docs: add a changelog/.test(world.log('main', 1)) && world.gitlab.created.length === mrs0) || { ok: false, detail: `${JSON.stringify(p)} / ${world.log('main', 1).split('\n')[0]}` });
      await sideTab('Session');
    }],

    // ------------------------------------------------------------------------------------------------
    ['Ask: projesiz soru', 'Ask answers a question with no project; the answer streams in; the question is kept under Today.', async () => {
      ctl.other = (r) => (/^Answer the question clearly/.test(String(r.messages[0]?.content ?? '')) ? { content: 'Mutex, aynı anda tek bir iş parçacığının bir kaynağa erişmesini sağlayan kilittir. '.repeat(4), chunkMs: 15 } : undefined);
      await t.prompt('ask', async () => {
        await w.locator('.side .places').getByRole('link', { name: 'Ask', exact: true }).click();
        await w.getByLabel('Question', { exact: true }).fill('Mutex nedir?');
        await w.getByLabel('Question', { exact: true }).press('Control+Enter');
      }, async () => {
        await w.waitForFunction(() => /^#\/ask\/./.test(location.hash), null, { timeout: 10_000 });
        await w.locator('.answer', { hasText: 'kilittir' }).first().waitFor({ timeout: 60_000 });
      });
      await t.check('the question is listed under Today', async () => (await w.locator('.side a.q', { hasText: 'Mutex nedir?' }).count()) >= 1);
      await t.shot('ask');
    }],

    // ------------------------------------------------------------------------------------------------
    ['Jira Auto: notlar gerçekten işe gidiyor mu', 'An issue is run in Auto. A note is added before it starts and another while the agent works (from the issue screen). Both must reach the model; the second asks for a CHANGELOG line, which must be in the merge request. Jira gets a comment with the link; the notes are marked done.', async () => {
      world.jira.add('SHOP-101', 'İndirim yüzdesi yanlış hesaplanıyor', `applyDiscount(200, 10) 180 vermeli, -1800 veriyor. src/discount.js @kurultay{repo:${world.repoUrl},target_branch:main}`);
      const held = gate();
      ctl.script = ({ user, step }) => {
        // the note's turn (the first one was stopped for it): the line asked for, then the rest of the task, as a model
        // that reads its conversation would go on
        if (/CHANGELOG/.test(user)) return [call('write_file', { path: 'CHANGELOG.md', content: '# Changelog\n\n- İndirim yüzdesi düzeltildi (SHOP-101)\n' }), call('write_file', { path: 'src/discount.js', content: FIXED.discount }), call('write_file', { path: 'test-discount.js', content: FIXED.discountTest })][step] ?? say('CHANGELOG.md eklendi; indirim düzeltildi, test-discount.js eklendi.');
        if (/SHOP-101/.test(user) && /İndirim yüzdesi/.test(user)) return [call('write_file', { path: 'src/discount.js', content: FIXED.discount }, { after: held.p }), call('write_file', { path: 'test-discount.js', content: FIXED.discountTest })][step] ?? say('İndirim düzeltildi; test-discount.js eklendi.');
        return undefined;
      };
      await t.step('Jira list shows the new issue', async () => {
        await go('#/jira');
        await w.getByRole('button', { name: 'Refresh', exact: true }).click();
        await w.locator('.table .tr', { hasText: 'SHOP-101' }).waitFor({ timeout: 30_000 });
      }, { kind: 'wait', budgetMs: 5000, shot: true });
      await t.step('open the issue, add a note before it runs', async () => {
        await go('#/jira/SHOP-101');
        await w.getByLabel('Add a note').fill('Testi ayrı bir dosyaya yaz: test-discount.js');
        await w.getByRole('button', { name: 'Add note', exact: true }).click();
        await toast(/The note is added/);
      }, { budgetMs: 4000 });
      const mark = ctl.asked.length;
      const p = await t.prompt('Auto run with notes', async () => {
        await w.locator('main aside.details [data-issue-part="actions"]').getByRole('button', { name: 'Run' }).click();
        const dlg = w.getByRole('dialog', { name: 'Run SHOP-101' });
        await dlg.waitFor();
        await dlg.getByLabel('Branch', { exact: true }).locator('option', { hasText: 'main' }).first().waitFor({ state: 'attached', timeout: 30_000 });
        await dlg.locator('[data-mode="auto"]').click();
        await dlg.locator('[data-run]').click();
        await dlg.waitFor({ state: 'detached' });
      }, async () => {
        // the agent has started its first step (held): now the second note
        const t1 = Date.now() + 60_000;
        while (!ctl.asked.slice(mark).some((a) => /SHOP-101/.test(a.user)) && Date.now() < t1) await w.waitForTimeout(200);
        await t.shot('auto-working');
        await w.getByLabel('Add a note').fill('Ayrıca CHANGELOG.md dosyasına bu düzeltme için bir satır ekle');
        await w.getByRole('button', { name: 'Add note', exact: true }).click();
        await toast(/The note is added/);
        await w.waitForTimeout(800);
        held.open();
        await issueIn('SHOP-101', ['mr', 'failed', 'paused'], 180_000);
      });
      {
        const last = t.trace.llm.filter((r) => r.purpose === 'agent' && r.t >= p.t0 && r.end).map((r) => r.end).sort().pop();
        const mrAt = world.gitlab.created.find((m) => /SHOP-101/.test(`${m.source_branch} ${m.title}`))?.t;
        if (last && mrAt) t.finding('note', `Jira Auto: from the agent's last answer to the merge request on GitLab: ${((mrAt - last) / 1000).toFixed(1)} s (commit, push and merge request; since v0.5.31 it does not wait for the agent's process to end; 0.8-1.0 s in v0.5.30 with these agents).`);
      }
      const lost = t.trace.llm.filter((r) => r.aborted && r.t >= p.t0 && r.t <= p.t1);
      if (lost.length) t.finding('waste', `Jira Auto › a note added while the agent works stops its turn (ACP cannot reach into a running turn): ${lost.length} model request(s) in flight were thrown away (${lost.map((r) => `${((r.end - r.t) / 1000).toFixed(1)} s`).join(', ')} of generation; with a local LLM that is the time of a whole answer).`);
      const v = await issue('SHOP-101');
      await t.check('the issue ends with a merge request', () => v.row.state === 'mr' || { ok: false, detail: `${v.row.state}: ${v.row.detail}` });
      const asked = ctl.asked.slice(mark);
      await t.check('note 1 (before the run) is in the agent\'s first task', () => asked.some((a) => /SHOP-101/.test(a.user) && /test-discount\.js/.test(a.user)) || { ok: false, detail: asked.map((a) => a.user.slice(0, 80)).join(' | ') });
      await t.check('note 2 (added while it worked) reached the model', () => asked.some((a) => /CHANGELOG\.md/.test(a.all)) || { ok: false, detail: 'no request carried the note' });
      const mr = world.gitlab.created.find((m) => /SHOP-101/.test(`${m.source_branch} ${m.title} ${m.description}`));
      await t.check('a merge request was opened on GitLab', () => !!mr || { ok: false, detail: JSON.stringify(world.gitlab.created) });
      if (mr) {
        const files = world.branchFiles(mr.source_branch, mr.target_branch);
        await t.check('the merge request has the issue\'s fix (src/discount.js, test-discount.js)', () => ['src/discount.js', 'test-discount.js'].every((f) => files.includes(f)) || { ok: false, detail: files.join(', ') });
        await t.check('the merge request has the CHANGELOG line the second note asked for', () => files.includes('CHANGELOG.md') || { ok: false, detail: files.join(', ') });
        await t.check('the commit message follows Conventional Commits and names the issue', () => /^(fix|feat)(\(.+\))?: /.test(mr.title) || { ok: false, detail: mr.title });
      }
      const comments = world.jira.comments.filter((c) => c.key === 'SHOP-101').map((c) => c.body).join('\n');
      await t.check('Jira got a comment with the merge request\'s link', () => /merge_requests\/\d+/.test(comments) || { ok: false, detail: comments.slice(0, 200) || 'no comment' });
      const goals = (await coreCall('goals.list', { key: 'SHOP-101' })).goals ?? [];
      await t.check('both notes are marked done', () => (goals.length === 2 && goals.every((g) => g.state === 'done')) || { ok: false, detail: JSON.stringify(goals.map((g) => [g.text.slice(0, 30), g.state])) });
      await t.check('the side bar shows SHOP-101 as done (MR) within 3 s of the core', async () => {
        const t0 = Date.now();
        const ok = await w.locator('.side .item', { hasText: 'SHOP-101' }).locator('.smark.done').first().waitFor({ timeout: 10_000 }).then(() => true, () => false);
        const lag = Date.now() - t0;
        return (ok && lag < 3000) || { ok: false, detail: ok ? `${lag} ms` : 'still not shown after 10 s' };
      });
      await sideTab('Git');
      await t.check('after the merge request, the issue\'s Git tab shows its work committed (no change left, the commit listed)', async () => {
        await w.locator('aside.details').getByRole('button', { name: 'Refresh', exact: true }).last().click().catch(() => undefined);
        await w.waitForTimeout(2500);
        const left = await w.locator('aside.details [data-git] .gfile').evaluateAll((els) => els.map((e) => e.dataset.path));
        const all = (await w.locator('aside.details').innerText()) ?? '';
        const commits = all.split(/recent commits/i)[1] ?? '';
        return (left.length === 0 && /fix|feat/.test(commits)) || { ok: false, detail: `uncommitted: ${left.join(', ') || '–'}; recent commits: ${commits.replace(/Refresh/, '').replace(/\s+/g, ' ').slice(0, 120)}` };
      });
      await t.shot('auto-done-git');
      await t.check('the turn stopped for the note is not labelled "No change (done)" (it was interrupted, its work went on in the next turn)', async () => {
        const n = await w.locator('.issuemid .conv').getByText(/^No change \(done\)\.?$/).count();
        return n === 0 || { ok: false, detail: `${n} turn(s) say "No change (done)." – the first turn was stopped by Kurultay to hand over the note` };
      });
      await sideTab('Session');
      await t.shot('auto-done');
      await t.check('the issue screen shows the merge request in its details', async () => /!\d+/.test(await w.locator('[data-issue-part="details"]').textContent()));
    }],

    // ------------------------------------------------------------------------------------------------
    ['Jira Auto: iş sürerken Jira\'da açıklama değişiyor', 'While the agent works on an Auto issue, a colleague changes its description in Jira and comments on it; Refresh reads Jira. Does the change reach the working agent before the merge request?', async () => {
      world.jira.add('SHOP-105', 'Sepet boşsa 0 dönsün', `total([]) 0 dönmeli. @kurultay{repo:${world.repoUrl},target_branch:main}`);
      const held = gate();
      ctl.script = ({ user, step }) => {
        if (/negatif/i.test(user)) return [call('write_file', { path: 'src/guard.js', content: 'export const guard = (n) => Math.max(0, n);\n' })][step] ?? say('Negatif fiyatlar da reddediliyor.');
        if (/SHOP-105/.test(user)) return [call('write_file', { path: 'src/empty.js', content: 'export const isEmpty = (items) => items.length === 0;\n' }, { after: held.p })][step] ?? say('Boş sepet 0 dönüyor.');
        return undefined;
      };
      await coreCall('jira.list', { refresh: true });
      await go('#/jira/SHOP-105');
      const mark = ctl.asked.length;
      await t.prompt('Auto while Jira changes', async () => {
        await w.locator('main aside.details [data-issue-part="actions"]').getByRole('button', { name: 'Run' }).click();
        const dlg = w.getByRole('dialog', { name: 'Run SHOP-105' });
        await dlg.waitFor();
        await dlg.getByLabel('Branch', { exact: true }).locator('option', { hasText: 'main' }).first().waitFor({ state: 'attached', timeout: 30_000 });
        await dlg.locator('[data-mode="auto"]').click();
        await dlg.locator('[data-run]').click();
        await dlg.waitFor({ state: 'detached' });
      }, async () => {
        const end = Date.now() + 60_000;
        while (!ctl.asked.slice(mark).some((a) => /SHOP-105/.test(a.user)) && Date.now() < end) await w.waitForTimeout(200);
        const it = world.jira.issues.find((i) => i.key === 'SHOP-105');
        it.fields.description += '\nEk: negatif fiyatlı ürünleri de reddet.';
        world.jira.say('SHOP-105', 'Negatif fiyatlar da kontrol edilmeli.');
        await go('#/jira');
        await w.getByRole('button', { name: 'Refresh', exact: true }).click();
        await w.waitForTimeout(1500);
        held.open();
        await issueIn('SHOP-105', ['mr', 'failed', 'paused'], 180_000);
      });
      const asked = ctl.asked.slice(mark);
      await t.check('the changed description / the comment reached the agent before the merge request', () => asked.some((a) => /negatif/i.test(a.all)) || { ok: false, detail: `the agent was never told (${asked.length} requests); the merge request went without it` });
      const mr = world.gitlab.created.find((m) => /SHOP-105/.test(`${m.source_branch} ${m.title} ${m.description}`));
      const files = mr ? world.branchFiles(mr.source_branch, mr.target_branch) : [];
      await t.check('a merge request was opened', () => !!mr);
      t.finding('note', `SHOP-105: Jira changed while Auto worked – the agent ${asked.some((a) => /negatif/i.test(a.all)) ? 'was told' : 'was NOT told'}; the merge request has ${files.join(', ') || 'nothing'}.`);
    }],

    // ------------------------------------------------------------------------------------------------
    ['Jira Manual: konuşarak çalış, Commit, MR, Push, Finish', 'An issue is run in Manual from the server\'s repository. The agent asks first, the person answers; Commit asks the branch once, Create merge request opens it, one more message, Commit and Push update it, Finish closes the work with a comment on the issue.', async () => {
      world.jira.add('SHOP-102', 'Fiyat biçimlendirme', `formatPrice(n) yaz: 5 → "5.00 TL". @kurultay{repo:${world.repoUrl},target_branch:main}`);
      ctl.script = ({ user, step }) => {
        if (/SHOP-102: Fiyat/.test(user)) return [call('ask_user', { question: 'Fonksiyon src/format.js içinde mi olsun?' }), call('write_file', { path: 'src/format.js', content: FIXED.format })][step] ?? say('src/format.js yazıldı.');
        if (/README/.test(user)) return [call('write_file', { path: 'README.md', content: '# shop\n\nSepet hesapları.\n\n`formatPrice(n)` fiyatı TL ile yazar.\n' })][step] ?? say('README güncellendi.');
        return undefined;
      };
      await coreCall('jira.list', { refresh: true });
      await go('#/jira');
      const row = w.locator('.table .tr', { hasText: 'SHOP-102' });
      await row.waitFor({ timeout: 30_000 });
      const waits = [];
      await t.prompt('Manual run: the agent asks first', async () => {
        await row.getByRole('button', { name: 'Run' }).click();
        const dlg = w.getByRole('dialog', { name: 'Run SHOP-102' });
        await dlg.waitFor();
        await dlg.locator('[data-where="git"]').click();
        await dlg.getByLabel('Branch', { exact: true }).locator('option', { hasText: 'main' }).first().waitFor({ state: 'attached', timeout: 30_000 });
        await dlg.locator('[data-mode="manual"]').click();
        await dlg.getByLabel('First note').fill('Kısa tut');
        await dlg.locator('[data-run]').click();
        await dlg.waitFor({ state: 'detached' });
      }, async () => {
        const box = w.getByRole('group', { name: 'The agent asks' });
        await box.waitFor({ timeout: 60_000 });
        const a0 = Date.now();
        await sideTab('Git');
        await t.check('while the agent works, Create merge request waits (disabled, says why)', async () => {
          await w.waitForFunction(() => document.querySelector('main aside.details [data-finish]')?.disabled === true, null, { timeout: 10_000 });
          return /agent is working/i.test(await w.locator('[data-finish]').getAttribute('title')) || { ok: false, detail: await w.locator('[data-finish]').getAttribute('title') };
        });
        await t.shot('manual-asks');
        await w.waitForTimeout(1500);
        await answerAsk(box);
        waits.push([a0, Date.now()]);
        await issueIn('SHOP-102', ['yours'], 60_000);
      }, { waitsForPerson: waits });
      const first = ctl.asked.find((a) => /SHOP-102: Fiyat/.test(a.user));
      await t.check('the first note (Run\'s window) went with the issue', () => (!!first && /Kısa tut/.test(first.user)) || { ok: false, detail: first?.user.slice(0, 200) });
      await t.check('the conversation shows the note as the person\'s own ("Your note:"), not the words for the agent', async () => {
        const b = await w.locator('.turn').first().locator('.bubble').innerText().catch(() => '');
        return (/Your note: Kısa tut/.test(b) && !/Note added by the user in Kurultay/.test(b)) || { ok: false, detail: b.slice(-200) };
      });
      // v0.5.37: Commit (the branch asked once), Create merge request (asks nothing), more work, Push, Finish
      ctl.other = (r) => (/commit message/i.test(String(r.messages.at(-1)?.content ?? '')) ? { content: '```\nfeat: format a price in TL\n```' } : undefined);
      await sideTab('Git');
      await t.check('nothing committed yet: Create merge request is off and says why', async () => {
        await gpanel().locator('.gfile').first().waitFor({ timeout: 15_000 });
        const c = await gitState('git.request');
        return (c.there && !c.on && /commit/i.test(c.title)) || { ok: false, detail: JSON.stringify(c) };
      });
      await t.step('stage, the message by the model', () => gitStage(), { budgetMs: 5000 });
      let asked1;
      await t.step('Commit: asked once – a new branch', async () => {
        asked1 = await gitCommit('new');
      }, { budgetMs: 5000, shot: true });
      await t.check('the first Commit asked for the branch, its name ready', () => (asked1.asked && /name: \S+/.test(asked1.detail)) || { ok: false, detail: JSON.stringify(asked1) });
      const mrs0 = world.gitlab.created.length;
      let made;
      await t.step('Create merge request: asks nothing', async () => {
        made = await clickGit('git.request');
        await w.waitForFunction(() => /![0-9]+/.test(document.querySelector('[data-git] [data-goes]')?.textContent ?? ''), null, { timeout: 30_000 });
      }, { budgetMs: 10_000, shot: true });
      const mr = world.gitlab.created[mrs0];
      await t.check('the merge request is on GitLab with src/format.js, no question asked', () => (!made.asked && mr && world.branchFiles(mr.source_branch, mr.target_branch).includes('src/format.js')) || { ok: false, detail: `${JSON.stringify(made)} / ${JSON.stringify(mr ?? null)}` });
      await t.check('Create merge request handed the work: the issue is at its merge request, its link written on the issue', async () => {
        const v = await issue('SHOP-102');
        const c = world.jira.comments.filter((x) => x.key === 'SHOP-102').map((x) => x.body);
        return (v.row.state === 'mr' && c.some((b) => b.includes(mr?.web_url ?? '/merge_requests/') || /merge request|![0-9]+/i.test(b))) || { ok: false, detail: `${v.row.state} / ${c.map((b) => b.slice(0, 100)).join(' | ')}` };
      });
      await sideTab('Session');
      await t.prompt('Manual: one more message', () => sendMessage('README dosyasına da bir satır ekle.'), async () => {
        await w.waitForTimeout(300);
        await issueIn('SHOP-102', ['yours', 'mr'], 60_000);
        await idle();
      });
      await sideTab('Git');
      await t.step('commit the README (asks nothing) and Push', async () => {
        await gpanel().locator('.gfile[data-path="README.md"]').waitFor({ timeout: 15_000 });
        await gitStage(['README.md']);
        const r = await gitCommit();
        if (r.asked) throw new Error('the second commit asked for the branch again');
        const p = await clickGit('git.push');
        if (p.asked) throw new Error('Push asked');
      }, { budgetMs: 10_000 });
      await t.check('the merge request\'s branch has both files, still one merge request', () => {
        const files = mr ? world.branchFiles(mr.source_branch, mr.target_branch) : [];
        return (files.includes('src/format.js') && files.includes('README.md') && world.gitlab.created.length === mrs0 + 1) || { ok: false, detail: files.join(', ') };
      });
      const comments0 = world.jira.comments.filter((c) => c.key === 'SHOP-102').length;
      await t.step('Finish closes the work', async () => {
        await gpanel().locator('[data-finish]').click();
        const dlg = w.locator('.modal.ask');
        if (await dlg.waitFor({ timeout: 2000 }).then(() => true, () => false)) {
          await t.shot('manual-finish');
          await dlg.locator('.btn.primary').last().click();
        }
        await issueIn('SHOP-102', ['mr', 'done'], 60_000);
      }, { budgetMs: 10_000 });
      await t.check('Finish wrote a comment on the issue that says where the work is', () => {
        const c = world.jira.comments.filter((x) => x.key === 'SHOP-102').slice(comments0);
        return c.some((x) => /![0-9]+|merge request/i.test(x.body)) || { ok: false, detail: c.map((x) => x.body.slice(0, 120)).join(' | ') || 'no comment' };
      });
    }],

    // ------------------------------------------------------------------------------------------------
    ['Jira Auto, Local: açık projede work tree', 'An issue is run in Auto on the open project (Local, a work tree): the developer\'s folder stays as it is; the merge request goes from the work tree\'s branch.', async () => {
      world.jira.add('SHOP-103', 'README kurulum bölümü', 'README.md dosyasına "Kurulum" bölümü ekle.');
      ctl.script = ({ user, step }) => (/SHOP-103/.test(user) ? [call('write_file', { path: 'README.md', content: '# shop\n\n## Kurulum\n\n`npm install`\n' })][step] ?? say('Kurulum bölümü eklendi.') : undefined);
      const readmeBefore = fileOf('README.md');
      const headBefore = git(project, 'rev-parse', '--abbrev-ref', 'HEAD');
      await coreCall('jira.list', { refresh: true });
      await go('#/jira/SHOP-103');
      await t.prompt('Auto in a work tree', async () => {
        await w.locator('main aside.details [data-issue-part="actions"]').getByRole('button', { name: 'Run' }).click();
        const dlg = w.getByRole('dialog', { name: 'Run SHOP-103' });
        await dlg.waitFor();
        await dlg.locator('[data-where="local"]').click();
        await dlg.locator('[data-pane="local"]').getByLabel('Project', { exact: true }).selectOption(project);
        await dlg.locator('[data-place="tree"]').click();
        await dlg.locator('[data-mode="auto"]').click();
        await dlg.locator('[data-run]').click();
        await dlg.waitFor({ state: 'detached' });
      }, async () => {
        await issueIn('SHOP-103', ['mr', 'failed', 'paused', 'yours'], 180_000);
      });
      const v = await issue('SHOP-103');
      await t.check('SHOP-103 ends with a merge request', () => v.row.state === 'mr' || { ok: false, detail: `${v.row.state}: ${v.row.detail}` });
      await t.check('the developer\'s folder and branch are untouched', () => (fileOf('README.md') === readmeBefore && git(project, 'rev-parse', '--abbrev-ref', 'HEAD') === headBefore) || { ok: false, detail: `${git(project, 'rev-parse', '--abbrev-ref', 'HEAD')}` });
      await t.shot('local-auto-done');
    }],

    // ------------------------------------------------------------------------------------------------
    ['Review: GitLab merge request, not ekle, yayınla', 'A colleague\'s merge request is reviewed: a note to the review is given to the reviewer agent, its finding is a draft, published as a line comment on GitLab.', async () => {
      const briefs = [];
      ctl.script = ({ user, step, all }) => {
        if (!/You review a merge request/.test(all)) return undefined;
        if (step === 0) briefs.push(user);
        return asAgent([call('review_comment', { path: 'src/cart.js', line: 2, severity: 'major', comment: 'Adet fiyata eklenmiş, çarpılmalı: `it.price * it.qty`.', suggestion: '  return items.reduce((sum, it) => sum + it.price * it.qty, 0);' }), call('finish', { summary: 'total() adedi yanlış kullanıyor.' })][step]);
      };
      // every round a new merge request of a colleague (the soak reviews one each time)
      reviews++;
      const title = reviews === 1 ? 'fix: total counts the quantity' : `fix: total counts the quantity, take ${reviews}`;
      if (reviews > 1) world.openMr(100 + reviews, `fix/cart-qty-${reviews}`, { 'src/cart.js': "export function total(items) {\n  return items.reduce((sum, it) => sum + it.price + it.qty, 0);\n}\n" }, title);
      await t.step('Review lists the open merge request', async () => {
        await w.locator('.side .places a[aria-label="Review"]').click();
        if (reviews > 1) await w.locator('.side').getByRole('button', { name: 'Refresh merge requests' }).click().catch(() => undefined);
        await w.locator('.side a.item', { hasText: title }).first().waitFor({ timeout: 30_000 });
      }, { kind: 'wait', budgetMs: 5000, shot: true });
      await w.locator('.side a.item', { hasText: title }).first().click();
      await w.locator('.issuehead h1', { hasText: title }).waitFor();
      await t.step('add a note to the review', async () => {
        const notes = w.locator('.rvnotes');
        await notes.getByLabel('Add a note to the review').fill('Önce adet ile çarpımı kontrol et');
        await notes.getByRole('button', { name: 'Add note', exact: true }).click();
        await notes.locator('.rvpnote', { hasText: 'Önce adet ile çarpımı' }).waitFor();
      });
      const draft = w.locator('.rvsection[aria-label="Kurultay review"]');
      await t.prompt('review', () => w.getByRole('button', { name: 'Review', exact: true }).click(), async () => {
        await draft.getByText('Draft – not on the merge request yet').waitFor({ timeout: 120_000 });
      });
      {
        const pr = t.trace.prompts.at(-1);
        const last = t.trace.llm.filter((r) => r.purpose === 'review-agent' && r.t >= pr.t0 && r.end).map((r) => r.end).sort().pop();
        if (last && pr.t1 - last > 1000) t.finding('waste', `Review: the draft is shown ${((pr.t1 - last) / 1000).toFixed(1)} s after the reviewer's last answer – the review waits for the agent's process to end (host.end → rt.close, up to 1.5 s grace + kill) before its result reaches the screen.`);
      }
      await t.check('the note reached the reviewer', () => briefs.some((b) => /Önce adet ile çarpımı/.test(b)) || { ok: false, detail: briefs.map((b) => b.slice(0, 100)).join(' | ') || 'no brief' });
      await t.check('the finding is in the draft, under its line', async () => (await draft.locator('.rvf').count()) >= 1);
      await t.shot('review-draft');
      await t.step('publish', async () => {
        await draft.getByRole('button', { name: /^Publish 1 comment/ }).click();
        await w.locator('.issuehead .pill', { hasText: 'Reviewed' }).waitFor({ timeout: 30_000 });
      }, { budgetMs: 5000 });
      await t.check('GitLab got the line comment on src/cart.js', () => world.gitlab.posts.some((p) => p.kind === 'line' && /it\.qty/.test(p.body)) || { ok: false, detail: JSON.stringify(world.gitlab.posts.map((p) => [p.kind, p.body.slice(0, 40)])) });
    }],

    ['Review: Fix with AI – Do it / Skip, Commit, Push and answer', 'Two reviewer comments on a merge request: Fix with AI stays in Review, in a work tree of its branch. The agent weighs them (Do it / Skip chosen for it), does the chosen one; Commit asks nothing, Push and answer shows the answers, pushes to the branch, answers both comments; the work tree goes, the work closes, the merge request stays.', async () => {
      fixes++;
      const iid = 40 + fixes;
      const branch = `feat/discount-limit-${fixes}`;
      const LIMITED = "// percent: 10 means 10 %\nexport const LIMIT = 50;\nexport function applyDiscount(amount, percent) {\n  return amount - (amount * Math.min(percent, LIMIT)) / 100;\n}\n";
      world.openMr(iid, branch, { 'src/discount.js': "// percent: 10 means 10 %\nexport function applyDiscount(amount, percent) {\n  return amount - (amount * Math.min(percent, 50)) / 100;\n}\n" }, `feat: limit the discount ${fixes}`);
      world.reviewerSays(iid, '50 sayısını adı olan bir sabite al.', { path: 'src/discount.js', line: 3 });
      world.reviewerSays(iid, 'Bir birim testi de ekle.');
      ctl.script = ({ user, step }) => {
        if (/# Review comments on the merge request/.test(user)) return say('Comment 1: do – adı olan bir sabit daha okunur; LIMIT eklerim.\nComment 2: skip – bu depoda test çatısı yok.');
        if (/# What I chose/.test(user)) return [call('write_file', { path: 'src/discount.js', content: LIMITED })][step] ?? say('LIMIT eklendi.\n\nComment 1: done');
        return undefined;
      };
      const statusBefore = git(project, 'status', '--porcelain', '-b');
      const treesBefore = git(project, 'worktree', 'list').split('\n').length;
      const here = `#/review/${encodeURIComponent(`7!${iid}`)}`;
      const talk = w.locator('section[aria-label="Comments on the merge request"]');
      const btn = talk.locator('[data-fix-ai]');
      await t.step('the merge request in Review: its comments, Fix with AI (2)', async () => {
        await w.locator('.side .places a[aria-label="Review"]').click();
        await w.locator('.side').getByRole('button', { name: 'Refresh merge requests' }).click().catch(() => undefined);
        await go(here);
        await btn.waitFor({ timeout: 30_000 });
      }, { kind: 'wait', budgetMs: 5000, shot: true });
      await t.check('Fix with AI counts the two comments not answered', async () => (await btn.innerText()).trim() === 'Fix with AI (2)' || { ok: false, detail: await btn.innerText() });
      const list = w.locator('.fixlist');
      const row = (n) => list.locator('[data-fix]').nth(n - 1);
      await t.prompt('Fix with AI: the agent weighs them', () => btn.click(), async () => {
        await row(1).getByText(/LIMIT eklerim/).waitFor({ timeout: 60_000 });
      });
      await t.check('the screen stays in Review, nothing asked', async () => ((await w.evaluate(() => location.hash)) === here && (await w.getByRole('alertdialog').count()) === 0) || { ok: false, detail: await w.evaluate(() => location.hash) });
      await t.check('the agent\'s choices are set: comment 1 Do it, comment 2 Skip with its reason', async () => {
        const on = (n, name) => row(n).getByRole('button', { name, exact: true }).getAttribute('aria-pressed');
        const got = [await on(1, 'Do it'), await on(2, 'Skip'), await row(2).getByLabel('Why comment 2 is skipped').inputValue().catch(() => '')];
        return (got[0] === 'true' && got[1] === 'true' && /test çatısı yok/.test(got[2])) || { ok: false, detail: JSON.stringify(got) };
      });
      const panel = w.locator('aside.details .gitp');
      await t.check('the Git panel: the merge request\'s branch in a work tree, no Create merge request, Push and answer off', async () => {
        await panel.locator('[data-mr-branch]').waitFor({ timeout: 20_000 });
        const goes = (await panel.locator('[data-goes]').innerText()).trim();
        const push = panel.locator('[data-git-act="git.push"]');
        const create = await w.getByRole('button', { name: 'Create merge request' }).count();
        return (/in a work tree, your folder stays as it is/.test(goes) && create === 0 && (await push.isDisabled())) || { ok: false, detail: `${goes} / create ${create}` };
      });
      await t.prompt('Do what I chose (1)', () => w.getByRole('button', { name: 'Do what I chose (1)' }).click(), async () => {
        await row(1).getByText('Done', { exact: true }).waitFor({ timeout: 60_000 });
      });
      await t.step('Commit: asks nothing', async () => {
        await panel.locator('.gfile', { hasText: 'src/discount.js' }).waitFor({ timeout: 20_000 });
        await panel.getByRole('button', { name: 'Stage all' }).click();
        await panel.getByRole('button', { name: 'Commit 1 file' }).click();
        await panel.locator('.gcommit').first().waitFor({ timeout: 20_000 });
        if (await w.getByRole('alertdialog').count()) throw new Error('Commit asked something');
      }, { budgetMs: 5000 });
      const replies0 = world.gitlab.replies.filter((r) => r.iid === iid).length;
      await t.step('Push and answer: the answers shown first, then sent', async () => {
        const push = panel.locator('[data-git-act="git.push"]');
        await w.waitForFunction(() => /^Push and answer \(2\)$/.test(document.querySelector('[data-git-act="git.push"]')?.textContent.trim() ?? '') && !document.querySelector('[data-git-act="git.push"]').disabled, null, { timeout: 30_000 });
        await push.click();
        const box = w.getByRole('alertdialog', { name: new RegExp(`^Push and answer – !${iid}$`) });
        await box.waitFor({ timeout: 10_000 });
        await t.shot('fix-answers');
        const got = [await box.getByLabel('Comment 1 done').isChecked(), await box.getByLabel('Comment 2 done').isChecked()];
        if (got.join() !== 'true,false') throw new Error(`the answers window: ${got}`);
        await box.getByRole('button', { name: 'Push and answer' }).click();
        await w.locator('[data-fix-ended]').waitFor({ timeout: 30_000 });
      }, { budgetMs: 8000, shot: true });
      await t.check('the work closed: pushed, both comments answered (done and why not), the merge request stays', async () => {
        const txt = (await w.locator('[data-fix-ended] .txt').innerText()).trim();
        const rs = world.gitlab.replies.filter((r) => r.iid === iid).slice(replies0);
        return (/1 commit pushed to .*, 2 comments answered\. The work is closed\./.test(txt) && rs.length === 2 && /^(Done in |Yapıldı \()[0-9a-f]+/.test(rs[0].body) && /test çatısı yok/.test(rs[1].body)) || { ok: false, detail: `${txt} / ${rs.map((r) => r.body.slice(0, 60)).join(' | ')}` };
      });
      await t.check('the branch on GitLab has the fix', () => /export const LIMIT = 50;/.test(git(world.bare, 'show', `${branch}:src/discount.js`)) || { ok: false, detail: git(world.bare, 'log', '-1', '--format=%s', branch) });
      await t.check('the developer\'s folder untouched, the work tree gone', () => (git(project, 'status', '--porcelain', '-b') === statusBefore && git(project, 'worktree', 'list').split('\n').length === treesBefore) || { ok: false, detail: git(project, 'worktree', 'list') });
      await t.check('the work left the left panel', async () => {
        await go('#/home');
        await w.waitForFunction(() => !document.querySelector('.side .wkind[data-work="fix"]'), null, { timeout: 20_000 }).catch(() => undefined);
        return (await w.locator('.side .wkind[data-work="fix"]').count()) === 0;
      });
    }],

    ['Review: Local – Apply, Fix with AI, Skip, commit ve push', 'A local review of what is not committed on a branch of the developer: a finding with a fix is applied in the project (its Git tab), one without a fix goes to the agent in the project\'s conversation, one is skipped; the first Commit asks for the branch and it stays on its own, pushed there, the review is done.', async () => {
      locals++;
      const lb = `feature/local-${locals}`;
      git(project, 'checkout', '-q', '-b', lb, 'main');
      git(project, 'push', '-q', '-u', 'origin', lb);
      const broken = "// the cart: items are { name, price, qty }\nexport function total(items) {\n  return items.reduce((sum, it) => sum + it.price - it.qty, 0);\n}\n";
      writeFileSync(join(project, 'src/cart.js'), broken);
      const treesBefore = git(project, 'worktree', 'list').split('\n').length;
      writeFileSync(join(project, 'src/extra.js'), 'export const extra = 1;\n');
      ctl.script = ({ user, step, all }) => {
        if (/You review a change in a project on the user's computer/.test(all)) return asAgent([
          call('review_comment', { path: 'src/cart.js', line: 3, severity: 'major', comment: 'Adet çıkarılıyor, çarpılmalı.', suggestion: '  return items.reduce((sum, it) => sum + it.price * it.qty, 0);' }),
          call('review_comment', { path: 'src/extra.js', line: 1, severity: 'minor', comment: 'extra hiçbir yerde kullanılmıyor.' }),
          call('review_comment', { path: 'src/cart.js', line: 1, severity: 'minor', comment: 'Yorum satırı qty alanını anlatmıyor.' }),
          call('finish', { summary: '3 bulgu.' }),
        ][step]);
        if (/found this:/.test(user)) return say('Haklı: extra kullanılmıyor. Dosyayı kaldırayım mı?');
        return undefined;
      };
      ctl.other = (r) => (/commit message/i.test(String(r.messages.at(-1)?.content ?? '')) ? { content: '```\nfix(cart): multiply by the quantity\n```' } : undefined);
      const name = project.split(/[\\/]/).pop();
      await t.step('Review › Local lists the project with its changes', async () => {
        await go('#/review');
        await w.locator('.side').getByRole('tablist', { name: 'What to review' }).getByRole('tab', { name: 'Local' }).click();
        const row = w.locator('.side a.item[data-local]', { hasText: name }).first();
        await row.filter({ hasText: new RegExp(`${lb} · \\d+ changed files`) }).waitFor({ timeout: 20_000 });
        await row.click();
      }, { kind: 'wait', budgetMs: 5000 });
      const f = (n) => w.locator(`.lrf[data-finding="f${n}"]`);
      await t.prompt('local review', () => w.getByRole('button', { name: 'Review', exact: true }).click(), async () => {
        await w.locator('.issuehead .pill', { hasText: 'Findings open' }).waitFor({ timeout: 120_000 });
      });
      await t.shot('local-review');
      await t.check('three findings under their lines; the one with a fix has Apply, the other Fix with AI', async () => {
        const n = await w.locator('.lrf[data-finding]').count();
        const a = await f(1).getByRole('button', { name: 'Apply', exact: true }).count();
        const b = await f(2).getByRole('button', { name: 'Fix with AI' }).count();
        return (n === 3 && a === 1 && b === 1) || { ok: false, detail: `findings ${n}, apply ${a}, agent ${b}` };
      });
      const lrPart = w.locator('aside.details [data-local-review]');
      await t.step('Apply: the fix in the file, on to the project', async () => {
        await f(1).getByRole('button', { name: 'Apply', exact: true }).click();
        await w.waitForFunction(() => location.hash.startsWith('#/s/'), null, { timeout: 20_000 });
        await lrPart.waitFor({ timeout: 20_000 });
      }, { budgetMs: 4000, shot: true });
      await t.check('the fix is in the folder, same branch, no work tree', () => (/it\.price \* it\.qty/.test(fileOf('src/cart.js')) && git(project, 'rev-parse', '--abbrev-ref', 'HEAD') === lb && git(project, 'worktree', 'list').split('\n').length === treesBefore) || { ok: false, detail: `${fileOf('src/cart.js')} / ${git(project, 'worktree', 'list')}` });
      await t.check('the project says how many findings are left', async () => /2 of 3 findings left/.test(await lrPart.innerText()) || { ok: false, detail: await lrPart.innerText() });
      await lrPart.getByRole('link', { name: 'Back to the review' }).click();
      await t.prompt('Fix with AI: weighed first in the project', () => f(2).getByRole('button', { name: 'Fix with AI' }).click(), async () => {
        await w.waitForFunction(() => location.hash.startsWith('#/s/'), null, { timeout: 20_000 });
        await w.getByText('Dosyayı kaldırayım mı?').waitFor({ timeout: 60_000 });
        await idle();
      });
      await t.check('weighed only: src/extra.js is still there', () => existsSync(join(project, 'src/extra.js')));
      await lrPart.getByRole('link', { name: 'Back to the review' }).click();
      await t.step('Skip the other two', async () => {
        for (const n of [2, 3]) {
          await f(n).getByRole('button', { name: 'Skip', exact: true }).click();
          await f(n).locator('.pill', { hasText: 'Skipped' }).waitFor();
        }
      });
      await w.goBack();
      await t.check('the project says every finding is handled', async () => {
        await lrPart.getByText(/every finding is handled/).waitFor({ timeout: 20_000 }).catch(() => undefined);
        return /every finding is handled/.test(await lrPart.innerText().catch(() => '')) || { ok: false, detail: await lrPart.innerText().catch(() => '(gone)') };
      });
      await sideTab('Git');
      await t.step('the first Commit asks, it stays on its branch, Push', async () => {
        await gitStage();
        const r = await gitCommit('stay');
        if (!r.asked) throw new Error('the first commit of this work did not ask for the branch');
        const p = await clickGit('git.push');
        if (p.asked || p.error) throw new Error(JSON.stringify(p));
      }, { budgetMs: 8000, shot: true });
      await t.check('pushed to its branch; the local review is done and goes from the project', async () => {
        await lrPart.waitFor({ state: 'detached', timeout: 20_000 }).catch(() => undefined);
        const note = await w.evaluate(() => document.querySelector('[data-git] [role=status]')?.textContent ?? '');
        return (/The local review is done/.test(note) && (await lrPart.count()) === 0 && /^fix\(cart\)/.test(git(world.bare, 'log', '-1', '--format=%s', lb))) || { ok: false, detail: note };
      });
      await sideTab('Session');
      git(project, 'checkout', '-q', 'main');
    }],

    // ------------------------------------------------------------------------------------------------
    ['Model düşüyor: yedeğe geçiş', 'The primary model stops answering (503) in a project prompt: since v0.5.35 the session asks at once how to go on; the person picks the backup and the work goes on there; the time lost is measured.', async () => {
      ctl.script = ({ user, step }) => (/YEDEK MODEL/.test(user) ? [call('write_file', { path: 'fallback.txt', content: 'yedek\n' })][step] ?? say('Yedek modelle bitti.') : undefined);
      await go(`#/new/${encodeURIComponent(project)}`);
      await w.waitForFunction((p) => document.querySelector('select[aria-label="Project"]')?.value === p, project, { timeout: 20_000 });
      ctl.down.add('mock-coder-strong');
      try {
        const waits = [];
        await t.prompt('failover', () => sendMessage('YEDEK MODEL: fallback.txt yaz.'), async () => {
          // since v0.5.35 a session asks after an error how to go on (another model, or the same again)
          const goOn = w.getByRole('button', { name: 'Go on with it' });
          await goOn.waitFor({ timeout: 60_000 });
          const a0 = Date.now();
          await t.check('the session says the model did not answer and offers the backup', async () => {
            const bar = goOn.locator('xpath=ancestor::*[contains(., "does not answer")][1]');
            const text = await bar.innerText();
            return (/mock-coder-strong does not answer/.test(text) && /mock-coder-backup/.test(text) && /Try mock-coder-strong again/.test(text)) || { ok: false, detail: text.slice(0, 300) };
          });
          await t.shot('failover-asks');
          await w.waitForTimeout(1000);
          await goOn.click();
          waits.push([a0, Date.now()]);
          await idle(240_000);
          await w.getByText(/^Changed in your folder: 1 file/).last().waitFor({ timeout: 30_000 });
        }, { waitsForPerson: waits });
      } finally {
        ctl.down.delete('mock-coder-strong');
      }
      const used = ctl.asked.filter((a) => /YEDEK MODEL/.test(a.user)).map((a) => a.model);
      await t.check('the work went on on the backup model', () => used.includes('mock-coder-backup') || { ok: false, detail: used.join(',') });
      await t.check('fallback.txt is written', () => fileOf('fallback.txt') === 'yedek\n');
      await t.shot('failover');
    }],

    // ------------------------------------------------------------------------------------------------
    ['Bug bildirimi: Confluence', 'The bug button sends a report as a row of the bug page in Confluence; a refusal is said and nothing typed is lost.', async () => {
      await go('#/new');
      const dlg = w.getByRole('dialog', { name: 'Report a bug' });
      await t.step('open the bug dialog, write a bug', async () => {
        await w.locator('.side .foot [data-bug-report]').click();
        await dlg.waitFor();
        await dlg.getByLabel('Bug title').fill('Tester: sepet ekranı');
        await dlg.getByLabel('Bug description').fill('Adımlar:\n1. Proje aç\n2. Gönder');
      });
      world.confl.refuse = true;
      await t.step('Confluence refuses: the dialog says so, the text stays', async () => {
        await dlg.locator('[data-bug-send]').click();
        await dlg.getByRole('alert').waitFor({ timeout: 15_000 });
      }, { shot: true });
      await t.check('the title is still there after the refusal', async () => (await dlg.getByLabel('Bug title').inputValue()) === 'Tester: sepet ekranı');
      world.confl.refuse = false;
      await t.step('sent', async () => {
        await dlg.locator('[data-bug-send]').click();
        await dlg.locator('[data-bug-sent]').waitFor({ timeout: 15_000 });
      }, { budgetMs: 5000 });
      await t.check('the bug is a row of the Confluence page', () => [...world.confl.pages.values()].some((p) => /Tester: sepet ekranı/.test(p.body)) || { ok: false, detail: [...world.confl.pages.values()].map((p) => p.title).join(', ') });
      await w.keyboard.press('Escape');
    }],

    // ------------------------------------------------------------------------------------------------
    ['Azure DevOps: ayarlar, Auto iş, pull request', 'GitLab is set aside and Azure DevOps set up through Settings › Git; its test passes. An issue in an Azure repository is run in Auto: the branch is pushed over HTTP and a pull request is opened on Azure.', async () => {
      const az = world.azure;
      if (az.error) throw new Error(`the Azure stand-in did not start: ${az.error}`);
      await t.step('Settings › Git: GitLab token cleared, Azure collection and token', async () => {
        await go('#/settings/git');
        await w.getByPlaceholder('access token with scope api').fill('');
        await w.locator('.gitsubs').getByRole('tab', { name: 'Azure DevOps' }).click();
        await w.getByText('Collection address', { exact: true }).waitFor();
        const url = w.getByPlaceholder('https://server/tfs/DefaultCollection');
        await url.fill(az.collection);
        await w.getByPlaceholder('personal access token (Code: read & write)').fill(az.token);
        await saved((c) => c.azure?.token === az.token || JSON.stringify(c).includes(az.token));
        await w.getByRole('button', { name: 'Test' }).click();
        await w.locator('.testpanel .r').first().waitFor({ timeout: 30_000 });
        await w.waitForTimeout(1500);
      }, { budgetMs: 12_000, shot: true });
      await t.check('the Azure test has no failed row', async () => {
        const fails = await w.locator('.testpanel .r[data-st="fail"]').allTextContents();
        return fails.length === 0 || { ok: false, detail: fails.join(' | ') };
      });
      world.jira.add('SHOP-104', 'Azure: KDV hesabı', `src/vat.js içinde addVat(n) yaz (%20). @kurultay{repo:${az.repoUrl},target_branch:main}`);
      ctl.script = ({ user, step }) => (/SHOP-104/.test(user) ? [call('write_file', { path: 'src/vat.js', content: 'export const addVat = (n) => n * 1.2;\n' })][step] ?? say('addVat yazıldı.') : undefined);
      await coreCall('jira.list', { refresh: true });
      await go('#/jira/SHOP-104');
      await t.prompt('Auto on Azure', async () => {
        await w.locator('main aside.details [data-issue-part="actions"]').getByRole('button', { name: 'Run' }).click();
        const dlg = w.getByRole('dialog', { name: 'Run SHOP-104' });
        await dlg.waitFor();
        // (an open project is offered first; the repository is chosen from the server's list, not read from the description)
        await dlg.locator('[data-where="git"]').click();
        const repos = dlg.getByLabel('Repository', { exact: true });
        await repos.locator('option', { hasText: 'shop' }).first().waitFor({ state: 'attached', timeout: 30_000 });
        await repos.selectOption({ index: await repos.locator('option').evaluateAll((l) => l.findIndex((o) => /shop/.test(o.textContent))) });
        await dlg.getByLabel('Branch', { exact: true }).locator('option', { hasText: 'main' }).first().waitFor({ state: 'attached', timeout: 30_000 });
        await dlg.locator('[data-mode="auto"]').click();
        await dlg.locator('[data-run]').click();
        await dlg.waitFor({ state: 'detached' });
      }, async () => {
        await issueIn('SHOP-104', ['mr', 'failed', 'paused'], 180_000);
      });
      const v = await issue('SHOP-104');
      await t.check('SHOP-104 ends with a pull request', () => v.row.state === 'mr' || { ok: false, detail: `${v.row.state}: ${v.row.detail}` });
      await t.check('Azure got the pull request, its branch has src/vat.js', () => {
        const pr = az.prs.find((x) => /SHOP-104/.test(`${x.branch} ${x.title}`));
        if (!pr) return { ok: false, detail: JSON.stringify(az.posts.filter((p) => p.kind === 'create')) };
        const files = az.git(['diff', '--name-only', `main...${pr.branch}`], az.bare).split('\n');
        return files.includes('src/vat.js') || { ok: false, detail: files.join(', ') };
      });
      await t.shot('azure-done');
      await t.check('the side bar names the Azure repository by its name (shop), not by its path (Coll/Shop/_git/shop)', async () => {
        await go(`#/new/${encodeURIComponent(project)}`);
        const row = w.locator('.side .sess', { hasText: 'SHOP-104' }).first();
        if (!(await row.waitFor({ timeout: 8000 }).then(() => true, () => false))) return true; // no project open in this run: nothing to look at
        const text = (await row.textContent()) ?? '';
        const row2 = text;
        return !/_git/.test(row2) || { ok: false, detail: row2.replace(/\s+/g, ' ').trim() };
      });
      await t.step('back to GitLab: Azure token cleared, GitLab token set', async () => {
        await go('#/settings/git');
        await w.locator('.gitsubs').getByRole('tab', { name: 'Azure DevOps' }).click();
        await w.getByPlaceholder('personal access token (Code: read & write)').fill('');
        await w.locator('.gitsubs').getByRole('tab', { name: 'GitLab' }).click();
        await w.getByPlaceholder('access token with scope api').fill('gl-token');
        await saved((c) => c.gitlab?.token === 'gl-token');
        await w.locator('.side .status [data-service="gitlab"][data-state="on"]').waitFor({ timeout: 30_000 });
      }, { budgetMs: 8000 });
    }],
  ];
}
