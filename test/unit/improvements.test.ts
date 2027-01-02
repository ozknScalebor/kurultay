import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { RepetitionDetector, cutRepetition, findRepetition } from '../../src/llm/repetition.js';
import { applyReplacement, stripLineNumbers } from '../../src/probe/edits.js';
import { classifyJob, cleanLog, logExcerpt } from '../../src/integrations/gitlab-ci.js';
import { markRepetition, readStream } from '../../src/llm/client.js';
import { WorkLog } from '../../src/desktop/worklog.js';
import { applyFields, fromScreen, readSettingsView, saveSettings, toScreen } from '../../src/desktop/settings.js';
import { ensureSettingsFile, loadConfig } from '../../src/config.js';
import { getPath, OBSOLETE_SETTINGS, SETTINGS_CATALOG, UPDATE_URL } from '../../src/settings-catalog.js';
import { tmpProject } from '../helpers.js';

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
    for (const p of ['llm.quickStructured', 'update.token', 'jira.describeBranch']) assert.ok(!shown.includes(p), `${p} is for special cases`);
    for (const p of ['agents.session', 'agents.jira', 'agents.review', 'skills.paths', 'mcp.servers', 'jira.intervalMinutes', 'llm.timeoutMs']) assert.ok(shown.includes(p), p);
    // the agents find a project's build and test commands themselves: kept for special cases, off the screen
    for (const p of ['verify.build', 'verify.test']) assert.ok(!shown.includes(p), p);
    // the bundled agents: which one does what, OpenCode by default
    for (const k of ['session', 'jira', 'review']) assert.deepEqual([SETTINGS_CATALOG.find((d) => d.path === `agents.${k}`)!.default, SETTINGS_CATALOG.find((d) => d.path === `agents.${k}`)!.options!.map((o) => o.value)], ['opencode', ['opencode', 'qwen', 'claude']]);
    // nothing of Kurultay's own agent is offered any more
    for (const p of paths) assert.ok(!OBSOLETE_SETTINGS.some((o) => p === o || p.startsWith(`${o}.`)), `${p} belonged to Kurultay's own agent`);
  });

  it('settings.json with every default changes nothing: the same configuration as without it', () => {
    withHome((home) => {
      writeFileSync(join(home, 'config.json'), JSON.stringify({ baseUrl: 'http://x/v1', models: ['m'] }));
      const without = loadConfig(home).config;
      assert.equal(ensureSettingsFile(), join(home, 'settings.json'));
      const withAll = loadConfig(home).config;
      // what the code does when a setting is left out (its fallbacks)
      const fallback: Record<string, unknown> = {
        'llm.quickStructured': true,
        'jira.intervalMinutes': 5, 'jira.pollSeconds': 30, 'jira.maxWaitMinutes': 120, 'jira.retryMinutes': 5, 'jira.comment': true, 'jira.describeBranch': false, 'jira.repos': {},
        // the desktop app reads these with the same defaults (agentFor, the agent host)
        'agents.session': 'opencode', 'agents.jira': 'opencode', 'agents.review': 'opencode', 'agents.permissions': 'ask-commands',
        'gitlab.followPipeline': true, 'gitlab.followMrComments': true, 'gitlab.cleanMerged': true, 'gitlab.pipelineFixRounds': 2, 'gitlab.pipelineWaitMinutes': 120,
        // branchName: no prefix is kurultay/ + the key
        'gitlab.branchPrefix': 'kurultay/{key}',
        'mcp.servers': {},
        // the desktop app reads these from the settings view, with the same defaults
        'update.url': UPDATE_URL, 'update.check': true,
        'review.language': 'Turkish',
      };
      // "Kurultay decides" and empty texts are the same as leaving the setting out
      const unset = new Set(['agents.jiraModel', 'jira.transition', 'jira.jql', 'gitlab.workDir', 'gitlab.url', 'update.token', 'update.user', 'bugs.page']);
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
      writeFileSync(join(home, 'settings.json'), JSON.stringify({ $comment: 'mine', llm: { idleTimeoutMs: 5000 }, jira: { intervalMinutes: 9 }, skills: 'broken' }));
      assert.equal(ensureSettingsFile(), join(home, 'settings.json'));
      const s = JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8'));
      assert.equal(s.$comment, 'mine');
      assert.equal(s.llm.idleTimeoutMs, 5000);
      assert.equal(s.jira.intervalMinutes, 9);
      assert.equal(s.gitlab.followPipeline, true);
      assert.equal(s.agents.session, 'opencode');
      assert.equal(s.skills, 'broken', 'a section that is not an object is left alone');
      assert.equal(ensureSettingsFile(), undefined, 'nothing missing: not written again');
    });
  });

  it('screen values: units, lists, JSON, wrong input; a value in config.json moves to settings.json', () => {
    const def = (p: string) => SETTINGS_CATALOG.find((d) => d.path === p)!;
    assert.equal(toScreen(def('llm.firstTokenTimeoutMs'), 180_000), 180);
    assert.deepEqual(fromScreen(def('llm.firstTokenTimeoutMs'), 90), { value: 90_000 });
    assert.equal(toScreen(def('llm.answerWaitMs'), 600_000), 10, 'the wait of the work, in minutes');
    assert.deepEqual(fromScreen(def('llm.answerWaitMs'), 15), { value: 900_000 });
    assert.ok('error' in fromScreen(def('llm.answerWaitMs'), 0), 'at least a minute');
    assert.ok(!def('llm.answerWaitMs').advanced, 'on the screen');
    assert.deepEqual(fromScreen(def('jira.intervalMinutes'), '7'), { value: 7 });
    assert.match((fromScreen(def('jira.intervalMinutes'), 0) as { error: string }).error, /at least 1/);
    assert.match((fromScreen(def('jira.intervalMinutes'), '') as { error: string }).error, /a number is needed/);
    assert.deepEqual(fromScreen(def('skills.paths'), [' a ', '', 'b']), { value: ['a', 'b'] });
    assert.deepEqual(fromScreen(def('mcp.servers'), '{"tracker": {"command": "node", "args": ["t.js"]}}'), { value: { tracker: { command: 'node', args: ['t.js'] } } });
    assert.match((fromScreen(def('mcp.servers'), '{nope') as { error: string }).error, /not valid JSON/);
    assert.match((fromScreen(def('mcp.servers'), '[1]') as { error: string }).error, /JSON object/);
    assert.match((fromScreen(def('agents.session'), 'openhands') as { error: string }).error, /one of opencode, qwen\b/);
    assert.ok('error' in (fromScreen(def('agents.session'), 'goose') as object), 'an agent no longer in the package is not offered');
    assert.equal(toScreen(def('agents.session'), 'openhands'), 'custom', 'a value the list does not have');
    assert.equal(toScreen(def('mcp.servers'), undefined), '{}');
    const r = applyFields({}, { baseUrl: 'http://x/v1', jira: { intervalMinutes: 6 } }, { 'jira.intervalMinutes': 3, 'agents.session': 'qwen', 'agents.permissions': 'custom', 'mcp.servers': '{bad', 'unknown.key': 1 });
    assert.equal(getPath(r.settings, 'jira.intervalMinutes'), 3);
    assert.equal(getPath(r.settings, 'agents.session'), 'qwen');
    assert.equal(getPath(r.settings, 'agents.permissions'), 'ask-commands', 'custom: what the file has is kept');
    assert.deepEqual(getPath(r.settings, 'mcp.servers'), {}, 'a wrong value is not written');
    assert.deepEqual(Object.keys(r.wrong), ['mcp.servers']);
    assert.match(r.wrong['mcp.servers']!, /not valid JSON/);
    assert.ok(r.rawChanged);
    assert.equal(getPath(r.raw, 'jira.intervalMinutes'), undefined);
    assert.equal(r.raw.baseUrl, 'http://x/v1');
  });

  it('the screen reads every setting with where its value comes from, and saves them', () => {
    withHome((home) => {
      writeFileSync(join(home, 'config.json'), JSON.stringify({ baseUrl: 'http://x/v1', models: ['m'], jira: { intervalMinutes: 6 } }));
      const v = readSettingsView();
      assert.equal(v.fields.length, SETTINGS_CATALOG.length);
      assert.ok(existsSync(join(home, 'settings.json')), 'settings.json is completed when the screen opens');
      const f = (p: string) => v.fields.find((x) => x.path === p)!;
      assert.deepEqual([f('jira.intervalMinutes').value, f('jira.intervalMinutes').from], [6, 'config.json']);
      assert.deepEqual([f('llm.idleTimeoutMs').value, f('llm.idleTimeoutMs').from], [90, 'settings.json']);
      assert.equal(f('agents.session').from, 'settings.json');
      const r = saveSettings({ values: { 'jira.intervalMinutes': 2, 'gitlab.pipelineFixRounds': 0, 'jira.transition': 'In Review', 'agents.jira': 'qwen' } });
      assert.deepEqual(r.problems, []);
      const s = JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8'));
      assert.deepEqual([s.jira.intervalMinutes, s.gitlab.pipelineFixRounds, s.jira.transition, s.agents.jira], [2, 0, 'In Review', 'qwen']);
      assert.equal(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).jira.intervalMinutes, undefined);
      const c = loadConfig(home).config as ReturnType<typeof loadConfig>['config'] & { agents?: Record<string, string> };
      assert.deepEqual([c.jira?.intervalMinutes, c.gitlab?.pipelineFixRounds, c.jira?.transition, c.agents?.jira], [2, 0, 'In Review', 'qwen']);
    });
  });
});

describe('throwaway files of a run', () => {
  it('the scratch folder and new files named like a check are throwaway; a file the task names is not', async () => {
    const { looksLikeScratch, inScratchDir } = await import('../../src/integrations/scratch.js');
    assert.ok(inScratchDir('.kurultay-scratch/check.sh'));
    assert.ok(!inScratchDir('src/.kurultay-scratch.c'));
    for (const p of ['repro.py', 'tests/repro_crash.c', 'selfcheck_test.c', 'self-check.sh', 'tmp/out.txt', 'scratch/a.c', 'test_fix.py', 'quick_test.js', '.kurultay-scratch/x']) assert.ok(looksLikeScratch(p), p);
    for (const p of ['src/temp_sensor.c', 'src/debug_log.c', 'tests/test_parser.c', 'reproducible.md', 'src/tmpl.c', 'docs/scratching.md']) assert.ok(!looksLikeScratch(p), p);
    assert.ok(!looksLikeScratch('tools/repro.py', 'Add tools/repro.py that reproduces the crash'), 'asked for by name');
  });
});

describe('a change of comments alone', () => {
  it('comments and spacing are not a change; code, strings and unknown languages are', async () => {
    const { onlyComments } = await import('../../src/integrations/comment-only.js');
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

  it('Kurultay\'s notes reach the agents but are not changes of the request', async () => {
    const { Inbox } = await import('../../src/integrations/inbox.js');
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

});
