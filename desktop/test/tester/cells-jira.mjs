// Every way a Jira issue can be worked on: Auto / Manual × work tree / in the project / a clone × the best model / a
// picked one – with the agent and the git server of the run. (× 3 agents × 3 servers: 108 cells)
import { FIXED, git, NAMES, run, say, write } from './kit.mjs';
import { ui } from './ui.mjs';

let n = 100;
const PLACES = [['tree', { where: 'local', place: 'tree' }, 'work tree'], ['project', { where: 'local', place: 'project' }, 'in project'], ['clone', { where: 'git' }, 'git clone']];

export function cells({ host }) {
  const out = [];
  for (const mode of ['auto', 'manual']) for (const [place, source, label] of PLACES) for (const model of ['auto', 'beta']) {
    out.push({ name: `Jira ${mode} · ${label} · model ${model}`, features: [`jira-${mode}`, `jira-place-${place}`], run: (k, check) => one(k, check, { mode, place, source, model, host }) });
  }
  return out;
}

async function one(k, check, { mode, place, source, model, host }) {
  const u = ui(k);
  const { w } = k;
  const key = `APP-${++n}`;
  const plain = host === 'plain';
  const MR = host === 'azure' ? 'pull request' : 'merge request';
  // the folder as the team has it: a cell done In project leaves its branch there
  git(k.project, 'checkout', '-q', '-f', 'main');
  git(k.project, 'clean', '-qfd');
  const file = `src/${key.toLowerCase()}.js`;
  k.jira.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı. Düzelt ve testi çalıştır.');
  k.script = ({ user, step }) => {
    if (/README/.test(user) && !user.includes(key)) return [write('README.md', `# app\n\n${key}\n`)][step] ?? say('README yazıldı.');
    if (user.includes(key)) return [write('src/math.js', FIXED), write(file, `export const key = '${key}';\n`), run('node test.js')][step] ?? say(`Toplama düzeltildi (${key}).`);
    return undefined;
  };
  await k.call('jira.list', { refresh: true });
  if (model !== 'auto') {
    await k.go(`#/jira/${key}`);
    const pick = w.locator('aside.details, main').getByLabel('Model for this issue').first();
    await pick.locator('option', { hasText: model }).first().waitFor({ state: 'attached', timeout: 20_000 });
    await pick.selectOption(model);
    await k.until(async () => (await k.issue(key)).model === model, 'the model is kept');
  }
  const mark = k.asked.length;
  const posts0 = k.jira.comments.length;
  const branches0 = k.branches();
  const head0 = git(k.project, 'rev-parse', 'HEAD');
  await u.runIssue(key, { ...source, mode });
  if (mode === 'auto') {
    const row = await k.issueIn(key, ['mr', 'done', 'failed', 'paused', 'yours'], 120_000);
    await check(`Auto ends at its ${MR}`, () => row.state === 'mr' || `${row.state}: ${row.detail}`);
    await check('Auto asked nothing', async () => (await k.asks().count()) === 0);
  } else {
    // Manual asks before a command, and the person allows it
    const words = await k.answer('Allow');
    await check('Manual asks before the command, and says it', () => /node test\.js/.test(words) || words);
    const row = await k.issueIn(key, ['yours', 'failed', 'paused', 'mr'], 90_000);
    await check('then it is the person\'s turn', () => row.state === 'yours' || `${row.state}: ${row.detail}`);
    await u.gpanel().waitFor({ state: 'attached', timeout: 1000 }).catch(() => undefined);
    await k.sideTab('Git');
    await u.stage();
    const c = await u.commit('new');
    await check('the first Commit asks for the branch, its name ready', () => (c.asked && !!c.name) || JSON.stringify(c));
    const b = await u.button('git.request');
    await check(`Create ${MR} is there`, () => (b.there && b.on && (plain || b.text.toLowerCase().includes(MR))) || JSON.stringify(b));
    const made = await u.press('git.request');
    await check(`Create ${MR} asks nothing and says no error`, () => (!made.asked && !made.error) || JSON.stringify(made));
    if (!plain) {
      const r = await k.issueIn(key, ['mr', 'done', 'failed', 'paused'], 60_000);
      await check(`the issue is at its ${MR}`, () => r.state === 'mr' || `${r.state}: ${r.detail}`);
    }
    // one more message, a second commit (asks nothing) and Push
    await k.sideTab('Session');
    await k.send('README dosyasına bir satır ekle.');
    await k.until(async () => k.asked.slice(mark).some((a) => /README/.test(a.user) && !a.user.includes(key) && a.step >= 1), 'the second message');
    const sid = (await k.issue(key)).session;
    await k.ended(sid);
    await k.sideTab('Git');
    await u.gpanel().locator('.gfile[data-path="README.md"]').waitFor({ timeout: 20_000 });
    await u.stage(['README.md']);
    const c2 = await u.commit();
    await check('the second Commit asks nothing', () => !c2.asked || JSON.stringify(c2));
    const p = await u.press('git.push');
    await check('Push asks nothing and goes through', () => (!p.asked && !p.error) || JSON.stringify(p));
  }
  // what is on the server now
  const mine = k.branches().filter((b) => !branches0.includes(b));
  await check('one branch of its own on the server', () => mine.length === 1 || `new: ${mine.join(', ') || 'none'}`);
  const files = mine[0] ? k.branchFiles(mine[0]) : [];
  const want = ['src/math.js', file, ...(mode === 'manual' ? ['README.md'] : [])];
  await check('the branch has the work, all of it and nothing else', () => want.every((f) => files.includes(f)) && files.length === want.length || files.join(', '));
  const says = k.jira.comments.slice(posts0).filter((c) => c.key === key).map((c) => c.body).join('\n');
  if (!plain) await check(`the issue has a comment that says where its ${MR} is`, () => (host === 'azure' ? /pullrequest\/\d+/i : /merge_requests\/\d+/).test(says) || says.slice(0, 300) || 'no comment');
  await check('the agent of the settings did it', async () => {
    const i = await k.issue(key);
    const log = JSON.stringify(i.session ? (await k.session(i.session)).turns.map((t) => t.log) : i.log ?? '');
    const said = Object.values(NAMES).filter((x) => new RegExp(`${x} [\\d.]+ works`).test(log));
    return said.join() === NAMES[k.agent] || `${said.join(', ')} ${log.slice(0, 300)}`;
  });
  await check('on the chosen model', () => {
    const used = [...new Set(k.asked.slice(mark).map((a) => a.model))];
    return (model === 'auto' ? used.length === 1 : used.join() === model) || used.join(', ') || 'no request';
  });
  // the person's own folder
  const at = git(k.project, 'rev-parse', '--abbrev-ref', 'HEAD');
  if (place === 'project') await check('In project: the folder is on the work\'s branch', () => (mine.includes(at) && k.fileOf(file)?.includes(key)) || at);
  else await check('the person\'s folder is as it was', () => (at === 'main' && git(k.project, 'rev-parse', 'HEAD') === head0 && !git(k.project, 'status', '--porcelain')) || `${at} ${git(k.project, 'status', '--porcelain')}`);
  if (mode === 'manual') {
    const before = k.jira.comments.length;
    const words = await u.finish(key);
    await check('Finish says what it does', () => /closed here/.test(words) || words);
    // (one with an open merge request stands with those)
    const end = plain ? 'done' : 'mr';
    const r = await k.issueIn(key, [end, 'failed', 'paused'], 30_000);
    await check('Finish closes the work', () => r.state === end || `${r.state}: ${r.detail}`);
    await check('and the issue is told where the work is', () => k.jira.comments.slice(before).some((c) => c.key === key) || 'no comment');
  }
}
