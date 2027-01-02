// The model server of the tester: the repository's mock (dist/src/mock/server.js) with the scenarios' script,
// behind a small proxy that writes down every request – when it came, which model, what it was for (the agent,
// a question, a commit message, a model test), the first byte and the end. "What did the model do and when"
// is the backbone of the time analysis: the rest of a prompt's time is the app's.
import { Buffer } from 'node:buffer';
import { appendFileSync } from 'node:fs';
import { createServer, request } from 'node:http';

/** a message's words: a string, or (Qwen Code) a list of parts */
const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (typeof p === 'string' ? p : p?.text ?? '')).join('') : c == null ? '' : JSON.stringify(c));

/** what a request is for, from its messages */
export function purpose(messages, tools = []) {
  const sys = textOf(messages?.[0]?.content);
  const all = messages?.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? ''))).join('\n') ?? '';
  const names = tools.map((x) => x.function?.name ?? x.name ?? '');
  const realAgent = names.some((n) => /^(bash|write|read|edit|run_shell_command|todowrite)$/i.test(n));
  if (/^You are now acting as the managed memory/.test(sys)) return 'agent-memory';
  if (/^\[SUGGESTION MODE/.test(textOf(messages?.at(-1)?.content))) return 'agent-suggestion';
  if (/^You are the test agent/.test(sys) || realAgent) return /You review/.test(all) ? 'review-agent' : 'agent';
  if (!tools.length && /title|summar/i.test(sys)) return 'agent-title';
  if (/PONG/.test(all)) return 'model-test';
  if (/^Answer the question clearly/.test(sys)) return 'ask';
  if (/Write the git commit message/.test(all)) return 'commit-message';
  if (/commit message|Conventional Commits/i.test(all)) return 'commit-message';
  return 'other';
}

export async function startLlm({ repo, log, now = Date.now, latencyMs = 250, chunkMs = 8 }) {
  const { startMockServer, DEFAULT_MOCK_MODELS } = await import(`${repo}/dist/src/mock/server.js`);
  const ctl = {
    /** (ctx) => a reply or undefined; set by the scenario that runs */
    script: () => undefined,
    /** every request the agent made: the user's words, the step, the model, everything it was given */
    asked: [],
    /** models that do not answer now (a failover scenario) */
    down: new Set(),
    /** looks given in place of a step, by the user's words (the step counts them out) */
    waits: new Map(),
    /** a Kurultay tool a step wanted and the agent did not offer */
    missingTool: [],
  };
  const models = [
    ...DEFAULT_MOCK_MODELS.map((m) => ({ ...m, latencyMs })),
    { id: 'mock-coder-backup', quality: 'good', tools: true, ctx: 65_536, latencyMs: Number(process.env.TESTER_BACKUP_LATENCY ?? latencyMs) },
  ];
  const mock = await startMockServer(models.map((m) => ({
    ...m,
    handler: (r) => {
      if (ctl.down.has(m.id)) return { status: 503, error: 'the model server is overloaded' };
      const fns = (r.tools ?? []).map((x) => x.function ?? x).filter((f) => f?.name);
      const scripted = textOf(r.messages[0]?.content) === 'You are the test agent.';
      // a real bundled agent (OpenCode, Qwen Code): known by its tools; its requests without tools are titles and summaries
      const real = !scripted && fns.some((f) => /^(bash|write|read|edit|run_shell_command|write_file|read_file|todowrite)$/i.test(f.name));
      // Qwen Code's own helpers (memory extraction, …): not the work – a plain answer
      if (real && /^You are now acting as the managed memory/.test(textOf(r.messages[0]?.content))) return { content: 'Nothing to save.' };
      if (real && /^\[SUGGESTION MODE/.test(textOf(r.messages.at(-1)?.content))) return { content: 'testleri çalıştır' };
      if (!scripted && !real) return ctl.other?.(r) ?? (r.tools === undefined && /title|summar/i.test(textOf(r.messages[0]?.content)) ? { content: 'Sepet işi' } : undefined);
      if (process.env.TESTER_DUMP) appendFileSync(process.env.TESTER_DUMP, JSON.stringify({ model: m.id, tools: fns.map((f) => ({ name: f.name, params: Object.keys(f.parameters?.properties ?? {}) })), messages: r.messages }) + '\n');
      const at = r.messages.map((x) => x.role).lastIndexOf('user');
      const user = textOf(r.messages[at]?.content);
      const results = r.messages.slice(at + 1).filter((x) => x.role === 'tool').map((x) => textOf(x.content));
      // Qwen Code overwrites a file only after reading it, as a model would: read it, then the same step again
      const unread = (x) => /^File (\S+) has not been read in this session/.exec(x.trim())?.[1];
      if (real && unread(results.at(-1) ?? '')) {
        const fn = fns.find((f) => f.name === 'read_file');
        if (fn) return { content: '', toolCall: { name: fn.name, args: { file_path: unread(results.at(-1)) } } };
      }
      const waited = ctl.waits.get(user) ?? 0;
      const step = results.length - 2 * results.filter((x) => unread(x)).length - waited;
      const all = r.messages.map((x) => textOf(x.content)).join('\n');
      // a review's second look at its findings (v0.5.35): each finding the scenario's reviewer gave is right
      if (/verdict is one of: right/.test(user)) {
        const ids = [...new Set([...user.matchAll(/\b(F\d+)\b/g)].map((x) => x[1]))];
        return { content: '```json\n' + JSON.stringify({ findings: ids.map((id) => ({ id, verdict: 'right' })) }) + '\n```' };
      }
      if (/answer is one of: fine; broken/.test(user)) return { content: '```json\n{"places": []}\n```' };
      ctl.asked.push({ t: now(), model: m.id, user, step, all });
      const reply = ctl.script({ user, step, all, model: m.id, last: textOf([...r.messages].reverse().find((x) => x.role === 'tool')?.content) });
      // a Kurultay tool the agent does not have (yet): a look at the files, as a model reads first – up to 3 times,
      // then the reply as it is (the agent says it has no such tool)
      if (real && reply?.toolCall?.name?.startsWith('kurultay_') && !fns.some((f) => f.name.endsWith(reply.toolCall.name.slice(9))) && waited < 3) {
        const look = fns.find((f) => f.name === 'glob');
        if (look) {
          ctl.waits.set(user, waited + 1);
          ctl.missingTool.push({ t: now(), tool: reply.toolCall.name, step, tools: fns.length });
          return { content: '', toolCall: { name: 'glob', args: { pattern: '**/*.js' } } };
        }
      }
      const out = real ? adapt(reply ?? { content: 'Tamam.' }, fns, cwdOf(all)) : reply ?? { content: 'Tamam.' };
      // (an agent with no todo tool – Qwen Code 0.29 – has no list to show)
      if (reply?.toolCall?.name === 'todo' && !/todo/i.test(out?.toolCall?.name ?? '')) ctl.noTodoTool = true;
      // a streamed answer comes piece by piece, as a local model writes it
      return out.content && !out.chunkMs && !out.toolCall ? { ...out, chunkMs } : out;
    },
  })));
  // the proxy: the app talks to it; it times each request and passes it on
  const target = new URL(mock.url);
  let n = 0;
  const server = createServer((req, res) => {
    const id = ++n;
    const t0 = now();
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      let body = {};
      try {
        body = raw.length ? JSON.parse(raw.toString('utf8')) : {};
      } catch {
        /* not JSON */
      }
      const entry = { id, t: t0, src: 'llm', path: req.url, model: body.model, purpose: body.messages ? purpose(body.messages, body.tools ?? []) : req.url?.includes('models') ? 'models' : 'other', promptChars: raw.length, stream: !!body.stream, tools: body.tools?.length ?? 0 };
      const out = request({ host: target.hostname, port: target.port, method: req.method, path: req.url, headers: req.headers }, (up) => {
        res.writeHead(up.statusCode ?? 502, up.headers);
        let first = true;
        up.on('data', (c) => {
          if (first) entry.firstByte = now();
          first = false;
          res.write(c);
        });
        up.on('end', () => {
          res.end();
          if (entry.end) return;
          entry.end = now();
          entry.status = up.statusCode;
          log(entry);
        });
      });
      out.on('error', (e) => {
        if (entry.end) return;
        entry.end = now();
        entry.status = 0;
        entry.error = e.message;
        log(entry);
        if (!res.headersSent) res.writeHead(502).end();
      });
      // the client went away before the answer ended: the agent's turn was cancelled – that model time is lost
      res.on('close', () => {
        if (res.writableEnded) return;
        out.destroy();
        if (entry.end) return;
        entry.end = now();
        entry.aborted = true;
        log(entry);
      });
      out.end(raw);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/v1`;
  return { url, ctl, models: models.map((m) => m.id), close: async () => {
    server.closeAllConnections?.();
    server.close();
    await mock.close();
  } };
}

/** the folder the agent works in, as its system prompt says it (OpenCode: "Working directory: …") */
function cwdOf(all) {
  return /Working directory:\s*(\S+)/i.exec(all)?.[1] ?? /current working directory[^/]*?(\/\S+)/i.exec(all)?.[1] ?? /currently working in the directory:\s*(\/\S+)/i.exec(all)?.[1];
}

/**
 * The scenarios speak the scripted agent's tools (write_file, read_file, run_command, todo, ask_user); a real
 * agent has its own. The call is made with the agent's tool found by its schema, as test/agent-script.ts does.
 * ask_user has no tool in OpenCode: it becomes a harmless command, which Kurultay asks the person about.
 */
export function adapt(reply, fns, cwd) {
  const tc = reply?.toolCall;
  if (!tc) return reply;
  // the agent has a tool of this name with these arguments (Qwen Code's write_file wants file_path, not path)
  const same = fns.find((f) => f.name === tc.name);
  if (same && Object.keys(tc.args ?? {}).every((k) => k in (same.parameters?.properties ?? {}))) return reply;
  const abs = (p) => (cwd && p && !p.startsWith('/') ? `${cwd.replace(/\/$/, '')}/${p}` : p);
  const find = (...res) => res.map((re) => fns.find((f) => re.test(f.name))).find(Boolean);
  const fill = (fn, pick) => {
    const args = {};
    for (const [k, v] of Object.entries(fn.parameters?.properties ?? {})) {
      const x = pick(k, v);
      if (x !== undefined) args[k] = x;
    }
    return { ...reply, content: reply.content ?? '', toolCall: { name: fn.name, args } };
  };
  const a = tc.args ?? {};
  const isPath = (k) => /^(path|file_path|filePath|absolute_path|filename|file)$/.test(k);
  if (tc.name === 'write_file') {
    const fn = find(/^write$/i, /write_file/i, /^write/i);
    if (fn) return fill(fn, (k) => (isPath(k) ? abs(a.path) : /^(content|file_text|text|contents)$/.test(k) ? a.content : undefined));
  }
  if (tc.name === 'read_file') {
    const fn = find(/^read$/i, /read_file/i);
    if (fn) return fill(fn, (k) => (isPath(k) ? abs(a.path) : undefined));
  }
  if (tc.name === 'ask_user') {
    // an agent that asks the person itself (Qwen Code): its own question, with two answers
    const ask = find(/^ask_user_question$/i, /^ask_user$/i);
    if (ask) return { ...reply, content: reply.content ?? '', toolCall: { name: ask.name, args: { questions: [{ question: a.question, header: 'Soru', options: [{ label: 'Evet', description: 'Öyle olsun' }, { label: 'Hayır', description: 'Başka türlü' }] }] } } };
  }
  if (tc.name === 'run_command' || tc.name === 'ask_user') {
    const fn = find(/^(bash|run_shell_command|shell)$/i, /shell|bash|command/i);
    const command = tc.name === 'ask_user' ? `echo ${JSON.stringify(a.question)}` : a.command;
    if (fn) return fill(fn, (k) => (/^(command|cmd)$/.test(k) ? command : k === 'description' ? (tc.name === 'ask_user' ? a.question : `run ${command}`) : undefined));
  }
  if (tc.name === 'todo') {
    const fn = find(/todo_?write/i, /todo/i);
    if (fn) return fill(fn, (k) => (/^todos$/.test(k) ? (a.items ?? []).map((x, i) => ({ id: String(i + 1), content: x.content, status: x.status, priority: 'medium' })) : undefined));
    // an agent with no todo list (Qwen Code 0.29): a look at the files in its place, which asks nothing
    const look = find(/^glob$/i);
    if (look) return fill(look, (k) => (k === 'pattern' ? '*.js' : undefined));
  }
  if (tc.name.startsWith('kurultay_')) {
    const base = tc.name.slice('kurultay_'.length);
    const fn = fns.find((f) => f.name.endsWith(base));
    if (fn) return { ...reply, toolCall: { name: fn.name, args: a } };
  }
  return { content: `(this agent has no tool for ${tc.name})` };
}

/** a gate a scenario opens when it wants the model to go on */
export function gate() {
  let open;
  const p = new Promise((r) => (open = r));
  return { p, open };
}
export const call = (name, args, extra = {}) => ({ content: '', toolCall: { name, args }, ...extra });
export const say = (content, extra = {}) => ({ content, ...extra });
