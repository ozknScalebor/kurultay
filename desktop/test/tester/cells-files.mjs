// The message box with files and pictures, tried as a person does it: what is typed, pasted, chosen and dropped, what the
// agent and its model really get of it, what waits while the agent works, what comes back, and what is left on the disk.
// A cell that asks nothing of the git server runs on one host only ('gitlab'); the others say `hosts`.
import { Buffer } from 'node:buffer';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { askPerson, FILES, FIXED, gate, git, NAMES, read, repo, run, say, write } from './kit.mjs';
import { ui } from './ui.mjs';

const FX = join(repo, 'test', 'fixtures', 'attachments');
export const fx = (name) => join(FX, name);
const moment = (ms = 700) => new Promise((r) => setTimeout(r, ms));
/** a command that goes on (not `sleep`: the agents have their own rules about it) */
const LONG_RUN = 'node -e "setTimeout(() => {}, 200017)"';
const times = (s, what) => s.split(what).length - 1;

/** a PNG of this size in one colour: each picture of a cell is known by its bytes */
export function png(width, height, grey = 0xee) {
  const line = Buffer.alloc(1 + width * 3, grey);
  line[0] = 0;
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = table[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.concat(Array(height).fill(line)))), chunk('IEND', Buffer.alloc(0))]);
}

const heard = new WeakSet();
/** what a person does in a box with files, and what can be seen of it */
export function hands(k) {
  const { w } = k;
  // (with one listener there all the time no chooser of the system ever opens)
  if (!heard.has(w)) { heard.add(w); w.on('filechooser', () => undefined); }
  const drops = join(k.home, 'my-files');
  mkdirSync(drops, { recursive: true });
  const h = {
    /** a file of the person's, outside the project */
    made: (name, data) => { const p = join(drops, name); writeFileSync(p, data); return p; },
    box: { area: w.locator('.composer'), input: w.locator('.composer textarea') },
    /** the chips of a box once none is being read */
    chips: async (area, n, ms = 30_000) => {
      let c;
      for (const end = Date.now() + ms; ;) {
        c = await area.locator('.attached .fchip').evaluateAll((els) => els.map((e) => ({ id: e.dataset.file, busy: e.getAttribute('aria-busy') === 'true', bad: e.classList.contains('bad'), pic: e.classList.contains('pic'), name: e.querySelector('img')?.alt ?? e.querySelector('b')?.textContent, small: e.querySelector('small')?.textContent })));
        if (c.length === n && c.every((x) => !x.busy)) return c;
        if (Date.now() > end) throw new Error(`not ${n} files in the box: ${JSON.stringify(c)}`);
        await new Promise((r) => setTimeout(r, 60));
      }
    },
    /** + › File, and these files chosen; `skills`: the box has skills, so + is a menu */
    choose: async (area, paths, skills = true) => {
      const chooser = w.waitForEvent('filechooser');
      if (skills) {
        await area.getByRole('button', { name: 'Add', exact: true }).click();
        await w.getByRole('menu', { name: 'Add' }).getByRole('menuitem', { name: /^File/ }).click();
      } else await area.getByRole('button', { name: 'Add a file' }).click();
      await (await chooser).setFiles([].concat(paths));
    },
    /** a picture (and a text) put on the clipboard by another program */
    copy: (o) => k.app.evaluate(async ({ clipboard, ClipboardItem }, { text, picture }) => clipboard.write([new ClipboardItem({ ...(picture ? { 'image/png': new Blob([Buffer.from(picture, 'base64')], { type: 'image/png' }) } : {}), ...(text ? { 'text/plain': text } : {}) })]), { ...o, picture: o.picture && Buffer.from(o.picture).toString('base64') }),
    /** files of the file manager let go over an element */
    dropOn: async (el, ...paths) => {
      const b = await el.boundingBox();
      const at = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
      const cdp = await w.context().newCDPSession(w);
      for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.send('Input.dispatchDragEvent', { type, ...at, data: { items: [], files: paths, dragOperationsMask: 1 } });
      await cdp.detach();
    },
    /** the empty box of a new session in the project */
    fresh: async () => {
      await k.go('#/ask');
      await w.getByLabel('Question', { exact: true }).waitFor();
      await k.go(`#/new/${encodeURIComponent(k.project)}`);
      await w.waitForFunction((p) => document.querySelector('select[aria-label="Project"]')?.value === p, k.project);
      await h.box.input.waitFor();
    },
    /** Send in a new session: ends with the session's id */
    begin: async (text) => {
      if (text !== undefined) await h.box.input.fill(text);
      await h.box.area.getByLabel('Send').click();
      await w.waitForFunction(() => location.hash.startsWith('#/s/'));
      return decodeURIComponent(await k.sid());
    },
    /** the requests of the agents with these words in the person's message */
    asked: (re, from = 0) => k.asked.slice(from).filter((a) => re.test(a.user)),
    first: (re, ms = 150_000) => k.until(() => k.asked.find((a) => re.test(a.user)), `a request with ${re}`, ms),
    bubble: (n) => w.locator('.turn .bubble').nth(n),
    sentFiles: (at) => at.locator('.files.sent .fchip').evaluateAll((els) => els.map((e) => e.querySelector('img')?.alt ?? e.querySelector('b')?.textContent)),
    /** what the log of a session's turns says */
    log: async (id) => JSON.stringify((await k.session(id)).turns.map((t) => t.log)),
    /** the folders of attached files that are on the disk */
    kept: () => { const d = join(k.home, 'attachments'); return existsSync(d) ? readdirSync(d) : []; },
    /** the files under Kurultay's folder that have these bytes in them (the attachments aside): the agents' own records, too */
    having: (needle) => readdirSync(k.home, { recursive: true, encoding: 'utf8' }).filter((f) => {
      if (/^(attachments|my-files|browser-data)([\\/]|$)|-shm$|service\.lock$/.test(f)) return false;
      try { const p = join(k.home, f); return statSync(p).isFile() && readFileSync(p).includes(needle); } catch { return false; }
    }),
    clean: () => git(k.project, 'status', '--porcelain'),
    /** the model's list, one of it picked */
    model: async (area, name) => {
      await area.getByRole('button', { name: 'Model' }).click();
      const dlg = w.getByRole('dialog', { name: 'Choose the model' });
      await dlg.locator(`.pickrow[data-model="${name}"]`).click();
      await dlg.waitFor({ state: 'detached' });
    },
    reset: () => { git(k.project, 'checkout', '-q', '-f', 'main'); git(k.project, 'clean', '-qfd'); },
    /** pictures of a request that are not there twice: their bytes */
    pics: (a) => a.images.map((u) => u.slice(u.indexOf(',') + 1)),
  };
  return h;
}

/** the windows whose agent was started once */
const started = new WeakSet();
/** the cells of this agent and server; each starts on a clean folder, and its end says which agents did it */
export const only = (all, { agent, host }) => all.filter((c) => (c.hosts ?? ['gitlab']).includes(host ?? 'gitlab')).filter((c) => !c.agents || c.agents.includes(agent)).map((c) => ({
  ...c,
  run: async (k, check) => {
    // (the window of a cell before is gone – a computer out of memory ends programs: it is opened again)
    if (!(await k.w.evaluate(() => 1).then(() => true, () => false))) { await k.app.close().catch(() => undefined); await k.open(); }
    // (a cell before this one that failed may have left a turn or a question open)
    for (const p of await k.call('projects.list').catch(() => [])) for (const x of p.sessions ?? []) if (/running|waiting/.test(x.status)) { await k.call('sessions.stop', { id: x.id }).catch(() => undefined); await k.ended(x.id, 20_000).catch(() => undefined); }
    if (await k.w.locator('.modal-back').count()) await k.w.keyboard.press('Escape');
    // (a home of its own: its agent is unpacked and started for the first time – on a busy machine that alone takes minutes)
    if (!started.has(k)) { started.add(k); await k.call('agents.check', { id: agent }).catch(() => undefined); }
    hands(k).reset();
    // (what the bridge tells goes to the window of this cell, not to the first one of the run)
    globalThis.__bridge = { missing: { push: (m) => k.trace.push({ missing: m }) }, log: { push: (m) => k.trace.push(m) } };
    const from = k.trace.length;
    k.script = () => undefined;
    k.other = () => undefined;
    await c.run(k, check);
    if (c.by !== false) await check(`${(c.by?.(k) ?? [k.name]).join(' and ')} did it`, () => {
      const did = [...new Set(k.trace.slice(from).map((t) => t.agent).filter(Boolean))].map((a) => NAMES[a]).sort();
      return eq(did, (c.by?.(k) ?? [k.name]).sort());
    });
  },
}));

export const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b) || JSON.stringify(a);

export function cells({ agent, host }) {
  const all = [
    // ------------------------------------------------------------------------------------------------ the box itself
    {
      name: 'box: nothing written is not sent; Enter, Shift+Enter, Send; the first line is the title',
      features: ['box-send-button-enter', 'box-send-empty', 'box-placeholders-hints', 'log-stages-flow'],
      run: async (k, check) => {
        const b = hands(k);
        const { w } = k;
        k.script = ({ user, step }) => (/SEPET-1/.test(user) ? [write('src/sepet.js', "export const sepet = 'ğüşıöç İ';\n"), run('node test.js')][step] ?? say('Sepet **hazır**: ğüşıöç.') : undefined);
        await b.fresh();
        const n = k.asked.length;
        await b.box.input.press('Enter');
        await b.box.input.fill('  \n ');
        await b.box.area.getByLabel('Send').click();
        await moment(400);
        await check('nothing written: nothing sent, no session, the focus in the box', async () => eq([(await k.hash()).slice(0, 5), k.asked.length - n, await b.box.input.evaluate((e) => e === document.activeElement)], ['#/new', 0, true]));
        await b.box.input.fill('');
        await b.box.input.pressSequentially('SEPET-1 yaz: ğüşıöç İçin');
        await b.box.input.press('Shift+Enter');
        await b.box.input.pressSequentially('ikinci satır');
        await check('Shift+Enter is a new line', async () => eq(await b.box.input.inputValue(), 'SEPET-1 yaz: ğüşıöç İçin\nikinci satır'));
        await b.box.input.press('Enter');
        await w.waitForFunction(() => location.hash.startsWith('#/s/'));
        const id = decodeURIComponent(await k.sid());
        await check('the box is empty and the message stands as a bubble', async () => { await b.bubble(0).waitFor(); return eq([await b.box.input.inputValue(), (await b.bubble(0).innerText()).replace(/\s*\n\s*/g, '|')], ['', 'SEPET-1 yaz: ğüşıöç İçin|ikinci satır']); });
        await k.answer('Allow');
        const s = await k.ended(id);
        await check('the turn ended well', () => s.turns[0].result?.status === 'done' || JSON.stringify(s.turns[0].result));
        await check('the title is the first line', async () => eq((await w.locator('.sessionhead h1').innerText()).trim(), 'SEPET-1 yaz: ğüşıöç İçin'));
        await check('the session is in the list with it', async () => (await w.locator('.side .sess', { hasText: 'SEPET-1 yaz' }).count()) === 1 || (await w.locator('.side').innerText()).slice(0, 400));
        await check('the agent got the words as they were written', () => b.asked(/SEPET-1/)[0].user.endsWith('SEPET-1 yaz: ğüşıöç İçin\nikinci satır') || b.asked(/SEPET-1/)[0].user.slice(-300));
        await check('the file has the letters', () => eq(k.fileOf('src/sepet.js'), "export const sepet = 'ğüşıöç İ';\n"));
        await check('the answer is formatted text', async () => (await w.locator('.turn .answer strong, .turn .answer b', { hasText: 'hazır' }).count()) === 1 || (await w.locator('.turn').innerText()));
        // the steps: folded after the end; every one has a name, none still runs
        const flow = w.locator('.turn').first().locator('.fstage[data-stage="agent"]');
        if ((await flow.locator('.sth').getAttribute('aria-expanded')) !== 'true') await flow.locator('.sth').click();
        if (await flow.locator('.fmore').count()) await flow.locator('.fmore').click();
        const steps = await flow.locator('.fstep').evaluateAll((l) => l.map((e) => [e.innerText.replace(/\s+/g, ' ').trim(), e.querySelector('.mk, .fmk')?.textContent ?? '']));
        await check('a step of the edit with its file, one of the command', () => (steps.some(([t]) => /^.{0,3}(Editing|Writing|Creating).*src\/sepet\.js/.test(t)) && steps.some(([t]) => /Running.*node test\.js/.test(t))) || JSON.stringify(steps));
        await check('no step still runs', async () => (await flow.locator('[data-st="running"], .smark.running, .mk.running').count()) === 0);
        // a very long text, pasted
        const long = Array.from({ length: 900 }, (_, i) => `${i + 1}. satır: uzun bir kayıt, ölçüm ${i * 7} ğüşıöç`).join('\n');
        await b.copy({ text: `UZUN-1\n${long}` });
        await b.box.input.focus();
        await w.keyboard.press('Control+V');
        await check('the long text is pasted whole', async () => (await b.box.input.inputValue()) === `UZUN-1\n${long}` || (await b.box.input.inputValue()).length);
        await b.box.area.getByLabel('Send').click();
        const a = await b.first(/UZUN-1/);
        await check('the agent has all of it, in the same session', () => (a.user.includes(long) && a.all.includes('SEPET-1')) || a.user.length);
        await k.ended(id);
      },
    },
    {
      name: 'box: Ctrl+Enter chosen – the hint at once, Enter is a new line, Alt+Enter nothing; the answer box answers on Enter',
      features: ['box-send-key-setting', 'ask-send-key', 'box-placeholders-hints'],
      run: async (k, check) => {
        const b = hands(k);
        const { w } = k;
        k.script = ({ user, step }) => (/TUS-1/.test(user) ? [askPerson('Hangi renk?', ['Mavi', 'Kırmızı'])][step] ?? say('Tamam, seçildi.') : undefined);
        try {
          await k.go('#/settings/editor');
          await w.getByRole('radiogroup', { name: 'Send with' }).getByRole('radio', { name: 'Ctrl+Enter' }).click();
          await moment(300);
          await b.fresh();
          await check('the box says it', async () => /Ctrl\+Enter sends/.test(await b.box.input.getAttribute('placeholder')) || (await b.box.input.getAttribute('placeholder')));
          const n = k.asked.length;
          await b.box.input.fill('TUS-1');
          await b.box.input.press('Enter');
          await b.box.input.press('Alt+Enter');
          await b.box.input.pressSequentially('ikinci');
          await moment(300);
          await check('Enter and Alt+Enter send nothing', async () => k.asked.length === n && (await k.hash()).startsWith('#/new'));
          await check('Enter is a new line', async () => /^TUS-1\n+ikinci$/.test(await b.box.input.inputValue()) || JSON.stringify(await b.box.input.inputValue()));
          await b.box.input.press('Control+Enter');
          await w.waitForFunction(() => location.hash.startsWith('#/s/'));
          const id = decodeURIComponent(await k.sid());
          const answer = w.getByLabel('Your answer');
          await answer.waitFor({ timeout: 150_000 });
          await answer.fill('Yeşil olsun');
          await answer.press('Enter');
          await k.ended(id);
          await check('the answer box answers on Enter', () => k.asked.at(-1).all.includes('Yeşil olsun') || k.asked.at(-1).last);
          await k.go('#/ask');
          const q = w.getByLabel('Question', { exact: true });
          await q.waitFor();
          await check('Ask says it too', async () => /^Ctrl\+Enter sends/.test(await w.locator('.composer .hint').innerText()) || (await w.locator('.composer .hint').innerText()));
          await q.fill('bir soru');
          await q.press('Enter');
          await moment(300);
          await check('… and Enter asks nothing', async () => (await k.hash()) === '#/ask');
        } finally {
          await k.call('settings.save', { ui: { sendKey: 'enter' } });
          await k.go('#/settings/editor');
          await w.getByRole('radiogroup', { name: 'Send with' }).getByRole('radio', { name: 'Enter (default)' }).click();
          await moment(300);
        }
      },
    },
    {
      name: 'box: typed and not sent, another screen and back – the words are still there',
      features: ['box-draft-not-kept'],
      run: async (k, check) => {
        const b = hands(k);
        k.script = ({ user }) => (/TASLAK/.test(user) ? say('Tamam.') : undefined);
        await b.fresh();
        const id = await b.begin('TASLAK-A');
        await k.ended(id);
        await b.fresh();
        const other = await b.begin('TASLAK-B');
        await k.ended(other);
        await k.go(`#/s/${encodeURIComponent(id)}`);
        await k.w.locator('.turn .bubble', { hasText: 'TASLAK-A' }).waitFor();
        await b.box.input.pressSequentially('uzun uzun yazılmış ama gönderilmemiş bir görev');
        await k.go(`#/s/${encodeURIComponent(other)}`);
        await k.w.locator('.turn .bubble', { hasText: 'TASLAK-B' }).waitFor();
        await check('nothing of it in another session\'s box', async () => eq(await b.box.input.inputValue(), ''));
        await k.go(`#/s/${encodeURIComponent(id)}`);
        await k.w.locator('.turn .bubble', { hasText: 'TASLAK-A' }).waitFor();
        await moment(500);
        await check('words typed in a session are there when one comes back', async () => eq(await b.box.input.inputValue(), 'uzun uzun yazılmış ama gönderilmemiş bir görev'));
      },
    },

    // ------------------------------------------------------------------------------------------------ pictures
    {
      name: 'pictures: PNG, JPEG, WebP, GIF, AVIF, BMP and SVG in one message – the model gets each, and keeps them while the agent works',
      features: ['box-picture-kinds', 'box-svg', 'box-sent-files-shown'],
      run: async (k, check) => {
        const b = hands(k);
        k.script = ({ user, step }) => (/RESIM-1/.test(user) ? [read('README.md')][step] ?? say('Yedi resim gördüm.') : undefined);
        await b.fresh();
        const names = ['picture.png', 'photo.jpg', 'photo.webp', 'moving.gif', 'picture.avif', 'old.bmp'];
        await b.choose(b.box.area, [...names.map(fx), b.made('çizim logo.svg', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><rect width="20" height="20" fill="#c00"/></svg>')]);
        const c = await b.chips(b.box.area, 7);
        await check('each is a small picture', () => c.every((x) => x.pic && !x.bad) || JSON.stringify(c));
        const id = await b.begin('RESIM-1 bunlarda ne var?');
        const s = await k.ended(id);
        const a = b.asked(/RESIM-1/);
        await check('the model got seven pictures with the message', () => a[0].images.length === 7 || `${a[0].images.length} on ${a[0].model}`);
        const sizes = await k.w.evaluate((urls) => Promise.all(urls.map(async (u) => { const i = new Image(); i.src = u; try { await i.decode(); } catch { return `broken ${u.slice(0, 40)}`; } return `${/^data:image\/(\w+)/.exec(u)?.[1]} ${i.naturalWidth}x${i.naturalHeight}`; })), a[0].images);
        await check('every one opens, as PNG, JPEG, GIF or WebP', () => sizes.every((x) => /^(png|jpeg|gif|webp) \d{2,4}x\d{2,4}$/.test(x)) || sizes.join(', '));
        await check('… and has them after its own step', () => a.length > 1 && a.at(-1).images.length === 7 || a.map((x) => x.images.length).join(', '));
        await check('nothing says that one was not got', async () => (await k.w.locator('.fwarn.unseen').count()) === 0 && s.turns[0].result?.status === 'answered' || JSON.stringify(s.turns[0].result));
        await check('the message shows its files', async () => eq(await b.sentFiles(b.bubble(0)), [...names, 'çizim logo.svg']));
        await check('nothing of them in the project', () => b.clean() === '' || b.clean());
      },
    },
    {
      name: 'pictures: the agent opens an attached picture itself – nobody is asked, and it sees it',
      features: ['box-picture-kinds', 'box-long-document'],
      run: async (k, check) => {
        const b = hands(k);
        const bytes = png(300, 200, 0x41);
        k.script = ({ user, step }) => (/RESIM-2/.test(user) ? [read(/path="([^"]+)"/.exec(user)[1])][step] ?? say('Dosyayı açtım: gri bir resim.') : undefined);
        await b.fresh();
        await b.choose(b.box.area, b.made('ekran görüntüsü 1.png', bytes));
        await b.chips(b.box.area, 1);
        const id = await b.begin('RESIM-2 dosyayı kendin aç');
        const s = await k.until(async () => { const x = await k.session(id); return !x.running || x.ask ? x : undefined; }, 'the end or a question');
        await check('nobody is asked', () => !s.ask || JSON.stringify(s.ask));
        if (s.ask) await k.call('sessions.stop', { id });
        const a = b.asked(/RESIM-2/);
        await check('with the message and from the file', () => (a[0].images.length === 1 && a.at(-1).images.length === 2) || JSON.stringify(k.asked.at(-1).messages.slice(-3).map((m) => [m.role, JSON.stringify(m.content).slice(-300)])));
        await check('the turn ended with an answer', () => /gri bir resim/.test(s.turns[0].answer ?? '') || JSON.stringify(s.turns[0].result));
      },
    },
    {
      name: 'pictures: a blind model picked by hand – said before, said under the message, the turn goes on; then Auto sees it',
      features: ['box-blind-warning', 'box-unseen-under-message', 'box-model-picker', 'box-auto-model'],
      run: async (k, check) => {
        const b = hands(k);
        const { w } = k;
        // (an agent told of a picture it does not have opens the file: it gets no picture of it, and goes on)
        k.script = ({ user, step }) => (/KOR-1/.test(user) ? [read(/path="([^"]+)"/.exec(user)[1])][step] ?? say('Resmi göremiyorum.') : /KOR-2/.test(user) ? say('Şimdi görüyorum.') : undefined);
        await b.fresh();
        await b.choose(b.box.area, b.made('hata.png', png(320, 200, 0x55)));
        await b.chips(b.box.area, 1);
        const warn = b.box.area.locator('.fwarn').first();
        await check('with Auto nothing is said', async () => eq(await warn.textContent(), ''));
        await b.model(b.box.area, 'beta');
        await check('picked by hand: said before it is sent', async () => /^beta does not see pictures: it is told that there is one\. Pick another model, or Auto\./.test(await warn.textContent()) || (await warn.textContent()));
        const id = await b.begin('KOR-1 ekranda ne yazıyor?');
        const s = await k.until(async () => { const x = await k.session(id); return !x.running || x.ask ? x : undefined; }, 'the end or a question');
        await check('the turn ends with the answer, nobody asked', () => (!s.ask && /göremiyorum/.test(s.turns[0].answer ?? '')) || JSON.stringify([s.ask, s.turns[0].result, s.turns[0].answer]));
        if (s.ask) { await k.call('sessions.stop', { id }); await k.ended(id); }
        const a = b.asked(/KOR-1/);
        await check('beta did it and got no picture', () => a.every((x) => x.model === 'beta' && !x.images.length) || a.map((x) => `${x.model} ${x.images.length}`).join(', '));
        await check('it is told that there is one', () => /<file name="hata\.png" kind="picture"/.test(a[0].user) || a[0].user.slice(-500));
        await check('said under the message', async () => /^beta did not get the picture: it does not see pictures/.test(await w.locator('.turn .fwarn.unseen').first().textContent({ timeout: 5000 })) || (await w.locator('.turn .fwarn.unseen').first().textContent()));
        await check('the line of the turn names the model', async () => /beta/.test(await w.locator('.turn .meta .mode').first().textContent()));
        await b.model(b.box.area, 'auto');
        await check('a toast says from when', async () => { await k.toast(/From the next task on: Auto/); return true; });
        await b.choose(b.box.area, b.made('hata2.png', png(330, 200, 0x66)));
        await b.chips(b.box.area, 1);
        await check('gone with Auto', async () => eq(await warn.textContent(), ''));
        await b.box.input.fill('KOR-2 peki bunda?');
        await b.box.area.getByLabel('Send').click();
        const two = await b.first(/KOR-2/);
        await check('Auto takes the one that sees, with the new picture', () => (two.model === 'alfa' && b.pics(two).includes(png(330, 200, 0x66).toString('base64'))) || `${two.model} ${two.images.length}`);
        await k.ended(id);
        await check('under the first message only', async () => (await w.locator('.turn .fwarn.unseen').count()) === 1 || (await w.locator('.turn .fwarn.unseen').count()));
      },
    },
    {
      name: 'pictures: the server refuses one in the middle of the talk – the turn goes on, it is said why; able again, the next is seen',
      features: ['box-unseen-under-message'],
      own: { models: [{ id: 'alfa', images: true }] },
      run: async (k, check) => {
        const b = hands(k);
        const { w } = k;
        k.script = ({ user }) => (/RED-1/.test(user) ? say('Resim gelmedi ama devam ediyorum.') : /RED-/.test(user) ? say('Gördüm.') : undefined);
        k.models[0].images = 'mmproj';
        await b.fresh();
        await b.choose(b.box.area, b.made('kapali.png', png(310, 200, 0x31)));
        await b.chips(b.box.area, 1);
        const id = await b.begin('RED-1 bak');
        const s = await k.ended(id);
        await check('the turn does not fail', () => /devam ediyorum/.test(s.turns[0].answer ?? '') || JSON.stringify(s.turns[0].result));
        await check('under the message: why', async () => /^alfa did not get the picture: it does not see pictures \(its server refused one: .*mmproj/.test(await w.locator('.turn .fwarn.unseen').textContent({ timeout: 5000 })) || (await w.locator('.turn .fwarn.unseen').textContent()));
        k.models[0].images = true;
        await b.choose(b.box.area, b.made('acik.png', png(312, 200, 0x32)));
        await b.chips(b.box.area, 1);
        await b.box.input.fill('RED-2 şimdi bak');
        await b.box.area.getByLabel('Send').click();
        const a = await b.first(/RED-2/);
        await k.ended(id);
        await check('the server sees again: the next one arrives, with no test', () => b.pics(a).includes(png(312, 200, 0x32).toString('base64')) || a.images.length);
        await check('no second line', async () => (await w.locator('.turn .fwarn.unseen').count()) === 1);
      },
    },
    {
      name: 'pictures: the app closed and opened again – the earlier picture is known, once',
      features: ['box-pictures-after-restart', 'box-sent-files-shown'],
      run: async (k, check) => {
        let b = hands(k);
        const one = png(301, 210, 0x21);
        k.script = ({ user }) => (/ONCE-/.test(user) ? say('Tamam, gördüm.') : undefined);
        await b.fresh();
        await b.choose(b.box.area, b.made('ilk.png', one));
        await b.chips(b.box.area, 1);
        const id = await b.begin('ONCE-1 bunu aklında tut');
        await k.ended(id);
        await k.again();
        b = hands(k);
        await k.go(`#/s/${encodeURIComponent(id)}`);
        await b.bubble(0).waitFor();
        await check('the sent picture stands in the conversation', async () => { await k.until(async () => (await b.sentFiles(b.bubble(0))).length === 1, 'its chip', 10_000); return eq(await b.sentFiles(b.bubble(0)), ['ilk.png']); });
        await b.box.input.fill('ONCE-2 o resimde ne vardı?');
        await b.box.area.getByLabel('Send').click();
        const a = await b.first(/ONCE-2/);
        await k.ended(id);
        const times = b.pics(a).filter((x) => x === one.toString('base64')).length;
        await check('the picture is there, once', () => times === 1 || `${times} of ${a.images.length}`);
        await check('the words before too', () => a.all.includes('ONCE-1') || a.all.slice(-600));
        const log = await b.log(id);
        // Qwen Code's own record keeps no pictures: Kurultay gives the last ones again, and says so; the other two keep them
        await check(k.agent === 'qwen' ? 'the log says that it was given again' : 'nothing is given again', () => /pictures of earlier messages are given to the agent again/.test(log) === (k.agent === 'qwen') || log.slice(-500));
      },
    },
    {
      name: 'pictures: seven of them, then the app again – an agent that lost them gets the last five',
      features: ['box-pictures-after-restart'],
      run: async (k, check) => {
        let b = hands(k);
        k.script = ({ user }) => (/YEDI-/.test(user) ? say('Tamam.') : undefined);
        const list = Array.from({ length: 7 }, (_, i) => png(320 + i, 200, 0x20 + i));
        await b.fresh();
        await b.choose(b.box.area, list.slice(0, 4).map((x, i) => b.made(`resim-${i + 1}.png`, x)));
        await b.chips(b.box.area, 4);
        const id = await b.begin('YEDI-1');
        await k.ended(id);
        await b.choose(b.box.area, list.slice(4).map((x, i) => b.made(`resim-${i + 5}.png`, x)));
        await b.chips(b.box.area, 3);
        await b.box.input.fill('YEDI-2');
        await b.box.area.getByLabel('Send').click();
        await k.ended(id);
        await k.again();
        b = hands(k);
        await k.go(`#/s/${encodeURIComponent(id)}`);
        await b.bubble(0).waitFor();
        await b.box.input.fill('YEDI-3 hepsini say');
        await b.box.area.getByLabel('Send').click();
        const a = await b.first(/YEDI-3/);
        await k.ended(id);
        const got = list.map((x, i) => (b.pics(a).includes(x.toString('base64')) ? i + 1 : 0)).filter(Boolean);
        await check(k.agent === 'qwen' ? 'the last five' : 'all seven', () => eq(got, k.agent === 'qwen' ? [3, 4, 5, 6, 7] : [1, 2, 3, 4, 5, 6, 7]));
        await check('none twice', () => new Set(b.pics(a)).size === a.images.length || `${a.images.length} pictures, ${new Set(b.pics(a)).size} different`);
      },
    },
  ];
  return only([...all, ...documents(), ...talk(agent), ...choices(agent), ...works()], { agent, host });
}

// ---------------------------------------------------------------------------------------------------- documents
const PDF_LINE = /<file name="three-pages\.pdf" kind="PDF, 3 pages"/;
function documents() {
  return [
    {
      name: 'documents: PDF, Word, Excel, PowerPoint, OpenDocument, old Word and Excel, a Windows-1254 text – their words are with the message',
      features: ['box-pdf', 'box-word', 'box-excel', 'box-powerpoint-opendocument', 'box-old-office', 'box-text-files', 'box-chips'],
      run: async (k, check) => {
        const b = hands(k);
        k.script = ({ user }) => (/BELGE-1/.test(user) ? say('Belgeleri okudum.') : undefined);
        await b.fresh();
        // (Windows-1254, as older Turkish programs write: ı 0xFD, ş 0xFE, ğ 0xF0, İ 0xDD; the others as in Latin-1)
        const tr = b.made('ölçüm notu.txt', Buffer.from('Dış ölçüm değeri İzmir 42\n'.replace(/ı/g, '\xfd').replace(/ş/g, '\xfe').replace(/ğ/g, '\xf0').replace(/İ/g, '\xdd'), 'latin1'));
        await b.choose(b.box.area, [...['three-pages.pdf', 'word.docx', 'excel.xlsx', 'slides.pptx', 'sheet.ods', 'old.doc', 'old.xls'].map(fx), tr]);
        const c = await b.chips(b.box.area, 8);
        await check('every chip says what it is', () => eq(c.map((x) => [x.small, x.bad]).map(String), c.map((x) => [x.small, false]).map(String)) === true && /PDF, 3 pages/.test(c[0].small) && /Excel workbook/.test(c[2].small) && /slide/.test(c[3].small) || JSON.stringify(c));
        const id = await b.begin('BELGE-1 toplam ne kadar?');
        const s = await k.ended(id);
        const u = b.asked(/BELGE-1/)[0].user;
        await check('the message names each with its kind', () => (PDF_LINE.test(u) && ['word.docx', 'excel.xlsx', 'slides.pptx', 'sheet.ods', 'old.doc', 'old.xls', 'ölçüm notu.txt'].every((n) => u.includes(`<file name="${n}"`))) || (u.match(/<file name="[^"]*" kind="[^"]*"/g) ?? []).join(' '));
        await check('the words of each stand in it', () => {
          const of = (n) => u.slice(u.indexOf(`<file name="${n}"`)).split('</file>')[0];
          const want = { 'word.docx': /Ödeme Servisi Şartnamesi/, 'excel.xlsx': /Toplam/, 'old.doc': /Ödeme Servisi Şartnamesi/, 'old.xls': /Toplam/, 'ölçüm notu.txt': /Dış ölçüm değeri İzmir 42/ };
          return Object.entries(want).filter(([n, re]) => !re.test(of(n))).map(([n]) => `${n}: ${of(n).slice(0, 200)}`).join(' | ') || true;
        });
        await check('the turn is answered', () => s.turns[0].result?.status === 'answered' || JSON.stringify(s.turns[0].result));
        // what the model read, for the person
        await b.bubble(0).getByRole('button', { name: 'Show excel.xlsx' }).click();
        const view = k.w.getByRole('dialog', { name: 'excel.xlsx' });
        await check('a click under the message shows the text the model reads', async () => { await view.locator('pre', { hasText: 'Toplam' }).waitFor({ timeout: 5000 }); return true; });
        await k.w.keyboard.press('Escape');
      },
    },
    {
      name: 'documents: a long one – the agent reads its end itself, with its tool and with a command, nobody asked; the original is gone meanwhile',
      features: ['box-long-document', 'box-text-files'],
      run: async (k, check) => {
        const b = hands(k);
        const lines = Array.from({ length: 1800 }, (_, i) => `${i + 1}. satır: şartname metni, ölçüm değeri ${i * 3}`);
        const file = b.made('uzun şartname (son hâli).txt', `${lines.join('\n')}\nGİZLİ-SON = 4821\n`);
        k.script = ({ user, step, last }) => {
          if (!/UZUN-DOK/.test(user)) return undefined;
          const path = / text="([^"]+)"/.exec(user)?.[1];
          if (!path) return say('uzun değil');
          return [read(path), run(`tail -n 1 "${path}"`)][step] ?? say(`Sonunda ${/GİZLİ-SON = (\d+)/.exec(last)?.[1] ?? 'yok'} yazıyor.`);
        };
        await b.fresh();
        await b.choose(b.box.area, file);
        await b.chips(b.box.area, 1);
        const id = await b.begin('UZUN-DOK sonunda ne yazıyor?');
        rmSync(file);
        const s = await k.until(async () => { const x = await k.session(id); return !x.running || x.ask ? x : undefined; }, 'the end or a question', 180_000);
        await check('nobody is asked', () => !s.ask || JSON.stringify(s.ask.questions.map((q) => q.question)));
        if (s.ask) { await k.call('sessions.stop', { id }); await k.ended(id); }
        const a = b.asked(/UZUN-DOK/);
        await check('the message has its beginning and says where the rest is', () => (/It is too long to stand here: [\d,]+ characters, 1,80\d lines/.test(a[0].user) && !a[0].user.includes('GİZLİ-SON')) || a[0].user.slice(-700));
        await check('its tool gave the end', () => a[1]?.last.includes('GİZLİ-SON = 4821') || a[1]?.last.slice(-300));
        await check('the command gave it too, and so the answer', () => /Sonunda 4821 yazıyor/.test(s.turns[0].answer ?? '') || `${s.turns[0].answer} ${a.at(-1).last.slice(0, 300)}`);
      },
    },
    {
      name: 'documents: several long ones and a small window – less stands in the message, the rest is named',
      features: ['box-long-document'],
      own: { models: [{ id: 'alfa', images: true, ctx: 32_768 }] },
      run: async (k, check) => {
        const b = hands(k);
        k.script = ({ user }) => (/COK-DOK/.test(user) ? say('Üçü de var.') : undefined);
        const text = (n) => `${n} BAŞI\n${Array.from({ length: 220 }, (_, i) => `${n} satır ${i} içerik içerik`).join('\n')}\n${n} SONU\n`;
        await b.fresh();
        await b.choose(b.box.area, ['BIR', 'IKI', 'UC', 'DORT', 'BES'].map((n) => b.made(`${n}.log`, text(n).repeat(n === 'BES' ? 6 : 1))));
        await b.chips(b.box.area, 5);
        const id = await b.begin('COK-DOK karşılaştır');
        const s = await k.ended(id);
        const u = b.asked(/COK-DOK/)[0].user;
        const whole = ['BIR', 'IKI', 'UC', 'DORT', 'BES'].filter((n) => u.includes(`${n} SONU`));
        await check('each begins in it', () => ['BIR', 'IKI', 'UC', 'DORT', 'BES'].every((n) => u.includes(`${n} BAŞI`)) || u.length);
        await check('not all of them stand there whole', () => (whole.length >= 1 && whole.length < 5) || `${whole.join(', ')} of ${u.length} characters`);
        await check('… and each other one names its text file, which is there', () => [...u.matchAll(/<file name="(\w+)\.log"[^>]* text="([^"]+)"/g)].filter(([, , p]) => !existsSync(p)).map(([, n]) => n).join() === '' && (u.match(/ text="/g) ?? []).length === 5 - whole.length || `${(u.match(/ text="/g) ?? []).length} named`);
        await check('the turn is answered', () => s.turns[0].result?.status === 'answered' || JSON.stringify(s.turns[0].result));
      },
    },
    {
      name: 'documents: only files, no word – the title is their names, the agent is told so; in a session and as an answer too',
      features: ['box-files-without-words', 'box-answers-question'],
      run: async (k, check) => {
        const b = hands(k);
        const { w } = k;
        k.script = ({ user, step }) => (/sent this without a word/.test(user) ? say('Bununla ne yapayım?') : /SOZSUZ-SOR/.test(user) ? [askPerson('Örnek dosya?', ['Yok', 'Sonra'])][step] ?? say('Dosyayı aldım.') : undefined);
        await b.fresh();
        await b.choose(b.box.area, [b.made('plan.txt', 'PLAN-ICERIK'), b.made('ekran.png', png(222, 111, 0x70))]);
        await b.chips(b.box.area, 2);
        const id = await b.begin();
        await k.ended(id);
        const a = b.asked(/sent this without a word/)[0];
        await check('the agent is told that there was no word, and has both', () => (a.user.includes('PLAN-ICERIK') && a.images.length === 1) || a.user.slice(-400));
        await check('the title is their names', async () => /plan\.txt/.test(await w.locator('.sessionhead h1').innerText()) || (await w.locator('.sessionhead h1').innerText()));
        await check('no empty bubble, the line to the agent is not shown', async () => { const t = await b.bubble(0).innerText(); return (/plan\.txt/.test(t) && !/without a word/.test(t)) || t; });
        await check('the answer stands there', async () => (await w.locator('.turn .answer', { hasText: 'Bununla ne yapayım?' }).count()) === 1);
        // in a session
        const n = k.asked.length;
        await b.choose(b.box.area, b.made('ikinci.txt', 'IKINCI-ICERIK'));
        await b.chips(b.box.area, 1);
        await b.box.area.getByLabel('Send').click();
        await k.until(() => k.asked.slice(n).some((x) => x.user.includes('IKINCI-ICERIK')), 'the file in the session');
        await k.ended(id);
        // as the answer to a question: with a word of its own, and alone
        await b.box.input.fill('SOZSUZ-SOR');
        await b.box.area.getByLabel('Send').click();
        await w.getByLabel('Your answer').waitFor({ timeout: 150_000 });
        await b.choose(b.box.area, b.made('örnek.txt', 'CEVAP-ICERIK'));
        await b.chips(b.box.area, 1);
        await w.getByLabel('Your answer').fill('bu dosya');
        await w.getByLabel('Your answer').press('Enter');
        await k.ended(id);
        await check('the answer with a file: the agent has its text', () => (k.asked.at(-1).all.includes('CEVAP-ICERIK') && k.asked.at(-1).all.includes('bu dosya')) || k.asked.at(-1).last.slice(0, 600));
      },
    },
    {
      name: 'files: into the project when asked – the same bytes, shown as new, committed; not asked for, nothing of it',
      features: ['box-put-file-into-project', 'box-files-lifecycle'],
      hosts: ['gitlab', 'azure'],
      run: async (k, check) => {
        const b = hands(k);
        const u = ui(k);
        const { w } = k;
        const logo = png(128, 64, 0x12);
        k.script = ({ user, step }) => {
          const path = /path="([^"]+)"/.exec(user)?.[1];
          return /LOGO-1/.test(user) ? say('Güzel logo.') : /LOGO-2/.test(user) ? [run(`mkdir -p assets && cp "${path}" assets/logo.png`)][step] ?? say('Logo assets içinde.') : undefined;
        };
        await b.fresh();
        await b.choose(b.box.area, b.made('firma logosu.png', logo));
        await b.chips(b.box.area, 1);
        const id = await b.begin('LOGO-1 nasıl?');
        await k.ended(id);
        await check('not asked for: nothing of it in the project', () => b.clean() === '' || b.clean());
        await b.choose(b.box.area, b.made('firma logosu.png', logo));
        await b.chips(b.box.area, 1);
        await b.box.input.fill('LOGO-2 assets içine koy');
        await b.box.area.getByLabel('Send').click();
        const words = await k.answer('Allow');
        await check('the copying is asked with its command', () => /cp .*assets\/logo\.png/.test(words) || words);
        await k.ended(id);
        await check('the file is the original, byte for byte', () => (existsSync(join(k.project, 'assets/logo.png')) && readFileSync(join(k.project, 'assets/logo.png')).equals(logo)) || 'another file');
        await check('under the turn: one file changed', async () => /assets\/logo\.png/.test(await w.locator('aside.details').innerText()) || (await w.locator('aside.details').innerText()).slice(0, 400));
        await k.sideTab('Git');
        await u.stage();
        await u.commit(`logo-${k.agent}`);
        await check('committed as it is', () => eq(git(k.project, 'show', '--stat', '--format=', 'HEAD').split('|')[0].trim(), 'assets/logo.png'));
        const p = await u.press('git.request');
        await check('the merge request is made', () => !p.error || p.error);
        const mr = k.branches().includes(`logo-${k.agent}`);
        await check('the branch on the server has the file', () => mr && k.branchFiles(`logo-${k.agent}`).join() === 'assets/logo.png' || k.branches().join(', '));
        const said = k.world.gitlab.created.at(-1);
        if (k.host.kind === 'gitlab') await check('no mark of Kurultay in its text', () => !/\[\[file:/.test(`${said?.title} ${said?.description}`) || said.description);
        await k.sideTab('Session');
      },
    },
    {
      name: 'files: a session with a picture and a document deleted – nothing of them anywhere, the agent\'s own records neither',
      features: ['box-files-lifecycle'],
      own: true,
      run: async (k, check) => {
        const b = hands(k);
        const pic = png(333, 222, 0x77);
        const mark = pic.toString('base64').slice(120, 200);
        k.script = ({ user }) => (/SIL-1/.test(user) ? say('Gördüm.') : undefined);
        await b.fresh();
        await b.choose(b.box.area, [b.made('gizli.png', pic), b.made('gizli.txt', 'COK-GIZLI-BELGE-4471')]);
        await b.chips(b.box.area, 2);
        const id = await b.begin('SIL-1 bak');
        await k.ended(id);
        await check('kept while the session is there', () => b.kept().length === 2 || b.kept().length);
        await k.go(`#/new/${encodeURIComponent(k.project)}`);
        const row = k.w.locator('.side .sess', { hasText: 'SIL-1' });
        await row.hover();
        await row.getByRole('button', { name: /Delete/ }).click().catch(async () => k.w.locator('.side').getByRole('button', { name: /Delete .*SIL-1/ }).click());
        await k.w.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click();
        await k.until(async () => !(await k.call('projects.list')).projects?.some?.((p) => p.sessions?.some((x) => x.id === id)), 'the session gone', 10_000).catch(() => undefined);
        await check('the files are gone from the disk', async () => { await k.until(() => b.kept().length === 0, 'them gone', 15_000); return true; });
        // the agent forgets its conversation beside the app; a database gives its bytes back when it is closed
        await k.until(() => !b.having('COK-GIZLI-BELGE-4471').length && !b.having(mark).length, 'the agent\'s records', 40_000).catch(() => undefined);
        await k.app.close();
        await moment(1500);
        await check('the document\'s words are in no record', () => b.having('COK-GIZLI-BELGE-4471').join(', ') === '' || b.having('COK-GIZLI-BELGE-4471').join(', '));
        await check('the picture\'s bytes neither', () => b.having(mark).join(', ') === '' || b.having(mark).join(', '));
        await k.open();
      },
    },
  ];
}

// ---------------------------------------------------------------------------------------------------- while the agent works
function talk(agent) {
  return [
    {
      name: 'waiting: three messages while the agent works, one with a file, one with $skill – one next turn, in their order, once',
      features: ['box-waiting-message', 'box-skill-used-by-agent', 'box-placeholders-hints'],
      run: async (k, check) => {
        const b = hands(k);
        const { w } = k;
        skill(k, 'sade-yazim', { body: 'KURAL-BEKLEME: kısa yaz.' });
        const g = gate();
        k.script = ({ user }) => (/BEKLE-2/.test(user) ? say('İkisi de tamam.') : /BEKLE-1/.test(user) ? say('İlk bitti.', { after: g.p }) : undefined);
        await b.fresh();
        const id = await b.begin('BEKLE-1 başla');
        await b.first(/BEKLE-1/);
        await check('the hint says that it waits', async () => /What you write now waits/.test(await w.locator('.composer .hint').innerText()) || (await w.locator('.composer .hint').innerText()));
        await b.choose(b.box.area, b.made('bekleyen.txt', 'BEKLEYEN-ICERIK'));
        await b.chips(b.box.area, 1);
        for (const t of ['BEKLE-2 önce bu', 'BEKLE-3 sonra $sade-yazim ile bu', 'BEKLE-4 en son bu']) {
          await b.box.input.fill(t);
          await b.box.area.getByLabel('Send').click();
          await w.waitForFunction((x) => document.querySelector('[data-pending]')?.textContent.includes(x), t.slice(0, 7));
        }
        const wait = w.locator('[data-pending]');
        await check('they stand under the turn, "Waiting", the box is empty', async () => eq([await wait.locator('.bubble').count(), (await wait.locator('.pwait').innerText()).trim(), await b.box.input.inputValue()], [3, 'Waiting', '']));
        await check('the file is with the first', async () => eq(await b.sentFiles(wait.locator('.bubble').first()), ['bekleyen.txt']));
        await k.go('#/ask');
        await w.getByLabel('Question', { exact: true }).waitFor();
        g.open();
        await b.first(/BEKLE-2/);
        await k.ended(id);
        await k.go(`#/s/${encodeURIComponent(id)}`);
        await b.bubble(1).waitFor();
        const s = await k.session(id);
        await check('one next turn with all three, in order', () => (s.turns.length === 2 && /BEKLE-2[^]*BEKLE-3[^]*BEKLE-4/.test(s.turns[1].text)) || s.turns.map((t) => t.text).join(' | '));
        const a = b.asked(/BEKLE-2/);
        await check('the agent got them once, with the file and the skill', () => ((a[0].user.match(/BEKLE-3/g) ?? []).length === 1 && a[0].user.includes('BEKLEYEN-ICERIK') && a[0].user.includes('KURAL-BEKLEME')) || a[0].user.slice(-900));
        await check('nothing waits any more', async () => (await w.locator('[data-pending]').count()) === 0);
        const log = await b.log(id);
        await check('the log says why a turn begins, and the skill', () => (/skill for this message: sade-yazim \(named\)/.test(log) && /you wrote while this turn ended|next turn/i.test(log)) || log.slice(-900));
      },
    },
    {
      name: 'stop: a command runs, two messages wait with a file, more is typed – all back in the box; kept over a screen and a restart; sent edited, once',
      features: ['box-stop-text-back', 'box-returned-text-kept', 'box-returned-text-sent-again', 'box-waiting-message'],
      run: async (k, check) => {
        let b = hands(k);
        k.script = ({ user, step }) => (/DUR-2/.test(user) ? say('Tamam, yenisi.') : /DUR-1/.test(user) ? [run(LONG_RUN)][step] ?? say('bitti') : undefined);
        await b.fresh();
        const id = await b.begin('DUR-1 uzun komut');
        await k.answer('Allow');
        await b.choose(b.box.area, b.made('ek.txt', 'EK-ICERIK'));
        await b.chips(b.box.area, 1);
        await b.box.input.fill('DUR-2 bunu da yap');
        await b.box.area.getByLabel('Send').click();
        await b.box.input.fill('DUR-3 ve bunu');
        await b.box.area.getByLabel('Send').click();
        await k.w.waitForFunction(() => document.querySelectorAll('[data-pending] .bubble').length === 2);
        await b.box.input.pressSequentially('yarım kalan');
        await k.w.getByRole('button', { name: 'Stop', exact: true }).first().click();
        const s = await k.ended(id, 30_000);
        await check('the turn is stopped', () => s.turns[0].result?.status === 'stopped' || JSON.stringify(s.turns[0].result));
        const WANT = 'DUR-2 bunu da yap\n\nDUR-3 ve bunu\n\nyarım kalan';
        await check('what waited is in the box, what was typed behind it', async () => { await k.until(async () => (await b.box.input.inputValue()).includes('DUR-2'), 'the text', 10_000); return eq(await b.box.input.inputValue(), WANT); });
        await check('… with its file', async () => eq((await b.chips(b.box.area, 1)).map((x) => x.name), ['ek.txt']));
        await moment(1500);
        await check('no turn starts by itself', async () => { const x = await k.session(id); return (x.turns.length === 1 && !x.running) || x.turns.length; });
        await check('no program of the command is left', () => git(k.project, 'status', '--porcelain') === '' && !programs('200017').length || programs('200017').join());
        await k.go('#/ask');
        await k.w.getByLabel('Question', { exact: true }).waitFor();
        await moment(300);
        await k.go(`#/s/${encodeURIComponent(id)}`);
        await check('another screen and back: still there', async () => { await k.until(async () => (await b.box.input.inputValue()).includes('DUR-2'), 'the text', 10_000); return eq(await b.box.input.inputValue(), WANT); });
        await k.again();
        b = hands(k);
        await k.go(`#/s/${encodeURIComponent(id)}`);
        await check('the app closed and opened: still there', async () => { await k.until(async () => (await b.box.input.inputValue()).includes('DUR-2'), 'the text', 10_000); return eq([await b.box.input.inputValue(), (await b.chips(b.box.area, 1))[0].name], [WANT, 'ek.txt']); });
        await b.box.input.fill('DUR-2 bunu yap\n\nDUR-3 değişti');
        await b.box.area.getByLabel('Send').click();
        const a = await b.first(/DUR-2/);
        await k.ended(id);
        await check('sent edited: one turn with it, its file, and nothing of the old text', () => (a.user.includes('DUR-3 değişti') && a.user.includes('EK-ICERIK') && !a.user.includes('yarım kalan') && (a.user.match(/DUR-2/g) ?? []).length === 1) || a.user.slice(-600));
        await check('the agent knows what was before', () => a.all.includes('DUR-1') || a.all.slice(-800));
        await check('the box is empty now, and stays so', async () => { await k.go('#/ask'); await moment(300); await k.go(`#/s/${encodeURIComponent(id)}`); await b.bubble(1).waitFor(); await moment(300); return eq(await b.box.input.inputValue(), ''); });
      },
    },
    {
      name: 'stop: right after Send, before the agent had the message – the next one tells it, once',
      features: ['box-unheard-message-told', 'box-stop-text-back'],
      run: async (k, check) => {
        const b = hands(k);
        k.script = ({ user }) => (/DUYMA-/.test(user) ? say('Tamam.') : undefined);
        await b.fresh();
        await b.choose(b.box.area, b.made('ilk.txt', 'ILK-ICERIK'));
        await b.chips(b.box.area, 1);
        const id = await b.begin('DUYMA-1 elma');
        await k.w.getByRole('button', { name: 'Stop', exact: true }).first().click();
        const s = await k.ended(id, 30_000);
        await check('stopped, and it says so', () => s.turns[0].result?.status === 'stopped' || JSON.stringify(s.turns[0].result));
        await check('the box is as it was', async () => eq(await b.box.input.inputValue(), ''));
        const n = k.asked.length;
        await b.box.input.fill('DUYMA-2 armut');
        await b.box.area.getByLabel('Send').click();
        await k.until(() => k.asked.slice(n).some((x) => /DUYMA-2/.test(x.user)), 'the second message');
        await k.ended(id);
        const a = k.asked.slice(n).find((x) => /DUYMA-2/.test(x.user));
        await check('the agent knows the first message, once', () => (a.all.match(/DUYMA-1/g) ?? []).length === 1 || `${(a.all.match(/DUYMA-1/g) ?? []).length} times`);
        await check('… and where its file is', () => /ilk\.txt/.test(a.all) || a.all.slice(-600));
      },
    },
    {
      name: 'answers: several questions – options, several at once, own words, an earlier answer changed; what was being written is put aside and back',
      features: ['box-answers-question', 'box-message-put-aside', 'box-write-instead-of-answer'],
      run: async (k, check) => {
        const b = hands(k);
        const { w } = k;
        const g = gate();
        const ask = { content: '', toolCall: { name: 'ask_user_question', args: { questions: [
          { question: 'Hangi renk?', header: 'Renk', options: [{ label: 'Mavi', description: 'sakin' }, { label: 'Kırmızı', description: 'canlı' }], multiSelect: false },
          { question: 'Hangi boylar?', header: 'Boy', options: [{ label: 'Küçük', description: 's' }, { label: 'Orta', description: 'm' }, { label: 'Büyük', description: 'l' }], multiSelect: true },
          { question: 'Yazı ne olsun?', header: 'Yazı', options: [{ label: 'Boş', description: 'yok' }, { label: 'Logo', description: 'var' }], multiSelect: false }] } } };
        k.script = ({ user, step }) => (/CEVAP-2/.test(user) ? say('Mesajını da aldım.') : /CEVAP-1/.test(user) ? [read('README.md', { after: g.p }), ask][step] ?? say('Seçimlerin tamam.') : undefined);
        await b.fresh();
        const id = await b.begin('CEVAP-1 sor bana');
        await b.first(/CEVAP-1/);
        await b.choose(b.box.area, b.made('sonra.txt', 'SONRA-ICERIK'));
        await b.chips(b.box.area, 1);
        await b.box.input.fill('CEVAP-2 bunu da yaz');
        await moment(1800);
        g.open();
        await k.asks().waitFor({ timeout: 150_000 });
        const answer = w.getByLabel('Your answer');
        await answer.waitFor();
        await check('what was being written is put aside, and the box says it', async () => (await answer.inputValue()) === '' && /Your message is in the box again after this/.test(await answer.getAttribute('placeholder')) || `${await answer.inputValue()} / ${await answer.getAttribute('placeholder')}`);
        // (it was not: taken out by hand, so that the rest is about the answers)
        const aside = (await answer.inputValue()) === '';
        if (!aside) { await answer.fill(''); await b.box.area.getByRole('button', { name: /^Remove sonra\.txt|Take out|Remove/ }).first().click(); }
        const q = (t) => k.asks().getByRole('group', { name: t });
        await q('Hangi renk?').getByRole('button', { name: 'Mavi' }).click();
        await check('1/3 answered: the box names the next', async () => /2\/3 · Hangi boylar\?/.test(await w.locator('.composer .answering').innerText()) || (await w.locator('.composer .answering').innerText()));
        // nothing chosen, nothing written: said
        await answer.press('Enter');
        await check('nothing chosen: it says what to do', async () => { await k.toast(/Pick an option, or write your answer\./, 5000); return true; });
        await q('Hangi boylar?').getByRole('button', { name: 'Küçük' }).click();
        await q('Hangi boylar?').getByRole('button', { name: 'Büyük' }).click();
        await answer.press('Enter');
        // the first answer is changed before the last is given
        await k.asks().locator('.qans', { hasText: 'Mavi' }).click();
        await q('Hangi renk?').getByRole('button', { name: 'Kırmızı' }).click();
        await answer.fill('İki satır');
        await answer.press('Shift+Enter');
        await answer.pressSequentially('kendi sözüm');
        await answer.press('Enter');
        await k.ended(id);
        const a = k.asked.filter((x) => /CEVAP-1/.test(x.user)).at(-1);
        await check('the agent goes on with exactly these answers', () => (/Kırmızı/.test(a.last) && !/Mavi/.test(a.last) && /Küçük/.test(a.last) && /Büyük/.test(a.last) && !/Orta/.test(a.last) && /İki satır\\?n?\s*kendi sözüm/.test(a.last)) || a.last.slice(0, 600));
        await check('no half message went with them', () => !a.all.includes('CEVAP-2') && !a.all.includes('SONRA-ICERIK'));
        if (!aside) { await w.getByLabel('Message').fill('CEVAP-2 bunu da yaz'); await b.choose(b.box.area, b.made('sonra.txt', 'SONRA-ICERIK')); await b.chips(b.box.area, 1); }
        await check('the message is in the box again with its file', async () => { await k.until(async () => (await w.getByLabel('Message').inputValue()) !== '', 'it', 10_000); return eq([await w.getByLabel('Message').inputValue(), (await b.chips(b.box.area, 1))[0].name], ['CEVAP-2 bunu da yaz', 'sonra.txt']); });
        await check('the answers stay in the log', async () => { const l = await b.log(id); return (/you answered: Kırmızı/i.test(l) && /you answered: Küçük, Büyük/i.test(l)) || l.slice(-600); });
        await check('the person\'s own words of two lines can be read whole afterwards', async () => /kendi sözüm/.test(await w.locator('main').innerText()) || /kendi sözüm/.test(await b.log(id)) || 'only their first line stands in the log');
        await b.box.area.getByLabel('Send').click();
        const two = await b.first(/CEVAP-2/);
        await k.ended(id);
        await check('sent then, it arrives with its file', () => two.user.includes('SONRA-ICERIK') || two.user.slice(-300));
      },
    },
    {
      name: 'answers: a permission – write to the agent instead, the message waits; Reject; the agent hears it and goes on',
      features: ['box-write-instead-of-answer', 'box-answers-question'],
      run: async (k, check) => {
        const b = hands(k);
        const { w } = k;
        k.script = ({ user, step }) => (/IZIN-2/.test(user) ? say('Peki, okurum.') : /IZIN-1/.test(user) ? [run('node test.js')][step] ?? say('Çalıştırmadım.') : undefined);
        await b.fresh();
        const id = await b.begin('IZIN-1 testi çalıştır');
        await k.asks().waitFor({ timeout: 150_000 });
        await w.getByLabel('Your answer').press('Escape');
        await check('Esc: a message box again, the question still open', async () => /The agent waits for your answer/.test(await w.locator('.composer .answering').innerText()) && (await k.asks().count()) === 1);
        await w.getByLabel('Message').fill('IZIN-2 çalıştırma, sadece oku');
        await b.box.area.getByLabel('Send').click();
        await check('the message waits', async () => { await w.locator('[data-pending] .bubble', { hasText: 'IZIN-2' }).waitFor({ timeout: 10_000 }); return true; });
        await w.getByRole('button', { name: 'Answer the agent' }).click();
        await w.getByLabel('Your answer').waitFor();
        await k.asks().getByRole('button', { name: 'Reject', exact: true }).click();
        const a = await b.first(/IZIN-2/);
        const s = await k.ended(id);
        await check('then the message goes, in the same conversation', () => (s.turns.length === 2 && a.all.includes('IZIN-1')) || s.turns.length);
        await check('the command did not run', async () => !/"ok\\?n/.test(await b.log(id)));
        await check('the first turn ended with a word', () => !!s.turns[0].answer?.trim() || JSON.stringify(s.turns[0].result));
      },
    },
    {
      name: '/clear: alone, with words in the lines below, with a file, twice – the agent knows nothing of before, the screen still shows it; after a restart too',
      features: ['box-clear-command', 'box-other-commands'],
      run: async (k, check) => {
        let b = hands(k);
        const { w } = k;
        k.script = ({ user }) => (/TEMIZ-/.test(user) ? say('Tamam.') : /\/clear/.test(user) ? say('Bunu metin olarak aldım.') : undefined);
        const send = async (t, re) => { const n = k.asked.length; await b.box.input.fill(t); await b.box.area.getByLabel('Send').click(); if (re) await k.until(() => k.asked.slice(n).some((x) => re.test(x.user)), `the message ${re}`); else await k.until(async () => (await k.session(id)).turns.some((x) => x.text.startsWith(t.split('\n')[0])), 'the turn'); await k.ended(id); return k.asked.slice(n); };
        await b.fresh();
        await b.choose(b.box.area, b.made('onceki.png', png(260, 130, 0x19)));
        await b.chips(b.box.area, 1);
        const id = await b.begin('TEMIZ-1 kelimemiz ANANAS');
        await k.ended(id);
        const has = k.agent !== 'opencode';
        const one = await send('/clear', has ? undefined : /\/clear/);
        const s1 = await k.session(id);
        // OpenCode has no such command: the model gets the word and answers it
        await check(has ? 'no model is asked, the agent says that it is empty' : 'the model gets it as text and answers', () => (has ? !one.length && /Context cleared/.test(s1.turns[1].answer ?? '') : /metin olarak/.test(s1.turns[1].answer ?? '')) || `${one.length} ${s1.turns[1].answer}`);
        if (has) await check('the log says it', async () => /the conversation starts anew/.test(await b.log(id)));
        const two = await send('TEMIZ-2 hangi kelime?', /TEMIZ-2/);
        await check(has ? 'nothing of before: no word, no picture' : 'OpenCode goes on with what was said', () => two[0].all.includes('ANANAS') === !has && two[0].images.length === (has ? 0 : 1) || `${two[0].all.includes('ANANAS')} ${two[0].images.length}`);
        await check('the screen still shows the old turns', async () => (await w.locator('.turn .bubble', { hasText: 'ANANAS' }).count()) === 1);
        if (has) {
          await b.choose(b.box.area, b.made('yeni.txt', 'YENI-ICERIK'));
          await b.chips(b.box.area, 1);
          const three = await send('/clear\nTEMIZ-3 KIRAZ yaz', /TEMIZ-3/);
          await check('words in the lines below are the next turn, with the file', () => (three[0].user.includes('KIRAZ') && three[0].user.includes('YENI-ICERIK') && !three[0].all.includes('TEMIZ-2')) || three[0].all.slice(-500));
          const s = await k.session(id);
          await check('the command and the message are two turns', () => eq(s.turns.slice(3).map((t) => t.text.split('\n')[0]), ['/clear', 'TEMIZ-3 KIRAZ yaz']));
          await send('/clear');
          await send('/clear');
          await k.again();
          b = hands(k);
          await k.go(`#/s/${encodeURIComponent(id)}`);
          await b.bubble(0).waitFor();
          const four = await send('TEMIZ-4 ve şimdi?', /TEMIZ-4/);
          await check('after a restart: still nothing of before', () => !/ANANAS|KIRAZ/.test(four[0].all) && !four[0].images.length);
        }
      },
    },
    {
      name: 'commands and what looks like one: no turn ends without a word, what is no command reaches the model as it was written',
      features: ['box-other-commands'],
      run: async (k, check) => {
        const b = hands(k);
        const dir = { opencode: '.opencode/commands', qwen: '.qwen/commands', claude: '.claude/commands' }[k.agent];
        mkdirSync(join(k.project, dir), { recursive: true });
        writeFileSync(join(k.project, dir, 'selamla.md'), k.agent === 'qwen' ? 'SELAMLA-KOMUTU {{args}}\n' : '---\ndescription: selam\n---\nSELAMLA-KOMUTU $ARGUMENTS\n');
        k.script = ({ user }) => say(`Anladım: ${user.trim().split('\n').at(-1).slice(0, 60)}`);
        await b.fresh();
        const id = await b.begin('KOMUT-0 merhaba');
        await k.ended(id);
        const send = async (t) => {
          const n = k.asked.length;
          const turns = (await k.session(id)).turns.length;
          await b.box.input.fill(t);
          await b.box.area.getByLabel('Send').click();
          await k.until(async () => (await k.session(id)).turns.length > turns, `the turn of ${t}`, 20_000);
          const s = await k.ended(id, 150_000);
          return { t, asked: k.asked.slice(n), turn: s.turns.at(-1) };
        };
        // text that only looks like a command
        for (const t of ['/api/ping 404 veriyor', '/yokboylebirsey dene', '!ls src', '# başlık değil metin', '@README.md ne diyor?']) {
          const r = await send(t);
          await check(`"${t}" reaches the model as it is`, () => r.asked.some((a) => a.user.includes(t)) || `${r.asked.length} requests, answer ${JSON.stringify(r.turn.answer)} ${r.turn.result?.error ?? ''}`);
        }
        const own = await send('/selamla Deniz');
        await check('a command of the project runs: the model gets its text', () => own.asked.some((a) => /SELAMLA-KOMUTU Deniz/.test(a.user)) || `${own.asked.at(-1)?.user.slice(-200)} / ${own.turn.answer}`);
        for (const t of ['/model', '/help', '/exit', '/init', '/compact']) {
          const r = await send(t);
          const log = r.turn.log.stages.flatMap((x) => x.lines).map((l) => l.what).join(' | ');
          // (what the agent does not know when it is asked through Kurultay fails with its reason: that is a word, too)
          const word = [r.turn.answer, r.turn.result?.error].filter((x) => x?.trim()).join(' / ');
          await check(`"${t}" ends with a word`, () => !!word || `nothing is said; ${r.turn.result?.status}; the log: ${log.slice(-500)}`);
          if (/is not supported/.test(word)) await check(`"${t}": its words are for a person, not for a programmer`, () => !/ACP integration/.test(word) || word);
          if (t === '/init') b.reset();
        }
        const last = await send('KOMUT-9 hâlâ burada mısın?');
        await check('the session goes on', () => last.asked.length > 0 && /Anladım/.test(last.turn.answer ?? '') || JSON.stringify(last.turn.result));
        rmSync(join(k.project, dir), { recursive: true, force: true });
      },
    },
  ].filter(() => agent);
}
/** the programs of this computer with these words in their command */
const programs = (words) => readdirSync('/proc').filter((d) => /^\d+$/.test(d)).filter((d) => { try { return readFileSync(`/proc/${d}/cmdline`, 'utf8').split('\0').join(' ').includes(words); } catch { return false; } });

/** a skill on the disk as the Skills screen writes it: `dir` (the skills folder; every project's when none) */
export function skill(k, name, { dir, description = `${name} ne zaman`, body = `${name} kuralı`, files = {}, folder = name, ...fm } = {}) {
  const at = join(dir ?? join(k.home, 'skills'), folder);
  mkdirSync(at, { recursive: true });
  writeFileSync(join(at, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n${Object.entries(fm).map(([key, v]) => `${key}: ${v}\n`).join('')}---\n# ${name}\n\n${body}\n`);
  for (const [f, c] of Object.entries(files)) { mkdirSync(join(at, f, '..'), { recursive: true }); writeFileSync(join(at, f), c); }
  return join(at, 'SKILL.md');
}

// ---------------------------------------------------------------------------------------------------- agent and model at the box
function choices(agent) {
  const others = Object.keys(NAMES).filter((a) => a !== agent);
  return [
    ...others.map((to) => ({
      name: `agent: ${NAMES[agent]} then ${NAMES[to]} in one session – it knows the words, the picture and the long document of before`,
      features: ['box-agent-picker', 'box-agent-switch-with-files'],
      by: () => [NAMES[agent], NAMES[to]],
      run: async (k, check) => {
        const b = hands(k);
        const { w } = k;
        const pic = png(340, 170, 0x42);
        const g = gate();
        k.script = ({ user, step, last }) => {
          if (/GECIS-1/.test(user) && !/GECIS-2/.test(user)) return say('Resmi ve belgeyi aldım.', { after: g.p });
          if (/GECIS-2/.test(user)) {
            const path = /\[attached: belge\.txt – ([^\]]+)\]/.exec(user)?.[1];
            return path && step === 0 ? read(path) : say(`Belgede ${/SIFRE-\d+/.exec(last)?.[0] ?? 'yok'} var.`);
          }
          return undefined;
        };
        await b.fresh();
        const sel = b.box.area.getByLabel('Agent', { exact: true });
        await check('the agent of the settings stands there', async () => eq(await sel.evaluate((e) => e.selectedOptions[0]?.textContent), `Agent: ${NAMES[agent]}`));
        await b.choose(b.box.area, [b.made('resim.png', pic), b.made('belge.txt', `${'satır satır satır\n'.repeat(1200)}SIFRE-7788\n`)]);
        await b.chips(b.box.area, 2);
        const id = await b.begin('GECIS-1 bunları aklında tut');
        await b.first(/GECIS-1/);
        await check('while it works the agent cannot be changed, and it says when', async () => { await k.until(() => sel.isDisabled(), 'the choice off', 8000); return /when the turn ends/.test(await sel.getAttribute('title')); });
        g.open();
        await k.ended(id);
        await k.until(async () => !(await sel.isDisabled()), 'the picker open again', 10_000);
        await sel.selectOption(to);
        await check('a toast says from when', async () => { await k.toast(new RegExp(`From the next task on: ${NAMES[to]}`), 5000); return true; });
        await b.box.input.fill('GECIS-2 belgenin sonunda ne var, resim nasıldı?');
        await b.box.area.getByLabel('Send').click();
        const s = await k.until(async () => { const x = await k.session(id); return x.turns.length === 2 && (!x.running || x.ask) ? x : undefined; }, 'the end or a question', 180_000);
        await check('nobody is asked', () => !s.ask || JSON.stringify(s.ask));
        if (s.ask) { await k.call('sessions.stop', { id }); await k.ended(id); }
        const a = b.asked(/GECIS-2/)[0];
        await check('the new agent knows what was said', () => a.user.includes('GECIS-1') || a.user.slice(-600));
        await check('… has the picture, once', () => b.pics(a).filter((x) => x === pic.toString('base64')).length === 1 || `${a.images.length} pictures`);
        await check('… and reads the end of the document itself', () => /SIFRE-7788/.test(s.turns[1].answer ?? '') || s.turns[1].answer);
        const log = await b.log(id);
        await check('the log names both', () => new RegExp(`${NAMES[agent]} [\\d.]+ works on it[^]*${NAMES[to]} [\\d.]+ works on it`).test(log) || log.slice(-700));
      },
    })),
    {
      name: 'model: picked at the box, changed while a turn runs – the next task is on it; its server down, the question; gone from the settings',
      features: ['box-model-picker', 'box-auto-model', 'box-short-names'],
      run: async (k, check) => {
        const b = hands(k);
        const { w } = k;
        const g = gate();
        k.script = ({ user }) => (/MODEL-2/.test(user) ? say('iki', { after: g.p }) : /MODEL-/.test(user) ? say('tamam') : undefined);
        const btn = b.box.area.getByRole('button', { name: 'Model' });
        await b.fresh();
        await check('Auto names the model it takes', async () => /^Auto · alfa$/.test((await btn.innerText()).trim()) || (await btn.innerText()));
        await btn.click();
        const dlg = w.getByRole('dialog', { name: 'Choose the model' });
        await dlg.locator('.pickrow[data-model="beta"]').waitFor();
        await check('the list: Auto first, every model, which one sees pictures', async () => eq(await dlg.locator('.pickrow').evaluateAll((r) => r.map((x) => `${x.dataset.model} ${x.children[6]?.textContent ?? ''}`.trim())), ['auto', 'alfa yes', 'beta no']));
        await dlg.getByRole('button', { name: 'Close' }).click();
        await b.model(b.box.area, 'beta');
        await check('the button names it', async () => eq((await btn.innerText()).trim(), 'beta'));
        const id = await b.begin('MODEL-1 başla');
        await k.ended(id);
        await check('the request went to it, and the line says it', async () => b.asked(/MODEL-1/).every((x) => x.model === 'beta') && /beta/.test(await w.locator('.turn .meta .mode').first().innerText()));
        await b.box.input.fill('MODEL-2');
        await b.box.area.getByLabel('Send').click();
        await b.first(/MODEL-2/);
        await b.model(b.box.area, 'alfa');
        await b.box.input.fill('MODEL-3');
        await b.box.area.getByLabel('Send').click();
        g.open();
        await b.first(/MODEL-3/);
        await k.ended(id);
        await check('changed while it worked: that turn stays on beta, the next is on alfa', () => eq([b.asked(/MODEL-2/).at(0).model, b.asked(/MODEL-3/).at(0).model], ['beta', 'alfa']));
        // gone from the settings: the work goes on with one that is there, and says so
        await b.model(b.box.area, 'beta');
        await k.call('settings.save', { access: { ...k.access(), models: ['alfa'] } });
        await k.call('test.models', { kind: 'quick' });
        try {
          await b.box.input.fill('MODEL-4');
          await b.box.area.getByLabel('Send').click();
          const a = await b.first(/MODEL-4/);
          const s = await k.ended(id);
          await check('the picked one is gone from the settings: another works, and the log says why', async () => (a.model === 'alfa' && /beta/.test(JSON.stringify(s.turns.at(-1).log))) || JSON.stringify(s.turns.at(-1)).slice(0, 900));
        } finally {
          await k.call('settings.save', { access: k.access() });
          await k.call('test.models', { kind: 'quick' });
        }
      },
    },
    {
      name: 'model: a small window for this agent – the line says what is missing, another model works; one just enough works itself; none, it does not start and nothing is lost',
      features: ['box-small-window-line', 'box-failed-send'],
      own: { models: [{ id: 'genis', images: true }, { id: 'dar', ctx: 18_000 }, { id: 'minik', ctx: 8192 }] },
      run: async (k, check) => {
        const b = hands(k);
        k.script = ({ user }) => (/PENCERE-/.test(user) ? say('sığdı') : undefined);
        const need = { opencode: 12, qwen: 15, claude: 16 }[k.agent];
        const line = k.w.locator('main [data-window]');
        await b.fresh();
        await b.model(b.box.area, 'minik');
        await check('too small: what is needed, and who works meanwhile', async () => { await k.until(async () => (await line.textContent()) !== '', 'the line', 10_000); const t = await line.textContent(); return (t.startsWith(`minik's context window is 8K tokens, ${k.name} needs about ${need}K for a session`) && /Until then \w+ works on it\.$/.test(t)) || t; });
        const id = await b.begin('PENCERE-1');
        const s = await k.ended(id);
        await check('another model does it, and the log says it', () => (b.asked(/PENCERE-1/)[0]?.model !== 'minik' && /minik/.test(JSON.stringify(s.turns[0].log))) || `asked: ${b.asked(/PENCERE-1/).map((x) => x.model)}; the log: ${s.turns[0].log.stages.flatMap((x) => x.lines).filter((l) => l.k === 'model').map((l) => l.what).join(' | ')}`);
        await b.fresh();
        await b.model(b.box.area, 'dar');
        await check('just enough: said', async () => { await k.until(async () => (await line.textContent()) !== '', 'the line', 10_000); const t = await line.textContent(); return t.startsWith(`dar's context window is 18K tokens: just enough for ${k.name}`) || t; });
        const two = await b.begin('PENCERE-2');
        const s2 = await k.ended(two);
        await check('… and it works on it', () => (b.asked(/PENCERE-2/)[0]?.model === 'dar' && s2.turns[0].answer === 'sığdı') || JSON.stringify(s2.turns[0].result));
        // only the small one is left
        await k.call('settings.save', { access: { ...k.access(), models: ['minik'] } });
        await k.call('test.models', { kind: 'quick' });
        await b.fresh();
        await b.choose(b.box.area, b.made('ek.txt', 'EK'));
        await b.chips(b.box.area, 1);
        await b.box.input.fill('PENCERE-3 kaybolmasın');
        await b.box.area.getByLabel('Send').click();
        await check('none is large enough: a toast says why, no session', async () => { await k.toast(new RegExp(`${k.name} needs about ${need}K for a session`), 15_000); return (await k.hash()).startsWith('#/new'); });
        await check('the words and the file are in the box', async () => eq([await b.box.input.inputValue(), (await b.chips(b.box.area, 1))[0].name], ['PENCERE-3 kaybolmasın', 'ek.txt']));
        await k.go(`#/s/${encodeURIComponent(two)}`);
        await b.bubble(0).waitFor();
        await b.box.input.fill('PENCERE-4 oturumda');
        await b.box.area.getByLabel('Send').click();
        await check('in an open session: nothing is lost either', async () => {
          const x = await k.until(async () => { const y = await k.session(two); const v = await b.box.input.inputValue(); return v.includes('PENCERE-4') || (y.turns.length > 1 && !y.running) ? { v, turns: y.turns } : undefined; }, 'what became of it', 20_000);
          return x.v.includes('PENCERE-4') || (x.turns.at(-1).text.includes('PENCERE-4') && /needs about/.test(JSON.stringify(x.turns.at(-1).result))) || JSON.stringify(x.turns.at(-1)).slice(0, 400);
        });
      },
    },
  ];
}

// ---------------------------------------------------------------------------------------------------- the notes of a Jira issue, its queue, and what the log shows
let jiraNo = 800;
function works() {
  const issue = (k, text, title = 'Toplama yanlış') => { const key = `SKL-${++jiraNo}`; k.jira.add(key, title, text); return key; };
  const work = (key, more = {}) => ({ user, step, all }) => {
    for (const [re, steps] of Object.entries(more)) if (new RegExp(re).test(user)) return (typeof steps === 'function' ? steps({ user, step, all }) : steps)[step] ?? say('Not yapıldı.');
    return user.includes(key) ? [write('src/math.js', FIXED), run('node test.js')][step] ?? say(`Düzeltildi (${key}).`) : undefined;
  };
  return [
    {
      name: 'notes: from the list of issues, with a file, before the run – a long one whole; a deleted one is not given; the run takes the rest with its picture and document',
      features: ['box-note-window', 'box-issue-note', 'box-long-document', 'box-files-lifecycle'],
      hosts: ['gitlab', 'azure'],
      run: async (k, check) => {
        const b = hands(k);
        const u = ui(k);
        const { w } = k;
        const key = issue(k, 'add(2, 3) 5 olmalı.');
        k.script = work(key);
        await k.call('jira.list', { refresh: true });
        await k.go('#/jira');
        const open = async () => { await w.getByRole('button', { name: `Add a note to ${key}` }).click(); const dlg = w.getByRole('alertdialog', { name: 'Add a note' }); await dlg.waitFor(); return dlg; };
        // opened, a file given, and left: nothing stays
        const had = b.kept().length;
        let dlg = await open();
        await b.choose(dlg, b.made('birakilan.txt', 'x'));
        await b.chips(dlg, 1);
        await w.keyboard.press('Escape');
        await dlg.waitFor({ state: 'detached' });
        await check('left with Esc: no note, and the file is not kept', async () => { await k.until(() => b.kept().length === had, 'it gone', 8000).catch(() => undefined); return eq([b.kept().length - had, (await k.call('goals.list', { key })).goals.length], [0, 0]); });
        dlg = await open();
        await dlg.getByLabel('Note').fill('RESIMLI-NOT ekrana bak');
        await b.choose(dlg, [b.made('ekran.png', png(120, 90)), b.made('tarif.txt', 'TARIF-ICERIGI\n')]);
        await b.chips(dlg, 2);
        await dlg.getByRole('button', { name: 'Add note', exact: true }).click();
        await k.toast(/The note is added/);
        // a long one: what is taken is said, or it is taken whole
        const long = `UZUN-NOT ${'bir cümle daha. '.repeat(330)} UZUN-NOT-SONU`;
        dlg = await open();
        await dlg.getByLabel('Note').fill(long);
        await dlg.getByRole('button', { name: 'Add note', exact: true }).click();
        await moment(900);
        const notes = (await k.call('goals.list', { key })).goals;
        const refused = (await dlg.count()) > 0;
        await check('a note of 5,300 characters is taken whole, or it is said that it is too long', () => refused || notes.some((g) => g.text.includes('UZUN-NOT-SONU')) || `its end is cut off without a word: ${notes.find((g) => /UZUN-NOT/.test(g.text))?.text.length} characters kept`);
        if (refused) await w.keyboard.press('Escape');
        dlg = await open();
        await dlg.getByLabel('Note').fill('SILINEN-NOT bunu yapma');
        await dlg.getByLabel('Note').press('Control+Enter').catch(() => undefined);
        await moment(500);
        if (await dlg.count()) await dlg.getByRole('button', { name: 'Add note', exact: true }).click();
        await dlg.waitFor({ state: 'detached' });
        await k.go(`#/jira/${key}`);
        const goal = (t) => w.locator('aside .goal', { hasText: t });
        await goal('SILINEN-NOT').waitFor({ timeout: 10_000 });
        await check('the notes stand on the issue\'s screen, waiting, with their files', async () => eq([await b.sentFiles(goal('RESIMLI-NOT')), /Waiting/.test(await goal('RESIMLI-NOT').innerText())], [['ekran.png', 'tarif.txt'], true]));
        await goal('SILINEN-NOT').getByRole('button', { name: /Delete note/ }).click();
        await goal('SILINEN-NOT').waitFor({ state: 'detached', timeout: 8000 });
        await u.runIssue(key, { where: 'git', mode: 'auto' });
        const row = await k.issueIn(key, ['mr', 'done', 'failed', 'paused'], 120_000);
        await check('the work ends at its request', () => row.state === 'mr' || `${row.state}: ${row.detail}`);
        const all = k.asked.filter((x) => x.user.includes(key) || /RESIMLI-NOT/.test(x.user));
        await check('the agent has the note, its picture and its document', () => all.some((a) => a.all.includes('RESIMLI-NOT') && a.all.includes('TARIF-ICERIGI') && a.images.length === 1) || all.map((a) => `${a.all.includes('RESIMLI-NOT')} ${a.all.includes('TARIF-ICERIGI')} ${a.images.length}`).join(' | '));
        await check('the deleted note was not given', () => !all.some((a) => a.all.includes('SILINEN-NOT')));
        await check('the notes are done', async () => { await k.until(async () => (await k.call('goals.list', { key })).goals.every((g) => g.state === 'done'), 'them', 15_000); await k.until(async () => /Done/.test(await goal('RESIMLI-NOT').innerText()), 'it on the screen', 10_000); return true; });
        await check('no mark of a file in Jira or in the request', () => !/\[\[file:/.test(JSON.stringify([k.jira.comments, k.world.gitlab.created])));
      },
    },
    {
      name: 'queue: the first note of its window, with a picture – the run that starts later has both; taken out again, the note stays with the issue',
      features: ['box-queue-first-note'],
      hosts: ['gitlab', 'azure'],
      run: async (k, check) => {
        const b = hands(k);
        const { w } = k;
        const [one, two] = [issue(k, 'add(2, 3) 5 olmalı.'), issue(k, 'README eksik.', 'README')];
        k.script = (r) => work(one)(r) ?? (r.user.includes(two) ? [write('EK.md', 'ek\n')][r.step] ?? say('Yazdım.') : undefined);
        await k.call('jira.list', { refresh: true });
        // (an empty queue cannot be paused: one that only holds it stands in front)
        writeFileSync(join(k.home, 'jira-queue.json'), JSON.stringify({ paused: true, items: [{ key: 'DUR-1', title: 'kuyruğu tutar', added: new Date().toISOString() }], history: [] }));
        await k.go('#/jira');
        const queue = async (key, note, file) => {
          await w.getByRole('button', { name: `Add ${key} to the queue` }).click();
          const dlg = w.getByRole('dialog', { name: `Queue ${key}` });
          await dlg.locator('[data-where="git"]').click();
          await dlg.getByLabel('Branch', { exact: true }).locator('option', { hasText: 'main' }).first().waitFor({ state: 'attached', timeout: 30_000 });
          await dlg.getByLabel('First note').fill(note);
          if (file) { await b.choose(dlg, file); await b.chips(dlg, 1); }
          await dlg.locator('[data-run]').click();
          await dlg.waitFor({ state: 'detached', timeout: 20_000 });
        };
        await queue(one, 'KUYRUK-NOTU ekrandaki gibi', b.made('kuyruk.png', png(90, 60)));
        await check('it stands in the queue, and is not run yet', async () => { const st = await k.call('jira.queue'); return (st.items.some((i) => i.key === one) && !k.asked.some((x) => x.user.includes(one))) || JSON.stringify(st).slice(0, 400); });
        await queue(two, 'IKINCI-NOT dursun');
        await w.getByRole('button', { name: `Remove ${two} from the queue` }).click();
        await w.getByRole('button', { name: `Add ${two} to the queue` }).waitFor({ timeout: 10_000 });
        await check('taken out: it does not run; its note is still the issue\'s', async () => eq((await k.call('goals.list', { key: two })).goals.map((g) => [g.text, g.state]), [['IKINCI-NOT dursun', 'waiting']]));
        await k.go('#/queue');
        await w.getByRole('button', { name: 'Remove DUR-1 from the queue' }).click();
        await w.getByRole('button', { name: 'Go on', exact: true }).click();
        const row = await k.issueIn(one, ['mr', 'done', 'failed', 'paused'], 150_000);
        await check('the queue ran it to its request', () => row.state === 'mr' || `${row.state}: ${row.detail}`);
        const a = k.asked.filter((x) => x.user.includes(one));
        await check('the agent had the note and the picture', () => a.some((x) => x.all.includes('KUYRUK-NOTU') && x.images.length === 1) || a.map((x) => `${x.all.includes('KUYRUK-NOTU')} ${x.images.length}`).join(' | '));
        await check('the other one was not run', () => !k.asked.some((x) => x.all.includes('IKINCI-NOT')));
      },
    },
    {
      name: 'the log: a new file, an edit, a long and a deleted one, a command – cards with the lines on the disk; the answer comes piece by piece, with a table, code and a formula; scrolled up it stays; Full log and Copy',
      features: ['log-edit-cards', 'log-stages-flow', 'log-full-window', 'log-markdown-code', 'log-streaming-answer'],
      run: async (k, check) => {
        const b = hands(k);
        const { w } = k;
        const ANSWER = `## Sonuç\n\n| Dosya | Durum |\n| --- | --- |\n| src/math.js | düzeldi |\n\n- bir\n- iki\n\n\`\`\`js\nconst toplam = (a, b) => a + b; // ${'çok uzun satır '.repeat(30)}\n\`\`\`\n\nFormül: $a^2 + b^2$ ve <b id="html-oldu">html</b> <img src=x onerror="window.__ran=1">. [Bağlantı](https://ornek.invalid/x)\n\n${Array.from({ length: 60 }, (_, i) => `Satır ${i + 1} anlatımı.`).join('\n\n')}\n\nSON-SATIR.`;
        k.script = ({ user, step }) => (/GUNLUK-/.test(user) ? [read('src/math.js'), write('src/math.js', FIXED), write('src/uzun.js', Array.from({ length: 40 }, (_, i) => `export const s${i} = ${i};`).join('\n') + '\n'), run('rm README.md && node -e "console.log(4321)"')][step] ?? say(ANSWER, { chunkMs: 60 }) : undefined);
        await b.fresh();
        await w.evaluate(() => {
          window.__seen = []; window.__ran = 0;
          window.__obs?.disconnect();
          window.__obs = new window.MutationObserver(() => { const t = [...document.querySelectorAll('.turns [data-streaming]')].at(-1)?.textContent; if (t && t !== window.__seen.at(-1)) window.__seen.push(t); });
          window.__obs.observe(document.body, { childList: true, subtree: true, characterData: true });
        });
        const id = await b.begin('GUNLUK-1 düzelt');
        // (the command that deletes is asked first)
        await k.answer('Allow');
        await w.locator('.turns [data-streaming]').waitFor({ timeout: 180_000 });
        await k.until(async () => (await w.evaluate(() => window.__seen.length)) > 8, 'some pieces', 30_000);
        // the person scrolls up while it comes: it stays there
        const box = w.locator('main .conv, main .turns').first();
        const spot = await box.evaluate((e) => { let p = e; while (p && p.scrollHeight <= p.clientHeight + 4) p = p.parentElement; window.__sc = p; return p ? p.scrollHeight - p.clientHeight : -1; });
        if (spot > 100) {
          await w.locator('main').hover();
          await w.mouse.wheel(0, -4000);
          await moment(300);
          const at = await w.evaluate(() => window.__sc.scrollTop);
          await moment(900);
          await check('scrolled up while the answer comes: the window stays there', async () => { const now = await w.evaluate(() => window.__sc.scrollTop); return Math.abs(now - at) < 30 || `${at} → ${now}`; });
        }
        const s = await k.ended(id, 180_000);
        await check('the whole answer is there once', async () => { const t = await w.locator('.turn .answer').last().innerText(); return times(t, 'SON-SATIR.') === 1 && times(t, 'Satır 7 anlatımı') === 1 || `${times(t, 'SON-SATIR.')}`; });
        await check('it came piece by piece, each going on from the one before', async () => { const seen = await w.evaluate(() => window.__seen); const back = seen.findIndex((x, i) => i && x.length < seen[i - 1].length - 40); return (seen.length >= 5 && back < 0) || `${seen.length} pieces, shorter again at ${back}`; });
        const a = w.locator('.turn .answer').last();
        await check('table, list, code; the formula as text; HTML is text and runs nothing', async () => eq([await a.locator('table tr').count(), await a.locator('ul li').count(), await a.locator('pre').count(), /a² \+ b²|a\^2 \+ b\^2|a2 \+ b2/.test(await a.innerText()), await w.locator('#html-oldu').count(), await w.evaluate(() => window.__ran)], [2, 2, 1, true, 0, 0]));
        await check('a long line of code does not make the window wider', async () => (await w.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)));
        const link = a.getByText('Bağlantı');
        const before = await k.app.evaluate(() => (globalThis.__kurultayOpened ?? []).length);
        await link.click();
        await moment(400);
        await check('a link opens in the system\'s browser, the window stays', async () => eq([await k.app.evaluate((_, n) => globalThis.__kurultayOpened.slice(n), before), (await k.hash()).startsWith('#/s/')], [['https://ornek.invalid/x'], true]));
        // the steps: each opened, its card has the lines
        for (const st of await w.locator('.turn [data-stage]').all()) { const btn = st.locator('button[aria-expanded="false"]').first(); if (await btn.count()) await btn.click().catch(() => undefined); }
        const files = await w.locator('.turn .ccard').evaluateAll((es) => es.map((e) => [e.dataset.file, [...e.querySelectorAll('.dlines > *')].map((x) => x.textContent.trim()).slice(0, 3), e.querySelector('.ccmore')?.textContent ?? '']));
        await check('a card for each written file, with its lines', () => (files.some(([f, l]) => /math\.js$/.test(f) && l.some((x) => /a \+ b/.test(x))) && files.some(([f, , more]) => /uzun\.js$/.test(f) && /\d+ more lines – View diff/.test(more))) || JSON.stringify(files));
        await check('the changes of the turn: new, changed and the one the command deleted', () => eq((s.turns[0].result?.files ?? []).map((f) => (f.path ?? f)).sort(), ['README.md', 'src/math.js', 'src/uzun.js']));
        await w.locator('.turn .ccard .ccmore').first().click();
        const diff = w.getByRole('dialog').last();
        await diff.waitFor({ timeout: 10_000 });
        await check('View diff shows them all', async () => { await diff.getByText('uzun.js').first().waitFor({ timeout: 8000 }); const t = await diff.innerText(); return ['README.md', 'math.js', 'uzun.js'].every((x) => t.includes(x)) || t.slice(0, 300); });
        await w.keyboard.press('Escape');
        await w.locator('.turn').getByRole('button', { name: 'Full log' }).last().click();
        const full = w.getByRole('dialog', { name: 'Full log' });
        await full.waitFor();
        await check('the full log has the command and what it printed', async () => { const t = await full.innerText(); return (/rm README\.md/.test(t) && /4321/.test(t)) || t.slice(-500); });
        await full.getByRole('button', { name: 'Copy log' }).click();
        await k.toast(/The log is on the clipboard/);
        await check('the clipboard has the log', async () => { const t = await k.app.evaluate(({ clipboard }) => clipboard.readText()); return (/rm README\.md/.test(t) && /4321/.test(t)) || t.slice(-300); });
        await w.keyboard.press('Escape');
        await check('Esc closes it', async () => (await full.count()) === 0);
      },
    },
  ];
}
