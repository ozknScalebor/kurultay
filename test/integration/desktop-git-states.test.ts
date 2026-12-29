import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { after, before, describe, it } from 'node:test';
import type { DesktopService } from '../../src/desktop/service.js';
import { desktopAgentKit, git, nodeCmd, runCmd, say, until, write, type DesktopAgentKit } from '../desktop-agent.js';
import { encodeText } from '../../src/util/encoding.js';

/**
 * A session in a project whose git is in the middle of something: a merge with a conflict, a rebase,
 * a folder full of files git does not know. The turn's changes, and Discard, stay its own; the user's
 * git state (the merge, the conflict, the index) is left exactly as it was.
 */

describe('a session while git is in the middle of something', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  before(async () => {
    kit = await desktopAgentKit('k-desktop-git-states');
    svc = kit.service();
  });
  after(async () => kit?.close());
  const ended = (id: string, turns = 1) => until(async () => {
    const s = await kit.session(svc, id);
    return !s.running && s.turns.length === turns ? s : undefined;
  }, 60_000, 'the end of the turn');

  it('a merge with a conflict: the turn changes its file, Discard puts it back; the merge, the conflict and the index stay', async () => {
    const root = kit.project({ 'a.txt': 'a\n', 'c.txt': 'base\n' });
    git(root, 'checkout', '-q', '-b', 'other');
    writeFileSync(join(root, 'c.txt'), 'theirs\n');
    git(root, 'commit', '-qam', 'theirs');
    git(root, 'checkout', '-q', '-');
    writeFileSync(join(root, 'c.txt'), 'ours\n');
    git(root, 'commit', '-qam', 'ours');
    assert.throws(() => git(root, 'merge', '-q', 'other'), 'the merge stops on the conflict');
    const before = git(root, 'status', '--porcelain');
    const conflict = readFileSync(join(root, 'c.txt'), 'utf8');
    assert.match(before, /^UU c\.txt/m);
    kit.script = ({ step }) => [write('a.txt', 'A\n'), say('done')][step];
    const { id } = (await svc.call('sessions.start', { project: root, text: 'change a.txt' })) as { id: string };
    const s = await ended(id);
    assert.equal(s.status, 'done', JSON.stringify(s.turns[0].result));
    assert.deepEqual(s.turns[0].result?.files.map((f) => f.path), ['a.txt']);
    await svc.call('sessions.discard', { id, mode: 'all' });
    assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'a\n');
    assert.equal(readFileSync(join(root, 'c.txt'), 'utf8'), conflict, 'the conflict as git left it');
    assert.equal(git(root, 'status', '--porcelain'), before, 'the merge and the index as they were');
    assert.ok(existsSync(join(root, '.git', 'MERGE_HEAD')), 'still merging');
  });

  it('thousands of files git does not know (an unignored node_modules): the turn shows only what it changed', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    for (let d = 0; d < 40; d++) {
      const dir = join(root, 'node_modules', `pkg${d}`);
      mkdirSync(dir, { recursive: true });
      for (let f = 0; f < 100; f++) writeFileSync(join(dir, `f${f}.js`), `module.exports = ${d * 100 + f};\n`);
    }
    kit.script = ({ step }) => [write('a.txt', 'A\n'), say('done')][step];
    const { id } = (await svc.call('sessions.start', { project: root, text: 'change a.txt' })) as { id: string };
    const s = await ended(id);
    assert.equal(s.status, 'done', JSON.stringify(s.turns[0].result));
    assert.deepEqual(s.turns[0].result?.files.map((f) => f.path), ['a.txt']);
    // (how fast: the record keeps them in one pack – agents-snapshot.test.ts; a time limit here only measured the runner)
  });

  it('a Turkish (Windows-1254) file the agent writes back as UTF-8: put back in its encoding, the log says so; Discard gives the very bytes back', async () => {
    const cp = (t: string) => encodeText(t, 'windows-1254');
    const text = '// Ödenecek tutar: ışık, şeker\r\nint oran = 1000;\r\n';
    const root = kit.project({ 'Fatura.java': 'x' });
    writeFileSync(join(root, 'Fatura.java'), cp(text));
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'cp1254');
    // what an agent whose tools read and write UTF-8 does: the letters become U+FFFD in the file
    kit.script = ({ step }) => [runCmd(nodeCmd("const fs=require('fs');const t=fs.readFileSync('Fatura.java','utf8');fs.writeFileSync('Fatura.java',t.replace('1000','100'),'utf8')")), say('done')][step];
    const { id } = (await svc.call('sessions.start', { project: root, text: 'fix the rate' })) as { id: string };
    await until(async () => (await kit.session(svc, id)).ask, 30_000, 'the command question');
    await svc.call('sessions.reply', { id, answers: ['Allow'] });
    const s = await ended(id);
    assert.deepEqual(readFileSync(join(root, 'Fatura.java')), cp(text.replace('1000', '100')), 'the letters and the encoding are back; the change stays');
    const lines = s.turns[0].log.stages.flatMap((x) => x.lines).map((l) => l.what);
    assert.ok(lines.includes('Fatura.java: the agent wrote it as UTF-8 – put back in its encoding (windows-1254)'), lines.join(' | '));
    await svc.call('sessions.discard', { id, mode: 'all' });
    assert.deepEqual(readFileSync(join(root, 'Fatura.java')), cp(text), 'Discard: the very bytes of before');
  });

  it('a Turkish file an edit step wrote as UTF-8: put back right after the step, so the agent goes on with the true letters', async () => {
    const cp = (x: string) => encodeText(x, 'windows-1254');
    const text = '// Ödenecek tutar: ışık, şeker\nint oran = 1000;\n';
    const root = kit.project({ 'Fatura.java': 'x' });
    writeFileSync(join(root, 'Fatura.java'), cp(text));
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'cp1254');
    // what the agent's edit tool writes: the letters it read as U+FFFD, the change it was asked for
    const seenAs = text.replace(/[^\x00-\x7f]/g, '\uFFFD').replace('1000', '100');
    kit.script = ({ step }) => [write('Fatura.java', seenAs), runCmd(nodeCmd("require('fs').copyFileSync('Fatura.java','seen.bin')")), say('done')][step];
    // putting it back reads the file as it was from git: slow, as on Windows, where the command once ran first
    const path = process.env.PATH;
    if (process.platform !== 'win32') {
      const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
      const bin = join(root, '..', `slow-git-${Date.now()}`);
      mkdirSync(bin);
      writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase "$*" in *cat-file*) sleep 1;; esac\nexec '${real}' "$@"\n`, { mode: 0o755 });
      process.env.PATH = `${bin}${delimiter}${path}`;
    }
    let s: Awaited<ReturnType<typeof ended>>;
    try {
      const { id } = (await svc.call('sessions.start', { project: root, text: 'fix the rate' })) as { id: string };
      // the next step of the agent (a command, here) asks once the file is back in its encoding – answered at once
      await until(async () => (await kit.session(svc, id)).ask, 30_000, 'the command question');
      assert.deepEqual(readFileSync(join(root, 'Fatura.java')), cp(text.replace('1000', '100')), 'back before the question');
      await svc.call('sessions.reply', { id, answers: ['Allow'] });
      s = await ended(id);
    } finally {
      process.env.PATH = path;
    }
    assert.deepEqual(readFileSync(join(root, 'seen.bin')), cp(text.replace('1000', '100')), 'what the agent saw after its edit: the true letters, in windows-1254');
    assert.deepEqual(readFileSync(join(root, 'Fatura.java')), cp(text.replace('1000', '100')));
    const lines = s.turns[0].log.stages.flatMap((x) => x.lines).map((l) => l.what);
    assert.equal(lines.filter((l) => l.startsWith('Fatura.java: the agent wrote it as UTF-8')).length, 1, lines.join(' | '));
  });

  it('View diff while the agent works: what it changed so far (the turn has no diff of its own yet); after the turn, the turn\'s', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    kit.script = ({ step }) => [write('a.txt', 'A\n'), runCmd(nodeCmd("require('fs').writeFileSync('b.txt','b')")), say('done')][step];
    const { id } = (await svc.call('sessions.start', { project: root, text: 'change a.txt' })) as { id: string };
    await until(async () => (await kit.session(svc, id)).ask, 30_000, 'the command question');
    const d = (await svc.call('sessions.diff', { id })) as { diff: string; live?: boolean };
    assert.equal(d.live, true);
    assert.match(d.diff, /^-a$/m);
    assert.match(d.diff, /^\+A$/m);
    // two looks at once and the turn's own record do not fight over the store
    const both = (await Promise.all([svc.call('sessions.diff', { id }), svc.call('sessions.diff', { id })])) as Array<{ diff: string }>;
    assert.equal(both[0].diff, d.diff);
    assert.equal(both[1].diff, d.diff);
    await svc.call('sessions.reply', { id, answers: ['Allow'] });
    await ended(id);
    const after = (await svc.call('sessions.diff', { id })) as { diff: string; live?: boolean };
    assert.equal(after.live, undefined);
    assert.match(after.diff, /b\.txt/);

    // the next turn: while it works, too, each turn's diff is its own – the first one's stays what it was
    kit.script = ({ step }) => [write('a.txt', 'AA\n'), runCmd(nodeCmd("require('fs').writeFileSync('c.txt','c')")), say('done')][step];
    await svc.call('sessions.send', { id, text: 'change a.txt again' });
    const now = await until(async () => { const s = await kit.session(svc, id); return s.ask && s.turns.length === 2 ? s : undefined; }, 30_000, 'the command question of the second turn');
    const of = async (turn?: string) => (await svc.call('sessions.diff', { id, turn })) as { diff: string; live?: boolean; turn?: string };
    const [one, two] = now!.turns.map((t: { id: string }) => t.id);
    assert.deepEqual(await of(one), { diff: after.diff, turn: one });
    for (const d2 of [await of(two), await of()]) assert.deepEqual([d2.live, /^-A$/m.test(d2.diff), /^\+AA$/m.test(d2.diff), /b\.txt/.test(d2.diff)], [true, true, true, false]);
    await svc.call('sessions.reply', { id, answers: ['Allow'] });
    await ended(id, 2);
    assert.deepEqual(await of(one), { diff: after.diff, turn: one });
    const last = await of(two);
    assert.deepEqual([last.turn, last.live, /c\.txt/.test(last.diff)], [two, undefined, true]);
    assert.deepEqual(await of(), last);
    assert.deepEqual(await of('none'), { diff: '' });
  });

  it('a file that cannot be written when Discard runs: the others go back, it is named, and the next Discard finishes', async () => {
    const root = kit.project({ 'a.txt': 'a\n', 'b.txt': 'b\n' });
    kit.script = ({ step }) => [write('a.txt', 'A\n'), write('b.txt', 'B\n'), say('done')][step];
    const { id } = (await svc.call('sessions.start', { project: root, text: 'change a.txt and b.txt' })) as { id: string };
    await ended(id);
    // a.txt cannot be written now (as a file another program holds open on Windows): a folder stands in its place
    rmSync(join(root, 'a.txt'));
    mkdirSync(join(root, 'a.txt'));
    await assert.rejects(svc.call('sessions.discard', { id, mode: 'all' }), /^Error: 1 file put back, but a\.txt \(E[A-Z]+: .*\) could not be written – close what has it open and press Discard again$/);
    assert.equal(readFileSync(join(root, 'b.txt'), 'utf8'), 'b\n', 'the other file is back');
    // it is let go: the next Discard finishes, asking nothing about the file already put back
    rmSync(join(root, 'a.txt'), { recursive: true });
    writeFileSync(join(root, 'a.txt'), 'A\n');
    const r = (await svc.call('sessions.discard', { id, mode: 'ask' })) as { ok: boolean; restored: string[] };
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'a\n');
  });
});
