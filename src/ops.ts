import { missingCodeNote, stripArchitectureNote } from './analyze/submodules.js';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { App } from './app.js';
import type { Router } from './llm/router.js';
import type { ProjectIndex } from './index/project-index.js';
import { councilAnswer } from './orchestrator/council.js';
import { focusTerms } from './orchestrator/orchestrator.js';
import { requestLanguage, truncateTokens } from './util/text.js';

export interface AskTurn {
  question: string;
  answer: string;
}

/** Answer a question about the project with a council of models (shared by `kurultay ask` and the console). */
export async function askProject(
  app: App,
  index: ProjectIndex,
  question: string,
  /** earlier: what happened before in the session (every mode), in place of the question/answer history */
  opts: { members?: number; history?: AskTurn[]; earlier?: string; signal?: AbortSignal } = {},
): Promise<{ answer: string; members: string[]; chair?: string }> {
  const arch = join(app.stateDir, 'ARCHITECTURE.md');
  const notes = join(app.stateDir, 'PROJECT_NOTES.md');
  // follow-up questions ("peki bunu nerede çağırıyor?") need the previous turns for retrieval too
  const recent = (opts.history ?? []).slice(-3);
  const asked = [...recent.map((t) => t.question), question].join('\n');
  // the code is named in English, the question may not be ("seçim tablosu" → SelectionTable):
  // a fast model names what to look for, so the search finds the code the question is about
  const terms = await codeSearchTerms(app.router, asked, existsSync(arch) ? readFileSync(arch, 'utf8') : '', opts.signal);
  const retrieval = terms.length ? `${asked}\n${terms.join(' ')}` : asked;
  const focus = focusTerms(retrieval);
  const hits = await index.hybridSearch(retrieval, 6, undefined, opts.signal);
  const ctx = [
    existsSync(arch) ? `# ARCHITECTURE\n${stripArchitectureNote(readFileSync(arch, 'utf8'))}` : '',
    missingCodeNote(app.stateDir) ? `# CODE NOT PRESENT HERE\n${missingCodeNote(app.stateDir)}` : '',
    existsSync(notes) ? `# PROJECT NOTES\n${readFileSync(notes, 'utf8')}` : '',
    `# REPO MAP\n${index.repoMap(1500, { files: hits.map((h) => h.path), identifiers: focus.identifiers })}`,
    `# RELEVANT CODE\n${hits.map((h) => `## ${h.path}:${h.startLine}-${h.endLine}\n${h.text}`).join('\n\n')}`,
    opts.earlier
      ? `# EARLIER IN THIS SESSION (questions, plans and tasks before this question; a change marked NOT applied is not in the files above)\n${opts.earlier}`
      : recent.length
        ? `# EARLIER IN THIS CONVERSATION\n${recent.map((t) => `Q: ${t.question}\nA: ${t.answer.slice(0, 1500)}`).join('\n\n')}`
        : '',
  ]
    .filter(Boolean)
    .join('\n\n');
  // size the context for the council that will answer, not for the smallest model in the fleet
  const members = opts.members ?? Math.min(3, app.router.size);
  const council = [...app.router.pick('reviewer', members), ...app.router.pick('judge', 1)];
  const minWin = Math.min(...(council.length ? council : app.router.list()).map((h) => h.caps.contextWindow));
  const answer = await councilAnswer(app.router, question, ctx, {
    members,
    contextTokens: Math.floor(minWin * 0.5),
    bus: app.bus,
    signal: opts.signal,
    // the user's own language: a Turkish question gets a Turkish answer, whatever the UI language
    language: requestLanguage(question) ?? 'the language the question is written in',
  });
  app.router.learned?.save();
  return answer;
}

/**
 * What to search the code for, for a question in plain words: likely class, function and file
 * names (English, as code is named) and plain English words. [] when no fast model answers – the
 * search then runs on the question alone.
 */
export async function codeSearchTerms(router: Router, question: string, architecture: string, signal?: AbortSignal): Promise<string[]> {
  const prompt = `A question about a codebase. List the words to search its code for: the likely class, function, field and file names (as they would be written in the code, e.g. SelectionTable, loadPages, pdf_loader) and plain English words for the concepts. One line, at most 12 terms, separated by spaces, nothing else.\n\n${architecture ? `Project overview (abridged):\n${truncateTokens(architecture, 1500)}\n\n` : ''}Question:\n${question.slice(0, 2000)}`;
  try {
    const r = await router.chat(
      { messages: [{ role: 'user', content: prompt }], temperature: 0, maxTokens: 200, purpose: 'ask.terms', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(45_000)]) : AbortSignal.timeout(45_000) },
      { role: 'fast', recoveryWaitMs: 0, attemptsPerModel: 1 },
    );
    const words = r.content.match(/[A-Za-z_][\w.-]*/g) ?? [];
    return [...new Set(words.filter((w) => w.length > 2))].slice(0, 12);
  } catch {
    return [];
  }
}
