/** Text helpers: token estimation, JSON extraction from LLM output, truncation. */

/** Rough token estimate (works for code and Latin text without a tokenizer). */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 3.6);
}

/** the tokens one sign costs, on the high side: `next` is the sign after it */
function signTokens(c: number, next: number): number {
  const digit = (x: number): boolean => x >= 48 && x <= 57;
  // a tokenizer may take each digit alone (Qwen's does), and the space before a number too
  if (digit(c)) return 1;
  if (c === 32) return digit(next) ? 1 : 0.25;
  // plain letters go together, a word is one or a few
  if ((c >= 97 && c <= 122) || (c >= 65 && c <= 90)) return 0.3;
  // an emoji is two of these, and two to three tokens
  if (c >= 0xd800 && c <= 0xdfff) return 1.5;
  return 1;
}

/**
 * The tokens of a text on the high side, for what has to fit into a window: estimateTokens is made for prose and code,
 * and a table of numbers has three times as many. `end`: how much of the text (its length) `max` tokens hold.
 */
export function tokensAtMost(text: string, max = Infinity): { tokens: number; end: number } {
  let sum = 0;
  for (let i = 0; i < text.length; i++) {
    const cost = signTokens(text.charCodeAt(i), text.charCodeAt(i + 1));
    if (sum + cost > max) return { tokens: Math.ceil(sum), end: i };
    sum += cost;
  }
  return { tokens: Math.ceil(sum), end: text.length };
}

const HIGH = /[\uD800-\uDBFF]/;

/** The first characters of a text; the cut never splits a surrogate pair (an emoji) in halves. */
export const cutAt = (text: string, max: number): string => text.slice(0, text.length > max && HIGH.test(text[max - 1] ?? '') ? max - 1 : max);

/** The middle of a long text cut out; a cut never splits a surrogate pair (an emoji) in halves. */
export function truncateMiddle(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  let head = Math.floor(maxChars * 0.6);
  if (head > 0 && HIGH.test(text[head - 1])) head--;
  const tail = Math.max(maxChars - head - 40, 0);
  let from = text.length - tail;
  if (tail && HIGH.test(text[from - 1])) from++;
  return `${text.slice(0, head)}\n…[${from - head} characters cut]…\n${text.slice(from)}`;
}

export function truncateTokens(text: string, maxTokens: number): string {
  return truncateMiddle(text, Math.floor(maxTokens * 3.6));
}

/** what Kurultay sends its model servers to be let in: known as it is, wherever it turns up */
const SENT = new Set<string>();
/** The keys and header values of a model server: withoutSecrets takes them out from now on (a short word like "ollama" is no secret, and a name of something else). */
export function keepSecret(...values: Array<string | undefined>): void {
  for (const v of values.flatMap((x) => x?.split(/\s+/) ?? [])) if (v.length >= 16 || (v.length >= 8 && /\d/.test(v))) SENT.add(v);
}

/** What a program or a server said, as it may be shown: without the passwords in its addresses, and without keys and tokens. */
export function withoutSecrets(text: string): string {
  for (const v of SENT) text = text.replaceAll(v, '***');
  return text
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/"'<>]+@/gi, '$1***@')
    .replace(/\b(bearer|basic)\s+[\w.~+/=-]{8,}/gi, '$1 ***')
    // (JSON in a string has its quotes as \")
    .replace(/((?:api[-_ ]?key|token|secret|password|passwd)(?: provided| passed)?\\*["']?\s*[:=]\s*\\*["']?|[?&]key=)[^\s"'\\&,;)*]{6,}/gi, '$1***')
    // with any scheme before it, or none; a word is no key ("authorization: header missing")
    .replace(/(authorization\\*["']?\s*[:=]\s*\\*["']?(?:[a-z-]+\s+)?)(?=[^\s"'\\,;)]*\d|[^\s"'\\,;)]{16})[^\s"'\\,;)*]{6,}/gi, '$1***')
    // keys that are known by how they begin: of model servers, of GitLab and GitHub, and Kurultay's own of a run
    .replace(/\b(?:sk|pk|hf|glpat|gh[a-z]|kurultay-[a-z]+)[-_][\w-]{12,}/g, '***');
}

/** Strip <think>…</think> reasoning blocks some local models emit. */
export function stripThinking(text: string): { content: string; thinking: string } {
  let thinking = '';
  let content = text.replace(/<think(?:ing)?>([\s\S]*?)<\/think(?:ing)?>/gi, (_m, t: string) => {
    thinking += t;
    return '';
  });
  // an unterminated think block (a stream cut early): the rest is thinking, not the answer
  const open = /<think(?:ing)?>/i.exec(content);
  if (open) {
    thinking += content.slice(open.index + open[0].length);
    content = content.slice(0, open.index);
  }
  return { content: content.trim(), thinking: thinking.trim() };
}

/** A model's short answer without its thinking – also where only its end is marked (the model's template began it). */
export const unthought = (answer: string): string => answer.replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '').replace(/^[\s\S]*<\/think(?:ing)?>[ \t]*(\r?\n|$)/i, '');

function findBalanced(text: string, start: number): number {
  const open = text[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === open) depth++;
    else if (c === close) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function lenientParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    // common LLM mistakes: trailing commas, smart quotes, comments – repaired outside the strings only
    return JSON.parse(raw.replace(/[“”]/g, '"').replace(/"(?:[^"\\]|\\.)*"|\/\/[^\n]*|,(\s*[}\]])/g, (m, close?: string) => (m.startsWith('"') ? m : close ?? '')));
  }
}

/**
 * Extract the first JSON value from free-form LLM output.
 * Prefers fenced ```json blocks, then the first balanced object/array.
 */
export function extractJson<T = unknown>(text: string): T {
  const { content } = stripThinking(text);
  const src = content || text;
  const fences = [...src.matchAll(/```(?:json|JSON)?\s*\n([\s\S]*?)```/g)];
  for (const f of fences) {
    try {
      return lenientParse(f[1].trim()) as T;
    } catch {
      /* try next */
    }
  }
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '{' || c === '[') {
      const end = findBalanced(src, i);
      if (end > i) {
        try {
          return lenientParse(src.slice(i, end + 1)) as T;
        } catch {
          /* keep scanning */
        }
      }
    }
  }
  throw new Error('no valid JSON in the LLM output');
}

export function tryExtractJson<T = unknown>(text: string): T | undefined {
  try {
    return extractJson<T>(text);
  } catch {
    return undefined;
  }
}

export function slug(s: string): string {
  return s
    .replace(/İ/g, 'i')
    .replace(/ı/g, 'i')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'x';
}

export function indent(text: string, pad = '  '): string {
  return text
    .split('\n')
    .map((l) => (l ? pad + l : l))
    .join('\n');
}

/** "1 file", "3 files", "2 dependencies" – counts in user-facing text. */
export function plural(n: number, noun: string): string {
  if (n === 1) return `${n} ${noun}`;
  return `${n} ${/[^aeiou]y$/.test(noun) ? noun.slice(0, -1) + 'ies' : /(?:s|x|z|ch|sh)$/.test(noun) ? noun + 'es' : noun + 's'}`;
}

/** Words of a text for matching: identifiers split into their parts (sensorReadRaw → sensor read raw). */
export function tokenize(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/[A-Za-z_][A-Za-z0-9_]*|\d+/g)) {
    const w = m[0];
    const lower = w.toLowerCase();
    if (lower.length > 1) out.push(lower);
    // split identifiers: sensorReadRaw → sensor read raw ; SENSOR_READ → sensor read
    const parts = w
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
      .split(/[_\s]+/)
      .map((p) => p.toLowerCase())
      .filter((p) => p.length > 1);
    if (parts.length > 1) out.push(...parts);
  }
  return out;
}

/** Convert a simple glob (*, **, ?) to a RegExp over posix paths. */
export function globToRegExp(glob: string): RegExp {
  let g = glob.trim();
  if (!g) return /^$/;
  const anchored = g.startsWith('/');
  if (anchored) g = g.slice(1);
  const dirOnly = g.endsWith('/');
  if (dirOnly) g = g.slice(0, -1);
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') {
        re += '.*';
        i++;
        if (g[i + 1] === '/') i++;
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  const prefix = anchored || g.includes('/') ? '^' : '(^|.*/)';
  return new RegExp(`${prefix}${re}(/.*)?$`);
}
