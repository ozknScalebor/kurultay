// What a person does in the window, by its words: the Git panel, a Jira issue's Run window.
export const ui = (k) => {
  const { w } = k;
  const gpanel = () => w.locator('aside.details [data-git]');
  const branchAsk = () => w.locator('.modal.ask.branchask');
  const u = {
    gpanel, branchAsk,
    /** stage these files (all when none), the model writes the message */
    stage: async (paths) => {
      const gp = gpanel();
      await gp.locator('.gfile').first().waitFor({ timeout: 20_000 });
      if (!paths) await gp.getByRole('button', { name: 'Stage all' }).click();
      else for (const p of paths) await gp.getByLabel(`Stage ${p}`).check();
      await w.waitForFunction(() => /^Commit \d+ files?$/.test(document.querySelector('[data-git] .btn.primary')?.textContent ?? ''), null, { timeout: 15_000 });
      await gp.getByRole('button', { name: 'Write it with the agent' }).click();
      await w.waitForFunction(() => (document.querySelector('[data-git] textarea')?.value ?? '').trim().length > 0, null, { timeout: 30_000 });
    },
    /** Commit; `branch`: what the first commit's question gets ('new', 'stay' or a name). Says whether it was asked, and the name that stood there */
    commit: async (branch) => {
      const before = await gpanel().locator('.gcommit').count();
      await gpanel().locator('.btn.primary', { hasText: /^Commit/ }).click();
      const asked = await branchAsk().waitFor({ timeout: branch ? 10_000 : 1500 }).then(() => true, () => false);
      let name = '';
      if (asked) {
        const dlg = branchAsk();
        name = await dlg.getByRole('textbox').first().inputValue().catch(() => '');
        if (branch === 'stay') await dlg.locator('label.pick', { hasText: /^Stay on/ }).click();
        else if (branch && branch !== 'new') await dlg.getByRole('textbox').first().fill(branch);
        await dlg.getByRole('button', { name: 'Commit', exact: true }).click();
        await dlg.waitFor({ state: 'detached', timeout: 15_000 });
      }
      await w.waitForFunction((n) => document.querySelectorAll('[data-git] .gcommit').length > n || /Committed/.test(document.querySelector('[data-git] [role=status]')?.textContent ?? ''), before, { timeout: 20_000 });
      // (the list is there a moment before the panel's word of it: the next button waits for a new word)
      await w.waitForFunction(() => (document.querySelector('[data-git] [role=status]')?.textContent ?? '') || document.querySelector('[data-git] [role=alert]'), null, { timeout: 5000 }).catch(() => undefined);
      return { asked, name };
    },
    /** a button of the Git panel: there, on, and what it says */
    button: async (method) => {
      const b = gpanel().locator(`[data-git-act="${method}"]`);
      if (!(await b.count())) return { there: false };
      return { there: true, on: !(await b.isDisabled()), title: (await b.getAttribute('title')) ?? '', text: (await b.innerText()).trim() };
    },
    press: async (method, timeout = 60_000) => {
      const note0 = await w.evaluate(() => document.querySelector('[data-git] [role=status]')?.textContent ?? '');
      await gpanel().locator(`[data-git-act="${method}"]`).click();
      if (await branchAsk().waitFor({ timeout: 1000 }).then(() => true, () => false)) return { asked: true };
      await w.waitForFunction((n0) => {
        const s = document.querySelector('[data-git] [role=status]')?.textContent ?? '';
        const e = document.querySelector('[data-git] [role=alert]')?.textContent ?? '';
        return (s && s !== n0) || e;
      }, note0, { timeout });
      return { asked: false, ...(await w.evaluate(() => ({ note: document.querySelector('[data-git] [role=status]')?.textContent ?? '', error: document.querySelector('[data-git] [role=alert]')?.textContent ?? '' }))) };
    },
    /** Finish of a Jira work, with its question */
    finish: async (key) => {
      await w.locator('aside.details').getByRole('button', { name: 'Finish', exact: true }).click();
      const dlg = w.getByRole('alertdialog', { name: `Finish ${key}?` });
      await dlg.waitFor({ timeout: 10_000 });
      const words = await dlg.innerText();
      await dlg.getByRole('button', { name: 'Finish', exact: true }).click();
      await dlg.waitFor({ state: 'detached', timeout: 20_000 });
      return words;
    },
    /** Run's window of a Jira issue, from its own page */
    runIssue: async (key, { where, place, mode, note, repo, branch = 'main' }) => {
      await k.call('jira.list', { refresh: true });
      await k.go(`#/jira/${key}`);
      await w.locator('main aside.details [data-issue-part="actions"]').getByRole('button', { name: 'Run' }).click();
      const dlg = w.getByRole('dialog', { name: `Run ${key}` });
      await dlg.waitFor();
      await dlg.locator(`[data-where="${where}"]`).click();
      if (where === 'local') {
        await dlg.getByLabel('Project', { exact: true }).selectOption(k.project);
        await dlg.locator(`[data-place="${place}"]`).click();
      } else {
        // (no token for the server: its repositories are not listed, the address is typed)
        if (k.plain) await dlg.getByLabel('Look for a repository').fill(repo ?? k.host.repoUrl);
        await dlg.getByLabel('Branch', { exact: true }).locator('option', { hasText: branch }).first().waitFor({ state: 'attached', timeout: 30_000 });
      }
      await dlg.locator(`[data-mode="${mode}"]`).click();
      if (note) await dlg.getByLabel('First note').fill(note);
      await dlg.locator('[data-run]').click();
      await dlg.waitFor({ state: 'detached', timeout: 20_000 });
    },
  };
  return u;
};
