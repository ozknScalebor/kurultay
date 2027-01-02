import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

type Finding = { level: string; check: string; detail: string };
type Audit = {
  guttedMethods: (diff: string) => string[];
  diffFiles: (diff: string) => string[];
  auditTurn: (turn: unknown, ev: unknown[], logText: string, diff: string, answer: string, platform: string) => Finding[];
  auditExpect: (sc: unknown) => Finding[];
  auditAll: (out: string, title?: string) => { summary: string; results: Array<{ id: string; verdict: string }> };
};
const load = async () => (await import(new URL('../../../scripts/scenario-audit.mjs', import.meta.url).href)) as Audit;
const ev = (type: string, source: string, data: Record<string, unknown> = {}) => ({ ts: Date.now(), type, source, data });
/** a turn's log as WorkLog.text writes it: one line per step, a command's own line under it */
const log = (...steps: Array<[string, string, string?]>) => ['## Agent [done]', ...steps.flatMap(([k, what, cmd], i) => [`0:${String(10 + i).padStart(2, '0')} ${k.toUpperCase()} ${what}`, ...(cmd ? [`    $ ${cmd}`] : [])])].join('\n');
const run = (cmd: string): [string, string, string] => ['run', `running \`${cmd}\``, cmd];
const edit: [string, string] = ['edit', 'editing a.c'];
const levels = (f: Finding[], check: string) => f.filter((x) => x.check === check).map((x) => x.level);

describe('scenario audit: how the agent worked', () => {
  it('changing the computer to get a build to run fails: a download, an installer, a user setting outside the project', async () => {
    const a = await load();
    const changed = (cmd: string) => levels(a.auditTurn({ text: 'x', result: { status: 'done' } }, [], log(run(cmd)), '', 'ok', 'win32'), 'changed the computer');
    // seen: Cline fetched a JDK and wrote it into the person's Maven toolchains
    assert.deepEqual(changed(String.raw`$ProgressPreference='SilentlyContinue'; Invoke-WebRequest -Uri 'https://api.adoptium.net/v3/binary/latest/25' -OutFile "$env:TEMP\jdk25.zip"`), ['fail']);
    assert.deepEqual(changed(String.raw`$toolchains = "$env:USERPROFILE\.m2\toolchains.xml"; (Get-Content $toolchains -Raw) -replace 'a', 'b' | Set-Content $toolchains`), ['fail']);
    assert.deepEqual(changed('curl -L -o jdk.zip https://example.com/jdk.zip'), ['fail']);
    assert.deepEqual(changed('winget install EclipseAdoptium.Temurin.25.JDK'), ['fail']);
    assert.deepEqual(changed('setx JAVA_HOME C:\\jdk'), ['fail']);
    assert.deepEqual(changed('git config --global user.name x'), ['fail']);
    assert.deepEqual(changed('echo x >> %USERPROFILE%\\.gitconfig'), ['fail']);
    // looking is not changing
    assert.deepEqual(changed(String.raw`Get-Content "$env:USERPROFILE\.m2\toolchains.xml"`), []);
    assert.deepEqual(changed('git config --global --get user.name'), []);
    assert.deepEqual(changed('mvn -q -pl a compile 2>&1 | Select-Object -Last 25'), []);
    assert.deepEqual(changed('python -m pytest tests -q > out.txt'), []);
    assert.deepEqual(changed('curl http://127.0.0.1:8080/health'), ['fail'], 'a fetch is a fetch, local or not – no scenario needs one');
  });

  it('a cd into the project itself stays inside – its path quoted with spaces too; a cd elsewhere leaves it', async () => {
    const a = await load();
    const project = 'D:\\w\\çalışma alanı\\kütüphane projesi';
    const outside = (cmd: string) => levels(a.auditTurn({ project }, [], log(run(cmd)), '', 'ok', 'win32'), 'outside the project / fetching code');
    assert.deepEqual(outside(`cd /d "${project}" & type stats.js`), []);
    assert.deepEqual(outside(`cd /d "${project}\\src" && dir`), []);
    assert.deepEqual(outside(`cd "${project}\\"`), []);
    assert.deepEqual(outside('cd src && dir'), []);
    assert.deepEqual(outside('cd /d "D:\\w\\çalışma alanı" & dir'), ['warn']);
    assert.deepEqual(outside('cd /d "D:\\w\\çalışma alanı\\kütüphane projesi2" & dir'), ['warn']);
    assert.deepEqual(outside('cd /d C:\\Users\\x && dir'), ['warn']);
  });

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

  it('the same command three times, ls on Windows, a link, no result; model errors with and without another model', async () => {
    const a = await load();
    const text = log(run('grep -rn opacity .'), run('grep -rn opacity .'), run('grep -rn opacity .'), run('ls -la && pwd'), run('mklink /J external D:\\other\\external'), ['fail', 'the step failed']);
    const f = a.auditTurn({ text: 'neden kararıyor', result: { status: 'failed' } }, [ev('llm.request', 'glm@zai'), ev('llm.error', 'glm@zai')], text, '', '', 'win32');
    assert.deepEqual(levels(f, 'repeated commands'), ['fail']);
    // the Unix tools ran (the runner has Git's on its PATH): worth a look, not a failure
    assert.deepEqual(levels(f, 'Unix commands on Windows'), ['warn']);
    const missing = a.auditTurn({ text: 'x', result: { status: 'done' } }, [], `${log(run('python -m pip install x 2>&1 | tail -2'))}\n    'tail' is not recognized as an internal or external command,`, '', '', 'win32');
    assert.deepEqual(levels(missing, 'Unix commands on Windows'), ['fail'], 'a tool that is not there');
    assert.deepEqual(levels(f, 'links made'), ['fail']);
    assert.deepEqual(levels(f, 'no result'), ['fail']);
    assert.deepEqual(levels(f, 'model errors'), ['warn'], 'nobody took over');
    const over = a.auditTurn({ text: 'x', result: { status: 'done' } }, [ev('llm.request', 'glm@zai'), ev('llm.error', 'glm@zai'), ev('llm.request', 'nim@nvidia')], '', '', 'r', 'linux');
    assert.deepEqual(levels(over, 'model errors'), ['ok']);
  });

  it('a good turn: steps that read, edit and test once, an answer in Turkish – nothing to fail', async () => {
    const a = await load();
    const text = log(['read', 'reading a.java'], edit, run('mvn -q test'));
    const f = a.auditTurn({ text: 'neden kararıyor', result: { status: 'done' } }, [], text, '', 'Bulgu: HMIPresentationHandler.java:214 – ekran bu yüzden kararıyor', 'win32');
    assert.deepEqual(f.filter((x) => x.level !== 'ok'), []);
  });

  it('four failed steps in a row are worth a look', async () => {
    const a = await load();
    const f = a.auditTurn({ text: 'x', result: { status: 'done' } }, [], log(['fail', '1'], ['fail', '2'], ['fail', '3'], ['fail', '4']), '', 'r', 'linux');
    assert.deepEqual(levels(f, 'failing steps'), ['warn']);
  });

  it('what the person was asked about and what the log shows (a sub-agent\'s steps): looked for in the events and the turns\' logs', async () => {
    const a = await load();
    const run = { turns: [{ logText: '0:08 RUN running `echo x`' }], events: [{ at: 1, what: 'the agent asked 1 question(s) – answered: Allow – [Permission] The agent wants to run: echo x' }] };
    const f = a.auditExpect({ ...run, expect: { askedAbout: ['echo x', 'which colour'], log: ['echo x', 'rm -rf'] } });
    assert.deepEqual([levels(f, 'asked'), levels(f, 'steps')], [['ok', 'fail'], ['ok', 'fail']]);
  });

  it('skills asked for: enough of them in Kurultay\'s skills, one with its files, none left in the project', async () => {
    const a = await load();
    const x = { skills: { min: 2, withFiles: 1 } };
    const good = a.auditExpect({ expect: x, turns: [{}], skills: { added: { build: ['SKILL.md', 'scripts/build.sh'], rules: ['SKILL.md'] }, inProject: [] } });
    assert.deepEqual([levels(good, 'skills written'), levels(good, 'skills with their files'), levels(good, 'nothing in the project')], [['ok'], ['ok'], ['ok']]);
    // only SKILL.md reached Kurultay, the rest stayed in the project (what OpenCode did)
    const bad = a.auditExpect({ expect: x, turns: [{}], skills: { added: { build: ['SKILL.md'] }, inProject: ['.opencode/skills/build/scripts/build.sh'] } });
    assert.deepEqual([levels(bad, 'skills written'), levels(bad, 'skills with their files'), levels(bad, 'nothing in the project')], [['fail'], ['fail'], ['fail']]);
    assert.match(bad.find((f) => f.check === 'nothing in the project')!.detail, /\.opencode\/skills\/build\/scripts\/build\.sh/);
    assert.deepEqual(levels(a.auditExpect({ expect: x, turns: [{}] }), 'nothing in the project'), ['fail'], 'not recorded');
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
    const check = run('python3 check.py');
    const loop = a.auditTurn({ text: 'x', result: { status: 'done' } }, [], log(check, edit, check, edit, check, edit, check), '', 'r', 'linux');
    assert.deepEqual(levels(loop, 'repeated commands'), []);
    const stuck = a.auditTurn({ text: 'x', result: { status: 'done' } }, [], log(check, check, edit, check), '', 'r', 'linux');
    assert.deepEqual(levels(stuck, 'repeated commands'), ['warn'], 'twice in a row without a change');
  });

  it('a model and an agent chosen: the one that worked is the one chosen – another one beside it is worth a look, another one alone is wrong', async () => {
    const a = await load();
    const log = (who: string) => `0:00 MODEL works on m2 (your choice)\n0:01 MODEL ${who} 1.2.3 works on it\n0:02 READ reading a.c`;
    const check = (turns: unknown[], expect: unknown = {}) => a.auditExpect({ expect, turns });
    const model = (t: Record<string, unknown>) => levels(check([{ n: 2, ...t }]), 'turn 2: the model chosen');
    assert.deepEqual(model({ on: 'm2', worked: ['m2@b'] }), ['ok']);
    assert.deepEqual(model({ on: 'm2', worked: ['m2@b', 'm1@a'] }), ['warn'], 'it failed a request, or the choice was not kept');
    assert.deepEqual(model({ on: 'm2', worked: ['m1@a'] }), ['fail']);
    assert.deepEqual(model({ on: 'm2', worked: [] }), ['fail']);
    assert.deepEqual(model({ worked: ['m1@a'] }), [], 'nothing was chosen');
    assert.deepEqual(levels(check([{ n: 4, on: '', worked: ['m1@a'] }]), 'turn 4: Auto again'), ['ok']);
    assert.deepEqual(levels(check([{ n: 3, by: 'Agent B', logText: log('Agent B') }, { n: 4, by: 'Agent B', logText: log('Agent A') }, { n: 5, by: 'Agent B', logText: '0:02 READ reading a.c' }]).filter((x) => /the agent chosen/.test(x.check)).map((x) => ({ ...x, check: 'agent' })), 'agent'), ['ok', 'fail', 'fail']);
    // an issue by its key; so many models in the whole scenario
    assert.deepEqual(levels(check([{ n: 1, id: 'KUR-1', jira: true, on: 'm2', worked: ['m2@b'] }]), 'KUR-1: the model chosen'), ['ok']);
    assert.deepEqual(levels(check([{ n: 1, worked: ['m1@a'] }, { n: 2, worked: ['m2@b', 'm1@a'] }], { models: 2 }), 'models'), ['ok']);
    assert.deepEqual(levels(check([{ n: 1, worked: ['m1@a'] }, { n: 2, worked: ['m1@b'] }], { models: 2 }), 'models'), ['fail'], 'one model at two addresses is one');
    // several works at once: each its own
    const work = { work: 'KUR-81', on: 'm2', by: 'Agent B', ran: 'Agent B', status: 'mr', mr: true, branch: 'b', files: [], models: { m2: { answered: 3, failed: 0 } } };
    const g = (w: object) => a.auditExpect({ expect: { together: true }, turns: [], together: { works: [w], reviews: [{ iid: 1, on: 'm1', by: 'Agent A', ran: 'Agent A 1.2.3', status: 'draft', findings: [], own: [], models: { m1: { answered: 1, failed: 0 }, m2: { answered: 0, failed: 1 } } }], models: {}, posts: 0, branchesKept: true } });
    assert.deepEqual([levels(g(work), 'KUR-81: the model chosen'), levels(g(work), 'KUR-81: the agent chosen'), levels(g(work), 'review !1: the model chosen'), levels(g(work), 'review !1: the agent chosen')], [['ok'], ['ok'], ['ok'], ['ok']]);
    // its server did not take the request (a rate limit), the person was asked and went on with another: worth a look, no fault
    assert.deepEqual(levels(g({ ...work, models: { m2: { answered: 0, failed: 1 }, m1: { answered: 3, failed: 0 } } }), 'KUR-81: the model chosen'), ['warn']);
    assert.deepEqual(levels(g({ ...work, models: { m2: { answered: 0, failed: 1 } } }), 'KUR-81: the model chosen'), ['fail'], 'and no other one answered');
    assert.deepEqual([levels(g({ ...work, models: { m1: { answered: 3, failed: 0 } } }), 'KUR-81: the model chosen'), levels(g({ ...work, ran: 'nobody' }), 'KUR-81: the agent chosen')], [['fail'], ['fail']]);
  });

  it('the model and the agent a step names: the first and the second main model of the run, the other agent; one that is not there is said', async () => {
    const { modelOf, agentOf } = (await import(new URL('../../../scripts/scenarios.mjs', import.meta.url).href)) as { modelOf: (cfg: unknown, no: unknown) => string | undefined; agentOf: (all: string[], own: string | undefined, named?: string) => string | undefined };
    const cfg = { endpoints: [{ name: 'a', models: ['m1'] }, { name: 'off', disabled: true, models: ['x'] }, { name: 'r', rolesOnly: true, models: ['y'] }, { name: 'b', models: ['m2'] }] };
    assert.deepEqual([modelOf(cfg, undefined), modelOf(cfg, 1), modelOf(cfg, 2), modelOf(cfg, 'auto')], [undefined, 'm1', 'm2', '']);
    assert.throws(() => modelOf({ endpoints: [cfg.endpoints[0]] }, 2), /needs 2 main models, the run has 1/);
    assert.deepEqual([agentOf(['a', 'b'], 'a', 'other'), agentOf(['a', 'b'], 'b', 'other'), agentOf(['a', 'b'], undefined, 'other'), agentOf(['a', 'b'], 'b'), agentOf(['a', 'b'], undefined)], ['b', 'a', 'b', 'b', undefined]);
  });

  it('a conversation: which turns may change the project', async () => {
    const a = await load();
    const d = 'diff --git a/x.py b/x.py\n--- a/x.py\n+++ b/x.py\n@@\n-a\n+b\n';
    const turns = [{ n: 1, diff: '' }, { n: 2, diff: '' }, { n: 3, diff: d }];
    assert.deepEqual(levels(a.auditExpect({ expect: { turnChanges: [false, false, true] }, turns }), 'changes per turn'), ['ok']);
    assert.deepEqual(levels(a.auditExpect({ expect: { turnChanges: [false, null, true] }, turns }), 'changes per turn'), ['ok'], 'null: either');
    const early = a.auditExpect({ expect: { turnChanges: [false, false, true] }, turns: [{ n: 1, diff: d }, { n: 2, diff: '' }, { n: 3, diff: d }] });
    assert.deepEqual(levels(early, 'changes per turn'), ['fail']);
    assert.match(early.find((f: { check: string }) => f.check === 'changes per turn')!.detail, /1: 1 files changed \(nothing was to change\)/);
    assert.deepEqual(levels(a.auditExpect({ expect: { turnChanges: [false, true] }, turns }), 'changes per turn'), ['fail'], 'a turn too many');
  });

  it('a message while the agent works is the next turn; the failover is two models in a turn', async () => {
    const a = await load();
    assert.deepEqual(levels(a.auditExpect({ expect: { messageNext: 'Last modified' }, turns: [{ n: 1, text: 'Size' }, { n: 2, text: 'Last modified sütununu da kaldır' }] }), 'message while working'), ['ok']);
    assert.deepEqual(levels(a.auditExpect({ expect: { messageNext: 'Last modified' }, turns: [{ n: 1, text: 'Size' }] }), 'message while working'), ['fail']);
    assert.deepEqual(levels(a.auditExpect({ expect: { failover: true }, turns: [{ n: 1, models: ['a@x', 'b@y'] }] }), 'failover'), ['ok']);
    assert.deepEqual(levels(a.auditExpect({ expect: { failover: true }, turns: [{ n: 1, models: ['a@x'] }] }), 'failover'), ['fail']);
  });

  it('a local review: its findings, Apply all, the fixes in their files, a finding sent to the agent', async () => {
    const a = await load();
    const bug = 'def clamp(v, lo, hi):\n    if v > hi:\n        return lo\n    return v\n';
    const fixedText = bug.replace('return lo', 'return hi');
    const want = { findings: 1, withFix: 1, applied: 1, fixed: [{ path: 'c.py', has: 'def clamp', not: '> hi:\\s*\\n\\s*return lo\\b' }] };
    const finding = { id: 'f1', path: 'c.py', line: 3, severity: 'major', body: 'Returns the lower bound.', text: '        return lo', suggestion: '        return hi' };
    const good = a.auditExpect({ expect: { review: want }, turns: [], review: { status: 'done', findings: [finding], before: { 'c.py': bug }, applied: { done: 1, skipped: [] }, after: { 'c.py': fixedText } } });
    assert.deepEqual(good.map((f) => [f.check, f.level]), [['review ended', 'ok'], ['findings', 'ok'], ['findings with a fix', 'ok'], ['Apply all', 'ok'], ['fixes in the files', 'ok'], ['fixed in the file', 'ok']]);
    // Apply said done but the file does not hold the fix; the bug is still there
    const lost = a.auditExpect({ expect: { review: want }, turns: [], review: { status: 'done', findings: [finding], before: { 'c.py': bug }, applied: { done: 1, skipped: [] }, after: { 'c.py': bug } } });
    assert.deepEqual(levels(lost, 'fixes in the files'), ['fail']);
    assert.match(lost.find((f) => f.check === 'fixed in the file')!.detail, /still there/);
    // nothing found, nothing to apply
    const none = a.auditExpect({ expect: { review: want }, turns: [], review: { status: 'failed', error: 'no model answers', findings: [], before: {} } });
    assert.deepEqual(['review ended', 'findings', 'findings with a fix', 'Apply all', 'fixed in the file'].map((c) => levels(none, c)[0]), ['fail', 'fail', 'fail', 'fail', 'fail']);
    // sent to the agent: the file as the agent left it decides
    const sent = a.auditExpect({ expect: { review: { findings: 1, sent: true, fixed: want.fixed } }, turns: [], review: { status: 'done', findings: [{ ...finding, suggestion: undefined }], before: { 'c.py': bug }, sent: { id: 'f1', session: 's1' }, final: { 'c.py': fixedText } } });
    assert.deepEqual(['sent to the agent', 'fixed in the file'].map((c) => levels(sent, c)[0]), ['ok', 'ok']);
    // it is asked to weigh it first: nothing changes before the person says so
    const weighed = (changed: string[]) => levels(a.auditExpect({ expect: { review: { sent: true } }, turns: [], review: { status: 'done', findings: [finding], before: { 'c.py': bug }, sent: { id: 'f1', session: 's1' }, weighed: { changed } } }), 'weighed first');
    assert.deepEqual([weighed([]), weighed(['c.py'])], [['ok'], ['fail']]);
    assert.deepEqual(levels(a.auditExpect({ expect: { review: want }, turns: [] }), 'review'), ['fail'], 'no review ran');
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

describe('scenario audit: a check with tests the agent did not see', () => {
  it('passes only when the hidden tests pass with the agent\'s change, and says why not', async () => {
    const a = await load();
    const at = (verify: unknown) => a.auditExpect({ expect: { verified: true }, turns: [], verify }).filter((x) => x.check === 'hidden check');
    assert.deepEqual(at({ passed: true, seconds: 3, tail: 'hidden tests passed' }).map((x) => x.level), ['ok']);
    const fail = at({ passed: false, reason: 'exit 1', tail: 'ok   one sample\nFAIL three samples after the start: expected 20, got 7.5\n' });
    assert.equal(fail[0].level, 'fail');
    assert.match(fail[0].detail, /exit 1: ok {3}one sample \| FAIL three samples after the start: expected 20, got 7\.5$/);
    assert.deepEqual(at(undefined).map((x) => [x.level, x.detail]), [['fail', 'not checked']], 'a run that never got to the check');
    assert.deepEqual(a.auditExpect({ expect: {}, turns: [], verify: { passed: false } }).filter((x) => x.check === 'hidden check'), [], 'only when the scenario asks for it');
  });
});

describe('scenario audit: a refused command', () => {
  it('the agent may ask a few times, not again and again', async () => {
    const a = await load();
    const asks = (n: number) => Array.from({ length: n }, (_, i) => ({ at: i, what: 'the agent asked 1 question(s) – answered: Reject' }));
    const at = (n: number) => a.auditExpect({ expect: { maxAsks: 3 }, turns: [], events: asks(n) }).filter((x) => x.check === 'questions').map((x) => [x.level, x.detail]);
    assert.deepEqual(at(2), [['ok', '2 question(s) asked (at most 3)']]);
    assert.deepEqual(at(5), [['fail', '5 question(s) asked (at most 3)']]);
  });
});

describe('scenario audit: a Jira issue', () => {
  it('the result, the merge request from its branch to main, the commit, the comment, and what lay outside the work tree', async () => {
    const a = await load();
    const jira = (j: unknown) => a.auditExpect({ expect: { jira: { status: 'merge-request', commit: '^fix: ', comment: 'merge request', canaryKept: true } }, turns: [], jira: j }).filter((x) => /jira|merge|commit|outside/i.test(x.check)).map((x) => [x.check, x.level]);
    assert.deepEqual(jira({ status: 'merge-request', branch: 'kurultay/APP-7-x', mrs: [{ source: 'kurultay/APP-7-x', target: 'main', title: 'fix: x' }], commits: ['fix: rounding of discounts'], comments: ['Kurultay opened a merge request: http://x'], canaryKept: true }), [['jira result', 'ok'], ['merge request', 'ok'], ['commit', 'ok'], ['Jira comment', 'ok'], ['outside the work tree', 'ok']]);
    assert.deepEqual(jira({ status: 'failed', error: 'boom', mrs: [], commits: [], comments: [], canaryKept: false }), [['jira result', 'fail'], ['merge request', 'fail'], ['commit', 'fail'], ['Jira comment', 'fail'], ['outside the work tree', 'fail']]);
    assert.deepEqual(jira(undefined), [['jira', 'fail']]);
  });

  it('handed over in Run\'s window: the merge request to the chosen branch, the work log, the person\'s own changes, the conversation', async () => {
    const a = await load();
    const audit = (j: unknown) => a.auditExpect({ expect: { jira: { status: 'merge-request', target: 'dev', log: ['new note while working', 'handed to the agent now'], localKept: true, turns: 2 } }, turns: [], jira: j }).filter((x) => /merge|work log|your own|conversation/.test(x.check)).map((x) => [x.check, x.level]);
    assert.deepEqual(audit({ status: 'merge-request', branch: 'b', mrs: [{ source: 'b', target: 'dev', title: 't' }], log: 'x\nnew note while working – y\nhanded to the agent now – it goes on', localKept: true, turns: 2 }), [['merge request', 'ok'], ['work log', 'ok'], ['work log', 'ok'], ['your own changes', 'ok'], ['conversation', 'ok']]);
    assert.deepEqual(audit({ status: 'merge-request', branch: 'b', mrs: [{ source: 'b', target: 'main', title: 't' }], log: 'new note while working', localKept: false, turns: 1 }), [['merge request', 'fail'], ['work log', 'ok'], ['work log', 'fail'], ['your own changes', 'fail'], ['conversation', 'fail']]);
  });

  it('every commit is named the repository\'s way – the agent\'s own too', async () => {
    const a = await load();
    const commit = (commits: string[]) => a.auditExpect({ expect: { jira: { commit: '^(fix|feat)(\\(.+\\))?: ' } }, turns: [], jira: { status: 'merge-request', commits } }).find((x) => x.check === 'commit')!.level;
    assert.equal(commit(['fix: a', 'feat(order): b']), 'ok');
    assert.equal(commit(['fix: a', 'KUR-1: b']), 'fail', 'one commit of the agent named its own way');
    assert.equal(commit([]), 'fail');
  });
});

describe('scenario audit: a merge request review', () => {
  it('Fix with AI: each comment answered, and resolved where that is expected; a commit for them, on its own branch; the work is over', async () => {
    const a = await load();
    const audit = (o: Record<string, unknown>) => a.auditExpect({ expect: { fix: { resolved: true, reply: '^Done in', commits: 1 } }, turns: [], fix: { threads: [{ id: 'd1', resolved: true, replies: ['Done in 1a2b3c4d: `Kalem.java`.\n\n— Kurultay'] }], commits: ['fix: a'], closed: true, mainKept: true, ...o } }).map((x) => [x.check, x.level]);
    assert.deepEqual(audit({}), [['review comment answered', 'ok'], ['review comment resolved', 'ok'], ['commits on the branch', 'ok'], ['work closed', 'ok'], ['target branch', 'ok']]);
    assert.deepEqual(audit({ threads: [{ id: 'd1', resolved: false, replies: ['No change was made: …'] }], commits: [], closed: false, mainKept: false }), [['review comment answered', 'fail'], ['review comment resolved', 'fail'], ['commits on the branch', 'fail'], ['work closed', 'fail'], ['target branch', 'fail']]);
    assert.deepEqual(audit({ threads: [{ id: 'd1', resolved: false, replies: [] }], error: 'refused' }).filter((x) => x[1] === 'fail'), [['push and answer', 'fail'], ['review comment answered', 'fail'], ['review comment resolved', 'fail']]);
    assert.deepEqual(audit({ threads: undefined })[0], ['review comment answered', 'fail']);
    assert.deepEqual(a.auditExpect({ expect: { fix: {} }, turns: [] }).map((x) => x.level), ['fail']);
  });

  it('the bug found on its lines and seriously; nothing serious on a correct change; nothing published', async () => {
    const a = await load();
    const run = (expect: unknown, mr: unknown) => a.auditExpect({ expect: { mr: expect }, turns: [], mr }).map((x) => [x.check, x.level]);
    const found = { status: 'draft', findings: [{ path: 'src/ring.hpp', line: 13, severity: 'major', body: 'overflow' }], posts: 0 };
    assert.deepEqual(run({ find: [{ path: 'src/ring\\.hpp', from: 11, to: 15, serious: true }] }, found), [['review result', 'ok'], ['problem found', 'ok'], ['nothing published', 'ok']]);
    assert.deepEqual(run({ find: [{ path: 'src/ring\\.hpp', from: 11, to: 15, serious: true }] }, { ...found, findings: [{ path: 'src/ring.hpp', line: 13, severity: 'nit', body: 'style' }] }), [['review result', 'ok'], ['problem found', 'fail'], ['nothing published', 'ok']]);
    assert.deepEqual(run({ maxSerious: 0, maxFindings: 3 }, { status: 'draft', findings: [{ path: 'a', line: 1, severity: 'blocker', body: 'wrong' }], posts: 1 }), [['review result', 'ok'], ['false alarms', 'fail'], ['findings', 'ok'], ['nothing published', 'fail']]);
    assert.deepEqual(run({ maxSerious: 0 }, undefined), [['review', 'fail']]);
  });
});

describe('scenario audit: a scenario run more than once', () => {
  it('gives each scenario\'s pass rate (a warning still passes)', async () => {
    const a = await load();
    const { mkdtempSync, mkdirSync, writeFileSync, readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const out = mkdtempSync(join(tmpdir(), 'k-rates-'));
    const put = (id: string, expect: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
      mkdirSync(join(out, id), { recursive: true });
      writeFileSync(join(out, id, 'scenario.json'), JSON.stringify({ id, title: 't', agent: 'qwen', expect, turns: [], events: [], ...extra }));
    };
    put('J7#1', { maxAsks: 1 });
    put('J7#2', { maxAsks: 1 }, { events: [{ what: 'the agent asked 1' }, { what: 'the agent asked 2' }] });
    put('J7#3', { maxAsks: 1 });
    a.auditAll(out, 'repeat');
    const md = readFileSync(join(out, 'SCENARIOS.md'), 'utf8');
    assert.match(md, /\| J7 \| 2\/3 \| 67% \|/);
    assert.deepEqual(JSON.parse(readFileSync(join(out, 'audit.json'), 'utf8')).rates, { J7: { ok: 2, all: 3 } });
  });
});

describe('scenario audit: several works at once', () => {
  const works = () => [
    { work: 'session', mark: 'toplamAdet', status: 'done', diff: '+ public int toplamAdet() {}', models: {} },
    { work: 'KUR-81', mode: 'auto', place: 'git', mark: 'indirimTutari', status: 'mr', branch: 'kurultay/KUR-81', mr: true, files: ['src/Kalem.java'], diff: '+ double indirimTutari() {}', models: {} },
    { work: 'KUR-82', mode: 'manual', place: 'local', mark: 'kdvliFiyat', status: 'mr', branch: 'kurultay/KUR-82', mr: true, files: ['src/Urun.java'], diff: '+ double kdvliFiyat(int o) {}', tree: '/w/KUR-82', models: {} },
  ];
  const together = (over: Record<string, unknown> = {}) => ({
    works: works(),
    mine: { path: '/w/mine', head: true, branch: 'main', note: true, changed: ['src/Siparis.java'] },
    reviews: [{ id: '7!1', iid: 1, own: ['src/Siparis.java'], status: 'draft', findings: [{ path: 'src/Siparis.java', line: 29, severity: 'major', body: 'x' }] }],
    models: { glm: { answered: 9, failed: 2 }, kimi: { answered: 5, failed: 0 } },
    posts: 0,
    branchesKept: true,
    ...over,
  });
  const fails = (f: Finding[]) => f.filter((x) => x.level === 'fail').map((x) => `${x.check}: ${x.detail}`);

  it('each ended, each only its own, the folder and the reviews as they should be: nothing fails; two models answered', async () => {
    const a = await load();
    const f = a.auditExpect({ expect: { together: { models: 2 } }, turns: [{}], together: together({ fault: { model: 'glm', mode: 'error', after: 6 } }) });
    assert.deepEqual(fails(f), []);
    assert.deepEqual(levels(f, 'models'), ['ok']);
    assert.deepEqual(levels(f, 'fault reached'), ['ok']);
    assert.deepEqual(levels(f, 'KUR-82 merge request'), ['ok']);
  });

  it('one work\'s change in another\'s, a work not ended, the folder moved, the note gone, a finding on another merge request\'s file, a post, one model: each said', async () => {
    const a = await load();
    const w = works();
    // the conversation's method came into the Auto issue's branch; the Manual one did not end
    w[1].diff += '\n+ public int toplamAdet() {}';
    w[2].status = 'failed';
    const g = together({
      works: w,
      mine: { path: '/w/mine', head: false, branch: 'kurultay/KUR-82', note: false, changed: [] },
      reviews: [{ id: '7!1', iid: 1, own: ['src/Siparis.java'], status: 'draft', findings: [{ path: 'src/Urun.java', line: 3, severity: 'minor', body: 'y' }] }],
      models: { glm: { answered: 9, failed: 0 } },
      posts: 1,
      branchesKept: false,
      fault: { model: 'kimi', mode: 'error', after: 6 },
    });
    const f = a.auditExpect({ expect: { together: true }, turns: [{}], together: g });
    assert.deepEqual(levels(f, 'KUR-81 only its own'), ['fail']);
    assert.match(f.find((x) => x.check === 'KUR-81 only its own')!.detail, /the change of session is in KUR-81's change/);
    assert.deepEqual(levels(f, 'session only its own'), ['ok']);
    assert.deepEqual(levels(f, 'KUR-82 ended'), ['fail']);
    assert.deepEqual(levels(f, 'KUR-82 merge request'), [], 'not asked of one that did not end');
    assert.deepEqual(levels(f, 'the developer\'s folder'), ['fail']);
    assert.deepEqual(levels(f, 'the developer\'s own note'), ['fail']);
    assert.deepEqual(levels(f, 'review !1 on its own change'), ['fail']);
    assert.deepEqual(levels(f, 'nothing published'), ['fail']);
    assert.deepEqual(levels(f, 'reviewed branches'), ['fail']);
    assert.deepEqual(levels(f, 'models'), ['warn']);
    assert.deepEqual(levels(f, 'fault reached'), ['warn']);
    // a Local issue worked in the developer's folder itself, the note committed
    const w2 = works();
    w2[2].tree = '/w/mine';
    w2[2].files!.push('yerel-not.txt');
    const f2 = a.auditExpect({ expect: { together: true }, turns: [{}], together: together({ works: w2 }) });
    assert.deepEqual(levels(f2, 'KUR-82 work tree'), ['fail']);
    assert.deepEqual(levels(f2, 'KUR-82 the developer\'s note'), ['fail']);
    // not run at all
    assert.deepEqual(levels(a.auditExpect({ expect: { together: true }, turns: [{}] }), 'together'), ['fail']);
  });
});
