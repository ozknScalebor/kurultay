import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { endless } from '../../src/agents/look-ups.js';
import { LOOKS, proves, reviewFlow, type FlowResult, type Said, type Verdict } from '../../src/desktop/review-flow.js';
import type { ReviewNote } from '../../src/desktop/review-notes.js';
import { judge, repeated } from '../../src/desktop/review-shared.js';
import type { ReviewComment } from '../../src/review/comment.js';
import { anchor, parseDiff } from '../../src/review/diff.js';
import { tmpProject } from '../helpers.js';

/** The steps of a review, with a reviewer that answers from a script: what it is asked, and what becomes of its answers. */

const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, encoding: 'utf8', maxBuffer: 1e8 });
const json = (v: unknown) => `\`\`\`json\n${JSON.stringify(v)}\n\`\`\``;
const isCheck = (t: string) => t.startsWith('You check the findings');
const isAgain = (t: string) => t.startsWith('[Kurultay] The findings were checked once more');
const isPlaces = (t: string) => t.startsWith('You check the places');
const idsOf = (t: string, kind: 'finding' | 'place') => (new RegExp(`Answer for every ${kind} \\(([^)]*)\\)`).exec(t)?.[1] ?? '').match(/[UF]\d+(?:\.\d+)?/g) ?? [];

interface Setup {
  base: Record<string, string>;
  change: Record<string, string | null>;
  /** the reviewer's answer; `find` is its review_comment tool */
  say(text: string, talk: { n: number; turn: number; find: (rc: Partial<ReviewComment> & { path: string; line: number }) => { ok: boolean; message: string } }): string | Promise<string>;
  language?: 'Turkish' | 'English';
  said?: Said[];
  notes?: () => ReviewNote[];
  /** the second conversation and those after it are opened only then */
  later?: () => boolean;
  signal?: AbortSignal;
}
interface Run { r: FlowResult; asked: Array<{ n: number; text: string; looks: number }>; findings: Map<string, ReviewComment>; verdicts: Map<string, Verdict>; phases: string[]; most: number }

async function flow(s: Setup): Promise<Run> {
  const root = tmpProject(s.base, { git: true, prefix: 'k-flow-' });
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'base');
  for (const [p, text] of Object.entries(s.change)) {
    if (text === null) git(root, 'rm', '-q', p);
    else {
      mkdirSync(dirname(join(root, p)), { recursive: true });
      writeFileSync(join(root, p), text);
    }
  }
  git(root, 'add', '-A');
  const files = parseDiff(git(root, 'diff', '--cached', '-M', '--unified=3', 'HEAD'));
  const asked: Run['asked'] = [];
  const findings = new Map<string, ReviewComment>();
  const verdicts = new Map<string, Verdict>();
  const phases: string[] = [];
  let take!: (rc: ReviewComment) => { ok: boolean; message: string };
  let talks = 0;
  let now = 0;
  let most = 0;
  const r = await reviewFlow(
    {
      root, role: 'ROLE', intro: 'INTRO', files, said: s.said, language: s.language ?? 'English', signal: s.signal ?? new AbortController().signal,
      before: async (p) => { try { return git(root, 'show', `HEAD:${p}`); } catch { return undefined; } },
      onComment: (rc, own) => {
        const f = files.find((x) => x.path === rc.path);
        if (!f || !anchor(f, rc.line)) return { ok: false, message: `line ${rc.line} is not of the change` };
        // (the same comment once more, now with a fix: the same finding)
        const had = rc.suggestion && [...findings].find(([, x]) => x.path === rc.path && x.line === rc.line && x.comment === rc.comment)?.[0];
        // (as both reviews do it)
        if (!had && repeated([...findings.values()].map((x) => ({ ...x, body: x.comment })), { ...rc, body: rc.comment }, own)) return { ok: false, there: true, message: 'You already gave this comment on this line.' };
        if (repeated(s.said ?? [], { ...rc, body: rc.comment }, own)) return { ok: false, there: `${rc.path}:${rc.line}`, message: 'This was already said in the review before.' };
        const id = had || `id${findings.size + 1}`;
        findings.set(id, rc);
        return { ok: true, id, message: 'Taken' };
      },
      onVerdict: (id, v) => { verdicts.set(id, v); },
      onPhase: (t) => { phases.push(t); },
    },
    {
      open: async (looks) => {
        const n = ++talks;
        let turn = 0;
        while (n > 1 && s.later && !s.later()) await new Promise((res) => setTimeout(res, 2));
        return {
          say: async (text) => {
            asked.push({ n, text, looks });
            most = Math.max(most, ++now);
            try {
              await new Promise((res) => setTimeout(res, 2));
              const said = await s.say(text, { n, turn: turn++, find: (rc) => take({ severity: 'major', comment: 'it is wrong', ...rc }) });
              return { text: said, stop: s.signal?.aborted ? 'cancelled' : 'end_turn' };
            } finally { now--; }
          },
        };
      },
      notes: s.notes ?? (() => []),
      onComment: (t) => { take = t; },
      title: () => 'Agent',
    },
  );
  return { r, asked, findings, verdicts, phases, most };
}
/** the answers of a reviewer that finds nothing wrong with places and findings */
const calm = (text: string): string | undefined => (isCheck(text) ? json({ findings: idsOf(text, 'finding').map((id) => ({ id, verdict: 'right' })) }) : isPlaces(text) ? json({ places: idsOf(text, 'place').map((id) => ({ id, answer: 'fine' })) }) : undefined);

const CALC = 'export function rate(a: number): number {\n  return a * 2;\n}\n';
const USE = 'import { rate } from "./calc";\n\nexport const tax = rate(3);\n';
const small = { base: { 'src/calc.ts': CALC, 'src/use.ts': USE }, change: { 'src/calc.ts': CALC.replace('a: number)', 'a: number, b: number)').replace('a * 2', 'a * b') } };
/** a change of many parts: `n` files of 150 new lines */
const long = (n: number, body = (i: number) => `export function f${i}(a: number) {\n${Array.from({ length: 147 }, (_, k) => `  a += ${k};`).join('\n')}\n  return a;\n}\n`) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`src/m${i}.ts`, body(i)]));

describe('a review, step by step: a small change', () => {
  it('goes in one conversation with its methods and the places that use them; each finding is checked in another one', async () => {
    const x = await flow({ ...small, say: (t, { find }) => {
      if (calm(t)) return calm(t)!;
      assert.equal(find({ path: 'src/calc.ts', line: 1, comment: 'the caller gives one argument' }).ok, true);
      return 'It multiplies by b.';
    } });
    assert.equal(x.r.status, 'done');
    assert.equal(x.r.summary, 'It multiplies by b.');
    assert.deepEqual(x.asked.map((a) => a.n), [1, 2]);
    const first = x.asked[0]!.text;
    assert.match(first, /^ROLE\n\nINTRO/);
    assert.match(first, /M1 rate \(signature changed\), src\/calc\.ts:1/);
    assert.match(first, /was: .*rate\(a: number\)[\s\S]*now: .*rate\(a: number, b: number\)/);
    assert.match(first, /U1: line 3[\s\S]*export const tax = rate\(3\);/);
    // the second look has the code and does not know who found it
    assert.match(x.asked[1]!.text, /F1, src\/calc\.ts:1: the caller gives one argument\nsrc\/calc\.ts\n/);
    assert.deepEqual([...x.verdicts], [['id1', { kind: 'right' }]]);
    assert.deepEqual(x.r.gaps, []);
  });

  it('a finding given once more with a fix is one finding, checked once and with its fix', async () => {
    const x = await flow({ ...small, say: (t, { find }) => {
      if (calm(t)) return calm(t)!;
      find({ path: 'src/calc.ts', line: 1, comment: 'a' });
      find({ path: 'src/calc.ts', line: 1, comment: 'b' });
      find({ path: 'src/calc.ts', line: 1, comment: 'a', suggestion: 'the fix' });
      return 'done';
    } });
    assert.deepEqual(idsOf(x.asked[1]!.text, 'finding'), ['F1', 'F2']);
    assert.match(x.asked[1]!.text, /F1, src\/calc\.ts:1: a\nSuggested in place of that line:\nthe fix\n/);
    assert.equal(x.verdicts.size, 2);
  });

  it('a finding is wrong only with a line of the code as proof (without one it is not certain); with no answer that can be read, asked twice, it stays as the review wrote it', async () => {
    const x = await flow({ ...small, say: (t, { find, turn }) => {
      if (!isCheck(t) && !/No answer came/.test(t)) {
        for (let i = 1; i <= 6; i++) find({ path: 'src/calc.ts', line: 1, comment: `c${i}` });
        return 'done';
      }
      if (turn) {
        assert.match(t, /No answer came for: F6\. .*a " or a \\ in code you quote there is written \\" or \\\\\.$/);
        return 'I do not know';
      }
      return json({ findings: [
        { id: 'F1', verdict: 'wrong', why: 'rate is called with 3 only', proof: { path: 'src/use.ts', line: 3, code: 'export const tax = rate(3);' } },
        { id: 'F2', verdict: 'wrong', why: 'no' },
        { id: 'F3', verdict: 'wrong', proof: { path: 'src/use.ts', line: 300 } },
        { id: 'F4', verdict: 'unsure', question: 'Can b be zero?' },
        { id: 'F5', verdict: 'wrong', same: 'F4' },
      ] });
    } });
    assert.deepEqual([...x.verdicts.values()], [{ kind: 'wrong', why: 'rate is called with 3 only' }, { kind: 'unsure' }, { kind: 'unsure' }, { kind: 'unsure', question: 'Can b be zero?' }, { kind: 'wrong', why: 'the same problem as src/calc.ts:1' }, { kind: 'right' }]);
  });

  it('an answer that is no JSON because of the code it quotes is read all the same, finding by finding; only one that cannot be read is asked for again', async () => {
    const lines = ['if (mode != "r") {', 'const re = /^\\d+\\s$/;', 'const opts = {"path": "a", "b": {"c": "d"}};', 'const s = `a', 'b`;'];
    const at = (id: string, line: number, code: string, why = 'mode, re, opts and s are set there') => `{"id": "${id}", "verdict": "wrong", "why": "${why}", "proof": {"path": "src/q.ts", "line": ${line}, "code": "${code}"}}`;
    const x = await flow({ ...small, change: { ...small.change, 'src/q.ts': `${lines.join('\n')}\n` }, say: (t, { find, turn }) => {
      if (!isCheck(t) && !/No answer came/.test(t)) {
        for (let i = 1; i <= 7; i++) find({ path: 'src/calc.ts', line: 1, comment: `c${i}` });
        return 'done';
      }
      if (turn) {
        assert.match(t, /No answer came for: F6\./);
        return '{"id": "F6", "verdict": "unsure", "question": "Is \\d meant?"}';
      }
      return `They are:\n\`\`\`json\n{"findings": [\n${[
        at('F1', 1, lines[0]!, 'mode is "r" or "w" here'),
        at('F2', 2, lines[1]!),
        at('F3', 3, lines[2]!),
        at('F4', 4, `${lines[3]}\n${lines[4]}`),
        '{"id": "F5", "verdict": "unsure", "question": "Is "w" given?"}',
        '{"id": "F6", "verdict" "wrong"}',
        '{"id": "F7", "verdict": "right"}',
      ].join(',\n')}\n]}\n\`\`\`\nThat is all of them.`;
    } });
    const why = 'mode, re, opts and s are set there';
    assert.deepEqual([...x.verdicts.values()], [{ kind: 'wrong', why: 'mode is "r" or "w" here' }, { kind: 'wrong', why }, { kind: 'wrong', why }, { kind: 'wrong', why }, { kind: 'unsure', question: 'Is "w" given?' }, { kind: 'unsure', question: 'Is \\d meant?' }, { kind: 'right' }]);
  });

  it('a proof outside the project, or on an empty line, proves nothing', async () => {
    const proofs = [{ path: '../../etc/passwd', line: 1 }, { path: '/etc/passwd', line: 1 }, { path: 'src/use.ts', line: 2 }];
    const x = await flow({ ...small, say: (t, { find }) => {
      if (isCheck(t)) return json({ findings: proofs.map((proof, i) => ({ id: `F${i + 1}`, verdict: 'wrong', proof })) });
      for (const [i] of proofs.entries()) find({ path: 'src/calc.ts', line: 1, comment: `c${i}` });
      return 'done';
    } });
    assert.deepEqual([...x.verdicts.values()].map((v) => v.kind), ['unsure', 'unsure', 'unsure']);
  });

  it('a true finding is not thrown out by a second look that names just any line: what it quotes stands there, and its reason speaks of it', async () => {
    const PY = 'STORES = {}\n\n\ndef mean(values):\n    total = 0\n    for i in range(1, len(values)):\n        total += values[i]\n    # every value is counted once\n    return total / len(values)\n\n\ndef remember(key, value, store={}):\n    if key is None:\n        return store\n    store[key] = value\n    return store\n';
    const run = async (answer: Record<string, unknown>, at = 6) => {
      const x = await flow({ base: { 'readme.txt': 'x\n' }, change: { 'tools/average.py': PY }, say: (t, { find }) => {
        if (isCheck(t)) return json({ findings: [{ id: 'F1', verdict: 'wrong', ...answer }] });
        if (!isAgain(t)) find({ path: 'tools/average.py', line: at, comment: at === 6 ? 'range(1, …) skips the first element' : 'the default store={} is shared by every call' });
        return 'It adds a mean.';
      } });
      return [...x.verdicts.values()][0]!.kind;
    };
    const path = 'tools/average.py';
    // the line the finding is about, with "it is meant so": it cannot vouch for itself
    assert.equal(await run({ why: 'range(1, len(values)) goes over all values', proof: { path, line: 6, code: 'for i in range(1, len(values)):' } }), 'unsure');
    assert.equal(await run({ why: 'store={} is a usual default in Python', proof: { path, line: 12, code: 'def remember(key, value, store={}):' } }, 12), 'unsure');
    // another line, and a reason that says nothing of it
    assert.equal(await run({ why: 'The code works as intended.', proof: { path, line: 7, code: 'total += values[i]' } }), 'unsure');
    assert.equal(await run({ why: '', proof: { path, line: 7, code: 'total += values[i]' } }), 'unsure');
    // a line that does not stand there, or only a comment
    assert.equal(await run({ why: 'values is walked from 0', proof: { path, line: 7, code: 'for i in range(0, len(values)):' } }), 'unsure');
    assert.equal(await run({ why: 'every value is counted once', proof: { path, line: 8, code: '# every value is counted once' } }), 'unsure');
    assert.equal(await run({ why: 'returns the store', proof: { path: 'tools/other.py', line: 1, code: 'return store' } }, 12), 'unsure');
  });

  it('a wrong finding goes: with the line that shows it, one or two beside where it was said to stand, and the reason goes with it', async () => {
    const CODE = 'export function mean(values: number[]): number {\n  if (values.length === 0) return 0;\n  let total = 0;\n  for (const v of values) total += v;\n  return total / values.length;\n}\n';
    const run = async (language: 'Turkish' | 'English', answer: Record<string, unknown>) => {
      const x = await flow({ ...small, language, change: { 'src/mean.ts': CODE }, say: (t, { find }) => {
        if (isCheck(t)) return json({ findings: [{ id: 'F1', verdict: 'wrong', ...answer }] });
        if (!isAgain(t)) find({ path: 'src/mean.ts', line: 5, comment: 'an empty list divides by zero' });
        return 'It adds a mean.';
      } });
      return [...x.verdicts.values()][0]!;
    };
    const proof = { path: 'src/mean.ts', line: 2, code: 'if (values.length === 0) return 0;' };
    assert.deepEqual(await run('English', { why: 'an empty values returns 0 before the division', proof }), { kind: 'wrong', why: 'an empty values returns 0 before the division' });
    assert.equal((await run('Turkish', { why: '`values` boşsa bölmeden önce 0 döner', proof: { ...proof, line: 3 } })).kind, 'wrong');
    // (with the number in front, as the lines are shown to it; and with no quote, the line itself)
    assert.equal((await run('Turkish', { why: 'values.length sıfırsa döner', proof: { ...proof, code: '   2  if (values.length === 0) return 0;' } })).kind, 'wrong');
    assert.equal((await run('English', { why: 'values.length is checked first', proof: { path: 'src\\mean.ts', line: 2 } })).kind, 'wrong');
  });

  it('what proves something: a name of the line in the reason, not a word every code has, not a part of another name', () => {
    const lines = ['int rate(int a) {', '  if (rows$ == null) return 0;', '  return a;', '}', 'String kind = "the value is never zero";'];
    assert.equal(proves(lines, { line: 2, code: '' }, 'rows$ null ise döner'), true);
    assert.equal(proves(lines, { line: 2, code: '' }, 'it does return null'), false);
    assert.equal(proves(lines, { line: 2, code: '' }, 'myrows$ is checked'), false);
    assert.equal(proves(lines, { line: 5, code: '' }, 'the value is never zero'), false);
    assert.equal(proves(lines, { line: 3, code: 'return a;' }, 'a person would see it'), false);
    assert.equal(proves(lines, { line: 900, code: 'if (rows$ == null) return 0;' }, 'rows$ is checked'), false);
  });

  it('… a text of one word is a name, too: a line of a JSON file, an include, a setting', () => {
    for (const [line, why, file = [line]] of [
      ['  "lodash": "^4.17.21",', 'package.json lists lodash in its dependencies', ['{', '  "lodash": "^4.17.21",', '}']],
      ['#include "total.h"', 'total.h declares it', ['#include "total.h"', 'int f() { return 1; }']],
      ['    "timeout": 30,', 'the timeout is 30 by default'],
      ['- name: "TIMEOUT"', 'TIMEOUT is set for every job'],
    ] as Array<[string, string, string[]?]>) {
      assert.equal(proves(file, { line: 1, code: line }, why), true, line);
      assert.equal(proves(file, { line: 1, code: line }, 'it works as intended'), false, line);
    }
    // … not in a note, and not what describes a method
    assert.equal(proves(['int a = 1; // "total" is set'], { line: 1, code: '' }, 'total is set'), false);
    assert.equal(proves(['def f():', '    """total"""'], { line: 2, code: '' }, 'total is right'), false);
  });

  it('the line the finding is about cannot vouch for itself, also when its number is off: it is the nearest one the finding speaks of', () => {
    const lines = ['total = sum(marks)', 'count = max(1, len(marks))', '', 'mean = total / count', 'return mean', '}'];
    const why = 'mean is total divided by count, count is at least 1';
    const proof = (n: number, line: number, comment = 'count may be 0: the division fails') => proves(lines, { line: n, code: lines[n - 1]!, of: { line, comment } }, why);
    for (const line of [4, 5, 6]) assert.deepEqual([proof(4, line), proof(2, line)], [false, true], `given for line ${line}`);
    // (one that names nothing near it: only the line it was given for)
    assert.deepEqual([proof(4, 5, 'an empty list fails'), proof(5, 5, 'an empty list fails')], [true, false]);
  });

  it('two findings that name each other as the same: one of them stays', async () => {
    const x = await flow({ ...small, say: (t, { find }) => {
      if (isCheck(t)) return json({ findings: [{ id: 'F1', verdict: 'wrong', same: 'F2' }, { id: 'F2', verdict: 'wrong', same: 'F1' }] });
      find({ path: 'src/calc.ts', line: 1, comment: 'a' });
      find({ path: 'src/calc.ts', line: 1, comment: 'b' });
      return 'done';
    } });
    assert.deepEqual([...x.verdicts.values()].map((v) => v.kind), ['right', 'wrong']);
  });

  it('findings close to each other, or to a comment that is on the change already, are asked about: one problem in other words is told once', async () => {
    const lines = Array.from({ length: 40 }, (_, i) => `export const v${i} = ${i};`).join('\n') + '\n';
    const x = await flow({
      base: { 'src/a.ts': 'x\n', 'src/b.ts': 'x\n' }, change: { 'src/a.ts': lines, 'src/b.ts': lines },
      said: [{ path: 'src/a.ts', line: 21, body: 'An empty list divides by zero.' }, { path: 'src/b.ts', line: 30, body: 'Far from everything.' }],
      say: (t, { find }) => {
        if (!isCheck(t)) {
          find({ path: 'src/a.ts', line: 3, comment: 'The connection is never closed.' });
          find({ path: 'src/a.ts', line: 5, comment: 'Every call leaks a handle, con stays open.' });
          find({ path: 'src/a.ts', line: 20, comment: 'Division by zero for no values.' });
          find({ path: 'src/a.ts', line: 38, comment: 'Alone.' });
          find({ path: 'src/b.ts', line: 3, comment: 'Alone in its file.' });
          return 'done';
        }
        // (as a small model answers: it says "right", and names the other one where it is asked)
        return json({ findings: idsOf(t, 'finding').map((id) => ({ id, verdict: 'right', same: new RegExp(`Is ${id} the same problem.*?"same": "(\\w+)"`).exec(t)?.[1] })) });
      },
    });
    const check = x.asked[1]!.text;
    assert.match(check, /^Close to it: F1 \(line 3\): "The connection is never closed\."\. Is F2 the same/m);
    assert.match(check, /^Close to it: S1 \(line 21, written there before\): "An empty list divides by zero\."\. Is F3 the same/m);
    assert.equal(check.match(/^Close to it/gm)!.length, 2, 'the others have nothing near them');
    assert.deepEqual([...x.verdicts.values()], [{ kind: 'right' }, { kind: 'wrong', why: 'the same problem as src/a.ts:3' }, { kind: 'wrong', why: 'the same problem was written before, at src/a.ts:21' }, { kind: 'right' }, { kind: 'right' }]);
  });

  it('what is not certain is not asked where Kurultay asked before or was answered: in the same method, close by; what the code shows is said all the same', async () => {
    const method = (n: string) => `export function ${n}(a: number[]) {\n${Array.from({ length: 18 }, (_, i) => `  use(a[${i}]);`).join('\n')}\n  return a;\n}\n`;
    const run = (said: Said[], verdict: Record<string, unknown> = { verdict: 'unsure', question: 'Is it meant?' }) => flow({
      base: { 'src/a.ts': 'x\n' }, change: { 'src/a.ts': method('one') + method('two') }, said,
      say: (t, { find }) => {
        if (isCheck(t)) return json({ findings: idsOf(t, 'finding').map((id) => ({ id, ...verdict })) });
        // (two of the first method, 13 and 5 lines from the comment, one of the second method beside it)
        for (const line of [2, 10, 23]) find({ path: 'src/a.ts', line, comment: `Nobody looks whether it is there (${line}).` });
        return 'done';
      },
    });
    const at = { path: 'src/a.ts', line: 15, body: 'May it be empty?' };
    const kinds = (x: Run) => [...x.verdicts.values()].map((v) => v.kind);
    const answered = { ...at, asked: true as const, answer: 'Not changed: it is meant so.' };
    const asked = await run([answered]);
    assert.match(asked.asked[1]!.text, /^Close to it: S1 \(line 15, written there before, answered: "Not changed: it is meant so\."\): "May it be empty\?"; F1 \(line 2\): "[^"]*"\. Is F2 the same problem as one of them[^\n]* Answer it for F2: "same": "S1" – the id of that one; about something else: "same": "no"\.$/m);
    assert.deepEqual([...asked.verdicts.values()], [{ kind: 'unsure', question: 'Is it meant?' }, { kind: 'wrong', why: 'this is talked about already in the comment at src/a.ts:15, so it is not asked once more' }, { kind: 'unsure', question: 'Is it meant?' }]);
    // a comment nobody answered, and that asks nothing; a finding the second look confirms
    assert.deepEqual(kinds(await run([at])), ['unsure', 'unsure', 'unsure']);
    assert.deepEqual(kinds(await run([{ ...at, asked: true }], { verdict: 'right' })), ['right', 'right', 'right']);
    // the second look says that it is about something else, or that it is that one
    const unsure = { verdict: 'unsure', question: 'Is it meant?' };
    for (const same of ['no', 'No, it is about the lock', 'none', false]) assert.deepEqual(kinds(await run([answered], { ...unsure, same })), ['unsure', 'unsure', 'unsure'], String(same));
    for (const same of ['', 'yes']) assert.deepEqual(kinds(await run([answered], { ...unsure, same })), ['unsure', 'wrong', 'unsure'], same);
    assert.deepEqual(kinds(await run([answered], { ...unsure, same: 'S1' })), ['unsure', 'wrong', 'wrong'], 'also from the method beside it');
    // it calls the finding wrong, and proves nothing: nobody asks there
    assert.deepEqual(kinds(await run([answered], { verdict: 'wrong', why: 'It works as intended.' })), ['unsure', 'unsure', 'unsure']);
    // its thread is closed: the question is not asked again, the problem is said when it is there
    const closed = { ...answered, settled: true as const };
    assert.deepEqual(kinds(await run([closed])), ['unsure', 'wrong', 'unsure']);
    assert.deepEqual(kinds(await run([closed], { verdict: 'right', same: 'S1' })), ['right', 'right', 'right']);
    // the closing word does not say that all is well where a question is open
    const summary = async (said: Said[]) => (await flow({ base: { 'src/a.ts': 'x\n' }, change: { 'src/a.ts': method('one') }, said, say: (t, { find }) => {
      if (isCheck(t)) return json([{ id: 'F1', ...unsure }]);
      find({ path: 'src/a.ts', line: 10, comment: 'Nobody looks whether it is there.' });
      return json([]);
    } })).r.summary;
    assert.match(await summary([{ ...at, asked: true }]), /^No new problem was found; what was written before still stands: src\/a\.ts:15\./);
    assert.match(await summary([closed]), /^No findings: the change looks sound\./);
  });

  it('outside of a method nothing is left out for what was asked close by: keys, statements and routes are about different things', async () => {
    const x = await flow({
      base: { 'app.yaml': 'x: 1\n' }, change: { 'app.yaml': Array.from({ length: 12 }, (_, i) => `key${i}: ${i}\n`).join('') },
      said: [{ path: 'app.yaml', line: 2, body: 'Is the tag latest meant?', asked: true, answer: 'Yes.' }],
      say: (t, { find }) => {
        if (isCheck(t)) return json([{ id: 'F1', verdict: 'unsure', question: 'Is it meant?' }]);
        find({ path: 'app.yaml', line: 6, comment: 'The test talks to the production database.' });
        return 'done';
      },
    });
    assert.deepEqual([...x.verdicts.values()].map((v) => v.kind), ['unsure']);
  });

  it('the same mistake at two places close to each other is two findings, given with the tool or as text; the second look is asked, and with no answer from it both stay', async () => {
    const lines = Array.from({ length: 20 }, (_, i) => `db.query("${i}" + x);`).join('\n') + '\n';
    const comment = 'SQL injection: the value is put into the query as text; pass it as a parameter to the call.';
    const run = (tool: boolean, look: () => string) => flow({ base: { 'src/a.ts': 'x\n' }, change: { 'src/a.ts': lines }, say: (t, { find }) => {
      if (isCheck(t) || /No answer came/.test(t)) return look();
      if (tool) for (const line of [4, 11]) assert.equal(find({ path: 'src/a.ts', line, comment }).ok, true);
      return tool ? 'Two queries.' : `Two queries.\n${json([4, 11, 11].map((line) => ({ path: 'src/a.ts', line, severity: 'blocker', comment })))}`;
    } });
    for (const x of [await run(true, () => json([{ id: 'F1', verdict: 'right' }, { id: 'F2', verdict: 'right' }])), await run(false, () => 'I do not know.'), await run(false, () => { throw new Error('connection refused'); })]) {
      assert.deepEqual([...x.findings.values()].map((f) => f.line), [4, 11]);
      assert.deepEqual([...x.verdicts.values()].map((v) => v.kind), ['right', 'right']);
      assert.match(x.asked[1]!.text, /^Close to it: F1 \(line 4\): "SQL injection[^"]*"\. Is F2 the same problem as one of them, in other words – not the same mistake at another place\?/m);
      assert.equal(x.r.summary, 'Two queries.');
    }
  });

  it('no answer from the second look: word for word what stands on the change already, some lines away, is left out with the reason; anything else stays', async () => {
    const lines = Array.from({ length: 60 }, (_, i) => `export const v${i} = ${i};`).join('\n') + '\n';
    const body = 'An empty list divides by zero: the number of the values is the divisor, and nothing looks whether it is 0.';
    const x = await flow({ base: { 'src/a.ts': 'x\n' }, change: { 'src/a.ts': lines }, said: [{ path: 'src/a.ts', line: 20, body }], say: (t, { find }) => {
      if (isCheck(t)) throw new Error('connection refused');
      find({ path: 'src/a.ts', line: 22, comment: body.replace(': ', ':  ') });
      // (it begins with the same 80 characters; and one too far away)
      find({ path: 'src/a.ts', line: 24, comment: `${body.slice(0, 90)} – here it is the rate.` });
      find({ path: 'src/a.ts', line: 40, comment: body });
      return 'It adds numbers.';
    } });
    assert.deepEqual([...x.verdicts.values()], [{ kind: 'wrong', why: 'the same problem was written before, at src/a.ts:20' }, { kind: 'right' }, { kind: 'right' }]);
  });

  it('a finding given as text that has no line to stand on is read under the closing word; one that is there already is not', async () => {
    const x = await flow({ ...small, say: (t) => calm(t) ?? `It multiplies by b.\n${json([
      { path: 'src/calc.ts', line: 1, severity: 'major', comment: 'b is not given.' },
      { path: 'src/calc.ts', line: 1, severity: 'major', comment: 'b is not given.' },
      { path: 'src/other.ts', line: 7, severity: 'major', comment: 'It calls rate\nwith one value.' },
      { path: 'src/other.ts', line: 7, severity: 'major', comment: 'It calls rate with one value.' },
      { file: 'README.md', line: 'all', body: 'It does not say what b is.' },
      { path: 'src/calc.ts', line: 1 },
    ])}` });
    assert.deepEqual([...x.findings.values()].map((f) => f.comment), ['b is not given.']);
    assert.equal(x.r.summary, 'It multiplies by b.\n\nFindings with no line of the change to stand on:\n- src/other.ts:7: It calls rate with one value.\n- README.md:all: It does not say what b is.\n- {"path":"src/calc.ts","line":1}');
  });

  it('… its text is read under another name, too; one without a text is shown as it is – and nobody says that all is well then', async () => {
    const run = (list: unknown) => flow({ ...small, say: (t) => calm(t) ?? json(list) });
    for (const key of ['message', 'description', 'issue', 'text']) {
      const x = await run([{ path: 'src/calc.ts', line: 1, severity: 'blocker', [key]: 'b is not given.' }]);
      assert.deepEqual([...x.findings.values()].map((f) => `${f.severity} ${f.comment}`), ['blocker b is not given.'], key);
      assert.equal(x.r.summary, '');
    }
    const odd = await run({ findings: [{ path: 'src/calc.ts', line: 1, severity: 'blocker', problem: 'b is not given.' }] });
    assert.equal(odd.r.summary, 'Findings with no line of the change to stand on:\n- {"path":"src/calc.ts","line":1,"severity":"blocker","problem":"b is not given."}');
    assert.equal((await run([{ problem: 'b is not given.' }])).r.summary, '');
    assert.equal((await run([])).r.summary, 'No findings: the change looks sound.');
  });

  it('two wrong findings that name each other as the same: both go when the first is proved wrong, too', async () => {
    const wrong = { verdict: 'wrong', why: 'rate is called with 3 only', proof: { path: 'src/use.ts', line: 3, code: 'export const tax = rate(3);' } };
    const x = await flow({ ...small, say: (t, { find }) => {
      if (isCheck(t)) return json({ findings: [{ id: 'F1', ...wrong, same: 'F2' }, { id: 'F2', ...wrong, same: 'F1' }] });
      for (const comment of ['b is missing', 'b is not given']) if (!isAgain(t)) find({ path: 'src/calc.ts', line: 1, comment });
      return 'done';
    } });
    assert.deepEqual([...x.verdicts.values()], [{ kind: 'wrong', why: 'rate is called with 3 only' }, { kind: 'wrong', why: 'the same problem as src/calc.ts:1' }]);
  });

  it('three findings that name each other in a ring: one of them stays', async () => {
    const x = await flow({ ...small, say: (t, { find }) => {
      if (isCheck(t)) return json({ findings: [{ id: 'F1', verdict: 'wrong', same: 'F3' }, { id: 'F2', verdict: 'wrong', same: 'F1' }, { id: 'F3', verdict: 'wrong', same: 'F2' }] });
      for (const comment of ['a', 'b', 'c']) find({ path: 'src/calc.ts', line: 1, comment });
      return 'done';
    } });
    assert.deepEqual([...x.verdicts.values()].map((v) => v.kind), ['right', 'wrong', 'wrong']);
  });

  it('more than eight findings are checked in several conversations, two at a time', async () => {
    const x = await flow({ ...small, say: (t, { find }) => {
      if (calm(t)) return calm(t)!;
      for (let i = 0; i < 20; i++) find({ path: 'src/calc.ts', line: 1, comment: `c${i}` });
      return 'done';
    } });
    assert.deepEqual(x.asked.slice(1).map((a) => idsOf(a.text, 'finding').length), [8, 8, 4]);
    assert.equal(x.verdicts.size, 20);
    assert.equal(x.most, 2);
  });

  it('generated files are named, not reviewed; a change of nothing else opens no conversation', async () => {
    const lock = (n: number) => `{\n${`  "a": ${n},\n`.repeat(30)}}\n`;
    const one = await flow({ base: { ...small.base, 'package-lock.json': lock(1) }, change: { ...small.change, 'package-lock.json': lock(2) }, say: (t) => calm(t) ?? 'fine' });
    assert.deepEqual(one.r.gaps, ['package-lock.json: generated file, not reviewed']);
    assert.ok(!one.asked[0]!.text.includes('### package-lock.json'));
    const only = await flow({ base: { 'package-lock.json': lock(1) }, change: { 'package-lock.json': lock(2) }, say: () => 'x' });
    assert.equal(only.asked.length, 0);
    assert.equal(only.r.summary, 'The change has only generated files, there is no code to review.');
  });

  it('a new method nobody uses is named in the summary; one that is used is not', async () => {
    const x = await flow({ base: small.base, language: 'Turkish', change: { 'src/new.ts': 'export function lonely(a: number) {\n  return a;\n}\nexport function known() {\n  return 1;\n}\n', 'src/use.ts': `${USE}known();\n` }, say: (t) => calm(t) ?? 'Tamam.' });
    assert.equal(x.r.summary, 'Tamam.\n\nProjede kullanıldığı yer bulunamayan yeni metotlar: `lonely` (src/new.ts:1)');
  });

  it('says nothing at first: asked again; nothing again: the review failed with the reason', async () => {
    const twice = await flow({ ...small, say: (t, { turn }) => (turn ? 'Now I looked.' : '') });
    assert.equal(twice.r.summary, 'Now I looked.');
    const never = await flow({ ...small, say: () => '' });
    assert.equal(never.r.status, 'failed');
    assert.match(never.r.error!, /ended without a word/);
  });
});

describe('a review, step by step: the closing word when the second look took findings out', () => {
  const wrong = (id: string) => ({ id, verdict: 'wrong', why: 'rate is called with 3 only', proof: { path: 'src/use.ts', line: 3, code: 'export const tax = rate(3);' } });
  /** four findings, of which the second look takes `out` out; `again`: what the reviewer says when it is asked for the word once more */
  const run = (out: string[], again: (find: (rc: { path: string; line: number }) => { ok: boolean; message: string }) => string, language: 'Turkish' | 'English' = 'English') => flow({ ...small, language, say: (t, { find }) => {
    if (isCheck(t)) return json({ findings: idsOf(t, 'finding').map((id) => (out.includes(id) ? wrong(id) : id === 'F4' ? { id, verdict: 'unsure' } : { id, verdict: 'right' })) });
    if (isAgain(t)) return again(find);
    for (const [i, severity] of (['blocker', 'major', 'major', 'minor'] as const).entries()) find({ path: 'src/calc.ts', line: 1, severity, comment: `problem ${i + 1}` });
    return 'It multiplies by b. There are 4 serious problems.';
  } });

  it('the reviewer writes it again, in its own conversation, told what went and what stays; no new finding is taken then', async () => {
    let refused: { ok: boolean; message: string } | undefined;
    const x = await run(['F1', 'F3'], (find) => {
      refused = find({ path: 'src/calc.ts', line: 2 });
      return `It multiplies by b.\n\n${json([{ path: 'src/calc.ts', line: 2, severity: 'major', comment: 'late' }])}`;
    });
    assert.equal(x.r.summary, 'It multiplies by b.');
    const last = x.asked.at(-1)!;
    assert.equal(last.n, 1, 'the conversation that wrote the first word');
    assert.match(last.text, /Taken out[^\n]*:\n- src\/calc\.ts:1 problem 1 – rate is called with 3 only\n- src\/calc\.ts:1 problem 3 – [^\n]*\n\n/);
    assert.match(last.text, /These stay[^\n]*:\n- \[major\] src\/calc\.ts:1 problem 2\n- \[minor, asked as a question\] src\/calc\.ts:1 problem 4\n\n/);
    assert.equal(refused?.ok, false);
    assert.equal(x.findings.size, 4);
  });

  it('nothing comes back, or it fails: no word is better than one that does not fit; with no finding left, that is said', async () => {
    assert.equal((await run(['F1', 'F3'], () => '')).r.summary, '');
    const failed = await run(['F1', 'F2', 'F4'], () => { throw new Error('connection refused'); }, 'Turkish');
    assert.equal(failed.r.status, 'done');
    assert.equal(failed.r.summary, '');
    assert.equal((await run(['F1', 'F2', 'F3', 'F4'], () => '', 'Turkish')).r.summary, 'Bulgu yok: değişiklik sağlam görünüyor.');
  });

  it('nothing was taken out: the word stays, and is not asked for again', async () => {
    const x = await run([], () => assert.fail('asked again'));
    assert.equal(x.r.summary, 'It multiplies by b. There are 4 serious problems.');
  });

  it('what stands on the change from before was not refuted: the word stays; with none, it is said to be open – never that all is well', async () => {
    const said = [{ path: 'src/calc.ts', line: 1, body: 'The result may be NaN.' }, { path: 'src/use.ts', line: 1, body: 'The rate is wrong.' }];
    const go = (word: string, again: () => string, more: string[] = [], language: 'Turkish' | 'English' = 'English') => flow({ ...small, change: { ...small.change, 'src/use.ts': 'export const tax = 1;\n' }, language, said, say: (t, { find }) => {
      if (isAgain(t)) return again();
      if (isCheck(t)) return json({ findings: idsOf(t, 'finding').map((id) => (id === 'F1' ? { id, verdict: 'right', same: 'S1' } : { id, verdict: 'wrong', why: 'rate is called with 3 only', proof: { path: 'src/calc.ts', line: 1, code: small.change['src/calc.ts'] } })) });
      find({ path: 'src/calc.ts', line: 1, comment: 'b is undefined here.' });
      for (const comment of more) find({ path: 'src/use.ts', line: 1, comment });
      return word;
    } });
    const kept = await go('The missing b is still there.', () => assert.fail('asked again'));
    assert.equal(kept.r.summary, 'The missing b is still there.');
    assert.equal((await go('', () => assert.fail('asked again'))).r.summary, 'No new problem was found; what was written before still stands: src/calc.ts:1.');
    // (the second one is refused at once: the same words on the same line)
    assert.equal((await go('', () => assert.fail('asked again'), ['The rate is wrong.'], 'Turkish')).r.summary, 'Yeni bir sorun bulunmadı; daha önce yazılan şu yorumlar hâlâ geçerli: src/use.ts:1, src/calc.ts:1.');
    // beside one that was refuted: only that one is taken out
    const both = await go('Two problems.', () => '', ['rate fails.']);
    const asked = both.asked.at(-1)!.text;
    assert.match(asked, /Taken out[^\n]*:\n- src\/use\.ts:1 rate fails\. – rate is called with 3 only\n\nNo new finding stays\.\n\nFound again[^\n]*: src\/calc\.ts:1\n\n/);
    assert.equal(both.r.summary, 'No new problem was found; what was written before still stands: src/calc.ts:1.');
  });

  it('in parts, with no look over the whole: what the parts said of their findings is not repeated', async () => {
    const x = await flow({ base: small.base, change: long(6), say: (t, { find }) => {
      if (isCheck(t)) return json({ findings: idsOf(t, 'finding').map((id) => (id === 'F1' ? wrong(id) : { id, verdict: 'right' })) });
      if (/was reviewed in 3 parts/.test(t)) throw new Error('500 broken');
      const f = /### (src\/m\d)\.ts/.exec(t)![1]!;
      find({ path: `${f}.ts`, line: 5, comment: `in ${f}` });
      return `${f} has a grave problem.`;
    } });
    assert.equal(x.r.status, 'done');
    assert.match(x.r.summary, /^The change was reviewed in 3 parts\.(?:\n\n|$)/);
    assert.doesNotMatch(x.r.summary, /grave/);
  });
});

describe('a review, step by step: a change of several parts', () => {
  it('every line goes to one part of at most 400 lines, two at a time, then a look over the whole that knows what was found', async () => {
    const x = await flow({ base: small.base, change: long(6), say: (t, { find }) => {
      if (calm(t)) return calm(t)!;
      if (/was reviewed in 3 parts/.test(t)) return 'All six add numbers.';
      const f = /### (src\/m\d)\.ts/.exec(t)![1]!;
      find({ path: `${f}.ts`, line: 5, comment: `in ${f}` });
      return `Adds ${f}.`;
    } });
    assert.equal(x.r.status, 'done');
    const parts = x.asked.filter((a) => /this is one of them/.test(a.text));
    assert.equal(parts.length, 3);
    const lines = parts.flatMap((p) => p.text.split('\n').filter((l) => /^\+ +\d+ {2}/.test(l)));
    assert.equal(lines.length, 6 * 150);
    for (const p of parts) assert.ok(p.text.split('\n').filter((l) => /^\+ +\d+ {2}/.test(l)).length <= 400);
    assert.equal(x.most, 2);
    const whole = x.asked.find((a) => /was reviewed in 3 parts/.test(a.text))!.text;
    assert.match(whole, /Adds src\/m0\./);
    assert.match(whole, /Found so far \(do not give these again\):\n- src\/m0\.ts:5 in src\/m0/);
    assert.match(x.r.summary, /^All six add numbers\./);
    assert.equal(x.verdicts.size, 3);
  });

  it('what goes with a part has a limit of its own: long methods are shown around their lines, the rest is named', async () => {
    const body = (i: number, v: number) => `export function f${i}(a: number) {\n${Array.from({ length: 200 }, (_, k) => (k === 100 ? `  a = ${v};` : `  a += ${k}; // ${'x'.repeat(60)}`)).join('\n')}\n  return a;\n}\n`;
    const all = (v: number) => Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`src/m${i}.ts`, body(i, v)]));
    const x = await flow({ base: all(1), change: all(2), say: (t) => calm(t) ?? `ok ${json({ callers: [...t.matchAll(/(M\d+) f\d+/g)].map((m) => ({ id: m[1], affected: false })) })}` });
    assert.equal(x.r.status, 'done');
    for (const a of x.asked) assert.ok(a.text.length < 50_000, `${a.text.length} characters: ${a.text.slice(0, 80)}`);
    assert.ok(x.asked.some((a) => /no room – read them in the files: M\d+ \(src\/m\d+\.ts:1-203\)/.test(a.text)));
  });

  const callers = { ...small.base, 'src/more.ts': 'import { rate } from "./calc";\nexport function more() {\n  return rate(4);\n}\n' };
  const inside = { ...long(4), 'src/calc.ts': CALC.replace('a * 2', 'a * 3') };

  it('a method changed only inside: its callers are looked at when the reviewer says they feel it, not when it says they do not', async () => {
    const run = (affected: boolean) => flow({ base: callers, change: inside, say: (t) => calm(t) ?? `ok\n${/"callers"/.test(t) ? json({ callers: [{ id: /(M\d+) rate/.exec(t)![1], affected }] }) : ''}` });
    const no = await run(false);
    assert.ok(!no.asked.some((a) => isPlaces(a.text) && /rate/.test(a.text)));
    const yes = await run(true);
    const places = yes.asked.filter((a) => isPlaces(a.text));
    assert.equal(places.length, 1);
    assert.match(places[0]!.text, /src\/more\.ts – U\d+: line 3/);
    assert.match(places[0]!.text, /src\/use\.ts – U\d+: line 3/);
  });

  it('the places are answered for from what is shown: no tools there, each with the method and the class it stands in; every other conversation may look things up so often, and is told so', async () => {
    const deep = `package a;\n\npublic class Deep {\n${'  // nothing\n'.repeat(20)}  @Override\n  public void run(Calc calc)\n  {\n${'    step();\n'.repeat(20)}    for (int i = 0; i < 3; i++) {\n${'      step();\n'.repeat(8)}      calc.rate(i);\n    }\n  }\n}\n`;
    const calc = 'package a;\n\npublic class Calc {\n  int rate(int a) {\n    return a * 2;\n  }\n}\n';
    const x = await flow({ base: { 'a/Calc.java': calc, 'a/Deep.java': deep }, change: { ...long(4), 'a/Calc.java': calc.replace('int a)', 'int a, int b)') }, say: (t, { n, find }) => {
      if (n === 1) find({ path: 'src/m0.ts', line: 2, comment: 'why?' });
      return calm(t) ?? 'ok';
    } });
    const places = x.asked.filter((a) => isPlaces(a.text));
    assert.deepEqual([places.length, places[0]!.looks], [1, 0]);
    assert.doesNotMatch(places[0]!.text, /Open a file|read them in the file/);
    const text = places[0]!.text.split('\n');
    const from = text.findIndex((l) => /a\/Deep\.java – U\d+: line 56$/.test(l));
    assert.deepEqual(text.slice(from + 1, from + 8), ['     3  public class Deep {', '  …', '    25    public void run(Calc calc)', '  …', '    47      for (int i = 0; i < 3; i++) {', '  …', '    52        step();']);
    const others = x.asked.filter((a) => !isPlaces(a.text));
    assert.ok(others.some((a) => isCheck(a.text)) && others.length > 3);
    assert.deepEqual([...new Set(others.map((a) => a.looks))], [LOOKS]);
    for (const a of others) assert.match(a.text, new RegExp(`You can search and open files ${LOOKS} times in all`));
  });

  it('places that seem to belong to another class are shown with their line, those nearest to the method first, and only so many: the rest is named; one that is this one all the same can be broken', async () => {
    const other = (i: number) => `package z;\nclass Other${i} {\n  void go(Tool t) {\n    t.rate(${i});\n  }\n}\n`;
    const calc = 'package a;\n\npublic class Calc {\n  int rate(int a) {\n    return a * 2;\n  }\n}\n';
    const far = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`aa/z${i}/Other${i}.java`, other(i)]));
    const x = await flow({ base: { 'b/c/Calc.java': calc, 'b/c/near/Near.java': other(100), ...far }, change: { ...long(4), 'b/c/Calc.java': calc.replace('int a)', 'int a, int b)') }, say: (t) => (isPlaces(t) ? json({ places: [{ path: 'b/c/near/Near.java', line: 4, method: /(M\d+) Calc\.rate/.exec(t)![1], answer: 'broken', why: 'one argument' }] }) : calm(t) ?? 'ok') });
    const places = x.asked.filter((a) => isPlaces(a.text));
    assert.equal(places.length, 1);
    const shown = places[0]!.text.split('\n').filter((l) => /^ {4}\S+\.java:\d+: /.test(l));
    assert.equal(shown[0], '    b/c/near/Near.java:4: t.rate(100);');
    assert.equal(shown.length, 40);
    assert.match(places[0]!.text, /\nAnswer in one ```json block/, 'none has a number');
    assert.deepEqual(x.r.gaps, ['21 places with the same name were not looked at one by one (they seem to belong to another class): Calc.rate (21)']);
    assert.ok([...x.findings.values()].some((f) => f.path === 'b/c/Calc.java' && /`b\/c\/near\/Near\.java:4` – one argument/.test(f.comment)));
  });

  /** a method in a class of its own, its real callers behind an interface: their files name another class */
  const behind = {
    base: { 'a/Orders.java': 'package a;\n\npublic class Orders {\n  Order find(int id) {\n    return one(id);\n  }\n}\n', ...Object.fromEntries([1, 2, 3].map((i) => [`z/Page${i}.java`, `package z;\nclass Page${i} {\n  void go(Service orders) {\n    Order o = orders.find(${i});\n    o.show();\n  }\n}\n`])) },
    change: { ...long(4), 'a/Orders.java': 'package a;\n\npublic class Orders {\n  Order find(int id, int b) {\n    return one(id);\n  }\n}\n' },
  };
  const methodOf = (t: string) => /(M\d+) Orders\.find/.exec(t)![1];

  it('a place shown with its line alone that may well be this one: what the line does not say is looked up by the second look', async () => {
    const x = await flow({ ...behind, say: (t) => {
      if (isPlaces(t)) return json({ places: [{ path: 'z/Page1.java', line: 4, method: methodOf(t), answer: 'unsure', why: 'which Service is it?' }, { path: 'z/Page1.java', line: 4, method: methodOf(t), answer: 'unsure', why: 'said twice' }, { path: 'z/Nowhere.java', line: 9, method: methodOf(t), answer: 'unsure', why: 'nobody showed it' }] });
      return calm(t) ?? 'ok';
    } });
    assert.match(x.asked.find((a) => isPlaces(a.text))!.text, /only when it may well be this one all the same, and is broken, or unsure \(none: an empty list\)/);
    assert.deepEqual([...x.findings.values()].map((f) => f.comment), ['It is not clear whether this change breaks these places that use it:\n- `z/Page1.java:4` – which Service is it?']);
    const check = x.asked.find((a) => isCheck(a.text))!;
    assert.match(check.text, /z\/Page1\.java\n[\s\S]*o\.show\(\);/);
    assert.equal(check.looks, LOOKS);
    assert.deepEqual(x.r.gaps, []);
  });

  it('… nobody answers for those: asked once more, then they are named', async () => {
    for (const how of ['words', 'words once', 'nothing', 'fails'] as const) {
      let n = 0;
      const x = await flow({ ...behind, say: (t, { turn }) => {
        if (!isPlaces(t) && !/^\[Kurultay\] No answer came/.test(t)) return calm(t) ?? 'ok';
        n++;
        if (how === 'fails') throw new Error('it broke off');
        return how === 'nothing' || (how === 'words once' && turn) ? json({ places: [] }) : 'Let me search for it first.';
      } });
      assert.equal(n, how.startsWith('words') ? 2 : 1, how);
      assert.deepEqual(x.r.gaps, how === 'words' || how === 'fails' ? ['3 places with the same name were not looked at one by one (they seem to belong to another class): Orders.find (3)'] : [], how);
    }
  });

  const gone = { base: { 'a/Calc.java': 'package a;\n\npublic class Calc {\n  int rate(int a) {\n    return a * 2;\n  }\n}\n', 'a/User.java': 'package a;\n\nclass User {\n  int tax(Calc c) {\n    return c.rate(1);\n  }\n}\n', 'a/More.java': 'package a;\n\nclass More {\n  int tax(Calc c) {\n    return c.rate(2);\n  }\n}\n' }, change: { ...long(4), 'a/Calc.java': null } };

  it('a method of a deleted file has no line a second look could begin with: what the lines do not say is looked up before it is said', async () => {
    const x = await flow({ ...gone, say: (t) => {
      if (!isPlaces(t)) return calm(t) ?? 'ok';
      const [more, user] = ['More', 'User'].map((c) => new RegExp(`a/${c}\\.java – (U\\d+)`).exec(t)![1]!);
      if (/You have no tools here/.test(t)) return json({ places: [more, user].map((id) => ({ id, answer: 'unsure', why: 'is there another Calc?' })) });
      return json({ places: [{ id: more, answer: 'fine' }, { id: user, answer: 'broken', why: 'no Calc is left' }] });
    } });
    const places = x.asked.filter((a) => isPlaces(a.text));
    assert.deepEqual(places.map((a) => a.looks), [0, LOOKS]);
    assert.match(places[1]!.text, new RegExp(`Somebody who saw only these lines could not say it: look up what they do not show\\. .*${LOOKS} times in all`));
    assert.match(x.r.summary, /Findings with no line of the change to stand on:\n- Calc\.rate \(a\/Calc\.java\): This change breaks places that use it: `a\/User\.java:5` – no Calc is left\n/);
    assert.deepEqual(x.r.gaps, []);
    // … and so is what seems broken: the lines do not show that the class has moved
    const look = (second: () => string) => flow({ ...gone, say: (t) => {
      if (!isPlaces(t)) return calm(t) ?? 'ok';
      return /You have no tools here/.test(t) ? json({ places: idsOf(t, 'place').map((id) => ({ id, answer: 'broken', why: 'rate was removed' })) }) : second();
    } });
    const fine = await look(() => json({ places: [{ id: 'U1', answer: 'fine' }, { id: 'U2', answer: 'fine' }, { id: 'U3', answer: 'fine' }, { id: 'U4', answer: 'fine' }] }));
    assert.deepEqual([fine.r.summary.includes('User.java'), fine.r.gaps], [false, []]);
    // (nobody could look it up: it is not certain)
    const none = await look(() => { throw new Error('it broke off'); });
    assert.match(none.r.summary, /It is not clear whether this change breaks these places that use it: `a\/More\.java:5` – rate was removed `a\/User\.java:5` – rate was removed/);
    assert.deepEqual(none.r.gaps, []);
  });

  it('an answer that is no JSON, since the code it quotes has marks in it: the places it names by their line are read, too', async () => {
    const x = await flow({ ...behind, say: (t) => (isPlaces(t) ? `\`\`\`json\n{"places": [{"path": "z/Page1.java", "line": 4, "method": "${methodOf(t)}", "answer": "broken", "why": "it still gives "one" argument"}, {"path": "z/Page2.java", "line": 4, "method": "${methodOf(t)}", "answer": "broken", "why": "so does this"}]}\n\`\`\`` : calm(t) ?? 'ok') });
    assert.deepEqual([...x.findings.values()].map((f) => f.comment), ['This change breaks places that use it:\n- `z/Page1.java:4` – it still gives "one" argument\n- `z/Page2.java:4` – so does this']);
  });

  it('many places in one finding are checked ten at a time, each with its code; what is wrong for some of them stays for the others', async () => {
    const name = (i: number) => `a/User${String(i).padStart(2, '0')}.java`;
    const base = { 'a/Calc.java': gone.base['a/Calc.java'], ...Object.fromEntries(Array.from({ length: 23 }, (_, i) => [name(i), `package a;\n\nclass User${i} {\n  int tax(Calc c) {\n    return c.rate(${i});\n  }\n}\n`])) };
    const change = { ...long(4), 'a/Calc.java': gone.base['a/Calc.java'].replace('a * 2', 'a * 3').replace('int a)', 'long a)') };
    const run = (verdicts: Array<Record<string, unknown>>) => flow({ base, change, say: (t) => {
      if (isPlaces(t)) return json({ places: idsOf(t, 'place').map((id) => ({ id, answer: 'unsure', why: `why ${id}` })) });
      return isCheck(t) ? json({ findings: idsOf(t, 'finding').map((id, i) => ({ id, ...verdicts[i] })) }) : 'ok';
    } });
    const wrong = (i: number) => ({ verdict: 'wrong', why: 'c.rate takes the int as it is', proof: { path: name(i), line: 5, code: `return c.rate(${i});` } });
    const x = await run([wrong(0), { verdict: 'unsure', question: 'May it be long?' }, wrong(20)]);
    const check = x.asked.find((a) => isCheck(a.text))!.text;
    assert.deepEqual(idsOf(check, 'finding'), ['F1', 'F1.2', 'F1.3']);
    for (let i = 0; i < 23; i++) assert.match(check, new RegExp(`c\\.rate\\(${i}\\);`));
    assert.equal(check.match(/It is wrong only when it is wrong for every place it names/g)!.length, 3);
    const [id, all] = [...x.findings][0]!;
    const of = (which: RegExp) => all.comment.split('\n').filter((l) => !l.startsWith('- ') || which.test(l)).join('\n');
    const some = of(/User1\d/);
    const why = 'c.rate takes the int as it is';
    assert.equal(all.comment.split('\n').length - 1, 23);
    assert.deepEqual([...x.verdicts], [[id, { kind: 'unsure', question: 'May it be long?', comment: some, out: [{ comment: of(/User0\d/), why }, { comment: of(/User2\d/), why }] }]]);
    // (what was taken out stands with the reason among what the second look left out)
    const st: Parameters<typeof judge>[0] = { findings: [{ id, path: all.path, line: all.line, severity: all.severity, body: all.comment }] };
    judge(st, id, x.verdicts.get(id)!);
    assert.deepEqual([st.findings.map((f) => f.body), st.leftOut!.map((f) => [f.path, f.body, f.why])], [[`May it be long?\n\n${some}`], [[all.path, of(/User0\d/), why], [all.path, of(/User2\d/), why]]]);
    // all of them right, all of them wrong: as with any finding
    assert.deepEqual([...(await run([{ verdict: 'right' }, { verdict: 'unsure' }, { verdict: 'right' }])).verdicts.values()], [{ kind: 'right' }]);
    assert.deepEqual([...(await run([wrong(0), wrong(10), wrong(20)])).verdicts.values()], [{ kind: 'wrong', why }]);
    // a doubt counts more than no answer, and the question is asked whoever has it
    assert.deepEqual([...(await run([{ verdict: 'unsure' }, { verdict: 'unsure', question: 'May it be long?' }, {}])).verdicts.values()], [{ kind: 'unsure', question: 'May it be long?' }]);
  });

  it('… some of them are what another finding says, too: they stay with the others, nothing says of them that they are fine', async () => {
    const calc = gone.base['a/Calc.java'];
    const base = { 'a/Calc.java': calc, ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`a/User${String(i).padStart(2, '0')}.java`, `package a;\n\nclass User${i} {\n  int tax(Calc c) {\n    return c.rate(${i});\n  }\n}\n`])) };
    const x = await flow({ base, change: { ...long(4), 'a/Calc.java': calc.replace('int a)', 'int a, int b)') }, say: (t, { find }) => {
      if (isPlaces(t)) return json({ places: idsOf(t, 'place').map((id) => ({ id, answer: 'broken', why: 'one argument' })) });
      if (/int rate\(int a, int b\)/.test(t) && !isCheck(t)) find({ path: 'a/Calc.java', line: 4, comment: 'who still gives one argument does not compile' });
      return isCheck(t) ? json({ findings: idsOf(t, 'finding').map((id) => ({ id, ...(id === 'F2' ? { verdict: 'wrong', same: 'F1' } : { verdict: 'right' }) })) }) : 'ok';
    } });
    assert.deepEqual([x.findings.size, [...x.verdicts.values()]], [2, [{ kind: 'right' }, { kind: 'right' }]]);
  });

  it('a model that calls tools where there are none loses those conversations only: the whole is looked over, and every finding checked', async () => {
    const base = { 'a/Calc.java': gone.base['a/Calc.java'], ...Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`a/User${i}.java`, `package a;\n\nclass User${i} {\n  int tax(Calc c) {\n    return c.rate(${i});\n  }\n}\n`])) };
    const run = (error: string) => flow({ base, change: { ...long(4), 'a/Calc.java': gone.base['a/Calc.java'].replace('int a)', 'int a, int b)') }, say: (t, { n, find }) => {
      if (isPlaces(t)) throw new Error(error);
      if (n === 1) find({ path: 'src/m0.ts', line: 2, comment: 'why?' });
      return isCheck(t) ? json({ findings: [{ id: 'F1', verdict: 'unsure', question: 'Is it meant?' }] }) : 'ok';
    } });
    const x = await run(`Bad Request: ${endless(3)}`);
    const places = x.asked.filter((a) => isPlaces(a.text)).length;
    assert.ok(places >= 3 && places <= 4, `${places}: no more of them after three (two go at a time)`);
    assert.equal(x.asked.filter((a) => /This change was reviewed in/.test(a.text)).length, 1);
    assert.deepEqual([...x.verdicts.values()], [{ kind: 'unsure', question: 'Is it meant?' }]);
    assert.equal(x.r.gaps.length, 200);
    // … one that is gone is not asked any more
    const y = await run('fetch failed');
    assert.ok(!y.asked.some((a) => isCheck(a.text) || /This change was reviewed in/.test(a.text)));
  });

  it('it does not say whether callers feel it, asked again too: they are looked at', async () => {
    const x = await flow({ base: callers, change: inside, say: (t) => calm(t) ?? 'ok' });
    assert.ok(x.asked.some((a) => /^\[Kurultay\] Do the callers of these methods feel the change: M\d+\?/.test(a.text)));
    assert.ok(x.asked.some((a) => isPlaces(a.text) && /src\/more\.ts/.test(a.text)));
  });

  it('broken places are one finding on the method\'s own line, unsure ones another; one that got no answer is named', async () => {
    const x = await flow({ base: { ...callers, 'src/third.ts': 'import { rate } from "./calc";\nrate(9);\n' }, change: { ...long(4), 'src/calc.ts': small.change['src/calc.ts']! }, language: 'Turkish', say: (t) => {
      if (isPlaces(t)) {
        const id = (p: string) => new RegExp(`${p} – (U\\d+)`).exec(t)![1];
        return json({ places: [{ id: id('src/use\\.ts'), answer: 'broken', severity: 'blocker', why: 'b eksik' }, { id: id('src/more\\.ts'), answer: 'unsure', why: 'belli değil' }] });
      }
      return calm(t) ?? 'ok';
    } });
    const got = [...x.findings.values()].filter((f) => f.path === 'src/calc.ts');
    assert.deepEqual(got.map((f) => [f.line, f.severity, f.comment]), [
      [1, 'blocker', 'Bu değişiklik kullanıldığı yerleri bozuyor:\n- `src/use.ts:3` – b eksik'],
      [1, 'minor', 'Bu değişikliğin şu kullanım yerlerini bozup bozmadığı belli değil:\n- `src/more.ts:3` – belli değil'],
    ]);
    assert.ok(x.asked.some((a) => /^\[Kurultay\] No answer came for: U\d+\./.test(a.text)));
    assert.deepEqual(x.r.gaps, ['src/third.ts:2: kullanım yeri için cevap alınamadı (rate)']);
    // the place it speaks of is before the one who checks it
    assert.match(x.asked.find((a) => isCheck(a.text))!.text, /src\/use\.ts\n[\s\S]*rate\(3\)/);
  });

  it('two methods close to each other whose callers both break: a finding each, though they begin alike – and nobody is asked whether they are the same', async () => {
    const dir = 'src/main/java/com/acme/orders';
    const orders = (more: string) => `package com.acme.orders;\n\npublic class Orders {\n  public int total(int a${more}) {\n    return 1;\n  }\n\n  public int refund(int a${more}) {\n    return 2;\n  }\n}\n`;
    const user = (name: string, call: string) => `package com.acme.orders;\n\npublic class ${name} {\n  int x(Orders orders) {\n    return orders.${call}(1);\n  }\n}\n`;
    const run = (answer: string) => flow({
      base: { [`${dir}/Orders.java`]: orders(''), [`${dir}/OrderController.java`]: user('OrderController', 'total'), [`${dir}/OrderJob.java`]: user('OrderJob', 'refund') },
      change: { [`${dir}/Orders.java`]: orders(', int b'), ...long(4) }, language: 'Turkish',
      said: [{ path: `${dir}/Orders.java`, line: 9, body: 'Bu değişiklik kullanıldığı yerleri bozuyor:\n- `src/main/java/com/acme/orders/OrderJob.java:5` – ikinci değer yok' }],
      say: (t) => (isPlaces(t) ? json({ places: idsOf(t, 'place').map((id) => ({ id, answer, severity: 'blocker', why: 'ikinci değer yok' })) }) : isCheck(t) ? 'Bilmiyorum.' : 'Tamam.'),
    });
    for (const answer of ['broken', 'unsure']) {
      const x = await run(answer);
      assert.deepEqual([...x.findings.values()].map((f) => f.line).sort(), [4, 8], answer);
      assert.doesNotMatch(x.r.summary, /Satıra konamayan/);
      assert.deepEqual([...x.verdicts.values()].map((v) => v.kind), ['right', 'right']);
      const check = x.asked.find((a) => isCheck(a.text))!.text;
      assert.match(check, /^Close to it: S1 \(line 9/m);
      assert.doesNotMatch(check, /^Close to it.*F\d \(line/m);
    }
  });

  it('a part too long for the model goes on in two; nothing of it is lost', async () => {
    const x = await flow({ base: small.base, change: long(4), say: (t) => {
      if (calm(t)) return calm(t)!;
      if (/### /.test(t) && t.split('\n').filter((l) => /^\+ +\d+ {2}/.test(l)).length > 160) throw new Error('This model\'s maximum context length is 8192 tokens');
      return 'ok';
    } });
    assert.equal(x.r.status, 'done');
    assert.deepEqual(x.r.gaps, []);
    const seen = new Set<string>();
    for (const a of x.asked) {
      const rows = a.text.split('\n').filter((l) => /^(?:\+ +\d+ {2}|### )/.test(l));
      if (rows.filter((r) => r.startsWith('+')).length > 160) continue;
      let f = '';
      for (const r of rows) if (r.startsWith('### ')) f = r; else seen.add(f + /\d+/.exec(r)![0]);
    }
    assert.equal(seen.size, 4 * 150);
  });

  it('it is what goes with the lines that is too long: they are reviewed with less of it', async () => {
    const method = (v: number) => `export function big(a: number) {\n${Array.from({ length: 200 }, (_, k) => (k === 100 ? `  a = ${v};` : `  a += ${k}; // ${'x'.repeat(60)}`)).join('\n')}\n  return a;\n}\n`;
    const x = await flow({ base: { 'src/big.ts': method(1) }, change: { 'src/big.ts': method(2) }, say: (t) => {
      if (calm(t)) return calm(t)!;
      if (t.length > 8000) throw new Error('This model\'s maximum context length is 8192 tokens');
      return 'Another number.';
    } });
    assert.deepEqual([x.r.status, x.r.summary, x.r.gaps], ['done', 'Another number.', []]);
    assert.match(x.asked.at(-1)!.text, /\+ {2}102 {4}a = 2;/);
    assert.match(x.asked.at(-1)!.text, /\(long: the lines around its changes\)|Not shown here, there was no room/);
  });

  it('nothing fits the model, not even a few lines: the review ends soon and names what was not looked at', async () => {
    let n = 0;
    const x = await flow({ base: small.base, change: long(6), say: () => { n++; throw new Error('This model\'s maximum context length is 2048 tokens'); } });
    assert.deepEqual([x.r.status, x.r.error], ['failed', 'This model\'s maximum context length is 2048 tokens']);
    assert.ok(n < 20, `${n} conversations`);
    for (let i = 0; i < 6; i++) assert.ok(x.r.gaps.some((g) => g.startsWith(`src/m${i}.ts`)), x.r.gaps.join('\n'));
  });

  it('one part never takes the others with it: lines of data as long as a page, and one that is too long however small', async () => {
    const tooLong = () => new Error('This model\'s maximum context length is 8192 tokens');
    const data = Object.fromEntries([1, 2, 3].map((i) => [`src/z${i}.json`, `[\n${Array.from({ length: 12 }, (_, k) => `  "${String(k).padStart(2, '0')}${'x'.repeat(960)}"`).join(',\n')}\n]\n`]));
    // no part fits as it is, and the smallest number of lines is still 12,000 characters
    const x = await flow({ base: small.base, change: { ...long(4), ...data }, say: (t) => {
      if (calm(t)) return calm(t)!;
      if (t.length > 6000) throw tooLong();
      return 'ok';
    } });
    assert.deepEqual([x.r.status, x.r.gaps], ['done', []]);
    const seen = new Set(x.asked.filter((a) => a.text.length <= 6000).flatMap((a) => a.text.match(/"\d\dx/g) ?? []));
    assert.equal(seen.size, 12);
    // the last part (the first that is made smaller) is refused down to its last lines, the others only when they are longer than half a page
    const y = await flow({ base: small.base, change: long(6), say: (t) => {
      if (calm(t)) return calm(t)!;
      if (/### src\/m[45]/.test(t) || t.length > 3500) throw tooLong();
      return 'ok';
    } });
    assert.equal(y.r.status, 'done');
    assert.ok(y.r.gaps.length && y.r.gaps.every((g) => /^src\/m[45]\.ts/.test(g)), y.r.gaps.join('\n'));
  });

  it('a part that fails is named and the others are kept; a model that is gone is not asked for every part', async () => {
    const one = await flow({ base: small.base, change: long(6), say: (t) => {
      if (calm(t)) return calm(t)!;
      if (/### src\/m0/.test(t)) throw new Error('500 broken');
      return 'ok';
    } });
    assert.equal(one.r.status, 'done');
    assert.ok(one.r.gaps.some((g) => /^src\/m0\.ts:1-\d+: could not be reviewed \(500 broken\)/.test(g)), one.r.gaps.join('\n'));
    let n = 0;
    const gone = await flow({ base: small.base, change: long(20), say: () => { n++; throw new Error('connection refused'); } });
    assert.equal(gone.r.status, 'failed');
    assert.equal(gone.r.error, 'connection refused');
    assert.ok(n <= 4, `${n} conversations`);
    assert.equal(gone.r.gaps.length, 20);
  });
});

describe('a review, step by step: the person meanwhile', () => {
  it('a note given at the start is in the first message; one written while it works reaches the reviewer, and what it brings is checked too', async () => {
    const notes = [{ id: 'n1', text: 'look at b', at: 1 }] as unknown as ReviewNote[];
    const x = await flow({ ...small, notes: () => [...notes], say: (t, { turn, find }) => {
      if (calm(t)) return calm(t)!;
      if (turn === 0) {
        notes.push({ id: 'n2', text: 'and at zero', at: 2 } as unknown as ReviewNote);
        return 'First word.';
      }
      assert.match(t, /and at zero/);
      assert.ok(!/look at b/.test(t), 'a note is given once');
      find({ path: 'src/calc.ts', line: 2, comment: 'zero' });
      return 'Second word.';
    } });
    assert.match(x.asked[0]!.text, /look at b/);
    assert.equal(x.r.summary, 'Second word.');
    assert.deepEqual([...x.verdicts.values()], [{ kind: 'right' }]);
  });

  it('a note the reviewer cannot be asked about: what was found before counts, and is checked; the review says so', async () => {
    // (what the person wrote stays out of it: these lines are published)
    const missed = 'The note added during the review was not taken into account everywhere (it broke off)';
    const run = (change: Record<string, string>, fails: (n: number) => boolean, wait = false) => {
      const notes: ReviewNote[] = [];
      return flow({ base: small.base, change, notes: () => [...notes], ...(wait ? { later: () => notes.length > 0 } : {}), say: (t, { n, turn, find }) => {
        if (calm(t)) return calm(t)!;
        if (!turn && n === 1) {
          find({ path: Object.keys(change)[0]!, line: 1, comment: 'zero' });
          notes.push({ id: 'n1', text: 'look at b', at: '' });
        }
        if (turn && fails(n)) throw new Error('it broke off');
        return `Word ${n}.`;
      } });
    };
    const one = await run(small.change, () => true);
    assert.deepEqual([one.r.status, one.r.error, one.r.summary, one.r.gaps], ['failed', 'it broke off', 'Word 1.', [missed]]);
    assert.deepEqual([...one.verdicts.values()], [{ kind: 'right' }]);
    // (with several reviewers: one of them did not take it)
    const some = await run(long(6), (n) => n === 1);
    assert.deepEqual([some.r.status, some.r.error, some.r.gaps, some.verdicts.size], ['done', undefined, [missed], 1]);
    // … also when it is the only one the note came too late for: the others had it from the start
    const late = await run(long(6), (n) => n === 1, true);
    assert.deepEqual([late.r.status, late.r.error, late.r.gaps], ['done', undefined, [missed]]);
  });

  it('stopped: nothing more is asked, and it ends as stopped', async () => {
    const c = new AbortController();
    const x = await flow({ base: small.base, change: long(20), signal: c.signal, say: () => { c.abort(); return 'ok'; } });
    assert.equal(x.r.status, 'stopped');
    assert.ok(x.asked.length <= 2);
  });
});
