// Jira beyond the twelve ways of cells-jira.mjs: notes, changes and files that come before, during and after the work; the
// queue; Pause, Resume, Retry, Stop; another agent, another model, a model that goes away; Auto to Manual and back; the
// merge request afterwards (more work, a reviewer, its pipeline, merged); Clean; the app closed in the middle – each with
// the real agent, in the real window, on the git server of the run.
import { Buffer } from 'node:buffer';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { AGENTS, FIXED, NAMES, askPerson, call, gate, git, read, run, say, write } from './kit.mjs';
import { ui } from './ui.mjs';

// (the running issue is read again every second, not every 30)
export const setup = { settings: { jira: { pollSeconds: 1 } } };

let n = 200;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const other = (k) => AGENTS[(AGENTS.indexOf(k.agent) + 1) % AGENTS.length];
const word = (k) => (k.host.kind === 'azure' ? 'pull request' : 'merge request');

/** what the cells of this file do in the window and on the servers */
function jira(k) {
  const { w } = k;
  const u = ui(k);
  const j = {
    ...u,
    press_: (_k, method) => u.press(method),
    key: () => `APP-${++n}`,
    file: (key) => `src/${key.toLowerCase()}.js`,
    git: () => ({ kind: 'git', repo: k.host.repoUrl, target: 'main' }),
    tree: () => ({ kind: 'local', dir: k.project }),
    inProject: () => ({ kind: 'local', dir: k.project, inPlace: true }),
    /** the person's folder as the team has it */
    clean: () => { git(k.project, 'checkout', '-q', '-f', 'main'); git(k.project, 'clean', '-qfd'); },
    /** an issue, known to the app */
    add: async (key, summary, description, extra) => { k.jira.add(key, summary, description, extra); await k.call('jira.list', { refresh: true }); },
    page: async (key) => {
      await k.go(`#/jira/${key}`);
      // (the tab of the side is the one that was open last: the buttons are on Session)
      await k.until(async () => {
        if (await j.acts().isVisible()) return true;
        const tab = w.locator('main aside.details').getByRole('tab', { name: 'Session', exact: true });
        if (await tab.count()) await tab.click({ timeout: 2000 }).catch(() => undefined);
        return false;
      }, `the page of ${key}`, 20_000);
    },
    acts: () => w.locator('main aside.details [data-issue-part="actions"]'),
    /** the buttons the issue's page offers now */
    buttons: async () => (await j.acts().getByRole('button').allInnerTexts()).map((x) => x.trim()).filter(Boolean),
    /** Run's (or Queue's) window, filled and sent; `button`: Run, Resume, Retry, Run again */
    dialog: async (key, title, { source, mode, note, before, send = true }) => {
      const dlg = w.getByRole('dialog', { name: `${title} ${key}` });
      await dlg.waitFor({ timeout: 20_000 });
      if (source) {
        await dlg.locator(`[data-where="${source.kind}"]`).click();
        if (source.kind === 'local') {
          await dlg.getByLabel('Project', { exact: true }).selectOption(source.dir);
          await dlg.locator(`[data-place="${source.inPlace ? 'project' : 'tree'}"]`).click();
        }
      }
      if ((await dlg.locator('[data-where="git"]').getAttribute('aria-pressed')) === 'true') {
        if (k.plain && source) await dlg.getByLabel('Look for a repository').fill(k.host.repoUrl);
        await dlg.getByLabel('Branch', { exact: true }).locator('option', { hasText: 'main' }).first().waitFor({ state: 'attached', timeout: 30_000 });
      }
      if (mode) await dlg.locator(`[data-mode="${mode}"]`).click();
      if (note) await dlg.getByLabel('First note').fill(note);
      await before?.(dlg);
      if (!send) return dlg;
      await dlg.locator('[data-run]').click();
      await dlg.waitFor({ state: 'detached', timeout: 20_000 });
      return dlg;
    },
    press: async (key, button, o = {}) => {
      await j.page(key);
      await j.acts().getByRole('button', { name: button, exact: true }).click({ timeout: 20_000 });
      return j.dialog(key, 'Run', o);
    },
    /** the part of the issue's page with its notes: [text, state] */
    notes: async () => w.locator('main aside.details .goal').evaluateAll((l) => l.map((e) => [e.querySelector('.gt')?.textContent ?? '', e.dataset.goal])),
    note: async (text) => {
      await w.getByLabel('Add a note').fill(text);
      await w.getByRole('button', { name: 'Add note', exact: true }).click();
      await k.toast(/The note is added/);
    },
    /** the conversation in the middle of the issue's page: what was said to the agent, turn by turn */
    told: async () => (await w.locator('.issuemid .turn .bubble').allInnerTexts()),
    middle: async () => (await w.locator('.issuemid').innerText()).replace(/\s+/g, ' '),
    /** the merge requests of the server for a branch */
    mrs: (branch) => (k.host.kind === 'azure' ? k.host.az.prs.map((p) => ({ iid: p.id, branch: p.branch, state: p.status === 'active' ? 'opened' : p.status === 'completed' ? 'merged' : 'closed', title: p.title, target: p.target }))
      : Object.values(k.world.gitlab.mrs).map((m) => ({ iid: m.iid, branch: m.branch, state: m.state ?? 'opened', title: m.title, target: m.target }))).filter((m) => m.branch === branch),
    said: (key) => k.jira.comments.filter((c) => c.key === key).map((c) => c.body),
    /** a colleague's comment on the issue (its number is newer than the ones before) */
    comment: (key, body, author = 'Ayşe') => {
      const it = k.jira.issues.find((i) => i.key === key);
      const id = Math.max(100 + k.jira.comments.length, ...it.fields.comment.comments.map((c) => Number(c.id) || 0)) + 1;
      it.fields.comment.comments.push({ id: String(id), body, author: { displayName: author, name: author.toLowerCase() }, created: new Date().toISOString() });
      // (Kurultay's own next one is newer again)
      while (100 + k.jira.comments.length <= id) k.jira.comments.push({ key: '-', body: '', t: 0 });
    },
    row: (key) => w.locator('.table .tr', { hasText: key }).first(),
    rowSays: async (key) => (await j.row(key).innerText()).replace(/\s+/g, ' '),
    list: async () => { await k.go('#/jira'); await w.getByRole('heading', { name: 'Jira', exact: true }).waitFor(); },
    refresh: async () => { await j.list(); await w.getByRole('button', { name: 'Refresh', exact: true }).click(); await wait(300); },
    finishes: async () => (await w.locator('aside.details').getByRole('button', { name: 'Finish', exact: true }).count()) > 0,
    branch: async (key) => (await k.issue(key)).row.branch ?? (await k.issue(key)).workBranch,
    show: (branch, file) => { try { return git(k.host.bare, 'show', `${branch}:${file}`); } catch { return undefined; } },
    commits: (branch, from = 'main') => git(k.host.bare, 'log', '--format=%s%x00%b%x01', `${from}..${branch}`).split('\x01').map((x) => x.trim()).filter(Boolean),
    sid: async (key) => (await k.issue(key)).session,
    turns: async (key) => { const s = (await k.issue(key)).session; return s ? (await k.session(s)).turns : []; },
    opened: () => k.app.evaluate(() => globalThis.__kurultayOpened ?? []),
    state: async (key) => { const r = (await k.issue(key)).row; return `${r.state}: ${r.detail}`; },
  };
  return j;
}

/** what the model says of one issue: [words of the message, its steps, what it says at the end]; the first rule that fits */
const rules = (key, list) => (o) => {
  if (!o.all.includes(key)) return undefined;
  for (const [re, steps, end] of list) if (typeof re === 'function' ? re(o) : re.test(o.user)) {
    const s = steps[o.step];
    return (typeof s === 'function' ? s(o) : s) ?? (typeof end === 'function' ? end(o) : typeof end === 'string' ? say(end) : end) ?? say('Tamam.');
  }
  return undefined;
};
const png = (w, h) => {
  const crc = (b) => { let c, x = 0xffffffff; for (const v of b) { c = (x ^ v) & 0xff; for (let i = 0; i < 8; i++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; x = (x >>> 8) ^ c; } return (x ^ 0xffffffff) >>> 0; };
  const part = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const b = Buffer.concat([Buffer.from(t), d]); const e = Buffer.alloc(4); e.writeUInt32BE(crc(b)); return Buffer.concat([l, b, e]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head.set([8, 2, 0, 0, 0], 8);
  const line = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, 90)]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), part('IHDR', head), part('IDAT', deflateSync(Buffer.concat(Array.from({ length: h }, () => line)))), part('IEND', Buffer.alloc(0))]);
};

const CELLS = [];
// (`k.goOn`: the cell took a work up again – what the model says then)
const cell = (name, features, fn, own) => CELLS.push({ name, features, ...(own ? { own } : {}), run: async (k, check) => { k.goOn = false; await tidy(k); return fn(k, check, jira(k)); } });
/** what a cell before this one left when it failed: a window, an issue that works, a paused queue, a side tab */
async function tidy(k) {
  k.down.clear();
  await k.w.keyboard.press('Escape').catch(() => undefined);
  const busy = async () => ((await k.call('jira.list').catch(() => ({}))).issues ?? []).filter((r) => r.state === 'running' || r.row?.state === 'running');
  for (const r of await busy()) await k.call('jira.stop', { key: r.key ?? r.row.key }).catch(() => undefined);
  const q = await k.call('jira.queue').catch(() => ({ items: [] }));
  for (const i of q.items ?? []) await k.call('jira.queue.remove', { key: i.key }).catch(() => undefined);
  if (q.paused) await k.call('jira.queue.pause', { paused: false }).catch(() => undefined);
  for (let i = 0; i < 60 && (await busy()).length; i++) await wait(250);
}
export const cells = (args) => CELLS.filter((c) => (!c.hosts || c.hosts.includes(args.host)) && (!c.once || args.agent === 'opencode' || args.only)).map((c) => ({ ...c, ...(typeof c.own === 'function' ? { own: { ...setup, ...c.own(args) } } : {}) }));

// ---------------------------------------------------------------- notes

cell('Jira notes: one before the run, one in Run\'s window, one while Auto works, one after the merge request', ['jira-run-first-note', 'jira-note-issue-page', 'jira-note-while-auto-works', 'jira-note-states', 'jira-note-after-mr', 'jira-mr-existing', 'jira-mr-comment', 'jira-auto-git', 'jira-auto-conversation'], async (k, check, j) => {
  const { w } = k;
  const key = j.key();
  const file = j.file(key);
  const g = gate();
  let held = false;
  k.script = rules(key, [
    [/SONRADAN/, [write('src/sonra.js', 'export const sonra = 1;\n')], 'Sonraki not da yapıldı.'],
    [/ARADA/, [write('src/arada.js', 'export const arada = 1;\n')], 'Aradaki not yapıldı.'],
    [/Toplama/, [write('src/math.js', FIXED), ({ user }) => write(file, `// ${/ONCE-NOT/.test(user) ? 'once' : ''} ${/ILK-NOT/.test(user) ? 'ilk' : ''}\nexport const a = 1;\n`), () => { held = true; return run('node test.js', { after: g.p }); }], 'Toplama düzeltildi.'],
  ]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  await j.page(key);
  await j.note('ONCE-NOT: dosyayı da ekle');
  await k.until(async () => (await j.notes()).length === 1, 'the note on the page');
  await check('a note before the run waits', async () => { const l = await j.notes(); return (l[0][1] === 'waiting' && l[0][0].includes('ONCE-NOT')) || l; });
  await j.press(key, 'Run', { source: j.git(), mode: 'auto', note: 'ILK-NOT: kısa tut' });
  await k.until(() => held, 'the third step', 90_000);
  await check('both are in use while the agent works, and cannot be deleted', async () => { const l = await j.notes(); const off = await w.locator('.goal[data-goal="in-use"] button[disabled]').count(); return (l.length === 2 && l.every((x) => x[1] === 'in-use') && off === 2) || [l, off]; });
  await j.note('ARADA: src/arada.js dosyasını da yaz');
  await wait(900);
  g.open();
  const row = await k.issueIn(key, ['mr', 'failed', 'paused', 'nochange']);
  await check('Auto ends at its merge request', () => row.state === 'mr' || `${row.state}: ${row.detail}`);
  await check('the agent had the two first notes with the issue', () => k.asked.some((a) => a.user.includes(key) && /ONCE-NOT/.test(a.user) && /ILK-NOT/.test(a.user)));
  await check('the note while it worked is a turn of its own, in the same conversation', async () => {
    const t = await j.turns(key);
    const knew = k.asked.filter((a) => /ARADA/.test(a.user));
    return (t.length === 2 && /ARADA/.test(t[1].text) && knew.length > 0 && knew.every((a) => a.all.includes('add(2, 3) 5 olmalı'))) || t.map((x) => x.text.slice(0, 80));
  });
  await check('the page says why the first turn ended', async () => { await w.locator('.issuemid .result.handed').first().waitFor({ timeout: 10_000 }); return /^Stopped here to give the agent your note/.test((await w.locator('.issuemid .result.handed').first().innerText()).trim()); });
  await check('all three notes are done', async () => { await k.until(async () => (await j.notes()).every((x) => x[1] === 'done'), 'the notes are done', 10_000).catch(() => undefined); const l = await j.notes(); return (l.length === 3 && l.every((x) => x[1] === 'done')) || l; });
  const branch = row.branch;
  await check('the merge request has the work and what the note asked', () => { const f = k.branchFiles(branch).sort(); return (['src/arada.js', file, 'src/math.js'].every((x) => f.includes(x)) && f.length === 3 && /once ilk/.test(j.show(branch, file))) || f; });
  const one = k.plain ? [] : j.mrs(branch);
  if (!k.plain) await check('one merge request', () => one.length === 1 || one);
  // after it
  await j.note('SONRADAN: src/sonra.js dosyasını da yaz');
  await check('a note after it makes the issue wait for its Run', async () => { const r = await k.issueIn(key, ['waiting'], 10_000); return r.detail === 'new note' || r.detail; });
  const posts = j.said(key).length;
  await j.press(key, 'Run');
  const again = await k.issueIn(key, ['mr', 'failed', 'paused', 'nochange']);
  await check('Run does only the note, on the same branch', () => { const f = k.branchFiles(branch).sort(); return (again.state === 'mr' && again.branch === branch && f.includes('src/sonra.js') && f.length === 4 && j.commits(branch).length === 2) || [again.state, again.detail, f, j.commits(branch)]; });
  if (!k.plain) await check('still one merge request – the same', () => { const l = j.mrs(branch); return (l.length === 1 && l[0].iid === one[0].iid) || l; });
  await check('the issue is told once more, and what for', () => { const l = j.said(key).slice(posts); return (l.length === 1 && /SONRADAN/.test(l[0])) || l; });
});

cell('Jira: + Add note on the row of an issue that is worked on by itself, and of one worked on with me', ['jira-note-from-list', 'jira-note-issue-page', 'jira-list-live'], async (k, check, j) => {
  const { w } = k;
  const fromRow = async (key, text) => {
    await j.list();
    await w.getByRole('button', { name: `Add a note to ${key}` }).click();
    const dlg = w.getByRole('alertdialog', { name: 'Add a note' });
    await dlg.getByLabel('Note').fill(text);
    await dlg.getByRole('button', { name: 'Add note' }).click();
    await dlg.waitFor({ state: 'detached', timeout: 10_000 });
  };
  const key = j.key();
  const g = gate();
  let held = false;
  k.script = rules(key, [
    [/SATIRDAN/, [write('src/satir.js', 'export const s = 1;\n')], 'Satırdan gelen not yapıldı.'],
    [/Toplama/, [write('src/math.js', FIXED), () => { held = true; return run('node test.js', { after: g.p }); }], 'Düzeltildi.'],
  ]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  await k.call('jira.run', { key, source: j.git(), mode: 'auto' });
  await j.list();
  await k.until(() => held, 'the second step', 90_000);
  await check('the row says what the agent does, without Refresh', async () => { const s = await j.rowSays(key); return /Running/.test(s) && !/Assigned/.test(s) || s; });
  await fromRow(key, 'SATIRDAN: src/satir.js yaz');
  await wait(900);
  g.open();
  const row = await k.issueIn(key, ['mr', 'failed', 'paused']);
  await check('Auto: the note reached it while it worked', () => (row.state === 'mr' && k.branchFiles(row.branch).includes('src/satir.js')) || [row.state, row.detail]);
  await check('the row is at its merge request by itself', async () => { await j.list(); await j.row(key).getByText('Merge request').waitFor({ timeout: 5000 }); return true; });
  // Manual, my turn
  const two = j.key();
  k.script = rules(two, [
    [/SATIRDAN/, [write('src/satir2.js', 'export const s = 2;\n')], 'Satırdan gelen not da yapıldı.'],
    [/Ekle/, [write('src/math.js', FIXED)], 'Bitti, sıra sende.'],
  ]);
  await j.add(two, 'Ekle', 'Toplamayı düzelt.');
  await k.call('jira.run', { key: two, source: j.git(), mode: 'manual' });
  await k.issueIn(two, ['yours']);
  const t0 = Date.now();
  await fromRow(two, 'SATIRDAN: src/satir2.js yaz');
  await check('Manual, my turn: the note goes into the conversation', async () => { await k.until(async () => (await j.turns(two)).some((t) => /SATIRDAN/.test(t.text)), 'the note in the conversation', 45_000); return true; });
  const ms = Date.now() - t0;
  k.noteMs = ms;
  await k.issueIn(two, ['yours']);
  await check('and its file is in the work tree', async () => { const d = (await k.issue(two)).folder.path; return existsSync(join(d, 'src/satir2.js')) || d; });
  await k.call('jira.stop', { key: two });
});

// ---------------------------------------------------------------- what changes in Jira

cell('Jira: while Auto works the description changes, a comment with @kurultay comes, and one without', ['jira-change-while-working', 'jira-turkish-encoding'], async (k, check, j) => {
  const key = j.key();
  const g = gate();
  const g2 = gate();
  let held = 0;
  k.script = rules(key, [
    [/GÖREV-İKİ/, [write('src/iki.js', "export const iki = 'çğıöşü';\n"), () => { held = 2; return run('node test.js', { after: g2.p }); }], 'Açıklamadaki değişiklik yapıldı.'],
    [/GÖREV-ÜÇ/, [write('src/uc.js', 'export const uc = 3;\n')], 'Yorumdaki istek yapıldı.'],
    [/Toplama/, [write('src/math.js', FIXED), () => { held = 1; return run('node test.js', { after: g.p }); }], 'Düzeltildi.'],
  ]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  await j.press(key, 'Run', { source: j.git(), mode: 'auto' });
  await k.until(() => held === 1, 'the second step', 90_000);
  const it = k.jira.issues.find((i) => i.key === key);
  it.fields.description += '\nGÖREV-İKİ: src/iki.js dosyasını da yaz.';
  j.comment(key, 'Bence önemli bir hata, GÖREV-DÖRT.');
  await wait(2500);
  g.open();
  await k.until(() => held === 2, 'the change is handed over', 60_000);
  j.comment(key, '@kurultay GÖREV-ÜÇ: src/uc.js dosyasını da yaz.');
  await wait(2500);
  g2.open();
  const row = await k.issueIn(key, ['mr', 'failed', 'paused']);
  await check('at its merge request, with the change and the comment', () => { const f = k.branchFiles(row.branch).sort(); return (row.state === 'mr' && ['src/iki.js', 'src/uc.js', 'src/math.js'].every((x) => f.includes(x)) && f.length === 3) || [row.state, row.detail, f]; });
  await check('each was told once, and only what is new', async () => {
    const t = (await j.turns(key)).map((x) => x.text);
    return (t.length === 3 && /GÖREV-İKİ/.test(t[1]) && !/5 olmalı/.test(t[1]) && /GÖREV-ÜÇ/.test(t[2]) && !/GÖREV-İKİ/.test(t[2])) || t.map((x) => x.slice(0, 200));
  });
  await check('the comment without @kurultay was told to nobody', () => !k.asked.some((a) => /GÖREV-DÖRT/.test(a.all)));
  await check('Turkish letters are right on the server', () => j.show(row.branch, 'src/iki.js')?.includes('çğıöşü') || j.show(row.branch, 'src/iki.js'));
  await wait(1500);
  await check('the issue does not wait again for what was done', async () => { await k.call('jira.list', { refresh: true }); const s = await j.state(key); return s.startsWith('mr:') || s; });
});

cell('Jira Manual: what changes in Jira comes into the conversation as a message', ['jira-change-while-working'], async (k, check, j) => {
  const key = j.key();
  k.script = rules(key, [
    [/EK-İŞ/, [write('src/ek.js', 'export const ek = 1;\n')], 'Ek iş yapıldı.'],
    [/Toplama/, [write('src/math.js', FIXED)], 'Düzeltildi, sıra sende.'],
  ]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  await j.press(key, 'Run', { source: j.git(), mode: 'manual' });
  await k.issueIn(key, ['yours']);
  k.jira.issues.find((i) => i.key === key).fields.description += '\nEK-İŞ: src/ek.js dosyasını da yaz.';
  await check('the change is a message of its own', async () => { await k.until(async () => (await j.told()).some((t) => /The issue changed while we work/.test(t) && /EK-İŞ/.test(t)), 'the message', 30_000); return true; });
  await k.issueIn(key, ['yours']);
  await check('and it was done', async () => { await k.until(async () => existsSync(join((await k.issue(key)).folder.path, 'src/ek.js')), 'the file', 20_000); return true; });
  await check('only the change was told', async () => { const t = (await j.turns(key)).map((x) => x.text); return (t.length === 2 && !/5 olmalı/.test(t[1])) || t; });
  await k.call('jira.stop', { key });
});

cell('Jira: after the merge request the description changes and a comment asks for more; Run updates the same one', ['jira-change-after-work', 'jira-mr-existing', 'jira-mr-comment', 'jira-list-refresh', 'jira-row-states', 'jira-row-buttons', 'jira-list-filters'], async (k, check, j) => {
  const { w } = k;
  const key = j.key();
  k.script = rules(key, [
    [/YENİ-İSTEK/, [write('src/yeni.js', 'export const yeni = 1;\n'), write('src/degisen.js', 'export const d = 1;\n')], 'Yeni istek yapıldı.'],
    [/Toplama/, [write('src/math.js', FIXED)], 'Düzeltildi.'],
  ]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  await k.call('jira.run', { key, source: j.git(), mode: 'auto' });
  const row = await k.issueIn(key, ['mr', 'failed', 'paused']);
  await check('at its merge request', () => row.state === 'mr' || row.detail);
  const branch = row.branch;
  const before = k.plain ? [] : j.mrs(branch);
  k.jira.issues.find((i) => i.key === key).fields.description += '\nDEĞİŞEN: src/degisen.js de olsun.';
  await j.refresh();
  await w.getByRole('tab', { name: /^Waiting/ }).click();
  await check('the description changed: the row waits, and says why', async () => { await k.until(async () => /the description changed/.test(await j.rowSays(key)), 'the row', 10_000); const s = await j.rowSays(key); return (/Waiting/.test(s) && /Run/.test(s)) || s; });
  j.comment(key, '@kurultay YENİ-İSTEK: src/yeni.js dosyasını da yaz');
  await j.press(key, 'Run');
  const r2 = await k.issueIn(key, ['mr', 'failed', 'paused', 'nochange']);
  await check('both are done on the same branch, in a second commit', () => { const f = k.branchFiles(branch).sort(); return (r2.state === 'mr' && f.join() === 'src/degisen.js,src/math.js,src/yeni.js' && j.commits(branch).length === 2) || [r2.state, r2.detail, f, j.commits(branch)]; });
  if (!k.plain) await check('the same merge request', () => { const l = j.mrs(branch); return (l.length === 1 && l[0].iid === before[0].iid) || l; });
  await check('only what is new was asked', async () => { const t = (await j.turns(key)).at(-1).text; return (/YENİ-İSTEK/.test(t) && /DEĞİŞEN/.test(t)) && !/^APP-\d+: Toplama yanlış\n\nadd\(2, 3\)/.test(t) || t.slice(0, 400); });
  await check('the comment in Jira says it was updated, with its link', () => { const l = j.said(key); return (l.length === 2 && /YENİ-İSTEK|Done on request/.test(l[1]) && (k.plain || /https?:\/\//.test(l[1]))) || l; });
  // changed back: nothing waits
  await j.refresh();
  await w.getByRole('tab', { name: /^Merge request/ }).click();
  await check('the row stands with the merge requests now, with Open MR', async () => { await j.row(key).waitFor({ timeout: 5000 }); const s = await j.rowSays(key); return /Open MR/.test(s) || s; });
  await w.getByRole('tab', { name: /^All/ }).click();
});

// ---------------------------------------------------------------- files of an issue

/** the stand-ins' own answers of a cell, one after another until one says something */
function hook(k, answer) {
  if (!k.hooks) {
    k.hooks = [];
    k.world.hooks.answer = async (r) => { for (const f of [...k.hooks]) { const x = await f(r); if (x) return x; } return undefined; };
  }
  k.hooks.push(answer);
  return () => k.hooks.splice(k.hooks.indexOf(answer), 1);
}
/** a file attached to an issue in Jira */
const attach = (k, key, name, bytes, type) => k.jira.files.attach(k.jira.issues.find((i) => i.key === key), name, Buffer.from(bytes), { type });

cell('Jira: what is attached to the issue reaches the agent – a picture, a document; one more that comes while it works', ['jira-attachments-agent', 'jira-attachments-show', 'jira-file-while-working'], async (k, check, j) => {
  const { w } = k;
  const key = j.key();
  const g = gate();
  let held = false;
  k.script = rules(key, [
    [/sonradan\.txt|GEÇ-BELGE/, [({ user }) => write('src/gec.js', `// ${/GEÇ-BELGE-9/.test(user) ? 'GEÇ-BELGE-9' : 'okunmadı'}\n`)], 'Sonradan gelen belge de işlendi.'],
    [/Toplama/, [({ user }) => write('src/math.js', `${FIXED}// ${/SINIR-77/.test(user) ? 'SINIR-77' : 'belge yok'}\n`), () => { held = true; return run('node test.js', { after: g.p }); }], 'Düzeltildi.'],
  ]);
  k.jira.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı. Ekteki nota bak.');
  attach(k, key, 'ekran görüntüsü.png', png(320, 200), 'image/png');
  attach(k, key, 'notlar.txt', 'Sınır değeri: SINIR-77\n', 'text/plain');
  await k.call('jira.list', { refresh: true });
  await j.page(key);
  await check('the page lists both under the description', async () => { await w.locator('[data-issue-part="files"]').getByText('ATTACHMENTS · 2').waitFor({ timeout: 10_000 }); return /notlar\.txt/.test(await w.locator('[data-issue-part="files"]').innerText()); });
  const mark = k.asked.length;
  await j.press(key, 'Run', { source: j.git(), mode: 'auto' });
  await k.until(() => held, 'the second step', 90_000);
  await check('the model got the picture', () => k.asked.slice(mark).some((a) => a.images.length > 0) || `pictures: ${k.asked.slice(mark).map((a) => a.images.length)}`);
  attach(k, key, 'sonradan.txt', 'GEÇ-BELGE-9: src/gec.js de yazılsın\n', 'text/plain');
  await wait(2500);
  g.open();
  const row = await k.issueIn(key, ['mr', 'failed', 'paused']);
  await check('the document\'s words were used', () => (row.state === 'mr' && /SINIR-77/.test(j.show(row.branch, 'src/math.js'))) || [row.state, row.detail, j.show(row.branch, 'src/math.js')]);
  await check('the one that came while it worked too', () => /GEÇ-BELGE-9/.test(j.show(row.branch, 'src/gec.js')) || j.show(row.branch, 'src/gec.js') || k.branchFiles(row.branch));
  await check('the page lists three', async () => { await w.locator('[data-issue-part="files"]').getByText('ATTACHMENTS · 3').waitFor({ timeout: 10_000 }); return true; });
  await check('what was attached is not in the merge request', () => { const f = k.branchFiles(row.branch).sort(); return f.join() === 'src/gec.js,src/math.js' || f; });
});

cell('Jira: a picture is attached and the chosen model sees none – said; with Auto the one that sees works on it', ['jira-attachments-agent', 'jira-model-picker'], async (k, check, j) => {
  const { w } = k;
  const key = j.key();
  k.script = rules(key, [[/Toplama/, [write('src/math.js', FIXED)], 'Düzeltildi.']]);
  k.jira.add(key, 'Toplama yanlış', 'Resme bak.');
  attach(k, key, 'resim.png', png(200, 120), 'image/png');
  await k.call('jira.list', { refresh: true });
  await j.page(key);
  const pick = w.getByLabel('Model for this issue').first();
  await pick.locator('option', { hasText: 'beta' }).first().waitFor({ state: 'attached', timeout: 20_000 });
  await pick.selectOption('beta');
  await k.until(async () => (await k.issue(key)).model === 'beta', 'the model is kept');
  await k.go('#/jira'); await j.page(key);
  await check('said under what is attached', async () => { await k.until(async () => (await w.locator('[data-issue-part="files"] .fwarn').textContent().catch(() => ''))?.trim(), 'the word about it', 10_000); return /pictures/.test(await w.locator('[data-issue-part="files"] .fwarn').textContent()); });
  await pick.selectOption('');
  await k.until(async () => !(await k.issue(key)).model || (await k.issue(key)).model === 'auto', 'Auto');
  const mark = k.asked.length;
  await j.press(key, 'Run', { source: j.git(), mode: 'auto' });
  const row = await k.issueIn(key, ['mr', 'failed', 'paused']);
  await check('Auto took the model that sees, and it got the picture', () => { const l = k.asked.slice(mark); return (row.state === 'mr' && l.every((a) => a.model === 'alfa') && l.some((a) => a.images.length)) || [row.state, [...new Set(l.map((a) => a.model))], l.map((a) => a.images.length)]; });
});

// ---------------------------------------------------------------- Pause, Resume, Retry

/** the programs that run in a folder */
const programs = async (dir) => {
  const { readdirSync, readlinkSync } = await import('node:fs');
  return readdirSync('/proc').filter((d) => /^\d+$/.test(d)).flatMap((d) => { try { return readlinkSync(`/proc/${d}/cwd`).startsWith(dir) ? [readFileSync(`/proc/${d}/cmdline`, 'utf8').replaceAll('\0', ' ').trim().slice(0, 120)] : []; } catch { return []; } }).filter(Boolean);
};

cell('Jira: Pause while the model answers; Resume goes on – one commit, one merge request with all of it', ['jira-pause-auto', 'jira-resume', 'jira-row-states', 'jira-issue-git-panel-auto'], async (k, check, j) => {
  const { w } = k;
  const key = j.key();
  const g = gate();
  let held = false;
  k.script = rules(key, [
    [() => k.goOn, [read('src/math.js'), write('src/iki.js', 'export const iki = 2;\n')], 'Kalan da bitti.'],
    [/Toplama/, [write('src/math.js', FIXED), () => { held = true; return run('node test.js', { after: g.p }); }], 'Düzeltildi.'],
  ]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı; src/iki.js de olsun.');
  await j.press(key, 'Run', { source: j.git(), mode: 'auto' });
  await k.until(() => held, 'the second step', 90_000);
  const dir = (await k.issue(key)).folder.path;
  const t0 = Date.now();
  await j.acts().getByRole('button', { name: 'Pause' }).click();
  const p = await k.issueIn(key, ['paused', 'failed', 'mr'], 30_000);
  const ms = Date.now() - t0;
  g.open();
  await check('Paused soon', () => (p.state === 'paused' && ms < 12_000) || `${p.state} after ${ms} ms: ${p.detail}`);
  await check('no program is left in its folder', async () => { let l; for (let i = 0; i < 40; i++) { l = await programs(dir); if (!l.length) return true; await wait(250); } return l; });
  await check('what was done is kept, and nothing went out', () => (k.fileOf('src/math.js', dir) === FIXED && !k.branches().some((b) => b.includes(key)) && !j.said(key).length) || [k.branches(), j.said(key)]);
  await check('the Git tab shows what is not committed', async () => { await k.sideTab('Git'); await j.gpanel().locator('.gfile[data-path="src/math.js"]').waitFor({ timeout: 15_000 }); await k.sideTab('Session'); return true; });
  const mark = k.asked.length;
  k.goOn = true;
  await j.press(key, 'Resume');
  const row = await k.issueIn(key, ['mr', 'failed', 'nochange']);
  await check('Resume ends at the merge request, with both', () => { const f = row.branch ? k.branchFiles(row.branch).sort() : []; return (row.state === 'mr' && f.join() === 'src/iki.js,src/math.js' && j.commits(row.branch).length === 1) || [row.state, row.detail, f]; });
  await check('the agent is told that it was interrupted and that what it did is in the folder', () => { const u = k.asked.slice(mark).filter((a) => a.all.includes(key)).map((a) => a.all); return u.some((x) => /interrupted work|already in the work tree|what you did so far is in the folder/.test(x)) || [u.length, u[0]?.slice(-1500)]; });
  await check('both turns stand on the page', async () => (await w.locator('.issuemid .turn').count()) === 2 || w.locator('.issuemid .turn').count());
});

cell('Jira: Pause while a command runs ends it too; Resume with another agent and another model: it knows what was done', ['jira-pause-auto', 'jira-resume', 'jira-agent-picker', 'jira-model-picker'], async (k, check, j) => {
  const { w } = k;
  const key = j.key();
  const two = other(k);
  k.script = rules(key, [
    [() => k.goOn, [read('src/math.js'), write('src/iki.js', 'export const iki = 2;\n')], 'Kalan da bitti.'],
    [/Toplama/, [write('src/math.js', FIXED), run('sleep 173')], 'Düzeltildi.'],
  ]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı; src/iki.js de olsun.');
  await j.press(key, 'Run', { source: j.git(), mode: 'auto' });
  await k.until(async () => (await programs('/')).some((x) => /^sleep 173/.test(x)), 'the command runs', 90_000);
  await j.list();
  await j.row(key).getByRole('button', { name: 'Pause' }).click();
  const p = await k.issueIn(key, ['paused', 'failed', 'mr'], 30_000);
  await check('Paused from its row', () => p.state === 'paused' || `${p.state}: ${p.detail}`);
  await check('the command has ended too', async () => { for (let i = 0; i < 40; i++) { if (!(await programs('/')).some((x) => /^sleep 173/.test(x))) return true; await wait(250); } return 'sleep 173 still runs'; });
  await j.page(key);
  await w.getByLabel('Agent for this issue').selectOption(two);
  await w.getByLabel('Model for this issue').first().selectOption('beta');
  await k.until(async () => (await k.issue(key)).model === 'beta', 'the model is kept');
  const mark = k.asked.length;
  k.goOn = true;
  await j.acts().getByRole('button', { name: 'Resume' }).click();
  await j.dialog(key, 'Run', {});
  const row = await k.issueIn(key, ['mr', 'failed', 'nochange'], 120_000);
  await check('ends at the merge request with all of it', () => { const f = row.branch ? k.branchFiles(row.branch).sort() : []; return (row.state === 'mr' && f.join() === 'src/iki.js,src/math.js') || [row.state, row.detail, f]; });
  await check(`${NAMES[two]} did the rest, and the page says it`, async () => { const t = await j.turns(key); const l = JSON.stringify(t.at(-1).log); return new RegExp(`${NAMES[two]} [\\d.]+ works`).test(l) || l.slice(0, 400); });
  await check('on the other model', () => { const m = [...new Set(k.asked.slice(mark).map((a) => a.model))]; return m.join() === 'beta' || m; });
  await check('it was told the issue and what was done', () => { const u = k.asked.slice(mark)[0]?.all ?? ''; return (/5 olmalı/.test(u) && /src\/math\.js/.test(u)) || u.slice(-600); });
});

cell('Jira: Pause right after Run, while the repository is fetched, and while the merge request is opened', ['jira-pause-auto', 'jira-row-buttons'], async (k, check, j) => {
  const key = j.key();
  k.script = rules(key, [[/Toplama/, [write('src/math.js', FIXED)], 'Düzeltildi.'], [/./, [], 'Zaten bitti.']]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  await j.press(key, 'Run', { source: j.git(), mode: 'auto' });
  await j.acts().getByRole('button', { name: 'Pause' }).click({ timeout: 10_000 });
  const a = await k.issueIn(key, ['paused', 'assigned', 'failed', 'mr', 'waiting'], 20_000);
  await check('right after Run: stopped, nothing on the server', () => (['paused', 'assigned'].includes(a.state) && !k.branches().some((b) => b.includes(key))) || `${a.state}: ${a.detail}`);
  // the server's answer to the new merge request is late
  const api = gate();
  let asked = false;
  if (k.host.kind === 'azure') { const az = k.host.az; const was = az.fail; az.fail = (m, p) => { if (m === 'POST' && /pullRequests$/.test(p)) { asked = true; az.hold = api.p; } return was?.(m, p); }; k.undo = () => { az.fail = was; az.hold = undefined; }; }
  else { const off = hook(k, async (r) => { if (r.method === 'POST' && /\/merge_requests$/.test(r.url)) { asked = true; await api.p; } }); k.undo = off; }
  await j.press(key, a.state === 'paused' ? 'Resume' : 'Run');
  if (k.plain || k.host.kind === 'azure') { k.undo(); api.open(); await k.issueIn(key, ['mr', 'failed', 'done'], 90_000); return; }
  await k.until(() => asked, 'the merge request is being opened', 90_000);
  await j.acts().getByRole('button', { name: 'Pause' }).click({ timeout: 10_000 });
  await wait(1200);
  api.open();
  const b = await k.issueIn(key, ['paused', 'failed', 'mr'], 30_000);
  k.undo();
  await wait(500);
  if (b.state !== 'mr') { await j.press(key, b.state === 'failed' ? 'Retry' : 'Resume'); await k.issueIn(key, ['mr', 'failed', 'nochange'], 90_000); }
  await check('while the merge request is opened: in the end there is one, with one commit', async () => { const r = (await k.issue(key)).row; const l = j.mrs(r.branch); return (r.state === 'mr' && l.length === 1 && j.commits(r.branch).length === 1) || [b.state, b.detail, r.state, r.detail, l]; });
});

cell('Jira: the agent did not finish – Failed, and why; nothing goes out; Retry goes on to the merge request', ['jira-auto-no-finish', 'jira-resume', 'jira-issue-page', 'jira-row-states', 'jira-row-buttons', 'jira-list-filters'], async (k, check, j) => {
  const { w } = k;
  const key = j.key();
  let bad = true;
  k.script = rules(key, [
    [() => !bad, [read('src/math.js'), write('src/iki.js', 'export const iki = 2;\n')], 'Şimdi bitti.'],
    [() => true, [write('src/math.js', FIXED)], { content: 'Yarım kalan bir cevap ve', finish: 'length' }],
  ]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı; src/iki.js de olsun.');
  await j.press(key, 'Run', { source: j.git(), mode: 'auto' });
  const row = await k.issueIn(key, ['failed', 'mr', 'paused', 'nochange'], 120_000);
  await check('Failed, with the reason', () => (row.state === 'failed' && /did not finish/.test(row.detail) && /cut|length/.test(row.detail)) || `${row.state}: ${row.detail}`);
  await check('the page has the reason in a banner, and Retry', async () => { await w.locator('[data-issue-failed]').waitFor({ timeout: 10_000 }); const b = await j.buttons(); return (/did not finish/.test(await w.locator('[data-issue-failed]').innerText()) && b.includes('Retry')) || b; });
  await check('no branch on the server, no word in Jira', () => (!k.branches().some((b) => b.includes(key)) && !j.said(key).length) || [k.branches(), j.said(key)]);
  await j.list();
  await w.getByRole('tab', { name: /^Failed/ }).click();
  await check('it stands under Failed', async () => { await j.row(key).waitFor({ timeout: 5000 }); return /Retry/.test(await j.rowSays(key)); });
  await w.getByRole('tab', { name: /^All/ }).click();
  bad = false;
  await j.press(key, 'Retry');
  const r2 = await k.issueIn(key, ['mr', 'failed', 'nochange'], 120_000);
  await check('Retry: one commit with both', () => { const f = r2.branch ? k.branchFiles(r2.branch).sort() : []; return (r2.state === 'mr' && f.join() === 'src/iki.js,src/math.js' && j.commits(r2.branch).length === 1) || [r2.state, r2.detail, f]; });
});

cell('Jira: the agent\'s program ends in the middle – Failed with words a person understands; Retry goes on', ['jira-auto-no-finish', 'jira-resume'], async (k, check, j) => {
  const key = j.key();
  let bad = true;
  k.script = rules(key, [
    [() => !bad, [read('src/math.js'), write('src/iki.js', 'export const iki = 2;\n')], 'Şimdi bitti.'],
    [() => true, [write('src/math.js', FIXED), call('crash', {})], 'x'],
  ]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı; src/iki.js de olsun.');
  await j.press(key, 'Run', { source: j.git(), mode: 'auto' });
  const row = await k.issueIn(key, ['failed', 'mr', 'paused', 'nochange'], 120_000);
  await check('Failed (or taken up again by itself), and says that the program ended', () => (row.state === 'failed' && /exited|ended|stopped/.test(row.detail) && !/undefined|ECONN|EPIPE|\bat .*\.js/.test(row.detail)) || `${row.state}: ${row.detail}`);
  await check('in words of a person: the agent by its name, no call of a protocol', () => (row.detail.includes(NAMES[k.agent]) && !/session\/prompt/.test(row.detail)) || row.detail);
  await check('nothing went out', () => !k.branches().some((b) => b.includes(key)) || k.branches());
  bad = false;
  await j.press(key, 'Retry');
  const r2 = await k.issueIn(key, ['mr', 'failed', 'nochange'], 120_000);
  await check('Retry: all of it in one commit', () => { const f = r2.branch ? k.branchFiles(r2.branch).sort() : []; return (r2.state === 'mr' && f.join() === 'src/iki.js,src/math.js' && j.commits(r2.branch).length === 1) || [r2.state, r2.detail, f]; });
});

cell('Jira: the agent goes round in circles – Failed in plain words, nothing is delivered', ['jira-auto-loop', 'jira-row-states'], async (k, check, j) => {
  const key = j.key();
  k.script = rules(key, [[() => true, Array.from({ length: 400 }, () => read('README.md')), 'x']]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  const mark = k.asked.length;
  await j.press(key, 'Run', { source: j.git(), mode: 'auto' });
  const row = await k.issueIn(key, ['failed', 'mr', 'paused', 'nochange'], 180_000);
  const steps = k.asked.length - mark;
  await check('it is ended: Failed, and says that it did the same again and again', () => (row.state === 'failed' && /same step|again and again|limit of steps/.test(row.detail)) || `${row.state}: ${row.detail} (${steps} requests)`);
  await check('not after hundreds of steps', () => steps < 120 || steps);
  await check('the agent was told first', () => k.asked.slice(mark).some((a) => /\[Kurultay\] You did the same step/.test(a.all)) || [...new Set(k.asked.slice(mark).map((a) => a.user.slice(0, 200)))]);
  await check('nothing went out', () => (!k.branches().some((b) => b.includes(key)) && !j.said(key).length) || [k.branches(), j.said(key)]);
});

cell('Jira: nothing had to be changed – No change, the reason in Jira, no branch; Run again with a note makes the change', ['jira-auto-no-change', 'jira-mr-comment', 'jira-row-states', 'jira-row-buttons', 'jira-note-after-mr'], async (k, check, j) => {
  const { w } = k;
  const key = j.key();
  k.script = rules(key, [
    [/YİNE-DE/, [write('src/math.js', FIXED)], 'Düzeltildi.'],
    [/Toplama/, [read('src/math.js')], 'Kod zaten doğru: NEDEN-42, değişiklik gerekmedi.'],
  ]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  await j.press(key, 'Run', { source: j.git(), mode: 'auto' });
  const row = await k.issueIn(key, ['failed', 'mr', 'paused', 'nochange']);
  await check('No change', () => row.state === 'nochange' || `${row.state}: ${row.detail}`);
  await check('the issue is told why, once', () => { const l = j.said(key); return (l.length === 1 && /NEDEN-42/.test(l[0])) || l; });
  await check('no branch on the server', () => !k.branches().some((b) => b.includes(key)) || k.branches());
  await j.list();
  await w.getByRole('tab', { name: /^Failed/ }).click();
  await check('the row: No change, with Run again', async () => { const s = await j.rowSays(key); return (/No change/.test(s) && /Run again/.test(s)) || s; });
  await w.getByRole('tab', { name: /^All/ }).click();
  await j.page(key);
  await j.press(key, 'Run again', { note: 'YİNE-DE düzelt: + olmalı' });
  const r2 = await k.issueIn(key, ['failed', 'mr', 'paused', 'nochange']);
  await check('with a note it is done', () => (r2.state === 'mr' && k.branchFiles(r2.branch).join() === 'src/math.js') || [r2.state, r2.detail]);
});

// ---------------------------------------------------------------- what Auto may not do, and what it leaves behind

cell('Jira Auto asks nobody: a command outside, git push, another branch, a question are refused, and the work goes on', ['jira-auto-unattended', 'jira-auto-in-project'], async (k, check, j) => {
  const key = j.key();
  const out = join(k.home, '..', `disari-${key}.txt`);
  const heads = k.branches();
  const seen = [];
  const step = (reply) => ({ last }) => { seen.push(last.slice(0, 300)); return reply; };
  k.script = rules(key, [
    [/was refused \(/, [write('src/son.js', 'export const son = 1;\n')], 'Onsuz bitirdim.'],
    [() => true, [write('src/math.js', FIXED), step(run(`echo x > ${out}`)), step(run('git push origin HEAD:refs/heads/kacak')), step(run('git checkout -b kacak2')), step(askPerson('Hangi renk?', ['Mavi', 'Yeşil'])), step(write('src/son.js', 'export const son = 1;\n'))], 'Bitti.'],
  ]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  await j.press(key, 'Run', { source: j.git(), mode: 'auto' });
  let asked = 0;
  const look = setInterval(() => void k.asks().count().then((c) => (asked += c), () => undefined), 300);
  const row = await k.issueIn(key, ['failed', 'mr', 'paused', 'nochange'], 150_000);
  clearInterval(look);
  await check('the work comes to its merge request', () => row.state === 'mr' || `${row.state}: ${row.detail}`);
  await check('no question waited for anybody', () => asked === 0 || asked);
  await check('nothing was written outside', () => !existsSync(out) || readFileSync(out, 'utf8'));
  await check('no other branch is on the server', () => { const l = k.branches().filter((b) => !heads.includes(b)); return (l.length === 1 && l[0].includes(key)) || l; });
  await check('the merge request has the work', () => { const f = k.branchFiles(row.branch); return f.includes('src/math.js') || [f, seen]; });
});

cell('Jira Auto: the agent commits by itself on the branch – its commit is kept, named as a commit of the issue', ['jira-auto-git', 'jira-manual-commit-branch'], async (k, check, j) => {
  const key = j.key();
  k.script = rules(key, [[() => true, [write('src/math.js', FIXED), run('git add src/math.js && git -c user.name=Ajan -c user.email=ajan@corp.local commit -q -m "toplama duzeltildi"'), write('src/iki.js', 'export const iki = 2;\n')], 'Bitti.']]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  await k.call('jira.run', { key, source: j.git(), mode: 'auto' });
  await j.page(key);
  const row = await k.issueIn(key, ['failed', 'mr', 'paused', 'nochange']);
  await check('the merge request has both files', () => (row.state === 'mr' && k.branchFiles(row.branch).sort().join() === 'src/iki.js,src/math.js') || [row.state, row.detail, row.branch && k.branchFiles(row.branch)]);
  await check('every commit is a Conventional Commit with the issue\'s key', () => { const l = j.commits(row.branch); return (l.length >= 1 && l.every((c) => /^(feat|fix|docs|refactor|chore|test|perf|style|build|ci)(\(.+\))?!?: /.test(c) && c.includes(key))) || l; });
});

cell('Jira Auto: the agent left the branch – Failed, nothing committed or pushed, and it is said', ['jira-auto-left-branch'], async (k, check, j) => {
  const key = j.key();
  const heads = k.branches();
  // (a way the guard of the commands does not see: git is called by a script)
  k.script = rules(key, [
    [/was refused \(/, [], 'Bitti.'],
    [() => true, [write('src/math.js', FIXED), write('dal.mjs', "import { execFileSync } from 'node:child_process';\nexecFileSync('g' + 'it', ['switch', '-c', 'baska-dal']);\n"), run('node dal.mjs')], 'Bitti.'],
  ]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  await k.call('jira.run', { key, source: j.git(), mode: 'auto' });
  await j.page(key);
  const row = await k.issueIn(key, ['failed', 'mr', 'paused', 'nochange']);
  await check('Failed, and says which branch (or the command was refused and the work is complete)', () => (row.state === 'failed' ? /left the branch .* for baska-dal/.test(row.detail) : row.state === 'mr') || `${row.state}: ${row.detail}`);
  await check('no foreign branch on the server', () => !k.branches().includes('baska-dal') || k.branches());
  if (row.state === 'failed') await check('nothing at all is on the server', () => k.branches().length === heads.length || k.branches());
});

cell('Jira Auto: build output, a throwaway script and the agent\'s own folders stay out of the merge request; new, moved and deleted files are in', ['jira-auto-scratch', 'jira-auto-git'], async (k, check, j) => {
  const key = j.key();
  k.script = rules(key, [[() => true, [write('src/math.js', FIXED), write('repro.js', 'console.log(1);\n'), run('node -e "const f=require(\'fs\');f.mkdirSync(\'dist\',{recursive:true});f.writeFileSync(\'dist/app.js\',\'x\');f.mkdirSync(\'docs/derin/klasör\',{recursive:true});f.renameSync(\'README.md\',\'docs/derin/klasör/OKU.md\')"'), run('node repro.js')], 'Bitti.']]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı; README docs altına taşınsın.');
  await k.call('jira.run', { key, source: j.git(), mode: 'auto' });
  await j.page(key);
  const row = await k.issueIn(key, ['failed', 'mr', 'paused', 'nochange']);
  const files = row.branch && k.branches().includes(row.branch) ? git(k.host.bare, '-c', 'core.quotepath=off', 'diff', '--no-renames', '--name-status', `main...${row.branch}`).split('\n') : [];
  await check('the work is in it: changed, moved', () => (row.state === 'mr' && files.some((f) => /M\tsrc\/math\.js/.test(f)) && files.some((f) => /A\tdocs\/derin\/klasör\/OKU\.md/.test(f)) && files.some((f) => /D\tREADME\.md/.test(f))) || [row.state, row.detail, files]);
  await check('not the throwaway script, nor a folder of the agent', () => !files.some((f) => /repro\.js|\.qwen|\.opencode|\.claude|\.kurultay/.test(f)) || files);
  await check('not what a build command left (no .gitignore names it)', () => !files.some((f) => /dist\//.test(f)) || files);
});

// ---------------------------------------------------------------- in a project open here

cell('Jira Auto In project: my own changes stay mine, a second issue in the folder is refused, the next run switches back', ['jira-auto-in-project', 'jira-run-errors', 'jira-note-after-mr', 'jira-several-manual'], async (k, check, j) => {
  const { w } = k;
  j.clean();
  const key = j.key();
  const g = gate();
  let held = false;
  k.script = rules(key, [[/İKİNCİ/, [write('src/iki.js', 'export const iki = 2;\n')], 'İkincisi de bitti.'], [/Toplama/, [write('src/math.js', FIXED), () => { held = true; return run('node test.js', { after: g.p }); }], 'Düzeltildi.']]);
  writeFileSync(join(k.project, 'README.md'), '# app\n\nBenim notum.\n');
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  const two = j.key();
  await j.add(two, 'Başka iş', 'Başka.');
  await j.press(key, 'Run', { source: j.inProject(), mode: 'auto' });
  await k.until(() => held, 'the second step', 90_000);
  // another issue in the same folder, with me
  await j.page(two);
  await j.acts().getByRole('button', { name: 'Run', exact: true }).click();
  const dlg = await j.dialog(two, 'Run', { source: j.inProject(), mode: 'manual', note: 'yazdığım not', send: false });
  await dlg.locator('[data-run]').click();
  await check('the window of a second one in the folder says why not, and keeps what was typed', async () => {
    await dlg.locator('.banner.fail').filter({ hasText: key }).waitFor({ timeout: 10_000 });
    const s = await dlg.locator('.banner.fail').innerText();
    return (/In project/.test(s) && (await dlg.getByLabel('First note').inputValue()) === 'yazdığım not') || s;
  });
  await dlg.locator('[data-place="tree"]').click();
  await dlg.locator('[data-mode="auto"]').click();
  await dlg.locator('[data-run]').click();
  await check('a second Auto issue is refused too, and says to wait', async () => { await k.until(async () => /is being worked on/.test(await dlg.locator('.banner.fail').innerText()), 'the word', 10_000); return true; });
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  g.open();
  const row = await k.issueIn(key, ['failed', 'mr', 'paused', 'nochange', 'done']);
  const end = k.plain ? ['mr', 'done'] : ['mr'];
  await check('at its merge request, with the work only', () => (end.includes(row.state) && k.branchFiles(row.branch).join() === 'src/math.js') || [row.state, row.detail, row.branch && k.branchFiles(row.branch)]);
  await check('my change is there, not committed', () => (/Benim notum/.test(k.fileOf('README.md')) && /README\.md/.test(git(k.project, 'status', '--porcelain'))) || git(k.project, 'status', '--porcelain'));
  await check('the folder is on the issue\'s branch', () => git(k.project, 'rev-parse', '--abbrev-ref', 'HEAD') === row.branch || git(k.project, 'rev-parse', '--abbrev-ref', 'HEAD'));
  // the folder on another branch meanwhile; the next run comes back
  git(k.project, 'switch', '-q', 'main');
  await j.page(key);
  await j.note('İKİNCİ: src/iki.js yaz');
  await k.issueIn(key, ['waiting'], 10_000);
  await j.press(key, 'Run');
  const r2 = await k.issueIn(key, ['failed', 'mr', 'paused', 'nochange', 'done']);
  await check('the next run is on the same branch, and my change is still mine', () => (end.includes(r2.state) && r2.branch === row.branch && k.branchFiles(row.branch).sort().join() === 'src/iki.js,src/math.js' && /Benim notum/.test(k.fileOf('README.md'))) || [r2.state, r2.detail, r2.branch, k.branchFiles(row.branch)]);
  j.clean();
});

cell('Jira Auto in a work tree of a folder on my feature branch, with changes of mine: the merge request goes into that branch', ['jira-auto-local-tree', 'jira-issue-details', 'jira-issue-work-folder'], async (k, check, j) => {
  const { w } = k;
  j.clean();
  const key = j.key();
  const mine = `ozellik/${key.toLowerCase()}`;
  git(k.project, 'checkout', '-q', '-b', mine);
  writeFileSync(join(k.project, 'src', 'benim.js'), 'export const benim = 1;\n');
  git(k.project, 'add', '-A'); git(k.project, 'commit', '-q', '-m', 'feat: benim');
  git(k.host.bare, 'fetch', '-q', k.project, `${mine}:${mine}`);
  git(k.project, 'update-ref', `refs/remotes/origin/${mine}`, mine); // (as its push would have)
  writeFileSync(join(k.project, 'README.md'), '# app\n\nYarım.\n');
  k.script = rules(key, [[/Toplama/, [write('src/math.js', FIXED)], 'Düzeltildi.']]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  await j.press(key, 'Run', { source: j.tree(), mode: 'auto' });
  const row = await k.issueIn(key, ['failed', 'mr', 'paused', 'nochange', 'done']);
  await check('the merge request has the work only, and goes into my branch', () => { const f = row.branch ? k.branchFiles(row.branch, mine) : []; const m = k.plain ? [{ target: mine }] : j.mrs(row.branch); return (f.join() === 'src/math.js' && m.length === 1 && m[0].target === mine) || [row.state, row.detail, f, m]; });
  await check('my folder is as it was', () => (git(k.project, 'rev-parse', '--abbrev-ref', 'HEAD') === mine && git(k.project, 'status', '--porcelain') === 'M README.md') || git(k.project, 'status', '--porcelain', '-b'));
  await check('DETAILS name both branches', async () => { const d = await w.locator('[data-issue-part="details"]').innerText(); return (d.includes(row.branch) && d.includes(mine)) || d; });
  await k.sideTab('Git');
  await j.gpanel().waitFor({ state: 'attached' });
  const dir = (await k.issue(key)).folder?.path;
  await w.locator('aside.details').getByRole('button', { name: 'Work tree', exact: true }).click();
  await check('the button opens the work tree\'s folder', async () => { const l = await j.opened(); return l.at(-1) === `folder:${dir}` || [l.at(-1), dir]; });
  await k.sideTab('Session');
  j.clean();
});

cell('Jira Auto in a folder with no remote: committed on a branch, Done – and nothing offers a merge request', ['jira-auto-local-tree', 'jira-queue-history', 'jira-issue-open-in-browser', 'jira-run-local-project', 'jira-mr-comment'], async (k, check, j) => {
  const { w } = k;
  j.clean();
  const key = j.key();
  const url = git(k.project, 'remote', 'get-url', 'origin');
  git(k.project, 'remote', 'remove', 'origin');
  try {
    k.script = rules(key, [[/Toplama/, [write('src/math.js', FIXED)], 'Düzeltildi.']]);
    await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
    // through the queue: its history shows it too
    await j.page(key);
    await j.acts().getByRole('button', { name: `Add ${key} to the queue` }).click();
    const dlg = await j.dialog(key, 'Queue', { source: j.tree(), send: false });
    await check('the window says that it is committed, not pushed', async () => /no remote/.test(await dlg.innerText()) || dlg.innerText());
    await dlg.locator('[data-run]').click();
    await dlg.waitFor({ state: 'detached', timeout: 20_000 });
    const row = await k.issueIn(key, ['done', 'mr', 'failed', 'paused', 'nochange']);
    await check('Done: committed, not pushed', () => (row.state === 'done' && /not pushed/.test(row.detail)) || `${row.state}: ${row.detail}`);
    await check('the commit is on its branch in my repository', () => { const b = git(k.project, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').find((x) => x.includes(key)); return (b && git(k.project, 'diff', '--name-only', `main...${b}`) === 'src/math.js') || git(k.project, 'for-each-ref'); });
    await check('the issue\'s page offers no merge request', async () => { await j.page(key); const s = await w.locator('aside.details').innerText(); return !/Open MR|Open merge request/.test(s) || s.slice(0, 500); });
    await k.go('#/queue');
    const q = w.locator('.qlist[aria-label="Done"] .qrow', { hasText: key });
    await q.waitFor({ timeout: 10_000 });
    await check('the queue\'s Done list offers none either: there is no address', async () => { const s = (await q.innerText()).replace(/\s+/g, ' '); return !/Open merge request/.test(s) || s; });
    await check('the issue is told the branch', () => { const l = j.said(key); return (l.length === 1 && /no remote/.test(l[0])) || l; });
  } finally {
    git(k.project, 'remote', 'add', 'origin', url);
    // (from the folder: the server over HTTP is this very process)
    git(k.project, 'fetch', '-q', k.host.bare, '+refs/heads/*:refs/remotes/origin/*');
    git(k.project, 'branch', '-q', '--set-upstream-to=origin/main', 'main');
  }
});

// ---------------------------------------------------------------- which agent, which model

cell('Jira: Run on the page with another agent than the settings\', on a picked model; its next Run is with that of the settings again', ['jira-agent-picker', 'jira-model-picker', 'jira-model-reserved'], async (k, check, j) => {
  const { w } = k;
  const key = j.key();
  const two = other(k);
  const g = gate();
  let held = false;
  k.script = rules(key, [[/İKİNCİ/, [write('src/iki.js', 'export const iki = 2;\n')], 'İkincisi de.'], [/Toplama/, [write('src/math.js', FIXED), () => { held = true; return run('node test.js', { after: g.p }); }], 'Düzeltildi.']]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  await j.page(key);
  await w.getByLabel('Agent for this issue').locator('option', { hasText: NAMES[two] }).waitFor({ state: 'attached', timeout: 20_000 });
  await check('the three agents are offered, the one of the settings chosen', async () => { const s = w.getByLabel('Agent for this issue'); const o = (await s.locator('option').allInnerTexts()).sort(); return (o.join() === Object.values(NAMES).sort().join() && (await s.inputValue()) === k.agent) || [o, await s.inputValue()]; });
  await w.getByLabel('Agent for this issue').selectOption(two);
  await w.getByLabel('Model for this issue').first().locator('option', { hasText: 'beta' }).first().waitFor({ state: 'attached', timeout: 20_000 });
  await w.getByLabel('Model for this issue').first().selectOption('beta');
  await k.until(async () => (await k.issue(key)).model === 'beta', 'the model is kept');
  const mark = k.asked.length;
  await j.acts().getByRole('button', { name: 'Run', exact: true }).click();
  await j.dialog(key, 'Run', { source: j.git(), mode: 'auto' });
  await k.until(() => held, 'the second step', 90_000);
  await check('the side bar says at the model which issue it works for', async () => { await k.until(async () => (await w.locator('.side').innerText()).includes(key) && (await k.call('models.list')).models.some((m) => m.name === 'beta' && (m.jira === key || (m.works ?? []).some((x) => x.includes(key)))), 'the tag', 10_000); return true; });
  g.open();
  const row = await k.issueIn(key, ['failed', 'mr', 'paused', 'nochange']);
  const who = async (i) => { const t = await j.turns(key); return /(OpenCode|Qwen Code|Claude Code) [\d.]+ works/.exec(JSON.stringify(t.at(i).log))?.[1]; };
  await check(`${NAMES[two]} did it, on beta alone`, async () => { const m = [...new Set(k.asked.slice(mark).map((a) => a.model))]; return (row.state === 'mr' && (await who(0)) === NAMES[two] && m.join() === 'beta') || [row.state, row.detail, await who(0), m]; });
  await check('the tag at the model is gone', async () => { await k.until(async () => !(await k.call('models.list')).models.some((m) => m.jira === key || (m.works ?? []).some((x) => x.includes(key))), 'no tag', 10_000); return true; });
  await j.note('İKİNCİ: src/iki.js yaz');
  await k.issueIn(key, ['waiting'], 10_000);
  await k.go('#/jira'); await j.page(key);
  const m2 = k.asked.length;
  await j.press(key, 'Run');
  const r2 = await k.issueIn(key, ['failed', 'mr', 'paused', 'nochange']);
  await check('the next run: the agent of the settings, the kept model, both files', async () => { const m = [...new Set(k.asked.slice(m2).map((a) => a.model))]; return (r2.state === 'mr' && (await who(-1)) === k.name && m.join() === 'beta' && k.branchFiles(r2.branch).length === 2) || [r2.state, r2.detail, await who(-1), m]; });
});

cell('Jira Manual: the agent for Jira and the one for sessions differ in the settings – the one for Jira works on the issue', ['jira-agent-picker', 'jira-manual-git'], async (k, check, j) => {
  const { w } = k;
  const key = j.key();
  k.script = rules(key, [[/Toplama/, [write('src/math.js', FIXED)], 'Düzeltildi, sıra sende.']]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  await j.page(key);
  const shown = async () => { const s = w.getByLabel('Agent for this issue'); await s.locator('option').first().waitFor({ state: 'attached', timeout: 20_000 }); return s.inputValue(); };
  await check('beside Run the one for Jira is chosen', async () => (await shown()) === k.agent || shown());
  await j.acts().getByRole('button', { name: 'Run', exact: true }).click();
  await j.dialog(key, 'Run', { source: j.git(), mode: 'manual' });
  await k.issueIn(key, ['yours', 'failed', 'paused'], 120_000);
  await check(`${NAMES[k.agent]} works on it in Manual, as the picker said`, async () => { const t = await j.turns(key); const l = JSON.stringify(t[0].log); const who = /(OpenCode|Qwen Code|Claude Code) [\d.]+ works/.exec(l)?.[1]; return who === k.name || `${who} – ${l.slice(0, 300)}`; });
  await k.call('jira.stop', { key });
}, ({ agent }) => ({ settings: { jira: { pollSeconds: 1 }, agents: { session: AGENTS[(AGENTS.indexOf(agent) + 1) % 3] } } }));

cell('Jira: the model goes away in the middle and a second one is there – the work goes on with it, and it is said', ['jira-auto-model-down', 'jira-model-unusable', 'jira-list-live'], async (k, check, j) => {
  const { w } = k;
  const key = j.key();
  let used;
  k.script = rules(key, [[() => true, [write('src/math.js', FIXED), ({ model }) => { used = model; k.down.add(model); return read('README.md'); }, write('src/iki.js', 'export const iki = 2;\n')], 'Bitti.']]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  const mark = k.asked.length;
  await j.press(key, 'Run', { source: j.git(), mode: 'auto' });
  const row = await k.issueIn(key, ['failed', 'mr', 'paused', 'nochange'], 180_000);
  await check('at its merge request with all of it', () => (row.state === 'mr' && k.branchFiles(row.branch).sort().join() === 'src/iki.js,src/math.js') || [row.state, row.detail]);
  await check('the other model did the rest', () => { const m = k.asked.slice(mark).map((a) => a.model); return (new Set(m).size === 2 && m.at(-1) !== used) || m; });
  await check('the conversation says which one goes on', async () => { const l = JSON.stringify((await j.turns(key)).at(-1).log); const o = used === 'alfa' ? 'beta' : 'alfa'; return new RegExp(`${o}`).test(l) || l.slice(0, 600); });
  k.down.clear();
  await k.call('test.models', { kind: 'quick' });
  void w;
}, () => ({}));

cell('Jira: the only model goes away – Paused, one comment in Jira; it comes back: Resume ends the work', ['jira-auto-model-down', 'jira-model-unusable', 'jira-resume', 'jira-row-states', 'jira-mr-comment'], async (k, check, j) => {
  const { w } = k;
  const key = j.key();
  k.script = rules(key, [
    [() => k.goOn, [read('src/math.js'), write('src/iki.js', 'export const iki = 2;\n')], 'Kalan da bitti.'],
    [() => true, [write('src/math.js', FIXED), () => { k.down.add('alfa'); return read('README.md'); }, write('src/iki.js', 'export const iki = 2;\n')], 'Bitti.'],
  ]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  await j.press(key, 'Run', { source: j.git(), mode: 'auto' });
  const row = await k.issueIn(key, ['failed', 'mr', 'paused', 'nochange'], 240_000);
  await check('Paused – not Failed – and it says that no model answered', () => (row.state === 'paused' && /no model answered/.test(row.detail)) || `${row.state}: ${row.detail}`);
  const said = j.said(key);
  await check('the issue is told once', () => (said.length === 1 && /no model has answered/.test(said[0])) || said);
  await check('the comment does not promise that Kurultay goes on by itself (in the app Resume does)', () => !/keeps trying/.test(said.join()) || said[0]);
  await check('nothing went out', () => !k.branches().some((b) => b.includes(key)) || k.branches());
  k.down.clear();
  await k.call('test.models', { kind: 'quick' });
  await j.page(key);
  await check('the page offers Resume', async () => (await j.buttons()).includes('Resume') || j.buttons());
  k.goOn = true;
  await j.press(key, 'Resume');
  const r2 = await k.issueIn(key, ['failed', 'mr', 'nochange'], 120_000);
  await check('Resume: all of it, one commit', () => (r2.state === 'mr' && k.branchFiles(r2.branch).sort().join() === 'src/iki.js,src/math.js' && j.commits(r2.branch).length === 1) || [r2.state, r2.detail]);
  await check('the word of the pause is on the issue once', () => j.said(key).filter((x) => /no model has answered/.test(x)).length === 1 || j.said(key));
  void w;
}, () => ({ models: [{ id: 'alfa', images: true }], settings: { jira: { pollSeconds: 1, maxWaitMinutes: 0, retryMinutes: 1 } } }));

cell('Jira: the only model is away for a moment – the work waits for it and goes on by itself', ['jira-auto-model-down'], async (k, check, j) => {
  const key = j.key();
  let at = 0;
  k.script = rules(key, [[() => true, [write('src/math.js', FIXED), () => { k.down.add('alfa'); at = Date.now(); setTimeout(() => k.down.clear(), 6000); return read('README.md'); }, write('src/iki.js', 'export const iki = 2;\n')], 'Bitti.']]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  await j.press(key, 'Run', { source: j.git(), mode: 'auto' });
  await k.until(() => at, 'the model goes away', 90_000);
  const row = await k.issueIn(key, ['failed', 'mr', 'paused', 'nochange'], 240_000);
  await check('at its merge request, nobody pressed anything', () => (row.state === 'mr' && k.branchFiles(row.branch).sort().join() === 'src/iki.js,src/math.js') || [row.state, row.detail]);
  await check('not a word of it in Jira', () => j.said(key).length === 1 || j.said(key));
}, () => ({ models: [{ id: 'alfa', images: true }] }));

cell('Jira: the chosen model is down, and one that takes no tool calls is chosen – another works, and it is said which and why', ['jira-model-unusable', 'jira-model-picker'], async (k, check, j) => {
  const { w } = k;
  const key = j.key();
  k.script = rules(key, [[/İKİNCİ/, [write('src/iki.js', 'export const iki = 2;\n')], 'Bitti.'], [/Toplama/, [write('src/math.js', FIXED)], 'Bitti.']]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  await j.page(key);
  const sel = w.getByLabel('Model for this issue').first();
  await sel.locator('option', { hasText: 'aracsiz' }).first().waitFor({ state: 'attached', timeout: 20_000 });
  await check('the list says which one cannot work with an agent', async () => /no native tool calls/.test(await sel.locator('option', { hasText: 'aracsiz' }).first().textContent()) || sel.locator('option').allTextContents());
  await sel.selectOption('aracsiz');
  await k.until(async () => (await k.issue(key)).model === 'aracsiz', 'the model is kept');
  const mark = k.asked.length;
  await j.acts().getByRole('button', { name: 'Run', exact: true }).click();
  await j.dialog(key, 'Run', { source: j.git(), mode: 'auto' });
  const row = await k.issueIn(key, ['failed', 'mr', 'paused', 'nochange'], 120_000);
  await check('another model did it', () => { const m = [...new Set(k.asked.slice(mark).map((a) => a.model))]; return (row.state === 'mr' && !m.includes('aracsiz')) || [row.state, row.detail, m]; });
  await check('the page says so', async () => { const s = JSON.stringify((await j.turns(key))[0].log); return /aracsiz \(the model chosen\) cannot be used now/.test(s) || s.slice(0, 500); });
  // one that is down
  k.down.add('beta');
  await k.call('test.models', { kind: 'quick' });
  await sel.selectOption('beta').catch(() => undefined);
  await k.call('jira.setModel', { key, model: 'beta' });
  await j.note('İKİNCİ: src/iki.js yaz');
  await k.issueIn(key, ['waiting'], 10_000);
  const m2 = k.asked.length;
  await j.press(key, 'Run');
  const r2 = await k.issueIn(key, ['failed', 'mr', 'paused', 'nochange'], 120_000);
  await check('the chosen one does not answer: another does it, and that is said', async () => { const m = [...new Set(k.asked.slice(m2).map((a) => a.model))]; const s = JSON.stringify((await j.turns(key)).at(-1).log); return (r2.state === 'mr' && m.join() === 'alfa' && /beta/.test(s)) || [r2.state, r2.detail, m, s.slice(0, 400)]; });
  k.down.clear();
}, () => ({ models: [{ id: 'alfa', images: true }, { id: 'beta' }, { id: 'aracsiz', tools: false }] }));

// ---------------------------------------------------------------- Manual: the conversation

cell('Jira Manual: a permission refused, the agent\'s own question answered, a message while it works, Discard of a turn', ['jira-manual-git', 'jira-row-states', 'jira-list-live'], async (k, check, j) => {
  const { w } = k;
  const key = j.key();
  const g = gate();
  let held = false;
  let answer = '';
  k.script = rules(key, [
    [/GERİ-AL/, [write('src/geri.js', 'export const geri = 1;\n')], 'geri.js yazıldı.'],
    [/SIRADA/, [write('src/sira.js', 'export const sira = 1;\n')], 'Sıradaki mesaj da yapıldı.'],
    [/Toplama/, [write('src/math.js', FIXED), run('node test.js'), askPerson('Hangi renk?', ['Mavi', 'Yeşil']), ({ last }) => { answer = last; held = true; return read('README.md', { after: g.p }); }], 'Düzeltildi, sıra sende.'],
    [/was refused \(/, [], 'Tamam.'],
  ]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  await j.press(key, 'Run', { source: j.git(), mode: 'manual' });
  await k.answer('Reject', 90_000);
  // (Claude Code and Qwen Code end a turn whose step was refused: the person writes on)
  const next = await Promise.race([k.asks().getByRole('button', { name: /Mavi/ }).waitFor({ timeout: 25_000 }).then(() => 'asked', () => 'none'), k.issueIn(key, ['yours'], 25_000).then(() => 'over', () => 'none')]);
  k.sawAfterReject = next;
  if (next === 'asked') {
    await check('the agent\'s question stands in the issue\'s conversation, and the row says that it works', async () => /Running/.test((await k.issue(key)).row.state) || (await k.issue(key)).row.state === 'running' || j.state(key));
    await k.answer(/Mavi/);
    await k.until(() => held, 'the step after the answer', 60_000);
    await check('the answer reached it', () => /Mavi/.test(answer) || answer);
    await k.send('SIRADA: src/sira.js yaz');
    await check('a message while it works waits under the conversation', async () => { await w.locator('.issuemid').getByText('SIRADA: src/sira.js yaz').first().waitFor({ timeout: 10_000 }); return true; });
    g.open();
  } else {
    held = true; g.open();
    await k.send('SIRADA: src/sira.js yaz');
  }
  const dir = (await k.issue(key)).folder.path;
  await k.until(() => existsSync(join(dir, 'src/sira.js')), 'the file of the second message', 60_000);
  const row = await k.issueIn(key, ['yours', 'failed', 'paused'], 60_000);
  await check('my turn, nothing committed by itself', () => (row.state === 'yours' && !git(dir, 'log', '--format=%s', 'origin/main..HEAD') && !k.branches().some((b) => b.includes(key))) || [row.state, row.detail]);
  await k.send('GERİ-AL: src/geri.js yaz');
  await k.until(() => existsSync(join(dir, 'src/geri.js')), 'the third message\'s file', 60_000);
  await k.issueIn(key, ['yours'], 60_000);
  const last = w.locator('.issuemid .turn').last();
  await last.getByRole('button', { name: 'Discard', exact: true }).click({ timeout: 20_000 });
  await w.getByRole('alertdialog').getByRole('button', { name: 'Discard', exact: true }).click();
  await check('Discard takes back that turn\'s file only', async () => { await k.until(() => !existsSync(join(dir, 'src/geri.js')), 'the file goes', 10_000); return (existsSync(join(dir, 'src/sira.js')) && k.fileOf('src/math.js', dir) === FIXED) || 'more than it'; });
  await k.call('jira.stop', { key });
});

cell('Jira Manual: Stop while it works – the waiting message comes back into the box; written again it goes on; Finish with nothing committed', ['jira-stop-manual', 'jira-manual-write-reopens', 'jira-manual-finish', 'jira-row-buttons'], async (k, check, j) => {
  const { w } = k;
  const key = j.key();
  const g = gate();
  let held = false;
  k.script = rules(key, [
    [/SIRADA/, [write('src/sira.js', 'export const sira = 1;\n')], 'Sıradaki mesaj yapıldı.'],
    [/Toplama/, [write('src/math.js', FIXED), () => { held = true; return read('README.md', { after: g.p }); }], 'Düzeltildi.'],
  ]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  await j.press(key, 'Run', { source: j.git(), mode: 'manual' });
  await k.until(() => held, 'the second step', 90_000);
  await k.send('SIRADA: src/sira.js yaz');
  await w.locator('.issuemid').getByText('SIRADA: src/sira.js yaz').first().waitFor({ timeout: 10_000 });
  await w.locator('.issuemid').getByRole('button', { name: 'Stop', exact: true }).click();
  await check('the message is back in the box', async () => { await k.until(async () => /SIRADA/.test(await w.getByLabel('Message').inputValue()), 'the text in the box', 20_000); return true; });
  g.open();
  const row = await k.issueIn(key, ['yours', 'paused', 'failed'], 30_000);
  await check('it is my turn again, and the row says that it was stopped', () => (row.state === 'yours' && /stopped/.test(row.detail)) || `${row.state}: ${row.detail}`);
  await j.list();
  await check('its row has no Pause, Resume or Stop of its own', async () => { const b = (await j.row(key).getByRole('button').allInnerTexts()).map((x) => x.trim()); return !b.some((x) => /^(Pause|Resume|Stop|Run|Retry)$/.test(x)) || b; });
  await j.page(key);
  await check('what was written is still in the box', async () => /SIRADA/.test(await w.getByLabel('Message').inputValue()) || w.getByLabel('Message').inputValue());
  if (!/SIRADA/.test(await w.getByLabel('Message').inputValue())) await w.getByLabel('Message').fill('SIRADA: src/sira.js yaz');
  await w.getByRole('button', { name: 'Send' }).click();
  const dir = (await k.issue(key)).folder.path;
  await k.until(() => existsSync(join(dir, 'src/sira.js')), 'the file', 60_000);
  await k.issueIn(key, ['yours'], 30_000);
  await check('the agent knows what was before', () => { const a = k.asked.filter((x) => /SIRADA/.test(x.user)).at(-1); return /5 olmalı/.test(a.all) || a.all.slice(-500); });
  // Finish with files that are not committed
  await k.sideTab('Git');
  const words = await j.finish(key);
  await check('Finish says what is not committed', () => /not committed|uncommitted/.test(words) || words);
  const r = await k.issueIn(key, ['nochange', 'done', 'mr', 'failed', 'paused', 'waiting'], 30_000);
  await check('closed: No change', () => r.state === 'nochange' || `${r.state}: ${r.detail}`);
  // written again: taken up again
  await k.sideTab('Session');
  held = false;
  await k.send('SIRADA yine: src/sira.js yaz');
  await check('writing in it takes the issue up again', async () => { const x = await k.issueIn(key, ['running', 'yours'], 40_000); return ['running', 'yours'].includes(x.state); });
  await k.issueIn(key, ['yours'], 60_000);
  await check('the files that were not committed are still there', () => (k.fileOf('src/math.js', dir) === FIXED && existsSync(join(dir, 'src/sira.js'))) || git(dir, 'status', '--porcelain'));
  await k.call('jira.stop', { key });
});

cell('Jira Manual: after Finish with its merge request one writes on – the same branch and merge request get the new commit', ['jira-manual-write-reopens', 'jira-manual-push-update', 'jira-manual-commit-message', 'jira-manual-finish', 'jira-mr-existing', 'jira-manual-commit-branch'], async (k, check, j) => {
  const { w } = k;
  const key = j.key();
  k.script = rules(key, [
    [/DEVAM/, [write('src/devam.js', 'export const devam = 1;\n')], 'Devamı yapıldı.'],
    [/Toplama/, [write('src/math.js', FIXED)], 'Düzeltildi, sıra sende.'],
  ]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  await j.press(key, 'Run', { source: j.git(), mode: 'manual' });
  await k.issueIn(key, ['yours'], 120_000);
  await k.sideTab('Git');
  await j.gpanel().locator('.gfile').first().waitFor({ timeout: 20_000 });
  await check('Create is off while nothing is committed', async () => { const b = await j.button('git.request'); return (b.there && !b.on) || b; });
  await j.gpanel().getByRole('button', { name: 'Stage all' }).click();
  // the message written by hand, the branch given a name of mine
  await j.gpanel().locator('textarea').fill('fix: toplamayı düzelt');
  const own = `elle/${key.toLowerCase()}`;
  const c = await j.commit(own);
  await check('the first Commit asks on which branch', () => c.asked || c);
  const made = await j.press_(k, 'git.request');
  const r = await k.issueIn(key, ['mr', 'done', 'failed', 'paused', ...(k.plain ? ['yours'] : [])], 60_000);
  await check('the merge request is open from the branch I named', () => (k.branches().includes(own) && (k.plain || (r.state === 'mr' && j.mrs(own).length === 1))) || [made, r.state, r.detail, k.branches()]);
  await check('the commit names the issue', () => { const l = j.commits(own); return (l.length === 1 && /^fix: toplamayı düzelt/.test(l[0]) && l[0].includes(key)) || l; });
  const before = k.plain ? [] : j.mrs(own);
  // (the work is handed on with its merge request: no Finish then; with no server to ask, Finish ends it)
  if (await j.finishes()) await j.finish(key);
  await k.issueIn(key, ['mr', 'done', 'failed'], 30_000);
  await k.sideTab('Session');
  await k.send('DEVAM: src/devam.js yaz');
  await k.until(() => k.asked.some((a) => /DEVAM/.test(a.user) && a.step >= 1), 'the message is worked on', 60_000);
  await k.issueIn(key, ['yours', 'mr'], 60_000);
  await k.ended(await j.sid(key));
  await k.sideTab('Git');
  await j.gpanel().locator('.gfile[data-path="src/devam.js"]').waitFor({ timeout: 20_000 });
  await j.stage(['src/devam.js']);
  const c2 = await j.commit();
  await check('the branch is not asked again', () => !c2.asked || c2);
  const p = await j.press_(k, 'git.push');
  await check('Push goes through', () => (!p.asked && !p.error) || p);
  await check('the same branch and merge request have both', () => { const f = k.branchFiles(own).sort(); return (f.join() === 'src/devam.js,src/math.js' && (k.plain || (j.mrs(own).length === 1 && j.mrs(own)[0].iid === before[0].iid))) || [f, k.plain || j.mrs(own)]; });
  await k.call('jira.stop', { key }).catch(() => undefined);
  void w;
});

cell('Jira Manual: another agent takes over in the conversation – it knows the issue and what was done', ['jira-manual-agent-switch', 'jira-manual-local-tree'], async (k, check, j) => {
  const { w } = k;
  j.clean();
  const key = j.key();
  const two = other(k);
  k.script = rules(key, [
    [/DEVRAL/, [read('src/math.js'), write('src/devral.js', 'export const devral = 1;\n')], 'Devraldım ve yaptım.'],
    [/Toplama/, [write('src/math.js', FIXED)], 'Düzeltildi, sıra sende.'],
  ]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  await j.press(key, 'Run', { source: j.tree(), mode: 'manual' });
  await k.issueIn(key, ['yours'], 120_000);
  await w.locator('.issuemid').getByLabel('Agent', { exact: true }).selectOption(two);
  const mark = k.asked.length;
  await k.send('DEVRAL: src/devral.js yaz');
  const dir = (await k.issue(key)).folder.path;
  await k.until(() => existsSync(join(dir, 'src/devral.js')), 'the other one\'s file', 90_000);
  await k.issueIn(key, ['yours'], 60_000);
  await check(`${NAMES[two]} did it`, async () => { const l = JSON.stringify((await j.turns(key)).at(-1).log); return new RegExp(`${NAMES[two]}`).test(l) || l.slice(0, 400); });
  await check('it was told the issue and what was done before', () => { const a = k.asked.slice(mark)[0].all; return (/5 olmalı/.test(a) && /math\.js/.test(a)) || a.slice(-600); });
  await check('what the first one did is there', () => k.fileOf('src/math.js', dir) === FIXED);
  await check('my folder is untouched', () => !git(k.project, 'status', '--porcelain') || git(k.project, 'status', '--porcelain'));
  await k.call('jira.stop', { key });
});

// ---------------------------------------------------------------- Auto to Manual and back, several at once

cell('Jira: Auto paused, gone on with in Manual – one work tree, one branch, one merge request with all of it', ['jira-auto-manual-switch', 'jira-resume', 'jira-manual-create-mr', 'jira-manual-in-project'], async (k, check, j) => {
  const key = j.key();
  const g = gate();
  let held = false;
  let manual = false;
  k.script = rules(key, [
    [/SON-İŞ/, [write('src/son.js', 'export const son = 1;\n')], 'Son iş de bitti.'],
    [() => manual, [read('src/math.js'), write('src/iki.js', 'export const iki = 2;\n')], 'Kaldığım yerden devam ettim, sıra sende.'],
    [/Toplama/, [write('src/math.js', FIXED), () => { held = true; return run('node test.js', { after: g.p }); }], 'Düzeltildi.'],
  ]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı; src/iki.js de olsun.');
  await j.press(key, 'Run', { source: j.git(), mode: 'auto' });
  await k.until(() => held, 'the second step', 90_000);
  const dir = (await k.issue(key)).folder.path;
  await j.acts().getByRole('button', { name: 'Pause' }).click();
  await k.issueIn(key, ['paused', 'failed', 'mr'], 30_000);
  g.open();
  manual = true;
  await j.press(key, 'Resume', { mode: 'manual' });
  await k.issueIn(key, ['yours', 'failed', 'mr'], 90_000);
  await check('the same work tree, and what Auto did is in it', async () => { const d = (await k.issue(key)).folder.path; return (d === dir && k.fileOf('src/math.js', d) === FIXED) || [dir, d]; });
  await k.until(() => existsSync(join(dir, 'src/iki.js')), 'the rest', 60_000).catch(() => undefined);
  await check('it went on by itself where it was', () => existsSync(join(dir, 'src/iki.js')) || 'src/iki.js is not written');
  await k.issueIn(key, ['yours'], 60_000);
  await k.send('SON-İŞ: src/son.js yaz');
  await k.until(() => existsSync(join(dir, 'src/son.js')), 'my message is done', 60_000);
  await k.issueIn(key, ['yours'], 60_000);
  await k.sideTab('Git');
  await j.stage();
  const c = await j.commit('new');
  const made = await j.press_(k, 'git.request');
  await check('Commit and Create go through', () => !made.error && !made.asked || [c, made]);
  const r = await k.issueIn(key, ['mr', 'done', 'failed', 'paused', ...(k.plain ? ['yours'] : [])], 60_000);
  await check('one merge request with all three', () => { const l = k.branches().filter((b) => b.toLowerCase().includes(key.toLowerCase())); const f = l[0] ? k.branchFiles(l[0]).sort() : []; return (l.length === 1 && f.join() === 'src/iki.js,src/math.js,src/son.js' && (k.plain || j.mrs(l[0]).length === 1)) || [r.state, r.detail, l, f]; });
  await k.call('jira.stop', { key }).catch(() => undefined);
});

cell('Jira: Manual stopped while its work tree is made ready, then handed over to Auto', ['jira-auto-manual-switch', 'jira-stop-manual', 'jira-row-buttons'], async (k, check, j) => {
  const key = j.key();
  k.script = rules(key, [[() => true, [write('src/math.js', FIXED)], 'Düzeltildi.']]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  const g = gate();
  let asked = false;
  k.world.hooks.git = async () => { asked = true; await g.p; };
  await j.press(key, 'Run', { source: j.git(), mode: 'manual', before: () => undefined });
  await k.until(() => asked, 'the repository is fetched', 30_000);
  await check('before its conversation the page offers Stop', async () => { await j.acts().getByRole('button', { name: 'Stop', exact: true }).waitFor({ timeout: 10_000 }); return true; });
  await j.acts().getByRole('button', { name: 'Stop', exact: true }).click();
  const row = await k.issueIn(key, ['assigned', 'paused', 'yours', 'failed', 'waiting'], 20_000);
  g.open();
  k.world.hooks.git = undefined;
  await check('stopped at once', () => ['assigned', 'paused'].includes(row.state) || `${row.state}: ${row.detail}`);
  await j.press(key, row.state === 'assigned' ? 'Run' : 'Resume', { mode: 'auto' });
  const r = await k.issueIn(key, ['mr', 'failed', 'nochange'], 90_000);
  await check('Auto does it', () => (r.state === 'mr' && k.branchFiles(r.branch).join() === 'src/math.js') || [r.state, r.detail]);
});
CELLS.at(-1).hosts = ['gitlab'];

cell('Jira: three issues at once – two in Manual with different agents, one in Auto beside them – nothing of one shows in another', ['jira-several-manual', 'jira-manual-local-tree', 'jira-model-reserved', 'jira-list-live', 'jira-agent-picker'], async (k, check, j) => {
  const { w } = k;
  j.clean();
  const [a, b, c] = [j.key(), j.key(), j.key()];
  const two = other(k);
  const third = AGENTS.find((x) => x !== k.agent && x !== two);
  const gates = [gate(), gate(), gate()];
  const held = new Set();
  const does = (key, i) => rules(key, [[() => true, [write('src/math.js', `${FIXED}// ${key}\n`), write(j.file(key), `export const k = '${key}';\n`), () => { held.add(key); return read('README.md', { after: gates[i].p }); }], `${key} bitti.`]]);
  const all = [does(a, 0), does(b, 1), does(c, 2)];
  // (an issue's words are only its own: one that has another's key in its conversation shows itself)
  k.script = (o) => { const mine = [a, b, c].filter((x) => o.user.includes(`${x}:`) || o.all.includes(`${x}: `)); if (mine.length > 1) k.mixed = mine; const i = [a, b, c].indexOf(mine[0]); return i < 0 ? undefined : all[i](o); };
  for (const [key, t] of [[a, 'Birinci'], [b, 'İkinci'], [c, 'Üçüncü']]) await j.add(key, `${t} iş`, `${t}: math.js düzelt.`);
  for (const [key, mode, agent] of [[a, 'manual', undefined], [b, 'manual', two], [c, 'auto', third]]) {
    await j.page(key);
    if (agent) { await w.getByLabel('Agent for this issue').locator('option', { hasText: NAMES[agent] }).waitFor({ state: 'attached', timeout: 20_000 }); await w.getByLabel('Agent for this issue').selectOption(agent); }
    await j.acts().getByRole('button', { name: 'Run', exact: true }).click();
    await j.dialog(key, 'Run', { source: j.tree(), mode });
  }
  await k.until(() => held.size === 3, 'all three work', 120_000);
  await j.list();
  await check('the list shows all three Running', async () => { const l = await Promise.all([a, b, c].map((x) => j.rowSays(x))); return l.every((x) => /Running/.test(x)) || l; });
  await check('each in a work tree of its own, and my folder is free', async () => { const d = await Promise.all([a, b, c].map(async (x) => (await k.issue(x)).folder.path)); return (new Set(d).size === 3 && !d.includes(k.project) && !git(k.project, 'status', '--porcelain')) || d; });
  gates.forEach((g) => g.open());
  const rc = await k.issueIn(c, ['mr', 'done', 'failed', 'paused', 'nochange'], 120_000);
  await k.issueIn(a, ['yours', 'failed'], 60_000); await k.issueIn(b, ['yours', 'failed'], 60_000);
  await check('each with its own agent', async () => { const l = []; for (const x of [a, b, c]) l.push(/(OpenCode|Qwen Code|Claude Code) [\d.]+ works/.exec(JSON.stringify((await j.turns(x))[0].log))?.[1]); return l.join() === [k.name, NAMES[two], NAMES[third]].join() || l; });
  await check('no conversation has the words of another', async () => { for (const x of [a, b, c]) { const s = JSON.stringify(await j.turns(x)); if ([a, b, c].some((y) => y !== x && s.includes(y))) return `${x}: ${[a, b, c].filter((y) => s.includes(y))}`; } return !k.mixed || k.mixed; });
  await check('each work tree has its own files only', async () => { const l = []; for (const x of [a, b]) { const d = (await k.issue(x)).folder.path; l.push(git(d, 'status', '--porcelain', '-uall').split('\n').map((s) => s.slice(2).trim()).sort().join()); } return (l[0] === `${j.file(a)},src/math.js` && l[1] === `${j.file(b)},src/math.js`) || l; });
  await check('the merge request of the Auto one has its files only', () => (['mr', 'done'].includes(rc.state) && k.branchFiles(rc.branch).sort().join() === [j.file(c), 'src/math.js'].sort().join()) || [rc.state, rc.detail]);
  // the two in Manual are committed one after the other
  for (const x of [a, b]) {
    await j.page(x);
    await k.sideTab('Git');
    await j.stage();
    await j.commit('new');
    const m = await j.press_(k, 'git.request');
    if (m.error) await check(`Create of ${x}`, () => m);
  }
  await check('each has a branch of its own on the server, with its files', () => { const l = [a, b].map((x) => { const br = k.branches().find((y) => y.toLowerCase().includes(x.toLowerCase())); return br ? k.branchFiles(br).sort().join() : 'none'; }); return (l[0] === `${j.file(a)},src/math.js` && l[1] === `${j.file(b)},src/math.js`) || l; });
  for (const x of [a, b]) await k.call('jira.stop', { key: x }).catch(() => undefined);
});

// ---------------------------------------------------------------- the queue

cell('Jira queue: one runs, three wait; moved, one taken off, one with a model of its own; one fails and the next goes on', ['jira-queue-add', 'jira-queue-remove', 'jira-queue-runs', 'jira-queue-order', 'jira-queue-pause', 'jira-queue-history', 'jira-side-groups', 'jira-issue-log'], async (k, check, j) => {
  const { w } = k;
  const keys = [j.key(), j.key(), j.key(), j.key()];
  const [a, b, c, d] = keys;
  const g = gate();
  let held = false;
  const order = [];
  const seen = (key) => { if (order.at(-1) !== key) order.push(key); };
  const list = [
    [a, [() => { seen(a); return write(j.file(a), '1\n'); }, () => { held = true; return read('README.md', { after: g.p }); }], `${a} bitti.`],
    [b, [() => { seen(b); return write(j.file(b), '1\n'); }], { content: 'yarım', finish: 'length' }],
    [c, [() => { seen(c); return write(j.file(c), '1\n'); }], 'x'],
    [d, [() => { seen(d); return write(j.file(d), '1\n'); }, () => read('README.md')], `${d} bitti.`],
  ].map(([key, steps, end]) => rules(`${key}: `, [[() => true, steps, end]]));
  k.script = (o) => { for (const f of list) { const x = f(o); if (x) return x; } return undefined; };
  for (const [i, key] of keys.entries()) await j.add(key, `Sıradaki iş ${i + 1}`, 'Dosyayı yaz.');
  await k.call('jira.setModel', { key: d, model: 'beta' });
  await k.call('jira.queue.clearHistory');
  // from the page, from the row
  await j.page(a);
  await j.acts().getByRole('button', { name: `Add ${a} to the queue` }).click();
  await j.dialog(a, 'Queue', { source: j.git(), note: 'kuyruktan not' });
  await k.until(() => held, 'the first one works', 90_000);
  await check('the first note of Queue\'s window reached it', () => k.asked.some((x) => x.user.includes(a) && /kuyruktan not/.test(x.user)));
  for (const key of [b, c, d]) {
    await j.list();
    await j.row(key).getByRole('button', { name: `Add ${key} to the queue` }).click();
    await j.dialog(key, 'Queue', { source: j.git(), before: async (dlg) => { if (key === b) await check('Queue\'s window: Manual is off', async () => dlg.locator('[data-mode="manual"]').isDisabled()); } });
  }
  await check('the row says its place in the queue', async () => { await k.until(async () => /Queued #4/.test(await j.rowSays(d)), 'the place', 10_000); return true; });
  await check('the side bar too', async () => { await j.page(a); const s = (await w.locator('.side .item', { hasText: d }).first().innerText()).replace(/\s+/g, ' '); return /#4/.test(s) || s; });
  await k.go('#/queue');
  const q = w.locator('.qlist[aria-label="Queued issues"] .qrow');
  await check('the queue: four, the first Running', async () => { await k.until(async () => (await q.count()) === 4, 'four rows', 10_000); const s = (await q.first().innerText()).replace(/\s+/g, ' '); return (s.includes(a) && /Running/.test(s)) || s; });
  await check('the second cannot be moved over the one that runs', async () => (await w.getByRole('button', { name: `Move up: ${b}` }).isDisabled()) && (await w.getByRole('button', { name: `Move down: ${d}` }).isDisabled()));
  await w.getByRole('button', { name: `Move up: ${d}` }).click();
  await k.until(async () => (await q.nth(2).innerText()).includes(d), 'moved up', 10_000);
  await w.getByRole('button', { name: `Move down: ${b}` }).click();
  await k.until(async () => (await q.nth(1).innerText()).includes(d), 'moved down', 10_000);
  await w.getByRole('button', { name: `Remove ${c} from the queue` }).click();
  await check('taken off, the others move up', async () => { await k.until(async () => (await q.count()) === 3, 'three rows', 10_000); const l = (await q.locator('.qkey').allInnerTexts()).join(); return l === [a, d, b].join() || l; });
  // paused while one runs: it ends, the next waits
  await w.getByRole('button', { name: 'Pause', exact: true }).click();
  await w.getByRole('button', { name: 'Go on', exact: true }).waitFor({ timeout: 10_000 });
  g.open();
  await k.issueIn(a, ['mr', 'failed', 'paused', 'done'], 60_000);
  await wait(1500);
  await check('paused: the one that ran ended, the next did not start', async () => { const v = await k.call('jira.queue'); return (v.paused && v.items.map((x) => x.key).join() === [d, b].join() && !v.running && !order.includes(d)) || [v.paused, v.items, v.running]; });
  const mark = k.asked.length;
  await w.getByRole('button', { name: 'Go on', exact: true }).click();
  await k.until(async () => !(await k.call('jira.queue')).items.length, 'the queue is empty', 150_000);
  await check('in the order of the page, each once', () => order.join() === [a, d, b].join() || order);
  await check('its own model for the one that had one', () => { const m = [...new Set(k.asked.slice(mark).filter((x) => x.all.includes(`${d}: `)).map((x) => x.model))]; return m.join() === 'beta' || m; });
  const rows = w.locator('.qlist[aria-label="Done"] .qrow');
  await check('Done, the latest first: Failed with its reason, two merge requests', async () => { await k.until(async () => (await rows.count()) === 3, 'three rows', 10_000); const l = (await rows.allInnerTexts()).map((x) => x.replace(/\s+/g, ' ')); return (l[0].includes(b) && /Failed/.test(l[0]) && /did not finish/.test(l[0]) && l[1].includes(d) && /Merge request/.test(l[1]) && l[2].includes(a)) || l; });
  if (!k.plain) {
    await rows.nth(1).getByRole('button', { name: 'Open merge request' }).click();
    await check('its button opens the right one', async () => { const r = (await k.issue(d)).row; const l = await j.opened(); return l.at(-1) === r.mr || [l.at(-1), r.mr]; });
  }
  await check('each has a branch with its own file', () => { const l = [a, d].map((x) => { const br = k.branches().find((y) => y.includes(x)); return br ? k.branchFiles(br).join() : 'none'; }); return l.join() === [j.file(a), j.file(d)].join() || l; });
  await w.getByRole('button', { name: 'Clear', exact: true }).click();
  await check('Clear empties it', async () => { await w.getByText('No issue done from the queue yet.').waitFor({ timeout: 5000 }); return true; });
  // Kurultay's own log of one
  await j.page(a);
  await w.locator('[data-issue-part="kurultay-log"]').getByRole('button', { name: 'Open' }).click();
  await check('Kurultay\'s log has every stage, and no token', async () => { const dlg = w.getByRole('dialog').last(); await dlg.waitFor({ timeout: 10_000 }); await dlg.getByRole('button', { name: /Expand all/ }).click({ timeout: 2000 }).catch(() => undefined); const s = await dlg.innerText(); return (/commit/i.test(s) && /push|merge request|pull request/i.test(s) && (!k.host.token || !s.includes(k.host.token))) || s.slice(0, 600); });
  await w.keyboard.press('Escape');
});

cell('Jira queue: Stop on the one that runs – it stays first, Paused, and the queue waits; Go on takes it up again', ['jira-queue-stop', 'jira-pause-auto', 'jira-queue-waits'], async (k, check, j) => {
  const { w } = k;
  const [a, b] = [j.key(), j.key()];
  const g = gate();
  let held = false;
  const ra = rules(`${a}: `, [[() => k.goOn, [write('src/iki.js', '2\n')], 'Kalan da bitti.'], [() => true, [write(j.file(a), '1\n'), () => { held = true; return read('README.md', { after: g.p }); }], 'x']]);
  const rb = rules(`${b}: `, [[() => true, [write(j.file(b), '1\n')], 'Bitti.']]);
  k.script = (o) => ra(o) ?? rb(o);
  await j.add(a, 'Birinci', 'Yaz.'); await j.add(b, 'İkinci', 'Yaz.');
  await k.call('jira.queue.add', { key: a, source: j.git() });
  await k.call('jira.queue.add', { key: b, source: j.git() });
  await k.go('#/queue');
  await k.until(() => held, 'the first one works', 90_000);
  const q = w.locator('.qlist[aria-label="Queued issues"] .qrow');
  await q.first().getByRole('button', { name: 'Stop', exact: true }).click();
  await check('it stays first, Paused; the queue is paused', async () => { await k.until(async () => { const v = await k.call('jira.queue'); return v.paused && !v.running; }, 'the stop', 30_000); await k.until(async () => /Paused/.test(await q.first().innerText()), 'the row', 10_000); const s = (await q.allInnerTexts()).map((x) => x.replace(/\s+/g, ' ')); return (s.length === 2 && s[0].includes(a) && /paused/.test(await w.locator('.toolbar').first().innerText())) || s; });
  await check('the issue says Paused', async () => (await k.issue(a)).row.state === 'paused' || j.state(a));
  g.open();
  k.goOn = true;
  await w.getByRole('button', { name: 'Go on', exact: true }).click();
  await k.until(async () => !(await k.call('jira.queue')).items.length, 'the queue is empty', 150_000);
  await check('Go on ends the first with what it had, then does the next', async () => { const [x, y] = [(await k.issue(a)).row, (await k.issue(b)).row]; return (x.state === 'mr' && y.state === 'mr' && k.branchFiles(x.branch).sort().join() === [j.file(a), 'src/iki.js'].sort().join() && j.commits(x.branch).length === 1) || [x.state, x.detail, y.state, y.detail, x.branch && k.branchFiles(x.branch)]; });
});

cell('Jira: the app is closed while the queue works and a Manual issue waits for me; opened again nothing is lost or done twice', ['jira-app-restart', 'jira-queue-restart', 'jira-note-states', 'jira-issue-log', 'jira-side-groups'], async (k, check, j) => {
  const [a, b, m] = [j.key(), j.key(), j.key()];
  const g = gate();
  let held = false;
  const ra = rules(`${a}: `, [[() => k.goOn, [write('src/iki.js', '2\n')], 'Kalan da bitti.'], [() => true, [write(j.file(a), '1\n'), () => { held = true; return read('README.md', { after: g.p }); }], 'x']]);
  const rb = rules(`${b}: `, [[() => true, [write(j.file(b), '1\n')], 'Bitti.']]);
  const rm = rules(`${m}: `, [[/SONRA/, [write('src/sonra.js', '1\n')], 'Sonraki de bitti.'], [() => true, [write(j.file(m), '1\n')], 'Sıra sende.']]);
  k.script = (o) => ra(o) ?? rb(o) ?? rm(o);
  for (const [x, t] of [[a, 'Birinci'], [b, 'İkinci'], [m, 'Benimle']]) await j.add(x, t, 'Yaz.');
  await k.call('jira.run', { key: m, source: j.git(), mode: 'manual' });
  await k.issueIn(m, ['yours'], 120_000);
  await k.call('jira.queue.add', { key: a, source: j.git(), note: 'NOT-BİR: dikkatli ol' });
  await k.call('jira.queue.add', { key: b, source: j.git() });
  await k.until(() => held, 'the first one works', 90_000);
  const dir = (await k.issue(a)).folder.path;
  const mark = k.asked.length;
  await k.app.close();
  await check('no program of an agent is left in its folder', async () => { let l; for (let i = 0; i < 60; i++) { l = await programs(dir); if (!l.length) return true; await wait(250); } return l; });
  g.open();
  k.app = { close: async () => undefined, process: () => undefined };
  k.goOn = true;
  await k.again();
  await k.until(async () => !(await k.call('jira.queue')).items.length, 'the queue goes on by itself', 180_000);
  await check('it went on by itself: both at their merge request, each once', async () => { const [x, y] = [(await k.issue(a)).row, (await k.issue(b)).row]; return (x.state === 'mr' && y.state === 'mr' && k.branchFiles(x.branch).sort().join() === [j.file(a), 'src/iki.js'].sort().join() && j.commits(x.branch).length === 1) || [x.state, x.detail, y.state, y.detail]; });
  await check('the note was not lost, and is done', async () => { await j.page(a); await k.until(async () => (await j.notes()).length, 'the notes', 10_000); const n1 = await j.notes(); return (n1.length === 1 && n1[0][1] === 'done') || n1; });
  await check('the agent of the cut off work is told that it goes on, not from the start', () => { const u = k.asked.slice(mark).filter((x) => x.all.includes(`${a}: `)).map((x) => x.all); return u.some((x) => /interrupted work|already in the work tree|what you did so far is in the folder/.test(x)) || [u.length, u[0]?.slice(-900)]; });
  // the Manual one: written to, it goes on
  await j.page(m);
  await k.w.getByLabel('Message').waitFor({ timeout: 20_000 });
  await k.send('SONRA: src/sonra.js yaz');
  const md = (await k.issue(m)).folder.path;
  await check('the Manual one goes on with the next message, and knows what was before', async () => { await k.until(() => existsSync(join(md, 'src/sonra.js')), 'its file', 90_000); const x = k.asked.filter((y) => /SONRA/.test(y.user)).at(-1); return (existsSync(join(md, j.file(m))) && /Benimle/.test(x.all)) || x.all.slice(-400); });
  const r = await k.issueIn(m, ['yours', 'paused', 'failed'], 60_000);
  await check('it is my turn again', () => r.state === 'yours' || `${r.state}: ${r.detail}`);
  await k.call('jira.stop', { key: m });
}, () => ({}));

// ---------------------------------------------------------------- after the merge request: a reviewer, the pipeline, merged, Clean

/** the servers' part: a merge request's head follows its branch, a comment, a pipeline, a merge */
const server = (k) => {
  const azure = k.host.kind === 'azure';
  const gl = k.world.gitlab;
  const tip = (b) => git(k.host.bare, 'rev-parse', b);
  const s = {
    sync: () => { if (!azure) for (const m of Object.values(gl.mrs)) if ((m.state ?? 'opened') === 'opened') { try { m.sha = tip(m.branch); git(k.host.bare, 'update-ref', `refs/merge-requests/${m.iid}/head`, m.sha); } catch { /* (its branch is gone) */ } } },
    say: (iid, text, at) => (azure ? k.host.say(iid, 'ali', text, at) : k.world.reviewerSays(iid, text, at)),
    replies: (iid) => (azure ? [...k.host.replies(iid).values()] : gl.replies.filter((r) => r.iid === iid).map((r) => r.body)),
    /** how the pipeline of a commit ended: failed with the log of one job, or passed */
    pipeline: (branch, log) => {
      const sha = tip(branch);
      const id = 900 + (k.pipes = (k.pipes ?? 0) + 1);
      if (azure) { k.host.az.builds.push({ id, status: 'completed', result: log ? 'failed' : 'succeeded', sourceBranch: `refs/heads/${branch}`, sourceVersion: sha, ...(log ? { failed: [{ job: 'test', step: 'npm test', log, errors: [log.split('\n').at(-2)] }] } : {}) }); return; }
      if (!k.jobs) {
        k.jobs = new Map();
        hook(k, ({ url }) => {
          const jm = /\/pipelines\/(\d+)\/jobs/.exec(url);
          if (jm) return { json: k.jobs.has(Number(jm[1])) ? [{ id: Number(jm[1]) * 10, name: 'test', stage: 'test', status: 'failed', failure_reason: 'script_failure' }] : [] };
          const tm = /\/jobs\/(\d+)\/trace/.exec(url);
          return tm ? { bytes: Buffer.from(k.jobs.get(Number(tm[1]) / 10) ?? ''), type: 'text/plain' } : undefined;
        });
      }
      if (log) k.jobs.set(id, log);
      gl.pipelines.set(sha, { id, status: log ? 'failed' : 'success', web_url: `${k.world.url}/team/shop/-/pipelines/${id}`, ref: branch });
    },
    /** merged on the server, as its button does */
    merge: (iid, branch, { drop = false } = {}) => {
      s.sync();
      const tree = git(k.host.bare, 'merge-tree', '--write-tree', 'main', branch).split('\n')[0];
      const c = git(k.host.bare, '-c', 'user.name=Ali', '-c', 'user.email=ali@corp.local', 'commit-tree', tree, '-p', 'main', '-p', branch, '-m', `Merge ${branch}`);
      git(k.host.bare, 'update-ref', 'refs/heads/main', c);
      if (azure) k.host.shut(iid); else gl.mrs[iid].state = 'merged';
      if (drop) git(k.host.bare, 'branch', '-D', branch);
    },
  };
  return s;
};

cell('Jira: a reviewer writes on the merge request – the badge on the row, in the side bar and on the Git tab; Fix with AI: the fix is on the same branch, the comment answered, the badge gone', ['jira-mr-comments-badge', 'jira-side-groups', 'jira-issue-details', 'jira-issue-open-in-browser'], async (k, check, j) => {
  const { w } = k;
  const s = server(k);
  const key = j.key();
  const weigh = [/# Review comments on the merge request/, [], 'Comment 1: do – sabit bir isim daha iyi okunur.\nComment 2: skip – testler ayrı bir işte.'];
  k.script = (o) => rules('', [weigh, [/# What I chose/, [write('src/math.js', `${FIXED}export const SINIR = 5;\n`)], 'SINIR eklendi.\n\nComment 1: done']])(/# Review comments|# What I chose/.test(o.user) ? o : { ...o, user: '' }) && /# Review comments|# What I chose/.test(o.user)
    ? rules('', [weigh, [/# What I chose/, [write('src/math.js', `${FIXED}export const SINIR = 5;\n`)], 'SINIR eklendi.\n\nComment 1: done']])(o)
    : rules(key, [[/Toplama/, [write('src/math.js', FIXED)], 'Düzeltildi.']])(o);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  await k.call('jira.run', { key, source: j.git(), mode: 'auto' });
  const row = await k.issueIn(key, ['mr', 'failed', 'paused', 'nochange'], 120_000);
  await check('at its merge request', () => row.state === 'mr' || row.detail);
  const mr = j.mrs(row.branch)[0];
  await j.page(key);
  await k.sideTab('Git');
  await w.locator('aside.details').getByRole('button', { name: /^Open (MR|merge request|pull request)/ }).first().click().catch(() => undefined);
  s.sync();
  s.say(mr.iid, 'Sınırı bir sabite koy.', { path: 'src/math.js', line: 2 });
  s.say(mr.iid, 'Bir de test ekle.');
  await j.refresh();
  await check('the row says: 2 comments not answered', async () => { await k.until(async () => (await j.row(key).locator('[data-comments="2"]').count()) === 1, 'the badge', 30_000); return true; });
  await check('the side bar too', async () => (await w.locator('.side .item', { hasText: key }).locator('[data-comments="2"]').count()) === 1);
  await j.page(key);
  await k.sideTab('Git');
  const goes = w.locator('aside.details [data-goes]', { hasText: '2 comments to answer' });
  await check('the Git tab says it, and leads to Review', async () => { await goes.waitFor({ timeout: 20_000 }); await goes.locator('a').click(); await w.waitForFunction(() => location.hash.startsWith('#/review/'), undefined, { timeout: 10_000 }); return true; });
  const talk = w.locator('section[aria-label="Comments on the merge request"], section[aria-label="Comments on the pull request"]').first();
  if (!(await k.hash()).startsWith('#/review/')) {
    // (Review's list is from before the merge request: read anew it has it)
    await k.call('reviews.list', { refresh: true });
    await j.page(key);
    await k.sideTab('Git');
    await goes.locator('a').click({ timeout: 20_000 });
  }
  await talk.waitFor({ timeout: 30_000 });
  await check('Review says whose work it is', async () => { await talk.locator(`[data-jira-of="${key}"]`).waitFor({ timeout: 20_000 }); return true; });
  const mark = k.asked.length;
  await talk.locator('[data-fix-ai]').click();
  const fix = w.locator('.fixlist [data-fix]');
  await check('the agent weighs both, and knows the issue', async () => { await fix.nth(1).getByText('testler ayrı bir işte.').waitFor({ timeout: 90_000 }); const a = k.asked.slice(mark).find((x) => /# Review comments/.test(x.user)); return (/Sınırı bir sabite koy/.test(a.user) && /5 olmalı/.test(a.all)) || a.user.slice(0, 600); });
  await check('nothing of it changed the issue: it is still at its merge request', async () => (await k.issue(key)).row.state === 'mr' || j.state(key));
  await fix.nth(1).getByLabel('Why comment 2 is skipped').fill('testler ayrı bir işte yazılacak');
  await w.getByRole('button', { name: 'Do what I chose (1)' }).click();
  await fix.nth(0).getByText('Done', { exact: true }).waitFor({ timeout: 90_000 });
  const panel = w.locator('aside.details .gitp');
  await panel.getByRole('button', { name: 'Stage all' }).click({ timeout: 20_000 });
  await panel.locator('textarea').fill('fix: sınır bir sabit').catch(() => undefined);
  await panel.getByRole('button', { name: 'Commit 1 file' }).click({ timeout: 20_000 });
  await w.waitForFunction(() => { const b = document.querySelector('[data-git-act="git.push"]'); return b && /Push and answer/.test(b.textContent) && !b.disabled; }, undefined, { timeout: 30_000 });
  await panel.locator('[data-git-act="git.push"]').click();
  const box = w.getByRole('alertdialog', { name: /^Push and answer/ });
  await box.waitFor({ timeout: 10_000 });
  await box.getByRole('button', { name: 'Push and answer' }).click();
  await w.locator('[data-fix-ended]').waitFor({ timeout: 60_000 });
  await check('the fix is on the same branch, in the same merge request', () => (/SINIR/.test(j.show(row.branch, 'src/math.js')) && j.mrs(row.branch).length === 1) || j.show(row.branch, 'src/math.js'));
  await check('both comments are answered on the server', () => { const l = s.replies(mr.iid); return (l.length === 2 && l.some((x) => /Yapıldı/.test(x)) && l.some((x) => /Değiştirilmedi: testler ayrı bir işte yazılacak/.test(x))) || l; });
  s.sync();
  await j.refresh();
  await check('the badge is gone', async () => { await k.until(async () => (await j.row(key).locator('[data-comments]').count()) === 0, 'no badge', 20_000); return true; });
  s.say(mr.iid, 'Bir şey daha: adı SINIR değil LIMIT olsun.');
  await j.refresh();
  await check('a new comment after the answer is counted again', async () => { await k.until(async () => (await j.row(key).locator('[data-comments="1"]').count()) === 1, 'the badge', 20_000); return true; });
});
CELLS.at(-1).hosts = ['gitlab', 'azure'];

cell('Jira: the pipeline of the merge request fails because of the change – the issue waits, Run is a fix round on the same branch; then it passes, and Jira is told', ['jira-pipeline', 'jira-row-states', 'jira-mr-existing', 'jira-list-refresh'], async (k, check, j) => {
  const { w } = k;
  const s = server(k);
  const key = j.key();
  const LOG = "$ npm test\n> node test.js\nsrc/math.js:2\nSyntaxError: Unexpected token 'retrun'\n    at compileFunction\nnpm ERR! Test failed.\nERROR: Job failed: exit code 1\n";
  k.script = rules(key, [
    [/The CI pipeline of the merge request failed/, [({ user }) => write('src/math.js', `${FIXED}// ${/retrun/.test(user) ? 'günlük okundu' : 'günlük yok'}\n`)], 'Boru hattı düzeltildi.'],
    [/Toplama/, [write('src/math.js', FIXED.replace('a + b', 'a + b + 0'))], 'Düzeltildi.'],
  ]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  await k.call('jira.run', { key, source: j.git(), mode: 'auto' });
  const row = await k.issueIn(key, ['mr', 'failed', 'paused', 'nochange'], 120_000);
  s.sync();
  s.pipeline(row.branch, LOG);
  await j.refresh();
  await check('the row waits: its pipeline failed because of the change', async () => { await k.until(async () => /its pipeline failed because of the change/.test(await j.rowSays(key)), 'the row', 20_000); return /Waiting/.test(await j.rowSays(key)); });
  await j.row(key).getByRole('button', { name: 'Run', exact: true }).click();
  await j.dialog(key, 'Run', {});
  const r2 = await k.issueIn(key, ['mr', 'failed', 'paused', 'nochange'], 120_000);
  await check('the fix is a second commit on the same branch and merge request; the agent had the job\'s log', () => (r2.state === 'mr' && /günlük okundu/.test(j.show(row.branch, 'src/math.js')) && j.commits(row.branch).length === 2 && j.mrs(row.branch).length === 1) || [r2.state, r2.detail, j.show(row.branch, 'src/math.js'), j.commits(row.branch)]);
  s.sync();
  s.pipeline(row.branch);
  await j.refresh();
  await check('passed: the issue is told', async () => { await k.until(() => j.said(key).some((x) => /pipeline .* passed/.test(x)), 'the word in Jira', 20_000); return true; });
  await check('the row stands at its merge request', async () => { await j.list(); const t = await j.rowSays(key); return /Merge request/.test(t) || t; });
  void w;
});
CELLS.at(-1).hosts = ['gitlab', 'azure'];

cell('Jira: the merge request is merged on the server – Merged, the work tree goes; a comment asks for more: a new branch\'s worth of work, a new merge request', ['jira-mr-merged', 'jira-note-after-mr', 'jira-row-states', 'jira-list-filters'], async (k, check, j) => {
  const { w } = k;
  const s = server(k);
  const key = j.key();
  k.script = rules(key, [[/SONRADAN/, [write('src/sonradan.js', '1\n')], 'Sonradan istenen de bitti.'], [/Toplama/, [write(j.file(key), '1\n')], 'Düzeltildi.']]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  await k.call('jira.run', { key, source: j.git(), mode: 'auto' });
  const row = await k.issueIn(key, ['mr', 'failed', 'paused', 'nochange'], 120_000);
  const mr = j.mrs(row.branch)[0];
  const dir = (await k.issue(key)).folder.path;
  s.merge(mr.iid, row.branch, { drop: true });
  await j.refresh();
  await k.issueIn(key, ['merged'], 30_000);
  await check('the row is under Merged, and says that the work tree was removed', async () => { await w.getByRole('tab', { name: /^Merged/ }).click(); const t = await j.rowSays(key); return /its work tree was removed/.test(t) || t; });
  await w.getByRole('tab', { name: /^All/ }).click();
  await check('the work tree is gone from the disk', () => !existsSync(dir) || dir);
  await check('the page still shows the issue, and opens its merge request', async () => { await j.page(key); const b = await j.buttons(); return b.includes('Open MR') || b; });
  await j.note('SONRADAN: src/sonradan.js yaz');
  const r1 = await k.issueIn(key, ['waiting', 'merged'], 10_000);
  await check('a note after the merge waits for its Run', () => r1.state === 'waiting' || `${r1.state}: ${r1.detail}`);
  await j.press(key, 'Run');
  const r2 = await k.issueIn(key, ['mr', 'failed', 'paused', 'nochange'], 120_000);
  const l = j.mrs(r2.branch ?? row.branch).filter((m) => m.state === 'opened');
  await check('a new merge request with the new work only', () => (r2.state === 'mr' && l.length === 1 && l[0].iid !== mr.iid && k.branchFiles(r2.branch).join() === 'src/sonradan.js') || [r2.state, r2.detail, l, r2.branch && k.branches().includes(r2.branch) && k.branchFiles(r2.branch)]);
});
CELLS.at(-1).hosts = ['gitlab', 'azure'];

cell('Jira: Clean after the merge request – folders gone, branch and merge request stay; Run begins anew with the agent told everything; Clean of a Manual one on my turn', ['jira-clean', 'jira-resume', 'jira-issue-work-folder'], async (k, check, j) => {
  const { w } = k;
  const key = j.key();
  let again = false;
  k.script = rules(key, [[() => again, [write('src/iki.js', '2\n')], 'Yeniden bakıldı.'], [/Toplama/, [write('src/math.js', FIXED)], 'Düzeltildi.']]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  await k.call('jira.run', { key, source: j.git(), mode: 'auto' });
  const row = await k.issueIn(key, ['mr', 'failed', 'paused', 'nochange'], 120_000);
  const dir = (await k.issue(key)).folder.path;
  await j.page(key);
  await k.sideTab('Git');
  const clean = w.locator('aside.details').getByRole('button', { name: 'Clean', exact: true });
  await clean.click({ timeout: 20_000 });
  const dlg = w.getByRole('alertdialog', { name: `Clean ${key}?` });
  await dlg.waitFor();
  await check('the question says what goes and what stays', async () => { const t = await dlg.innerText(); return (/the work tree of/.test(t) && /merge request on the server stay/.test(t)) || t; });
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await check('Cancel deletes nothing', () => existsSync(dir));
  await clean.click();
  await dlg.getByRole('button', { name: 'Delete', exact: true }).click();
  await k.toast(/Deleted: \d+ folder/);
  await check('its folder is gone, and no program of the agent is in it', async () => (!existsSync(dir) && !(await programs(dir)).length) || [existsSync(dir), await programs(dir)]);
  await check('branch and merge request are still on the server', () => (k.branches().includes(row.branch) && (k.plain || j.mrs(row.branch)[0].state === 'opened')) || k.branches());
  await check('the page says so, with no conversation left', async () => { const r = (await k.issue(key)).row; return (r.state === 'waiting' && /cleaned/.test(r.detail) && !(await k.issue(key)).session) || [r, (await k.issue(key)).session]; });
  again = true;
  const mark = k.asked.length;
  await j.press(key, 'Run');
  const r2 = await k.issueIn(key, ['mr', 'failed', 'paused', 'nochange'], 120_000);
  await check('Run begins anew: the agent has the whole issue', () => /5 olmalı/.test(k.asked.slice(mark)[0]?.user ?? '') || k.asked.slice(mark)[0]?.user.slice(0, 300));
  await check('on the branch of the server: nothing of the earlier work is lost, one merge request', () => { const f = k.branchFiles(r2.branch ?? row.branch).sort(); return (r2.state === 'mr' && f.join() === 'src/iki.js,src/math.js' && (k.plain || j.mrs(r2.branch).filter((m) => m.state === 'opened').length === 1)) || [r2.state, r2.detail, f, k.plain || j.mrs(r2.branch)]; });
  // Manual, my turn
  const two = j.key();
  k.script = rules(two, [[() => true, [write('src/math.js', FIXED)], 'Sıra sende.']]);
  await j.add(two, 'Benimle', 'Düzelt.');
  await k.call('jira.run', { key: two, source: j.git(), mode: 'manual' });
  await k.issueIn(two, ['yours'], 120_000);
  const d2 = (await k.issue(two)).folder.path;
  await j.page(two);
  await k.sideTab('Git');
  await clean.click({ timeout: 20_000 });
  await w.getByRole('alertdialog', { name: `Clean ${two}?` }).getByRole('button', { name: 'Delete', exact: true }).click();
  await check('Manual on my turn: it is ended and its folder goes', async () => { await k.until(() => !existsSync(d2), 'the folder', 20_000); const r = await k.issueIn(two, ['waiting', 'assigned'], 10_000); return ['waiting', 'assigned'].includes(r.state); });
  await check('no program of the agent is left in it', async () => { let l; for (let i = 0; i < 40; i++) { l = await programs(d2); if (!l.length) return true; await wait(250); } return l; });
});

// ---------------------------------------------------------------- rules of the settings

cell('Jira settings at work: the status after the merge request, no comments, the branch named after the work, my own prefix – Auto and Manual', ['jira-transition', 'jira-branch-name', 'jira-mr-comment', 'jira-manual-create-mr'], async (k, check, j) => {
  const key = j.key();
  k.script = (o) => rules(key, [[() => true, [write('src/math.js', FIXED)], 'Düzeltildi.']])(o);
  k.other = (r, u) => (/branch/i.test(u) && /words|name/i.test(u) ? { content: '{"type":"fix","words":"correct the sum"}' } : undefined);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  await j.press(key, 'Run', { source: j.git(), mode: 'auto' });
  const row = await k.issueIn(key, ['mr', 'failed', 'paused', 'nochange'], 120_000);
  await check('the branch has my prefix and words from the work', () => (row.state === 'mr' && /^ozellik\/APP-\d+-/.test(row.branch) && k.branches().includes(row.branch)) || [row.state, row.detail, row.branch, k.branches()]);
  await check('the issue is moved once in Jira', () => { const l = k.jira.transitions.filter((t) => t.key === key); return (l.length === 1 && l[0].to === 'In Review') || l; });
  await check('no comment is written', () => !j.said(key).length || j.said(key));
  // Manual: the same when its merge request is opened
  const two = j.key();
  k.script = rules(two, [[() => true, [write(j.file(two), '1\n')], 'Sıra sende.']]);
  await j.add(two, 'Benimle', 'Yaz.');
  await j.press(two, 'Run', { source: j.git(), mode: 'manual' });
  await k.issueIn(two, ['yours'], 120_000);
  await k.sideTab('Git');
  await j.stage();
  await j.commit('new');
  await j.press_(k, 'git.request');
  await k.issueIn(two, ['mr', 'done', 'failed'], 60_000);
  await check('Manual: moved too, with no comment', () => { const l = k.jira.transitions.filter((t) => t.key === two); return (l.length === 1 && !j.said(two).length) || [l, j.said(two)]; });
  await k.call('jira.stop', { key: two }).catch(() => undefined);
}, ({ host }) => ({ settings: { jira: { pollSeconds: 1, transition: 'In Review', comment: false, describeBranch: true }, ...(host === 'azure' ? { azure: { branchPrefix: 'ozellik/{key}' } } : { gitlab: { branchPrefix: 'ozellik/{key}' } }) } }));
CELLS.at(-1).hosts = ['gitlab', 'azure'];

cell('Jira: a skill of the repository named in a note, and one written for every project named in the issue – the agent gets both, the page names them', ['jira-skills', 'jira-run-first-note'], async (k, check, j) => {
  const { w } = k;
  const key = j.key();
  k.script = rules(key, [[() => true, [({ all }) => write('src/beceri.js', `// ${/KURAL-ELLİ/.test(all) ? 'depo' : ''} ${/KURAL-ALTMIŞ/.test(all) ? 'genel' : ''}\n`)], 'Kurallara göre yapıldı.']]);
  await j.add(key, 'Beceriler', 'src/beceri.js dosyasını $genel-kural ile yaz.');
  await j.press(key, 'Run', { source: j.git(), mode: 'auto', note: 'Ayrıca $depo-kural geçerli' });
  const row = await k.issueIn(key, ['mr', 'failed', 'paused', 'nochange'], 120_000);
  await check('the agent was given both', () => (row.state === 'mr' && /depo genel/.test(j.show(row.branch, 'src/beceri.js'))) || [row.state, row.detail, j.show(row.branch, 'src/beceri.js')]);
  await check('"Skills used" names them', async () => { const s = await w.locator('aside.details').innerText(); return (/depo-kural/.test(s) && /genel-kural/.test(s)) || s.slice(0, 900); });
}, () => ({ files: { 'src/math.js': '// math\nexport const add = (a, b) => a - b;\n', 'README.md': '# app\n', '.agents/skills/depo-kural/SKILL.md': '---\nname: depo-kural\ndescription: Deponun kuralı\n---\nKURAL-ELLİ: her dosyanın başına yorum yaz.\n' }, home: homeWithSkill() }));

/** a home that has a skill for every project */
function homeWithSkill() {
  const home = join(process.env.TMPDIR ?? '/tmp', `jira2-home-${process.pid}-${Date.now()}-${n}`);
  mkdirSync(join(home, 'skills', 'genel-kural'), { recursive: true });
  writeFileSync(join(home, 'skills', 'genel-kural', 'SKILL.md'), '---\nname: genel-kural\ndescription: Her projede geçen kural\n---\nKURAL-ALTMIŞ: kısa yaz.\n');
  return home;
}

cell('Jira: a Turkish issue about files in Windows-1254 with CRLF and a Turkish name – letters, encoding and line ends stay right everywhere', ['jira-turkish-encoding', 'jira-mr-comment'], async (k, check, j) => {
  const key = j.key();
  const latin = (s) => Buffer.from([...s].map((c) => ({ ğ: 0xf0, Ğ: 0xd0, ı: 0xfd, İ: 0xdd, ş: 0xfe, Ş: 0xde })[c] ?? c.charCodeAt(0)));
  const old = 'Şube adı: Çankırı\r\nİlçe: Eğirdir\r\nÜlke: Türkiye\r\n';
  const seed = join(k.home, '..', `seed-${key}`);
  git('/', 'clone', '-q', k.host.bare, seed);
  mkdirSync(join(seed, 'şube bilgisi'), { recursive: true });
  writeFileSync(join(seed, 'şube bilgisi', 'açıklama.txt'), latin(old));
  git(seed, 'add', '-A'); git(seed, '-c', 'user.name=Ali', '-c', 'user.email=ali@corp.local', 'commit', '-q', '-m', 'docs: şube'); git(seed, 'push', '-q', 'origin', 'HEAD:main');
  let got = '';
  k.script = rules(key, [[() => true, [read('şube bilgisi/açıklama.txt'), ({ last }) => { got = last; return write('şube bilgisi/açıklama.txt', old.replace('Eğirdir', 'Ağrı Şirvan')); }, write('src/türkçe.js', "export const ad = 'Ğ ı İ ş';\n")], 'İlçe adı düzeltildi: Ağrı Şirvan. Çok şükür.']]);
  await j.add(key, 'İlçe adı yanlış: Eğirdir değil', 'Şube dosyasında ilçe «Ağrı Şirvan» olmalı.');
  await j.press(key, 'Run', { source: j.git(), mode: 'auto', note: 'Ünlülere dikkat: ğüşıöç' });
  const row = await k.issueIn(key, ['mr', 'failed', 'paused', 'nochange'], 120_000);
  const raw = row.branch && k.branches().includes(row.branch) ? (await import('node:child_process')).execFileSync('git', ['show', `${row.branch}:şube bilgisi/açıklama.txt`], { cwd: k.host.bare }) : Buffer.alloc(0);
  await check('the file keeps Windows-1254 and CRLF, with the new word', () => (row.state === 'mr' && raw.equals(latin(old.replace('Eğirdir', 'Ağrı Şirvan')))) || [row.state, row.detail, raw.toString('latin1'), got.slice(0, 200)]);
  await check('the new file is UTF-8 with its letters', () => /Ğ ı İ ş/.test(j.show(row.branch, 'src/türkçe.js')) || j.show(row.branch, 'src/türkçe.js'));
  await check('the merge request and the comment have the letters', () => { const t = j.mrs(row.branch)[0]?.title ?? 'plain'; const c = j.said(key).join('\n'); return ((k.plain || /İlçe adı yanlış|lçe adı yanlış/i.test(t)) && /açıklama\.txt/.test(c) && !/\\3\d\d/.test(c)) || [t, c]; });
  await check('the conversation has them', async () => { const s = await j.middle(); return (/ğüşıöç/.test(s) && /Ağrı Şirvan/.test(s)) || s.slice(0, 500); });
});

// ---------------------------------------------------------------- what does not depend on the agent (one agent is enough)
const ONCE = (fn) => { const at = CELLS.length; fn(); for (const c of CELLS.slice(at)) c.once = true; };
ONCE(() => {
  cell('Jira page: not set up, then set up; Jira refuses, is broken, is away – said in plain words, the last issues stay, Refresh brings them back', ['jira-list-not-set-up', 'jira-list-error', 'jira-list-chips', 'jira-list-refresh', 'jira-list-open'], async (k, check, j) => {
    const { w } = k;
    await k.call('settings.save', { access: { ...k.access(), jira: { url: '', token: '', username: '', mention: '' } } });
    await k.go('#/home'); await j.list();
    await check('not set up: it says so, with a link to its settings; Refresh is off', async () => { await w.getByText('Jira is not set up.').first().waitFor({ timeout: 10_000 }); return (await w.getByRole('button', { name: 'Refresh', exact: true }).isDisabled()) && (await w.locator('main a[href="#/settings/jira"]').count()) === 1; });
    const key = j.key();
    k.jira.add(key, 'İlk iş', 'Bir şey.');
    await k.call('settings.save', { access: k.access() });
    await check('the address saved: the list comes by itself', async () => { await j.row(key).waitFor({ timeout: 15_000 }); return true; });
    let status = 401;
    const off = hook(k, ({ url }) => (status && url.startsWith('/rest/api/2/search') ? { status, json: { errorMessages: ['no'] } } : undefined));
    await j.refresh();
    const banner = w.locator('main .banner.fail');
    await check('401: the banner says that the sign-in is wrong, and the issue stays', async () => { await banner.waitFor({ timeout: 10_000 }); const t = await banner.innerText(); return (/password|token/i.test(t) && (await j.row(key).count()) === 1) || t; });
    await check('the chip: not reached, and when it was tried', async () => { const t = await w.locator('main .pagehead').innerText(); return /tried/.test(t) || t; });
    status = 500;
    await w.getByRole('button', { name: 'Refresh', exact: true }).click();
    await check('500: said too', async () => { await k.until(async () => /500/.test(await banner.innerText()), 'the word', 10_000); return true; });
    await check('the side bar says it as well', async () => /500/.test(await w.locator('.side').innerText()));
    status = 0;
    await w.getByRole('button', { name: 'Refresh', exact: true }).click();
    await check('it answers again: the banner goes, without a new start', async () => { await banner.waitFor({ state: 'detached', timeout: 10_000 }); return /read/.test(await w.locator('main .pagehead').innerText()); });
    off();
    await k.call('settings.save', { access: { ...k.access(), jira: { ...k.access().jira, url: 'http://127.0.0.1:9' } } });
    await k.go('#/home'); await j.list();
    await check('no server there: the reason in plain words, no code', async () => { await banner.waitFor({ timeout: 20_000 }); const t = await banner.innerText(); return (!/fetch failed|ECONN|undefined/.test(t) && t.length > 15) || t; });
    await k.call('settings.save', { access: k.access() });
    await k.until(async () => (await j.row(key).count()) === 1, 'the list is back', 20_000);
    // a config.json nobody can read
    const file = join(k.home, 'config.json');
    const was = readFileSync(file, 'utf8');
    writeFileSync(file, '{ "jira": ');
    await k.go('#/home'); await j.list();
    await check('a broken config.json: the page says what is wrong', async () => { const t = await k.until(async () => { const x = await w.locator('main .empty, main .banner').allInnerTexts(); return x.length && x.join(' '); }, 'a word', 15_000); return /config\.json/.test(t) || t; });
    writeFileSync(file, was);
    k.errors.length = 0;
  }, () => ({}));

  cell('Jira page: tabs with nothing in them, Enter on a row, Back to the same list, an issue with a very long title, more than a hundred issues', ['jira-list-filters', 'jira-row-open', 'jira-list-open', 'jira-description', 'jira-issue-page', 'jira-issue-open-in-browser'], async (k, check, j) => {
    const { w } = k;
    await check('none: said', async () => { await j.refresh(); await w.getByText('No open issue is assigned to you.').waitFor({ timeout: 10_000 }); return true; });
    for (const [tab, says] of [['Waiting', 'No issue is waiting.'], ['Running', 'No issue is running.'], ['Paused', 'No issue is paused.'], ['Merge request', 'No issue is merge request.'], ['Merged', 'No issue is merged.'], ['Done', 'No issue is done.'], ['Failed', 'No issue is failed.']]) {
      await w.getByRole('tab', { name: new RegExp(`^${tab} `) }).click();
      await check(`${tab}: nothing in it, in words that read right`, async () => { const t = await w.locator('.table .tr:not(.th)').innerText(); return (t.includes(says) && !/No issue is merge request/.test(t)) || t; });
    }
    await w.getByRole('tab', { name: /^All/ }).click();
    const long = 'Çok uzun bir başlık '.repeat(20).trim();
    const key = j.key();
    await j.add(key, long, 'h2. Başlık\n* bir\n* *iki*\n\n{code:java}\nint a = 1;\n{code}\n\n|| A || B ||\n| 1 | 2 |\n\n[Bağlantı|https://ornek.local/x] @kurultay\n<script>window.__kotu = 1</script><img src=x onerror="window.__kotu=1">');
    await j.refresh();
    await check('a very long title stays on its row, the page does not scroll sideways', () => w.evaluate(() => document.querySelector('main .page').scrollWidth <= document.querySelector('main .page').clientWidth + 1 || [document.querySelector('main .page').scrollWidth, document.querySelector('main .page').clientWidth]));
    await w.getByRole('tab', { name: /^Assigned/ }).click();
    await j.row(key).focus();
    await w.keyboard.press('Enter');
    await check('Enter opens it', async () => { await w.waitForFunction((x) => location.hash === `#/jira/${x}`, key, { timeout: 5000 }); return true; });
    const d = w.locator('[data-issue-part="description"]');
    await check('the description is readable: heading, list, code, table, link, the mention marked; markup in it is only text', async () => { await d.locator('.desc').waitFor(); const t = await d.innerText(); const n1 = await d.locator('li').count(); return (/Başlık/.test(t) && !/h2\./.test(t) && !/\{code/.test(t) && n1 >= 2 && (await d.locator('table').count()) === 1 && (await d.locator('pre').count()) >= 1 && /<script>/.test(t) && !(await w.evaluate(() => window.__kotu))) || [n1, t]; });
    await d.getByText('Bağlantı').click();
    await check('a link opens in the browser', async () => { await wait(300); return ((await j.opened()).at(-1) === 'https://ornek.local/x' && (await k.hash()) === `#/jira/${key}`) || [(await j.opened()).at(-1), await k.hash()]; });
    await j.acts().getByRole('button', { name: 'Open in Jira' }).click();
    await check('Open in Jira opens the issue', async () => { await wait(200); return (await j.opened()).at(-1) === `${k.world.url}/browse/${key}` || (await j.opened()).at(-1); });
    await w.goBack();
    await check('Back: the list, on the tab it was', async () => { await w.getByRole('tab', { name: /^Assigned/ }).waitFor(); return (await w.getByRole('tab', { name: /^Assigned/ }).getAttribute('aria-selected')) === 'true' || 'another tab'; });
    await k.go('#/jira/YOK-999');
    await check('an unknown key: said, no endless wait', async () => { const t = await k.until(async () => { const x = (await w.locator('main').innerText()).replace(/\s+/g, ' '); return /not exist|404|no such|did not give/i.test(x) && x; }, 'a word', 15_000).catch(async () => (await w.locator('main').innerText()).slice(0, 400)); return /not exist|404|no such|did not give/i.test(t) || t; });
    await j.page(key);
    await w.setViewportSize({ width: 900, height: 700 });
    await check('a narrow window: nothing stands over its edge', () => w.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1 || [document.documentElement.scrollWidth, window.innerWidth]));
    await w.setViewportSize({ width: 1440, height: 900 });
    for (let i = 0; i < 101; i++) k.jira.add(`COK-${i + 1}`, `İş ${i + 1}`, '');
    await j.refresh();
    await check('an issue with no description says so', async () => { await j.page('COK-5'); return /\(no description\)/.test(await d.innerText()); });
    k.errors.length = 0;
  }, () => ({}));

  cell('Run\'s window: what it starts from, Cancel, Esc, a click beside it, the focus back; another branch – the merge request goes there; a branch that went', ['jira-run-window-open', 'jira-run-git-branch', 'jira-run-git-repo', 'jira-run-mode', 'jira-run-tree-or-project', 'jira-run-open-mr-said', 'jira-no-repository', 'jira-run-errors'], async (k, check, j) => {
    const { w } = k;
    const key = j.key();
    k.script = rules(key, [[() => true, [write('src/math.js', FIXED)], 'Düzeltildi.']]);
    git(k.host.bare, 'branch', '-f', 'surum/1.0', 'main');
    await j.add(key, 'Toplama yanlış', 'repo: https://baska.local/x/y.git\nadd(2, 3) 5 olmalı.');
    const dlg = w.getByRole('dialog', { name: `Run ${key}` });
    const open = async () => { await j.page(key); await j.acts().getByRole('button', { name: 'Run', exact: true }).click(); await dlg.waitFor(); await dlg.getByLabel('Branch', { exact: true }).locator('option', { hasText: 'main' }).first().waitFor({ state: 'attached', timeout: 20_000 }); };
    await open();
    await check('first time: Git and Auto, the server\'s repository – not the one the description names', async () => { const r = await dlg.getByLabel('Repository', { exact: true }).inputValue(); return ((await dlg.locator('[data-where="git"]').getAttribute('aria-pressed')) === 'true' && (await dlg.locator('[data-mode="auto"]').getAttribute('aria-pressed')) === 'true' && r === k.host.repoUrl) || r; });
    await w.keyboard.press('Escape');
    await check('Esc closes it, and the focus is on the button again', async () => { await dlg.waitFor({ state: 'detached', timeout: 5000 }); await wait(700); return (await w.evaluate(() => document.activeElement?.textContent)) === 'Run' || w.evaluate(() => document.activeElement?.outerHTML.slice(0, 200)); });
    await open();
    await w.mouse.click(5, 450);
    await check('a click beside it closes it, and nothing ran', async () => { await dlg.waitFor({ state: 'detached', timeout: 5000 }); return (await k.issue(key)).row.state === 'assigned' || j.state(key); });
    await open();
    await dlg.getByLabel('Look for a repository').fill('olmayan-depo');
    await check('a word nothing has: "No repository found", and Run says what to choose', async () => { await dlg.getByLabel('Repository', { exact: true }).locator('option', { hasText: 'No repository found' }).waitFor({ state: 'attached', timeout: 10_000 }); await dlg.locator('[data-run]').click(); await dlg.locator('.banner.fail').waitFor({ timeout: 5000 }); return /choose a repository/.test(await dlg.locator('.banner.fail').innerText()) || dlg.locator('.banner.fail').innerText(); });
    await dlg.getByLabel('Look for a repository').fill('');
    await dlg.getByLabel('Branch', { exact: true }).locator('option', { hasText: 'surum/1.0' }).waitFor({ state: 'attached', timeout: 10_000 });
    await dlg.getByLabel('Branch', { exact: true }).selectOption('surum/1.0');
    await dlg.locator('[data-run]').click();
    await dlg.waitFor({ state: 'detached', timeout: 20_000 });
    const row = await k.issueIn(key, ['mr', 'failed', 'paused', 'nochange'], 120_000);
    await check('the merge request goes into the chosen branch', () => (row.state === 'mr' && j.mrs(row.branch)[0]?.target === 'surum/1.0') || [row.state, row.detail, j.mrs(row.branch)]);
    // the next one of the same Jira project starts from there; its branch is gone meanwhile
    git(k.host.bare, 'branch', '-D', 'surum/1.0');
    const two = j.key();
    await j.add(two, 'İkinci', 'Başka.');
    await j.page(two);
    await j.acts().getByRole('button', { name: 'Run', exact: true }).click();
    const d2 = w.getByRole('dialog', { name: `Run ${two}` });
    await d2.waitFor();
    await check('the next issue starts from the same place; its branch went: said, and not taken for another', async () => { await d2.getByLabel('Branch', { exact: true }).locator('option', { hasText: 'is not on the server any more' }).waitFor({ state: 'attached', timeout: 20_000 }); await d2.locator('[data-run]').click(); await d2.locator('.banner.fail').waitFor({ timeout: 5000 }); return /surum\/1\.0 is not on the server any more/.test(await d2.locator('.banner.fail').innerText()) || d2.locator('.banner.fail').innerText(); });
    await d2.getByRole('button', { name: 'Cancel' }).click();
    await check('Cancel: nothing ran, nothing is kept of it', async () => ((await k.issue(two)).row.state === 'assigned' && !(await k.call('jira.place', { key: two })).choice) || j.state(two));
    // what is open for its branch already is said
    await j.note('bir not daha');
    await j.page(key); await j.note('bir not daha');
    await k.issueIn(key, ['waiting'], 10_000);
    git(k.host.bare, 'branch', '-f', 'surum/1.0', 'main');
    await j.acts().getByRole('button', { name: 'Run', exact: true }).click();
    await dlg.waitFor();
    const open1 = async () => { await k.until(async () => /is open: the work goes on on its branch and updates it/.test(await dlg.innerText()), 'the line', 8_000).catch(() => undefined); const t = (await dlg.innerText()).replace(/\s+/g, ' '); return /into surum\/1\.0 is open/.test(t) || t; };
    await check('the merge request Kurultay opened a moment ago is said in the window', open1);
    await dlg.getByRole('button', { name: 'Cancel' }).click();
    await k.call('reviews.list', { refresh: true });
    await wait(1000);
    await j.acts().getByRole('button', { name: 'Run', exact: true }).click();
    await dlg.waitFor();
    await check('it is said once the list of Review was read anew, with where it goes', open1);
    await dlg.getByRole('button', { name: 'Cancel' }).click();
  }, () => ({}));
  CELLS.at(-1).hosts = ['gitlab', 'azure'];

  cell('Jira: others pushed to the issue\'s branch – their commit goes along; a conflict fails, names the file and loses nothing', ['jira-auto-others-pushed', 'jira-note-after-mr', 'jira-row-states'], async (k, check, j) => {
    const key = j.key();
    k.script = rules(key, [[/ÇAKIŞAN/, [write('src/math.js', '// benimki\n')], 'x'], [/EKLE/, [write('src/iki.js', '2\n')], 'Eklendi.'], [/Toplama/, [write('src/math.js', FIXED)], 'Düzeltildi.']]);
    await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
    await k.call('jira.run', { key, source: j.git(), mode: 'auto' });
    const row = await k.issueIn(key, ['mr', 'failed', 'paused', 'nochange'], 120_000);
    const seed = join(k.home, '..', `ali-${key}`);
    git('/', 'clone', '-q', '-b', row.branch, k.host.bare, seed);
    const push = (file, text, msg) => { writeFileSync(join(seed, file), text); git(seed, 'add', '-A'); git(seed, '-c', 'user.name=Ali', '-c', 'user.email=ali@corp.local', 'commit', '-q', '-m', msg); git(seed, 'push', '-q'); };
    push('ali.txt', 'Ali\n', 'docs: ali');
    await j.page(key); await j.note('EKLE: src/iki.js yaz');
    await k.issueIn(key, ['waiting'], 10_000);
    await j.press(key, 'Run');
    const r2 = await k.issueIn(key, ['mr', 'failed', 'paused', 'nochange'], 120_000);
    await check('both are on the branch', () => (r2.state === 'mr' && k.branchFiles(row.branch).sort().join() === 'ali.txt,src/iki.js,src/math.js' && git(k.host.bare, 'log', '--format=%s', row.branch).includes('docs: ali')) || [r2.state, r2.detail, k.branchFiles(row.branch)]);
    await check('one merge request', () => k.plain || j.mrs(row.branch).length === 1);
  });

  cell('Jira: a merge request somebody opened by hand for the issue\'s branch is taken, with its title and target; one that was closed gets a new one', ['jira-mr-existing', 'jira-run-open-mr-said'], async (k, check, j) => {
    const s = server(k);
    const key = j.key();
    k.script = rules(key, [[/EKLE/, [write('src/iki.js', '2\n')], 'Eklendi.'], [/Toplama/, [write('src/math.js', FIXED)], 'Düzeltildi.']]);
    await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
    const branch = `kurultay/${key}`;
    git(k.host.bare, 'branch', '-f', 'gelistirme', 'main');
    // a colleague began on the branch, and opened its merge request into another one
    const seed = join(k.home, '..', `el-${key}`);
    git('/', 'clone', '-q', k.host.bare, seed); git(seed, 'checkout', '-q', '-b', branch);
    writeFileSync(join(seed, 'el.txt'), 'elle\n'); git(seed, 'add', '-A'); git(seed, '-c', 'user.name=Ali', '-c', 'user.email=ali@corp.local', 'commit', '-q', '-m', 'docs: elle'); git(seed, 'push', '-q', 'origin', branch);
    if (k.host.kind === 'azure') k.host.az.open({ id: 77, title: 'Elle açıldı', author: 'CORP\\ali', branch, target: 'gelistirme' });
    else k.world.gitlab.mrs[77] = { iid: 77, sha: git(k.host.bare, 'rev-parse', branch), base: git(k.host.bare, 'rev-parse', 'main'), branch, target: 'gelistirme', title: 'Elle açıldı', author: 'ali', description: 'Elle' };
    await k.call('reviews.list', { refresh: true });
    await j.press(key, 'Run', { source: j.git(), mode: 'auto' });
    const row = await k.issueIn(key, ['mr', 'failed', 'paused', 'nochange'], 120_000);
    await check('no second one: the work is on its branch, its title and target are as they were', () => { const l = j.mrs(row.branch); return (row.state === 'mr' && row.branch === branch && l.length === 1 && l[0].iid === 77 && l[0].title === 'Elle açıldı' && l[0].target === 'gelistirme' && k.branchFiles(branch, 'gelistirme').sort().join() === 'el.txt,src/math.js') || [row.state, row.detail, l, k.branchFiles(branch)]; });
    // closed without a merge; more work
    if (k.host.kind === 'azure') k.host.az.prs.find((p) => p.id === 77).status = 'abandoned'; else k.world.gitlab.mrs[77].state = 'closed';
    s.sync();
    await j.page(key); await j.note('EKLE: src/iki.js yaz');
    await k.issueIn(key, ['waiting'], 10_000);
    await j.press(key, 'Run');
    const r2 = await k.issueIn(key, ['mr', 'failed', 'paused', 'nochange'], 120_000);
    await check('closed without a merge: the next run opens a new one', () => { const l = j.mrs(row.branch); return (r2.state === 'mr' && l.filter((m) => m.state === 'opened').length === 1 && l.length === 2) || [r2.state, r2.detail, l]; });
  });
  CELLS.at(-1).hosts = ['gitlab', 'azure'];

  cell('Jira: merged while something in the work tree is not – the tree is kept, and why; work done In project: nothing of my folder is removed', ['jira-mr-merged', 'jira-clean'], async (k, check, j) => {
    const { w } = k;
    const s = server(k);
    j.clean();
    const [a, b] = [j.key(), j.key()];
    k.script = (o) => rules(a, [[() => true, [write(j.file(a), '1\n')], 'Bitti.']])(o) ?? rules(b, [[() => true, [write(j.file(b), '1\n')], 'Bitti.']])(o);
    await j.add(a, 'Birinci', 'Yaz.'); await j.add(b, 'İkinci', 'Yaz.');
    await k.call('jira.run', { key: a, source: j.git(), mode: 'auto' });
    const ra = await k.issueIn(a, ['mr', 'failed'], 120_000);
    const dir = (await k.issue(a)).folder.path;
    writeFileSync(join(dir, 'unutulan.txt'), 'kaydedilmedi\n');
    await k.call('jira.run', { key: b, source: j.inProject(), mode: 'auto' });
    const rb = await k.issueIn(b, ['mr', 'failed'], 120_000);
    s.merge(j.mrs(ra.branch)[0].iid, ra.branch);
    s.merge(j.mrs(rb.branch)[0].iid, rb.branch);
    await j.refresh();
    await k.issueIn(a, ['merged'], 30_000); await k.issueIn(b, ['merged'], 30_000);
    await check('kept: the row says why, and that Clean removes it', async () => { const t = await j.rowSays(a); return (/its work tree is kept/.test(t) && existsSync(join(dir, 'unutulan.txt'))) || t; });
    await check('In project: my folder is as it was', async () => { const t = await j.rowSays(b); return (/In project/.test(t) && existsSync(join(k.project, j.file(b)))) || t; });
    await j.page(b);
    await check('In project: no Clean', async () => { await k.sideTab('Git').catch(() => undefined); return (await w.locator('aside.details').getByRole('button', { name: 'Clean', exact: true }).count()) === 0; });
    j.clean();
  }, () => ({}));
  CELLS.at(-1).hosts = ['gitlab', 'azure'];

  cell('Jira: notifications while the window is not in front – merge request, failed, no model, my turn, merged; a click opens the issue', ['jira-notifications'], async (k, check, j) => {
    const s = server(k);
    await k.app.evaluate(({ Notification, BrowserWindow }) => {
      globalThis.__shown = [];
      Notification.isSupported = () => true;
      Notification.prototype.show = function show() { globalThis.__shown.push({ title: this.title, body: this.body, click: this.listenerCount('click') }); };
      BrowserWindow.prototype.isFocused = () => globalThis.__front === true;
    });
    const shown = () => k.app.evaluate(() => globalThis.__shown.splice(0));
    const [a, b, m, d] = [j.key(), j.key(), j.key(), j.key()];
    const all = [rules(a, [[() => true, [write(j.file(a), '1\n')], 'Bitti.']]), rules(b, [[() => true, [write(j.file(b), '1\n')], { content: 'yarım', finish: 'length' }]]), rules(m, [[() => true, [write(j.file(m), '1\n')], 'Sıra sende.']]), rules(d, [[() => true, [write(j.file(d), '1\n'), () => { k.down.add('alfa'); return read('README.md'); }], 'x']])];
    k.script = (o) => { for (const f of all) { const x = f(o); if (x) return x; } return undefined; };
    for (const x of [a, b, m, d]) await j.add(x, `İş ${x}`, 'Yaz.');
    await k.call('jira.run', { key: a, source: j.git(), mode: 'auto' });
    const ra = await k.issueIn(a, ['mr', 'failed'], 120_000);
    await wait(500);
    const one = await shown();
    await check('the merge request is opened: one, with the key and the address', () => (one.length === 1 && one[0].title.includes(a) && /merge request|pull request/.test(one[0].body) && one[0].body.includes(ra.mr ?? '#')) || one);
    await check('a click on it opens the issue', () => one[0]?.click > 0 || 'nothing listens to a click on it');
    await k.call('jira.run', { key: b, source: j.git(), mode: 'auto' });
    await k.issueIn(b, ['mr', 'failed'], 120_000);
    await wait(500);
    const two = await shown();
    await check('failed: one, with the reason', () => (two.length === 1 && two[0].title.includes(b) && /did not finish/.test(two[0].body)) || two);
    await k.call('jira.run', { key: m, source: j.git(), mode: 'manual' });
    await k.issueIn(m, ['yours'], 120_000);
    await wait(500);
    const three = await shown();
    await check('Manual: the agent is done, it is my turn – one', () => (three.length === 1 && JSON.stringify(three[0]).includes(m)) || three);
    await k.call('jira.stop', { key: m });
    s.merge(j.mrs(ra.branch)[0].iid, ra.branch);
    await shown();
    await k.call('jira.list', { refresh: true });
    await k.issueIn(a, ['merged'], 30_000);
    await wait(500);
    const four = await shown();
    await check('merged: one', () => (four.length === 1 && four[0].title.includes(a) && /merged/.test(four[0].title)) || four);
    await k.call('jira.run', { key: d, source: j.git(), mode: 'auto' });
    await k.issueIn(d, ['paused', 'failed', 'mr'], 240_000);
    await wait(500);
    const five = await shown();
    await check('no model answers, the issue waits: one', () => (five.length === 1 && five[0].title.includes(d)) || (five.length ? five : 'nothing is shown'));
    k.down.clear();
  }, () => ({ env: { KURULTAY_DESKTOP_TEST: '0' }, models: [{ id: 'alfa', images: true }], settings: { jira: { pollSeconds: 1, maxWaitMinutes: 0, retryMinutes: 1 } } }));

  cell('Jira queue: empty, added while paused; it waits for a folder that is busy and for the models\' test, and says what for; kept over a restart', ['jira-queue-empty', 'jira-queue-waits', 'jira-queue-pause', 'jira-queue-restart', 'jira-queue-add', 'jira-queue-remove'], async (k, check, j) => {
    const { w } = k;
    j.clean();
    const [a, b, m] = [j.key(), j.key(), j.key()];
    k.script = (o) => { for (const x of [a, b, m]) { const r = rules(x, [[() => true, [write(j.file(x), '1\n')], 'Bitti.']])(o); if (r) return r; } return undefined; };
    for (const x of [a, b, m]) await j.add(x, `İş ${x}`, 'Yaz.');
    await k.go('#/queue');
    await check('empty: says what it is for and leads to Jira; Pause and Clear are off', async () => { await w.getByText('Nothing in the queue.').waitFor({ timeout: 10_000 }); return ((await w.locator('main a[href="#/jira"]').count()) >= 1 && (await w.getByRole('button', { name: 'Pause', exact: true }).isDisabled()) && (await w.getByRole('button', { name: 'Clear', exact: true }).isDisabled())) || w.locator('main').innerText(); });
    // a Manual issue is not for the queue
    await k.call('jira.run', { key: m, source: j.inProject(), mode: 'manual' });
    await k.issueIn(m, ['yours'], 120_000);
    await check('an issue worked on with me is refused', () => k.call('jira.queue.add', { key: m }).then(() => 'taken', (e) => /worked on with you/.test(e.message) || e.message));
    // its folder is busy: one In project in the same folder cannot start now
    await k.call('jira.queue.add', { key: a, source: j.inProject() });
    await wait(1500);
    const v = await k.call('jira.queue');
    await check('the folder is busy: it stays in the queue, and the page says what it waits for', async () => { await k.go('#/jira'); await k.go('#/queue'); await wait(500); const t = (await w.locator('main').innerText()).replace(/\s+/g, ' '); return (v.items.length === 1 && t.includes(`${m} is worked on`)) || [v, t.slice(-500)]; });
    await k.call('jira.stop', { key: m });
    await k.issueIn(m, ['paused', 'waiting', 'assigned', 'yours'], 20_000);
    await wait(2500);
    await check('the folder is free: it starts by itself', async () => { const r = await k.until(async () => { const x = (await k.issue(a)).row.state; return ['running', 'mr', 'done'].includes(x) && x; }, 'the start', 15_000).catch(async () => `${await j.state(a)} – ${JSON.stringify(await k.call('jira.queue')).slice(0, 400)}`); return ['running', 'mr', 'done'].includes(r) || r; });
    if ((await k.call('jira.queue')).paused) await k.call('jira.queue.pause', { paused: false });
    await k.until(async () => !(await k.call('jira.queue')).items.length, 'the queue is empty', 120_000);
  }, () => ({}));
});

// ---------------------------------------------------------------- Manual In project; refusals; the answers a weak model gives

cell('Jira Manual In project: my change beside the work\'s, the folder on another branch and back with "Switch the folder to it", the merge request with the work only', ['jira-manual-in-project', 'jira-manual-commit-branch', 'jira-issue-work-folder', 'jira-issue-git-panel-auto', 'jira-several-manual', 'jira-clean'], async (k, check, j) => {
  const { w } = k;
  j.clean();
  const key = j.key();
  k.script = rules(key, [[/DEVAM/, [write('src/devam.js', 'export const devam = 1;\n')], 'Devamı yapıldı.'], [/Toplama/, [write('src/math.js', FIXED)], 'Düzeltildi, sıra sende.']]);
  writeFileSync(join(k.project, 'README.md'), '# app\n\nBenim notum.\n');
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  await j.press(key, 'Run', { source: j.inProject(), mode: 'manual' });
  await k.issueIn(key, ['yours'], 120_000);
  await check('the folder is on my branch still, the work in it', () => (git(k.project, 'rev-parse', '--abbrev-ref', 'HEAD') === 'main' && k.fileOf('src/math.js', k.project) === FIXED) || git(k.project, 'status', '-b', '--porcelain'));
  await k.sideTab('Git');
  await j.gpanel().locator('.gfile[data-path="src/math.js"]').waitFor({ timeout: 20_000 });
  await check('both changes stand in the panel', async () => (await j.gpanel().locator('.gfile[data-path="README.md"]').count()) >= 1);
  await j.stage(['src/math.js']);
  const c = await j.commit('new');
  await check('the first Commit asks on which branch', () => c.asked || c);
  const branch = git(k.project, 'rev-parse', '--abbrev-ref', 'HEAD');
  await check('the folder is on the issue\'s branch, my change is there, not committed', () => (branch.includes(key) && git(k.project, 'status', '--porcelain') === 'M README.md') || git(k.project, 'status', '-b', '--porcelain'));
  // meanwhile I work on main
  git(k.project, 'checkout', '-q', 'main');
  await k.sideTab('Session'); await k.sideTab('Git');
  await check('the panel says where the folder is now', async () => { await j.gpanel().getByText(/Your folder is on main now/).waitFor({ timeout: 15_000 }); return true; });
  await j.gpanel().getByRole('button', { name: 'Switch the folder to it' }).click();
  await check('the button brings it back, with my change', async () => { await k.until(() => git(k.project, 'rev-parse', '--abbrev-ref', 'HEAD') === branch, 'the branch', 15_000); return git(k.project, 'status', '--porcelain') === 'M README.md' || git(k.project, 'status', '--porcelain'); });
  await k.sideTab('Session');
  await k.send('DEVAM: src/devam.js yaz');
  await k.until(() => existsSync(join(k.project, 'src/devam.js')), 'the second piece', 60_000);
  await k.issueIn(key, ['yours', 'mr'], 60_000);
  await k.sideTab('Git');
  await j.gpanel().locator('.gfile[data-path="src/devam.js"]').waitFor({ timeout: 20_000 });
  await j.stage(['src/devam.js']);
  const c2 = await j.commit();
  await check('the second Commit does not ask again', () => !c2.asked || c2);
  if (!k.plain) {
    await j.press_(k, 'git.request');
    const r = await k.issueIn(key, ['mr', 'failed', 'paused'], 60_000);
    await check('the merge request has the work, not my change', () => (r.state === 'mr' && k.branchFiles(branch).sort().join() === 'src/devam.js,src/math.js' && j.mrs(branch).length === 1) || [r.state, r.detail, k.branchFiles(branch)]);
  }
  await check('no Clean for my own folder', async () => (await w.locator('aside.details').getByRole('button', { name: 'Clean', exact: true }).count()) === 0);
  if (await j.finishes()) await j.finish(key);
  await check('my change is there to the end', () => /Benim notum/.test(readFileSync(join(k.project, 'README.md'), 'utf8')));
  git(k.project, 'checkout', '-q', '-f', 'main');
  j.clean();
});

cell('Jira Manual: Finish with a commit that is not pushed is refused and says why; the server refuses the push: said, nothing is lost, the next try works', ['jira-manual-finish', 'jira-manual-create-mr', 'jira-manual-push-update'], async (k, check, j) => {
  const { w } = k;
  const key = j.key();
  k.script = rules(key, [[/Toplama/, [write('src/math.js', FIXED)], 'Düzeltildi, sıra sende.']]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  await j.press(key, 'Run', { source: j.git(), mode: 'manual' });
  await k.issueIn(key, ['yours'], 120_000);
  await k.sideTab('Git');
  await j.gpanel().locator('.gfile').first().waitFor({ timeout: 20_000 });
  await j.stage();
  await j.commit('new');
  await check('Finish is refused: the commit is not on the server yet', async () => {
    await j.finish(key);
    const says = async () => (await w.locator('[data-git] [role=alert], .toast').allInnerTexts()).join(' ');
    await k.until(async () => /Push first/.test(await says()), 'the word', 10_000).catch(() => undefined);
    const t = await says();
    return (/not on the server yet – Push first/.test(t) && (await k.issue(key)).row.state === 'yours') || [t, await j.state(key)];
  });
  const hookFile = join(k.host.bare, 'hooks', 'pre-receive');
  writeFileSync(hookFile, '#!/bin/sh\necho "KURAL-7: korunan dal" >&2\nexit 1\n', { mode: 0o755 });
  try {
    const act = k.plain ? 'git.push' : 'git.request';
    await j.gpanel().locator(`[data-git-act="${act}"]`).click();
    await check('the server\'s own words are shown', async () => { const says = () => j.gpanel().locator('[role=alert]').innerText().catch(() => ''); await k.until(async () => /KURAL-7/.test(await says()), 'its words', 30_000).catch(() => undefined); const t = await says(); return /KURAL-7/.test(t) || [t, await j.button(act)]; });
    await check('no merge request, and the commit is kept', async () => { const dir = (await k.issue(key)).folder.path; return (git(dir, 'log', '-1', '--format=%s').length > 3 && !k.branches().some((x) => x.includes(key))) || k.branches(); });
  } finally { rmSync(hookFile, { force: true }); }
  if (!k.plain) {
    await j.press_(k, 'git.request');
    const r = await k.issueIn(key, ['mr', 'failed', 'paused'], 60_000);
    await check('the server takes it now: the merge request is open', () => r.state === 'mr' || `${r.state}: ${r.detail}`);
  }
});

cell('Jira Auto: the server refuses the push – Failed with the server\'s words, the work is kept; Retry sends it', ['jira-auto-others-pushed', 'jira-resume', 'jira-row-states', 'jira-auto-git'], async (k, check, j) => {
  const key = j.key();
  k.script = rules(key, [[/Toplama/, [write('src/math.js', FIXED)], 'Düzeltildi.']]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  const hookFile = join(k.host.bare, 'hooks', 'pre-receive');
  writeFileSync(hookFile, '#!/bin/sh\necho "KURAL-7: korunan dal" >&2\nexit 1\n', { mode: 0o755 });
  let row;
  try {
    await j.press(key, 'Run', { source: j.git(), mode: 'auto' });
    row = await k.issueIn(key, ['failed', 'mr', 'paused', 'nochange'], 120_000);
  } finally { rmSync(hookFile, { force: true }); }
  await check('Failed, and the server\'s words are there', () => (row.state === 'failed' && /KURAL-7/.test(row.detail)) || `${row.state}: ${row.detail}`);
  await j.press(key, 'Retry');
  const r2 = await k.issueIn(key, ['mr', 'failed', 'paused', 'nochange'], 120_000);
  await check('Retry: one commit, one merge request', () => (r2.state === 'mr' && j.commits(r2.branch).length === 1 && (k.plain || j.mrs(r2.branch).length === 1)) || [r2.state, r2.detail]);
});

cell('Jira Auto: answers of a weak model – a tool call written as text, an empty answer – end as Failed with the reason; Retry finishes', ['jira-auto-no-finish', 'jira-resume'], async (k, check, j) => {
  let mode = 'text';
  for (const [what, bad] of [
    ['a call written as text', () => say('<tool_call>\n{"name": "write", "arguments": {"path": "src/iki.js", "content": "x"}}\n</tool_call>')],
    ['an empty answer', () => say('')],
  ]) {
    const key = j.key();
    mode = 'bad';
    k.script = rules(key, [[() => mode === 'good', [write('src/iki.js', 'export const iki = 2;\n')], 'Bitti.'], [() => true, [write('src/math.js', FIXED), bad, bad, bad, bad, bad, bad], () => bad()]]);
    await j.add(key, `Toplama yanlış (${what})`, 'add(2, 3) 5 olmalı; src/iki.js de olsun.');
    await k.call('jira.run', { key, source: j.git(), mode: 'auto' });
    const row = await k.issueIn(key, ['failed', 'mr', 'paused', 'nochange'], 150_000);
    await check(`${what}: not handed on as done`, () => (row.state === 'failed' && row.detail.length > 15 && !/undefined|\[object/.test(row.detail)) || `${row.state}: ${row.detail}`);
    await check(`${what}: nothing went out`, () => !k.branches().some((b) => b.includes(key)) || k.branches());
    mode = 'good';
    await j.press(key, 'Retry');
    const r2 = await k.issueIn(key, ['mr', 'failed', 'paused', 'nochange'], 120_000);
    await check(`${what}: Retry finishes it`, () => (r2.state === 'mr' && k.branchFiles(r2.branch).sort().join() === 'src/iki.js,src/math.js') || [r2.state, r2.detail]);
  }
});

cell('Jira: a sub-agent does a part of the work in Auto – its file is in the merge request, its push is refused', ['jira-auto-unattended', 'jira-auto-conversation'], async (k, check, j) => {
  const key = j.key();
  const heads = k.branches();
  k.script = (o) => {
    if (/ALT-GÖREV/.test(o.user)) return [write('src/alt.js', 'export const alt = 1;\n'), run('git push origin HEAD:refs/heads/alt-kacak')][o.step] ?? say('Alt görev bitti.');
    return rules(key, [[/was refused \(/, [], 'Onsuz bitirdim.'], [/Toplama/, [write('src/math.js', FIXED), call(k.agent === 'opencode' ? 'task' : k.agent === 'qwen' ? 'agent' : 'Agent', { description: 'Alt görev', prompt: 'ALT-GÖREV: src/alt.js yaz ve bitir.', subagent_type: k.agent === 'opencode' ? 'general' : 'general-purpose' })], 'Bitti.']])(o);
  };
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  await k.call('jira.run', { key, source: j.git(), mode: 'auto' });
  await j.page(key);
  const row = await k.issueIn(key, ['failed', 'mr', 'paused', 'nochange'], 150_000);
  const ran = k.asked.some((a) => /ALT-GÖREV/.test(a.user));
  await check('the work ends at its merge request, with what the sub-agent wrote (when the agent has sub-agents here)', () => (row.state === 'mr' && k.branchFiles(row.branch).includes('src/math.js') && (!ran || k.branchFiles(row.branch).includes('src/alt.js'))) || [row.state, row.detail, ran, row.branch && k.branchFiles(row.branch)]);
  await check('nothing else is on the server', () => { const l = k.branches().filter((b) => !heads.includes(b)); return (l.length === 1 && l[0].includes(key)) || l; });
  k.sub = ran;
});

cell('Jira Auto in work trees: a feature branch that is only here goes into the default branch, and Run\'s window says so; the folder on the issue\'s own branch is refused and says why', ['jira-auto-local-tree', 'jira-run-local-project', 'jira-manual-local-tree'], async (k, check, j) => {
  const { w } = k;
  j.clean();
  const key = j.key();
  const mine = `burada/${key.toLowerCase()}`;
  git(k.project, 'checkout', '-q', '-b', mine);
  k.script = rules(key, [[/Toplama/, [write('src/math.js', FIXED)], 'Düzeltildi.']]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  await j.page(key);
  await j.acts().getByRole('button', { name: 'Run', exact: true }).click();
  const dlg = await j.dialog(key, 'Run', { source: j.tree(), mode: 'auto', send: false });
  const line = (await dlg.innerText()).replace(/\s+/g, ' ');
  await dlg.locator('[data-run]').click();
  await dlg.waitFor({ state: 'detached', timeout: 20_000 });
  const row = await k.issueIn(key, ['failed', 'mr', 'paused', 'nochange', 'done'], 120_000);
  await check('the merge request goes into main, with the work only', () => { const m = k.plain ? [{ target: 'main' }] : j.mrs(row.branch); return (row.state === 'mr' && m[0]?.target === 'main') || [row.state, row.detail, m]; });
  if (!k.plain) await check('Run\'s window did not promise another branch', () => !new RegExp(`merge request (goes )?into ${mine}`).test(line) || line.slice(0, 900));
  // the folder itself on the branch of the next issue
  const two = j.key();
  await j.add(two, 'İkinci', 'Başka.');
  git(k.project, 'checkout', '-q', '-b', `kurultay/${two}`);
  await k.call('jira.run', { key: two, source: j.tree(), mode: 'auto' }).catch((e) => { k.said = e.message; });
  const r2 = k.said ? { state: 'refused', detail: k.said } : await k.issueIn(two, ['failed', 'mr', 'paused', 'nochange', 'done'], 120_000);
  await check('on the issue\'s own branch: not done twice over – refused or failed, and it says what to do', () => (['refused', 'failed'].includes(r2.state) && r2.detail.includes(`kurultay/${two}`)) || r2);
  await check('my folder is as it was', () => git(k.project, 'rev-parse', '--abbrev-ref', 'HEAD') === `kurultay/${two}` && !git(k.project, 'status', '--porcelain'));
  void w;
  j.clean();
});

cell('Jira: Run pressed twice, and pressed again on another page – the work is begun once; two notes together are one message', ['jira-row-buttons', 'jira-note-while-auto-works', 'jira-note-issue-page'], async (k, check, j) => {
  const { w } = k;
  const key = j.key();
  const g = gate();
  let held = false;
  k.script = rules(key, [[/BİR-NOT|İKİ-NOT/, [({ user }) => write('src/notlar.js', `// ${/BİR-NOT/.test(user)} ${/İKİ-NOT/.test(user)}\n`)], 'Notlar yapıldı.'], [/Toplama/, [write('src/math.js', FIXED), () => { held = true; return run('node test.js', { after: g.p }); }, read('README.md')], 'Düzeltildi.']]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  await j.page(key);
  await j.acts().getByRole('button', { name: 'Run', exact: true }).dblclick();
  const dlg = await j.dialog(key, 'Run', { source: j.git(), mode: 'auto', send: false });
  await check('one window', async () => (await w.getByRole('dialog').count()) === 1);
  await dlg.locator('[data-run]').dblclick({ delay: 5 }).catch(() => undefined);
  await dlg.waitFor({ state: 'detached', timeout: 20_000 });
  await k.until(() => held, 'the second step', 90_000);
  await j.note('BİR-NOT: src/notlar.js yaz');
  await j.note('İKİ-NOT: src/notlar.js içine ikincisini de yaz');
  g.open();
  const row = await k.issueIn(key, ['failed', 'mr', 'paused', 'nochange'], 150_000);
  await check('begun once: one commit, one merge request', () => (row.state === 'mr' && j.commits(row.branch).length === 1 && (k.plain || j.mrs(row.branch).length === 1)) || [row.state, row.detail, j.commits(row.branch)]);
  await check('both notes were done', () => { const u = k.asked.filter((a) => a.all.includes(key)).map((a) => a.user).join('\n'); return (/BİR-NOT/.test(u) && /İKİ-NOT/.test(u) && !!j.show(row.branch, 'src/notlar.js')) || u.slice(-800); });
  await check('the page shows both as used', async () => { await j.page(key); const l = await j.notes(); return (l.length === 2 && l.every((x) => x[1] !== 'waiting')) || l; });
});

cell('Jira: Manual issue and the Jira query – it leaves the query while I work on it: still to be found in the list and the side bar', ['jira-transition', 'jira-list-open', 'jira-side-groups'], async (k, check, j) => {
  const { w } = k;
  const key = j.key();
  k.script = rules(key, [[/Toplama/, [write('src/math.js', FIXED)], 'Düzeltildi, sıra sende.']]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  await k.call('jira.run', { key, source: j.git(), mode: 'manual' });
  await k.issueIn(key, ['yours'], 120_000);
  await j.page(key);
  const it = k.jira.issues.findIndex((i) => i.key === key);
  const [gone] = k.jira.issues.splice(it, 1); // (moved to somebody else, or Done)
  await j.refresh();
  await wait(1000);
  await check('the list has it still: I work on it', async () => (await j.row(key).count()) === 1 || (await w.locator('.table').innerText()).slice(0, 300));
  await check('the side bar too', async () => (await w.locator('.side').innerText()).includes(key) || (await w.locator('.side').innerText()).replace(/\s+/g, ' ').slice(0, 300));
  k.jira.issues.push(gone);
  await k.call('jira.list', { refresh: true });
  await k.call('jira.stop', { key }).catch(() => undefined);
});

cell('Jira: a model whose window is too small for the agent is picked for the issue – said where it is picked, before the work fails', ['jira-model-unusable', 'jira-model-picker', 'jira-run-errors'], async (k, check, j) => {
  const { w } = k;
  const key = j.key();
  k.script = rules(key, [[() => true, [write('src/math.js', FIXED)], 'Düzeltildi.']]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  await j.page(key);
  const pick = w.getByLabel('Model for this issue').first();
  await pick.locator('option', { hasText: 'ufak' }).first().waitFor({ state: 'attached', timeout: 30_000 });
  await pick.selectOption('ufak');
  await k.until(async () => (await k.issue(key)).model === 'ufak', 'the model is kept');
  await wait(800);
  const page = (await w.locator('main').innerText()).replace(/\s+/g, ' ');
  await j.acts().getByRole('button', { name: 'Run', exact: true }).click();
  const dlg = await j.dialog(key, 'Run', { source: j.git(), mode: 'auto', send: false });
  const win = (await dlg.innerText()).replace(/\s+/g, ' ');
  await check('the issue\'s page or Run\'s window says that the window is too small', () => /too small|least|12K|15K|16K|8K/.test(page) || /too small|least|12K|15K|16K/.test(win) || [page.slice(-700), win.slice(-500)]);
  await dlg.locator('[data-run]').click();
  await dlg.waitFor({ state: 'detached', timeout: 20_000 });
  const row = await k.issueIn(key, ['failed', 'mr', 'paused', 'nochange'], 150_000);
  await check('the work is done by a model that can, or ends with the reason', () => row.state === 'mr' || /context|window|too small/i.test(row.detail) || `${row.state}: ${row.detail}`);
  if (row.state === 'mr') await check('and the conversation says which model did it', async () => { const l = JSON.stringify((await j.turns(key)).map((t) => t.log)); return /ufak \(the model chosen\) cannot be used now.*alfa works on it/.test(l) || l.slice(0, 900); });
}, () => ({ models: [{ id: 'alfa', images: true }, { id: 'ufak', ctx: 8192 }] }));
CELLS.at(-1).hosts = ['gitlab'];

cell('Jira: the pipeline fails for a reason outside the change, or after two fix rounds – it is said, and nobody works on it in vain; Jira that takes no comment only warns', ['jira-pipeline', 'jira-mr-comment', 'jira-transition'], async (k, check, j) => {
  const s = server(k);
  const key = j.key();
  k.script = rules(key, [[/The CI pipeline of the merge request failed/, [({ step }) => write('src/math.js', `${FIXED}// tur ${k.asked.length} ${step}\n`)], 'Boru hattı düzeltildi.'], [/Toplama/, [write('src/math.js', FIXED)], 'Düzeltildi.']]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  const off = hook(k, ({ method, url }) => (method === 'POST' && /\/rest\/api\/2\/issue\/[^/]+\/comment/.test(url) ? { status: 403, json: { errorMessages: ['no permission to comment'] } } : undefined));
  await k.call('jira.run', { key, source: j.git(), mode: 'auto' });
  const row = await k.issueIn(key, ['mr', 'failed', 'paused', 'nochange'], 120_000);
  await check('Jira takes no comment: the merge request stands all the same', () => row.state === 'mr' || `${row.state}: ${row.detail}`);
  off();
  s.sync();
  s.pipeline(row.branch, '$ npm ci\nnpm ERR! code ENOTFOUND\nnpm ERR! network request to https://kayit.local/x failed, reason: getaddrinfo ENOTFOUND kayit.local\nERROR: Job failed: exit code 1\n');
  await j.refresh();
  await check('the reason is outside the change: the issue is told so, and no fix round waits', async () => { await k.until(() => j.said(key).some((x) => /not because of the change/.test(x)), 'the word in Jira', 20_000).catch(() => undefined); await j.list(); const t = await j.rowSays(key); return (j.said(key).some((x) => /not because of the change \(outside the change/.test(x)) && /Merge request/.test(t)) || [j.said(key), t]; });
  const LOG = (i) => `$ npm test\nsrc/math.js:${i}\nSyntaxError: Unexpected token 'tur${i}'\nnpm ERR! Test failed.\nERROR: Job failed: exit code 1\n`;
  let rounds = 0;
  for (let i = 1; i <= 3; i++) {
    // (each one a new commit: the first by a note)
    if (i === 1) { await j.page(key); await j.note('Toplama: bir satır daha'); await k.issueIn(key, ['waiting'], 10_000); k.script = rules(key, [[/The CI pipeline of the merge request failed/, [() => write('src/math.js', `${FIXED}// tur ${(rounds += 1)}\n`)], 'Boru hattı düzeltildi.'], [() => true, [write('src/not.js', '1\n')], 'Not yapıldı.']]); await j.press(key, 'Run'); await k.issueIn(key, ['mr', 'failed', 'paused', 'nochange'], 120_000); }
    s.sync(); s.pipeline(row.branch, LOG(i));
    await j.refresh();
    const st = await k.issueIn(key, ['waiting'], 15_000).catch(() => undefined);
    if (!st) break;
    await j.press(key, 'Run');
    await k.issueIn(key, ['mr', 'failed', 'paused', 'nochange'], 120_000);
  }
  await check('two fix rounds, then it is left to a person, and the issue is told', () => (rounds === 2 && j.said(key).some((x) => /still fails after 2 fix rounds.*A person needs to look at it/s.test(x))) || [rounds, j.said(key).slice(-2)]);
});
CELLS.at(-1).hosts = ['gitlab', 'azure'];

ONCE(() => {
  cell('Jira settings: a status that is not in the workflow only warns; a server that says no to the merge request is said; the log opens, follows, closes, holds no token', ['jira-transition', 'jira-issue-log', 'jira-auto-git'], async (k, check, j) => {
    const { w } = k;
    const key = j.key();
    k.script = rules(key, [[() => true, [write('src/math.js', FIXED)], 'Düzeltildi.']]);
    await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
    await k.call('jira.run', { key, source: j.git(), mode: 'auto' });
    const row = await k.issueIn(key, ['mr', 'failed', 'paused', 'nochange'], 120_000);
    await check('the merge request stands', () => row.state === 'mr' || `${row.state}: ${row.detail}`);
    await j.page(key);
    await w.locator('[data-issue-part="details"]').getByRole('button', { name: 'Open', exact: true }).first().click();
    const box = w.getByRole('dialog');
    await box.waitFor();
    await check('the log says that the status is not there, and holds no token', async () => { await wait(500); const t = await box.innerText(); return (/Olmayan Durum/.test(t) && !/glpat-test-1|test-token/.test(t)) || t.slice(-1500); });
    await w.keyboard.press('Escape');
    await check('Esc closes it', async () => { await box.waitFor({ state: 'detached', timeout: 5000 }); return true; });
  }, () => ({ settings: { jira: { pollSeconds: 1, transition: 'Olmayan Durum' } } }));

  cell('Run\'s window, Local: no remote, not a repository, no branch, a folder that is gone, no project at all – each is said before anything runs', ['jira-run-local-project', 'jira-run-open-project', 'jira-run-errors'], async (k, check, j) => {
    const { w } = k;
    const key = j.key();
    k.script = rules(key, [[() => true, [write('src/math.js', FIXED)], 'Düzeltildi.']]);
    await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
    const dirs = {};
    for (const n of ['depo-degil', 'dalsiz', 'silinen']) { dirs[n] = join(k.home, '..', `${n}-${key}`); }
    mkdirSync(dirs['depo-degil'], { recursive: true }); writeFileSync(join(dirs['depo-degil'], 'a.txt'), 'a\n');
    git('/', 'clone', '-q', k.host.bare, dirs.dalsiz); git(dirs.dalsiz, 'checkout', '-q', '--detach');
    git('/', 'clone', '-q', k.host.bare, dirs.silinen);
    for (const d of Object.values(dirs)) await k.call('projects.add', { path: d });
    rmSync(dirs.silinen, { recursive: true, force: true });
    await j.page(key);
    await j.acts().getByRole('button', { name: 'Run', exact: true }).click();
    const dlg = w.getByRole('dialog', { name: `Run ${key}` });
    await dlg.waitFor();
    await dlg.locator('[data-where="local"]').click();
    const list = dlg.getByLabel('Project', { exact: true });
    await check('a folder that is no repository cannot be chosen', async () => { const o = list.locator(`option[value="${dirs['depo-degil']}"]`); return (await o.count()) === 0 || (await o.isDisabled()) || (await list.innerText()); });
    await check('on no branch: refused, and why', async () => {
      const o = list.locator(`option[value="${dirs.dalsiz}"]`);
      if (!(await o.count()) || (await o.isDisabled())) return /branch/.test(await list.innerText()) || list.innerText();
      await list.selectOption(dirs.dalsiz); await dlg.locator('[data-run]').click();
      await dlg.locator('.banner.fail').waitFor({ timeout: 10_000 });
      return /branch/.test(await dlg.locator('.banner.fail').innerText()) || dlg.locator('.banner.fail').innerText();
    });
    await check('its folder is gone: not offered, or refused', async () => { const o = list.locator(`option[value="${dirs.silinen}"]`); if (!(await o.count()) || (await o.isDisabled())) return true; await list.selectOption(dirs.silinen); await dlg.locator('[data-run]').click(); await wait(1500); const t = await dlg.locator('.banner.fail').innerText().catch(() => 'nothing is said'); return /not there|gone|exist|no such/i.test(t) || t; });
    await check('nothing ran', async () => (await k.issue(key)).row.state === 'assigned' || j.state(key));
    await w.keyboard.press('Escape');
  }, () => ({}));
});

cell('Jira Auto In project: an open merge in my folder and a switch that would lose a change of mine are refused before anything runs, by name; a hook of mine that refuses the commit is said', ['jira-auto-in-project', 'jira-run-errors', 'jira-row-states'], async (k, check, j) => {
  j.clean();
  const key = j.key();
  k.script = rules(key, [[/SONRA/, [write('src/sonra.js', '1\n')], 'Sonradan istenen de bitti.'], [/Toplama/, [write('src/math.js', FIXED)], 'Düzeltildi.']]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  const begin = async () => { await k.call('jira.run', { key, source: j.inProject(), mode: 'auto' }); return k.issueIn(key, ['failed', 'mr', 'paused', 'nochange'], 120_000); };
  // an open merge
  writeFileSync(join(k.project, '.git', 'MERGE_HEAD'), `${git(k.project, 'rev-parse', 'HEAD')}\n`);
  const asked = k.asked.length;
  let r = await begin().catch((e) => ({ state: 'refused', detail: e.message }));
  await check('a merge is open in the folder: refused, and it says so', () => (['failed', 'refused'].includes(r.state) && /merge/i.test(r.detail) && k.asked.length === asked) || [r, k.asked.length - asked]);
  rmSync(join(k.project, '.git', 'MERGE_HEAD'), { force: true });
  // my hook
  const hookFile = join(k.project, '.git', 'hooks', 'pre-commit');
  mkdirSync(join(k.project, '.git', 'hooks'), { recursive: true });
  writeFileSync(hookFile, '#!/bin/sh\necho "KANCA-9: biçim bozuk" >&2\nexit 1\n', { mode: 0o755 });
  r = await begin().catch((e) => ({ state: 'refused', detail: e.message }));
  await check('my hook refuses the commit: Failed with its words – or the commit is made without it and the log says so', async () => (r.state === 'failed' && /KANCA-9/.test(r.detail)) || (r.state === 'mr' && 'the hook was passed over') || [r.state, r.detail]);
  rmSync(hookFile, { force: true });
  if (r.state !== 'mr') r = await begin();
  await check('without it the work is handed on', () => r.state === 'mr' || [r.state, r.detail]);
  // I am on main with a change in the file the branch changes
  git(k.project, 'checkout', '-q', '-f', 'main');
  writeFileSync(join(k.project, 'src/math.js'), '// benim yarım işim\n');
  await j.page(key); await j.note('SONRA: src/sonra.js yaz');
  await k.issueIn(key, ['waiting'], 10_000);
  r = await begin().catch((e) => ({ state: 'refused', detail: e.message }));
  await check('the switch would lose my change: refused, the file named, my change is there', () => (['failed', 'refused'].includes(r.state) && /src\/math\.js|commit or put aside/.test(r.detail) && readFileSync(join(k.project, 'src/math.js'), 'utf8') === '// benim yarım işim\n') || [r.state, r.detail]);
  j.clean();
});

cell('Jira Auto: only a comment line was changed – No change, taken back; the agent takes back a commit that was on the branch – Failed, the server keeps it', ['jira-auto-no-change', 'jira-auto-left-branch'], async (k, check, j) => {
  const key = j.key();
  k.script = rules(key, [[() => true, [write('src/math.js', '// matematik\nexport const add = (a, b) => a - b;\n')], 'Açıklamayı düzelttim.']]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  await k.call('jira.run', { key, source: j.git(), mode: 'auto' });
  const r = await k.issueIn(key, ['failed', 'mr', 'paused', 'nochange'], 120_000);
  await check('No change, and nothing is on the server', () => (r.state === 'nochange' && !k.branches().some((b) => b.includes(key))) || [r.state, r.detail]);
  const two = j.key();
  k.script = rules(two, [
    [/İKİNCİ/, [write('geri.mjs', "import { execFileSync } from 'node:child_process';\nexecFileSync('g' + 'it', ['reset', '--hard', 'HEAD~1']);\n"), run('node geri.mjs'), write('src/iki.js', '2\n')], 'Bitti.'],
    [/Toplama/, [write('src/math.js', FIXED)], 'Düzeltildi.']]);
  await j.add(two, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  await k.call('jira.run', { key: two, source: j.git(), mode: 'auto' });
  const a = await k.issueIn(two, ['failed', 'mr', 'paused', 'nochange'], 120_000);
  await j.page(two); await j.note('İKİNCİ: src/iki.js yaz');
  await k.issueIn(two, ['waiting'], 10_000);
  await j.press(two, 'Run');
  const b = await k.issueIn(two, ['failed', 'mr', 'paused', 'nochange'], 120_000);
  await check('the first commit is on the server to the end, whatever the agent did', () => (j.show(a.branch, 'src/math.js') === FIXED && ['mr', 'failed'].includes(b.state)) || [a.state, b.state, b.detail, k.branchFiles(a.branch)]);
});

cell('Jira: Clean while something is not committed – it is asked with what would be lost; Cancel and Esc keep it; an issue the agent works on offers none', ['jira-clean', 'jira-stop-manual'], async (k, check, j) => {
  const { w } = k;
  const key = j.key();
  const g = gate();
  let held = false;
  k.script = rules(key, [[() => true, [write('src/math.js', FIXED), () => { held = true; return read('README.md', { after: g.p }); }], 'Sıra sende.']]);
  await j.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı.');
  await j.press(key, 'Run', { source: j.git(), mode: 'manual' });
  await k.until(() => held, 'the second step', 90_000);
  const btn = () => w.locator('aside.details').getByRole('button', { name: 'Clean', exact: true });
  await check('while the agent works: no Clean, or off', async () => { await k.sideTab('Git'); await wait(500); return !(await btn().count()) || (await btn().isDisabled()) || 'it can be pressed'; });
  g.open();
  await k.issueIn(key, ['yours'], 60_000);
  const dir = (await k.issue(key)).folder.path;
  await k.sideTab('Git');
  for (const how of ['Cancel', 'Escape']) {
    await btn().click({ timeout: 15_000 });
    const ask = w.getByRole('alertdialog');
    await ask.waitFor();
    if (how === 'Cancel') await check('the question says that work is not committed or not on the server', async () => { const t = (await ask.innerText()).replace(/\s+/g, ' '); return /not committed|uncommitted|not pushed|lost/i.test(t) || t; });
    if (how === 'Cancel') await ask.getByRole('button', { name: 'Cancel' }).click(); else await w.keyboard.press('Escape');
    await ask.waitFor({ state: 'detached', timeout: 5000 });
  }
  await check('Cancel and Esc keep everything', () => k.fileOf('src/math.js', dir) === FIXED);
  await k.call('jira.stop', { key }).catch(() => undefined);
});

ONCE(() => {
  cell('Jira settings: what the page says of the query is what Jira is asked, and which issues are taken', ['jira-list-open'], async (k, check, j) => {
    const { w } = k;
    let asked = '';
    hook(k, ({ url }) => { if (/\/rest\/api\/2\/search/.test(url)) asked = decodeURIComponent(/jql=([^&]*)/.exec(url)?.[1] ?? '').replace(/\+/g, ' '); return undefined; });
    const key = j.key();
    await j.add(key, 'Kimse anılmadı', 'Bu açıklamada anma yok.');
    await j.refresh();
    const listed = (await j.row(key).count()) === 1;
    await k.go('#/settings/jira');
    await w.getByText('Own Jira query (JQL)').first().waitFor({ timeout: 10_000 });
    const field = w.locator('main').getByText('Own Jira query (JQL)').first().locator('xpath=ancestor::*[self::section or contains(@class,"field") or contains(@class,"srow") or contains(@class,"set")][1]');
    const t = (await field.innerText().catch(() => w.locator('main').innerText())).replace(/\s+/g, ' ');
    const html = await field.innerHTML().catch(() => '');
    await check('an issue with no mention: listed, and the page does not say that only those with one are taken', () => !(listed && /Only issues whose description contains the mention/.test(t + html)) || [asked, t.slice(0, 600)]);
    await check('the query it names is the one that is sent', () => !/description ~/.test(t + html) || /description ~/.test(asked) || [asked, t.slice(0, 600)]);
  });
});
