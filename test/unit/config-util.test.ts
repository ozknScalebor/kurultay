import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { ConfigError, findConfigFile, loadConfig, modelKey, parseConfig } from '../../src/config.js';
import { renderCapabilitiesMarkdown } from '../../src/probe/probe.js';
import { mapLimit, parallel, Semaphore, settle, sleep, withTimeout, errorMessage } from '../../src/util/async.js';
import { EventBus } from '../../src/util/events.js';
import { estimateTokens, indent, slug, stripThinking, tokensAtMost, truncateMiddle, truncateTokens, tryExtractJson, extractJson, withoutSecrets } from '../../src/util/text.js';
import { AcpError } from '../../src/agents/acp.js';
import { classifyHttp, OpenAICompatClient } from '../../src/llm/client.js';
import { caps, tmpProject } from '../helpers.js';

describe('config', () => {
  const ep = { name: 'a', baseUrl: 'http://h:1/v1' };
  it('rejects invalid configurations with clear messages', () => {
    assert.throws(() => parseConfig({}), /at least one endpoint/);
    assert.throws(() => parseConfig({ endpoints: [ep, ep] }), /Duplicate endpoint name/);
    assert.throws(() => parseConfig({ endpoints: [{ name: 'bad name', baseUrl: 'http://h' }] }), /Invalid endpoint name/);
    assert.throws(() => parseConfig({ endpoints: [{ name: 'a', baseUrl: 'ftp://h' }] }), /baseUrl/);
    assert.throws(() => parseConfig({ endpoints: [{ name: 'a', baseUrl: 'not a url' }] }), ConfigError);
    // settings of the modes that are gone (an older configuration file) are simply not used
    assert.doesNotThrow(() => parseConfig({ endpoints: [ep], orchestrator: { defaultMode: 'multi', raceWidth: 5, councilSize: 3 }, tools: { isolation: 'sandbox', sandbox: { size: 2 } } }));
  });
  it('deep-merges defaults and interpolates env vars with fallbacks', () => {
    delete process.env.K_NOPE;
    const c = parseConfig({ endpoints: [{ ...ep, apiKey: '${K_NOPE:-fallback}', headers: { 'x-a': '${K_NOPE}' } }], orchestrator: { maxIterations: 7 }, index: { exclude: ['gen/**'] } });
    assert.equal(c.endpoints[0].apiKey, 'fallback');
    assert.equal(c.endpoints[0].headers!['x-a'], '');
    assert.equal(c.orchestrator.maxIterations, 7);
    assert.equal(c.orchestrator.maxStepsPerWorker, 0, 'other defaults kept');
    assert.deepEqual(c.index.exclude, ['gen/**']);
    assert.ok(c.tools.denyPatterns.length > 3);
    assert.equal(modelKey('m', 'e'), 'm@e');
  });
  it('finds config files in priority order and reports unreadable JSON', () => {
    const root = tmpProject({ '.kurultay/config.json': JSON.stringify({ endpoints: [ep] }) });
    assert.equal(findConfigFile(root), join(root, '.kurultay', 'config.json'));
    writeFileSync(join(root, 'kurultay.config.json'), JSON.stringify({ endpoints: [{ name: 'top', baseUrl: 'http://h:2/v1' }] }));
    assert.equal(loadConfig(root).config.endpoints[0].name, 'top');
    writeFileSync(join(root, 'broken.json'), '{ nope');
    assert.throws(() => loadConfig(root, join(root, 'broken.json')), /could not read/);
    const empty = tmpProject({});
    mkdirSync(join(empty, 'sub'));
    if (!findConfigFile(empty)) assert.throws(() => loadConfig(empty), /kurultay init/);
  });

  it('a work tree in Kurultay\'s own folder keeps its state inside, hidden from git by a .gitignore of its own – nothing in the repository', () => {
    const prev = process.env.KURULTAY_HOME;
    const home = tmpProject({ 'config.json': JSON.stringify({ endpoints: [{ name: 'gpu', baseUrl: 'http://g:1/v1' }] }) });
    process.env.KURULTAY_HOME = home;
    try {
      const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8' });
      // the person's repository, and a work tree of it in Kurultay's own folder (a Local Jira issue)
      const repo = tmpProject({ 'a.txt': 'a\n' });
      git(repo, 'init', '-q', '-b', 'main');
      git(repo, '-c', 'user.name=T', '-c', 'user.email=t@t', 'add', '.');
      git(repo, '-c', 'user.name=T', '-c', 'user.email=t@t', 'commit', '-qm', 'one');
      const tree = join(home, 'jira-work', 'local', 'repo-1', 'ABC-1');
      git(repo, 'worktree', 'add', '-q', '--detach', tree);
      const state = loadConfig(tree).config.stateDir;
      assert.equal(state, join(tree, '.kurultay'), 'inside the tree: it goes with it');
      mkdirSync(join(state, 'sessions'), { recursive: true });
      for (let i = 0; i < 5; i++) writeFileSync(join(state, 'sessions', `s${i}.json`), '{}');
      writeFileSync(join(tree, 'a.txt'), 'changed\n');
      assert.equal(git(tree, 'status', '--porcelain', '--untracked-files=all').trim(), 'M a.txt', 'only the work\'s change – not the state folder');
      assert.match(readFileSync(join(state, '.gitignore'), 'utf8'), /^\*$/m);
      assert.equal(existsSync(join(repo, '.git', 'info', 'exclude')) ? /kurultay/.test(readFileSync(join(repo, '.git', 'info', 'exclude'), 'utf8')) : false, false, 'nothing written in the person\'s repository');
      assert.equal(git(repo, 'status', '--porcelain').trim(), '', 'their folder is clean');
      // a project of the person (its state in Kurultay's home): no .gitignore anywhere in it
      loadConfig(repo);
      assert.equal(existsSync(join(repo, '.kurultay')), false);
    } finally {
      if (prev === undefined) delete process.env.KURULTAY_HOME;
      else process.env.KURULTAY_HOME = prev;
    }
  });

  it('a project config without endpoints extends the user config', () => {
    const prev = process.env.KURULTAY_HOME;
    const home = tmpProject({ 'config.json': JSON.stringify({ endpoints: [{ name: 'gpu', baseUrl: 'http://g:1/v1' }], verify: { test: 'global-test', lint: 'global-lint' }, orchestrator: { maxIterations: 2 } }) });
    process.env.KURULTAY_HOME = home;
    try {
      const proj = tmpProject({ 'kurultay.config.json': JSON.stringify({ verify: { test: 'ctest' }, tools: { javaRelease: 8 } }) });
      const { config, path } = loadConfig(proj);
      assert.equal(path, join(proj, 'kurultay.config.json'));
      assert.deepEqual(config.endpoints.map((e) => e.name), ['gpu']);
      assert.equal(config.verify.test, 'ctest', 'project wins');
      assert.equal(config.verify.lint, 'global-lint', 'user settings fill the rest');
      assert.equal(config.orchestrator.maxIterations, 2);
      assert.equal(config.tools.javaRelease, 8);
      const own = tmpProject({ 'kurultay.config.json': JSON.stringify({ endpoints: [{ name: 'own', baseUrl: 'http://o:1/v1' }] }) });
      assert.equal(loadConfig(own).config.orchestrator.maxIterations, 4, 'a project with its own endpoints does not inherit');
      // an explicit config (the bench, --config) still gets the project's build/test commands
      const explicit = join(home, 'bench.json');
      writeFileSync(explicit, JSON.stringify({ endpoints: [{ name: 'nim', baseUrl: 'http://n:1/v1' }], verify: { lint: 'x-lint' } }));
      const ex = loadConfig(proj, explicit).config;
      assert.deepEqual(ex.endpoints.map((e) => e.name), ['nim'], 'models come from the explicit file');
      assert.equal(ex.verify.test, 'ctest');
      assert.equal(ex.verify.lint, 'x-lint');
      assert.equal(ex.tools.javaRelease, 8);
      assert.deepEqual(loadConfig(own, explicit).config.endpoints.map((e) => e.name), ['nim'], 'a project file with endpoints does not replace the explicit models');
    } finally {
      if (prev === undefined) delete process.env.KURULTAY_HOME;
      else process.env.KURULTAY_HOME = prev;
    }
  });
});

describe('text utils', () => {
  it('estimates and truncates', () => {
    assert.equal(estimateTokens(''), 0);
    // on the high side: a tokenizer that takes every digit alone, and the space before a number (a table of numbers)
    const table = Array.from({ length: 200 }, (_, i) => `| ${i + 2} | ${20_000 + i} | 1${i}.50 | 2026-12-${10 + (i % 20)} |`).join('\n');
    const least = (s: string): number => (s.match(/\d| (?=\d)| ?[^\s\w]+|\w+?(?=\d|\b)|\n/g) ?? []).length;
    assert.ok(tokensAtMost(table).tokens >= least(table) && tokensAtMost(table).tokens < least(table) * 1.4, `${tokensAtMost(table).tokens} for ${least(table)}`);
    assert.ok(estimateTokens(table) < least(table) / 2, 'what the estimate for prose says of it');
    const prose = 'The service rounds every amount to two places and writes the total on the invoice. '.repeat(20);
    assert.ok(tokensAtMost(prose).tokens < estimateTokens(prose) * 1.4, `${tokensAtMost(prose).tokens} for ${estimateTokens(prose)}`);
    // how much of it fits
    const { end, tokens } = tokensAtMost(table, 500);
    assert.ok(tokens <= 500 && tokensAtMost(table.slice(0, end)).tokens === tokens && tokensAtMost(table.slice(0, end + 2)).tokens > 499);
    assert.deepEqual(tokensAtMost('', 5), { tokens: 0, end: 0 });
    assert.deepEqual(tokensAtMost('abc', 0), { tokens: 0, end: 0 });
    assert.ok(estimateTokens('x'.repeat(360)) === 100);
    const t = truncateMiddle('a'.repeat(1000), 200);
    assert.ok(t.length < 260 && t.includes('characters cut'));
    assert.equal(truncateMiddle('short', 100), 'short');
    assert.ok(truncateTokens('b'.repeat(10_000), 100).length < 500);
  });
  it('no key is shown: in JSON, also in JSON that stands in a string, in an address, after Authorization with any scheme – what is no key stays', () => {
    const request = JSON.stringify({ headers: { 'x-api-key': 'Gizli12345678', authorization: 'Token Gizli12345678' }, api_key: 'Gizli12345678', model: 'qwen3' });
    for (const [said, shown] of [
      [request, '{"headers":{"x-api-key":"***","authorization":"Token ***"},"api_key":"***","model":"qwen3"}'],
      [JSON.stringify({ message: `upstream 400: ${request}` }), '{"message":"upstream 400: {\\"headers\\":{\\"x-api-key\\":\\"***\\",\\"authorization\\":\\"Token ***\\"},\\"api_key\\":\\"***\\",\\"model\\":\\"qwen3\\"}"}'],
      ['GET https://models.firma.local/v1?key=AIzaSyGizli123&x=1 failed', 'GET https://models.firma.local/v1?key=***&x=1 failed'],
      ['Authorization: Token Gizli12345678 is not valid', 'Authorization: Token *** is not valid'],
      ['authorization: ApiKey QWERTYUIOPASDFGH', 'authorization: ApiKey ***'],
      ['Authorization: Gizli12345678', 'Authorization: ***'],
      ['authorization: header missing', 'authorization: header missing'],
      ['prompt tokens: 23427; max_tokens: 4096', 'prompt tokens: 23427; max_tokens: 4096'],
      ['HTTP 400 (qwen3:30b-a3b@main): no', 'HTTP 400 (qwen3:30b-a3b@main): no'],
    ] as const) {
      assert.equal(withoutSecrets(said), shown);
      assert.equal(withoutSecrets(shown), shown, 'once more: the same');
    }
  });

  it('the keys and header values of the model servers are taken out of every error as they are, whatever stands before them', () => {
    new OpenAICompatClient({ name: 'firma', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'Kasa-Anahtari-2024', headers: { 'x-gate': 'Kapi 7654321a', accept: 'application/json', 'x-kind': 'ollama' } });
    const said = 'ollama: no access for <Kasa-Anahtari-2024> with 7654321a, send application/json';
    for (const e of [classifyHttp(400, said, 'qwen3@firma'), new AcpError(said)]) assert.match(e.message, /ollama: no access for <\*\*\*> with \*\*\*, send application\/json$/);
    // (cut in its middle it could not be found any more)
    assert.doesNotMatch(classifyHttp(400, `${'x'.repeat(390)} Kasa-Anahtari-2024`, 'qwen3@firma').message, /Kasa/);
  });

  it('extracts JSON robustly', () => {
    assert.deepEqual(extractJson('[1, 2, 3]'), [1, 2, 3]);
    assert.deepEqual(extractJson('```\n{"a":1}\n```'), { a: 1 });
    assert.deepEqual(extractJson('text {"smart": “quotes”} end'), { smart: 'quotes' });
    assert.deepEqual(extractJson('```json\nbroken\n```\nlater {"ok": true}'), { ok: true });
    assert.deepEqual(extractJson('{"esc": "a \\"b\\" {c}"}'), { esc: 'a "b" {c}' });
    assert.equal(tryExtractJson('nothing here'), undefined);
    assert.throws(() => extractJson('{'), /JSON/);
  });
  it('handles thinking blocks, slugs, hashes and indentation', () => {
    assert.deepEqual(stripThinking('<thinking>a</thinking>b'), { content: 'b', thinking: 'a' });
    assert.deepEqual(stripThinking('<think>cut off mid'), { content: '', thinking: 'cut off mid' });
    assert.equal(slug('Src/Net Driver!!'), 'src-net-driver');
    assert.equal(slug('!!!'), 'x');
    assert.equal(slug('Ana Akış: Şifre Güncelleme'), 'ana-akis-sifre-guncelleme');
    assert.equal(slug('İletişim Çözücü'), 'iletisim-cozucu');
    assert.equal(indent('a\n\nb'), '  a\n\n  b');
  });
});

describe('async utils', () => {
  it('semaphore supports abort while waiting and dynamic limits', async () => {
    const s = new Semaphore(1);
    await s.acquire();
    const ctrl = new AbortController();
    const waiting = s.acquire(ctrl.signal);
    assert.equal(s.queued, 1);
    ctrl.abort(new Error('cancel'));
    await assert.rejects(waiting, /cancel/);
    assert.equal(s.queued, 0);
    const later = s.acquire();
    s.setLimit(2);
    await later;
    assert.equal(s.inUse, 2);
    s.release();
    s.release();
    assert.equal(s.inUse, 0);
    assert.equal(new Semaphore(0).limit, 1);
    const pre = new AbortController();
    pre.abort(new Error('already'));
    const busy = new Semaphore(1);
    await busy.acquire();
    await assert.rejects(busy.acquire(pre.signal), /already/);
  });
  it('sleep, withTimeout, settle, mapLimit order, errorMessage', async () => {
    const ctrl = new AbortController();
    setTimeout(() => ctrl.abort(new Error('wake')), 10);
    await assert.rejects(sleep(5000, ctrl.signal), /wake/);
    const t = withTimeout(undefined, 20);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(t.signal.aborted, true);
    t.dispose();
    const parent = new AbortController();
    const t2 = withTimeout(parent.signal, 10_000);
    parent.abort(new Error('p'));
    assert.equal(t2.signal.aborted, true);
    t2.dispose();
    const r = await settle([Promise.resolve(1), Promise.reject(new Error('x'))]);
    assert.deepEqual(r.map((x) => x.ok), [true, false]);
    assert.deepEqual(await mapLimit([30, 1, 10], 3, async (ms, i) => { await sleep(ms); return i; }), [0, 1, 2]);
    assert.deepEqual(await mapLimit([], 3, async () => 1), []);
    assert.equal(errorMessage('plain'), 'plain');
  });
  it('parallel: at most n at a time, every one – and once one fails, no other is begun', async () => {
    let now = 0;
    let most = 0;
    const seen: number[] = [];
    await parallel([1, 2, 3, 4, 5], 2, async (x) => { most = Math.max(most, ++now); await sleep(1); now--; seen.push(x); });
    assert.deepEqual([most, seen.sort()], [2, [1, 2, 3, 4, 5]]);
    const begun: number[] = [];
    await assert.rejects(parallel([1, 2, 3, 4, 5, 6], 2, async (x) => { begun.push(x); await sleep(x); if (x === 1) throw new Error('no'); }), /^Error: no$/);
    await sleep(20);
    assert.deepEqual(begun, [1, 2]);
  });
});

describe('event bus and capability report', () => {
  it('records history, writes jsonl logs and emits typed events', () => {
    const root = tmpProject({});
    const bus = new EventBus();
    const file = join(root, 'logs', 'events.jsonl');
    bus.attachLog(file);
    let got = 0;
    bus.on('log.warn', () => got++);
    bus.info('src', 'hello');
    bus.warn('src', 'careful');
    bus.error('src', 'bad');
    assert.equal(got, 1);
    assert.deepEqual(bus.history.map((e) => e.type), ['log.info', 'log.warn', 'log.error']);
    const lines = require_lines(file);
    assert.equal(lines.length, 3);
    assert.equal(JSON.parse(lines[1]).message, 'careful');
  });
  it('renders the capability markdown table with notes', () => {
    const md = renderCapabilitiesMarkdown({ version: 1, generatedAt: 'now', models: [caps('qwen', 'gpu1', { notes: ['slow'], nativeTools: false }), caps('down', 'gpu2', { reachable: false })] });
    assert.match(md, /\| qwen@gpu1 \| yes \|/);
    assert.match(md, /\| down@gpu2 \| no \|/);
    assert.match(md, /prompt/);
    assert.match(md, /\*\*qwen@gpu1\*\*: slow/);
  });
});

function require_lines(file: string): string[] {
  return readFileSync(file, 'utf8').trim().split('\n');
}

describe('settings.json: the defaults file next to config.json', () => {
  it('is written once with the defaults, sits under config.json and the project file, and matches the built-in defaults', async () => {
    const { ensureSettingsFile, SETTINGS_TEMPLATE, settingsPath, DEFAULT_CONFIG } = await import('../../src/config.js');
    const { tmpProject } = await import('../helpers.js');
    const prev = process.env.KURULTAY_HOME;
    const home = tmpProject({});
    process.env.KURULTAY_HOME = home;
    try {
      assert.equal(ensureSettingsFile(), join(home, 'settings.json'));
      assert.equal(ensureSettingsFile(), undefined, 'written only once – a changed file stays');
      // the template says what the code does when a setting is left out
      for (const k of ['firstTokenTimeoutMs', 'idleTimeoutMs', 'timeoutMs', 'timeoutRetries', 'timeoutCooldownMs'] as const) assert.equal(SETTINGS_TEMPLATE.llm[k], DEFAULT_CONFIG.llm[k], k);
      // what belonged to Kurultay's own agent is not written any more (the bundled agents do that work)
      const t = SETTINGS_TEMPLATE as unknown as Record<string, Record<string, unknown> | undefined>;
      assert.deepEqual([t.orchestrator, t.tools, t.index, t.verify?.timeoutMs], [undefined, undefined, undefined, undefined]);
      assert.equal(t.agents?.session, 'opencode');
      // config.json wins over settings.json, a project file over both
      writeFileSync(settingsPath(), JSON.stringify({ llm: { idleTimeoutMs: 1000, firstTokenTimeoutMs: 2000 }, jira: { pollSeconds: 7 }, orchestrator: { maxIterations: 2 } }));
      writeFileSync(join(home, 'config.json'), JSON.stringify({ baseUrl: 'http://x/v1', models: ['m'], llm: { idleTimeoutMs: 3000 }, jira: { url: 'https://jira.local', token: 't' } }));
      const proj = tmpProject({ 'kurultay.config.json': JSON.stringify({ orchestrator: { maxIterations: 6 } }) });
      const { config } = loadConfig(proj);
      assert.deepEqual([config.llm.idleTimeoutMs, config.llm.firstTokenTimeoutMs, config.jira?.pollSeconds, config.jira?.url, config.orchestrator.maxIterations], [3000, 2000, 7, 'https://jira.local', 6]);
      assert.equal(config.llm.timeoutMs, DEFAULT_CONFIG.llm.timeoutMs, 'what neither file sets keeps its default');
      // a broken settings.json is reported
      writeFileSync(settingsPath(), '{ nope');
      assert.throws(() => loadConfig(proj), /could not read .*settings\.json/);
    } finally {
      if (prev === undefined) delete process.env.KURULTAY_HOME;
      else process.env.KURULTAY_HOME = prev;
    }
  });
});
