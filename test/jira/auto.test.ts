import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { asked, bare, ctl, fake, git, issue, lines, localProject, prompts, repoUrl, SECOND, settled, svc, until, useJiraKit, useModels, view } from '../jira-modes-kit.js';
import { CONVENTIONAL, fromServer, noKurultay, onServer, say, write } from './jira-scenario-kit.js';

/**
 * Auto, from start to merge request: the developer adds a note to an issue before Kurultay takes it, hands it over
 * (Auto) and does not look again. What the agent was told, what was committed (and what not), the branch, the merge
 * request and the comment on the issue; a note added while it works; a model that does not answer in the middle;
 * the developer's folder all along.
 */

useJiraKit();

function gate() {
  let open!: () => void;
  const p = new Promise<void>((r) => (open = r));
  return { p, open };
}

describe('Jira Auto, start to merge request', () => {
  it('a note added before Kurultay takes the issue goes with it; one commit the Conventional Commits way with only the work\'s files; the merge request and the issue\'s comment say what was done', async () => {
    fake.issues.push(issue('ABC-80', 'Clamp negative values', 'clamp() must work for negative ranges too.'));
    // the developer reads the issue and adds a note – before anything runs
    await svc.call('jira.list', { refresh: true });
    await svc.call('goals.add', { key: 'ABC-80', text: 'Do not touch test.js – add test-negative.js instead' });
    ctl.script = (user, step) => {
      if (!/ABC-80: Clamp negative values/.test(user)) return undefined;
      return [
        write('src/mathutil.js', '// math utilities\nexport function clamp(value, min, max) {\n  return Math.min(Math.max(value, min), max);\n}\n'),
        write('test-negative.js', "import { clamp } from './src/mathutil.js';\nimport assert from 'node:assert';\nassert.strictEqual(clamp(-5, -10, -1), -5);\n"),
        // a throwaway check of its own: never committed
        write('repro.js', "console.log('checking')\n"),
      ][step] ?? say('clamp works for negative ranges; test-negative.js checks it.');
    };
    const first = prompts.length;
    await svc.call('jira.run', { key: 'ABC-80', source: fromServer(repoUrl(), 'main'), mode: 'auto' });
    await settled('ABC-80');
    const v = await view('ABC-80');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    // the agent was told the issue and the note, at once
    const task = prompts.slice(first).find((p) => /ABC-80: Clamp negative values/.test(p));
    assert.ok(task, 'the task');
    assert.match(task, /clamp\(\) must work for negative ranges too/);
    assert.match(task, /Do not touch test\.js – add test-negative\.js instead/);
    // the branch on the server: one commit, the Conventional Commits way, the issue in its body; only the work's files
    const branch = fake.mrs.find((m) => /ABC-80/.test(m.source_branch))?.source_branch;
    assert.ok(branch, 'a merge request of a branch of ABC-80');
    const on = onServer(branch, 'main');
    assert.equal(on.commits.length, 1, on.commits.join(' | '));
    assert.match(on.commits[0], CONVENTIONAL);
    assert.match(on.bodies[0], /^Refs: ABC-80$/m);
    assert.match(on.bodies[0], /Clamp negative values/);
    assert.deepEqual(on.files, ['src/mathutil.js', 'test-negative.js'], 'the throwaway check is not committed, test.js untouched');
    noKurultay(on.files, 'the commit');
    assert.equal(git(bare, 'show', `${branch}:test.js`), git(bare, 'show', 'main:test.js'));
    // the merge request: from the branch to main, named by the commit, with the issue and the files
    const mr = fake.mrs.find((m) => m.source_branch === branch)!;
    assert.equal(mr.target_branch, 'main');
    assert.equal(mr.title, on.commits[0]);
    assert.match(mr.description, /Clamp negative values/);
    assert.match(mr.description, /src\/mathutil\.js/);
    assert.match(mr.description, /test-negative\.js/);
    assert.doesNotMatch(mr.description, /repro\.js/);
    // the issue is told: the link, the branch, the files
    const c = fake.comments.filter((x) => x.key === 'ABC-80').map((x) => x.body).join('\n---\n');
    assert.match(c, /merge_requests\/\d+/);
    assert.match(c, new RegExp(branch.replace(/[/.]/g, '\\$&')));
    assert.match(c, /test-negative\.js/);
    assert.ok(lines(v.log).some((l) => /not committed – throwaway checks of the agent: repro\.js/.test(l)), lines(v.log).join('\n'));
    // the note was used: it stays on the issue, done – not given again to a later run
    assert.deepEqual(((await svc.call('goals.list', { key: 'ABC-80' })) as { goals: Array<{ text: string; state: string }> }).goals.map((g) => [g.text, g.state]), [['Do not touch test.js – add test-negative.js instead', 'done']]);
  });

  it('a note added while it works reaches it before the work is handed on; the model stops answering in the middle – the next one goes on; one merge request with all of it', async () => {
    await useModels(['mock-coder-strong', SECOND]);
    fake.issues.push(issue('ABC-81', 'Add two flags', 'Write flags/a.js.'));
    const held = gate();
    let down = false;
    ctl.script = (user, step, _last, model) => {
      if (down && model === 'mock-coder-strong') return { status: 503, error: 'the model server is overloaded' };
      if (/ABC-81: Add two flags/.test(user)) return [{ ...write('flags/a.js', 'export const A = true;\n'), after: held.p }][step] ?? say('flags/a.js is written.');
      if (/Also flags\/b\.js/.test(user)) return [write('flags/b.js', 'export const B = true;\n')][step] ?? say('flags/b.js is written too.');
      return undefined;
    };
    const mark = asked.length;
    await svc.call('jira.run', { key: 'ABC-81', source: fromServer(repoUrl(), 'main'), mode: 'auto' });
    await until(() => asked.slice(mark).some((a) => /ABC-81/.test(a.user)) || undefined, 60_000, 'the agent works');
    // while it works: a note – and from now on the first model does not answer
    await svc.call('goals.add', { key: 'ABC-81', text: 'Also flags/b.js with B = true' });
    down = true;
    held.open();
    await settled('ABC-81');
    const v = await view('ABC-81');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    const noteAsked = asked.slice(mark).filter((a) => /Also flags\/b\.js/.test(a.user)).map((a) => a.model);
    assert.ok(noteAsked.includes(SECOND), `the note's turn went on on the next model: ${noteAsked.join(', ')}`);
    const branch = fake.mrs.find((m) => /ABC-81/.test(m.source_branch))!.source_branch;
    const on = onServer(branch, 'main');
    assert.deepEqual(on.files, ['flags/a.js', 'flags/b.js'], 'the note\'s work is in the same merge request');
    assert.equal(on.commits.length, 1);
    assert.equal(fake.mrs.filter((m) => m.source_branch === branch).length, 1);
    await useModels(['mock-coder-strong']);
  });

  it('Local, in a work tree: the developer goes on in their folder meanwhile; the merge request goes to the folder\'s branch; after it the developer checks the branch out in their folder (their IDE) to try it', async () => {
    fake.issues.push(issue('ABC-82', 'Add a unit', 'Write src/unit.js.'));
    const local = localProject(bare);
    // (a name with letters beyond ASCII is one of the work's files as any)
    ctl.script = (user, step) => (/ABC-82: Add a unit/.test(user) ? [write('src/unit.js', "export const UNIT = 'mm';\n"), write('docs/Größe der Einheit.md', 'mm\n')][step] ?? say('src/unit.js is written.') : undefined);
    await svc.call('jira.run', { key: 'ABC-82', source: { kind: 'local', dir: local }, mode: 'auto' });
    await settled('ABC-82');
    const v = await view('ABC-82');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    // their folder: as it was – on dev, their changes there, none of the work
    assert.equal(git(local, 'rev-parse', '--abbrev-ref', 'HEAD'), 'dev');
    assert.ok(!existsSync(join(local, 'src', 'unit.js')));
    assert.equal(readFileSync(join(local, 'DEV.md'), 'utf8').replace(/\r\n/g, '\n'), 'dev – my own unfinished words\n');
    const branch = fake.mrs.find((m) => /ABC-82/.test(m.source_branch))!;
    assert.equal(branch.target_branch, 'dev', 'to the branch the folder was on');
    assert.deepEqual(onServer(branch.source_branch, 'dev').files, ['docs/Größe der Einheit.md', 'src/unit.js']);
    assert.ok(branch.description.includes('- docs/Größe der Einheit.md\n'), branch.description);
    // the developer tries it in their folder: their changes put aside, the branch checked out (git lets them: the work
    // tree let go of it), and back
    git(local, '-c', 'core.autocrlf=false', 'stash', '-u', '-q');
    git(local, 'checkout', '-q', branch.source_branch);
    assert.equal(readFileSync(join(local, 'src', 'unit.js'), 'utf8').replace(/\r\n/g, '\n'), "export const UNIT = 'mm';\n");
    git(local, 'checkout', '-q', 'dev');
    git(local, '-c', 'core.autocrlf=false', 'stash', 'pop', '-q');
    assert.deepEqual(git(local, 'status', '--porcelain').split('\n').map((l) => l.trim()).sort(), ['?? mine.txt', 'M DEV.md']);
  });
});
