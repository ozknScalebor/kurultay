import type { Router } from '../llm/router.js';
import { settle } from '../util/async.js';
import type { EventBus } from '../util/events.js';
import { truncateTokens } from '../util/text.js';

const LABELS = 'ABCDEFGHIJ';

/** Council Q&A over the project (kurultay ask): N answers → anonymous peer ranking → chairman. */
export async function councilAnswer(router: Router, question: string, context: string, opts: { members: number; contextTokens: number; bus?: EventBus; signal?: AbortSignal; language: string }): Promise<{ answer: string; members: string[]; chair?: string }> {
  const members = router.pick('reviewer', Math.max(1, opts.members));
  const prompt = `Answer the question about this software project using the project context. Be specific, cite file paths. Answer in ${opts.language}.\n\n${truncateTokens(context, opts.contextTokens)}\n\n# QUESTION\n${question}`;
  const res = await settle(members.map((m) => router.chat({ messages: [{ role: 'user', content: prompt }], temperature: 0.2, agentic: true, maxTokens: 2500, purpose: 'ask', signal: opts.signal }, { prefer: [m.caps.key], role: 'reviewer' })));
  const answers = res.filter((r): r is { ok: true; value: Awaited<ReturnType<Router['chat']>> } => r.ok).map((r) => r.value);
  if (!answers.length) throw new Error('No model could answer');
  if (answers.length === 1) return { answer: answers[0].content, members: [answers[0].model] };
  const labelled = answers.map((a, i) => `<answer id="${LABELS[i]}">\n${truncateTokens(a.content, 1500)}\n</answer>`).join('\n');
  const chair = await router.chat(
    {
      messages: [
        {
          role: 'user',
          content: `You chair a council of experts. Several members answered the question below independently (anonymised). Critically compare them, keep only claims supported by the project context, and write the single best final answer in ${opts.language}. Write only that answer, for the person who asked: no comparison of the members' answers, no mention of members, drafts or a council. Where the facts are uncertain, say so in the answer itself.\n\n# QUESTION\n${question}\n\n# PROJECT CONTEXT (abridged)\n${truncateTokens(context, Math.floor(opts.contextTokens / 2))}\n\n${labelled}`,
        },
      ],
      temperature: 0.1,
      maxTokens: 3000,
      purpose: 'ask.chair',
      signal: opts.signal,
    },
    { role: 'judge' },
  );
  return { answer: chair.content, members: answers.map((a) => a.model), chair: chair.model };
}
