/**
 * A tool call the model wrote as text – `[read{filePath: "a.py"}]`, `<tool_call>{"name": "read", …}</tool_call>`, a
 * ```json block, `read(filePath="a.py")` – where the call itself belongs. Nothing is run then, and an agent takes the
 * text for the model's last word: its turn ended as if the work were done. The gateway (gateway.ts) asks the model again.
 *
 * Only an answer that is nothing else counts, and only the name of a tool of the request: an answer that explains a call,
 * or shows one, is an answer. What is read here is never run.
 */

/** what models put before a call: a code fence, the tags of their own formats, a list's bracket, where the tools are */
const BEFORE = /^(?:\s+|```[\w-]*\s+|```(?=[[{<])|`|\[TOOL_CALLS\]|\[(?!TOOL_CALLS)|<\|?tool_calls?\|?>|<function_calls>|<\|python_tag\|>|<｜[^｜>]*｜>|call:|functions\.|default_api\.|print\()/i;
/** … and after it */
const AFTER = /^(?:\s+|```|`|[\]),;]|<\|?\/?tool_calls?\|?>|<\/function_calls>|\[\/TOOL_CALLS\]|<\|\w+\|>|<｜[^｜>]*｜>)/i;
const OPENERS = ['[tool_calls]', '<tool_call>', '<tool_calls>', '<|tool_call|>', '<|tool_calls|>', '<|tool_call>', '<function_calls>', '<|python_tag|>', 'call:', 'functions.', 'default_api.', 'print(', '<function=', '<invoke name="'];
const CLOSERS = ['</tool_call>', '</tool_calls>', '<tool_call|>', '</function_calls>', '[/tool_calls]'];
/** between a tool's name and its arguments */
const GAP = /^(?:\s|```\w*|\[ARGS\]|<｜[^｜>]*｜>)*/;
/** the keys of a call written as JSON; those that name the tool */
const NAME_KEYS = ['name', 'tool', 'tool_name', 'function', 'recipient_name', 'action'];
const KEYS = [...NAME_KEYS, 'arguments', 'args', 'parameters', 'params', 'input', 'tool_input', 'action_input', 'tool_calls', 'id', 'type'];
const JSON_NAME = new RegExp(`[{,\\s]["']?(?:${NAME_KEYS.join('|')})["']?\\s*:\\s*["'](?:functions\\.|default_api\\.)?([\\w.:-]*)(["']?)`);

/** where the bracket a text starts with is closed (the place after it); -1: it is still open */
function closedAt(s: string): number {
  let depth = 0;
  let quote = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '(' || c === '[' || c === '{') depth++;
    else if ((c === ')' || c === ']' || c === '}') && --depth === 0) return i + 1;
  }
  return -1;
}

/**
 * The tool a text calls, when it is nothing but calls of the given tools (one whose end is missing counts too); '': it may
 * still become one, as far as it goes; undefined: it is something else.
 */
export function calledInText(text: string, tools: readonly string[]): string | undefined {
  let s = text.replace(/<\|"\|>/g, '"');
  /** the start of one of those things before a call, not written to its end yet */
  const opens = (): boolean => /^`{1,3}[\w-]*$|^<｜[^｜>]*$/.test(s) || OPENERS.some((x) => x.startsWith(s.toLowerCase()));
  for (let m = BEFORE.exec(s); m && !opens(); m = BEFORE.exec(s)) s = s.slice(m[0].length);
  if (opens()) return '';
  const tool = (name: string): string | undefined => tools.find((t) => t.toLowerCase() === name.toLowerCase());
  /** a name that is not written to its end yet */
  const begins = (name: string): '' | undefined => (tools.some((t) => t.toLowerCase().startsWith(name.toLowerCase())) ? '' : undefined);
  /** the call has ended: nothing else may come but another one */
  const ends = (name: string, rest: string): string | undefined => {
    let r = rest;
    for (let m = AFTER.exec(r); m; m = AFTER.exec(r)) r = r.slice(m[0].length);
    if (!r || /^<[|｜][^>]*$/.test(r) || CLOSERS.some((x) => x.startsWith(r.toLowerCase()))) return name;
    return calledInText(r, tools) === undefined ? undefined : name;
  };

  if (s.startsWith('{')) {
    const key = /^\{\s*["']?(\w*)/.exec(s)!;
    if (key[0].length === s.length) return KEYS.some((k) => k.startsWith(key[1])) ? '' : undefined;
    if (!KEYS.includes(key[1])) return undefined;
    const named = JSON_NAME.exec(s);
    const end = closedAt(s);
    if (!named) return end < 0 && s.length < 400 ? '' : undefined;
    if (!named[2]) return begins(named[1]);
    const name = tool(named[1]);
    const next = /^\s*,\s*["']?(\w+)["']?\s*:/.exec(s.slice(named.index + named[0].length));
    // (a package.json has a name, too)
    if (!name || (next && !KEYS.includes(next[1]))) return undefined;
    return end < 0 ? name : ends(name, s.slice(end));
  }
  if (s.startsWith('<')) {
    const [all, form, word] = /^<(function=|invoke name="|)([\w.-]*)/.exec(s)!;
    if (all.length === s.length) return begins(word);
    const name = tool(word);
    if (!name) return undefined;
    const close = form ? `</${/^\w+/.exec(form)![0]}>` : `</${word}>`;
    const end = s.indexOf(close);
    return end < 0 ? name : ends(name, s.slice(end + close.length));
  }
  const word = /^[\w.-]*/.exec(s)![0];
  if (!word) return undefined;
  if (word.length === s.length) return begins(word);
  const name = tool(word);
  if (!name) return undefined;
  const rest = s.slice(word.length);
  const gap = GAP.exec(rest)![0];
  const args = rest.slice(gap.length);
  if (!args || '[ARGS]'.startsWith(args) || /^`{1,2}$/.test(args)) return '';
  // (`read (the file)` and `read(path)` are words about a tool: a call has names or values in it)
  if (args[0] !== '{' && (args[0] !== '(' || gap)) return undefined;
  const first = args.slice(1).trimStart();
  if (/^[\w-]*\s*$/.test(first)) return '';
  if (!/^(?:["'{[}]|[\w-]+\s*[:=])/.test(first)) return undefined;
  const end = closedAt(args);
  return end < 0 ? name : ends(name, args.slice(end));
}

/** a tool call a model wrote as text, as its whole answer: the model (its router key), the tool, and what it wrote */
export interface TextCall { model: string; tool: string; text: string }

/** why a turn that ended with one did not do its work */
export const textCallError = (c: TextCall): string => `the model wrote its tool call as text (${c.tool}, ${c.model.split('@')[0]}): nothing was run. Send the message again, or choose another model.`;

/** longer than this, an answer is not held back any more (a call is seen all the same when it ends) */
const HOLD_CHARS = 20_000;

/** Reads the answer to a request with tools as it comes, and says whether it is a tool call written as text. */
export class TextCallWatch {
  private readonly tools: string[];
  private readonly dec = new TextDecoder();
  /** what came and is not read yet: the line that is not whole, or an answer that does not stream */
  private rest = '';
  /** it has a call of the API, or a text that cannot become a call any more */
  private other: boolean;
  /** the answer's text so far (its thinking is none of it) */
  text = '';

  constructor(tools: unknown[] | undefined, private readonly stream: boolean) {
    this.tools = (tools ?? []).map((t) => (t as { function?: { name?: unknown } } | null)?.function?.name).filter((n): n is string => typeof n === 'string' && !!n);
    this.other = !this.tools.length;
  }

  /** takes the next piece of the answer; true: as far as it goes it may be such a call – the agent does not get it yet */
  feed(chunk: Uint8Array): boolean {
    if (this.other) return false;
    this.rest += this.dec.decode(chunk, { stream: true });
    if (!this.stream) return true;
    const had = this.text.length;
    const lines = this.rest.split('\n');
    this.rest = lines.pop()!;
    for (const l of lines) if (l.startsWith('data:')) this.read(l.slice(5));
    const held = !!this.text && this.text.length < HOLD_CHARS;
    if (held && this.text.length > had) this.other ||= calledInText(this.text, this.tools) === undefined;
    return held && !this.other;
  }

  /** the answer has ended: the tool it calls as text, if it is nothing else */
  end(): string | undefined {
    if (this.rest) this.read(this.rest.replace(/^data:/, ''));
    this.rest = '';
    return this.other ? undefined : calledInText(this.text, this.tools) || undefined;
  }

  private read(json: string): void {
    try {
      const c = (JSON.parse(json) as { choices?: Array<Record<'delta' | 'message', { content?: unknown; tool_calls?: unknown[] } | undefined>> }).choices?.[0];
      const said = c?.delta ?? c?.message;
      if (said?.tool_calls?.length) this.other = true;
      if (typeof said?.content === 'string') this.text += said.content;
    } catch { /* [DONE], or no JSON */ }
  }
}
