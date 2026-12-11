import { readFileSync } from 'node:fs';
import type { Router } from '../llm/router.js';
import type { SkillRegistry } from '../skills/skills.js';
import { parseFrontmatter } from '../util/frontmatter.js';
import { extractJson } from '../util/text.js';
import { BUILTIN_REVIEW_SKILLS } from './builtin.js';
import { satisfies, type ChangeLanguage } from './language.js';

/**
 * The skills of a review. Two steps: what cannot fit is left out by rule – a skill for another
 * language, or for a standard the project does not build with – and of what is left the model
 * picks, by name and description, what this merge request needs.
 */

export interface ReviewSkill {
  name: string;
  description: string;
  body: string;
  /** none: for every language */
  languages: string[];
  standard?: string;
  /** one of Kurultay's own (a skill of the user's with the same name takes its place) */
  builtin: boolean;
  /** where it is from: "built-in", ".kurultay/skills", "~/.kurultay/skills" */
  source: string;
}

/** Every review skill there is: the user's (tag: review), then Kurultay's own whose names are still free. */
export function reviewSkills(reg?: SkillRegistry): ReviewSkill[] {
  const out: ReviewSkill[] = [];
  for (const s of reg?.visible().filter((x) => x.tag === 'review') ?? []) {
    let body = '';
    try {
      body = parseFrontmatter(readFileSync(s.path, 'utf8')).body.trim();
    } catch {
      continue;
    }
    if (body) out.push({ name: s.name, description: s.description, body, languages: s.languages ?? [], ...(s.standard ? { standard: s.standard } : {}), builtin: false, source: s.source });
  }
  // a skill of any tag with a built-in's name replaces it (also one that turns it off: enabled: false is not in the registry, so the name is listed in skills.disabled)
  const taken = new Set([...out.map((s) => s.name), ...(reg?.skills.map((s) => s.name) ?? [])]);
  for (const b of BUILTIN_REVIEW_SKILLS) if (!taken.has(b.name)) out.push({ ...b, builtin: true, source: 'built-in' });
  return out;
}

/** The skills that can apply: for one of the change's languages and the standard it builds with, or for every language. */
export function applicable(skills: ReviewSkill[], langs: ChangeLanguage[]): ReviewSkill[] {
  return skills.filter((s) => {
    if (!s.languages.length) return true;
    return langs.some((l) => s.languages.includes(l.lang) && satisfies(l.lang, l.version, s.standard));
  });
}

export interface SkillChoice {
  skills: ReviewSkill[];
  /** candidates the model left out */
  skipped: string[];
  /** the model that chose (undefined: nothing to choose, or no model answered – every candidate is used) */
  by?: string;
}

/** How many candidates are used without asking a model: a general one and a few of the language are simply all read. */
const ALL_UP_TO = 3;

/**
 * Let the model choose among the candidates. With few of them there is nothing to choose; when
 * the model does not answer, or names nothing that exists, every candidate is used – a review
 * with one skill too many is better than one without its rules.
 */
export async function chooseSkills(router: Router, candidates: ReviewSkill[], about: { title: string; description?: string; languages: ChangeLanguage[]; files: string[] }, signal?: AbortSignal): Promise<SkillChoice> {
  if (candidates.length <= ALL_UP_TO) return { skills: candidates, skipped: [] };
  const langs = about.languages.map((l) => `${l.label}${l.version ? ` ${l.version}` : ' (standard not found in the build files)'} – ${l.files} file(s)`).join('; ') || 'no code files';
  const list = candidates.map((s) => `- ${s.name}${s.languages.length ? ` [${s.languages.join(', ')}${s.standard ? ` ${s.standard}` : ''}]` : ' [every language]'}: ${s.description}`).join('\n');
  const prompt = `A merge request is about to be reviewed. Choose the review skills (sets of rules) the reviewer needs for it.

Merge request: ${about.title}
${about.description ? `Description: ${about.description.slice(0, 600)}\n` : ''}Languages: ${langs}
Changed files (first ${Math.min(about.files.length, 40)}):
${about.files.slice(0, 40).join('\n')}

Skills:
${list}

Take every skill whose rules apply to this change: the general ones, and those of the languages and standards above. Leave out what cannot matter here (rules for a kind of code the change does not have).
Answer with JSON only: {"skills": ["name", …]}`;
  try {
    const r = await router.chat({ messages: [{ role: 'user', content: prompt }], temperature: 0, maxTokens: 2000, signal }, { role: 'planner', attemptsPerModel: 1, recoveryWaitMs: 0 });
    const names = (extractJson<{ skills?: unknown }>(r.content).skills as unknown[] | undefined)?.map((n) => String(n).trim()) ?? [];
    const chosen = candidates.filter((s) => names.includes(s.name));
    if (chosen.length) return { skills: chosen, skipped: candidates.filter((s) => !chosen.includes(s)).map((s) => s.name), by: r.model };
  } catch {
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error('stopped');
  }
  return { skills: candidates, skipped: [] };
}

/** The chosen skills as a section of the reviewer's instructions, within a budget of characters (the rest is named). */
export function skillsSection(skills: ReviewSkill[], maxChars: number): string {
  if (!skills.length) return '';
  const parts: string[] = [];
  const left: string[] = [];
  let room = maxChars;
  for (const s of skills) {
    const piece = `## ${s.name}\n${s.body}`;
    if (piece.length <= room) {
      parts.push(piece);
      room -= piece.length;
    } else left.push(s.name);
  }
  if (!parts.length) return '';
  return `# REVIEW SKILLS (the rules of this review – follow them)\n${parts.join('\n\n')}${left.length ? `\n\n(not shown for lack of room: ${left.join(', ')})` : ''}`;
}
