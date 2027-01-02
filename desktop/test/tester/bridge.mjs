// The window tests' scripts are written for the repository's stand-in agent ("You are the test agent."): its tools, one
// tool message per step, the person's words as the whole last message. This is the bridge that lets a REAL agent
// (OpenCode, Qwen Code, Claude Code) be driven by the same scripts: what the agent asks the model is told to the script in
// the stand-in's words, and what the script answers is told to the agent with the agent's own tools.
// (Windows: the programs of the computer told as on Linux)
import './win-proc.mjs';
import { ChildProcess } from 'node:child_process';
import { readdirSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';

export const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (typeof p === 'string' ? p : p?.text ?? '')).join('') : c == null ? '' : JSON.stringify(c));
const fnsOf = (tools) => (tools ?? []).map((x) => x.function ?? x).filter((f) => f?.name);
const REAL_TOOL = /^(bash|shell|write|read|edit|run_shell_command|write_file|read_file|todowrite|glob|grep|grep_search|Agent|subagent)$/i;
/** a look of the bridge's own (a file has to be read before it is written over): known by this limit, and told to no script */
const OWN_LIMIT = 1999;
/** … and a look at the files while Kurultay's own tools are not there yet (an agent connects to them beside its first request) */
const LOOK = '**/*.kurultay-look';
/** … and what comes before a plan is shown: Claude Code and Qwen Code plan in a mode of their own, and Claude Code's plan is a file */
const PLAN_FILE = /[\\/]plans[\\/][\w.-]+\.md/;
function planned(reply, r, fns, all) {
  const plan = reply.toolCall.args.plan;
  const since = r.messages.slice(r.messages.findLastIndex((m) => m.role === 'user' && withoutNotices(textOf(m.content))) + 1).flatMap((m) => m.tool_calls ?? []).map((c) => c.function);
  const enter = fns.find((f) => /^(enter_plan_mode|EnterPlanMode)$/.test(f.name));
  const exit = fns.find((f) => /^(exit_plan_mode|ExitPlanMode)$/.test(f.name));
  if (!enter || !exit) return undefined;
  if (!since.some((c) => c.name === enter.name)) return { content: '', toolCall: { name: enter.name, args: 'userRequested' in (enter.parameters?.properties ?? {}) ? { userRequested: true } : {} } };
  if ('plan' in (exit.parameters?.properties ?? {})) return { content: '', toolCall: { name: exit.name, args: { plan } } };
  const file = new RegExp(`(?:[A-Za-z]:)?[\\\\/][^\\s'"\`]*${PLAN_FILE.source}`).exec(all)?.[0];
  const write = fns.find((f) => /^write$/i.test(f.name));
  if (file && write && !since.some((c) => c.name === write.name && PLAN_FILE.test(c.arguments))) return { content: '', toolCall: { name: write.name, args: { file_path: file, content: plan } } };
  return { content: '', toolCall: { name: exit.name, args: {} } };
}

/** what an agent puts beside the person's words in a user message: not theirs */
const withoutNotices = (s) => s
  .replace(/^\s*\[Request interrupted by user[^\]\n]*\]\s*/, '')
  .replace(/<system-reminder>[^]*?<\/system-reminder>\s*/g, '')
  .replace(/<system-update>[^]*?<\/system-update>\s*/g, '')
  .replace(/<qwen:user-prompt-submit-context>[^]*?<\/qwen:user-prompt-submit-context>\s*/g, '')
  // (the line above a picture a tool gave: the picture comes in a message of its own)
  .replace(/^(\[The picture \w+ gave\]|\[?Attached (media|image\(s\)) from tool result:?\]?|\(attached media from previous tool call\))[^\n]*$/gm, '')
  .trim()
  // (the same with the picture's place alone above it, and Kurultay's line for a model that sees none)
  .replace(/^(?:(?:[A-Za-z]:)?[\\/][^\n]*\.(?:png|jpe?g|gif|webp|bmp)\s*)?(?:\[A picture was given here,[^\]]*\])?$/i, '');
const UNREAD = /has not been read( in this session)?|must (be )?read (it|the file)|read it first|Read the file|changed since it was (last )?read|modified since (it was |you )?(last )?read|must use (the )?read/i;
const OWN_NUDGE = /^(Your previous response had no visible output|Your last response hit the output token limit|Output token limit hit\. |Your response above was cut off mid-stream|\[Your previous )/;
const REFUSED = /user (has )?(doesn't want|rejected|refused|declined|denied)|permission (denied|rejected)|rejected (this|the) (tool|permission)|was rejected|not allowed|The user (said no|does not)/i;

/** the rest of a file the agent gave only a part of is read by the bridge: the scripts know an agent that gives a file whole */
const MORE_LIMIT = 1998;
/** what a real agent's read says, as the stand-in says it: the file's own lines. `next`: it goes on from there */
function plainRead(text) {
  const t = text.replace(/\n*<system-reminder>[^]*?<\/system-reminder>\s*/g, (x) => (/PARTIAL view/.test(x) ? '' : '')).replace(/\n\(End of file[^\n]*\)\s*$/, '');
  const open = /^Read file [^\n]*, lines (\d+)-(\d+)[^\n]*\n/.exec(t);
  const numbered = (ls, re) => ls.filter((l) => re.test(l)).map((l) => l.replace(re, '')).join('\n');
  if (open) return { text: numbered(t.slice(open[0].length).split('\n'), /^\d+: ?/), next: Number(/Continue reading with offset: (\d+)/.exec(t)?.[1]) || undefined };
  const qwen = /^(?:Tool output truncated\.[^\n]*\n\n)?Showing lines (\d+)-(\d+) of (?:at least )?(\d+) total lines\.\n\n---\n\n/.exec(t);
  if (qwen) {
    const lines = t.slice(qwen[0].length).split('\n');
    const cut = lines.findIndex((l) => l === '...' || l === '[...truncated for compaction]' || l.endsWith('... [truncated]'));
    const to = cut < 0 ? Number(qwen[2]) : Number(qwen[1]) + cut - 1;
    return { text: (cut < 0 ? lines : lines.slice(0, cut)).join('\n'), next: to < Number(qwen[3]) ? to : undefined };
  }
  if (/^ *\d+[\t→]/.test(t)) return { text: numbered(t.split('\n'), /^ *\d+[\t→]/), next: Number(/PARTIAL view[^\]]* Call Read with offset=(\d+)/.exec(text)?.[1]) || undefined };
  return { text };
}
/** … and what it says of the person's answers to its questions */
function plainAnswers(text, call) {
  let qs = [];
  try { qs = JSON.parse(call.arguments).questions ?? []; } catch { /* (none) */ }
  // (an answer may have quotes in it – an attached file: each goes from its question to the next one, or to the agent's own last words)
  const at = qs.map((q) => ({ q, i: text.indexOf(`"${q.question}"="`) })).filter((x) => x.i >= 0).sort((a, b) => a.i - b.i);
  if (at.length) return `User has provided the following answers:\n\n${at.map(({ q, i }, n) => `**${q.header ?? q.question}**: ${text.slice(i + q.question.length + 4, at[n + 1]?.i).replace(/"(?:, *|\. (?:You can now continue|Read the answers)[^"]*)?$/, '')}`).join('\n')}`;
  const said = [...text.matchAll(/"((?:[^"\\]|\\.)*)"="((?:[^"\\]|\\.)*)"/g)];
  if (!said.length || !qs.length) return text;
  return `User has provided the following answers:\n\n${said.map(([, q, a]) => `**${qs.find((x) => x.question === q)?.header ?? q}**: ${a}`).join('\n')}`;
}

/** which of the three asks (told to the trace: the proof of who did a test's work) */
export const agentOf = (r) => (/^You are Qwen Code/.test(textOf(r.messages?.[0]?.content)) || fnsOf(r.tools).some((f) => f.name === 'run_shell_command') ? 'qwen' : /OpenCode/.test(textOf(r.messages?.[0]?.content).slice(0, 400)) || fnsOf(r.tools).some((f) => f.name === 'subagent' || f.name === 'shell') ? 'opencode' : 'claude');

/** the programs of the agent that works in this folder: children (and theirs) of this test */
export function programsIn(cwd) {
  const all = new Map();
  for (const d of readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const st = readFileSync(`/proc/${d}/stat`, 'utf8');
      all.set(Number(d), { ppid: Number(st.slice(st.lastIndexOf(')') + 2).split(' ')[1]), cmd: readFileSync(`/proc/${d}/cmdline`, 'utf8').split('\0').slice(0, 3).join(' '), cwd: readlinkSync(`/proc/${d}/cwd`) });
    } catch { /* (ended meanwhile) */ }
  }
  const mine = (p) => { for (let i = 0; p && i < 40; i++) { if (p === process.pid) return true; p = all.get(p)?.ppid; } return false; };
  const real = (p) => { try { return realpathSync(p); } catch { return p; } };
  return [...all].filter(([pid, x]) => pid !== process.pid && /opencode|qwen|claude/i.test(x.cmd) && !/rm-guard/.test(x.cmd) && real(x.cwd) === real(cwd) && mine(pid)).map(([pid]) => pid);
}
/** TEST_AGENT_DEAF=<method> given to an agent's program (as to the stand-in): it hears nothing any more from that request of Kurultay's on – it, and what it started, is stopped before the request is written to it */
const spawnAsIs = ChildProcess.prototype.spawn;
ChildProcess.prototype.spawn = function spawn(o) {
  const r = spawnAsIs.call(this, o);
  const deaf = o.envPairs?.find((x) => x.startsWith('TEST_AGENT_DEAF='))?.slice('TEST_AGENT_DEAF='.length);
  if (deaf && this.stdin) {
    const write = this.stdin.write;
    this.stdin.write = (data, ...a) => {
      if (String(data).includes(`"method":"${deaf}"`)) for (const pid of [this.pid, ...programsIn(o.cwd).filter((x) => x !== this.pid)]) try { process.kill(pid, 'SIGSTOP'); } catch { /* (ended meanwhile) */ }
      return write.call(this.stdin, data, ...a);
    };
  }
  return r;
};
/** … =model: it asked the model, and says nothing of the answer */
const deafAtModel = (cwd) => programsIn(cwd).some((pid) => { try { return readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').includes('TEST_AGENT_DEAF=model'); } catch { return false; } });
const signal = (cwd, sig) => programsIn(cwd).map((pid) => { try { process.kill(pid, sig); } catch { /* (ended meanwhile) */ } return pid; });

/** the agent in this folder hears nothing any more: its programs are stopped. They, and what they had started, are told to the test (globalThis.__bridge.deaf): these have to be gone in the end */
function deafen(cwd) {
  const pids = signal(cwd, 'SIGSTOP');
  const parents = new Map(readdirSync('/proc').filter((d) => /^\d+$/.test(d)).map((d) => { try { const st = readFileSync(`/proc/${d}/stat`, 'utf8'); return [Number(d), Number(st.slice(st.lastIndexOf(')') + 2).split(' ')[1])]; } catch { return [0, 0]; } }));
  const under = (p) => { for (let i = 0; p && i < 40; i++) { p = parents.get(p); if (pids.includes(p)) return true; } return false; };
  const all = [...pids, ...[...parents.keys()].filter((p) => !pids.includes(p) && under(p))];
  if (globalThis.__bridge && pids.length) (globalThis.__bridge.deaf ??= []).push({ cwd, pids: all });
  globalThis.__bridge?.log?.push({ t: Date.now(), deaf: all });
}

/** the name the stand-in has for a tool of the agent (the scripts look which tools came, and which were called) */
const standInName = (name) => name.replace(/^mcp__(.+?)__/, '$1_').replace(/^(bash|shell|run_shell_command)$/i, 'run_command').replace(/^(write|write_file)$/i, 'write_file').replace(/^(read|read_file)$/i, 'read_file').replace(/^todo_?write$/i, 'todo').replace(/^(exit_plan_mode|ExitPlanMode)$/, 'exit_plan_mode').replace(/^(AskUserQuestion|question)$/, 'ask_user_question');
const standInTools = (fns) => (fns.length ? fns.map((f) => ({ type: 'function', function: { ...f, name: standInName(f.name) } })) : undefined);
/** Kurultay's word at the end of a step's result (it has looked things up so often that it is to answer now): no line of a file */
const KURULTAY_WORD = /\n\n\[Kurultay\] You have looked things up[^]*$/;
/** a message of a tool of Kurultay's that says no: each agent wraps it in a way of its own, the stand-in gives its words */
function plainNo(text) {
  if (/^\{"error":/.test(text)) { try { return String(JSON.parse(text).error.message ?? text); } catch { return text; } }
  return text.replace(/^Error: /, '');
}

/** is this request from a real agent (its work, not a helper's)? */
export function realAgentRequest(r) {
  if (textOf(r.messages?.[0]?.content) === 'You are the test agent.') return false;
  const sys = textOf(r.messages?.[0]?.content);
  return fnsOf(r.tools).some((f) => REAL_TOOL.test(f.name)) || /^You are (Qwen Code|Claude Code|an AI agent running in OpenCode|a Claude agent)/.test(sys);
}

/** Claude Code's and Qwen Code's requests have all that was said since the model's last answer in one message: each text of it is a message of its own, with its pictures (where a picture lies, and which tool gave it, it says beside them) */
function pieces(m) {
  if (m.role !== 'user' || !Array.isArray(m.content)) return [m];
  const out = [];
  for (const p of m.content) {
    const text = p?.type === 'text' ? String(p.text ?? '').trim() : undefined;
    if (text !== undefined && /^\[(Image: source: [^\]]*|The picture .* gave)\]$/.test(text)) continue;
    if (!out.length || (text !== undefined && withoutNotices(text))) out.push({ role: 'user', content: [p] });
    else out.at(-1).content.push(p);
  }
  return out;
}

/** … and Qwen Code writes them as one text with nothing between: it is cut where a request that got no answer had ended */
const unanswered = [];
const before = (r, i) => (i > 1 ? JSON.stringify(r.messages[i - 1]) : '');
const noAnswer = (r) => { const i = r.messages.length - 1; if (agentOf(r) === 'qwen' && r.messages[i]?.role === 'user' && typeof r.messages[i].content === 'string') unanswered.push({ before: before(r, i), text: r.messages[i].content }); };
function saidApart(r) {
  return r.messages.flatMap((m, i) => {
    if (m.role !== 'user' || typeof m.content !== 'string') return pieces(m);
    const was = before(r, i);
    const ends = [...new Set(unanswered.filter((u) => u.before === was && m.content.length > u.text.length && m.content.startsWith(u.text)).map((u) => u.text.length))].sort((a, b) => a - b);
    return [0, ...ends].map((from, k) => ({ ...m, content: m.content.slice(from, ends[k]) }));
  });
}

/** the conversation as the stand-in would have told it, and what the bridge has to do by itself before the script is asked */
export function asStandIn(r) {
  const out = [{ role: 'system', content: 'You are the test agent.' }];
  /** a write that was refused because the file was not read: read it, then the same call again */
  let again;
  const pend = [];
  const msgs = agentOf(r) === 'opencode' ? r.messages : saidApart(r);
  for (let i = 1; i < msgs.length; i++) {
    const m = msgs[i];
    if (m.role === 'system') continue;
    if (m.role === 'user') {
      const raw = textOf(m.content);
      if (/^<background-result /.test(raw.trim())) continue;
      // (the agent's own words to a model that said nothing, or was cut off: the script's step is the same one)
      if (OWN_NUDGE.test(raw.trim())) continue;
      const words = withoutNotices(raw);
      const pictures = Array.isArray(m.content) ? m.content.filter((p) => p?.type === 'image_url') : [];
      if (!words && !pictures.length) {
        const unseen = /\[A picture was given here,[^\]]*\]/.exec(raw)?.[0];
        if (unseen && out.at(-1)?.role === 'tool' && typeof out.at(-1).content === 'string') out.at(-1).content += `\n${unseen}`;
        continue;
      }
      // (a picture a tool gave comes in a message of its own: servers take none in a tool's)
      if (!words && out.at(-1)?.role === 'tool') {
        const at = out.at(-1);
        at.content = [...(Array.isArray(at.content) ? at.content : [{ type: 'text', text: at.content }]), ...pictures];
        continue;
      }
      out.push({ role: 'user', content: pictures.length ? [{ type: 'text', text: words }, ...pictures] : words });
      again = undefined;
      continue;
    }
    if (m.role === 'assistant') {
      const calls = m.tool_calls ?? [];
      const own = calls.length && calls.every((c) => /^(tool_search|enter_plan_mode|EnterPlanMode)$/.test(c.function.name) || c.function.arguments.includes(LOOK) || (/^write$/i.test(c.function.name) && PLAN_FILE.test(c.function.arguments)) || new RegExp(`"limit":\\s*(${OWN_LIMIT}|${MORE_LIMIT})\\b`).test(c.function.arguments));
      // its results follow: known by the ids
      for (const c of calls) pend.push({ id: c.id, own, call: c.function });
      if (!own) out.push({ role: 'assistant', content: m.content ?? null, ...(calls.length ? { tool_calls: calls.map((c) => ({ ...c, function: { ...c.function, name: standInName(c.function.name) } })) } : {}) });
      continue;
    }
    if (m.role === 'tool') {
      const at = pend.findIndex((p) => p.id === m.tool_call_id);
      const p = at >= 0 ? pend.splice(at, 1)[0] : undefined;
      if (p?.own && new RegExp(`"limit":\\s*${MORE_LIMIT}\\b`).test(p.call.arguments)) {
        // the rest of a file: to the step that began it
        const first = out.findLast((x) => x.role === 'tool' && x.next);
        const part = plainRead(textOf(m.content));
        if (first) { first.content = `${first.content}\n${part.text}`; first.next = part.next && part.next > first.next ? part.next : undefined; }
        continue;
      }
      if (p?.own) continue;
      const words = textOf(m.content);
      const pictures = Array.isArray(m.content) ? m.content.filter((x) => x?.type === 'image_url') : [];
      const isWrite = p && /^(write|write_file|edit)$/i.test(p.call.name);
      if (isWrite && UNREAD.test(words) && words.length < 1500 && !/^(Wrote|Successfully|The file .* has been)/.test(words.trim())) {
        // the step has not happened yet: the script is not told of it
        const last = out.findLastIndex((x) => x.role === 'assistant' && x.tool_calls?.some((c) => c.id === p.id));
        if (last >= 0) out.splice(last, 1);
        again = p.call;
        continue;
      }
      again = undefined;
      if (p && /^(read|read_file)$/i.test(p.call.name) && !REFUSED.test(words)) {
        const word = KURULTAY_WORD.exec(words)?.[0] ?? '';
        const { text, next } = plainRead(words.slice(0, words.length - word.length));
        out.push({ role: 'tool', tool_call_id: m.tool_call_id, content: pictures.length ? [{ type: 'text', text: 'the picture:' }, ...pictures] : text + word, ...(next && !word ? { next, file: p.call } : {}) });
        continue;
      }
      if (p && /^(ask_user_question|AskUserQuestion|question)$|ask_person$/.test(p.call.name) && !REFUSED.test(words)) {
        out.push({ role: 'tool', tool_call_id: m.tool_call_id, content: plainAnswers(words, p.call) });
        continue;
      }
      if (/kurultay/i.test(p?.call.name ?? '') && !REFUSED.test(words)) {
        out.push({ role: 'tool', tool_call_id: m.tool_call_id, content: plainNo(words) });
        continue;
      }
      out.push({ role: 'tool', tool_call_id: m.tool_call_id, content: REFUSED.test(words) && words.length < 1500 ? `the user refused to run it\n${words}` : words });
    }
  }
  return { messages: out, again };
}

const isPath = (k) => /^(path|file_path|filePath|absolute_path|filename|file)$/.test(k);
/** the folder the agent works in, as its system prompt says it */
export function cwdOf(all) {
  return /Working directory:\s*(\S+)/i.exec(all)?.[1] ?? /Primary working directory:\s*(\S+)/i.exec(all)?.[1] ?? /currently working in the directory:\s*((?:[A-Za-z]:)?[\\/]\S+)/i.exec(all)?.[1] ?? /current working directory[^/\n]*?((?:[A-Za-z]:\\|\/)\S+)/i.exec(all)?.[1];
}

/** one call of the scripts with the agent's own tool (undefined: the agent has none for it) */
function callFor(tc, fns, cwd) {
  const a = tc.args ?? {};
  // (not the questions: Qwen Code's has the same name and wants a description for every answer)
  const same = tc.name !== 'ask_user_question' && fns.find((f) => f.name === tc.name);
  if (same && Object.keys(a).every((k) => k in (same.parameters?.properties ?? {}))) return { name: tc.name, args: a };
  const abs = (p) => (cwd && p && !/^([A-Za-z]:)?[\\/]/.test(p) ? `${cwd.replace(/[\\/]$/, '')}/${p}` : p);
  const find = (...res) => res.map((re) => fns.find((f) => re.test(f.name))).find(Boolean);
  const fill = (fn, pick) => {
    const args = {};
    for (const [k, v] of Object.entries(fn.parameters?.properties ?? {})) {
      const x = pick(k, v);
      if (x !== undefined) args[k] = x;
    }
    return { name: fn.name, args };
  };
  const shell = () => find(/^(bash|run_shell_command|shell)$/i);
  const run = (command, description) => {
    const fn = shell();
    return fn && fill(fn, (k) => (/^(command|cmd)$/.test(k) ? command : k === 'description' ? description ?? `run ${command}`.slice(0, 80) : k === 'is_background' ? false : undefined));
  };
  switch (tc.name) {
    case 'write_file': {
      const fn = find(/^write$/i, /^write_file$/i);
      return fn && fill(fn, (k) => (isPath(k) ? abs(a.path) : /^(content|file_text|text|contents)$/.test(k) ? String(a.content ?? '') : undefined));
    }
    case 'read_file': {
      const fn = find(/^read$/i, /^read_file$/i);
      return fn && fill(fn, (k) => (isPath(k) ? abs(a.path) : undefined));
    }
    case 'run_command': return run(a.command);
    // a question with Allow / Always / Reject: a command the person is asked about, which says the question
    case 'ask_user': return run(`node -e "process.exitCode=0" "${String(a.question).replace(/["$`\\]/g, '')}"`, String(a.question));
    case 'ask_user_question': {
      const fn = find(/^(ask_user_question|AskUserQuestion|question)$/, /ask_person$/);
      const multi = fn && fn.name !== 'question';
      return fn && fill(fn, (k) => (k === 'questions' ? (a.questions ?? []).map((q) => ({ question: q.question, header: q.header ?? 'Soru', options: (q.options ?? []).map((o) => ({ label: o.label, description: o.description || o.label, ...(o.recommended && /"recommended"/.test(JSON.stringify(fn.parameters)) ? { recommended: true } : {}) })), ...(multi ? { multiSelect: !!q.multiSelect } : q.multiSelect ? { multiple: true } : {}) })) : undefined));
    }
    case 'todo': {
      const fn = find(/^todo_?write$/i, /todo/i);
      if (fn) return fill(fn, (k) => (k === 'todos' ? (a.items ?? []).map((x, i) => ({ id: String(i + 1), content: x.content, activeForm: x.content, status: x.status, priority: 'medium' })) : undefined));
      // an agent with no todo list (Qwen Code): a look at the files in its place, which asks nothing
      const look = find(/^glob$/i);
      return look && fill(look, (k) => (k === 'pattern' ? '*.js' : undefined));
    }
    case 'exit_plan_mode': {
      const fn = find(/^(exit_plan_mode|ExitPlanMode)$/);
      return fn && 'plan' in (fn.parameters?.properties ?? {}) ? fill(fn, (k) => (k === 'plan' ? a.plan : undefined)) : undefined;
    }
    case 'run_forever': return run('sleep 600');
    // a command it does not wait for: it runs on when the turn is over
    case 'background': {
      const fn = shell();
      return fn && fill(fn, (k) => (/^(command|cmd)$/.test(k) ? a.command ?? 'sleep 600' : k === 'description' ? 'in the background' : /^(is_background|run_in_background|background)$/.test(k) ? true : undefined));
    }
    // it hears nothing any more, in the middle of a command (a moment later the bridge stops the program: handler); one that
    // has no commands (a review) in a search
    case 'deaf': {
      const look = find(/^grep(_search)?$/i, /^glob$/i);
      return run('echo build in $$; sleep 300', 'build in') ?? (look && fill(look, (k) => (k === 'pattern' ? 'build in' : undefined)));
    }
    // its step fails, and it never goes on
    case 'hang': {
      const fn = find(/^read$/i, /^read_file$/i);
      return fn && fill(fn, (k) => (isPath(k) ? abs('kurultay-hangs.txt') : undefined));
    }
    default:
  }
  if (tc.name.startsWith('kurultay_')) {
    const base = tc.name.slice('kurultay_'.length);
    const fn = fns.find((f) => f.name.endsWith(base));
    if (fn) return { name: fn.name, args: a };
  }
  // (a tool of a server of the person's: <server>_<tool>)
  const theirs = fns.find((f) => f.name.startsWith('mcp__') && standInName(f.name) === tc.name);
  return theirs && { name: theirs.name, args: a };
}

/** the script's answer for the agent */
export function forAgent(reply, r, all) {
  const calls = [reply?.toolCall, ...(reply?.also ?? [])].filter(Boolean);
  if (!calls.length) return reply;
  const fns = fnsOf(r.tools);
  const cwd = cwdOf(all);
  const flat = calls.flatMap((c) => (c.name === 'run_parallel' ? (c.args?.commands ?? []).map((command) => ({ name: 'run_command', args: { command } })) : [c]));
  // (`raw`: the agent's own name for a tool, also of one it was not given)
  const made = flat.map((c) => (c.raw ? { name: c.name, args: c.args } : callFor(c, fns, cwd)));
  const none = flat.filter((_, i) => !made[i]).map((c) => c.name);
  if (none.length) {
    globalThis.__bridge?.missing?.push({ tools: none, had: fns.map((f) => f.name) });
    return { content: `(this agent has no tool for ${none.join(', ')})` };
  }
  const { toolCall, also, ...rest } = reply;
  void toolCall;
  void also;
  return { ...rest, content: reply.content ?? '', toolCall: made[0], ...(made.length > 1 ? { also: made.slice(1) } : {}) };
}

/** a mock model whose script may be asked by a real agent */
export function bridged(model) {
  const script = model.handler;
  // (the same object: a test changes its model later – "from now on it takes no pictures")
  return Object.assign(model, {
    // (an agent's system prompt and tools alone are 15 to 30 thousand tokens: the windows of the scripts' models are made for the small stand-in)
    ctx: globalThis.__bridge?.keepCtx ? model.ctx : Math.max(model.ctx ?? 0, 131_072),
    handler: (r) => {
      if (!realAgentRequest(r)) {
        const sys = textOf(r.messages?.[0]?.content);
        // the agents' own titles and summaries
        if (!r.tools?.length && /title|summar/i.test(sys) && !/^Answer the question clearly/.test(sys)) return script?.(r) ?? { content: 'A piece of work' };
        return script?.(r);
      }
      const fns = fnsOf(r.tools);
      const all = r.messages.map((m) => textOf(m.content)).join('\n');
      // (Qwen Code took the tools from an agent that did the same steps again and again, and says so: the script answers to
      // these words – with a step all the same, when it wants one)
      const over = fns.length ? undefined : /<system-reminder>Tool use has ended for this turn\.[^]*?<\/system-reminder>/.exec(textOf(r.messages.at(-1)?.content))?.[0];
      if (over) {
        const reply = script?.({ ...r, messages: [...asStandIn(r).messages, { role: 'user', content: over }] });
        return reply?.toolCall ? { ...reply, toolCall: { name: 'run_shell_command', args: { command: String(reply.toolCall.args?.command ?? ''), is_background: false } } } : reply;
      }
      // (no tools: the agent sums up its conversation – or Kurultay took them away, and the script answers)
      if (!fns.length && !/\[Kurultay\] You have looked things up|^You check the places in a project/m.test(withoutNotices(textOf(r.messages.at(-1)?.content)))) return { content: 'The work so far.' };
      if (/^\[SUGGESTION MODE/.test(textOf(r.messages.at(-1)?.content))) return { content: '' };
      const { messages, again } = asStandIn(r);
      if (again) {
        // the file is read first, then the same call
        const mine = r.messages.findLast((m) => m.role === 'assistant')?.tool_calls?.[0]?.function;
        const args = JSON.parse(again.arguments);
        const path = args.file_path ?? args.path ?? args.filePath;
        if (mine && new RegExp(`"limit":\\s*${OWN_LIMIT}\\b`).test(mine.arguments)) return { content: '', toolCall: { name: again.name, args } };
        const read = fns.find((f) => /^(read|read_file)$/i.test(f.name));
        const key = Object.keys(read.parameters?.properties ?? {}).find(isPath);
        return { content: '', toolCall: { name: read.name, args: { [key]: path, limit: OWN_LIMIT } } };
      }
      const begun = messages.at(-1)?.role === 'tool' && messages.at(-1).next ? messages.at(-1) : undefined;
      if (begun) {
        const args = JSON.parse(begun.file.arguments);
        return { content: '', toolCall: { name: begun.file.name, args: { ...args, offset: begun.next, limit: MORE_LIMIT } } };
      }
      // an agent that hears nothing any more, or is gone: its step has ended, and the program of it is stopped or ended here
      const was = messages.at(-1)?.role === 'tool' ? r.messages.findLast((m) => m.role === 'assistant')?.tool_calls?.at(-1)?.function.arguments ?? '' : '';
      const cwd = cwdOf(all);
      if (/kurultay-hangs/.test(was)) { signal(cwd, 'SIGSTOP'); return { content: '' }; }
      // (the search of a review, which has no commands: it hears nothing from here on)
      if (/"pattern":\s*"build in"/.test(was)) { deafen(cwd); return { content: '' }; }
      if (process.platform === 'linux' && cwd && deafAtModel(cwd)) signal(cwd, 'SIGSTOP');
      const reply = script?.({ ...r, messages: messages.map(({ next, file, ...m }) => (void next, void file, m)), tools: standInTools(fns) });
      if (reply?.after || reply?.hangMs || reply?.status >= 400) noAnswer(r);
      // (… when the script lets it go)
      if (reply?.toolCall?.name === 'crash' && reply.after) {
        void Promise.resolve(reply.after).then(() => globalThis.__bridge?.log?.push({ t: Date.now(), crash: signal(cwd, 'SIGKILL') }));
        return { content: '', after: reply.after };
      }
      if (reply?.toolCall?.name === 'crash') {
        globalThis.__bridge?.log?.push({ t: Date.now(), crash: signal(cwd, 'SIGKILL') });
        return { content: '' };
      }
      if (reply?.toolCall?.name === 'deaf' && fns.some((f) => /^(bash|run_shell_command|shell)$/i.test(f.name))) setTimeout(() => deafen(cwd), 1500).unref?.();
      globalThis.__bridge?.log?.push({ t: Date.now(), agent: agentOf(r), model: r.model, ...(globalThis.process?.env.REAL_AGENT_TAIL ? { raw: r.messages.slice(-4).map((m) => [m.role, textOf(m.content).slice(-500), ...(m.tool_calls ?? []).map((c) => `${c.id} ${c.function.name} ${c.function.arguments.slice(0, 200)}`)]) } : {}), user: String(messages.findLast((m) => m.role === 'user')?.content ?? '').slice(0, 300), last: messages.at(-1)?.role === 'tool' ? String(messages.at(-1).content).slice(0, 400) : undefined, reply: JSON.stringify(reply ?? null, (k, v) => (v instanceof Promise ? '…' : v)).slice(0, 300) });
      if (reply?.toolCall?.name === 'exit_plan_mode') {
        const next = planned(reply, r, fns, all);
        if (next) return next;
      }
      // (the tools of a server stand behind a search of Qwen Code's own in a session: looked for first, then called through its tool_call)
      const server = reply?.toolCall?.server ?? (reply?.toolCall?.name?.startsWith('kurultay_') ? 'kurultay' : undefined);
      const behind = server && ['tool_search', 'tool_call'].every((n) => fns.some((f) => f.name === n)) && !fns.some((f) => standInName(f.name) === reply.toolCall.name) ? `mcp__${server}__${reply.toolCall.name.slice(server.length + 1)}` : undefined;
      if (behind && all.replaceAll('\\', '').includes(`- "${behind}"`)) {
        const looked = r.messages.slice(r.messages.findLastIndex((m) => m.role === 'user' && withoutNotices(textOf(m.content))) + 1).some((m) => m.tool_calls?.some((c) => c.function.name === 'tool_search' && c.function.arguments.includes(behind)));
        const { toolCall, also: _also, ...rest } = reply;
        return { ...rest, content: reply.content ?? '', toolCall: looked ? { name: 'tool_call', args: { name: behind, arguments: toolCall.args } } : { name: 'tool_search', args: { query: `select:${behind}` } } };
      }
      const wants = [reply?.toolCall, ...(reply?.also ?? [])].filter((c) => c?.name?.startsWith('kurultay_') || c?.server).map((c) => c.name.slice((c.server ?? 'kurultay').length + 1));
      const late = wants.filter((n) => !fns.some((f) => f.name.endsWith(n)));
      if (late.length) {
        const looks = r.messages.filter((m) => m.role === 'assistant' && m.tool_calls?.some((c) => c.function.arguments.includes(LOOK))).length;
        const glob = fns.find((f) => /^glob$/i.test(f.name));
        globalThis.__bridge?.missing?.push({ late, looks, had: fns.map((f) => f.name) });
        if (glob && looks < 5) return { content: '', toolCall: { name: glob.name, args: { pattern: LOOK } }, delayMs: 300 };
      }
      return reply && forAgent(reply, r, all);
    },
  });
}
