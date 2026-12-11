import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { errorKey, hasTool, newErrors } from '../../src/agent/compile-check.js';
import { LoopGuard } from '../../src/agent/loop-guard.js';
import { RepetitionDetector, cutRepetition, findRepetition } from '../../src/agent/repetition.js';
import { applyReplacement, replaceLines, stripLineNumbers } from '../../src/agent/edits.js';
import { executeTool, toolSpecs, type ToolContext } from '../../src/agent/tools.js';
import { Materializer, Overlay } from '../../src/agent/workspace.js';
import { ProjectIndex } from '../../src/index/project-index.js';
import { classifyJob, cleanLog, logExcerpt } from '../../src/integrations/gitlab-ci.js';
import { markRepetition, readStream } from '../../src/llm/client.js';
import { WorkLog } from '../../src/desktop/worklog.js';
import { applyFields, fromScreen, readSettingsView, saveSettings, toScreen } from '../../src/desktop/settings.js';
import { ensureSettingsFile, loadConfig } from '../../src/config.js';
import { getPath, SETTINGS_CATALOG, UPDATE_URL } from '../../src/settings-catalog.js';
import { config, tmpProject } from '../helpers.js';

const root = join(import.meta.dirname, '..', '..', '..');

function sse(chunks: unknown[], piece = 9): { stream: ReadableStream<Uint8Array>; cancelled: () => boolean } {
  const text = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
  let cancelled = false;
  const enc = new TextEncoder().encode(text);
  let i = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(ctrl) {
      if (i >= enc.length) return ctrl.close();
      ctrl.enqueue(enc.slice(i, i + piece));
      i += piece;
    },
    cancel() {
      cancelled = true;
    },
  });
  return { stream, cancelled: () => cancelled };
}

describe('text repetition', () => {
  it('finds a sentence the model keeps repeating', () => {
    const loop = 'I will now read the file src/Main.java to check the method. ';
    const rep = findRepetition('Let me look at the code first.\n' + loop.repeat(40));
    assert.ok(rep);
    assert.ok(loop.includes(rep.sample) || (loop + loop).includes(rep.sample));
  });

  it('finds a long paragraph repeated word for word', () => {
    const words = ['header', 'payload', 'checksum', 'length', 'version', 'flags', 'source', 'target', 'sequence', 'timestamp', 'priority', 'channel'];
    const para = words.map((w, i) => `Field ${w} sits at offset ${i * 7}; ${i % 2 ? 'it is optional' : 'the decoder requires it'} in ${w.length > 6 ? 'long' : 'short'} frames.`).join(' ') + '\n';
    assert.ok(para.length > 500);
    assert.equal(findRepetition(para.repeat(3)), undefined, 'three rounds are still allowed');
    assert.ok(findRepetition(para.repeat(8)));
    // a similar but not identical text (numbers move on) is not cut: only exact loops are
    assert.equal(findRepetition(Array.from({ length: 40 }, (_, i) => `Now checking item ${i} of the list against the spec. `).join('')), undefined);
  });

  it('works when the text arrives in small pieces', () => {
    const d = new RepetitionDetector();
    const text = 'Checking the alarm threshold again. '.repeat(60);
    let hit = -1;
    for (let i = 0; i < text.length; i += 3) if (d.push(text.slice(i, i + 3)) && hit < 0) hit = i;
    assert.ok(hit > 0 && hit < text.length, 'detected before the end of the stream');
  });

  it('does not flag real documents (README, CHANGELOG)', () => {
    for (const f of ['README.md', 'CHANGELOG.md']) {
      const text = readFileSync(join(root, f), 'utf8');
      assert.equal(findRepetition(text), undefined, f);
    }
  });

  it('does not analyse code blocks (code repeats legitimately)', () => {
    const code = '```java\n' + Array.from({ length: 40 }, () => '    assertEquals(expectedValue, parser.parse(inputFrame));\n').join('') + '```\n';
    assert.equal(findRepetition('Here is the test:\n' + code + 'Done.'), undefined);
    // the same lines outside a code block are a loop
    assert.ok(findRepetition(Array.from({ length: 40 }, () => 'assertEquals(expectedValue, parser.parse(inputFrame));\n').join('')));
    // a fence split across pieces still counts as a fence
    const d = new RepetitionDetector();
    for (const piece of ['Code:\n`', '``', 'c\n', ...Array.from({ length: 40 }, () => 'x = compute(a, b, c); y = compute(b, c, a);\n'), '``', '`\n']) d.push(piece);
    assert.equal(d.detected, undefined);
  });

  it('does not analyse text-protocol tool calls (file contents repeat legitimately)', () => {
    const content = Array.from({ length: 60 }, () => '    assertEquals(expectedValue, parser.parse(inputFrame));\\n').join('');
    const call = `<tool_call>\n{"name":"write_file","arguments":{"path":"T.java","content":"${content}"}}\n</tool_call>`;
    assert.equal(findRepetition('I will write the test now.\n' + call + '\nWritten.'), undefined);
    const d = new RepetitionDetector();
    for (let i = 0; i < call.length; i += 5) d.push(call.slice(i, i + 5));
    assert.equal(d.detected, undefined);
  });

  it('ignores runs of separators and whitespace', () => {
    assert.equal(findRepetition('='.repeat(2000) + '\n' + ' '.repeat(2000) + '-'.repeat(2000)), undefined);
  });

  it('cuts after the second round', () => {
    const loop = 'The value is clamped to the configured range here. ';
    const text = 'Intro. ' + loop.repeat(50);
    const rep = findRepetition(text)!;
    const cut = cutRepetition(text, rep);
    assert.ok(cut.length < text.length / 4);
    assert.ok(cut.startsWith('Intro. '));
  });

  it('a stream that loops is closed and marked "repetition"', async () => {
    const chunks = [{ choices: [{ delta: { content: 'Plan: ' } }] }, ...Array.from({ length: 400 }, () => ({ choices: [{ delta: { content: 'I need to check the window size again. ' } }] }))];
    const s = sse(chunks);
    const r = await readStream(s.stream, Date.now(), 'm@e', undefined, undefined, { stopOnRepetition: true });
    assert.equal(r.finishReason, 'repetition');
    assert.ok(r.content.length < 1000, `cut (${r.content.length})`);
    assert.ok(s.cancelled(), 'the request was closed');
  });

  it('reasoning that loops is cut too; tool calls already streamed are kept', async () => {
    const chunks = [
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'read_file', arguments: '{"path":"a"}' } }] } }] },
      ...Array.from({ length: 300 }, () => ({ choices: [{ delta: { reasoning_content: 'Wait, maybe the bug is in the loop. ' } }] })),
    ];
    const r = await readStream(sse(chunks).stream, Date.now(), 'm@e', undefined, undefined, { stopOnRepetition: true });
    assert.equal(r.finishReason, 'repetition');
    assert.equal(r.toolCalls[0]?.function.name, 'read_file');
    assert.ok(r.thinking.length < 1000);
  });

  it('without the option the stream is read to the end (structured calls)', async () => {
    const chunks = Array.from({ length: 100 }, () => ({ choices: [{ delta: { content: 'I need to check the window size again. ' } }] }));
    const r = await readStream(sse(chunks).stream, Date.now(), 'm@e');
    assert.equal(r.finishReason, 'stop');
    assert.equal(r.content.length, 100 * 'I need to check the window size again. '.length - 1);
  });

  it('a normal answer is not touched', async () => {
    const chunks = 'I read the file and found the off-by-one error in the loop bound; fixing it now.'.split(' ').map((w) => ({ choices: [{ delta: { content: w + ' ' } }] }));
    const r = await readStream(sse(chunks).stream, Date.now(), 'm@e', undefined, undefined, { stopOnRepetition: true });
    assert.equal(r.finishReason, 'stop');
    assert.ok(r.content.endsWith('now.'));
  });

  it('non-streamed answers are checked after the fact', () => {
    const base = { thinking: '', toolCalls: [], usage: { promptTokens: 1, completionTokens: 1 }, ttftMs: 1, durationMs: 1, model: 'm' };
    const ok = markRepetition({ ...base, content: 'fine', finishReason: 'stop' });
    assert.equal(ok.finishReason, 'stop');
    const bad = markRepetition({ ...base, content: 'Same old sentence repeated by the model. '.repeat(60), finishReason: 'length' });
    assert.equal(bad.finishReason, 'repetition');
  });
});

describe('LoopGuard – text', () => {
  it('warns on the same long text three times', () => {
    const g = new LoopGuard();
    const t = 'I have analysed the code. The frame decoder reads the header, then the payload, then validates the checksum. Next I will look at the parser to see where the length is computed and compare it to the spec.';
    assert.ok(t.length >= 200);
    const v = [1, 2, 3].map(() => g.recordText(t));
    assert.deepEqual(v.map((x) => x.action), ['ok', 'ok', 'warn']);
    assert.equal(v[2].action === 'warn' && v[2].kind, 'monologue');
  });

  it('short texts never count', () => {
    const g = new LoopGuard();
    assert.ok([1, 2, 3, 4, 5].every(() => g.recordText('Reading the file.').action === 'ok'));
  });

  it('cut replies: warn, then stop at the third in a row; a normal reply resets', () => {
    const g = new LoopGuard();
    assert.equal(g.recordText('x', true).action, 'warn');
    assert.equal(g.recordText('x', true).action, 'warn');
    assert.equal(g.recordText('fine').action, 'ok');
    assert.equal(g.recordText('x', true).action, 'warn');
    assert.equal(g.recordText('x', true).action, 'warn');
    const v = g.recordText('x', true);
    assert.equal(v.action, 'stop');
    assert.equal(v.action === 'stop' && v.kind, 'repetition');
  });
});

describe('syntax gate', () => {
  const gcc = hasTool('gcc') || hasTool('cc') || hasTool('clang');
  const javac = hasTool('javac');
  function setup(files: Record<string, string>, gate?: 'reject' | 'warn') {
    const root = tmpProject(files);
    const cfg = config({ endpoints: [{ name: 'e', baseUrl: 'http://127.0.0.1:1/v1' }], tools: gate ? { syntaxGate: gate } : {} });
    const index = new ProjectIndex(root, join(root, '.kurultay'));
    index.build();
    const ctx: ToolContext = { workerId: 'w', root, overlay: new Overlay('w', root), index, materializer: new Materializer(root, join(root, '.kurultay')), config: cfg, readFiles: new Set(), writtenFiles: new Set(), staleFiles: new Set() };
    return ctx;
  }

  it('compares errors without their positions', () => {
    assert.equal(errorKey("src/a.c:12:5: error: 'x' undeclared"), "error: 'x' undeclared");
    assert.deepEqual(newErrors(["a.c:3:1: error: 'x' undeclared"], ["a.c:9:1: error: 'x' undeclared", 'a.c:10:2: error: expected \';\' before \'}\' token']), ["a.c:10:2: error: expected ';' before '}' token"]);
    // two of a kind after, one before: one is new
    assert.equal(newErrors(['a:1: error: E'], ['a:5: error: E', 'a:7: error: E']).length, 1);
  });

  it('C: errors the file already had are not the model\'s', { skip: !gcc }, async () => {
    const ctx = setup({ 'src/a.c': 'int f(void) {\n  return undefined_thing;\n}\nint g(void) {\n  return 1;\n}\n' });
    await executeTool('read_file', { path: 'src/a.c' }, ctx);
    const r = await executeTool('edit_file', { path: 'src/a.c', old_text: '  return 1;', new_text: '  return 2;' }, ctx);
    assert.equal(r.isError, undefined);
    assert.doesNotMatch(r.output, /found compile errors/);
    assert.match(r.output, /1 error was already in src\/a\.c before your edit/);
    // a new error of its own is reported, the old one still named as old
    const r2 = await executeTool('edit_file', { path: 'src/a.c', old_text: '  return 2;', new_text: '  return other_missing;' }, ctx);
    assert.equal(r2.isError, undefined, 'a semantic error is kept (it can be a step of a larger change)');
    assert.match(r2.output, /found compile errors[\s\S]*other_missing/);
    assert.doesNotMatch(r2.output.split('already')[0], /undefined_thing/);
  });

  it('C: a syntax error is taken back; one that follows from a name not declared yet is not', { skip: !gcc }, async () => {
    const ctx = setup({ 'src/a.c': 'int f(void) {\n  return 1;\n}\n' });
    await executeTool('read_file', { path: 'src/a.c' }, ctx);
    const bad = await executeTool('edit_file', { path: 'src/a.c', old_text: '  return 1;', new_text: '  return 1 +;' }, ctx);
    assert.equal(bad.isError, true);
    assert.match(bad.output, /NOT applied[\s\S]*expected expression/);
    // a type the model declares in its next edit: "unknown type name" comes with "expected …" – kept
    const next = await executeTool('edit_file', { path: 'src/a.c', old_text: 'int f(void) {', new_text: 'Window make(void);\nint f(void) {' }, ctx);
    assert.equal(next.isError, undefined, next.output);
    assert.match(next.output, /found compile errors/);
  });

  it('C: a new file with broken syntax is not created', { skip: !gcc }, async () => {
    const ctx = setup({ 'src/a.c': 'int a;\n' });
    const r = await executeTool('write_file', { path: 'src/b.c', content: 'int b(void) {\n  return 1;\n' }, ctx);
    assert.equal(r.isError, true);
    assert.match(r.output, /NOT applied/);
    assert.equal(ctx.overlay.read('src/b.c'), undefined);
    assert.deepEqual(ctx.overlay.changedFiles(), []);
    assert.ok(!ctx.writtenFiles!.has('src/b.c'));
  });

  it('Java: a syntax error is taken back, a semantic one is kept and reported', { skip: !javac }, async () => {
    const app = 'package com.acme;\npublic class App {\n  int run() { return 1; }\n}\n';
    const ctx = setup({ 'src/main/java/com/acme/App.java': app });
    await executeTool('read_file', { path: 'src/main/java/com/acme/App.java' }, ctx);
    const bad = await executeTool('edit_file', { path: 'src/main/java/com/acme/App.java', old_text: 'return 1; }', new_text: 'return 1 }' }, ctx);
    assert.equal(bad.isError, true);
    assert.match(bad.output, /NOT applied[\s\S]*';' expected/);
    assert.equal(ctx.overlay.read('src/main/java/com/acme/App.java'), app);
    const sem = await executeTool('edit_file', { path: 'src/main/java/com/acme/App.java', old_text: 'return 1; }', new_text: 'return Util.twice(1); }' }, ctx);
    assert.equal(sem.isError, undefined);
    assert.match(sem.output, /found compile errors[\s\S]*cannot find symbol/);
  });

  it('"warn" keeps a broken edit (the old behaviour)', { skip: !javac }, async () => {
    const ctx = setup({ 'src/A.java': 'public class A { int x = 1; }\n' }, 'warn');
    await executeTool('read_file', { path: 'src/A.java' }, ctx);
    const r = await executeTool('edit_file', { path: 'src/A.java', old_text: 'int x = 1;', new_text: 'int x = 1' }, ctx);
    assert.equal(r.isError, undefined);
    assert.match(r.output, /found compile errors/);
    assert.match(ctx.overlay.read('src/A.java')!, /int x = 1 }/);
  });
});

describe('edit matching and replace_lines', () => {
  const file = 'int main(void) {\n    int a  =  1;\n\n    return a;\n}\n';

  it('spacing inside lines does not stop a match', () => {
    assert.equal(applyReplacement(file, 'int a = 1;', 'int a = 2;'), file.replace('int a  =  1;', 'int a = 2;'));
  });

  it('blank lines left out of the search text still match', () => {
    const out = applyReplacement(file, '    int a  =  1;\n    return a;', '    int a = 3;\n    return a;');
    assert.equal(out, 'int main(void) {\n    int a = 3;\n    return a;\n}\n');
  });

  it('text copied with the read_file gutter is matched without it', () => {
    const out = applyReplacement(file, '2│     int a  =  1;\n3│ \n4│     return a;', '2│     int a = 5;\n3│ \n4│     return a;');
    assert.equal(out, file.replace('int a  =  1;', 'int a = 5;'));
    assert.equal(stripLineNumbers('3│ a\n2│ b'), undefined, 'numbers must go up');
    assert.equal(stripLineNumbers('1: a\n2: b'), undefined, 'only the read_file gutter');
  });

  it('every new step still needs one unambiguous match', () => {
    assert.throws(() => applyReplacement('x  =  1;\ny = 2;\nx = 1;\n', 'x = 1 ;', 'x = 9;'), /not found/);
    assert.throws(() => applyReplacement('a\n\nb\nc\na\n\nb\n', 'a\nb', 'z'), /matches 2 places/);
  });

  it('replace_lines checks its anchors', () => {
    assert.equal(replaceLines(file, 2, 2, 'int a  =  1;', undefined, '    int a = 7;'), file.replace('int a  =  1;', 'int a = 7;'));
    assert.equal(replaceLines(file, 2, 4, '    int a = 1;', 'return a;', '    return 1;'), 'int main(void) {\n    return 1;\n}\n');
    assert.throws(() => replaceLines(file, 2, 2, 'int b = 1;', undefined, 'x'), /line 2 is not "int b = 1;"[\s\S]*2│/);
    assert.throws(() => replaceLines(file, 2, 4, 'int a = 1;', 'return b;', 'x'), /line 4 is not/);
    assert.throws(() => replaceLines(file, 0, 2, 'x', undefined, 'x'), /outside the file/);
    assert.throws(() => replaceLines(file, 3, 9, '', undefined, 'x'), /outside the file \(1-5\)/);
    assert.equal(replaceLines('a\r\nb\r\nc\r\n', 2, 2, 'b', undefined, 'B'), 'a\r\nB\r\nc\r\n', 'CRLF kept');
    assert.equal(replaceLines('a\nb\nc\n', 2, 2, '2│ b', undefined, ''), 'a\nc\n', 'empty new_text deletes; a gutter in the anchor is fine');
  });

  it('the replace_lines tool edits, refuses stale anchors and is hidden unless offered', async () => {
    const root = tmpProject({ 'src/a.txt': 'one\ntwo\nthree\n' });
    const cfg = config({ endpoints: [{ name: 'e', baseUrl: 'http://127.0.0.1:1/v1' }] });
    const index = new ProjectIndex(root, join(root, '.kurultay'));
    index.build();
    const ctx: ToolContext = { workerId: 'w', root, overlay: new Overlay('w', root), index, materializer: new Materializer(root, join(root, '.kurultay')), config: cfg, readFiles: new Set(), writtenFiles: new Set(), staleFiles: new Set() };
    const ok = await executeTool('replace_lines', { path: 'src/a.txt', start_line: 2, end_line: 2, first_line: 'two', new_text: 'TWO' }, ctx);
    assert.match(ok.output, /Edited: src\/a\.txt \(lines 2-2\)/);
    assert.equal(ctx.overlay.read('src/a.txt'), 'one\nTWO\nthree\n');
    const stale = await executeTool('replace_lines', { path: 'src/a.txt', start_line: 2, end_line: 2, first_line: 'two', new_text: 'x' }, ctx);
    assert.equal(stale.isError, true);
    assert.equal(ctx.overlay.read('src/a.txt'), 'one\nTWO\nthree\n');
    const hidden = await executeTool('replace_lines', { path: 'src/a.txt', start_line: 1, end_line: 1, first_line: 'one', new_text: 'x' }, { ...ctx, hidden: new Set(['replace_lines']) });
    assert.equal(hidden.isError, true);
    assert.ok(!toolSpecs(undefined, { hidden: new Set(['replace_lines']) }).some((t) => t.function.name === 'replace_lines'));
  });
});

describe('CI failures', () => {
  const job = (failure_reason?: string) => ({ id: 1, name: 'build', failure_reason });
  it('tells the environment from the code', () => {
    assert.equal(classifyJob(job('runner_system_failure'), 'x').kind, 'env');
    assert.equal(classifyJob(job('script_failure'), '[ERROR] Failed to execute goal: Could not resolve dependencies for project a:b:1').kind, 'env');
    assert.equal(classifyJob(job('script_failure'), 'fatal: unable to access https://git/: Could not resolve host: git').kind, 'env');
    assert.equal(classifyJob(job('script_failure'), 'g++: fatal error: Killed signal terminated program cc1plus\nNo space left on device').kind, 'env');
    const code = classifyJob(job('script_failure'), 'src/Main.java:12: error: cannot find symbol\n  symbol: method foo()\n[INFO] BUILD FAILURE');
    assert.equal(code.kind, 'code');
    assert.match(code.excerpt, /cannot find symbol/);
    assert.equal(classifyJob(job(undefined), 'Tests run: 5, Failures: 1\nFAILED').kind, 'code');
  });

  it('cleans the log and keeps the error lines with the end of it', () => {
    assert.equal(cleanLog('\x1b[31mred\x1b[0m\r\nsection_start:1700000000:build_script\rline'), 'red\nline');
    const long = Array.from({ length: 2000 }, (_, i) => (i === 500 ? 'a.c:3:1: error: expected expression' : `compiling unit ${i}`)).join('\n');
    const ex = logExcerpt(long);
    assert.match(ex, /error: expected expression/);
    assert.match(ex, /compiling unit 1999$/);
    assert.ok(ex.length <= 8100);
    assert.ok(!ex.includes('compiling unit 1000\n'), 'the middle is left out');
  });
});

describe('v0.3.0 – small parts', () => {
  it('a loop after a long text is still found (old text is dropped as it goes)', () => {
    const prose = Array.from({ length: 900 }, (_, i) => `Sentence number ${i} talks about a different part of the system. `).join('');
    assert.ok(prose.length > 40_000);
    assert.equal(findRepetition(prose), undefined);
    assert.ok(findRepetition(prose + 'Retrying the same step once more now. '.repeat(60)));
  });

  it('the desktop work log shows an explore helper as a step and keeps the agent\'s todo list', () => {
    const log = new WorkLog('session', () => 0);
    const ev = (type: string, source: string, data: Record<string, unknown> = {}) => log.onEvent({ type, source, data, ts: 0 } as never);
    ev('worker.start', 'T1-1', { model: 'a@e' });
    ev('worker.todos', 'T1-1', { todos: [{ content: 'fix', status: 'in_progress' }] });
    ev('worker.start', 'T1-1.explore1', { model: 'a@e', task: 'Where is the frame length checked?' });
    ev('worker.tool', 'T1-1.explore1', { tool: 'read_file', args: { path: 'a.c' } });
    ev('worker.end', 'T1-1.explore1', { status: 'done', steps: 3 });
    assert.deepEqual([log.todos.map((t) => t.content), log.todoOwner], [['fix'], 'T1-1']);
    const lines = log.snapshot().stages.flatMap((s) => s.lines.map((l) => l.what));
    assert.ok(lines.some((l) => /a helper agent looks into: Where is the frame length checked\?/.test(l)));
    assert.ok(lines.some((l) => /the helper answered after 3 steps/.test(l)));
  });
});

describe('settings: every setting in settings.json and on the screen', () => {
  const withHome = <T>(fn: (home: string) => T): T => {
    const prev = process.env.KURULTAY_HOME;
    const home = tmpProject({});
    process.env.KURULTAY_HOME = home;
    try {
      return fn(home);
    } finally {
      if (prev === undefined) delete process.env.KURULTAY_HOME;
      else process.env.KURULTAY_HOME = prev;
    }
  };

  it('the catalogue describes every setting fully', () => {
    const paths = SETTINGS_CATALOG.map((d) => d.path);
    assert.equal(new Set(paths).size, paths.length, 'no setting twice');
    for (const d of SETTINGS_CATALOG) {
      assert.ok(d.help.length >= 30, `${d.path}: a real explanation`);
      assert.ok(d.values || d.options?.length, `${d.path}: says which values it takes`);
      if (d.type === 'enum') assert.ok(d.options!.some((o) => o.value === d.default), `${d.path}: the default is one of the options`);
      if (d.type === 'number') assert.equal(typeof d.default, 'number', d.path);
      if (d.type === 'boolean') assert.equal(typeof d.default, 'boolean', d.path);
    }
    // the screen shows what a user changes; the rest stays in settings.json
    const shown = SETTINGS_CATALOG.filter((d) => !d.advanced).map((d) => d.path);
    assert.ok(shown.length >= 20 && shown.length <= 40, `a short list on the screen (${shown.length})`);
    for (const p of ['tools.javaRelease', 'orchestrator.raceWidth', 'tools.osSandbox', 'embeddings.mode']) assert.ok(!shown.includes(p), `${p} is for special cases`);
    for (const p of ['verify.build', 'verify.test', 'orchestrator.maxStepsPerWorker', 'jira.intervalMinutes', 'llm.timeoutMs']) assert.ok(shown.includes(p), p);
    // the new settings of this version are there
    for (const p of ['tools.syntaxGate', 'orchestrator.subagents', 'orchestrator.subagentSteps', 'gitlab.followPipeline', 'gitlab.pipelineFixRounds', 'gitlab.pipelineWaitMinutes', 'lsp.servers']) assert.ok(paths.includes(p), p);
  });

  it('settings.json with every default changes nothing: the same configuration as without it', () => {
    withHome((home) => {
      writeFileSync(join(home, 'config.json'), JSON.stringify({ baseUrl: 'http://x/v1', models: ['m'] }));
      const without = loadConfig(home).config;
      assert.equal(ensureSettingsFile(), join(home, 'settings.json'));
      const withAll = loadConfig(home).config;
      // what the code does when a setting is left out (its fallbacks)
      const fallback: Record<string, unknown> = {
        'llm.hedge': true, 'llm.hedgeMinMs': 30_000, 'llm.quickStructured': true, 'llm.microcompactAt': 0.6, 'llm.compactAt': 0.85,
        'jira.intervalMinutes': 5, 'jira.pollSeconds': 30, 'jira.maxWaitMinutes': 120, 'jira.retryMinutes': 5, 'jira.analyze': true, 'jira.reanalyzeFiles': 30, 'jira.comment': true, 'jira.describeBranch': true, 'jira.repos': {},
        'gitlab.followPipeline': true, 'gitlab.pipelineFixRounds': 2, 'gitlab.pipelineWaitMinutes': 120,
        'orchestrator.subagents': true, 'orchestrator.subagentSteps': 15, 'orchestrator.testFirst': true, 'orchestrator.approvePlan': false, 'orchestrator.maxTokens': 0, 'orchestrator.maxMinutes': 0, 'orchestrator.saveTrajectories': true,
        'orchestrator.localize': true, 'orchestrator.parallelLocalize': true, 'orchestrator.fastPath': true, 'orchestrator.fastPathMaxFiles': 6, 'orchestrator.planDrafts': 1, 'orchestrator.repeatModels': true, 'orchestrator.cascade': true, 'orchestrator.crossTest': true, 'orchestrator.speedBand': 3,
        'orchestrator.raceGrace': 0.5, 'orchestrator.raceGraceMinSeconds': 90, 'orchestrator.raceGraceVerified': 0.15, 'orchestrator.raceGraceVerifiedMinSeconds': 15,
        'tools.syntaxGate': 'reject', 'tools.javaRelease': 0, 'tools.readAhead': true, 'tools.readCache': true, 'tools.maxToolOutputChars': 8000, 'tools.toolOutputPreviewChars': 4000,
        'tools.commandPolicy': 'deny', 'tools.allowPatterns': [], 'tools.allowNetworkCommands': false, 'tools.scrubEnv': true, 'tools.envPassthrough': [], 'tools.osSandbox': 'off', 'tools.osSandboxNetwork': false, 'tools.osSandboxWritable': [],
        'verify.fromPipeline': true, 'verify.fromBuildSystem': true, 'verify.fixFailures': true, 'verify.earlyBaseline': true, 'verify.variables': {},
        'embeddings.mode': 'auto', 'lsp.servers': {}, 'mcp.servers': {}, 'tools.mcpToolBudgetTokens': 1500,
        // the desktop app reads these from the settings view, with the same defaults
        'update.url': UPDATE_URL, 'update.check': true,
        'review.language': 'Turkish',
      };
      // "Kurultay decides" and empty texts are the same as leaving the setting out
      const unset = new Set(['tools.editFormat', 'tools.readWindow', 'orchestrator.primaryModel', 'jira.transition', 'jira.jql', 'gitlab.workDir', 'gitlab.url', 'verify.pipelineFile', 'embeddings.endpoint', 'embeddings.model', 'update.token', 'update.user']);
      for (const d of SETTINGS_CATALOG) {
        const a = getPath(without, d.path);
        const b = getPath(withAll, d.path);
        if (unset.has(d.path)) assert.ok(b === undefined || b === a, `${d.path}: not set (${JSON.stringify(b)})`);
        else if (a !== undefined) assert.deepEqual(b, a, `${d.path}: the default the code has`);
        else assert.deepEqual(b, fallback[d.path], `${d.path}: the code's fallback`);
      }
    });
  });

  it('settings.json gets the settings of a later version; the values in it stay', () => {
    withHome((home) => {
      writeFileSync(join(home, 'settings.json'), JSON.stringify({ $comment: 'mine', llm: { idleTimeoutMs: 5000 }, jira: { intervalMinutes: 9 }, tools: 'broken' }));
      assert.equal(ensureSettingsFile(), join(home, 'settings.json'));
      const s = JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8'));
      assert.equal(s.$comment, 'mine');
      assert.equal(s.llm.idleTimeoutMs, 5000);
      assert.equal(s.jira.intervalMinutes, 9);
      assert.equal(s.gitlab.followPipeline, true);
      assert.equal(s.orchestrator.subagents, true);
      assert.equal(s.tools, 'broken', 'a section that is not an object is left alone');
      assert.equal(ensureSettingsFile(), undefined, 'nothing missing: not written again');
    });
  });

  it('screen values: units, lists, JSON, wrong input; a value in config.json moves to settings.json', () => {
    const def = (p: string) => SETTINGS_CATALOG.find((d) => d.path === p)!;
    assert.equal(toScreen(def('llm.firstTokenTimeoutMs'), 180_000), 180);
    assert.deepEqual(fromScreen(def('llm.firstTokenTimeoutMs'), 90), { value: 90_000 });
    assert.deepEqual(fromScreen(def('index.maxFileBytes'), 256), { value: 262_144 });
    assert.deepEqual(fromScreen(def('llm.compactAt'), '0.9'), { value: 0.9 });
    assert.match((fromScreen(def('llm.compactAt'), 2) as { error: string }).error, /at most 1/);
    assert.match((fromScreen(def('orchestrator.maxStepsPerWorker'), '') as { error: string }).error, /a number is needed/);
    assert.deepEqual(fromScreen(def('tools.denyPatterns'), [' a ', '', 'b']), { value: ['a', 'b'] });
    assert.deepEqual(fromScreen(def('lsp.servers'), '{"clangd": {"command": "clangd", "extensions": [".c"]}}'), { value: { clangd: { command: 'clangd', extensions: ['.c'] } } });
    assert.match((fromScreen(def('lsp.servers'), '{nope') as { error: string }).error, /not valid JSON/);
    assert.match((fromScreen(def('lsp.servers'), '[1]') as { error: string }).error, /JSON object/);
    assert.match((fromScreen(def('tools.syntaxGate'), 'maybe') as { error: string }).error, /one of reject, warn/);
    assert.equal(toScreen(def('tools.syntaxCheck'), { '.py': 'python -m py_compile {file}' }), 'custom');
    assert.equal(toScreen(def('lsp.servers'), undefined), '{}');
    const r = applyFields({}, { baseUrl: 'http://x/v1', orchestrator: { maxIterations: 6 } }, { 'orchestrator.maxIterations': 3, 'tools.syntaxGate': 'warn', 'tools.syntaxCheck': 'custom', 'lsp.servers': '{bad', 'unknown.key': 1 });
    assert.equal(getPath(r.settings, 'orchestrator.maxIterations'), 3);
    assert.equal(getPath(r.settings, 'tools.syntaxGate'), 'warn');
    assert.equal(getPath(r.settings, 'tools.syntaxCheck'), 'auto', 'custom: what the file has is kept');
    assert.deepEqual(getPath(r.settings, 'lsp.servers'), {}, 'a wrong value is not written');
    assert.equal(r.problems.length, 1);
    assert.ok(r.rawChanged);
    assert.equal(getPath(r.raw, 'orchestrator.maxIterations'), undefined);
    assert.equal(r.raw.baseUrl, 'http://x/v1');
  });

  it('the screen reads every setting with where its value comes from, and saves them', () => {
    withHome((home) => {
      writeFileSync(join(home, 'config.json'), JSON.stringify({ baseUrl: 'http://x/v1', models: ['m'], orchestrator: { maxIterations: 6 } }));
      const v = readSettingsView();
      assert.equal(v.fields.length, SETTINGS_CATALOG.length);
      assert.ok(existsSync(join(home, 'settings.json')), 'settings.json is completed when the screen opens');
      const f = (p: string) => v.fields.find((x) => x.path === p)!;
      assert.deepEqual([f('orchestrator.maxIterations').value, f('orchestrator.maxIterations').from], [6, 'config.json']);
      assert.deepEqual([f('llm.idleTimeoutMs').value, f('llm.idleTimeoutMs').from], [90, 'settings.json']);
      assert.equal(f('tools.denyPatterns').from, 'settings.json');
      const r = saveSettings({ values: { 'orchestrator.maxIterations': 2, 'gitlab.pipelineFixRounds': 0, 'jira.transition': 'In Review' } });
      assert.deepEqual(r.problems, []);
      const s = JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8'));
      assert.deepEqual([s.orchestrator.maxIterations, s.gitlab.pipelineFixRounds, s.jira.transition], [2, 0, 'In Review']);
      assert.equal(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).orchestrator.maxIterations, undefined);
      const c = loadConfig(home).config;
      assert.deepEqual([c.orchestrator.maxIterations, c.gitlab?.pipelineFixRounds, c.jira?.transition], [2, 0, 'In Review']);
    });
  });
});

describe('throwaway files of a run', () => {
  it('the scratch folder and new files named like a check are throwaway; a file the task names is not', async () => {
    const { looksLikeScratch, inScratchDir } = await import('../../src/agent/scratch.js');
    assert.ok(inScratchDir('.kurultay-scratch/check.sh'));
    assert.ok(!inScratchDir('src/.kurultay-scratch.c'));
    for (const p of ['repro.py', 'tests/repro_crash.c', 'selfcheck_test.c', 'self-check.sh', 'tmp/out.txt', 'scratch/a.c', 'test_fix.py', 'quick_test.js', '.kurultay-scratch/x']) assert.ok(looksLikeScratch(p), p);
    for (const p of ['src/temp_sensor.c', 'src/debug_log.c', 'tests/test_parser.c', 'reproducible.md', 'src/tmpl.c', 'docs/scratching.md']) assert.ok(!looksLikeScratch(p), p);
    assert.ok(!looksLikeScratch('tools/repro.py', 'Add tools/repro.py that reproduces the crash'), 'asked for by name');
  });
});

describe('a change of comments alone', () => {
  it('comments and spacing are not a change; code, strings and unknown languages are', async () => {
    const { onlyComments } = await import('../../src/agent/comment-only.js');
    const c = 'int add(int a, int b) {\n  return a + b;\n}\n';
    assert.ok(onlyComments('src/calc.c', c, '// adds two numbers\nint add(int a, int b) {\n  /* the sum */ return a + b; // ok\n}\n'));
    assert.ok(onlyComments('src/calc.c', c, 'int add(int a, int b) {\n\n    return a + b;\n}\n'));
    assert.ok(!onlyComments('src/calc.c', c, 'int add(int a, int b) {\n  return a - b; // fixed\n}\n'));
    assert.ok(!onlyComments('src/u.c', 'const char *u = "http://a";\n', 'const char *u = "http://b";\n'), 'text in a string is code');
    assert.ok(!onlyComments('src/u.c', "char q = '\"'; int x = 1;\n", "char q = '\"'; int x = 2;\n"));
    assert.ok(onlyComments('app/m.py', 'def f(x):\n    return x\n', '# helper\ndef f(x):\n    return x  # same\n'));
    assert.ok(!onlyComments('app/m.py', 'URL = "a#b"\n', 'URL = "a#c"\n'));
    assert.ok(onlyComments('run.sh', 'echo $# ok\n', '# count\necho $# ok\n'), '$# is not a comment');
    assert.ok(!onlyComments('run.sh', 'echo ${#a}\n', 'echo ${#b}\n'));
    assert.ok(onlyComments('pom.xml', '<a>1</a>\n', '<!-- note -->\n<a>1</a>\n'));
    assert.ok(!onlyComments('README.md', 'a\n', 'b\n'), 'an unknown language counts as a change');
    assert.ok(!onlyComments('src/new.c', undefined, '// only a comment\n'), 'a new file is a change');
  });
});

describe('a task given in a session with earlier turns', () => {
  it('its title and requirements come from the request, not from the history before it', async () => {
    const { currentRequest, withHistory } = await import('../../src/orchestrator/planner.js');
    const task = withHistory(['- Question: projeyi indexle → The following is the index', '- Question: selam → Selam!'], 'unit testlerde eksik var mı sence ?');
    assert.match(task, /^Earlier in this session:\n- Question: projeyi indexle/);
    assert.equal(currentRequest(task), 'unit testlerde eksik var mı sence ?');
    assert.equal(withHistory([], 'just this'), 'just this');
    assert.equal(currentRequest('no history\n\nNow:\nnot a marker here'), 'no history\n\nNow:\nnot a marker here');
  });

  it('a build or test command is told apart from other commands', async () => {
    const { isBuildCommand } = await import('../../src/orchestrator/pipeline.js');
    assert.ok(isBuildCommand('cmake --preset clangcl-msvc-release 2>&1 | findstr /i error'));
    assert.ok(isBuildCommand('cd build && ninja'));
    assert.ok(isBuildCommand('mvnw.cmd -q verify'));
    assert.ok(!isBuildCommand('dir /b C:\\projects & echo ===='));
    assert.ok(!isBuildCommand('type CMakePresets.json'));
  });

  it('Kurultay\'s notes reach the agents but are not changes of the request', async () => {
    const { Inbox } = await import('../../src/agent/inbox.js');
    const box = new Inbox();
    box.note('the build cannot run here');
    assert.equal(box.changedSince(0), false, 'a note does not hold a finish back');
    assert.deepEqual(box.unread(), [], 'a note is never handed over after the run');
    box.post('also set b to 3');
    assert.equal(box.changedSince(1), true);
    const r = box.take(0);
    assert.deepEqual(r, { texts: ['also set b to 3'], notes: ['the build cannot run here'], cursor: 2 });
    assert.deepEqual(box.unread(), []);
  });

  it('the agent is told the platform and the shell its commands run in', async () => {
    const { shellNote } = await import('../../src/agent/worker.js');
    assert.match(shellNote('win32'), /^Platform: Windows\. run_command runs in cmd\.exe.*no ls, cat, grep, head, tail, pwd/);
    assert.match(shellNote('linux'), /^Platform: Linux\. run_command runs in bash/);
    assert.match(shellNote('darwin'), /^Platform: macOS\. run_command runs in bash with the BSD tools/);
  });
});
