/**
 * Pictures in a request to a model. They travel as data URLs in the parts of a message (OpenAI's `image_url`); whether a
 * model sees them is measured (the model test shows it a picture with a number) or learned from a server that refuses
 * them. A model that does not see pictures gets a line in their place instead of them: a text-only server refuses the
 * whole request, and the work with it.
 */
import type { ChatMessage, LlmError } from './types.js';
import { estimateTokens } from '../util/text.js';

/**
 * About what a picture costs a model, in tokens. The models count it by its size in pixels (a screenshot is 400 to
 * 4000), never by the length of its base64 text, which would be fifty times as much.
 */
export const IMAGE_TOKENS = 2000;

/** what a model that does not see pictures reads in the place of one */
export const NO_EYES = '[A picture was given here, but you cannot see pictures. If you need it, say so to the person instead of guessing what is in it.]';
/** … of one that is left out for another reason (a server that takes only so many, or cannot read it) */
export const LEFT_OUT = '[A picture was here. It is not shown again: the model server did not take it.]';
/** … the `n`th of the `of` pictures of a message, where the line does not stand in its place */
export const leftOut = (n: number, of: number): string => (of === 1 ? LEFT_OUT : `[Picture ${n} of this message is not shown: the model server did not take it. Do not take another one for it.]`);

/** its server refused pictures before, and it is given the next one all the same (Router.tryPicturesAgain) */
export const triedAgain = (caps: { images?: boolean; blind?: Blindness }): boolean => caps.images === undefined && !!caps.blind;

/**
 * For work with a picture: the models that are known to see come first, then the ones nobody asked yet, then the others.
 * One that is tried again is among the others until its server takes a picture: no work goes to it for that.
 */
export const sight = (caps: { images?: boolean; blind?: Blindness }): number => (caps.images === true ? 0 : caps.images === undefined && !caps.blind ? 1 : 2);

/**
 * Why a model is taken for one that sees no pictures: its server refused one, or it was shown the test's picture and did
 * not read the number in it. `said`: the server's own words, or the model's answer.
 */
export interface Blindness { why: 'refused' | 'unread'; said: string }

/** what a server said of a request, without what stands around it (the status, the model, its JSON) */
export function serverWords(message: string): string {
  const text = message.replace(/^(?:HTTP \d+|stream error) \([^\n]*?\): /, '');
  // (a long answer is cut: no JSON any more)
  const said = /"(?:message|error|detail|msg)"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(text)?.[1];
  // (its escapes, \u4e0d too: one that was cut in the middle goes)
  const plain = said?.replace(/\\(?:u([0-9a-f]{4})|u[0-9a-f]{0,3}$|(.))/gi, (_all, code?: string, c?: string) => (code ? String.fromCharCode(parseInt(code, 16)) : !c ? '' : 'nrtbf'.includes(c) ? ' ' : c));
  // (some give the picture back, or a page)
  return (plain ?? text.replace(/<(style|script)\b[\s\S]*?(?:<\/\1>|$)|<\/?[a-z!][^>]*>/gi, ' ')).replace(/data:([\w/+.-]+);base64,[\w+/=]*…*/g, 'data:$1…').replace(/\s+/g, ' ').trim().slice(0, 300);
}

/** the same in words, after "it does not see pictures: " */
export function blindReason(b: Blindness | undefined): string {
  const said = b?.said ? `“${b.said}”` : '';
  if (!b) return '';
  return b.why === 'refused' ? `its server refused one${said ? `: ${said}` : ''}` : `it did not read the number in the test's picture${said ? ` – it answered ${said}` : ''}`;
}

/** why a picture was left out: its server refused it, in these words */
export const notTaken = (said: string, many = false): string => `its server did not take ${many ? 'them' : 'it'}${said ? `: “${said}”` : ''}`;

/**
 * What became of the pictures of a request (the event `llm.pictures`): the ones its model does not get, counted from the
 * newest (0), and why. Told when a request goes without some, and (`taken`) of each one once the server took it.
 */
export interface PicturesTold { left: number[]; of: number; why?: string; /** it sees none at all */ blind?: boolean; taken?: true; /** the one its server cannot read is still looked for: the others are given again */ looking?: true }

/**
 * The line that says in a work's log that a model did not get pictures of it (from the event `llm.pictures`), once for
 * each model and reason. The agent's small requests (a title, `fast`) say nothing.
 */
export function unseenText(e: { type: string; source?: string; data?: Record<string, unknown> }, said: Set<string>): string | undefined {
  const d = (e.data ?? {}) as Partial<PicturesTold> & { asked?: string };
  if (e.type !== 'llm.pictures' || !e.source || !d.left?.length || d.asked === 'fast' || d.looking) return undefined;
  const k = `${e.source} ${d.why ?? ''}`;
  if (said.has(k)) return undefined;
  said.add(k);
  const model = e.source.split('@')[0];
  const why = d.why ? ` (${d.why})` : '';
  return d.blind ? `${model} does not see pictures${why}: it is told that they are there, not what is on them` : `${model} did not get ${d.left.length === 1 ? 'one' : String(d.left.length)} of the pictures${why}`;
}

type Part = { type?: string; text?: string; [k: string]: unknown };
const isImage = (p: unknown): boolean => !!p && typeof p === 'object' && ((p as Part).type === 'image_url' || (p as Part).type === 'image');
const urlOf = (p: unknown): string => {
  const u = (p as { image_url?: unknown }).image_url;
  return typeof u === 'string' ? u : String((u as { url?: unknown } | undefined)?.url ?? '');
};

/** messages as they go over the wire: one with pictures has parts – its text, then the pictures */
export function wireMessages(messages: ChatMessage[]): unknown[] {
  return messages.map((m) => {
    if (!m.images) return m;
    const { images, ...rest } = m;
    if (!images.length) return rest;
    return { ...rest, content: [...(m.content ? [{ type: 'text', text: m.content }] : []), ...images.map((url) => ({ type: 'image_url', image_url: { url } }))] };
  });
}

/** the pictures in a request, oldest first: what each one is (its URL) */
export function imagesOf(messages: unknown[] | undefined): string[] {
  const out: string[] = [];
  for (const m of messages ?? []) {
    const c = (m as { content?: unknown } | null)?.content;
    if (Array.isArray(c)) for (const p of c) if (isImage(p)) out.push(urlOf(p));
  }
  return out;
}

/** the messages without the pictures `drop` names (its URL, its place among them, oldest first); `say` stands in their place */
export function withoutImages(messages: unknown[], drop: (url: string, i: number) => boolean = () => true, say = NO_EYES): unknown[] {
  let i = 0;
  return messages.map((m) => {
    const c = (m as { content?: unknown } | null)?.content;
    if (!Array.isArray(c) || !c.some(isImage)) return m;
    let gone = false;
    const parts = c.map((p) => {
      if (!isImage(p) || !drop(urlOf(p), i++)) return p;
      gone = true;
      return { type: 'text', text: say };
    }) as Part[];
    if (!gone) return m;
    // a server that takes no pictures often takes no parts either: only texts left are one text again
    return { ...(m as object), content: parts.every((p) => p.type === 'text') ? parts.map((p) => p.text ?? '').join('\n') : parts };
  });
}

/** the messages of an agent's request as they are sent, without their pictures */
export const messageText = (messages: unknown[] | undefined): string => JSON.stringify(imagesOf(messages).length ? (messages ?? []).map((m) => {
  const c = (m as { content?: unknown } | null)?.content;
  return Array.isArray(c) ? { ...(m as object), content: c.filter((p) => !isImage(p)) } : m;
}) : messages ?? []);

/** the tokens of the messages of an agent's request, a picture counted as what it costs and not as its base64 text */
export const messageTokens = (messages: unknown[] | undefined): number => estimateTokens(messageText(messages)) + imagesOf(messages).length * IMAGE_TOKENS;

/** the same for Kurultay's own requests */
export const chatTokens = (messages: ChatMessage[], toolCalls = false): number =>
  estimateTokens(messages.map((m) => (m.content ?? '') + (toolCalls && m.tool_calls ? JSON.stringify(m.tool_calls) : '')).join('\n')) + messages.reduce((n, m) => n + (m.images?.length ?? 0), 0) * IMAGE_TOKENS;

/**
 * Why a server refused a request with pictures: the model sees none ('blind'), it takes only so many ('most'), or fewer
 * than these ('many': it does not say how many), it could not take one of them ('broken'), or it does not say what it
 * did not like ('unknown': tried without them, it shows). Undefined: the refusal is about something else.
 */
export type ImageRefusal = { why: 'blind' } | { why: 'most'; most: number } | { why: 'many' } | { why: 'broken' } | { why: 'unknown' };

/** a server failed at a request, and it is not that it is busy: a picture it cannot read may do that to it, too (vLLM: a bare "Internal Server Error") */
export const serverFailed = (e: Pick<LlmError, 'kind' | 'status'>): boolean => e.kind === 'server' && (e.status === 500 || e.status === undefined);

export function imageRefusal(e: Pick<LlmError, 'kind' | 'message' | 'status'>): ImageRefusal | undefined {
  // the server's own words: before them stands which model it was, and many are called "vision"
  const [prefix = '', model = ''] = /^(?:HTTP \d+|stream error) \(([^\n]*?)(?:@[^\n@]*?)?\): /.exec(e.message) ?? [];
  const named = [model, model.split('/').pop()!].filter((m) => /image|vision|modal/i.test(m));
  const t = named.reduce((x, m) => x.replaceAll(m, ''), e.message.slice(prefix.length)).trim();
  // (Ollama, a model whose file for its eyes is not there: "this model is missing data required for image input")
  const none = /not support|missing [^\n]{1,40}required for|no (?:endpoints?|models?|providers?)\b[^\n]{0,40}support|does ?n[o']t support|unsupported|only supported by|text[- ]only|only (?:supports? )?text|not a multi-?modal|multi-?modal[^.\n]{0,30}(?:disabled|not enabled)|unknown variant/i.test(t) && /image|multi-?modal|vision|modalit/i.test(t)
    // (mlx_lm.server, with 404)
    || /only ['"`]?text['"`]? content/i.test(t);
  // (llama.cpp answers "image input is not supported" with 500; some say it in a stream that began well)
  const asked = e.kind === 'bad_request';
  if (!asked && !serverFailed(e) && !(e.kind === 'not_found' && none)) return undefined;
  const most = /at most (\d+) (?:image|picture)/i.exec(t) ?? /(?:image|picture) count \d+ exceeds limit (\d+)/i.exec(t) ?? /exceeds? max(?:imum)? input (?:image|picture) number (\d+)/i.exec(t) ?? /up to (\d+) (?:image|picture)/i.exec(t) ?? /(?:maximum|max|limit)\D{0,30}?(\d+) (?:image|picture)/i.exec(t)
    ?? /(?:many|number of) (?:image|picture)s[^\n]{0,40}?\d+\)? ?(?:>|exceeds?|is (?:more|greater|larger) than|is over)\D{0,40}(\d+)/i.exec(t);
  if (most) return Number(most[1]) > 0 ? { why: 'most', most: Number(most[1]) } : { why: 'blind' };
  if (/too many (?:image|picture)s/i.test(t)) {
    const n = /(?:max(?:imum)?|limit|allowed|only|at most|up to)\D{0,20}(\d+)/i.exec(t)?.[1];
    return n ? { why: 'most', most: Number(n) } : { why: 'many' };
  }
  // (they are too large together, or one is by itself)
  if (e.status === 413 || /(?:request|body|payload|entity|message|file)(?: payload)?(?: size)?[^\n]{0,20} (?:too (?:large|big)|exceeds (?:the )?limit)|(?:image|picture)s exceed the/i.test(t)) return { why: 'many' };
  // one of them: its format, its size, what is in it
  if (/(?:unsupported|invalid|unknown) (?:image|picture)(?:[ _](?:format|type|mime|media|size|file|data)| url)|unsupported image[.:]|following formats|(?:image|picture)[ _](?:format|type|mime|size|dimension)s?\b[^\n]{0,40}not (?:supported|allowed|valid)|(?:image|picture)[^.\n]{0,40}(?:too (?:large|big|small|wide|tall|long)|exceeds)/i.test(t)) return { why: 'broken' };
  // … a type that not every server knows, by its name (one that takes no PNG or JPEG takes nothing it is given here)
  if (/(?<!data:)\bimage\/(?:gif|webp|avif|bmp|tiff?|hei[cf]|svg|x-|vnd)|\b(?:gif|webp|avif|bmp|tiff?|hei[cf]|svg|ico) (?:image|picture)/i.test(t)) return { why: 'broken' };
  if (none) return { why: 'blind' };
  if (/(?:cannot|could not|can't|failed to|unable to|invalid|corrupt|truncated|broken)[^.\n]{0,40}(?:image|picture)|(?:image|picture)[^.\n]{0,40}(?:invalid|corrupt|truncated|could not be|cannot be (?:read|opened|decoded|identified)|failed to)/i.test(t)) return { why: 'broken' };
  // servers that know texts only: "content must be a string", "Input should be a valid string"
  if (/content[^\n]{0,80}(?:must be|should be|expected)[^\n]{0,20}(?:a )?(?:valid )?string|(?:valid |a )string[^\n]{0,60}content/i.test(t)) return { why: 'blind' };
  return asked ? { why: 'unknown' } : undefined;
}
