import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { asked, bare, ctl, fake, git, issue, lines, repoUrl, SECOND, session, settled, svc, THIRD, until, useJiraKit, useModels, view } from '../jira-modes-kit.js';
import { conversationOf, finishInfo, fromServer, say, turnsDone, write } from './jira-scenario-kit.js';

/**
 * Four Jira issues worked on at the same time on three models: one by itself (Auto – one at a time) and three with
 * the developer (Manual, beside it). Each work takes a model no other work uses while there is one; the fourth shares
 * the first model – so the first model does two works at once. Each work stays in its own work tree and branch, and
 * each ends in its own merge request.
 */

useJiraKit();

const KEYS = ['PAR-1', 'PAR-2', 'PAR-3', 'PAR-4'];
const fileOf = (key: string) => `src/${key.toLowerCase().replace('-', '')}.js`;

describe('Jira: four issues at once on three models', () => {
  it('one Auto and three Manual at the same time: three models one work each, the first model two; every work in its own tree, branch and merge request', async () => {
    // the server takes four requests at once (Settings › Models: parallel requests) – by default a server takes two,
    // and a third work waits for a free slot of it
    await useModels(['mock-coder-strong', SECOND, THIRD], (cfg) => (cfg.maxConcurrency = 4));
    for (const k of KEYS) fake.issues.push(issue(k, `Work ${k}`, `Write ${fileOf(k)}.`));
    // every work writes its file and is held there until the test lets them all go on
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    ctl.script = (user, step) => {
      const key = KEYS.find((k) => user.includes(`${k}: Work ${k}`));
      if (!key) return undefined;
      return [{ ...write(fileOf(key), `export const id = '${key}';\n`), after: gate }][step] ?? say(`${fileOf(key)} is written.`);
    };
    const modelOf = (key: string) => asked.find((a) => a.user.includes(`${key}: Work ${key}`))?.model;
    const started = (key: string) => until(() => modelOf(key), 30_000, `${key} at its model`).catch(async (e) => {
      const v = await view(key);
      const conv = v.session ? await session(v.session) : undefined;
      throw new Error(`${(e as Error).message}\n${JSON.stringify(conv?.turns.map((t) => [t.text.slice(0, 40), JSON.stringify(t.log).slice(0, 3000)]))}`);
    });
    const mark = asked.length;
    // the first by itself, then three with the developer – each started while the others work
    await svc.call('jira.run', { key: 'PAR-1', source: fromServer(repoUrl(), 'main'), mode: 'auto' });
    await started('PAR-1');
    for (const k of KEYS.slice(1)) {
      await svc.call('jira.run', { key: k, source: fromServer(repoUrl(), 'main'), mode: 'manual' });
      await started(k);
    }
    // all four at once: none has ended
    const views = await Promise.all(KEYS.map((k) => view(k)));
    assert.deepEqual(views.map((v) => v.row.state === 'running' || v.row.state === 'yours'), [true, true, true, true], JSON.stringify(views.map((v) => v.row.state)));
    const models = KEYS.map((k) => modelOf(k)!);
    // the first three: a model each, no two the same
    assert.equal(new Set(models.slice(0, 3)).size, 3, `the first three works: ${models.join(', ')}`);
    assert.deepEqual([...new Set(models)].sort(), ['mock-coder-strong', SECOND, THIRD].sort(), 'every model works');
    // the fourth: no model is free – it shares the first one; the first model does two works at once
    assert.equal(models[3], models[0], `the fourth work is on ${models[3]}, the first on ${models[0]}`);
    const count = new Map<string, number>();
    for (const m of models) count.set(m, (count.get(m) ?? 0) + 1);
    assert.deepEqual([...count.values()].sort(), [1, 1, 2]);
    // said in the fourth's log: its model works for another work too
    const log4 = lines((await view('PAR-4')).log).join('\n') + '\n' + JSON.stringify((await session(await conversationOf('PAR-4'))).turns[0].log);
    assert.match(log4, new RegExp(`${models[0]} also works for [^"\\n]*PAR-1`), log4.slice(0, 2000));
    // the sidebar: the first model in use by two works, the others by one
    const st = (await svc.call('status.get')) as { models: Array<{ name: string; usage: { by: string[] } }> };
    const by = new Map(st.models.map((m) => [m.name, m.usage.by.length]));
    assert.equal(by.get(models[0]), 2, JSON.stringify(st.models.map((m) => [m.name, m.usage.by])));
    for (const m of models.slice(1, 3)) assert.equal(by.get(m), 1);
    // every request of a work went to its own model only
    for (const k of KEYS) assert.deepEqual([...new Set(asked.slice(mark).filter((a) => a.user.includes(`${k}: Work ${k}`)).map((a) => a.model))], [modelOf(k)], k);

    // let them go on: the Auto one hands on by itself; each Manual one with Create merge request
    release();
    await settled('PAR-1');
    for (const k of KEYS.slice(1)) {
      const sid = await conversationOf(k);
      await turnsDone(sid, 1);
      const info = await finishInfo(k);
      assert.deepEqual(info.files.map((f) => f.path), [fileOf(k)], `${k}: only its own file`);
      await svc.call('jira.finish', { key: k, files: [fileOf(k)], message: info.message });
      await settled(k);
    }
    // four merge requests, each with its own branch and only its own file
    for (const k of KEYS) {
      const v = await view(k);
      assert.equal(v.row.state, 'mr', `${k}: ${lines(v.log).join('\n')}`);
      const mr = fake.mrs.find((m) => m.source_branch.includes(k));
      assert.ok(mr, `${k}: its merge request`);
      const files = git(bare, 'diff', '--name-only', `main...${mr!.source_branch}`).split('\n').filter(Boolean);
      assert.deepEqual(files, [fileOf(k)], `${k}: its branch has only its own change`);
      assert.equal(git(bare, 'show', `${mr!.source_branch}:${fileOf(k)}`), `export const id = '${k}';`);
    }
    assert.equal(new Set(fake.mrs.filter((m) => KEYS.some((k) => m.source_branch.includes(k))).map((m) => m.source_branch)).size, 4);
    // nothing of one work in another's tree
    for (const k of KEYS.slice(1)) {
      const root = (await session(await conversationOf(k))).project;
      for (const o of KEYS.filter((x) => x !== k)) assert.equal(existsSync(join(root, fileOf(o))), false, `${o}'s file in ${k}'s tree`);
      assert.equal(readFileSync(join(root, fileOf(k)), 'utf8'), `export const id = '${k}';\n`);
    }
  });
});
