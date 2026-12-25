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

/** for work with a picture: the models that are known to see come first, then the ones nobody asked yet, then the others */
export const sight = (caps: { images?: boolean }): number => (caps.images === true ? 0 : caps.images === undefined ? 1 : 2);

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

/** the tokens of the messages of an agent's request, a picture counted as what it costs and not as its base64 text */
export function messageTokens(messages: unknown[] | undefined): number {
  const images = imagesOf(messages).length;
  const text = JSON.stringify(images ? (messages ?? []).map((m) => {
    const c = (m as { content?: unknown } | null)?.content;
    return Array.isArray(c) ? { ...(m as object), content: c.filter((p) => !isImage(p)) } : m;
  }) : messages ?? []);
  return estimateTokens(text) + images * IMAGE_TOKENS;
}

/** the same for Kurultay's own requests */
export const chatTokens = (messages: ChatMessage[], toolCalls = false): number =>
  estimateTokens(messages.map((m) => (m.content ?? '') + (toolCalls && m.tool_calls ? JSON.stringify(m.tool_calls) : '')).join('\n')) + messages.reduce((n, m) => n + (m.images?.length ?? 0), 0) * IMAGE_TOKENS;

/**
 * Why a server refused a request with pictures: the model sees none ('blind'), it takes only so many ('most'), it could
 * not take one of them ('broken'), or it does not say what it did not like ('unknown': tried without them, it shows).
 * Undefined: the refusal is about something else.
 */
export type ImageRefusal = { why: 'blind' } | { why: 'most'; most: number } | { why: 'broken' } | { why: 'unknown' };

export function imageRefusal(e: Pick<LlmError, 'kind' | 'message' | 'status'>): ImageRefusal | undefined {
  // the server's own words: before them stands which model it was, and many are called "vision"
  const [prefix = '', model = ''] = /^HTTP \d+ \(([^\n]*?)(?:@[^\n@]*?)?\): /.exec(e.message) ?? [];
  const named = [model, model.split('/').pop()!].filter((m) => /image|vision|modal/i.test(m));
  const t = named.reduce((x, m) => x.replaceAll(m, ''), e.message.slice(prefix.length)).trim();
  const none = /not support|no (?:endpoints?|models?|providers?)\b[^\n]{0,40}support|does ?n[o']t support|unsupported|only supported by|text[- ]only|only (?:supports? )?text|not a multi-?modal|multi-?modal[^.\n]{0,30}(?:disabled|not enabled)|unknown variant/i.test(t) && /image|multi-?modal|vision|modalit/i.test(t);
  // (llama.cpp answers "image input is not supported" with 500)
  const asked = e.kind === 'bad_request';
  if (!asked && !(e.kind === 'server' && e.status === 500) && !(e.kind === 'not_found' && none)) return undefined;
  const most = /at most (\d+) (?:image|picture)/i.exec(t) ?? /up to (\d+) (?:image|picture)/i.exec(t) ?? /(?:maximum|max|limit)\D{0,30}?(\d+) (?:image|picture)/i.exec(t)
    ?? /(?:many|number of) (?:image|picture)s[^\n]{0,40}?\d+\)? ?(?:>|exceeds?|is (?:more|greater|larger) than|is over)\D{0,40}(\d+)/i.exec(t);
  if (most) return Number(most[1]) > 0 ? { why: 'most', most: Number(most[1]) } : { why: 'blind' };
  if (/too many (?:image|picture)s/i.test(t)) return { why: 'most', most: 1 };
  // one of them: its format, its size, what is in it
  if (/(?:unsupported|invalid|unknown) (?:image|picture)(?:[ _](?:format|type|mime|media|size|file|data))|unsupported image[.:]|following formats|(?:image|picture)[ _](?:format|type|mime|size|dimension)s?\b[^\n]{0,40}not (?:supported|allowed|valid)|(?:image|picture)[^.\n]{0,40}(?:too (?:large|big|small|wide|tall|long)|exceeds)/i.test(t)) return { why: 'broken' };
  if (none) return { why: 'blind' };
  if (/(?:cannot|could not|can't|failed to|unable to|invalid|corrupt|truncated|broken)[^.\n]{0,40}(?:image|picture)|(?:image|picture)[^.\n]{0,40}(?:invalid|corrupt|truncated|could not be|cannot be (?:read|opened|decoded|identified)|failed to)/i.test(t)) return { why: 'broken' };
  // servers that know texts only: "content must be a string", "Input should be a valid string"
  if (/content[^\n]{0,80}(?:must be|should be|expected)[^\n]{0,20}(?:a )?(?:valid )?string|(?:valid |a )string[^\n]{0,60}content/i.test(t)) return { why: 'blind' };
  return asked ? { why: 'unknown' } : undefined;
}
