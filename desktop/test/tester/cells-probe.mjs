// Small questions asked of one place of the app, each by a cell of its own.
import { FIXED, run, write } from './kit.mjs';
import { ui } from './ui.mjs';

export const setup = { settings: { agents: { permissions: 'auto' } } };
export const cells = () => [{
  name: 'Jira Manual: a message written while the merge request is still being made',
  features: ['jira.manual.handing-message'],
  own: true,
  run: async (k, check) => {
    const u = ui(k);
    const key = 'APP-900';
    k.jira.add(key, 'Toplama yanlış', 'add(2, 3) 5 olmalı. Düzelt ve testi çalıştır.');
    k.script = (o) => (o.user.includes(key) && o.step === 0 ? write('src/math.js', FIXED) : o.user.includes(key) && o.step === 1 ? run('npm test') : /README/.test(o.user) && o.step === 0 ? write('README.md', '# app\n\nYeni satır.\n') : undefined);
    await u.runIssue(key, { where: 'local', place: 'tree', mode: 'manual' });
    const sid = await k.until(async () => (await k.issue(key)).session, 'its conversation');
    await k.until(async () => { const x = await k.session(sid); return x.turns.length && !x.running; }, 'the first turn', 240_000);
    await k.sideTab('Git');
    await u.stage();
    await u.commit('new');
    // the server takes two seconds for the merge request; the person goes on writing meanwhile
    let held = 0;
    k.world.hooks.answer = async ({ method, url }) => { if (method === 'POST' && /merge_requests$/.test(url.split('?')[0])) { held++; await new Promise((r) => setTimeout(r, 2500)); } return undefined; };
    await u.gpanel().locator('[data-git-act="git.request"]').click();
    await k.until(() => held || undefined, 'the merge request asked for', 20_000);
    await k.sideTab('Session');
    await k.send('README dosyasına bir satır ekle.');
    await k.until(async () => k.asked.some((a) => /README/.test(a.user) && !a.user.includes(key) && a.step >= 1), 'the second message');
    await k.ended(sid);
    await new Promise((r) => setTimeout(r, 1500));
    await k.sideTab('Git');
    await check('Finish is there: the work is with the person again', async () => (await k.w.locator('aside.details').getByRole('button', { name: 'Finish', exact: true }).count()) === 1 || `no Finish; the issue is ${(await k.issue(key)).row.state}`);
  },
}];
