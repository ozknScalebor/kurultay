import type { Router } from '../llm/router.js';

export type RequestKind = 'change' | 'problem' | 'question';

/**
 * What a request sent as a task really asks for: a CHANGE of the project; the cause of a
 * PROBLEM (why something goes wrong, whether something is missing – a fix would follow); or a
 * QUESTION about the code (where, how, what) with nothing to fix. A problem is planned – the
 * finding and the fix, nothing changed – and a question is answered (Ask), so the agent does not
 * search on until its steps run out with nothing to show. undefined: no model could tell (the
 * task runs as asked).
 */
export async function requestKind(router: Router, request: string, signal?: AbortSignal): Promise<RequestKind | undefined> {
  const prompt = `A user wrote this request to a coding agent working in their project:

"""
${request.trim().slice(0, 4000)}
"""

What does it ask for?
- change: to change the project – implement, fix, add, remove, rename, refactor, write tests, update code or files. A request that names a problem and asks for it to be fixed or solved is a change.
- problem: the cause of a problem or a judgement, without asking for the change yet – why something goes wrong or behaves so, whether something is missing, wrong or could be better.
- question: facts about the code – where something is, how something works, what something does – with nothing to fix.
Answer with one word: change, problem or question.`;
  try {
    const r = await router.chat(
      { messages: [{ role: 'user', content: prompt }], temperature: 0, maxTokens: 400, purpose: 'request.kind', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60_000)]) : AbortSignal.timeout(60_000) },
      { role: 'fast', recoveryWaitMs: 0, attemptsPerModel: 1 },
    );
    const words = r.content.toLowerCase().match(/\b(change|problem|question)\b/g);
    return words ? (words[words.length - 1] as RequestKind) : undefined;
  } catch {
    if (signal?.aborted) throw signal.reason;
    return undefined;
  }
}
