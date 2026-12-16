/**
 * Works share a model: while the person works in a Project session, a Jira issue – Auto or Manual – runs with
 * the same agent on the same (only) model at the same time, and the other way round. Neither waits for the
 * other; each ends as it would alone: the session with its answer, the issue with its branch, commit and merge
 * request on the server.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { WorkLogSnapshot } from '../../src/desktop/worklog.js';
import { tmpProject } from '../helpers.js';
import { asked, bare, ctl, fake, git, idle, issue, repoUrl, session, settled, svc, until, useJiraKit, view } from '../jira-modes-kit.js';

useJiraKit();

const MODEL = 'mock-coder-strong';

function gate() {
  let open!: () => void;
  const p = new Promise<void>((r) => (open = r));
  return { p, open };
}
const write = (path: string, content: string) => ({ content: '', toolCall: { name: 'write_file', args: { path, content } } });
const src = () => ({ kind: 'git', repo: repoUrl(), target: 'main' });
const onServer = (branch: string) => ({
  commits: git(bare, 'log', '--format=%s%n%b', `main..${branch}`).split('\n').filter(Boolean),
  files: git(bare, 'diff', '--name-only', `main...${branch}`).split('\n').filter(Boolean).sort(),
});
const modelsOf = (re: RegExp) => [...new Set(asked.filter((a) => re.test(a.user)).map((a) => a.model))];
const steps = (log?: WorkLogSnapshot) => (log?.stages ?? []).flatMap((s) => s.lines);
const ended = (id: string) =>
  until(async () => {
    const x = (await session(id)) as Awaited<ReturnType<typeof session>> & { turns: Array<{ answer?: string; log: WorkLogSnapshot }> };
    return !x.running && x.turns.at(-1)?.result ? x : undefined;
  }, 60_000, 'the end of the session turn');
const mrOf = (key: string) => fake.mrs.filter((m) => m.source_branch === `kurultay/${key}`);

/** a Project session (the same agent as the Jira work) whose model answers when the test opens the gate */
async function projectSession(text: string, g?: { p: Promise<void> }, model = '') {
  const dir = tmpProject({ 'notes.txt': 'project\n' });
  const { id } = (await svc.call('sessions.start', { project: dir, text, ...(model ? { model } : {}) })) as { id: string };
  if (g) await until(() => asked.some((a) => a.user.includes(text)), 60_000, 'the session asks its model');
  return id;
}

describe('Project session and Jira Auto at once, the same agent and the only model', () => {
  it('the session works (its model answer pending): the Auto issue runs to its merge request on the same model meanwhile; then the session ends', async () => {
    fake.issues.push(issue('ABC-51', 'Shared auto', 'Write s51.txt.'));
    const g = gate();
    ctl.script = (user, step) => {
      if (user.includes('Project work 51')) return step === 0 ? { content: 'project answer 51', after: g.p } : undefined;
      if (/ABC-51: Shared auto/.test(user)) return step === 0 ? write('s51.txt', 'auto\n') : undefined;
      return undefined;
    };
    const sid = await projectSession('Project work 51', g);
    await svc.call('jira.run', { key: 'ABC-51', source: src(), mode: 'auto' });
    await idle();
    const v = await view('ABC-51');
    assert.equal(v.row.state, 'mr', v.row.detail);
    assert.equal((await session(sid)).running, true, 'the session still works – the issue did not wait for it');
    assert.deepEqual(modelsOf(/ABC-51/), [MODEL]);
    assert.deepEqual(modelsOf(/Project work 51/), [MODEL]);
    const on = onServer('kurultay/ABC-51');
    assert.deepEqual(on.files, ['s51.txt']);
    assert.ok(on.commits.some((c) => c === 'Refs: ABC-51'), on.commits.join(' | '));
    assert.equal(mrOf('ABC-51').length, 1);
    assert.equal(mrOf('ABC-51')[0].target_branch, 'main');
    g.open();
    const s = await ended(sid);
    assert.equal(s.turns[0].answer, 'project answer 51');
    assert.ok(!steps(s.turns[0].log).some((l) => /free model|comes first/.test(l.what)));
  });

  it('the Auto issue works (its model answer pending): a Project session on the same model answers meanwhile – also with that model chosen by name', async () => {
    fake.issues.push(issue('ABC-53', 'Auto first', 'Write s53.txt.'));
    const g = gate();
    ctl.script = (user, step) => {
      if (/ABC-53: Auto first/.test(user)) return step === 0 ? { ...write('s53.txt', 'auto\n'), after: g.p } : undefined;
      if (user.includes('Project work 53')) return { content: 'project answer 53' };
      return undefined;
    };
    await svc.call('jira.run', { key: 'ABC-53', source: src(), mode: 'auto' });
    await until(() => asked.some((a) => /ABC-53: Auto first/.test(a.user)), 60_000, 'the issue asks its model');
    // Auto and by name: both answered at once, the issue still working
    const auto = await projectSession('Project work 53 auto');
    const named = await projectSession('Project work 53 named', undefined, MODEL);
    for (const id of [auto, named]) {
      const s = await ended(id);
      assert.equal(s.turns[0].answer, 'project answer 53');
      const line = steps(s.turns[0].log).find((l) => l.k === 'model');
      assert.match(line?.what ?? '', new RegExp(`^works on ${MODEL} \\((your choice|the best model)\\)$`));
      assert.ok(line?.logs.some((x) => x === `${MODEL} also works for Jira ABC-53 – works share a model`), line?.logs.join(' | '));
    }
    assert.equal((await view('ABC-53')).row.state, 'running', 'the issue still works');
    assert.deepEqual(modelsOf(/Project work 53/), [MODEL]);
    // the picker: the Jira work's model can be chosen, and is told as the Jira work's
    const list = (await svc.call('models.list')) as { models: Array<{ name: string; jira?: string }> };
    assert.equal(list.models.find((m) => m.name === MODEL)?.jira, 'ABC-53');
    const extra = await projectSession('Project work 53 picked');
    await svc.call('sessions.setModel', { id: extra, model: MODEL });
    g.open();
    await idle();
    assert.equal((await view('ABC-53')).row.state, 'mr');
    assert.deepEqual(onServer('kurultay/ABC-53').files, ['s53.txt']);
    assert.equal(mrOf('ABC-53').length, 1);
    await ended(extra);
  });
});

describe('Project session and Jira Manual at once, the same agent and the only model', () => {
  it('the session works (its model answer pending): the Manual conversation does its turn on the same model and is handed on; then the session ends', async () => {
    fake.issues.push(issue('ABC-52', 'Shared manual', 'Write s52.txt.'));
    const g = gate();
    ctl.script = (user, step) => {
      if (user.includes('Project work 52')) return step === 0 ? { content: 'project answer 52', after: g.p } : undefined;
      if (/ABC-52: Shared manual/.test(user)) return step === 0 ? write('s52.txt', 'manual\n') : undefined;
      return undefined;
    };
    const sid = await projectSession('Project work 52', g);
    await svc.call('jira.run', { key: 'ABC-52', source: src(), mode: 'manual' });
    const jsid = await until(async () => (await view('ABC-52')).session, 60_000, 'the conversation');
    const turn = await ended(jsid);
    assert.equal(turn.turns.length, 1);
    assert.ok(!steps(turn.turns[0].log).some((l) => /free model|comes first/.test(l.what)), 'it did not wait');
    assert.equal((await session(sid)).running, true, 'the session still works');
    await svc.call('jira.finish', { key: 'ABC-52' });
    await settled('ABC-52');
    assert.deepEqual(modelsOf(/ABC-52/), [MODEL]);
    const on = onServer('kurultay/ABC-52');
    assert.deepEqual(on.files, ['s52.txt']);
    assert.ok(on.commits.some((c) => c === 'Refs: ABC-52'), on.commits.join(' | '));
    assert.equal(mrOf('ABC-52').length, 1);
    g.open();
    assert.equal((await ended(sid)).turns[0].answer, 'project answer 52');
  });

  it('three at once on one model: an Auto issue working, a Manual conversation and a Project session – each ends with its own work', async () => {
    fake.issues.push(issue('ABC-54', 'Three auto', 'Write t54.txt.'), issue('ABC-55', 'Three manual', 'Write t55.txt.'));
    const g = gate();
    ctl.script = (user, step) => {
      if (/ABC-54: Three auto/.test(user)) return step === 0 ? { ...write('t54.txt', 'auto\n'), after: g.p } : undefined;
      if (/ABC-55: Three manual/.test(user)) return step === 0 ? write('t55.txt', 'manual\n') : undefined;
      if (user.includes('Project work 54')) return { content: 'project answer 54' };
      return undefined;
    };
    await svc.call('jira.run', { key: 'ABC-54', source: src(), mode: 'auto' });
    await until(() => asked.some((a) => /ABC-54: Three auto/.test(a.user)), 60_000, 'the Auto issue asks its model');
    await svc.call('jira.run', { key: 'ABC-55', source: src(), mode: 'manual' });
    const sid = await projectSession('Project work 54');
    const jsid = await until(async () => (await view('ABC-55')).session, 60_000, 'the Manual conversation');
    await ended(jsid);
    assert.equal((await ended(sid)).turns[0].answer, 'project answer 54');
    assert.equal((await view('ABC-54')).row.state, 'running', 'the Auto issue still works');
    await svc.call('jira.finish', { key: 'ABC-55' });
    await settled('ABC-55');
    g.open();
    await idle();
    for (const [key, file] of [['ABC-54', 't54.txt'], ['ABC-55', 't55.txt']]) {
      assert.deepEqual(onServer(`kurultay/${key}`).files, [file], `${key}: only its own file`);
      assert.equal(mrOf(key).length, 1);
      assert.deepEqual(modelsOf(new RegExp(key)), [MODEL]);
    }
  });
});
