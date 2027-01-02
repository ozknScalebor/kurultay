/**
 * A tool call the model wrote as text – `[read{filePath: "a.py"}]`, `<tool_call>{"name": "read", …}</tool_call>`, a
 * ```json block, `read(filePath="a.py")` – where the call itself belongs. Nothing is run then, and an agent takes the
 * text for the model's last word: its turn ended as if the work were done. The gateway (gateway.ts) asks the model again.
 *
 * Only an answer that is nothing else counts, and only one that has what the tool needs, named as the request itself
 * names it – a name more does not matter then (OpenCode's bash takes no `description`, and models write one). In the
 * tags of a call it is one whatever its values are named. A line of code (`glob("*.php")`), a piece of XML or a JSON
 * object that shares a name with a tool is an answer. What is read here is never run.
 */

/** a tool of a request: the names its values can have, and those it needs */
export interface ToolNames { name: string; takes: string[]; needs: string[] }

/** the names other agents – and OpenCode before 2.0 – have for a tool and its values: models write those, too */
const OTHER_NAMES: Record<string, string[]> = { bash: ['shell'], shell: ['Bash'], task: ['subagent', 'Agent'], subagent: ['Agent'], apply_patch: ['patch'], read_file: ['Read'], write_file: ['Write'] };
const OTHER_VALUES: Record<string, string[]> = { filePath: ['path', 'file_path'], file_path: ['path'], path: ['file_path'], subagent_type: ['agent'], oldString: ['old_string'], newString: ['new_string'] };

/** what models put before a call: a code fence, the tags of their own formats, a list's bracket, where the tools are */
const BEFORE = /^(?:\s+|```(?:json|tool_code|tool_calls?)?(?:\s+|(?=[[{<]))|`|\[TOOL_CALLS\]|\[(?!TOOL_CALLS)|<\|?tool_calls?\|?>|<function_calls>|<\|python_tag\|>|<｜[^｜>]*｜>|call:|functions\.|default_api\.|print\()/i;
/** … and after it */
const AFTER = /^(?:\s+|```|`|[\]),;]|<\|?\/?tool_calls?\|?>|<\/function_calls>|\[\/TOOL_CALLS\]|<\|\w+\|>|<｜[^｜>]*｜>)/i;
/** what stands only before a call, whatever comes in it */
const TAG = /^(?:\s|`{3}\w*)*(?:<\|?tool_calls?\|?>|<function_calls>|<function=|<invoke name="|\[TOOL_CALLS\]|<\|python_tag\|>|<｜)/i;
const OPENERS = ['[tool_calls]', '<tool_call>', '<tool_calls>', '<|tool_call|>', '<|tool_calls|>', '<|tool_call>', '<function_calls>', '<|python_tag|>', 'call:', 'functions.', 'default_api.', 'print(', '<function=', '<invoke name="'];
const CLOSERS = ['</tool_call>', '</tool_calls>', '<tool_call|>', '</function_calls>', '[/tool_calls]'];
/** between a tool's name and its arguments */
const GAP = /^(?:\s|```\w*|\[ARGS\]|<｜[^｜>]*｜>)*/;
/** the keys of a call written as JSON; those that name the tool */
const NAME_KEYS = ['name', 'tool', 'tool_name', 'function', 'recipient_name', 'action'];
const ARGS_KEYS = ['arguments', 'args', 'parameters', 'params', 'input', 'tool_input', 'action_input'];
const KEYS = [...NAME_KEYS, ...ARGS_KEYS, 'tool_calls', 'id', 'type'];
const JSON_NAME = new RegExp(`[{,\\s]["']?(?:${NAME_KEYS.join('|')})["']?\\s*:\\s*["'](?:functions\\.|default_api\\.)?([\\w.:-]*)(["']?)`);

/** an element in an element written as XML, with its name: `<filePath>…</filePath>`, `<parameter=filePath>…`, `<parameter name="filePath">…` */
const CHILD = /\s*<(?:(parameter)(?:=| name="))?([\w:-]+)"?(?:\s[^>]*)?\/?>.*?(?:<\/(?:\1|\2)>|$)/gsy;

/** the name of a value: `filePath: …`, `"filePath": …`, `filePath=…` */
const VALUE_NAME = /\s*(["']?)([\w-]+)\1\s*[:=]/y;

/**
 * The bracket a text starts with: the names of its values, and the place after it (-1: it is still open). Undefined: it
 * begins with a value that has no name, or with none.
 */
function inBracket(s: string): { names: string[]; end: number } | undefined {
  const names: string[] = [];
  let depth = 0;
  let quote = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '(' || c === '[' || c === '{') depth++;
    else if ((c === ')' || c === ']' || c === '}') && --depth === 0) return { names, end: i + 1 };
    if (depth !== 1 || !'([{,'.includes(c)) continue;
    VALUE_NAME.lastIndex = i + 1;
    const m = VALUE_NAME.exec(s);
    if (m) {
      names.push(m[2]);
      i += m[0].length;
    } else if (!names.length && !/^\s*["']?[\w-]*["']?\s*$/.test(s.slice(i + 1))) return undefined;
  }
  return { names, end: -1 };
}

/**
 * The tool a text calls, when it is nothing but calls of the given tools (one whose end is missing counts too); '': it may
 * still become one, as far as it goes; undefined: it is something else.
 */
export function calledInText(text: string, tools: readonly ToolNames[], tagged = TAG.test(text)): string | undefined {
  let s = text.replace(/<\|"\|>/g, '"');
  /** the start of one of those things before a call, not written to its end yet (they are short: a model may repeat a fence without end) */
  const opens = (): boolean => /^`{1,3}[\w-]*$|^<｜[^｜>]*$/.test(s) || (s.length < 20 && OPENERS.some((x) => x.startsWith(s.toLowerCase())));
  for (let m = BEFORE.exec(s); m && !opens(); m = BEFORE.exec(s)) s = s.slice(m[0].length);
  if (opens()) return '';
  const others = Object.keys(OTHER_NAMES).filter((o) => tools.some((t) => OTHER_NAMES[o]!.includes(t.name)) && !tools.some((t) => t.name.toLowerCase() === o));
  const tool = (name: string): ToolNames | undefined => {
    const n = name.toLowerCase();
    return tools.find((t) => (others.includes(n) ? OTHER_NAMES[n]!.includes(t.name) : t.name.toLowerCase() === n));
  };
  /** a name that is not written to its end yet */
  const begins = (name: string): '' | undefined => ([...tools.map((t) => t.name.toLowerCase()), ...others].some((n) => n.startsWith(name.toLowerCase())) ? '' : undefined);
  /** the values of a call, as far as they are written (`whole`: there come no more; `only`: with a name more it is none) */
  const takes = (t: ToolNames, written: string[], whole: boolean, only = !t.needs.length): string | undefined => {
    const names = written.map((n) => (t.takes.includes(n) ? n : OTHER_VALUES[n]?.find((x) => t.takes.includes(x)) ?? n));
    const has = names.length > 0 && t.needs.every((n) => names.includes(n));
    if (tagged || (has && !only)) return t.name;
    // (what a command does is written beside it, whether the tool takes that or not)
    return !names.every((n) => t.takes.includes(n) || (n === 'description' && t.needs.includes('command'))) ? undefined : has ? t.name : whole ? undefined : '';
  };
  /** the call has ended: nothing else may come but another one */
  const ends = (name: string, rest: string): string | undefined => {
    let r = rest;
    for (let m = AFTER.exec(r); m; m = AFTER.exec(r)) r = r.slice(m[0].length);
    if (!r || /^<[|｜][^>]*$/.test(r) || CLOSERS.some((x) => x.startsWith(r.toLowerCase()))) return name;
    return calledInText(r, tools, tagged) === undefined ? undefined : name;
  };

  if (s.startsWith('{')) {
    const key = /^\{\s*["']?(\w*)/.exec(s)!;
    if (key[0].length === s.length) return KEYS.some((k) => k.startsWith(key[1])) ? '' : undefined;
    if (!KEYS.includes(key[1])) return undefined;
    const all = inBracket(s);
    // (a package.json has a name, too)
    if (!all?.names.every((k) => KEYS.includes(k))) return undefined;
    const named = JSON_NAME.exec(s);
    if (!named) return all.end < 0 && s.length < 400 ? '' : undefined;
    const rest = s.slice(named.index + named[0].length);
    // (one that goes on with another sign – "Özkan", "@scope/x", "write tests" – is no tool's)
    if (!named[2]) return rest ? undefined : begins(named[1]);
    const t = tool(named[1]);
    const next = /^\s*(?:,\s*["']?(\w*)["']?\s*(?::\s*(["']?)\s*)?)?/.exec(rest)!;
    if (!t) return undefined;
    if (next[0].length === rest.length) return ARGS_KEYS.some((k) => k.startsWith(next[1] ?? '')) ? '' : undefined;
    const args = rest.slice(next[0].length);
    if (!ARGS_KEYS.includes(next[1]) || args[0] !== '{') return undefined;
    // (some write them as a text: "{\"filePath\": …}")
    const values = inBracket(next[2] ? args.replace(/\\(.?)/g, (_m, c: string) => ('nrt'.includes(c) ? ' ' : c)) : args);
    const name = values && takes(t, values.names, values.end >= 0);
    return name && all.end >= 0 ? ends(name, s.slice(all.end)) : name;
  }
  if (s.startsWith('<')) {
    const [all, form, word] = /^<(function=|invoke name="|)([\w.-]*)/.exec(s)!;
    if (all.length === s.length) return begins(word);
    const t = tool(word);
    if (!t) return undefined;
    // (attributes – `<Task version="1.4">` – are none of a call)
    const body = /^"?(?:>\s*(.*))?$/s.exec(s.slice(all.length));
    if (!body) return undefined;
    const inner = body[1] ?? '';
    if (/^(?:<[\w= "-]*)?$/.test(inner)) return '';
    const close = form ? `</${/^\w+/.exec(form)![0]}>` : `</${word}>`;
    const end = inner.indexOf(close);
    const names = inner[0] === '{' ? inBracket(inner)?.names : inner[0] === '<' ? [...inner.matchAll(CHILD)].map((m) => m[2]) : undefined;
    // (without the tag of a call it may as well be the XML that was asked for)
    const name = names && takes(t, names, end >= 0, true);
    return name && end >= 0 ? ends(name, inner.slice(end + close.length)) : name;
  }
  const word = /^[\w.-]*/.exec(s)![0];
  if (!word) return undefined;
  if (word.length === s.length) return begins(word);
  const t = tool(word);
  if (!t) return undefined;
  const rest = s.slice(word.length);
  const gap = GAP.exec(rest)![0];
  const args = rest.slice(gap.length);
  if (!args || '[ARGS]'.startsWith(args) || /^`{1,2}$/.test(args)) return '';
  // (`read (the file)` is words about a tool)
  if (args[0] !== '{' && (args[0] !== '(' || gap)) return undefined;
  const call = args.replace(/^\(\s*(?=\{)/, '');
  const values = inBracket(call);
  const name = values && takes(t, values.names, values.end >= 0);
  return name && values.end >= 0 ? ends(name, call.slice(values.end)) : name;
}

/** a tool call a model wrote as text, as its whole answer: the model (its router key), the tool, and what it wrote */
export interface TextCall { model: string; tool: string; text: string }

/** what is said of a turn that ended with one: it did not do its work – or the person asked to see just that */
export const textCallError = (c: TextCall): string => `the model's last answer is a tool call written as text (${c.tool}, ${c.model.split('@')[0]}): nothing of it was run. If you did not ask for just that, send the message again, or choose another model.`;

/** longer than this, an answer is not held back any more (a call is seen all the same when it ends) */
const HOLD_CHARS = 20_000;

/** Reads the answer to a request with tools as it comes, and says whether it is a tool call written as text. */
export class TextCallWatch {
  private readonly tools: ToolNames[];
  private readonly dec = new TextDecoder();
  /** what came and is not read yet: the line that is not whole, or an answer that does not stream */
  private rest = '';
  /** it has a call of the API, or a text that cannot become a call any more */
  private other: boolean;
  /** the answer's text so far (its thinking is none of it) */
  text = '';

  constructor(tools: unknown[] | undefined, private readonly stream: boolean) {
    type Given = { function?: { name?: unknown; parameters?: { properties?: Record<string, unknown>; required?: unknown } } } | null;
    this.tools = (tools as Given[] ?? []).flatMap((t) => {
      const { name, parameters: p } = t?.function ?? {};
      return typeof name === 'string' && name ? [{ name, takes: Object.keys(p?.properties ?? {}), needs: Array.isArray(p?.required) ? p.required as string[] : [] }] : [];
    });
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
