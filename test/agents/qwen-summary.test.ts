/**
 * A conversation Qwen Code shortens, against the real agent: it goes on with the summary the model writes of it, and a
 * small model writes little – seen at 32K: the order was not in it, the agent asked the person what it was to do, and
 * the turn ended as if the work were done. The model of these tests leaves everything out of its summary, and knows
 * only what stands in the request it is sent. The gateway ends each summary with the order (src/agents/summary.ts), and
 * tells how far the agent came with a large file (long-read.ts) – with the order alone it would begin the file anew each
 * time, without end.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { AgentHost } from '../../src/agents/host.js';
import { AGENTS } from '../../src/agents/specs.js';
import { startMockServer, type MockReply, type MockRequest, type MockServerHandle } from '../../src/mock/server.js';
import { EventBus } from '../../src/util/events.js';
import { caps, config, routerFor } from '../helpers.js';

const agentsDir = process.env.KURULTAY_AGENTS_DIR || join(fileURLToPath(new URL('../../..', import.meta.url)), 'vendor', 'agents');
const installed = (() => { try { return existsSync(join(agentsDir, 'qwen', AGENTS.qwen.bin())); } catch { return false; } })();
const LINES = 3000;

describe('Qwen Code: a conversation it shortens', { skip: installed ? false : 'Qwen Code is not installed – run: node scripts/fetch-agents.mjs qwen', timeout: 300_000 }, () => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'k-qwen-summary-')));
  const env = { KURULTAY_HOME: process.env.KURULTAY_HOME, KURULTAY_AGENTS_DIR: process.env.KURULTAY_AGENTS_DIR, KURULTAY_TEST_AGENT: process.env.KURULTAY_TEST_AGENT, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  const work = join(base, 'project');
  const file = join(work, 'radio.cpp');
  const out = join(work, 'notes.md');
  let mock: MockServerHandle;
  /** the requests of the work, and how many summaries the agent asked for */
  let seen: string[] = [];
  let summaries = 0;
  let model: (all: string, req: MockRequest) => MockReply;

  const textOf = (req: MockRequest): string => req.messages.map((m) => (typeof m.content === 'string' ? m.content : ((m.content ?? []) as Array<{ text?: string }>).map((p) => p.text ?? '').join(''))).join('\n');
  const answer = (req: MockRequest): MockReply => {
    const all = textOf(req);
    if (/produce the <state_snapshot> XML\.\s*$/.test(all)) {
      summaries++;
      // (the lines a summary was made of were read, too)
      note(all);
      return { content: '<analysis>Much was said.</analysis>\n<state_snapshot><overall_goal>Go on with the task.</overall_goal></state_snapshot>' };
    }
    if (!req.tools?.length) return { content: 'Title' };
    seen.push(all);
    if (seen.length > 150) return { content: 'It never ended.' };
    return model(all, req);
  };
  /** the lines of the large file the model was given */
  const got = new Set<number>();
  const note = (all: string): void => { for (const [, n] of all.matchAll(/^void line_(\d+)\(\); \/\/ x{30}/gm)) got.add(Number(n)); };
  /** a model that reads the large file: it goes on at the first line that is neither in the conversation nor told as read (`listens`: else at the first of the file) */
  const next = (all: string, listens = true): MockReply => {
    note(all);
    const told = listens ? /^- .*radio\.cpp: lines (\d+-\d+(?:, \d+-\d+)*)(?: – go on with offset=\d+(?:, limit=(\d+))?)?/m.exec(all) : undefined;
    // (a line that is cut off is one it does not have)
    const has = new Set([...all.matchAll(/^void line_(\d+)\(\); \/\/ x{30}/gm)].map((m) => Number(m[1])));
    for (const run of told?.[1]?.split(', ') ?? []) for (let [n, to] = run.split('-').map(Number) as [number, number]; n <= to; n++) has.add(n);
    let offset = 0;
    while (listens && has.has(offset + 1)) offset++;
    return offset >= LINES ? { content: 'It is all read.' } : { toolCall: { name: 'read_file', args: { file_path: file, ...(offset ? { offset } : {}), ...(told?.[2] ? { limit: Number(told[2]) } : {}) } } };
  };

  before(async () => {
    for (const d of ['kurultay-home', 'user-home', 'project']) mkdirSync(join(base, d));
    process.env.KURULTAY_HOME = join(base, 'kurultay-home');
    process.env.KURULTAY_AGENTS_DIR = agentsDir;
    delete process.env.KURULTAY_TEST_AGENT;
    process.env.HOME = process.env.USERPROFILE = join(base, 'user-home');
    writeFileSync(file, Array.from({ length: LINES }, (_, i) => `void line_${i + 1}(); // ${'x'.repeat(30)}`).join('\n'));
    mock = await startMockServer([32_768, 16_384].map((ctx) => ({ id: `m${ctx}`, quality: 'good', tools: true, llamacpp: true, ctx, handler: answer })));
  });
  beforeEach(() => {
    seen = [];
    summaries = 0;
    got.clear();
    rmSync(out, { force: true });
  });
  after(async () => {
    await mock?.close();
    for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  });

  /** a conversation with a model of that window (`resume`: it goes on in a new process) */
  async function talk<T>(window: number, run: (say: (words: string) => Promise<string>, resume: () => Promise<void>) => Promise<T>): Promise<T> {
    const router = routerFor(config({ endpoints: [{ name: 'mock', baseUrl: mock.url, apiKey: 'K' }] }), [caps(`m${window}`, 'mock', { contextWindow: window, maxOutputTokens: 4096 })]);
    const host = new AgentHost({ router: () => router, bus: new EventBus(), clientVersion: 'test', permissions: () => 'auto' });
    try {
      const start = () => host.run('qwen', `talk-${window}`, { cwd: work, purpose: 'session', label: 'talk' });
      let h = await start();
      const sid = (await h.rt.newSession(work, h.mcp)).sessionId;
      return await run(async (words) => {
        let said = '';
        const hear = (s: string, e: { type: string; text?: string }) => { if (s === sid && e.type === 'text') said += e.text; };
        h.rt.on('event', hear);
        const end = await h.rt.prompt(sid, `[Kurultay] Some rules.\n\n${words}`, undefined, undefined, words).catch((e: Error) => e.message);
        h.rt.off('event', hear);
        return end === 'end_turn' ? said : end;
      }, async () => {
        await host.end('qwen', `talk-${window}`);
        h = await start();
        await h.rt.loadSession(sid, work, h.mcp);
      });
    } finally {
      await host.close();
    }
  }
  const write = (content: string): MockReply => ({ toolCall: { name: 'write_file', args: { file_path: out, content } } });
  /** … to its end, and then writes the word, or says how many lines it has */
  const reads = (all: string, word?: string): MockReply => {
    const r = next(all);
    return 'toolCall' in r && r.toolCall ? r : word ? write(word) : { content: `It has ${LINES}.` };
  };
  const lost = 'I do not see a task. What should I do?';

  it('a large file at 32K: the agent has the order, once, in every request of the turn, reads on where it was, and does the work; so in the next turn, with its own order', async () => {
    await talk(32_768, async (say) => {
      for (const word of ['MARKER-1111', 'MARKER-2222']) {
        const order = `Read radio.cpp to its end, then write ${word} into notes.md.`;
        seen = [];
        summaries = 0;
        got.clear();
        // (Qwen Code writes no file anew that the conversation did not read)
        rmSync(out, { force: true });
        // (what was read for the message before is no matter)
        model = (all) => {
          const since = all.slice(all.lastIndexOf(order));
          return !all.includes(order) ? { content: lost } : existsSync(out) && readFileSync(out, 'utf8') === word ? { content: 'Done.' } : reads(since, word);
        };
        assert.equal(await say(order), 'Done.');
        assert.ok(summaries > 1, `${summaries} summaries`);
        assert.equal(readFileSync(out, 'utf8'), word);
        assert.equal(got.size, LINES);
        assert.deepEqual(seen.map((m) => m.split(order).length - 1).filter((n) => n !== 1), [], 'once in each request');
        // (the place of its own conversation, outside the project: it asked the person to let it look there)
        assert.deepEqual(seen.filter((m) => /compaction-transcript-hint|\.jsonl/.test(m)), []);
      }
    });
  });

  it('… at 16K, where each part it reads makes the conversation too long: every line is read, one part after the other', async () => {
    await talk(16_384, async (say) => {
      const order = 'Read radio.cpp to its end, then write MARKER-3333 into notes.md.';
      model = (all) => (!all.includes(order) ? { content: lost } : existsSync(out) ? { content: 'Done.' } : reads(all, 'MARKER-3333'));
      assert.equal(await say(order), 'Done.');
      assert.ok(summaries > 5, `${summaries} summaries`);
      assert.equal(got.size, LINES);
      assert.ok(summaries < 25, `${summaries} summaries: it reads as much at once as fits`);
    });
  });

  it('a turn that ended too early, and "go on": the order and its limits stay in front of that when the conversation is shortened then, also in a new process', async () => {
    await talk(32_768, async (say, resume) => {
      const order = 'Read radio.cpp, then write MARKER-4444 into notes.md. Do NOT commit.';
      model = () => ({ content: 'Paused.' });
      assert.equal(await say(order), 'Paused.');
      for (const [i, words] of ['devam et', 'ok'].entries()) {
        if (i) await resume();
        seen = [];
        summaries = 0;
        rmSync(out, { force: true });
        model = (all) => (!all.includes(order) ? { content: lost } : existsSync(out) ? { content: 'Done.' } : summaries ? write('MARKER-4444') : reads(all.slice(all.lastIndexOf(words))));
        assert.equal(await say(words), 'Done.');
        assert.equal(readFileSync(out, 'utf8'), 'MARKER-4444');
        // (what is worked on holds; what was asked before is there for "go on")
        const rules = '(?:\\[Kurultay\\] Some rules\\.\\n\\n)?';
        assert.match(seen.at(-1)!, new RegExp(`This was asked before, word for word, [^\\n]*\\n\\n${rules}${order}\\n\\n${i ? `${rules}devam et\\n\\n` : ''}\\[Kurultay\\] This is what was asked, word for word, [^\\n]*\\n\\n${words}\\n\\nResume the prior`));
      }
    });
  });

  it('a model that begins the file anew each time all the same: the turn ends with the reason, and the next message is answered', async () => {
    await talk(16_384, async (say) => {
      model = (all) => next(all.includes('Read radio.cpp') ? '' : all, false);
      assert.match(await say('Read radio.cpp to its end.'), /^Qwen Code went round in circles, so Kurultay ended the turn: it read radio\.cpp again and again, .*window \(16K tokens\)/);
      assert.ok(summaries >= 3 && summaries <= 5, `${summaries} summaries`);
      model = (all) => ({ content: all.includes('Then say hello.') ? 'Hello.' : lost });
      assert.equal(await say('Then say hello.'), 'Hello.');
    });
  });

  for (const same of [false, true]) {
    it(`a sub-agent whose conversation is shortened has its own task again${same ? ' – the person\'s very words, too' : ', not what the person asked'}; the agent that started it goes on with the person's`, async () => {
      await talk(32_768, async (say) => {
        const order = 'Tell me how many functions radio.cpp has.';
        const task = same ? order : 'SUBTASK: read all of radio.cpp and count.';
        const subs: string[] = [];
        model = (all, req) => {
          const sub = !/^You are Qwen Code/.test(String(req.messages[0]!.content));
          if (sub) {
            subs.push(all);
            return !all.includes(task) ? { content: lost } : reads(all);
          }
          if (all.includes(`It has ${LINES}.`)) return { content: `There are ${LINES} functions.` };
          return all.includes(lost) ? { content: lost } : { toolCall: { name: 'agent', args: { description: 'count', prompt: task, subagent_type: 'general-purpose' } } };
        };
        assert.equal(await say(order), `There are ${LINES} functions.`);
        assert.ok(summaries > 1, `${summaries} summaries`);
        assert.deepEqual(subs.map((m) => m.split(task).length - 1).filter((n) => n !== 1), [], 'once in each request');
        if (!same) assert.deepEqual(subs.filter((m) => m.includes(order)), []);
        // what the sub-agent read is not told to the agent that started it
        assert.deepEqual(seen.filter((m) => m.startsWith('You are Qwen Code') && m.includes('You read these parts')), []);
      });
    });
  }
});
