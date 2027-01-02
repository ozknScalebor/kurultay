// How long an agent's request is for a model server.

/**
 * How long a request was for a server that refused it, by its words, and how long it may be together with its answer
 * (vLLM, SGLang, TGI, llama.cpp, LM Studio). `least`: it is that long or longer – the server stopped counting there, where
 * no answer so long has room any more. None: it does not say.
 */
export function refusedAt(words: string): { has: number; most?: number; least?: true } | undefined {
  const of = (...forms: RegExp[]): number | undefined => forms.map((f) => f.exec(words)).find((m) => m)?.slice(1).reduce((n, x) => n + Number(x ?? 0), 0);
  const has = of(/\((\d+) in the messages(?:, (\d+) in the functions)?/, /\b(?:has|contains|passed) (\d+) input tokens/, /(\d+) tokens from the input/, /(\d+) `inputs` tokens/, /input length \((\d+)/i, /"n_prompt_tokens": ?(\d+)/, /(?:request|input) \((\d+) tokens\)/);
  const some = has ?? of(/at least (\d+) input tokens/, /keep the first (\d+) tokens/, /n_keep: (\d+)/);
  const most = of(/context length (?:is|of) (?:only )?(\d+)/, /context length \((\d+)/, /must be <= (\d+)/, /n_ctx"?: ?(\d+)/, /context size \((\d+)/);
  const least = !has || has === (of(/maximum input length of (\d+)/) ?? 0) + 1;
  return some ? { has: some, ...(most ? { most } : {}), ...(least ? { least } : {}) } : undefined;
}

/** … and whether the answer that was asked for had a part in it: by the words (some say nothing of it) */
export const forItsAnswer = (words: string): boolean => !/even without any output/.test(words) && /\b(?:output tokens|completion|max_(?:new_|completion_)?tokens)\b/.test(words);
