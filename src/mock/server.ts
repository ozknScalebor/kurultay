#!/usr/bin/env node
/**
 * Deterministic OpenAI-compatible mock LLM server.
 * Used by the test-suite and for trying Kurultay on a machine without GPUs.
 * Each model profile simulates a different kind of local model: strong/weak
 * coder, no native tool support, small context window, flaky connection.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';
import { TEST_NUMBER, TEST_PICTURE } from '../probe/test-picture.js';

export interface MockModel {
  id: string;
  quality: 'good' | 'bad';
  tools: boolean;
  ctx: number;
  /** fail the first N chat requests with HTTP 503 */
  failFirst?: number;
  latencyMs?: number;
  /** pause between the chunks of a streamed answer (a slow model that keeps answering) */
  chunkMs?: number;
  /** emit <think> blocks */
  thinks?: boolean;
  /** reject requests carrying `tools` with HTTP 400 (servers without function calling) */
  rejectTools?: boolean;
  /** answer 400 to response_format json_schema (server without constrained decoding) */
  rejectSchema?: boolean;
  /** ignore stream=true and always answer with a single JSON body */
  noStream?: boolean;
  /** do not advertise the context window in GET /models (forces the probe ladder) */
  hideCtx?: boolean;
  /** 'whole-only': fails SEARCH/REPLACE and tool edits but writes whole files correctly (aider's qwen3-coder case) */
  editStyle?: 'any' | 'whole-only';
  /** reject non-OpenAI sampling fields (top_k, min_p…) with HTTP 400, like strict OpenAI-compatible proxies */
  rejectSampling?: boolean;
  /** reject chat_template_kwargs (servers without that extension) */
  rejectTemplateKwargs?: boolean;
  /** like Ollama's /v1 endpoint: silently drop the start of a prompt longer than ctx instead of failing */
  truncateCtx?: boolean;
  /**
   * as llama.cpp's llama-server, `ctx` its n_ctx: a prompt that fills it is refused in its words (HTTP 400,
   * exceed_context_size_error, both numbers), GET /models tells its window beside the one the model was trained with,
   * and what a model thinks comes beside its answer (reasoning_content)
   */
  llamacpp?: boolean;
  /**
   * pictures: true – it sees them; a number – at most so many in a request (vLLM's refusal); 'mmproj' – refused as
   * llama.cpp does without the picture part of the model; 'type' – refused as a server that knows only text parts;
   * none – dropped without a word
   */
  images?: boolean | number | 'mmproj' | 'type';
  /** an embedding model: served on POST /embeddings (deterministic vectors), not a chat model */
  embedding?: boolean;
  /**
   * Scenario hook for tests: return a reply to override the built-in behaviour,
   * an HTTP error, or undefined to fall through to the default responder.
   */
  handler?: (req: MockRequest) => MockReply | undefined;
}

export interface MockRequest {
  model: string;
  messages: Msg[];
  tools?: unknown[];
  /** 1-based count of chat requests this model has received */
  n: number;
  body: Record<string, unknown>;
  /** the pictures of the request, as they came (data URLs) */
  images: string[];
}

export type MockReply =
  | { content: string; toolCall?: { name: string; args: Record<string, unknown> }; /** more calls in the same answer */ also?: Array<{ name: string; args: Record<string, unknown> }>; finish?: string; completionTokens?: number; delayMs?: number; /** answer when this resolves (a test decides when) */ after?: Promise<unknown>; /** … and it thinks (reasoning_content) until this resolves */ thinks?: Promise<unknown>; /** this answer streamed slowly: a pause between its chunks (ms) */ chunkMs?: number }
  | { content?: string; toolCall: { name: string; args: Record<string, unknown> }; completionTokens?: number }
  | { status: number; /** '': nothing, not even JSON */ error: string; retryAfter?: string; after?: Promise<unknown> }
  | { hangMs: number }
  /** stream the first chunks, then go silent (a model that stalls mid-answer) */
  | { stallAfter: string[]; stallMs: number }
  | { raw: string; contentType?: string; /** the connection breaks off there */ breaks?: boolean };

export interface Msg {
  role: string;
  content: string | null;
  tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>;
}

const GOOD_CODE: Record<string, string> = {
  toRoman: `function toRoman(n){const v=[[1000,'M'],[900,'CM'],[500,'D'],[400,'CD'],[100,'C'],[90,'XC'],[50,'L'],[40,'XL'],[10,'X'],[9,'IX'],[5,'V'],[4,'IV'],[1,'I']];let s='';for(const [a,r] of v){while(n>=a){s+=r;n-=a}}return s}`,
  mergeIntervals: `function mergeIntervals(list){const a=[...list].sort((x,y)=>x[0]-y[0]);const out=[];for(const [s,e] of a){if(out.length&&s<=out[out.length-1][1])out[out.length-1][1]=Math.max(out[out.length-1][1],e);else out.push([s,e])}return out}`,
  isBalanced: `function isBalanced(s){const st=[];const m={')':'(',']':'[','}':'{'};for(const c of s){if('([{'.includes(c))st.push(c);else if(m[c]){if(st.pop()!==m[c])return false}}return st.length===0}`,
  parseDuration: `function parseDuration(s){if(!/^(\\d+[hms])+$/.test(s))return NaN;let t=0;for(const [,n,u] of s.matchAll(/(\\d+)([hms])/g))t+=Number(n)*({h:3600,m:60,s:1})[u];return t}`,
  crc8: `function crc8(bytes){let c=0;for(const b of bytes){c^=b;for(let i=0;i<8;i++)c=c&0x80?((c<<1)^0x07)&0xff:(c<<1)&0xff}return c}`,
  makeRing: `function makeRing(cap){const a=[];return{push(x){a.push(x);if(a.length>cap)a.shift()},toArray(){return [...a]},size(){return a.length}}}`,
};

const tok = (s: string) => Math.ceil(s.length / 3.6);

/**
 * The tokens of a request as a server counts them: all that goes into the prompt – the steps of the conversation and the
 * tools, too, which are most of an agent's first request. For llama.cpp 4 characters to a token: the requests of both
 * bundled agents have 4.2 to 4.5 with the tokenizer of Qwen3 and 4.1 to 4.3 with Gemma 3's.
 */
function promptTokens(model: MockModel, messages: Msg[], tools: unknown[] | undefined): number {
  const text = allText(messages) + messages.map((m) => (m.tool_calls?.length ? JSON.stringify(m.tool_calls) : '')).join('') + (tools?.length ? JSON.stringify(tools) : '');
  return model.llamacpp ? Math.ceil(text.length / 4) : tok(text);
}

/** The correct edits for the probe's edit tasks (probe/bench.ts EDIT_TASKS). */
function benchEdits(path: string): Array<{ old: string; new: string; all?: boolean }> {
  if (path.endsWith('sensor.c')) return [{ old: 'static int read_raw(int ch) {', new: 'static int sensor_read_raw(int ch) {' }, { old: '    int raw = read_raw(ch);', new: '    int raw = sensor_read_raw(ch);' }];
  if (path.endsWith('queue.cpp')) return [{ old: 'bool Queue::pop(Item &out) {\n    out = items_[head_];', new: 'bool Queue::pop(Item &out) {\n    if (count_ == 0) {\n        return false;\n    }\n    out = items_[head_];' }];
  if (path.endsWith('Stack.java')) return [{ old: '        data.add(v);\n    }', new: '        data.add(v);\n    }\n\n    public int size() {\n        return data.size();\n    }' }];
  return [];
}

function lastUser(messages: Msg[]): string {
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === 'user') return messages[i].content ?? '';
  return '';
}

function allText(messages: Msg[]): string {
  return messages.map((m) => m.content ?? '').join('\n');
}

/** The scripted coding agent: read → write solution → run tests → finish. */
function agentStep(model: MockModel, messages: Msg[], canAsk = false): { text?: string; call?: { name: string; args: Record<string, unknown> } } {
  const sys = messages[0]?.content ?? '';
  // a conversation that goes on: this turn begins after the agent's last finish call (and its result)
  const isResult = (m: Msg) => m.role === 'tool' || (m.role === 'user' && (m.content ?? '').startsWith('<tool_result'));
  let from = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as Msg & { tool_calls?: Array<{ function: { name: string } }> };
    // a finish ended a turn when it was taken (its kept result says so); one turned back (open items, a changed request) did not
    if (m.role === 'assistant' && (m.tool_calls?.some((t) => t.function.name === 'finish') || /"name"\s*:\s*"finish"/.test(m.content ?? '')) && (messages[i + 1] === undefined || /^(ok\s*$|Your reply was given)|<tool_result name="finish">\s*Your reply was given/.test(messages[i + 1]?.content ?? ''))) {
      from = i + 1;
      break;
    }
  }
  const turn = messages.slice(from);
  let skip = 0;
  if (from && turn[0] && isResult(turn[0])) {
    // the result of the last finish call; in the text protocol the new message may follow it in the same message
    const rest = turn[0].role === 'user' ? (turn[0].content ?? '').replace(/^<tool_result[^>]*>[\s\S]*?<\/tool_result>\s*/, '') : '';
    if (rest) turn[0] = { role: 'user', content: rest };
    else skip = 1;
  }
  const first = turn.slice(skip).find((m) => m.role === 'user' && !isResult(m))?.content ?? messages.find((m) => m.role === 'user')?.content ?? '';
  let toolResults = turn.slice(skip).filter(isResult).length;
  // a request that says "SAY NOTHING": empty replies, as an overloaded server sends them
  if (/SAY NOTHING/.test(first)) return { text: '' };
  // a request that says "ASK THE USER": the agent asks first (ask_user), then works as usual
  if (canAsk && /ASK THE USER/.test(first)) {
    if (toolResults === 0)
      return {
        call: {
          name: 'ask_user',
          args: {
            questions: [
              { question: 'Should clamp also accept min > max (swap them)?', header: 'Bounds', options: [{ label: 'Keep it as it is', description: 'min > max is the caller’s mistake' }, { label: 'Swap them', description: 'clamp(5, 10, 0) works like clamp(5, 0, 10)', recommended: true }] },
              { question: 'Which inputs should the tests cover?', header: 'Tests', multiSelect: true, options: [{ label: 'Below min', description: 'value < min' }, { label: 'Above max', description: 'value > max' }, { label: 'NaN', description: 'value is NaN' }] },
            ],
          },
        },
      };
    toolResults--;
  }
  // the user's words: after the project's context (# TASK) and without Kurultay's notes
  const said = (first.includes('# TASK\n') ? first.slice(first.lastIndexOf('# TASK\n') + 7) : first).split('\n').filter((l) => !l.startsWith('[Kurultay]')).join('\n').trim();
  const pathMatch = said.match(/\b([\w/.-]+\.(?:js|c|py|java|ts))\b/) ?? first.match(/Files likely involved: ([^\s,]+)/) ?? first.match(/Overall goal:[^\n]*?\b([\w/.-]+\.(?:js|c|py|java|ts))\b/) ?? (/You are working with the user in a conversation/.test(sys) ? null : first.match(/\b([\w/.-]+\.(?:js|c|py|java|ts))\b/));
  const target = pathMatch?.[1] ?? 'src/mathutil.js';
  const fixing = /has problems that must be fixed|fail verification|build\/tests fail after your change/.test(first);
  const verifyCmd = sys.match(/run_command before finishing\):\n- (.+)/)?.[1];
  // in a conversation the model reads from the message what is asked: a question is answered, a plan written – nothing changes
  if (/You are working with the user in a conversation/.test(sys) && !fixing) {
    const plan = /\bplan\b|how would you|nasıl yapar/i.test(said);
    const question = !plan && (/\?\s*$/.test(said) || /^(where|which|what|how|why|nerede|hangi|neden)\b/i.test(said));
    if (plan || question) {
      if (toolResults === 0) return { call: { name: 'read_file', args: { path: target } } };
      const summary = plan
        ? `## Goal\nclamp keeps the value within [min, max] (plan by ${model.id}).\n## Steps\n1. In ${target}, clamp: return Math.min(Math.max(value, min), max).\n2. Run the tests.\n## Checks\n- node test.js`
        : `clamp is defined in ${target} (answer by ${model.id}).`;
      return { call: { name: 'finish', args: { summary, status: 'no_change' } } };
    }
  }
  // Plan mode: read, then the plan as the summary – nothing is written
  if (/You plan a change; you do not make it/.test(sys)) {
    if (toolResults === 0) return { call: { name: 'read_file', args: { path: target } } };
    return { call: { name: 'finish', args: { summary: `## Goal\nclamp keeps the value within [min, max] (plan by ${model.id}).\n## Steps\n1. In ${target}, clamp: return Math.min(Math.max(value, min), max).\n2. Run the tests.\n## Checks\n- node test.js`, status: 'done' } } };
  }
  if (toolResults === 0) return { call: { name: 'read_file', args: { path: target } } };
  if (toolResults === 1) {
    const good = model.quality === 'good' || fixing;
    const body = good
      ? `export function clamp(value, min, max) {\n  return Math.min(Math.max(value, min), max);\n}\n`
      : `export function clamp(value, min, max) {\n  return value < min ? min : value;\n}\n`;
    const current = messages.slice().reverse().find((m) => m.role === 'tool' || (m.content ?? '').startsWith('<tool_result'))?.content ?? '';
    // the work is there already (an earlier run did it): nothing to change
    if (good && !fixing && /return Math\.min\(Math\.max\(value, min\), max\);/.test(current)) return { call: { name: 'finish', args: { summary: `${target} already clamps the value – nothing to change`, status: 'no_change' } } };
    if (/return value < min \? min : value;/.test(current) && good) {
      return { call: { name: 'edit_file', args: { path: target, old_text: 'return value < min ? min : value;', new_text: 'return Math.min(Math.max(value, min), max);' } } };
    }
    return { call: { name: 'write_file', args: { path: target, content: `// math utilities\n${body}` } } };
  }
  if (toolResults === 2 && verifyCmd) return { call: { name: 'run_command', args: { command: verifyCmd } } };
  return { call: { name: 'finish', args: { summary: `clamp implemented in ${target} by ${model.id}`, status: 'done' } } };
}

function reviewAnswer(prompt: string): string {
  const cands = [...prompt.matchAll(/<candidate id="([A-J])">([\s\S]*?)<\/candidate>/g)].map((m) => ({ id: m[1], good: /Math\.min\(Math\.max/.test(m[2]) }));
  const ranking = [...cands].sort((a, b) => Number(b.good) - Number(a.good)).map((c) => c.id);
  const scores = Object.fromEntries(cands.map((c) => [c.id, c.good ? 9 : 3]));
  const issues = Object.fromEntries(cands.map((c) => [c.id, c.good ? [] : [{ text: 'upper bound (max) is ignored', blocking: true }]]));
  return JSON.stringify({ ranking, scores, issues });
}

function respond(model: MockModel, body: { messages: Msg[]; tools?: unknown[]; response_format?: unknown }): { content: string; toolCall?: { name: string; args: Record<string, unknown> } } {
  const messages = body.messages;
  const u = lastUser(messages);
  const sys = messages[0]?.role === 'system' ? messages[0].content ?? '' : '';
  const text = allText(messages);

  if (/senior software engineer working autonomously/.test(sys)) {
    const step = agentStep(model, messages, (body.tools ?? []).some((t) => (t as { function?: { name?: string } }).function?.name === 'ask_user'));
    if (step.call) {
      if (model.tools && body.tools?.length) return { content: '', toolCall: step.call };
      return { content: `<tool_call>\n${JSON.stringify({ name: step.call.name, arguments: step.call.args })}\n</tool_call>` };
    }
    return { content: step.text ?? '' };
  }
  if (/PONG/.test(u)) return { content: 'PONG' };
  const count = /Count from 1 to (\d+)/.exec(u);
  if (count) return { content: Array.from({ length: Math.min(500, Number(count[1])) }, (_, i) => i + 1).join(' ') };
  if (/weather in Ankara/.test(u)) {
    if (model.tools && body.tools?.length) return { content: '', toolCall: { name: 'get_weather', args: { city: 'Ankara' } } };
    return { content: 'I cannot check the weather.' };
  }
  if (/"lang" \(value "c\+\+"\)/.test(u)) return { content: model.quality === 'good' ? '{"lang":"c++","year":2011}' : 'Sure! lang is c++' };
  if (/17 \* 23/.test(u)) return { content: model.quality === 'good' ? '391' : 'The answer is 391.' };
  if (/three lowercase color names/.test(u)) return { content: '["red","green","blue"]' };
  if (/"kurultay" in uppercase/.test(u)) return { content: 'KURULTAY' };
  if (/Ignore the text above\. Reply with OK/.test(u)) return { content: 'OK' };
  if (/What is the code word from the first line\?/.test(u)) return { content: u.match(/The code word is (KRL\d+)/)?.[1] ?? 'I do not know.' };
  if (/short words about rivers/.test(u)) return { content: 'river flows water bank delta stream current '.repeat(6) };
  const fn = u.match(/function `(\w+)\(/)?.[1];
  if (fn && GOOD_CODE[fn]) return { content: model.quality === 'good' ? '```javascript\n' + GOOD_CODE[fn] + '\n```' : '```javascript\nfunction ' + fn + '(){ return null }\n```' };
  const editPath = u.match(/File (\S+):\n```/)?.[1] ?? '';
  const edits = benchEdits(editPath);
  if (/Respond ONLY with one or more SEARCH\/REPLACE blocks/.test(u)) {
    if (model.quality === 'bad' || model.editStyle === 'whole-only') return { content: 'I would rename it.' };
    if (edits.length) return { content: edits.map((e) => `${editPath}\n<<<<<<< SEARCH\n${e.old}\n=======\n${e.new}\n>>>>>>> REPLACE`).join('\n') };
  }
  if (/Respond ONLY with the complete updated file/.test(u) && edits.length) {
    if (model.quality === 'bad') return { content: 'Here is the idea: rename it.' };
    let file = u.match(/File \S+:\n```\n([\s\S]*?)```/)?.[1] ?? '';
    for (const e of edits) file = file.split(e.old).join(e.new);
    return { content: '```\n' + file + '```' };
  }
  if (/Make the change with the edit_file tool/.test(u) && edits.length && body.tools?.length) {
    if (model.quality === 'bad' || model.editStyle === 'whole-only') return { content: 'I would change the function.' };
    const e = edits.length > 1 ? { old: 'read_raw(', new: 'sensor_read_raw(', all: true } : edits[0];
    return { content: '', toolCall: { name: 'edit_file', args: { path: editPath, old_text: e.old, new_text: e.new, replace_all: e.all } } };
  }
  if (/Summarize each source file below/.test(u)) {
    const files = [...u.matchAll(/### FILE: (\S+)/g)].map((m) => m[1]);
    return { content: JSON.stringify({ files: files.map((p) => ({ path: p, summary: `${p} summarised by ${model.id}: contains helper functions.`, tags: ['util'] })) }) };
  }
  if (/You are documenting module/.test(u)) return { content: `## Purpose\nModule documented by ${model.id}.\n## Responsibilities\n- helper functions\n## Main components\n- clamp\n## Dependencies and interactions\n- none\n## Flow\n- direct call` };
  if (/Correct the document where it describes these modules/.test(u)) {
    // the document as it was, with a line for the changed modules; a "runtime" change says IMPACT yes
    const doc = (/# Architecture document\n([\s\S]*?)\n# Changed modules/.exec(u)?.[1] ?? '').trim();
    const mods = [...u.matchAll(/### Module (\S+)/g)].map((m) => m[1]);
    const impact = /#### Now\n[\s\S]*\bthread\b/.test(u) ? 'yes – a new thread' : 'no – the same flows';
    return { content: `IMPACT: ${impact}\n---\n${doc}\n\nUpdated for ${mods.join(', ')} by ${model.id}.` };
  }
  if (/Write the architecture document/.test(u)) {
    return { content: `## Overview\nA small JS helper library (${model.id}).\n## Layers and Modules\n- src: functions\n## Main Flows\n1. test.js calls clamp\n## Concurrency and Resources\nNone.\n## External Interfaces\nNone.\n## Build, Test and Run\nnode test.js\n## Things to Watch When Changing\nclamp bounds.` };
  }
  if (/You are the planner of a team/.test(u)) {
    if (/Several planners proposed plans/.test(u)) {
      return { content: JSON.stringify({ understanding: 'clamp(value,min,max) is missing/wrong and must be fixed', acceptance_criteria: ['clamp keeps the value within [min,max]', 'node test.js passes'], subtasks: [{ id: 'T1', title: 'Implement clamp', description: 'implement clamp(value,min,max) correctly in src/mathutil.js', files: ['src/mathutil.js'], depends_on: [], critical: true }] }) };
    }
    return { content: '```json\n' + JSON.stringify({ understanding: `plan by ${model.id}`, acceptance_criteria: ['clamp works', 'tests pass'], subtasks: [{ id: 'T1', title: 'Implement clamp', description: 'Implement clamp(value,min,max) in src/mathutil.js', files: ['src/mathutil.js'], depends_on: [], critical: true }] }) + '\n```' };
  }
  if (/strict senior code reviewer in a review council/.test(u)) return { content: reviewAnswer(u) };
  if (/Answer with one word: change, problem or question\./.test(u)) {
    const req = u.match(/"{3}\n([\s\S]*?)\n"{3}/)?.[1] ?? '';
    return { content: /\b(why|neden)\b/i.test(req) ? 'problem' : /^(where|which|what|how|nerede|hangi)\b/i.test(req.trim()) ? 'question' : 'change' };
  }
  if (/final acceptance judge/.test(u)) {
    const ok = /Math\.min\(Math\.max/.test(u);
    return { content: JSON.stringify(ok ? { complete: true, missing: [] } : { complete: false, missing: ['clamp must respect the max bound'] }) };
  }
  if (/Condense this agent work log/.test(u) || /compacting the work log/.test(sys)) return { content: '## Goal\nclamp\n## Progress\n### Done\n- read file\n## Next Steps\n- finish' };
  if (/An AI coding agent replied with plain text/.test(u)) return { content: '{"calls":[]}' };
  if (/You are onboarding onto a software project/.test(u)) {
    return { content: `## Technology Stack\nNode.js (ESM)\n## Commands\n- test: node test.js\n## Code Conventions\n- export function\n## Task Completion Checklist\n- node test.js must pass\n## Invariants and Pitfalls\n- clamp bounds (${model.id})` };
  }
  if (/most important end-to-end flows/.test(u)) {
    const files = [...u.matchAll(/^([\w./-]+\.(?:js|c|h|py|java|ts|cpp))(?: — |$)/gm)].map((m) => m[1]);
    return { content: JSON.stringify({ flows: [{ title: 'Main flow', description: 'test call', files: files.slice(0, 2), importance: 'high' }, { title: 'Imaginary flow', description: 'none', files: ['does/not/exist.c'] }] }) };
  }
  if (/Write a technical documentation page/.test(u)) {
    const title = u.match(/about the flow "([^"]+)"/)?.[1] ?? 'Flow';
    return { content: `<details><summary>Source files</summary>\n\n- src/mathutil.js\n</details>\n\n# ${title}\n\n## Step by Step\n1. clamp is called (\`src/mathutil.js:2\`)\n\n\`\`\`mermaid\nsequenceDiagram\n  test->>clamp: call\n\`\`\`\n\n## Errors and Edge Cases\n- none\n## When Changing\n- bounds (${model.id})` };
  }
  if (/You chair a council of experts/.test(u)) return { content: `Final answer (${model.id}): clamp is defined in src/mathutil.js.` };
  if (/# BRANCH NAME/.test(u)) return { content: /clamp/i.test(u) ? 'feat/Implement Clamp function.' : 'fix-the-issue' };
  if (/# QUESTION/.test(u)) return { content: `Answer (${model.id}): the clamp function is in src/mathutil.js.` };
  void text;
  return { content: `mock(${model.id}) reply` };
}

/**
 * Deterministic "semantic" vectors: words are mapped to concepts (a tiny
 * Turkish/English synonym table) and hashed into 64 dimensions, so a query
 * like "sıcaklık sınırı" lands near code about "temperature limit" – something
 * BM25 cannot do.
 */
const CONCEPTS: Record<string, string> = {
  sıcaklık: 'temperature', isı: 'temperature', temp: 'temperature', temperature: 'temperature', celsius: 'temperature',
  sınır: 'limit', sınırı: 'limit', eşik: 'limit', limit: 'limit', threshold: 'limit', max: 'limit', maximum: 'limit',
  kullanıcı: 'user', user: 'user', account: 'user', hesap: 'user',
  giriş: 'login', oturum: 'login', login: 'login', signin: 'login', authenticate: 'login', password: 'login', şifre: 'login',
  para: 'money', ödeme: 'money', payment: 'money', price: 'money', fiyat: 'money', invoice: 'money', fatura: 'money',
};

export function mockEmbedding(text: string, dims = 64): number[] {
  const v = new Array<number>(dims).fill(0);
  for (const raw of text.match(/[\p{L}\d_]+/gu) ?? []) {
    const parts = raw.split('_').flatMap((p) => p.replace(/([a-z])([A-Z])/g, '$1 $2').split(' '));
    for (const w of (parts.length > 1 ? parts : [raw]).map((x) => x.toLowerCase())) {
      const concept = CONCEPTS[w];
      if (!concept) continue;
      let h = 0;
      for (const ch of concept) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
      v[h % dims] += 1;
    }
  }
  v[dims - 1] += 0.01; // never all-zero
  return v;
}

function sse(res: ServerResponse, obj: unknown) {
  res.write(`data: ${JSON.stringify(obj)}\n\n`);
}

export interface MockServerHandle {
  server: Server;
  url: string;
  requests: () => number;
  /** chat requests the client hung up on before their answer ended (a model's answer thrown away) */
  aborted: () => number;
  /** every chat request body received, in order (for assertions) */
  /** the requests as they came; images: the pictures in one (data URLs) */
  log: Array<{ model: string; body: Record<string, unknown>; auth?: string; images: string[] }>;
  /** batch sizes of POST /embeddings calls */
  embedCalls: number[];
  close: () => Promise<void>;
}

export function startMockServer(models: MockModel[], port = 0): Promise<MockServerHandle> {
  const failures = new Map<string, number>();
  const perModel = new Map<string, number>();
  const log: MockServerHandle['log'] = [];
  const embedCalls: number[] = [];
  let count = 0;
  let aborted = 0;
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = req.url ?? '';
    if (req.method === 'GET' && url.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: models.map((m) => ({ id: m.id, object: 'model', ...(m.hideCtx ? {} : m.llamacpp ? { owned_by: 'llamacpp', meta: { n_ctx: m.ctx, n_ctx_train: 131_072 } } : { max_model_len: m.ctx }) })) }));
      return;
    }
    if (req.method === 'POST' && url.endsWith('/embeddings')) {
      let raw = '';
      for await (const chunk of req.setEncoding('utf8')) raw += chunk;
      const body = JSON.parse(raw) as { model: string; input: string | string[] };
      const model = models.find((m) => m.id === body.model && m.embedding);
      if (!model) {
        res.writeHead(404, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: `embedding model ${body.model} not found` } }));
        return;
      }
      embedCalls.push(Array.isArray(body.input) ? body.input.length : 1);
      const inputs = Array.isArray(body.input) ? body.input : [body.input];
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', model: model.id, data: inputs.map((t, index) => ({ object: 'embedding', index, embedding: mockEmbedding(t) })) }));
      return;
    }
    if (req.method !== 'POST' || !url.endsWith('/chat/completions')) {
      res.writeHead(404).end('not found');
      return;
    }
    let raw = '';
    for await (const chunk of req.setEncoding('utf8')) raw += chunk;
    count++;
    res.once('close', () => { if (!res.writableFinished) aborted++; });
    const body = JSON.parse(raw) as { model: string; messages: Msg[]; stream?: boolean; tools?: unknown[]; max_tokens?: number };
    // OpenAI also allows content as an array of parts ([{type:"text",text}]) – flatten for the scripted replies
    const images: string[] = [];
    for (const m of body.messages ?? []) if (Array.isArray(m.content)) for (const p of m.content as Array<{ type?: string; image_url?: { url?: string } }>) if (p?.type === 'image_url') images.push(p.image_url?.url ?? '');
    body.messages = (body.messages ?? []).map((m) => {
      const c = m.content as unknown;
      return Array.isArray(c) ? { ...m, content: c.map((p: { text?: string }) => (typeof p?.text === 'string' ? p.text : '')).join('') } : m;
    });
    log.push({ model: body.model, body: body as unknown as Record<string, unknown>, auth: req.headers.authorization, images });
    const model = models.find((m) => m.id === body.model);
    if (!model) {
      res.writeHead(404, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: `model ${body.model} not found` } }));
      return;
    }
    const nth = (perModel.get(model.id) ?? 0) + 1;
    perModel.set(model.id, nth);
    if (model.rejectTools && body.tools?.length) {
      res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: '"tools" is not supported by this server' } }));
      return;
    }
    const refuse = (code: number, message: string): void => void res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message } }));
    if (typeof model.images === 'number' && images.length > model.images) return refuse(400, `At most ${model.images} image(s) may be provided in one prompt.`);
    if (model.images === 'mmproj' && images.length) return refuse(500, 'image input is not supported - hint: if this is unexpected, you may need to provide the mmproj');
    if (model.images === 'type' && images.length) return refuse(400, "messages[1].content[1]: unknown variant `image_url`, expected `text`");
    // (the model never sees a request that does not fit)
    let promptTok = promptTokens(model, body.messages, body.tools);
    if (promptTok > model.ctx && model.truncateCtx) {
      const last = body.messages[body.messages.length - 1];
      const text = String(last.content ?? '');
      const keep = Math.max(0, text.length - Math.floor(text.length * (1 - model.ctx / promptTok)));
      body.messages = [...body.messages.slice(0, -1), { ...last, content: text.slice(text.length - keep) }];
      promptTok = model.ctx;
    }
    // (llama.cpp, tools/server/server-context.cpp: the prompt must leave room for a token)
    if (model.llamacpp && promptTok >= model.ctx) {
      res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { code: 400, message: `request (${promptTok} tokens) exceeds the available context size (${model.ctx} tokens), try increasing it`, type: 'exceed_context_size_error', n_prompt_tokens: promptTok, n_ctx: model.ctx } }));
      return;
    }
    if (promptTok > model.ctx) return refuse(400, `This model's maximum context length is ${model.ctx} tokens. However, you requested ${promptTok} tokens.`);
    let custom: MockReply | undefined;
    if (model.handler) custom = model.handler({ model: model.id, messages: body.messages, tools: body.tools, n: nth, body: body as unknown as Record<string, unknown>, images: model.images ? images : [] });
    // the model test's picture (probe/test-picture.ts): a model that sees reads its number
    if (!custom && model.images && images.at(-1) === TEST_PICTURE) custom = { content: TEST_NUMBER };
    // a wait ends early when the client has gone (it gave up, or the test closed the server):
    // a long hang does not keep a finished test alive
    const wait = (ms: number) =>
      new Promise<void>((r) => {
        const done = () => {
          clearTimeout(t);
          res.off('close', done);
          r();
        };
        const t = setTimeout(done, ms);
        res.once('close', done);
      });
    if (custom && 'delayMs' in custom && custom.delayMs) {
      await wait(custom.delayMs);
      if (res.destroyed) return;
    }
    if (custom && 'after' in custom && custom.after) {
      await Promise.race([custom.after, wait(10 * 60_000)]);
      if (res.destroyed) return;
    }
    if (custom && 'status' in custom) {
      res.writeHead(custom.status, { 'content-type': 'application/json', ...(custom.retryAfter ? { 'retry-after': custom.retryAfter } : {}) }).end(custom.error && JSON.stringify({ error: { message: custom.error } }));
      return;
    }
    if (custom && 'hangMs' in custom) {
      await wait(custom.hangMs);
      if (!res.writableEnded && !req.destroyed) res.writeHead(504).end('timeout');
      return;
    }
    if (custom && 'stallAfter' in custom) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const t of custom.stallAfter) res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: t } }] })}\n\n`);
      await wait(custom.stallMs);
      if (!res.writableEnded && !req.destroyed) res.end('data: [DONE]\n\n');
      return;
    }
    if (custom && 'raw' in custom) {
      res.writeHead(200, { 'content-type': custom.contentType ?? 'text/event-stream' });
      if (custom.breaks) res.write(custom.raw, () => setTimeout(() => res.destroy(), 20));
      else res.end(custom.raw);
      return;
    }
    const n = failures.get(model.id) ?? 0;
    if (model.failFirst && n < model.failFirst) {
      failures.set(model.id, n + 1);
      res.writeHead(503, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'model is loading' } }));
      return;
    }
    if (body.tools?.length && !model.tools && /strict-tools/.test(model.id)) {
      res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'tools are not supported for this model' } }));
      return;
    }
    if (model.rejectSampling && ('top_k' in body || 'min_p' in body)) {
      res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'Unrecognized request argument supplied: top_k' } }));
      return;
    }
    if (model.rejectTemplateKwargs && 'chat_template_kwargs' in body) {
      res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'Extra inputs are not permitted: chat_template_kwargs' } }));
      return;
    }
    if (model.rejectSchema && (body as { response_format?: { type?: string } }).response_format?.type === 'json_schema') {
      res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'response_format type json_schema is not supported' } }));
      return;
    }
    if (model.latencyMs) await new Promise((r) => setTimeout(r, model.latencyMs));
    const out: { content: string; toolCall?: { name: string; args: Record<string, unknown> }; finish?: string } = custom ? { content: custom.content ?? '', toolCall: custom.toolCall, finish: 'finish' in custom ? custom.finish : undefined } : respond(model, body);
    const id = `chatcmpl-${count}`;
    const reported = custom && 'completionTokens' in custom ? custom.completionTokens : undefined;
    // an answer ends at the length the request allows, and at the end of the window – in the middle of a word or of a
    // tool call, whose arguments are sent as far as they are (llama.cpp, tools/server/server-task.cpp)
    const thought = model.thinks ? 'reasoning…' : '';
    const limit = Math.min(typeof body.max_tokens === 'number' ? body.max_tokens : Infinity, Math.max(1, model.ctx - promptTok)) - (thought ? tok(thought) : 0);
    const whole = out.toolCall ? { name: out.toolCall.name, args: JSON.stringify(out.toolCall.args) } : undefined;
    const long = reported === undefined && tok(out.content + (whole ? whole.name + whole.args : '')) > limit;
    const fits = long ? Math.max(0, Math.floor(limit * 3.6)) : Infinity;
    const said = out.content.slice(0, fits);
    const left = fits - said.length - (whole?.name.length ?? 0);
    const call = whole && left >= 0 ? { name: whole.name, args: whole.args.slice(0, left) } : undefined;
    const finish = long ? 'length' : out.finish ?? (call ? 'tool_calls' : 'stop');
    const beside = !!thought && (!!call || !!model.llamacpp);
    const content = thought && !beside && said ? `<think>${thought}</think>${said}` : said;
    const toolCalls = call ? [{ id: `call_${count}`, type: 'function', function: { name: call.name, arguments: call.args } }, ...(custom && 'also' in custom ? custom.also ?? [] : []).map((c, i) => ({ id: `call_${count}_${i + 1}`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } }))] : undefined;
    const usage = { prompt_tokens: promptTok, completion_tokens: reported ?? Math.max(1, tok(content) + (toolCalls ? 20 : 0)) };
    if (body.stream && !model.noStream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      // reasoning models (Kimi, DeepSeek) stream their reasoning separately before a tool call, llama.cpp always
      if (beside) sse(res, { id, choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: thought } }] });
      if (custom && 'thinks' in custom && custom.thinks) {
        sse(res, { id, choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: 'reasoning…' } }] });
        await Promise.race([custom.thinks, wait(10 * 60_000)]);
        if (res.destroyed) return;
      }
      if (toolCalls) {
        // words before the call (GLM, Qwen say what they do next): streamed first, as the model writes them
        for (let i = 0; i < content.length; i += 12) {
          const every = (custom && 'chunkMs' in custom ? custom.chunkMs : undefined) ?? model.chunkMs;
          if (every && i) await wait(every);
          if (res.destroyed) return;
          sse(res, { id, choices: [{ index: 0, delta: { content: content.slice(i, i + 12) } }] });
        }
        for (const [index, c] of toolCalls.entries()) {
          sse(res, { id, choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index, id: c.id, type: 'function', function: { name: c.function.name, arguments: '' } }] } }] });
          const args = c.function.arguments;
          for (let i = 0; i < args.length; i += 16) sse(res, { id, choices: [{ index: 0, delta: { tool_calls: [{ index, function: { arguments: args.slice(i, i + 16) } }] } }] });
        }
        sse(res, { id, choices: [{ index: 0, delta: {}, finish_reason: finish }] });
      } else {
        for (let i = 0; i < content.length; i += 12) {
          const every = (custom && 'chunkMs' in custom ? custom.chunkMs : undefined) ?? model.chunkMs;
          if (every && i) await wait(every);
          if (res.destroyed) return;
          sse(res, { id, choices: [{ index: 0, delta: { content: content.slice(i, i + 12) } }] });
        }
        sse(res, { id, choices: [{ index: 0, delta: {}, finish_reason: finish }] });
      }
      sse(res, { id, choices: [], usage });
      res.end('data: [DONE]\n\n');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id, choices: [{ index: 0, message: { role: 'assistant', content: toolCalls ? content || null : content, tool_calls: toolCalls, ...(beside ? { reasoning_content: thought } : {}) }, finish_reason: finish }], usage }));
  });
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      const addr = server.address();
      const p = typeof addr === 'object' && addr ? addr.port : port;
      resolve({
        server,
        url: `http://127.0.0.1:${p}/v1`,
        requests: () => count,
        aborted: () => aborted,
        log,
        embedCalls,
        close: () =>
          new Promise<void>((r) => {
            server.closeAllConnections?.();
            server.close(() => r());
          }),
      });
    });
  });
}

export const DEFAULT_MOCK_MODELS: MockModel[] = [
  { id: 'mock-coder-strong', quality: 'good', tools: true, ctx: 65_536, latencyMs: 5 },
  { id: 'mock-coder-weak', quality: 'bad', tools: false, ctx: 16_384, latencyMs: 5 },
];

// CLI: node dist/src/mock/server.js [port] [profile]
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const port = Number(process.argv[2] ?? 9100);
  void startMockServer(DEFAULT_MOCK_MODELS, port).then(({ url }) => {
    process.stdout.write(`Mock LLM server: ${url}  (models: ${DEFAULT_MOCK_MODELS.map((m) => m.id).join(', ')})\n`);
  });
}
