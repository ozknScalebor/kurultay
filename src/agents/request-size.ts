/**
 * How long a request is for a model's server, before it has counted it. An estimate by letters is right for prose and
 * code; numbers, Chinese and Turkish take up to three times as many tokens, and a request holds some of each. So its
 * letters are weighed by what they are, and what the server counted of the one before says how much a weight is for it.
 */
import { IMAGE_TOKENS, imagesOf, messageText } from '../llm/images.js';
import { estimateTokens, tokensAtMost } from '../util/text.js';

/** `tokens`: by its length, as everywhere, with its pictures; `weight`: its text by what the letters are (0: not weighed), of which `front` stands in every request: what the agent is told, and its tools */
export interface Size { tokens: number; weight: number; front: number; pictures: number }

/** a request a server counted: the tokens one weight of its conversation took (`per`), of what stands in front (`told`), and a picture */
export interface Count extends Size { model: string; real: number; per?: number; told?: number; picture?: number }

/** what it may take less or more than it was estimated, or the server counts something else (some leave out what they had read before) */
const [LEAST_COUNTED, MOST_COUNTED] = [0.6, 4];
/** … nor more for one of its weight (older servers take two for a Chinese letter) */
const MOST_WEIGHED = 2.5;
/** the tokens of one weight where nobody counted yet, and of text that is new: most of it is words, and code */
const USUAL = 0.8;
const NEW = 0.75;
/** … and of what was taken away: no more than any text has */
const GONE = 0.65;

const weightOf = (text: string): number => tokensAtMost(text).tokens;
export function sizeOf(messages: unknown[] = [], tools = ''): Size {
  const text = messageText(messages);
  const pictures = imagesOf(messages).length;
  const begins = messages.findIndex((m) => (m as { role?: unknown } | null)?.role !== 'system');
  const front = weightOf(tools) + (begins > 0 ? weightOf(JSON.stringify(messages.slice(0, begins))) : 0);
  return { tokens: estimateTokens(text) + pictures * IMAGE_TOKENS + estimateTokens(tools), weight: weightOf(text) + weightOf(tools), front, pictures };
}

/** what a server counted of it; `before`: of the one before it. None: that is no count one can go by */
export function countOf(size: Size, model: string, real: number, before?: Count): Count | undefined {
  // (a picture is next to nothing for some)
  const least = (size.tokens - size.pictures * IMAGE_TOKENS) * LEAST_COUNTED;
  if (!size.weight || !(real >= least && real <= Math.max(size.tokens * MOST_COUNTED, size.weight * MOST_WEIGHED))) return undefined;
  const said = size.weight - size.front;
  // (the first request has little besides: it tells what the front takes)
  const told = !size.pictures && said < size.front * 0.3 ? real / size.weight : before?.told;
  const front = size.front * (told ?? USUAL);
  const per = size.pictures ? before?.per : said > size.front * 0.5 ? Math.max(0.3, (real - front) / said) : real / size.weight;
  return { ...size, model, real, per, told, picture: size.pictures ? Math.max(0, real - front - (per ?? USUAL) * said) / size.pictures : before?.picture };
}

/**
 * How long a request was for a server that refused it, by its words, and how long it may be together with its answer
 * (vLLM, SGLang, TGI, llama.cpp). None: it does not say, or only that it is longer than something ("at least").
 */
export function refusedAt(words: string): { has: number; most?: number } | undefined {
  const of = (...forms: RegExp[]): number | undefined => forms.map((f) => f.exec(words)).find((m) => m)?.slice(1).reduce((n, x) => n + Number(x ?? 0), 0);
  const has = of(/\((\d+) in the messages(?:, (\d+) in the functions)?/, /\b(?:has|contains|passed) (\d+) input tokens/, /(\d+) tokens from the input/, /(\d+) `inputs` tokens/, /input length \((\d+)/i, /"n_prompt_tokens": ?(\d+)/, /request \((\d+) tokens\)/);
  const most = of(/context length (?:is|of) (?:only )?(\d+)/, /context length \((\d+)/, /must be <= (\d+)/, /"n_ctx": ?(\d+)/, /context size \((\d+)/);
  return has ? { has, ...(most ? { most } : {}) } : undefined;
}

/** The tokens a request takes at most, where the one before it in this conversation was counted as `last`, for a model of such a window */
export function atMost(size: Size, last: Count | undefined, model: string, window: number): number {
  if (!last) return Math.max(size.tokens * 1.1, size.weight * USUAL + size.pictures * IMAGE_TOKENS);
  const per = last.per ?? USUAL;
  const picture = Math.max(IMAGE_TOKENS, last.picture ?? 0);
  const whole = (least: number, more: number): number => size.front * (last.told ?? USUAL) * more + (size.weight - size.front) * Math.max(least, per * more) + size.pictures * picture;
  // (another model counts in its own way – but what one found dense, as Chinese or numbers, is that for the next one, too)
  if (last.model !== model) return whole(NEW, 1.15);
  const [text, pictures] = [size.weight - last.weight, size.pictures - last.pictures];
  const from = last.real + text * (text > 0 ? Math.max(NEW, per * 1.1) : Math.min(GONE, per)) + pictures * (pictures > 0 ? picture : Math.min(IMAGE_TOKENS, last.picture ?? 0));
  return (text < 0 ? Math.min(from, whole(GONE, 1.1)) : from) + window / 100;
}

/**
 * Messages made shorter until `over` says that they fit, and not by much more than it takes: how much of their weight is
 * too much (below 0: still free). `cut` takes that away, as far as it can – always from the whole ones: what is cut twice
 * is cut in the middle of what was left.
 */
export function fitted(messages: unknown[], tools: string, over: (size: Size) => number, cut: (messages: unknown[], over: number) => unknown[]): unknown[] {
  let [now, fits]: [unknown[], unknown[] | undefined] = [messages, undefined];
  for (let n = 0, all = 0, weight = Infinity; n < 8; n++) {
    const size = sizeOf(now, tools);
    const more = over(size);
    if (more <= 0) fits = now;
    // (it fits – or there is nothing left to cut)
    if (more <= 0 ? !all || -more < size.weight / 50 : size.weight >= weight && !fits) break;
    weight = size.weight;
    now = cut(messages, all += more > 0 ? more + 20 : more * 0.9);
  }
  return fits ?? now;
}
