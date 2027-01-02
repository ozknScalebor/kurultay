/**
 * A model's context window and what an agent needs of it, in words for a person: where they choose the two, before a run
 * that would not fit, and when a request did not. (What an agent is told is another text, gateway.ts: it is to shorten
 * its conversation.)
 */
import { serverWords } from '../llm/images.js';
import { AGENTS, type AgentId } from './specs.js';

/** a review only reads, with fewer tools – a session has all of them */
export type AgentWork = 'session' | 'review';

/**
 * The windows an agent works in, in tokens, measured with a small project and no rules of its own (those come on top).
 * Below `least` its first requests do not fit with room for an answer, whatever it is asked; from `good` on it seldom has
 * to shorten its conversation, which it forgets a part of each time.
 */
const NEEDS: Record<AgentId, Record<AgentWork, { least: number; good: number }>> = {
  qwen: { session: { least: 15_000, good: 24_000 }, review: { least: 10_000, good: 16_000 } },
  opencode: { session: { least: 12_000, good: 24_000 }, review: { least: 8_000, good: 16_000 } },
  claude: { session: { least: 16_000, good: 32_000 }, review: { least: 8_000, good: 16_000 } },
};
/** the least window an agent does this work in at all */
export const leastWindow = (agent: AgentId, work: AgentWork): number => NEEDS[agent][work].least;

const k = (tokens: number): number => Math.round(tokens / 1024);
/** what is needed in place of a window: always said as more than that (a request a little shorter has no room for its answer) */
const more = (tokens: number, window: number): number => Math.max(Math.ceil(tokens / 1024), k(window) + 1);
/** what the person can do about it: the agent that needs less, when it fits, and always a larger window */
const instead = (agent: AgentId, work: AgentWork, window: number): string =>
  `choose ${agent !== 'opencode' && window >= leastWindow('opencode', work) ? `${AGENTS.opencode.title}, which needs less, or ` : ''}a model with a larger window`;

export interface SmallWindow {
  text: string;
  /** the agent cannot do this work in it at all */
  stops: boolean;
}

/** One line for the person: this agent cannot do this work in this window, or only just; undefined: it can. `whose`: "qwen3's". */
export function smallWindow(agent: AgentId, work: AgentWork, window: number, whose = 'The model\'s'): SmallWindow | undefined {
  const { least, good } = NEEDS[agent][work];
  if (window >= good) return undefined;
  const has = `${whose} context window is ${k(window)}K tokens`;
  const { title } = AGENTS[agent];
  if (window < least) return { stops: true, text: `${has}, ${title} needs about ${more(least, window)}K for a ${work}: ${instead(agent, work, window)}.` };
  return { stops: false, text: `${has}: just enough for ${title}, which has to shorten its conversation often there and forgets a part of it each time. From ${more(good, window)}K on it seldom does.` };
}

/** where the words of a request that does not fit (isTooLong) name the tokens of the request and of the window */
const COUNTS = [
  /about (?<need>\d+) tokens, and the [^\d]*window[^\d]* (?<window>\d+)/,
  /request \((?<need>\d+) tokens\) exceeds the available context size \((?<window>\d+)/,
  /maximum context length is (?<window>\d+) tokens[^\d]*(?<need>\d+)/,
  /prompt tokens: (?<need>\d+)/,
];

/** Claude Code may leave out why a request was refused, or say in its place why it cannot shorten the conversation: the gateway knows the reason */
export const saysNoReason = (said: string): boolean => /^prompt is too long/i.test(said) && !/\d|goes round in circles/i.test(said);

/**
 * What the person reads when a request did not fit: how large the window is, what the agent needed, and what they can do –
 * and the reason as it was given, when it names no numbers: it may say more. `window`: of the model it works on, as far as
 * Kurultay knows.
 */
export function tooLongText(agent: AgentId, work: AgentWork, said: string, window?: number): string {
  const circle = /goes round in circles \(([^)]*)\)/.exec(said);
  if (circle) return `${AGENTS[agent].title} went round in circles, so Kurultay ended the turn: ${circle[1] ? `it read ${circle[1]} again and again, and ` : ''}each time its conversation became too long for the model's context window${window ? ` (${k(window)}K tokens)` : ''} and was shortened before anything came of it. Ask for the work in smaller parts – some lines or some functions at a time –, or ${instead(agent, work, window ?? 0)}.`;
  const n = COUNTS.map((re) => re.exec(said)?.groups).find(Boolean) as { need?: string; window?: string } | undefined;
  const [has, need] = [Number(n?.window) || window, Number(n?.need) || 0];
  // (without what the gateway wrote around it for the agent)
  const words = serverWords(said.replace(/^\d{3} /, '').replace(/^This model's maximum context length is exceeded: (.*)\. Shorten the conversation.*$/s, '$1'));
  // (Claude Code may give none)
  const reason = need || /^prompt is too long:?$/i.test(words) ? '' : ` The reason given: “${words}”`;
  if (!has) return `This is too long for the model's context window: ${instead(agent, work, 0)}.${reason}`;
  return `The model's context window is ${k(has)}K tokens, ${AGENTS[agent].title} needs ${need ? `about ${more(need, has)}K` : 'more'} for this: ${instead(agent, work, has)}.${reason}`;
}
