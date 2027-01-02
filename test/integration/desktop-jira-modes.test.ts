import assert from 'node:assert/strict';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { brokenClaude, tmpProject } from '../helpers.js';
import { bare, ctl, fake, git, gitOf, handOn, home, idle, issue, lines, list, localProject, prompts, repoUrl, session, settled, svc, until, useJiraKit, view } from '../jira-modes-kit.js';
import { projectSlug } from '../../src/config.js';

/**
 * A Jira issue handed over with Run's window: where the work is done – a repository of the git
 * server and its branch, or an open project folder – and how: Auto (the agent does it unattended,
 * to the merge request) or Manual (a conversation with the person; the agent asks them; Create
 * merge request hands it on). The first note goes into the task; a note added while the agent
 * works reaches it at once, in the same conversation. Every case end to end: the scripted agent
 * on the mock models, a fake Jira and GitLab, real git repositories.
 */

useJiraKit();

describe('Jira: Run\'s window – where the work is done and how', () => {
  it('the window is filled: the open projects with their branch and remote, the repositories of the server, their branches (the default first)', async () => {
    fake.issues.push(issue('ABC-10', 'Look around', 'Nothing in it names a repository'));
    const local = localProject(bare);
    await svc.call('projects.add', { path: local });
    const l = await list(true);
    const row = l.issues.find((i) => i.key === 'ABC-10')!;
    assert.deepEqual([row.state, row.detail], ['assigned', 'assigned to you – Run hands it to Kurultay and asks where the work is done']);
    const place = (await svc.call('jira.place', { key: 'ABC-10' })) as { choice?: unknown; configured?: unknown; projects: Array<{ path: string; git: boolean; branch?: string; remote?: string }>; server: { kind: string; name: string; ready: boolean } };
    assert.equal(place.choice, undefined);
    assert.equal(place.configured, undefined, 'the settings name no repository for the project');
    assert.deepEqual(place.server, { kind: 'gitlab', name: 'GitLab', ready: true });
    const p = place.projects.find((x) => x.path === local)!;
    assert.deepEqual([p.git, p.branch, p.remote], [true, 'dev', repoUrl()]);
    const repos = (await svc.call('jira.repos', { search: '' })) as { repos: Array<{ path: string; url: string; defaultBranch?: string }> };
    assert.deepEqual(repos.repos.map((r) => [r.path, r.defaultBranch]), [['team/app', 'main'], ['team/other', 'master']]);
    assert.deepEqual(((await svc.call('jira.repos', { search: 'oth' })) as { repos: Array<{ path: string }> }).repos.map((r) => r.path), ['team/other'], 'looked for by a word');
    const br = (await svc.call('jira.branches', { repo: repoUrl() })) as { branches: string[]; default?: string };
    assert.deepEqual(br, { branches: ['main', 'dev'], default: 'main' });
    await assert.rejects(() => svc.call('jira.branches', { repo: join(home, 'no-such.git') }), /the branches of .* could not be read/);
    // what the window may not send
    await assert.rejects(() => svc.call('jira.run', { key: 'ABC-10', mode: 'manual' }), /choose where the work is done/);
    await assert.rejects(() => svc.call('jira.run', { key: 'ABC-10', source: { kind: 'git', repo: repoUrl() } }), /choose the branch/);
    await assert.rejects(() => svc.call('jira.run', { key: 'ABC-10', source: { kind: 'local', dir: tmpProject({ 'a.txt': 'x' }) } }), /is not a git repository/);
    await assert.rejects(() => svc.call('jira.run', { key: 'ABC-10', source: { kind: 'git', repo: repoUrl(), target: 'dev' }, mode: 'sometimes' }), /no such mode/);
    assert.equal((await list()).busy, false, 'nothing started');
  });
});

describe('Jira: Auto – by itself to the merge request', () => {
  it('the agent chosen for it is not on this computer: another one does the work and the log says so; with none at all the work says why, and nothing is sent', async () => {
    const own = svc as unknown as { runnable?: unknown };
    const why = 'Kurultay did not find Claude Code on this computer.';
    ctl.script = (user, step) => (/Nobody is watching this work/.test(user) ? [{ content: '', toolCall: { name: 'write_file', args: { path: 'src/other.js', content: 'export const other = 1;\n' } } }, { content: 'Done.' }][step] : undefined);
    assert.deepEqual(((await svc.call('settings.save', { values: { 'agents.jira': 'claude' } })) as { problems: string[] }).problems, []);
    const before = fake.mrs.length;
    try {
      for (const [key, agent] of [['ABC-90', 'qwen'], ['ABC-91', 'claude']] as const) {
        fake.issues.push(issue(key, 'Add another', 'Write src/other.js.'));
        own.runnable = () => ({ agent, missing: why });
        await svc.call('jira.run', { key, source: { kind: 'git', repo: repoUrl(), target: 'dev' }, mode: 'auto' });
        await idle();
        const v = await view(key);
        if (agent === 'qwen') {
          assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
          assert.ok(lines(v.log).includes(`Claude Code cannot be used on this computer – this work goes on with Qwen Code ${why}`), lines(v.log).join('\n'));
        } else {
          assert.equal(v.row.state, 'failed', JSON.stringify(v.row));
          assert.ok(JSON.stringify([v.row, v.log]).includes(why), JSON.stringify(v.row));
        }
      }
      assert.equal(fake.mrs.length, before + 1);
    } finally {
      delete own.runnable;
      await svc.call('settings.save', { values: { 'agents.jira': '' } });
    }
  });

  it('… and a Claude Code that is there and does not start is asked before the issue is begun with it: the reason is its own words', async () => {
    await svc.call('settings.save', { values: { 'agents.jira': 'claude' } });
    try {
      await brokenClaude('GLIBC_2.38 not found', async (reason) => {
        // (what it knows of the agent when it chooses the one that does the work)
        const own = svc as unknown as { runnable?: (id: string) => { missing?: string } };
        const { runnable } = own;
        const known: Array<string | undefined> = [];
        own.runnable = (id) => { const r = runnable!.call(svc, id); known.push(r.missing); return r; };
        fake.issues.push(issue('ABC-92', 'Add another', 'Write src/other.js.'));
        await svc.call('jira.run', { key: 'ABC-92', source: { kind: 'git', repo: repoUrl(), target: 'dev' }, mode: 'auto' });
        await idle();
        const v = await view('ABC-92');
        assert.equal(v.row.state, 'failed', JSON.stringify(v.row));
        assert.ok(String((v.row as { detail?: string }).detail).startsWith(reason.slice(0, 60)) || JSON.stringify([v.row, v.log]).includes(JSON.stringify(reason).slice(1, -1)), JSON.stringify([v.row, v.log]));
        assert.doesNotMatch(JSON.stringify([v.row, v.log]), /works on it, on/);
        assert.equal(known[0], reason);
        delete own.runnable;
      });
    } finally {
      await svc.call('settings.save', { values: { 'agents.jira': '' } });
    }
  });

  it('Git: the chosen repository and branch; the first note is in the task the agent starts with; the merge request goes to that branch', async () => {
    fake.issues.push(issue('ABC-11', 'Add a greeting', 'Write a greeting function.'));
    prompts.length = 0;
    ctl.script = (user, step) => (/Nobody is watching this work/.test(user) && step === 0 ? { content: '', toolCall: { name: 'write_file', args: { path: 'src/greet.js', content: 'export const greet = (n) => `Merhaba ${n}`;\n' } } } : undefined);
    // Settings › Git › Branch of a Jira issue: the branch Auto work pushes
    assert.deepEqual(((await svc.call('settings.save', { values: { 'gitlab.branchPrefix': 'feature/{key}-auto' } })) as { problems: string[] }).problems, []);
    await svc.call('jira.run', { key: 'ABC-11', source: { kind: 'git', repo: repoUrl(), target: 'dev' }, mode: 'auto', note: 'Greet in Turkish: Merhaba' });
    await idle();
    await svc.call('settings.save', { values: { 'gitlab.branchPrefix': '' } });
    // the task: the issue, then the note – one message, at the start
    const first = prompts.find((p) => /Nobody is watching this work/.test(p))!;
    assert.ok(first, prompts.join('\n---\n'));
    assert.ok(first.indexOf('ABC-11: Add a greeting') < first.indexOf('Note added by the user in Kurultay'), 'the issue, then the note');
    assert.match(first, /Note added by the user in Kurultay[^\n]*\nGreet in Turkish: Merhaba/);
    const v = await view('ABC-11');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    assert.deepEqual([v.mode, v.source?.kind, v.source?.target], ['auto', 'git', 'dev']);
    const mr = fake.mrs.at(-1)!;
    assert.equal(mr.target_branch, 'dev', 'to the branch chosen in the window');
    assert.equal(mr.source_branch, 'feature/ABC-11-auto');
    assert.equal(git(bare, 'show', `${mr.source_branch}:src/greet.js`), 'export const greet = (n) => `Merhaba ${n}`;');
    assert.equal(git(bare, 'show', `${mr.source_branch}:DEV.md`), 'dev', 'the branch starts from dev');
    // the note was worked on
    const goals = (await svc.call('goals.list', { key: 'ABC-11' })) as { goals: Array<{ text: string; state: string }> };
    assert.deepEqual(goals.goals.map((g) => [g.text, g.state]), [['Greet in Turkish: Merhaba', 'done']]);
    // the mode: the issue's own (on top of its Session tab) – not repeated in its details
    assert.equal(v.mode, 'auto');
    assert.equal(v.details.some((d) => d.k === 'Mode'), false);
    // the place is kept: the next Run (or the queue) goes on with it
    const place = (await svc.call('jira.place', { key: 'ABC-11' })) as { choice?: { source: { repo: string; target: string }; mode: string } };
    assert.deepEqual([place.choice?.source.repo, place.choice?.source.target, place.choice?.mode], [repoUrl(), 'dev', 'auto']);
    // another issue of the same Jira project: the window starts from it
    const sib = (await svc.call('jira.place', { key: 'ABC-10' })) as { sibling?: { source: { repo: string } } };
    assert.equal(sib.sibling?.source.repo, repoUrl());
  });

  it('a note added while the agent works reaches it at once: its turn is stopped, it goes on in the same conversation with the note', async () => {
    fake.issues.push(issue('ABC-12', 'Add a farewell', 'Write a farewell function.'));
    prompts.length = 0;
    let started = false;
    ctl.script = (user, step) => {
      if (/Nobody is watching this work/.test(user)) {
        if (step === 0) return { content: '', toolCall: { name: 'write_file', args: { path: 'src/bye.js', content: 'export const bye = () => "bye";\n' } } };
        // a long step: the note comes while it runs
        if (step === 1) {
          started = true;
          return { content: '', toolCall: { name: 'run_command', args: { command: 'node -e "setTimeout(() => {}, 20000)"' } } };
        }
        return { content: 'Done.' };
      }
      if (/added this while you work/.test(user) && step === 0) return { content: '', toolCall: { name: 'write_file', args: { path: 'src/bye.js', content: 'export const bye = () => "Hoşça kal";\n' } } };
      return undefined;
    };
    const t0 = Date.now();
    await svc.call('jira.run', { key: 'ABC-12', source: { kind: 'git', repo: repoUrl(), target: 'main' }, mode: 'auto' });
    await until(() => started, 60_000, 'the long step');
    await new Promise((r) => setTimeout(r, 300));
    await svc.call('goals.add', { key: 'ABC-12', text: 'Say goodbye in Turkish: Hoşça kal' });
    await idle();
    assert.ok(Date.now() - t0 < 19_000, 'the long step did not run to its end: the note stopped it');
    // the second turn of the same conversation: the note, as the next message
    const note = prompts.find((p) => /added this while you work/.test(p));
    assert.ok(note, prompts.join('\n---\n'));
    assert.match(note!, /^\[Kurultay\] The person who handed this issue over added this while you work – take it into account from now on and go on with the task/);
    assert.match(note!, /Say goodbye in Turkish: Hoşça kal/);
    assert.equal(prompts.filter((p) => /Nobody is watching this work/.test(p)).length, 1, 'not started over: one task, then the note');
    const v = await view('ABC-12');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    assert.ok(lines(v.log).some((l) => /new note while working – Say goodbye in Turkish/.test(l)));
    assert.ok(lines(v.log).some((l) => /handed to the agent now – it goes on with it in the same conversation/.test(l)));
    const mr = fake.mrs.at(-1)!;
    assert.equal(git(bare, 'show', `${mr.source_branch}:src/bye.js`), 'export const bye = () => "Hoşça kal";', 'the note was done');
    const goals = (await svc.call('goals.list', { key: 'ABC-12' })) as { goals: Array<{ state: string }> };
    assert.deepEqual(goals.goals.map((g) => g.state), ['done']);
    // in the conversation, as in a project: the issue, then the note as the next message; what it changed
    const conv = await session(v.session!);
    assert.equal(conv.turns.length, 2, conv.turns.map((t) => t.text.slice(0, 60)).join(' | '));
    assert.match(conv.turns[0].text, /^ABC-12/);
    assert.match(conv.turns[1].text, /Say goodbye in Turkish: Hoşça kal/);
    assert.ok(conv.turns[1].result?.files.some((f) => f.path === 'src/bye.js'), JSON.stringify(conv.turns[1].result));
    assert.equal(conv.running, false);
  });

  it('Local: a work tree of the person\'s repository – their folder, its branch and their own changes stay as they are; the branch from the one it is on, pushed to its origin, the merge request to it; Clean takes the work tree away', async () => {
    fake.issues.push(issue('ABC-13', 'Add a counter', 'Write a counter.'));
    const local = localProject(bare);
    await svc.call('projects.add', { path: local });
    ctl.script = (user, step) => (/Nobody is watching this work/.test(user) && step === 0 ? { content: '', toolCall: { name: 'write_file', args: { path: 'src/count.js', content: 'export let n = 0;\n' } } } : undefined);
    await svc.call('jira.run', { key: 'ABC-13', source: { kind: 'local', dir: local }, mode: 'auto' });
    await idle();
    const v = await view('ABC-13');
    assert.equal(v.row.state, 'mr', `${v.row.detail}\n${lines(v.log).join('\n')}`);
    // the person's folder: on its branch, with what they did not commit, nothing of the work in it
    assert.equal(git(local, 'rev-parse', '--abbrev-ref', 'HEAD'), 'dev');
    assert.equal(readFileSync(join(local, 'DEV.md'), 'utf8'), 'dev – my own unfinished words\n');
    assert.equal(readFileSync(join(local, 'mine.txt'), 'utf8'), 'my scratch\n');
    assert.deepEqual(git(local, 'status', '--porcelain').split('\n').map((l) => l.trim()).sort(), ['?? mine.txt', 'M DEV.md']);
    assert.ok(!existsSync(join(local, 'src', 'count.js')));
    // the work tree of its repository: the issue's branch from dev, one commit with the agent's file only
    const tree = (v.local as { tree: string }).tree;
    assert.ok(tree && existsSync(join(tree, 'src', 'count.js')), JSON.stringify(v.local));
    // the work done, the work tree let go of the branch: the person can check it out in their folder (an IDE)
    assert.equal(git(tree, 'rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD');
    const branch = git(local, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/kurultay/');
    assert.match(branch, /^kurultay\/ABC-13/);
    assert.equal(git(tree, 'rev-parse', `${branch}~1`), git(bare, 'rev-parse', 'dev'));
    assert.equal(git(tree, 'rev-parse', 'HEAD'), git(local, 'rev-parse', branch), 'the tree stands on the branch\'s commit');
    assert.deepEqual(git(tree, 'show', '--name-only', '--format=', 'HEAD').split('\n'), ['src/count.js']);
    assert.equal(git(local, 'rev-parse', branch), git(tree, 'rev-parse', 'HEAD'), 'the branch is in the person\'s repository');
    // a work tree of the person's repository: its git folder is theirs (paths compared as the disk has them – Windows has short names too)
    assert.equal(realpathSync.native(resolve(tree, git(tree, 'rev-parse', '--git-common-dir'))), realpathSync.native(join(local, '.git')));
    // pushed to its origin; the merge request to dev
    assert.equal(git(bare, 'rev-parse', branch), git(tree, 'rev-parse', 'HEAD'));
    const mr = fake.mrs.at(-1)!;
    assert.deepEqual([mr.source_branch, mr.target_branch], [branch, 'dev']);
    assert.ok(!existsSync(join(home, 'jira-work', 'app.git.issues', 'ABC-13')), 'no clone of Kurultay\'s');
    assert.ok(v.details.some((d) => d.k === 'Project' && /\(your repository – a work tree of its own\)$/.test(d.v)));
    // Auto's conversation: the issue's task, the agent's steps and its changes
    const sid = (await view('ABC-13')).session!;
    const conv = await session(sid);
    assert.equal(conv.jira?.key, 'ABC-13');
    assert.match(conv.turns[0].text, /^ABC-13/);
    assert.deepEqual(conv.turns[0].result?.files.map((f) => f.path), ['src/count.js']);
    assert.equal(conv.running, false);
    // the agent's own folder (its logs, sessions, caches) is not in the work tree it works on
    assert.ok(!existsSync(join(tree, '.kurultay', 'agents')), 'nothing of the agent in the work tree');
    const agentHome = join(home, 'agent-homes', projectSlug(tree));
    assert.ok(existsSync(agentHome), agentHome);
    // the person checks the branch out in their folder (as IntelliJ does) – git lets them – and back
    // (their own change put aside and back as it was: no line-end conversion of the runner's git on the way)
    git(local, '-c', 'core.autocrlf=false', 'stash', '-u', '-q');
    git(local, 'checkout', '-q', branch);
    assert.equal(git(local, 'rev-parse', '--abbrev-ref', 'HEAD'), branch);
    assert.ok(existsSync(join(local, 'src', 'count.js')), 'the work, to try in their own folder');
    git(local, 'checkout', '-q', 'dev');
    git(local, '-c', 'core.autocrlf=false', 'stash', 'pop', '-q');
    // Clean: the work tree goes (at once), the branch and the person's folder stay; the conversation goes with it
    const t0 = Date.now();
    const c = (await svc.call('jira.clean', { key: 'ABC-13' })) as { removed: string[] };
    assert.ok(Date.now() - t0 < 3000, 'Clean does not hold the app while files are deleted');
    assert.equal((await view('ABC-13')).session, undefined);
    await assert.rejects(() => session(sid));
    assert.ok(!existsSync(agentHome), 'the agent\'s folder for it goes too');
    assert.deepEqual(c.removed, [tree]);
    assert.ok(!existsSync(tree));
    assert.ok(!git(local, 'worktree', 'list').includes('ABC-13'));
    assert.equal(git(local, 'rev-parse', '--verify', branch).length, 40);
    assert.equal(readFileSync(join(local, 'DEV.md'), 'utf8'), 'dev – my own unfinished words\n');
  });
});

describe('Jira: Manual – a conversation with the person', () => {
  it('Git: the issue and its note open the conversation; the agent asks the person (nothing answers for them); they write more; Create merge request hands it on', async () => {
    fake.issues.push(issue('ABC-14', 'Add a title case helper', 'Write titleCase(s).'));
    prompts.length = 0;
    ctl.script = (user, step, last) => {
      if (/ABC-14: Add a title case helper/.test(user)) {
        if (step === 0) return { content: '', toolCall: { name: 'ask_user', args: { question: 'Should titleCase keep the small words lower case?' } } };
        if (step === 1) return { content: '', toolCall: { name: 'write_file', args: { path: 'src/title.js', content: `// answer: ${last.slice(0, 40)}\nexport const titleCase = (s) => s;\n` } } };
        return { content: 'titleCase is written.' };
      }
      if (/^Break now/.test(user)) return { status: 400, error: 'this model does not take it' };
      if (/^Also add a line about it to README\.md/.test(user) && step === 0) return { content: '', toolCall: { name: 'write_file', args: { path: 'README.md', content: '# app\n\ntitleCase(s) makes a title.\n' } } };
      return undefined;
    };
    await svc.call('jira.run', { key: 'ABC-14', source: { kind: 'git', repo: repoUrl(), target: 'main' }, mode: 'manual', note: 'Keep it short' });
    const sid = await until(async () => (await view('ABC-14')).session, 60_000, 'the conversation');
    let v = await view('ABC-14');
    assert.deepEqual([v.mode, v.row.state, v.manual], ['manual', 'running', true]);
    assert.ok(v.row.detail.length > 0);
    // the first message: the issue, then the note – not the unattended words
    const s0 = await until(async () => {
      const x = await session(sid);
      return x.ask ? x : undefined;
    }, 60_000, 'the agent\'s question').catch(async (e) => {
      throw new Error(`${(e as Error).message}: ${JSON.stringify(await session(sid)).slice(0, 3000)}`);
    });
    assert.match(s0.turns[0].text, /^ABC-14: Add a title case helper/);
    // the Jira work fetched the repository and made the work tree just before: the conversation does not fetch again
    assert.ok(!(s0.turns[0].log.stages.flatMap((x) => x.lines).some((l) => /git: fetching|submodule/i.test(l.what))), JSON.stringify(s0.turns[0].log.stages.flatMap((x) => x.lines.map((l) => l.what))));
    assert.match(s0.turns[0].text, /Note added by the user in Kurultay[^\n]*\nKeep it short/);
    assert.ok(!/Nobody is watching/.test(prompts.join('\n')), 'a person is watching');
    assert.equal(s0.ask!.questions[0].question.includes('Should titleCase keep the small words lower case?'), true);
    assert.equal(s0.jira?.key, 'ABC-14');
    // nobody answers for the person: it still waits
    await new Promise((r) => setTimeout(r, 1500));
    assert.ok((await session(sid)).ask, 'still asked');
    await assert.rejects(() => svc.call('jira.finish', { key: 'ABC-14' }), /the agent is working – wait for it to finish/);
    await assert.rejects(async () => (await gitOf('ABC-14')).call('git.commit', { message: 'feat: too early' }), /works in this folder now|nothing is staged/);
    await svc.call('sessions.reply', { id: sid, answers: ['Allow'] });
    await until(async () => !(await session(sid)).running, 60_000, 'the first turn');
    // the agent has finished its turn: it is the person's turn – not "running"
    v = await until(async () => ((await view('ABC-14')).row.state === 'yours' ? view('ABC-14') : undefined), 10_000, 'your turn');
    assert.match(v.row.detail, /your turn in its conversation/);
    assert.equal((await list(true)).issues.find((r) => r.key === 'ABC-14')?.state, 'yours');
    // a turn that fails (the model refuses the request): still the person's turn, and it says why
    await svc.call('sessions.send', { id: sid, text: 'Break now' });
    await until(async () => {
      const x = await session(sid);
      return !x.running && x.turns.length === 2 ? x : undefined;
    }, 60_000, 'the failed turn');
    v = await until(async () => {
      const x = await view('ABC-14');
      return x.row.state === 'yours' && /stopped/.test(x.row.detail) ? x : undefined;
    }, 10_000, 'why it stopped').catch(async (e) => {
      throw new Error(`${(e as Error).message}: ${JSON.stringify((await view('ABC-14')).row)} ${JSON.stringify((await session(sid)).turns.at(-1)?.result)}`);
    });
    assert.match(v.row.detail, /write to it to go on/);
    // the person writes more – a message of the conversation
    await svc.call('sessions.send', { id: sid, text: 'Also add a line about it to README.md' });
    await until(async () => {
      const x = await session(sid);
      return !x.running && x.turns.length === 3 ? x : undefined;
    }, 60_000, 'the second turn').catch(async (e) => {
      const x = await session(sid);
      throw new Error(`${(e as Error).message}: running ${x.running}; ${x.turns.map((t) => `${t.text.slice(0, 40)} → ${JSON.stringify(t.result)}`).join(' | ')}`);
    });
    const tree = (await session(sid)).project;
    assert.match(readFileSync(join(tree, 'README.md'), 'utf8'), /titleCase\(s\) makes a title/);
    assert.equal(fake.mrs.filter((m) => /ABC-14/.test(m.source_branch)).length, 0, 'nothing goes to the server before Create merge request');
    // the first Commit asks for the branch: the ready name is the one Settings › Git gives (kurultay/{key}) – any name git takes
    const panel = await gitOf('ABC-14');
    const files = (await panel.status()).files.map((f) => f.path);
    assert.deepEqual(files.sort(), ['README.md', 'src/title.js']);
    const q = await panel.commit(files, 'feat: add titleCase');
    assert.deepEqual([q.ok, q.ask?.name, q.ask?.on], [false, 'kurultay/ABC-14', 'main']);
    await assert.rejects(() => panel.commit(files, 'feat: add titleCase', { name: 'my branch' }), /git does not take the branch name "my branch"/);
    await assert.rejects(() => panel.commit(files, 'feat: add titleCase', { name: 'dev' }), /the server has a branch dev already|a branch dev is there already/);
    assert.equal((await view('ABC-14')).manual, true, 'a name refused: still with you');
    await handOn('ABC-14', { name: 'feature/ABC-14-title-case', message: 'feat: add titleCase' });
    assert.throws(() => git(bare, 'rev-parse', '--verify', '-q', 'refs/heads/kurultay/ABC-14'), 'the first name never went to the server');
    v = await view('ABC-14');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    const mr = fake.mrs.find((m) => /ABC-14/.test(m.source_branch))!;
    assert.equal(mr.source_branch, 'feature/ABC-14-title-case', 'pushed as the name given');
    assert.equal(mr.target_branch, 'main');
    assert.deepEqual(git(bare, 'show', '--name-only', '--format=', mr.source_branch).split('\n').sort(), ['README.md', 'src/title.js']);
    assert.ok(fake.comments.some((c) => c.key === 'ABC-14' && /opened a merge request/.test(c.body)));
    // the conversation stays with the issue
    assert.equal((await view('ABC-14')).session, sid);
    assert.deepEqual([(await panel.status()).flow.branch, (await panel.status()).flow.mr?.url], ['feature/ABC-14-title-case', v.row.mr]);
  });

  it('Local Manual: the person goes on with another job in their folder meanwhile – none of it goes into the issue; the watch and Run all waiting leave it alone; Stop keeps it, and Run goes on in the same conversation', async () => {
    fake.issues.push(issue('ABC-15', 'Add a slug helper', 'Write slug(s).'));
    const local = localProject(bare);
    await svc.call('projects.add', { path: local });
    ctl.script = (user, step) => {
      if (/ABC-15: Add a slug helper/.test(user) && step === 0) return { content: '', toolCall: { name: 'write_file', args: { path: 'src/slug.js', content: 'export const slug = (s) => s.toLowerCase();\n' } } };
      if (/^Use dashes/.test(user) && step === 0) return { content: '', toolCall: { name: 'write_file', args: { path: 'src/slug.js', content: 'export const slug = (s) => s.toLowerCase().replace(/ /g, "-");\n' } } };
      return undefined;
    };
    await svc.call('jira.run', { key: 'ABC-15', source: { kind: 'local', dir: local }, mode: 'manual' });
    const sid = await until(async () => (await view('ABC-15')).session, 60_000, 'the conversation');
    await until(async () => {
      const x = await session(sid);
      return !x.running && x.turns.length === 1 ? x : undefined;
    }, 60_000, 'the first turn');
    const tree = (await session(sid)).project;
    assert.notEqual(tree, local, 'a work tree of the repository, not the person\'s folder');
    // Manual: no branch while it is worked on – the tree stands on dev's commit, the branch comes at the first commit
    assert.equal(git(tree, 'rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD');
    assert.equal(git(tree, 'rev-parse', 'HEAD'), git(bare, 'rev-parse', 'dev'));
    assert.equal(git(local, 'for-each-ref', 'refs/heads/kurultay/'), '', 'no branch made in the person\'s repository');
    assert.equal(git(local, 'rev-parse', '--abbrev-ref', 'HEAD'), 'dev');
    // Change says the planned name (it is not made yet)
    {
      const st = await (await gitOf('ABC-15')).status();
      assert.deepEqual([st.files.length, st.flow.asks, st.flow.branch], [1, true, undefined], 'there is work to commit');
      assert.equal((await (await gitOf('ABC-15')).call('git.where')).ask?.name, 'kurultay/ABC-15');
    }
    // meanwhile the person does another job in their folder: a file, a commit on their branch – none of it goes into this issue
    writeFileSync(join(local, 'other-job.txt'), 'another job\n');
    git(local, 'add', 'other-job.txt');
    git(local, 'commit', '-qm', 'another job');
    writeFileSync(join(local, 'half-done.txt'), 'not committed\n');
    // stopped: it waits for its own Run
    assert.deepEqual(await svc.call('jira.stop', { key: 'ABC-14' }), { ok: false }, 'not running');
    await svc.call('jira.stop', { key: 'ABC-15' });
    await settled('ABC-15');
    assert.equal((await view('ABC-15')).row.state, 'paused');
    assert.equal((await view('ABC-15')).manual, false);
    assert.equal((await view('ABC-15')).session, sid);
    assert.equal((await session(sid)).turns.length, 1);
    // Run again (the window keeps the place): the same conversation
    await svc.call('jira.run', { key: 'ABC-15', source: { kind: 'local', dir: local }, mode: 'manual' });
    await until(async () => (await view('ABC-15')).manual, 60_000, 'manual again');
    assert.equal((await view('ABC-15')).session, sid, 'the same conversation');
    await svc.call('sessions.send', { id: sid, text: 'Use dashes for spaces' });
    await until(async () => {
      const x = await session(sid);
      return !x.running && x.turns.length === 2 ? x : undefined;
    }, 60_000, 'the second turn').catch(async (e) => {
      const x = await session(sid);
      throw new Error(`${(e as Error).message}: running ${x.running}; ${x.turns.map((t) => `${t.text.slice(0, 40)} → ${JSON.stringify(t.result)}`).join(' | ')}`);
    });
    await handOn('ABC-15');
    const v = await view('ABC-15');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    // the branch was made at the first commit; the tree let go of it again (the person may check it out)
    assert.equal(git(tree, 'rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD');
    const branch = git(local, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/kurultay/');
    assert.equal(branch, 'kurultay/ABC-15');
    assert.deepEqual(git(tree, 'show', '--name-only', '--format=', 'HEAD').split('\n'), ['src/slug.js'], 'only the issue\'s work');
    assert.match(git(tree, 'show', 'HEAD:src/slug.js'), /replace\(\/ \/g, "-"\)/);
    assert.equal(git(bare, 'rev-parse', `${branch}~1`), git(bare, 'rev-parse', 'dev'), 'from dev as it was – the person\'s commit is not in it');
    assert.equal(git(local, 'rev-parse', '--abbrev-ref', 'HEAD'), 'dev');
    assert.deepEqual(git(local, 'status', '--porcelain').split('\n').map((l) => l.trim()).sort(), ['?? half-done.txt', '?? mine.txt', 'M DEV.md'], 'the person\'s own work stays theirs');
    const mr = fake.mrs.find((m) => m.source_branch === branch)!;
    assert.equal(mr.target_branch, 'dev');
  });
});

describe('Jira: Manual – a turn that did not end well', () => {
  it('the agent stopped (its model refused): your turn, and why; Run again – with another agent – goes on with it in the same conversation', async () => {
    fake.issues.push(issue('ABC-21', 'Add a pad helper', 'Write pad(s, n).'));
    let refuse = true;
    ctl.script = (user, step) => {
      if (/ABC-21/.test(user) && refuse) return { status: 400, error: 'this model does not take it' };
      if (/ABC-21 where you stopped/.test(user) && step === 0) return { content: '', toolCall: { name: 'write_file', args: { path: 'src/pad.js', content: 'export const pad = (s, n) => s.padStart(n);\n' } } };
      return undefined;
    };
    await svc.call('jira.run', { key: 'ABC-21', source: { kind: 'git', repo: repoUrl(), target: 'main' }, mode: 'manual', agent: 'opencode' });
    const sid = await until(async () => (await view('ABC-21')).session, 60_000, 'the conversation');
    await until(async () => {
      const x = await session(sid);
      return !x.running && x.turns[0]?.result ? x : undefined;
    }, 60_000, 'the first turn');
    let v = await until(async () => {
      const x = await view('ABC-21');
      return x.row.state === 'yours' ? x : undefined;
    }, 10_000, 'your turn');
    assert.match(v.row.detail, /the agent stopped: .* – write to it to go on/);
    // Stop, then Run again with the other agent: the conversation goes on by itself, with that agent
    await svc.call('jira.stop', { key: 'ABC-21' });
    await settled('ABC-21');
    refuse = false;
    await svc.call('jira.run', { key: 'ABC-21', source: { kind: 'git', repo: repoUrl(), target: 'main' }, mode: 'manual', agent: 'qwen' });
    const s2 = await until(async () => {
      const x = await session(sid);
      return !x.running && x.turns.length === 2 && x.turns[1].result ? x : undefined;
    }, 60_000, 'the turn that goes on').catch(async (e) => {
      const x = await session(sid);
      throw new Error(`${(e as Error).message}: running ${x.running}; ${x.turns.map((t) => `${t.text.slice(0, 40)} → ${JSON.stringify(t.result)}`).join(' | ')}`);
    });
    assert.match(s2.turns[1].text, /Go on with ABC-21 where you stopped/);
    assert.equal(s2.agent?.id, 'qwen', 'the agent chosen at Run');
    assert.deepEqual(s2.turns[1].result?.files.map((f) => f.path), ['src/pad.js']);
    v = await view('ABC-21');
    assert.equal(v.row.state, 'yours');
    await svc.call('jira.stop', { key: 'ABC-21' });
    await settled('ABC-21');
  });
});

describe('Jira: several at once – Manual ones side by side, the queue one after another', () => {
  it('three Manual issues at once in the same repository (two from the server, one from the person\'s folder): each its own work tree and branch, they know of each other; the queue goes on by itself, one after another; every merge request has its own work only', async () => {
    for (const [k, t] of [['ABC-16', 'Add a min helper'], ['ABC-17', 'Add a max helper'], ['ABC-18', 'Add a sum helper'], ['ABC-19', 'Add a first queued file'], ['ABC-20', 'Add a second queued file']]) fake.issues.push(issue(k, t, `${t}.`));
    const local = localProject(bare);
    await svc.call('projects.add', { path: local });
    const file = (k: string) => `src/${k.toLowerCase()}.js`;
    ctl.script = (user, step) => {
      const k = /(ABC-1[6-9]|ABC-20)/.exec(user)?.[1];
      if (k && step === 0 && !/^Also /m.test(user)) return { content: '', toolCall: { name: 'write_file', args: { path: file(k), content: `export const name = '${k}';\n` } } };
      const also = /^Also for (ABC-\d+)$/m.exec(user)?.[1];
      if (also && step === 0) return { content: '', toolCall: { name: 'write_file', args: { path: file(also).replace('.js', '.test.js'), content: `// ${also}\n` } } };
      return undefined;
    };
    // three conversations at once
    await svc.call('jira.run', { key: 'ABC-16', source: { kind: 'git', repo: repoUrl(), target: 'main' }, mode: 'manual' });
    await svc.call('jira.run', { key: 'ABC-18', source: { kind: 'git', repo: repoUrl(), target: 'main' }, mode: 'manual' });
    await svc.call('jira.run', { key: 'ABC-17', source: { kind: 'local', dir: local }, mode: 'manual' });
    await assert.rejects(() => svc.call('jira.run', { key: 'ABC-16', source: { kind: 'git', repo: repoUrl(), target: 'main' }, mode: 'manual' }), /is being worked on with you/);
    // (not with a place either – Queue's window sends one: the queue would take it from the person)
    for (const source of [undefined, { kind: 'git', repo: repoUrl(), target: 'main' }]) await assert.rejects(() => svc.call('jira.queue.add', { key: 'ABC-16', source }), /worked on with you \(Manual\) – Run it; the queue does issues by themselves/);
    const keys = ['ABC-16', 'ABC-17', 'ABC-18'];
    const sids = await until(async () => {
      const vs = await Promise.all(keys.map((k) => view(k)));
      return vs.every((v) => v.manual && v.session) ? vs.map((v) => v.session!) : undefined;
    }, 60_000, 'three conversations');
    assert.equal(new Set(sids).size, 3);
    // each is with the agent, or – its first turn done – with the person
    for (const v of await Promise.all(keys.map((k) => view(k)))) assert.ok(['running', 'yours'].includes(v.row.state), v.row.state);
    // each in a work tree of its own, on a branch of its own
    const trees = await Promise.all(sids.map(async (id) => (await session(id)).project));
    assert.equal(new Set(trees).size, 3);
    assert.ok(!trees.includes(local));
    // Manual: no branch while they are worked on – each tree on the commit it started from; the branches come at the first commit
    for (const t of trees) assert.equal(git(t, 'rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD');
    const branches = keys.map((k) => `kurultay/${k}`);
    // they know of each other: the second one in the repository says so
    const logs = (await Promise.all(keys.map((k) => view(k)))).map((v) => lines(v.log).join('\n'));
    assert.ok(logs.some((l) => /(ABC-16|ABC-18) is worked on in this repository now too – this issue has a work tree and a branch of its own/.test(l)), logs.join('\n---\n'));
    // meanwhile the queue does two issues by itself, one after another
    const seen: string[] = [];
    let watching = true;
    const watch = (async () => {
      while (watching) {
        const q = (await svc.call('jira.queue')) as { running?: string };
        if (q.running && seen.at(-1) !== q.running) seen.push(q.running);
        const busy = (await list()).issues.filter((i) => ['ABC-19', 'ABC-20'].includes(i.key) && i.state === 'running').length;
        assert.ok(busy <= 1, 'never two of the queue at once');
        await new Promise((r) => setTimeout(r, 20));
      }
    })();
    for (const k of ['ABC-19', 'ABC-20']) await svc.call('jira.queue.add', { key: k, source: { kind: 'git', repo: repoUrl(), target: 'main' } });
    // the queue takes the place the issue names or was given: these two are given one in Run's window's way (auto)
    const q = await until(async () => {
      const x = (await svc.call('jira.queue')) as { items: unknown[]; history: Array<{ key: string; status: string }> };
      return !x.items.length && x.history.filter((h) => /ABC-19|ABC-20/.test(h.key)).length === 2 ? x : undefined;
    }, 120_000, 'the queue');
    watching = false;
    await watch;
    assert.deepEqual(seen, ['ABC-19', 'ABC-20'], 'one after another, in order');
    assert.deepEqual(q.history.slice(0, 2).map((h) => [h.key, h.status]), [['ABC-20', 'merge-request'], ['ABC-19', 'merge-request']]);
    // the conversations were not disturbed: all three still open; a message to each, at once
    for (const k of keys) assert.equal((await view(k)).manual, true);
    await until(async () => (await Promise.all(sids.map((id) => session(id)))).every((x) => !x.running), 60_000, 'the first turns');
    await Promise.all(keys.map((k, i) => svc.call('sessions.send', { id: sids[i], text: `Also for ${k}` })));
    await until(async () => (await Promise.all(sids.map((id) => session(id)))).every((x) => !x.running && x.turns.length === 2), 60_000, 'the second turns');
    // handed on all three at once: the pushes take turns, each merge request has its own work only
    await Promise.all(keys.map((k) => handOn(k)));
    await until(async () => (await Promise.all(keys.map((k) => view(k)))).every((v) => v.row.state === 'mr'), 120_000, 'three merge requests');
    for (const [i, k] of keys.entries()) {
      const mr = fake.mrs.find((m) => m.source_branch === branches[i])!;
      assert.ok(mr, `${k}: ${JSON.stringify(fake.mrs.map((m) => m.source_branch))}`);
      assert.equal(mr.target_branch, k === 'ABC-17' ? 'dev' : 'main');
      assert.deepEqual(git(bare, 'diff', '--name-only', `${k === 'ABC-17' ? 'dev' : 'main'}...${branches[i]}`).split('\n').sort(), [file(k), file(k).replace('.js', '.test.js')].sort(), `${k}: its own files only`);
      assert.equal(git(bare, 'rev-list', '--count', `${k === 'ABC-17' ? 'dev' : 'main'}..${branches[i]}`), '1');
    }
    assert.equal(git(local, 'rev-parse', '--abbrev-ref', 'HEAD'), 'dev', 'the person\'s folder stays on its branch');
  });
});
