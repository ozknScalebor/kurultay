import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { TimingTracker } from '../../src/eval/timing.js';
import { RateLimiter } from '../../src/util/async.js';
import type { KEvent } from '../../src/util/events.js';
import { caps, config, routerFor } from '../helpers.js';

describe('RateLimiter', () => {
  it('lets the first requests through at once and holds the next one back', async () => {
    const l = new RateLimiter(2);
    assert.equal(await l.take(), 0);
    assert.equal(await l.take(), 0);
    const ctrl = new AbortController();
    setTimeout(() => ctrl.abort(new Error('stop')), 60);
    await assert.rejects(l.take(ctrl.signal), /stop/);
  });
});

describe('Router – main model and provider limits', () => {
  const roles = { planner: 0.8, coder: 0.8, summarizer: 0.8, reviewer: 0.8, judge: 0.8, fast: 0.8 };

  it('prefers orchestrator.primaryModel for coding and planning, not for the light roles', () => {
    const cfg = config({ endpoints: [{ name: 'a', baseUrl: 'http://127.0.0.1:1/v1' }, { name: 'b', baseUrl: 'http://127.0.0.1:2/v1' }], orchestrator: { primaryModel: 'kimi' } });
    const r = routerFor(cfg, [caps('strong', 'a', { roleScores: { ...roles, coder: 0.9, planner: 0.9 } }), caps('kimi', 'b', { roleScores: { ...roles, coder: 0.7, planner: 0.7, fast: 0.5 } })]);
    assert.equal(r.best('coder')!.caps.key, 'kimi@b');
    assert.equal(r.best('planner')!.caps.key, 'kimi@b');
    assert.equal(r.best('fast')!.caps.key, 'strong@a');
    assert.equal(r.pick('coder', 2).length, 2, 'the other models still take part');
  });

  it('with none marked primary, the first model of the first server is the main one – as the screen shows it; a faster backup that took the small requests does not get ahead of it for the work', () => {
    const cfg = config({ endpoints: [{ name: 'main', baseUrl: 'http://127.0.0.1:1/v1', models: ['strong', 'backup'] }, { name: 'helper', baseUrl: 'http://127.0.0.1:2/v1', models: ['tiny'], roles: ['fast'], rolesOnly: true }] });
    const r = routerFor(cfg, [caps('strong', 'main', { roleScores: roles }), caps('backup', 'main', { roleScores: roles }), caps('tiny', 'helper', { roleScores: roles })]);
    assert.deepEqual(['strong@main', 'backup@main', 'tiny@helper'].map((k) => r.isPrimary(r.get(k)!)), [true, false, false]);
    // the backup answered the agent's small requests (a title) – it is more reliable on paper now
    const backup = r.get('backup@main')!;
    backup.health.successes = 6;
    assert.equal(r.best('coder')!.caps.key, 'strong@main', 'the work goes to the main model');
    assert.equal(r.best('planner')!.caps.key, 'strong@main');
    assert.notEqual(r.best('fast')!.caps.key, 'strong@main', 'the light work is not kept for the main model');
    // a model marked primary – or orchestrator.primaryModel – wins over the order
    const marked = config({ endpoints: [{ name: 'main', baseUrl: 'http://127.0.0.1:1/v1', models: ['strong', { id: 'backup', primary: true }] }] });
    const r2 = routerFor(marked, [caps('strong', 'main', { roleScores: roles }), caps('backup', 'main', { roleScores: roles })]);
    assert.deepEqual([r2.isPrimary(r2.get('strong@main')!), r2.isPrimary(r2.get('backup@main')!)], [false, true]);
    const named = config({ endpoints: [{ name: 'main', baseUrl: 'http://127.0.0.1:1/v1', models: ['strong', 'backup'] }], orchestrator: { primaryModel: 'backup' } });
    const r3 = routerFor(named, [caps('strong', 'main', { roleScores: roles }), caps('backup', 'main', { roleScores: roles })]);
    assert.deepEqual([r3.isPrimary(r3.get('strong@main')!), r3.isPrimary(r3.get('backup@main')!)], [false, true]);
    // a first server that is switched off, or names no model: the next one's first – or none
    const off = config({ endpoints: [{ name: 'a', baseUrl: 'http://127.0.0.1:1/v1', models: ['x'], disabled: true }, { name: 'b', baseUrl: 'http://127.0.0.1:2/v1', models: ['y', 'z'] }] });
    const r4 = routerFor(off, [caps('y', 'b', { roleScores: roles }), caps('z', 'b', { roleScores: roles })]);
    assert.deepEqual([r4.isPrimary(r4.get('y@b')!), r4.isPrimary(r4.get('z@b')!)], [true, false]);
    const unnamed = config({ endpoints: [{ name: 'a', baseUrl: 'http://127.0.0.1:1/v1' }] });
    const r5 = routerFor(unnamed, [caps('y', 'a', { roleScores: roles })]);
    assert.equal(r5.isPrimary(r5.get('y@a')!), false, 'no list: no model is the main one');
  });

  it('shares one requests-per-minute limiter between endpoints of the same key', () => {
    const cfg = config({
      endpoints: [
        { name: 'n1', baseUrl: 'https://nim/v1', apiKey: 'k', requestsPerMinute: 40, models: ['m1'] },
        { name: 'n2', baseUrl: 'https://nim/v1', apiKey: 'k', requestsPerMinute: 40, models: ['m2'] },
        { name: 'other', baseUrl: 'https://nim/v1', apiKey: 'k2', requestsPerMinute: 40, models: ['m3'] },
      ],
    });
    const r = routerFor(cfg, [caps('m1', 'n1'), caps('m2', 'n2'), caps('m3', 'other')]);
    const rpm = (r as unknown as { rpm: Map<string, RateLimiter> }).rpm;
    assert.equal(rpm.get('n1'), rpm.get('n2'));
    assert.notEqual(rpm.get('n1'), rpm.get('other'));
  });
});

describe('known context windows', () => {
  it('maps model ids of well-known families to their published window, capped at 256k', async () => {
    const { knownContextWindow, normalizeModelId } = await import('../../src/llm/known-windows.js');
    const { defaultCapabilities } = await import('../../src/llm/models.js');
    assert.equal(normalizeModelId('moonshotai/Kimi-K3.1-Pro'), 'kimi-k3.1-pro');
    assert.equal(knownContextWindow('moonshotai/kimi-k3.1-pro'), 262_144);
    assert.equal(knownContextWindow('Qwen3.8-Flash-Next-FP8'), 262_144);
    assert.equal(knownContextWindow('qwen2.5-coder-1.5b-instruct-q4_k_m.gguf'), 32_768);
    assert.equal(knownContextWindow('z-ai/glm-5.3-flash'), 202_752);
    assert.equal(knownContextWindow('mistralai/mistral-large-4-1t-a52b'), 131_072);
    assert.equal(knownContextWindow('nvidia/nemotron-3.5-lightning-30b-a3b'), 131_072);
    assert.equal(knownContextWindow('my-own-model'), undefined);
    assert.equal(defaultCapabilities('moonshotai/kimi-k3.1-pro', 'e').contextWindow, 262_144, 'an unprobed model gets its family window');
    assert.equal(defaultCapabilities('my-own-model', 'e').contextWindow, 32_768);
    // an agent's edit of a long file needs more than 4096 tokens: a known family writes as a probed model of it does
    assert.equal(defaultCapabilities('glm-4.5-air', 'e').maxOutputTokens, 16_384);
    assert.equal(defaultCapabilities('qwen2.5-coder-1.5b-instruct-q4_k_m.gguf', 'e').maxOutputTokens, 8192);
    assert.equal(defaultCapabilities('my-own-model', 'e').maxOutputTokens, 4096, 'an unknown window is a guess: short answers until a probe');
  });
});

describe('role scores of a model whose speed test failed', () => {
  it('ranks it last instead of letting it plan or review', async () => {
    const { computeRoleScores } = await import('../../src/llm/models.js');
    const base = { contextWindow: 131_072, nativeTools: true, tokensPerSec: 0, codingScore: 0.5, editScore: 0.5, instructionScore: 1, thinking: true };
    const ok = computeRoleScores({ ...base, tokensPerSec: 30, streaming: true }, 40);
    const broken = computeRoleScores({ ...base, streaming: false }, 40);
    assert.ok(broken.planner < ok.planner * 0.5 && broken.reviewer < ok.reviewer * 0.5);
  });
});

describe('Router – speed band', () => {
  const fastCaps = { tokensPerSec: 190, ttftMs: 1000 };
  const slowCaps = { tokensPerSec: 19, ttftMs: 7000 };

  it('keeps a model ten times slower out of the steps that wait for everyone, unless nothing else is left', () => {
    const cfg = config({ endpoints: [{ name: 'a', baseUrl: 'http://127.0.0.1:1/v1' }, { name: 'b', baseUrl: 'http://127.0.0.1:2/v1' }] });
    const r = routerFor(cfg, [caps('fast', 'a', fastCaps), caps('slow', 'b', slowCaps), caps('new', 'b')]);
    assert.deepEqual(r.pick('coder', 3).map((h) => h.caps.model).sort(), ['fast', 'new'], 'unmeasured models are not judged');
    assert.equal(r.inSpeedBand(r.get('slow@b')!, 'coder'), false);
    assert.deepEqual(r.pick('reviewer', 1, ['fast@a', 'new@b']).map((h) => h.caps.model), ['slow'], 'the only one left is still used');
    assert.deepEqual(r.pick('reviewer', 1, ['fast@a', 'new@b'], { strictBand: true }), [], 'strict: not waited for');
    assert.deepEqual(r.pick('summarizer', 3).map((h) => h.caps.model).sort(), ['fast', 'new'], 'the analysis waits for its slowest share too');
    assert.equal(r.rank('summarizer').at(-1)?.caps.model, 'slow', 'spread-out work reaches it only when the others fail');
    r.speedBand = 0;
    assert.equal(r.pick('coder', 3).length, 3, 'band off after an escalation');
  });

  it('keeps a slow model last while the fast ones are busy', () => {
    const cfg = config({ endpoints: [{ name: 'a', baseUrl: 'http://127.0.0.1:1/v1' }, { name: 'b', baseUrl: 'http://127.0.0.1:2/v1' }] });
    const r = routerFor(cfg, [caps('fast', 'a', fastCaps), caps('slow', 'b', slowCaps)]);
    const slots = r.slotsFor('a');
    slots.setLimit(2);
    while (slots.tryAcquire());
    assert.deepEqual(r.rank('summarizer').map((h) => h.caps.model), ['fast', 'slow']);
    assert.equal(r.inSpeedBand(r.get('slow@b')!, 'summarizer'), false);
  });

  it('does not call a model slow over milliseconds (a fast local server)', () => {
    const cfg = config({ endpoints: [{ name: 'a', baseUrl: 'http://127.0.0.1:1/v1' }, { name: 'b', baseUrl: 'http://127.0.0.1:2/v1' }] });
    const r = routerFor(cfg, [caps('quick', 'a', { tokensPerSec: 12_000, ttftMs: 1 }), caps('jitter', 'b', { tokensPerSec: 5000, ttftMs: 60 })]);
    assert.equal(r.inSpeedBand(r.get('jitter@b')!, 'summarizer'), true);
    assert.equal(r.pick('summarizer', 2).length, 2);
  });

  it('judges by the live speed once a model has answered a few requests', () => {
    const cfg = config({ endpoints: [{ name: 'a', baseUrl: 'http://127.0.0.1:1/v1' }] });
    const r = routerFor(cfg, [caps('fast', 'a', fastCaps), caps('slow', 'a', slowCaps)]);
    const slow = r.get('slow@a')!;
    slow.health.successes = 5;
    slow.health.ewmaMsPerToken = 8; // the free tier got quick again
    assert.equal(r.inSpeedBand(slow, 'coder'), true);
  });
});

describe('time line of a bench run', () => {
  it('names the phases that took time and counts one candidate\'s checks as build/tests', async () => {
    const t = new TimingTracker();
    const s = 1_000_000;
    for (const e of [
      { type: 'run.start', ts: s },
      { type: 'run.plan', ts: s + 5000, data: { fast: true } },
      { type: 'worker.start', ts: s + 5000, source: 'T1-1' },
      { type: 'worker.end', ts: s + 65_000, source: 'T1-1', data: { status: 'done' } },
      { type: 'subtask.winner', ts: s + 95_000, source: 'T1' },
      { type: 'run.verify', ts: s + 120_000 },
      { type: 'run.requirements', ts: s + 120_000 },
    ]) t.onEvent(e as unknown as KEvent);
    const r = t.result(s + 121_000);
    assert.equal(r.selection, 0);
    assert.equal(r.verify, 55, '30 s checks of the only candidate + 25 s final verification');
    assert.equal(r.multiModel, 0);
    const bench = (await import(new URL('../../../scripts/bench.mjs', import.meta.url).href)) as { timingLine: (t: unknown) => string };
    assert.match(bench.timingLine(r), /triage 5 s · coding 60 s · build\/tests 55 s \(total 121 s, multi-model 0%\)/);
  });
});
