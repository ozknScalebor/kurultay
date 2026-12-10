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
  // a reasoning model thinks before its one word: room for that; a model that gives no kind (its
  // thinking ran out of room, it answered something else) – the next one is asked, twice at most
  const tried: string[] = [];
  for (let round = 0; round < 2; round++) {
    try {
      const r = await router.chat(
        { messages: [{ role: 'user', content: prompt }], temperature: 0, maxTokens: 4000, purpose: 'request.kind', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(90_000)]) : AbortSignal.timeout(90_000) },
        { role: 'fast', recoveryWaitMs: 0, attemptsPerModel: 1, exclude: tried },
      );
      const kind = kindOf(r.content);
      if (kind) return kind;
      tried.push(r.model);
    } catch {
      if (signal?.aborted) throw signal.reason;
      return undefined;
    }
  }
  return undefined;
}

/**
 * The kind a model answered: the word it starts with ("change – it asks to fix…"), else the last
 * one it names (after a reasoning that weighs them). Its thinking is not the answer.
 */
export function kindOf(answer: string): RequestKind | undefined {
  const text = answer.replace(/<think(?:ing)?>[\s\S]*?(?:<\/think(?:ing)?>|$)/gi, '').toLowerCase();
  const first = /^[\s*_`"'#>-]*(change|problem|question)\b/.exec(text);
  if (first) return first[1] as RequestKind;
  const words = text.match(/\b(change|problem|question)\b/g);
  return words ? (words[words.length - 1] as RequestKind) : undefined;
}
