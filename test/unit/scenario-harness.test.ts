import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

type Harness = {
  verifyAfter: (v: { files?: Record<string, string>; run: string; timeoutMin?: number }, project: string, work: string, id: string) => { passed: boolean; reason?: string; tail: string; seconds: number };
  answerIfAsked: (svc: { call: (m: string, a: unknown) => Promise<unknown> }, method: string, args: unknown) => Promise<boolean>;
  messageDue: (step: { messageAfterAgentSec?: [number, string] }, agentAt: number | undefined, now: number, lines: Array<{ k: string; what?: string }>, running: boolean) => boolean;
  emptyDir: (dir: string) => void;
  prepareProject: (p: { fixture?: string; repo?: string; commit?: string }, key: string, work: string, fresh: boolean) => string;
  suggestedAnswers: (q: Array<{ question: string; multiSelect?: boolean; options?: Array<{ label: string; recommended?: boolean }> }>) => string[];
  stepAnswers: (q: Array<{ question: string; options?: Array<{ label: string; recommended?: boolean }> }>, mine: string | undefined) => { answers: string[]; used: boolean };
};
const load = async () => (await import(new URL('../../../scripts/scenarios.mjs', import.meta.url).href)) as Harness;
describe('scenario harness: the agent asks and nobody is there', () => {
  it('answers what a user who goes with the suggestion would: the recommended option(s), else the first, else let the agent decide (was: the run waited until its limit)', async () => {
    const h = await load();
    assert.deepEqual(
      h.suggestedAnswers([
        { question: 'one', options: [{ label: 'a' }, { label: 'b', recommended: true }] },
        { question: 'several', multiSelect: true, options: [{ label: 'x', recommended: true }, { label: 'y' }, { label: 'z', recommended: true }] },
        { question: 'one of several recommended', options: [{ label: 'p', recommended: true }, { label: 'q', recommended: true }] },
        { question: 'none recommended', options: [{ label: 'first' }, { label: 'second' }] },
        { question: 'no options', options: [] },
        { question: 'no options at all' },
      ]),
      ['b', 'x, z', 'p', 'first', 'You decide – go with what you think is best.', 'You decide – go with what you think is best.'],
    );
  });
});

describe('scenario harness: the step\'s own answer', () => {
  const permission = { question: 'The agent wants to run: grep x', options: [{ label: 'Allow' }, { label: 'Always allow' }, { label: 'Reject' }] };
  const plan = { question: 'The plan is ready – start the changes?', options: [{ label: 'Start the changes' }, { label: 'Keep planning' }] };
  it('is given to the question that offers it; a command asked before the plan gets the suggested answer and the plan still gets "Keep planning" (was: the command got it and was refused)', async () => {
    const h = await load();
    assert.deepEqual(h.stepAnswers([permission], 'Keep planning'), { answers: ['Allow'], used: false });
    assert.deepEqual(h.stepAnswers([plan], 'Keep planning'), { answers: ['Keep planning'], used: true });
    assert.deepEqual(h.stepAnswers([permission], 'Reject'), { answers: ['Reject'], used: true }, 'a refusal of a command still works');
  });
  it('is given to a question without options (the agent\'s own, answered in words); none: the suggested ones', async () => {
    const h = await load();
    assert.deepEqual(h.stepAnswers([{ question: 'Which file?' }], 'Reject'), { answers: ['Reject'], used: true });
    assert.deepEqual(h.stepAnswers([plan], undefined), { answers: ['Start the changes'], used: false });
  });
});

describe('scenario harness: a message while the agent works', () => {
  const step = { messageAfterAgentSec: [40, 'and the other column too'] as [number, string] };
  const started = [{ k: 'model', what: 'Qwen Code 0.29.10 works on it' }];
  it('is written as soon as the agent has taken its first steps – a fast agent was done before 40 s and the message never came while it worked', async () => {
    const h = await load();
    assert.equal(h.messageDue(step, 1000, 4000, started, true), false, 'not before the agent does anything');
    assert.equal(h.messageDue(step, 1000, 4000, [...started, { k: 'search', what: 'searching: Glob' }], true), false, 'one step is not yet work under way');
    assert.equal(h.messageDue(step, 1000, 6000, [...started, { k: 'search', what: 'searching: Glob' }, { k: 'read', what: 'reading a.java' }], true), true);
    assert.equal(h.messageDue(step, 1000, 42_000, started, true), true, 'or when the seconds are up');
  });
  it('is not written before the agent starts, after the turn ended, or by a step without one', async () => {
    const h = await load();
    const busy = [...started, { k: 'search' }, { k: 'edit' }];
    assert.equal(h.messageDue(step, undefined, 99_000, busy, true), false);
    assert.equal(h.messageDue(step, 1000, 99_000, busy, false), false);
    assert.equal(h.messageDue({}, 1000, 99_000, busy, true), false);
  });
});

describe('scenario harness: a question that is gone before the answer', () => {
  it('is no failure of the run – Goose\'s J8 failed when Stop took the question away between the look and the answer', async () => {
    const h = await load();
    const asked: string[] = [];
    const svc = (err?: Error) => ({ call: async (m: string) => { asked.push(m); if (err) throw err; return { ok: true }; } });
    assert.equal(await h.answerIfAsked(svc(), 'sessions.reply', {}), true);
    assert.equal(await h.answerIfAsked(svc(new Error('nothing waits for an answer')), 'sessions.reply', {}), false);
    await assert.rejects(h.answerIfAsked(svc(new Error('answer every question (2)')), 'sessions.reply', {}), /answer every question/);
    assert.deepEqual(asked, ['sessions.reply', 'sessions.reply', 'sessions.reply']);
  });
});

describe('scenario harness: the project checked with tests the agent did not see', () => {
  it('writes the hidden files to a folder of their own (HIDDEN) and runs the check in the project as the agent left it', async () => {
    const h = await load();
    const work = mkdtempSync(join(tmpdir(), 'k-verify-'));
    try {
      const project = join(work, 'proje klasörü');
      mkdirSync(project);
      writeFileSync(join(project, 'avg.js'), 'module.exports = (xs) => xs.reduce((a, b) => a + b, 0) / 8;\n');
      const v = { files: { 'gizli.js': `const avg = require(process.cwd() + '/avg.js');\nif (avg([10, 20, 30]) !== 20) { console.log('FAIL got ' + avg([10, 20, 30])); process.exit(1); }\nconsole.log('hidden tests passed');\n` }, run: 'node "$HIDDEN/gizli.js"' };
      const before = h.verifyAfter(v, project, work, 'X9');
      assert.equal(before.passed, false);
      assert.equal(before.reason, 'exit 1');
      assert.match(before.tail, /FAIL got 7\.5/);
      writeFileSync(join(project, 'avg.js'), 'module.exports = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;\n');
      const after = h.verifyAfter(v, project, work, 'X9');
      assert.equal(after.passed, true, after.tail);
      assert.match(after.tail, /hidden tests passed/);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});

describe('scenario harness: each scenario starts from the project of the catalog', () => {
  it('a fixture an earlier scenario changed is copied again (X1 fixed the bug the Jira scenarios ask for: they found nothing to do)', async () => {
    const h = await load();
    const work = mkdtempSync(join(tmpdir(), 'k-prep-'));
    try {
      const dir = h.prepareProject({ fixture: 'java-siparis' }, 'java-siparis', work, false);
      const kalem = join(dir, 'src', 'siparis', 'Kalem.java');
      const before = readFileSync(kalem, 'utf8');
      writeFileSync(kalem, 'fixed');
      writeFileSync(join(dir, 'Extra.java'), 'x');
      assert.equal(h.prepareProject({ fixture: 'java-siparis' }, 'java-siparis', work, false), dir);
      assert.equal(readFileSync(kalem, 'utf8'), before);
      assert.ok(!existsSync(join(dir, 'Extra.java')));
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it('a folder is emptied, not removed: on Windows a folder that is a process\'s working folder cannot be removed (EBUSY – every Jira and review scenario failed), its files can', async () => {
    const h = await load();
    const work = mkdtempSync(join(tmpdir(), 'k-prep-'));
    try {
      const dir = join(work, 'p');
      mkdirSync(join(dir, 'a', 'b'), { recursive: true });
      writeFileSync(join(dir, 'a', 'b', 'f.txt'), 'x');
      writeFileSync(join(dir, 'g.txt'), 'y');
      // the scenario runs with its working folder in it, as the agent of the last one may still have
      const was = process.cwd();
      process.chdir(dir);
      try {
        h.emptyDir(dir);
      } finally {
        process.chdir(was);
      }
      assert.deepEqual(readdirSync(dir), []);
      h.emptyDir(join(work, 'new'));
      assert.ok(existsSync(join(work, 'new')), 'a missing folder is made');
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it('a repository: its changes and new files are put back, what its setup installed (ignored by git) stays', async () => {
    const h = await load();
    const work = mkdtempSync(join(tmpdir(), 'k-prep-'));
    try {
      const up = join(work, 'up');
      mkdirSync(up);
      const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, encoding: 'utf8' });
      git(up, 'init', '-q');
      writeFileSync(join(up, 'a.txt'), 'a\n');
      writeFileSync(join(up, '.gitignore'), 'deps/\n');
      git(up, 'add', '-A');
      git(up, 'commit', '-qm', 'one');
      const p = { repo: pathToFileURL(up).href, commit: git(up, 'rev-parse', 'HEAD').trim() };
      const dir = h.prepareProject(p, 'r', work, false);
      mkdirSync(join(dir, 'deps'));
      writeFileSync(join(dir, 'deps', 'lib.txt'), 'installed');
      writeFileSync(join(dir, 'a.txt'), 'changed');
      writeFileSync(join(dir, 'new.txt'), 'new');
      assert.equal(h.prepareProject(p, 'r', work, false), dir);
      assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8').replace(/\r/g, ''), 'a\n', 'as committed (on Windows git may write CRLF)');
      assert.ok(!existsSync(join(dir, 'new.txt')));
      assert.equal(readFileSync(join(dir, 'deps', 'lib.txt'), 'utf8'), 'installed');
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
