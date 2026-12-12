/**
 * What Kurultay knows about a project that a bundled agent cannot find on its own: the skills and
 * rules the user wrote in Kurultay (Skills screen, kept in Kurultay's folder, not in the project).
 * A new agent session gets them once with its first message: the skills marked "always" and the
 * rules in full, the others by name and description with the file to read when one applies.
 * The agent reads the project's own AGENTS.md, CLAUDE.md, .opencode/skills … by itself.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { kurultayHome } from '../config.js';
import { SkillRegistry } from '../skills/skills.js';
import { parseFrontmatter } from '../util/frontmatter.js';

export interface Guidance {
  /** the message part for a new agent session ('' when there is nothing) */
  text: string;
  /** folders the agent may read without asking (the skills' files) */
  readRoots: string[];
  /** the skills given in full (the "always" ones) */
  skills: string[];
}

const MAX = 12_000;

export function agentGuidance(root: string, stateDir: string, opts: { extraPaths?: string[]; disabled?: string[] } = {}): Guidance {
  const ownSkills = join(stateDir, 'skills');
  const globalSkills = join(kurultayHome(), 'skills');
  const extra = [...(existsSync(globalSkills) ? [globalSkills] : []), ...(opts.extraPaths ?? [])];
  const reg = SkillRegistry.discover(root, { stateDir, extraPaths: extra, disabled: opts.disabled, includeUser: false });
  // Kurultay's own skills (the project's and the user's): the repository's are the agent's to find
  const skills = reg.skills.filter((s) => !s.hidden && (s.path.startsWith(ownSkills) || s.scope === 'config'));
  const rulesDir = join(stateDir, 'rules');
  const rules = existsSync(rulesDir) ? readdirSync(rulesDir).filter((f) => f.endsWith('.md') && !/review/i.test(f)).sort().map((f) => ({ name: f.replace(/\.md$/, ''), body: readFileSync(join(rulesDir, f), 'utf8') })).filter((r) => r.body.trim()) : [];
  if (!skills.length && !rules.length) return { text: '', readRoots: [], skills: [] };
  const parts: string[] = ['[Kurultay] Instructions the user wrote for this project in Kurultay. Follow the ones that apply.'];
  let used = parts[0].length;
  const add = (s: string): void => {
    if (used + s.length > MAX) return;
    parts.push(s);
    used += s.length;
  };
  for (const r of rules) add(`## Rule: ${r.name}\n${r.body.trim()}`);
  for (const s of skills.filter((x) => x.always)) add(`## Skill: ${s.name}\n${body(s.path)}`);
  const others = skills.filter((x) => !x.always);
  if (others.length) add(`Other skills – read the file when one applies to the work:\n${others.map((s) => `- ${s.name}: ${s.description} (${s.path})`).join('\n')}`);
  return { text: parts.join('\n\n'), skills: skills.filter((x) => x.always).map((x) => x.name), readRoots: [...new Set([ownSkills, globalSkills, ...skills.map((s) => s.dir)])] };
}

function body(file: string): string {
  try {
    return parseFrontmatter(readFileSync(file, 'utf8')).body.trim();
  } catch {
    return '';
  }
}
