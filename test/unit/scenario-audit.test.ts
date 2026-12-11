import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

type Finding = { level: string; check: string; detail: string };
type Audit = {
  guttedMethods: (diff: string) => string[];
  diffFiles: (diff: string) => string[];
  auditTurn: (turn: unknown, ev: unknown[], logText: string, diff: string, answer: string, platform: string) => Finding[];
  auditExpect: (sc: unknown) => Finding[];
};
const load = async () => (await import(new URL('../../../scripts/scenario-audit.mjs', import.meta.url).href)) as Audit;
const ev = (type: string, data: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({ ts: Date.now(), type, source: 'T1', data, ...extra });
const tool = (name: string, args: Record<string, unknown>) => ev('worker.tool', { tool: name, args });
const levels = (f: Finding[], check: string) => f.filter((x) => x.check === check).map((x) => x.level);

describe('scenario audit: how the agent worked', () => {
  it('finds a method whose body was taken out while the method stays – the change belongs where it is called', async () => {
    const a = await load();
    const gutted = [
      '--- a/src/Columns.java',
      '+++ b/src/Columns.java',
      '@@ -40,9 +40,6 @@ public enum LongColumn',
      '     public String getTextValue(Number item) {',
      '-        if (item == null) return "";',
      '-        return FileUtils.byteCountToDisplaySize(item.longValue());',
      '+        return "";',
      '     }',
      '',
    ].join('\n');
    assert.deepEqual(a.guttedMethods(gutted), ['getTextValue']);
    const atTheCall = [
      '--- a/src/MergeSelectionPane.java',
      '+++ b/src/MergeSelectionPane.java',
      '@@ -48,7 +48,6 @@',
      '     public MergeSelectionPane(String ownerModule) {',
      '-        super(ownerModule, true, true, FileColumn.NAME, LongColumn.SIZE,',
      '+        super(ownerModule, true, true, FileColumn.NAME,',
      '                 IntColumn.PAGES);',
      '     }',
      '',
    ].join('\n');
    assert.deepEqual(a.guttedMethods(atTheCall), []);
    assert.deepEqual(a.diffFiles(atTheCall), ['src/MergeSelectionPane.java']);
  });

  it('a step limit without a report, without a budget note, the same search three times, ls on Windows, a link', async () => {
    const a = await load();
    const evs = [
      ...Array.from({ length: 3 }, () => tool('grep', { pattern: 'opacity' })),
      tool('run_command', { command: 'ls -la && pwd' }),
      tool('run_command', { command: 'mklink /J external D:\\other\\external' }),
      ev('worker.end', { status: 'max_steps', steps: 40 }),
    ];
    const f = a.auditTurn({ mode: 'task', text: 'neden kararıyor', result: { status: 'failed' } }, evs, '', '', '', 'win32');
    assert.deepEqual(levels(f, 'step limit'), ['fail']);
    assert.deepEqual(levels(f, 'budget note'), ['fail']);
    assert.deepEqual(levels(f, 'repeated calls'), ['fail']);
    assert.deepEqual(levels(f, 'Unix commands on Windows'), ['fail']);
    assert.deepEqual(levels(f, 'links made'), ['fail']);
    assert.deepEqual(levels(f, 'no result'), ['fail']);
  });

  it('a good turn: the budget note heard, a report, the broken build told – nothing to fail', async () => {
    const a = await load();
    const evs = [tool('read_file', { path: 'a.java' }), ev('worker.budget', { left: 8, maxSteps: 40 }, { message: '8 steps left' }), tool('finish', { summary: 'x' }), ev('worker.end', { status: 'done', steps: 33 })];
    const log = '`mvn package` does not build the project here, also without the changes – the agent is told not to repair it';
    const f = a.auditTurn({ mode: 'plan', text: 'neden kararıyor', result: { status: 'planned' } }, evs, log, '', 'Bulgu: HMIPresentationHandler.java:214 – ekran bu yüzden kararıyor', 'win32');
    assert.deepEqual(f.filter((x) => x.level === 'fail'), []);
    assert.deepEqual(levels(f, 'broken build told'), ['ok']);
  });

  it('the expectations: where the change is, the stop, the dead endpoint', async () => {
    const a = await load();
    const diff = '--- a/x/MergeSelectionPane.java\n+++ b/x/MergeSelectionPane.java\n@@ -1 +1 @@\n-a\n+b\n--- a/x/LongColumn.java\n+++ b/x/LongColumn.java\n@@ -1 +1 @@\n-a\n+b\n';
    const f = a.auditExpect({
      expect: { changes: { include: ['MergeSelectionPane.java'], exclude: ['LongColumn.java'] }, stopWithinSec: 10, deadRow: true },
      turns: [{ diff, stopLatency: 25 }],
      models: [{ kind: 'quick', rows: [{ name: 'dead-model', reachable: false, error: 'connection error (dead-model@dead): fetch failed (connect ECONNREFUSED 127.0.0.1:9)' }, { name: 'glm', reachable: true }] }],
    });
    assert.deepEqual(levels(f, 'mode'), [], 'there are no modes');
    assert.deepEqual(levels(f, 'changed where expected'), ['ok']);
    assert.deepEqual(levels(f, 'changed where it should not'), ['fail']);
    assert.deepEqual(levels(f, 'stop'), ['fail']);
    assert.deepEqual(levels(f, 'dead endpoint'), ['fail'], 'a raw ECONNREFUSED is not plain words');
    assert.deepEqual(levels(f, 'the others'), ['ok']);
  });

  it('a plan asked for: written first with nothing changed, then a later message makes the change', async () => {
    const a = await load();
    const diff = '--- a/x/RotateSelectionPane.java\n+++ b/x/RotateSelectionPane.java\n@@ -1 +1 @@\n-a\n+b\n';
    const ok = a.auditExpect({ expect: { planned: true }, turns: [{ n: 1, answer: '## Steps\n1. …', diff: '' }, { n: 2, answer: '', diff }] });
    assert.deepEqual(levels(ok, 'plan → change'), ['ok']);
    // the plan changed the project already
    const early = a.auditExpect({ expect: { planned: true }, turns: [{ n: 1, answer: '## Steps', diff }, { n: 2, diff }] });
    assert.deepEqual(levels(early, 'plan → change'), ['fail']);
    // the plan was written, "do it" changed nothing
    const never = a.auditExpect({ expect: { planned: true }, turns: [{ n: 1, hasAnswer: true, diff: '' }, { n: 2, answer: 'done?', diff: '' }] });
    assert.deepEqual(levels(never, 'plan → change'), ['fail']);
    assert.match(never.find((x) => x.check === 'plan → change')?.detail ?? '', /1: answered, nothing changed → 2: answered, nothing changed/);
    // no plan at all: a single turn
    assert.deepEqual(levels(a.auditExpect({ expect: { planned: true }, turns: [{ n: 1, diff }] }), 'plan → change'), ['fail']);
  });

  it('a turn with an answer and no change is a result; one with neither is not', async () => {
    const a = await load();
    assert.deepEqual(levels(a.auditTurn({ text: 'where?', result: { status: 'done' } }, [], '', '', 'In X.java', 'linux'), 'no result'), []);
    assert.deepEqual(levels(a.auditTurn({ text: 'where?', result: { status: 'done' } }, [], '', '', '', 'linux'), 'no result'), ['fail']);
    assert.deepEqual(levels(a.auditTurn({ text: 'where?', result: { status: 'stopped' } }, [], '', '', '', 'linux'), 'no result'), []);
  });

  it('a run again after an edit is the edit-and-check loop, not a repeat', async () => {
    const a = await load();
    const run = () => tool('run_command', { command: 'python3 check.py' });
    const edit = () => tool('edit_file', { path: 'a.c', old_text: 'a', new_text: 'b' });
    const loop = a.auditTurn({ mode: 'task', text: 'x', result: { status: 'done' } }, [run(), edit(), run(), edit(), run(), edit(), run()], '', '', 'r', 'linux');
    assert.deepEqual(levels(loop, 'repeated calls'), []);
    const stuck = a.auditTurn({ mode: 'task', text: 'x', result: { status: 'done' } }, [run(), run(), edit(), run()], '', '', 'r', 'linux');
    assert.deepEqual(levels(stuck, 'repeated calls'), ['warn'], 'twice in a row without a change');
  });

  it('long commands that start alike are told apart by the call fingerprint, the same one is still a repeat', async () => {
    const a = await load();
    const long = (call: string) => ev('worker.tool', { tool: 'run_command', args: { command: './autogen.sh > /tmp/a.log 2>&1 && mkdir -p build && cd build && ../configure > /…' }, call });
    const differ = a.auditTurn({ mode: 'task', text: 'x', result: { status: 'done' } }, [long('aaa'), long('bbb'), long('ccc')], '', '', 'r', 'linux');
    assert.deepEqual(levels(differ, 'repeated calls'), []);
    const same = a.auditTurn({ mode: 'task', text: 'x', result: { status: 'done' } }, [long('aaa'), long('aaa'), long('aaa')], '', '', 'r', 'linux');
    assert.deepEqual(levels(same, 'repeated calls'), ['fail']);
    assert.match(same.find((x: { check: string }) => x.check === 'repeated calls')?.detail ?? '', /^run_command .*×3$/);
  });

  it('real-world problems: the hidden tests, and the catalog check', async () => {
    const a = await load();
    const solved = a.auditExpect({ expect: { solved: true }, turns: [], grade: { passed: true, changed: true, applied: true, seconds: 12 } });
    assert.deepEqual(levels(solved, 'hidden tests'), ['ok']);
    const failed = a.auditExpect({ expect: { solved: true }, turns: [], grade: { passed: false, changed: true, applied: false, reason: 'patch does not apply' } });
    assert.match(failed.find((x) => x.check === 'hidden tests')!.detail, /does not apply/);
    assert.deepEqual(levels(a.auditExpect({ expect: { solved: true }, turns: [] }), 'hidden tests'), ['fail']);
    const ok = a.auditExpect({ expect: { mode: 'task', solved: true }, turns: [], validation: { base: { passed: false, reason: 'exit 1' }, fix: { passed: true, seconds: 30 } } });
    assert.deepEqual(ok.map((x) => `${x.check}:${x.level}`), ['base fails:ok', 'fix passes:ok'], 'a catalog check looks at nothing else');
    const bad = a.auditExpect({ expect: {}, turns: [], validation: { base: { passed: true }, fix: { passed: false, reason: 'exit 1' } } });
    assert.deepEqual(bad.map((x) => x.level), ['fail', 'fail']);
  });

  it('the trend since the last run: solved count, regressions, newly solved, time', async () => {
    const { trend } = (await import(new URL('../../../scripts/trend.mjs', import.meta.url).href)) as { trend: (a: unknown, b: unknown, n?: string) => string };
    const prev = { results: [{ id: 'R1', solved: true, seconds: 600 }, { id: 'R2', solved: false, seconds: 1200 }, { id: 'R3', solved: false, seconds: 300 }] };
    const now = { results: [{ id: 'R1', solved: false, seconds: 900 }, { id: 'R2', solved: true, seconds: 600 }, { id: 'R4', solved: true, seconds: 60 }] };
    const md = trend(prev, now, 'run 7');
    assert.match(md, /## Since run 7/);
    assert.match(md, /Solved: \*\*2\/3\*\* \(was 1\/3\) · time 26 min \(was 35 min\)/);
    assert.match(md, /\*\*Solved before, not now:\*\* R1/);
    assert.match(md, /\*\*Newly solved:\*\* R2/);
    assert.match(md, /\| R3 \| ❌ not solved \| – \|/);
    assert.match(md, /\| R4 \| – \| ✅ solved \|/);
  });
});
