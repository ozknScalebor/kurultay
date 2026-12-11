import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { ProjectAnalyzer } from '../../src/analyze/summarizer.js';
import { ProjectIndex } from '../../src/index/project-index.js';
import { startMockServer, type MockModel, type MockServerHandle } from '../../src/mock/server.js';
import { probeAll, writeCapabilities } from '../../src/probe/probe.js';
import { startDashboard } from '../../src/ui/dashboard.js';
import { attachTerminal } from '../../src/ui/terminal.js';
import { caps, config, lastUser, recordingBus, routerFor, tmpProject } from '../helpers.js';

const servers: MockServerHandle[] = [];
after(async () => {
  await Promise.all(servers.map((s) => s.close()));
});
async function mock(models: MockModel[]) {
  const s = await startMockServer(models);
  servers.push(s);
  return s;
}

describe('probe – edge cases', () => {
  it('finds the real context window with the ladder when the server does not report it', async () => {
    const s = await mock([
      { id: 'hidden16k', quality: 'good', tools: true, ctx: 16_384, hideCtx: true },
      { id: 'hidden-big', quality: 'good', tools: true, ctx: 200_000, hideCtx: true },
    ]);
    const file = await probeAll(config({ endpoints: [{ name: 'e', baseUrl: s.url }] }), recordingBus(), { quick: true });
    const by = Object.fromEntries(file.models.map((m) => [m.model, m]));
    assert.equal(by.hidden16k.contextWindow, 16_384);
    assert.equal(by['hidden-big'].contextWindow, 32_768, 'non-deep ladder stops at 32k');
    assert.ok(by['hidden-big'].notes.some((n) => /--deep/.test(n)));
    const deep = await probeAll(config({ endpoints: [{ name: 'e', baseUrl: s.url, models: ['hidden-big'] }] }), undefined, { quick: true, deep: true });
    assert.equal(deep.models[0].contextWindow, 131_072, 'deep ladder climbs to the last rung that fits');
  });

  it('gives a known family its published window once the 32k test passes, and a thinking model a bigger output budget', async () => {
    const s = await mock([
      { id: 'kimi-k3.1-pro', quality: 'good', tools: true, ctx: 300_000, hideCtx: true, thinks: true },
      { id: 'kimi-k3-tiny', quality: 'good', tools: true, ctx: 16_384, hideCtx: true },
    ]);
    const file = await probeAll(config({ endpoints: [{ name: 'e', baseUrl: s.url }] }), recordingBus(), { quick: true });
    const by = Object.fromEntries(file.models.map((m) => [m.model, m]));
    assert.equal(by['kimi-k3.1-pro'].contextWindow, 262_144);
    assert.ok(by['kimi-k3.1-pro'].notes.some((n) => /published window/.test(n)));
    assert.equal(by['kimi-k3.1-pro'].maxOutputTokens, 32_768);
    assert.equal(by['kimi-k3-tiny'].contextWindow, 16_384, 'a measured smaller window wins over the family value');
  });

  it('minimal probe: four requests per model, window from the family table or 32k', async () => {
    const s = await mock([
      { id: 'kimi-k3.1-pro', quality: 'good', tools: true, ctx: 300_000, hideCtx: true },
      { id: 'house-model', quality: 'good', tools: true, ctx: 100_000, hideCtx: true },
    ]);
    const file = await probeAll(config({ endpoints: [{ name: 'e', baseUrl: s.url }] }), recordingBus(), { quick: true, minimal: true });
    const by = Object.fromEntries(file.models.map((m) => [m.model, m]));
    assert.equal(by['kimi-k3.1-pro'].contextWindow, 262_144);
    assert.equal(by['house-model'].contextWindow, 32_768);
    assert.ok(by['house-model'].notes.some((n) => /minimal probe/.test(n)));
    assert.ok(by['house-model'].nativeTools);
    const chats = s.log.filter((l) => (l.body as { model?: string }).model === 'house-model').length;
    assert.equal(chats, 4, 'four requests – no parallel ones');
    assert.equal(by['house-model'].maxConcurrency, 1, 'one at a time until a full probe measures it');
  });

  it('a model that stays rate limited is busy, not unreachable: kept in use, its speed not taken as 0', async () => {
    const s = await mock([
      { id: 'limited', quality: 'good', tools: true, ctx: 32_768, handler: () => ({ status: 429, error: 'Rate limit reached for requests', retryAfter: '0' }) },
      { id: 'free', quality: 'good', tools: true, ctx: 32_768 },
    ]);
    const cfg = config({ endpoints: [{ name: 'e', baseUrl: s.url, requestsPerMinute: 1000 }] });
    const file = await probeAll(cfg, recordingBus(), { minimal: true, rateLimitDelayMs: 1, retryDelayMs: 1 });
    const by = Object.fromEntries(file.models.map((m) => [m.model, m]));
    assert.equal(by.limited.reachable, true);
    assert.ok(by.limited.notes.some((n) => /^rate limited during the test – not measured/.test(n)));
    const { modelRows } = await import('../../src/desktop/checks.js');
    const rows = Object.fromEntries(modelRows(cfg, file.models).map((r) => [r.name, r]));
    assert.equal(rows.limited.reachable, true);
    assert.equal(rows.limited.tokensPerSec, undefined, 'not measured – not 0');
    assert.ok(rows.free.tokensPerSec! > 0);
  });

  it('waits out a 429 during the context test instead of reading it as a small window', async () => {
    let limited = 0;
    let failing = 0;
    const s = await mock([
      // first 32k test answers 429 twice, then works
      { id: 'busy', quality: 'good', tools: true, ctx: 200_000, hideCtx: true, handler: (r) => (/code word/.test(JSON.stringify(r.messages)) && JSON.stringify(r.messages).length > 80_000 && limited++ < 2 ? { status: 429, error: 'Too Many Requests', retryAfter: '0' } : undefined) },
      // the 32k test keeps failing with a server error: unknown, not "too small"
      { id: 'flaky', quality: 'good', tools: true, ctx: 200_000, hideCtx: true, handler: (r) => (/code word/.test(JSON.stringify(r.messages)) && JSON.stringify(r.messages).length > 80_000 ? (failing++, { status: 400, error: 'upstream exploded' }) : undefined) },
      // holds a long prompt but does not recall its first line (weak long-context recall)
      { id: 'forgetful', quality: 'good', tools: true, ctx: 200_000, hideCtx: true, handler: (r) => (/code word/.test(JSON.stringify(r.messages)) && JSON.stringify(r.messages).length > 80_000 ? { content: 'I do not know.' } : undefined) },
    ]);
    const file = await probeAll(config({ endpoints: [{ name: 'e', baseUrl: s.url, requestsPerMinute: 1000 }] }), recordingBus(), { quick: true, rateLimitDelayMs: 5 });
    const by = Object.fromEntries(file.models.map((m) => [m.model, m]));
    assert.equal(limited, 3, 'two 429s, then the same test again');
    assert.equal(by.forgetful.contextWindow, 32_768, 'the server held the whole prompt: the window is not smaller because the model forgot the word');
    assert.ok(by.forgetful.notes.some((n) => /did not recall the start of a 32768-token prompt/.test(n)));
    assert.equal(by.busy.contextWindow, 32_768);
    assert.ok(failing >= 1);
    assert.equal(by.flaky.contextWindow, 32_768);
    assert.ok(by.flaky.notes.some((n) => /could not run – assumed 32768/.test(n)));
  });

  it('skips embedding models, honours preset concurrency and quick mode', async () => {
    const s = await mock([
      { id: 'coder', quality: 'good', tools: true, ctx: 32_768 },
      { id: 'nomic-embed-text', quality: 'good', tools: true, ctx: 8192 },
      { id: 'bge-reranker', quality: 'good', tools: true, ctx: 8192 },
    ]);
    const file = await probeAll(config({ endpoints: [{ name: 'e', baseUrl: s.url, maxConcurrency: 6 }] }), undefined, { quick: true });
    assert.deepEqual(file.models.map((m) => m.model), ['coder']);
    assert.equal(file.models[0].maxConcurrency, 6);
    const prompts = s.log.map((l) => lastUser(l.body.messages as Array<{ role: string; content: string }>));
    assert.ok(!prompts.some((p) => /rivers/.test(p)), 'no concurrency ramp when preset');
    assert.ok(!prompts.some((p) => /toRoman/.test(p)), 'no benchmark in quick mode');
  });

  it('marks unreachable endpoints and models, keeps probing the rest', async () => {
    const s = await mock([
      { id: 'ok', quality: 'good', tools: true, ctx: 32_768 },
      { id: 'broken', quality: 'good', tools: true, ctx: 32_768, handler: () => ({ status: 401, error: 'no' }) },
    ]);
    const bus = recordingBus();
    const cfg = config({ endpoints: [{ name: 'e', baseUrl: s.url }, { name: 'gone', baseUrl: 'http://127.0.0.1:9/v1' }, { name: 'listed', baseUrl: 'http://127.0.0.1:9/v1', models: ['ghost'] }] });
    const t0 = Date.now();
    const file = await probeAll(cfg, bus, { quick: true, retryDelayMs: 5 });
    assert.ok(Date.now() - t0 < 5000);
    const by = Object.fromEntries(file.models.map((m) => [m.key, m]));
    assert.equal(by['ok@e'].reachable, true);
    assert.equal(by['broken@e'].reachable, false);
    assert.equal(by['ghost@listed'].reachable, false, 'configured models are tried even without /models');
    assert.deepEqual(Object.values(by['broken@e'].roleScores), [0, 0, 0, 0, 0, 0]);
    assert.ok(bus.ofType('log.error').some((e) => /gone/.test(e.source ?? '')));
  });

  it('scores weak instruction followers lower and detects missing JSON mode', async () => {
    const s = await mock([
      { id: 'strong', quality: 'good', tools: true, ctx: 32_768 },
      { id: 'weak', quality: 'bad', tools: false, ctx: 32_768 },
    ]);
    const file = await probeAll(config({ endpoints: [{ name: 'e', baseUrl: s.url, maxConcurrency: 2 }] }), undefined, {});
    const by = Object.fromEntries(file.models.map((m) => [m.model, m]));
    assert.equal(by.strong.jsonMode, true);
    assert.equal(by.weak.jsonMode, false);
    assert.ok(by.strong.instructionScore > by.weak.instructionScore);
    assert.equal(by.strong.editScore, 1);
    assert.equal(by.weak.editScore, 0);
    assert.ok(by.strong.roleScores.planner > by.weak.roleScores.planner);
    const root = tmpProject({});
    const paths = writeCapabilities(join(root, '.kurultay'), file);
    assert.equal(JSON.parse(readFileSync(paths.json, 'utf8')).models.length, 2);
  });
});

describe('analyze – batching, failures, incrementality', () => {
  function project(n: number): Record<string, string> {
    const files: Record<string, string> = { 'README.md': '# Demo\nA demo project.' };
    for (let i = 0; i < n; i++) files[`src/mod${i % 3}/f${i}.c`] = `#include "common.h"\nint f${i}(int x) {\n  return x + ${i}; /* ${'padding '.repeat(300)} */\n}\n`;
    files['src/main.c'] = 'int main(void) {\n  return f1(0) + f2(0);\n}\n';
    return files;
  }

  it('splits work into batches that fit the smallest model and spreads it across models', async () => {
    const s = await mock([
      { id: 'a', quality: 'good', tools: true, ctx: 4000 },
      { id: 'b', quality: 'good', tools: true, ctx: 4000 },
    ]);
    const root = tmpProject(project(12));
    const cfg = config({ endpoints: [{ name: 'e', baseUrl: s.url }] });
    const router = routerFor(cfg, [caps('a', 'e', { contextWindow: 4000, maxConcurrency: 4 }), caps('b', 'e', { contextWindow: 4000 })]);
    const idx = new ProjectIndex(root, join(root, '.kurultay'));
    idx.build();
    const r = await new ProjectAnalyzer(idx, router, cfg).run({ architectureDrafts: 2 });
    const batches = s.log.filter((l) => /Summarize each source file/.test(lastUser(l.body.messages as Array<{ role: string; content: string }>))).length;
    assert.ok(batches >= 3, `expected several batches, got ${batches}`);
    assert.equal(r.failures, 0);
    assert.equal(Object.keys(r.modelsUsed).length, 2, 'both models did work');
    assert.ok(idx.files.filter((f) => f.lang === 'c').every((f) => f.summary));
    const arch = readFileSync(r.architecturePath, 'utf8');
    assert.match(arch, /m_src_mod0/);
    assert.ok(readdirSync(join(root, '.kurultay', 'modules')).length >= 3);
    assert.match(readFileSync(join(root, '.kurultay', 'INDEX.md'), 'utf8'), /src\/main\.c/);
  });

  it('an update does only what changed: the files, their modules; the architecture corrected, or written again after a structural change', async () => {
    let runtime = false;
    const s = await mock([{ id: 'm', quality: 'good', tools: true, ctx: 8000, handler: (q) => {
      const u = lastUser(q.messages);
      if (!runtime || !/Correct the document where it describes these modules/.test(u)) return undefined;
      return { content: `IMPACT: yes – a worker thread now does it\n---\n${/# Architecture document\n([\s\S]*?)\n# Changed modules/.exec(u)?.[1] ?? ''}` };
    } }]);
    const files: Record<string, string> = { 'CMakeLists.txt': 'project(demo C)\nadd_executable(demo src/mod0/f0.c)\n' };
    for (let m = 0; m < 8; m++) for (let i = 0; i < 2; i++) files[`src/mod${m}/f${i}.c`] = `int f${m}_${i}(int x) {\n  return x + ${i};\n}\n`;
    const root = tmpProject(files);
    const cfg = config({ endpoints: [{ name: 'e', baseUrl: s.url }] });
    const router = routerFor(cfg, [caps('m', 'e', { contextWindow: 8000 })]);
    const idx = new ProjectIndex(root, join(root, '.kurultay'));
    const fresh = (flows = 0) => {
      idx.build();
      return new ProjectAnalyzer(idx, router, cfg).refresh({ pipelineVars: false, flows, notes: false });
    };
    const arch = () => readFileSync(join(root, '.kurultay', 'ARCHITECTURE.md'), 'utf8');
    const asked = (re: RegExp) => s.log.filter((l) => re.test(lastUser(l.body.messages as Array<{ role: string; content: string }>))).length;
    const first = await fresh();
    assert.ok(first.full && first.architecture, 'the first one is the whole analysis');
    const drafts = asked(/Write the architecture document/);
    assert.deepEqual(await fresh(), { files: 0, modules: 0, gone: 0, architecture: false }, 'nothing changed: nothing asked');
    // one file of one module: its summary and its module's document; the architecture corrected, not written again
    let before = s.log.length;
    writeFileSync(join(root, 'src/mod3/f0.c'), 'int f3_0(int x) {\n  return x * 2;\n}\n');
    assert.deepEqual(await fresh(), { files: 1, modules: 1, gone: 0, architecture: false, patched: true });
    assert.equal(asked(/documenting module "src\/mod3"/), 2, 'module mod3 written again (once more than at first)');
    assert.match(arch(), /Updated for src\/mod3/);
    assert.match(arch(), /updated by m@e for: src\/mod3/);
    assert.equal(asked(/Write the architecture document/), drafts, 'no new drafts');
    assert.equal(s.log.length - before, 3, 'a file batch, a module, one correction');
    // a removed file changes its module too
    rmSync(join(root, 'src/mod4/f1.c'));
    assert.equal((await fresh()).patched, true);
    // an analysis from an older version (no fingerprints): its module documents are taken as they are
    rmSync(join(root, '.kurultay', 'modules', '.state.json'));
    rmSync(join(root, '.kurultay', 'modules', '.structure.json'));
    before = s.log.length;
    writeFileSync(join(root, 'src/mod6/f1.c'), 'int f6_1(int x) {\n  return x + 7;\n}\n');
    assert.deepEqual(await fresh(), { files: 1, modules: 1, gone: 0, architecture: false, patched: true });
    assert.equal(s.log.length - before, 3, 'only the changed module, not all of them');
    // one line, but a new dependency between two modules: the architecture is written again
    writeFileSync(join(root, 'src/mod5/f0.c'), 'int f1_0(int x);\nint f5_0(int x) {\n  return f1_0(x) + 1;\n}\n');
    const dep = await fresh();
    assert.deepEqual([dep.architecture, dep.why?.startsWith('the dependencies between the modules changed: +src/mod5->src/mod1')], [true, true], JSON.stringify(dep));
    assert.equal(asked(/Write the architecture document/), drafts + 1);
    // the build file: written again
    writeFileSync(join(root, 'CMakeLists.txt'), 'project(demo C)\nadd_executable(demo src/mod0/f0.c)\nadd_library(net src/mod7/f0.c)\n');
    assert.equal((await fresh()).why, 'a build file or an entry point changed');
    // a small change: the flows stay – unless the model reads it as a change of how the system runs
    before = asked(/most important end-to-end flows/);
    writeFileSync(join(root, 'src/mod2/f0.c'), 'int f2_0(int x) {\n  return x - 1;\n}\n');
    assert.equal((await fresh(2)).patched, true);
    assert.equal(asked(/most important end-to-end flows/), before, 'no runtime change: the flows stay');
    runtime = true;
    writeFileSync(join(root, 'src/mod2/f0.c'), 'int f2_0(int x) {\n  return x - 2;\n}\n');
    assert.equal((await fresh(2)).patched, true);
    assert.equal(asked(/most important end-to-end flows/), before + 1, 'a runtime change: the flows are written again');
    runtime = false;
    // a new module: written again; a module gone: its document deleted
    mkdirSync(join(root, 'lib/net'), { recursive: true });
    writeFileSync(join(root, 'lib/net/sock.c'), 'int sock(void) { return 0; }\n');
    assert.match((await fresh()).why ?? '', /^new module: lib/);
    rmSync(join(root, 'lib'), { recursive: true });
    const gone = await fresh();
    assert.equal(gone.gone, 1, JSON.stringify(gone));
    assert.match(gone.why ?? '', /^module gone: lib/);
    assert.ok(!readdirSync(join(root, '.kurultay', 'modules')).some((f) => /net/.test(f)));
  });

  it('an empty folder is analysed without asking a model', async () => {
    const s = await mock([{ id: 'm', quality: 'good', tools: true, ctx: 8000 }]);
    const root = tmpProject({});
    const cfg = config({ endpoints: [{ name: 'e', baseUrl: s.url }] });
    const router = routerFor(cfg, [caps('m', 'e', { contextWindow: 8000 })]);
    const idx = new ProjectIndex(root, join(root, '.kurultay'));
    idx.build();
    const r = await new ProjectAnalyzer(idx, router, cfg).run({ pipelineVars: false });
    assert.equal(s.log.length, 0, 'no request for a folder with no files');
    assert.equal(r.modules, 0);
    assert.match(readFileSync(r.architecturePath, 'utf8'), /no source files yet/);
  });

  it('a stop ends the analysis at once: no more requests, no architecture document from what failed', async () => {
    const ctl = new AbortController();
    let asked = 0;
    const s = await mock([{ id: 'm', quality: 'good', tools: true, ctx: 4000, handler: (q) => {
      if (!/Summarize each source file/.test(lastUser(q.messages))) return undefined;
      asked++;
      if (asked === 1) setTimeout(() => ctl.abort(new Error('stopped by you')), 50);
      return { content: '{"files":[]}', delayMs: 400 };
    } }]);
    const root = tmpProject(project(40));
    const cfg = config({ endpoints: [{ name: 'e', baseUrl: s.url }] });
    const router = routerFor(cfg, [caps('m', 'e', { contextWindow: 4000, maxConcurrency: 1 })]);
    const bus = recordingBus();
    const idx = new ProjectIndex(root, join(root, '.kurultay'));
    idx.build();
    const t0 = Date.now();
    await assert.rejects(new ProjectAnalyzer(idx, router, cfg, bus).run({ signal: ctl.signal }), /stopped by you|abort/i);
    assert.ok(Date.now() - t0 < 3000, `stopped in ${Date.now() - t0} ms`);
    assert.ok(asked <= 2, `no more batches after the stop (${asked})`);
    assert.ok(!existsSync(join(root, '.kurultay', 'ARCHITECTURE.md')), 'no architecture document');
    assert.equal(bus.ofType('log.warn').filter((e) => /summary batch failed/.test(e.message ?? '')).length, 0, 'a stop is not a failed batch');
  });

  it('tolerates failing batches, then only re-summarizes what is missing or changed', async () => {
    let failSummaries = true;
    const s = await mock([{ id: 'm', quality: 'good', tools: true, ctx: 65536, handler: (q) => (failSummaries && /Summarize each source file/.test(lastUser(q.messages)) && /f1\.c/.test(lastUser(q.messages)) ? { status: 400, error: 'bad batch' } : undefined) }]);
    const root = tmpProject(project(4));
    const cfg = config({ endpoints: [{ name: 'e', baseUrl: s.url }] });
    const router = routerFor(cfg, [caps('m', 'e', { contextWindow: 65536 })]);
    const bus = recordingBus();
    const idx = new ProjectIndex(root, join(root, '.kurultay'));
    idx.build();
    const first = await new ProjectAnalyzer(idx, router, cfg, bus).run({});
    assert.ok(first.failures >= 1);
    assert.ok(existsSync(first.architecturePath), 'architecture still produced');
    assert.ok(bus.ofType('log.warn').some((e) => /summary batch failed/.test(e.message ?? '')));
    const missing = idx.needsSummary().length;
    assert.ok(missing > 0);
    failSummaries = false;
    const second = await new ProjectAnalyzer(idx, router, cfg).run({ architectureDrafts: 1 });
    assert.equal(second.filesSummarized, missing, 'only the files without summary are redone');
    const third = await new ProjectAnalyzer(idx, router, cfg).run({ architectureDrafts: 1 });
    assert.equal(third.filesSummarized, 0);
    const forced = await new ProjectAnalyzer(idx, router, cfg).run({ force: true, architectureDrafts: 1 });
    assert.ok(forced.filesSummarized >= 5);
  });
});

describe('UI', () => {
  it('dashboard serves the page, model stats and a live event stream', async () => {
    const bus = recordingBus();
    bus.info('test', 'before-connect');
    const router = routerFor(config({ endpoints: [{ name: 'e', baseUrl: 'http://127.0.0.1:1/v1' }] }), [caps('m', 'e')]);
    const { server, url } = await startDashboard(bus, router, 0);
    try {
      assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
      assert.doesNotMatch(url, /:0$/);
      const page = await (await fetch(url)).text();
      assert.match(page, /KURULTAY/);
      assert.doesNotMatch(page, /https?:\/\/(?!127\.0\.0\.1)/, 'no external resources');
      const stats = (await (await fetch(`${url}/stats`)).json()) as Array<{ key: string; limit: number }>;
      assert.equal(stats[0].key, 'm@e');
      const events = await new Promise<string>((resolve, reject) => {
        let buf = '';
        const req = request(`${url}/events`, (res) => {
          res.setEncoding('utf8');
          res.on('data', (d: string) => {
            buf += d;
            if (buf.includes('after-connect')) {
              req.destroy();
              resolve(buf);
            }
          });
        });
        req.on('error', (e) => (buf.includes('after-connect') ? resolve(buf) : reject(e)));
        req.end();
        setTimeout(() => bus.info('test', 'after-connect'), 50);
        bus.emitEvent('worker.token', { data: { t: 'x' } });
      });
      assert.match(events, /before-connect/, 'history replayed');
      assert.match(events, /after-connect/, 'live events streamed');
      assert.doesNotMatch(events, /worker\.token/, 'token events are not streamed');
    } finally {
      server.close();
    }
  });

  it('terminal renderer prints human-readable lines for key events', () => {
    const bus = recordingBus();
    const lines: string[] = [];
    const orig = process.stderr.write.bind(process.stderr);
    (process.stderr as unknown as { write: (s: string) => boolean }).write = (s: string) => {
      lines.push(String(s));
      return true;
    };
    try {
      const detach = attachTerminal(bus, { verbose: true });
      bus.emitEvent('run.start', { data: { models: 3, sessionId: 's1' } });
      bus.emitEvent('run.plan', { data: { mode: 'race', subtasks: ['one', 'two'] } });
      bus.emitEvent('subtask.start', { source: 'T1', data: { title: 'one', models: ['a@e'] } });
      bus.emitEvent('worker.tool', { source: 'T1-1', data: { tool: 'read_file', args: { path: 'x' } } });
      bus.emitEvent('worker.end', { source: 'T1-1', data: { status: 'done', steps: 3, files: 1, models: ['a@e'] } });
      bus.emitEvent('llm.request', { source: 'a@e', data: { purpose: 'p', attempt: 2 } });
      bus.emitEvent('llm.error', { source: 'a@e', message: 'boom', data: { kind: 'server' } });
      bus.emitEvent('run.verify', { data: { ok: false, skipped: false } });
      bus.emitEvent('run.merge', { data: { written: ['a'], conflicts: [] } });
      bus.emitEvent('unknown.event', {});
      detach();
      bus.info('x', 'after-detach');
    } finally {
      (process.stderr as unknown as { write: typeof orig }).write = orig;
    }
    const out = lines.join('');
    for (const want of ['3 models · session', '1. one', 'read_file', 'done', 'attempt 2', 'LLM error [server]', 'failed', 'Changed in the project']) assert.ok(out.includes(want), want);
    assert.ok(!out.includes('after-detach'));
  });
});

describe('saved capability profile', () => {
  it('is measured once, reused, extended for new models and re-measured on request; per-model keys are sent', async () => {
    const s = await mock([
      { id: 'p1', quality: 'good', tools: true, ctx: 16_384 },
      { id: 'p2', quality: 'good', tools: true, ctx: 16_384 },
    ]);
    const home = tmpProject({});
    const prev = process.env.KURULTAY_HOME;
    process.env.KURULTAY_HOME = home;
    try {
      const { loadProfile, profilePath, runProbe } = await import('../../src/probe/profile.js');
      const steps: string[] = [];
      const cfg1 = config({ baseUrl: s.url, apiKey: 'main-key', models: ['p1'] });
      const first = await runProbe(cfg1, undefined, { quick: true, onStep: (key, step) => steps.push(`${key}:${step}`) });
      assert.deepEqual(first!.measured.models.map((m) => m.key), ['p1@main']);
      assert.ok(steps.some((x) => x.startsWith('p1@main:')), 'progress reported per step');
      assert.ok(existsSync(profilePath()));
      assert.equal(await runProbe(cfg1, undefined, { quick: true }), undefined, 'nothing new to measure');
      // a model added later (with its own key) is probed on its own
      const before = s.log.length;
      const cfg2 = config({ baseUrl: s.url, apiKey: 'main-key', models: ['p1', { id: 'p2', apiKey: 'own-key' }] });
      const second = await runProbe(cfg2, undefined, { quick: true });
      assert.deepEqual(second!.measured.models.map((m) => m.key), ['p2@main']);
      assert.deepEqual(second!.profile.models.map((m) => m.key).sort(), ['p1@main', 'p2@main']);
      const auth = new Set(s.log.slice(before).filter((l) => l.model === 'p2').map((l) => l.auth));
      assert.deepEqual([...auth], ['Bearer own-key'], 'the model-specific key overrides the main key');
      assert.ok(s.log.some((l) => l.model === 'p1' && l.auth === 'Bearer main-key'));
      // explicit re-measure of one model, by name
      const again = await runProbe(cfg2, undefined, { quick: true, models: ['p1'] });
      assert.deepEqual(again!.measured.models.map((m) => m.key), ['p1@main']);
      assert.equal(loadProfile()!.models.length, 2);
      const all = await runProbe(cfg2, undefined, { quick: true, scope: 'all' });
      assert.equal(all!.measured.models.length, 2);
    } finally {
      if (prev === undefined) delete process.env.KURULTAY_HOME;
      else process.env.KURULTAY_HOME = prev;
    }
  });
});

describe('probe: edit formats, silent truncation, sampling presets', () => {
  it('finds the edit format each model handles, catches Ollama-style silent truncation and sends the preset', async () => {
    const s = await mock([
      { id: 'whole-coder', quality: 'good', tools: true, ctx: 65_536, editStyle: 'whole-only' },
      { id: 'cutter', quality: 'good', tools: true, ctx: 4096, hideCtx: true, truncateCtx: true },
      { id: 'qwen3-coder-30b', quality: 'good', tools: true, ctx: 65_536 },
    ]);
    const bus = recordingBus();
    const file = await probeAll(config({ baseUrl: s.url }), bus, {});
    const by = Object.fromEntries(file.models.map((m) => [m.model, m]));
    assert.equal(by['whole-coder'].editFormat, 'whole');
    assert.deepEqual(by['whole-coder'].editScores, { tool: 0, search_replace: 0, whole: 1 });
    assert.equal(by['qwen3-coder-30b'].editFormat, 'tool');
    assert.equal(by.cutter.contextWindow, 4096, 'a silently cut prompt does not count as fitting');
    assert.ok(by.cutter.notes.some((n) => /cut a 8192-token prompt/.test(n)));
    assert.ok(bus.ofType('log.warn').some((e) => /silently cut/.test(e.message ?? '')));
    const sent = s.log.filter((l) => l.model === 'qwen3-coder-30b' && l.body.top_k === 20);
    assert.ok(sent.length >= 4, 'benchmarks use the publisher sampling');
    assert.ok(sent.every((l) => l.body.temperature === 0.7 && l.body.repetition_penalty === 1.05));
    assert.ok(s.log.some((l) => l.model === 'qwen3-coder-30b' && l.body.temperature === 0), 'feature checks stay deterministic');
  });
});

describe('router: servers that reject the preset fields', () => {
  it('drops top_k/min_p once the server rejects them and keeps the preset temperature', async () => {
    const s = await mock([{ id: 'qwen3-coder-strict', quality: 'good', tools: true, ctx: 65_536, rejectSampling: true }]);
    const bus = recordingBus();
    const r = routerFor(config({ endpoints: [{ name: 'e', baseUrl: s.url }] }), [caps('qwen3-coder-strict', 'e')], bus);
    const a = await r.chat({ messages: [{ role: 'user', content: 'What is 17 * 23?' }], agentic: true, temperature: 0.2 });
    assert.match(a.content, /391/);
    assert.equal(r.get('qwen3-coder-strict@e')!.presetRejected, true);
    assert.ok(bus.ofType('log.info').some((e) => /rejects extra sampling fields/.test(e.message ?? '')));
    const last = s.log[s.log.length - 1].body;
    assert.equal(last.top_k, undefined);
    assert.equal(last.temperature, 0.7);
  });
});
