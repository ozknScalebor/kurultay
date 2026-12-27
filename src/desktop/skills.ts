import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';
import { kurultayHome, PROJECT_MARK, stateDirFor } from '../config.js';
import { PROJECT_SKILL_ROOTS, skillTag, type SkillTag } from '../skills/skills.js';
import { fmBool, fmList, fmString, parseFrontmatter } from '../util/frontmatter.js';
import { copyTree } from '../util/fs-copy.js';

/**
 * Skills screen: global skills (~/.kurultay/skills, every project) and the skills of one project.
 * A project opened in the app keeps its own in <project>/.kurultay/skills; a repository the Jira
 * work uses keeps them in its project folder (~/.kurultay/projects/<group_project>/skills). Skills
 * a repository carries itself (.agents/skills, .claude/skills…) are listed read-only.
 * Kurultay ships none: every skill is written by the user, imported, or comes from a repository.
 */

export interface SkillItem {
  name: string;
  description: string;
  /** keyword, always or on demand */
  how: 'always' | 'keyword' | 'on demand';
  keywords: string[];
  /** the step it is for (frontmatter tag:) */
  tag: SkillTag;
  enabled: boolean;
  always: boolean;
  path: string;
  /** where it comes from, for the screen */
  src: string;
  /** the screen may change and delete it */
  editable: boolean;
  body: string;
}

export interface SkillProject {
  name: string;
  /** the project root (opened in the app) or the project folder (Jira repository) */
  path: string;
  kind: 'local' | 'jira';
  /** where its own skills are written */
  skillsDir: string;
}

const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const globalSkillsDir = (home = kurultayHome()) => join(home, 'skills');

export function skillProjects(localRoots: string[], home = kurultayHome()): SkillProject[] {
  const out: SkillProject[] = localRoots.map((p) => ({ name: basename(p), path: p, kind: 'local' as const, skillsDir: join(stateDirFor(p), 'skills') }));
  // the state folders of those projects are under ~/.kurultay/projects too: not projects of their own
  const local = new Set(out.map((o) => resolve(o.skillsDir, '..')));
  const dir = join(home, 'projects');
  if (existsSync(dir)) {
    for (const n of readdirSync(dir).sort()) {
      const p = join(dir, n);
      try {
        if (statSync(p).isDirectory() && !local.has(resolve(p)) && !existsSync(join(p, PROJECT_MARK))) out.push({ name: n, path: p, kind: 'jira', skillsDir: join(p, 'skills') });
      } catch {
        /* gone meanwhile */
      }
    }
  }
  return out;
}

function readSkill(file: string, src: string, editable: boolean): SkillItem | undefined {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
  const fm = parseFrontmatter(text);
  const d = fm.data;
  const isFolder = basename(file) === 'SKILL.md';
  const name = (fmString(d.name) ?? (isFolder ? basename(join(file, '..')) : basename(file).replace(/\.md$/i, ''))).trim();
  const keywords = fmList(d.keywords ?? d.triggers);
  const always = fmBool(d.always) ?? fmBool(d.alwaysApply) ?? false;
  const description = (fmString(d.description) ?? '').trim();
  if (!isFolder && !description) return undefined;
  return { name, description, how: always ? 'always' : keywords.length ? 'keyword' : 'on demand', keywords, tag: skillTag(d.tag ?? d.tags), enabled: fmBool(d.enabled) !== false, always, path: file, src, editable, body: text };
}

/** The skills directly in a folder: <name>/SKILL.md, and legacy <name>.md files with a description. */
export function readSkillDir(dir: string, src: string, editable: boolean): SkillItem[] {
  if (!existsSync(dir)) return [];
  const out: SkillItem[] = [];
  for (const n of readdirSync(dir).sort()) {
    if (n.startsWith('.')) continue;
    const p = join(dir, n);
    let st;
    try {
      st = statSync(p);
    } catch {
      continue;
    }
    const s = st.isDirectory() ? (existsSync(join(p, 'SKILL.md')) ? readSkill(join(p, 'SKILL.md'), src, editable) : undefined) : /\.md$/i.test(n) && !/^(readme|license|changelog)\.md$/i.test(n) ? readSkill(p, src, editable) : undefined;
    if (s) out.push(s);
  }
  return out;
}

export function listSkills(scope: 'global' | 'project', project?: SkillProject, home = kurultayHome()): SkillItem[] {
  if (scope === 'global') return readSkillDir(globalSkillsDir(home), 'written by you', true);
  if (!project) return [];
  const own = readSkillDir(project.skillsDir, 'written by you', true);
  const repoRoot = project.kind === 'local' ? project.path : undefined;
  const fromRepo = repoRoot
    ? PROJECT_SKILL_ROOTS.filter((r) => r !== 'skills').flatMap((r) => readSkillDir(join(repoRoot, ...r.split('/')), `from the repository · ${r}`, false))
    : jiraCloneSkills(project, home);
  const names = new Set(own.map((s) => s.name));
  return [...own, ...fromRepo.filter((s) => !names.has(s.name))];
}

/** A Jira repository's own skills, as its shared clone has them. */
function jiraCloneSkills(project: SkillProject, home: string): SkillItem[] {
  const work = join(home, 'jira-work');
  if (!existsSync(work)) return [];
  // the clone folder is the repository slug (some have a mark at the end, see cloneFolder); the project folder name is its group_project path
  const tail = project.name.split('_').pop() ?? project.name;
  const is = (n: string) => n === project.name || n.endsWith(`_${project.name}`) || n.endsWith(`_${tail}`);
  const clone = readdirSync(work).find((n) => !n.endsWith('.issues') && (is(n) || is(n.replace(/-[0-9a-f]{10}$/, ''))));
  if (!clone) return [];
  return PROJECT_SKILL_ROOTS.filter((r) => r !== 'skills').flatMap((r) => readSkillDir(join(work, clone, ...r.split('/')), `from the repository · ${r}`, false));
}

/** The frontmatter with these values (other lines are kept as they are). */
export function setFrontmatter(text: string, values: Record<string, string | boolean | string[] | undefined>): string {
  const src = text.replace(/^\uFEFF/, '');
  const m = src.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  const lines = m ? m[1].split(/\r?\n/) : [];
  const body = m ? src.slice(m[0].length) : src;
  const fmt = (v: string | boolean | string[]) => (Array.isArray(v) ? `[${v.map((x) => (/^[\w.-]+$/.test(x) ? x : JSON.stringify(x))).join(', ')}]` : String(v));
  for (const [k, v] of Object.entries(values)) {
    const at = lines.findIndex((l) => new RegExp(`^${k}\\s*:`).test(l));
    // a block list under the key goes with it
    if (at >= 0) {
      let end = at + 1;
      while (end < lines.length && /^\s+-\s|^\s{2,}\S/.test(lines[end])) end++;
      lines.splice(at, end - at);
    }
    if (v === undefined || (Array.isArray(v) && !v.length)) continue;
    const line = `${k}: ${fmt(v)}`;
    if (at >= 0) lines.splice(at, 0, line);
    else lines.push(line);
  }
  return `---\n${lines.join('\n')}\n---\n${body.startsWith('\n') ? body.slice(1) : body}`;
}

export const NEW_SKILL = (name: string, description: string) => `---\nname: ${name}\ndescription: ${description}\n---\n# ${name}\n\n1. First step.\n2. Second step.\n`;

export interface SaveSkillInput {
  dir: string;
  name: string;
  /** the whole SKILL.md as edited */
  body: string;
  enabled: boolean;
  always: boolean;
  keywords: string[];
  /** the step it is for; general is not written */
  tag?: SkillTag;
  /** the name it had (renaming moves the folder) */
  previous?: string;
  /** the folder it was in, when it moves to another project (or global) */
  previousDir?: string;
}

/**
 * The skill's title – its first line after the frontmatter, `# <name>` as a new skill is made – follows its name: when
 * it is one of the names it had (or the new skill's), it becomes the new one. A title the person wrote stays.
 */
export function withTitle(body: string, name: string, had: Array<string | undefined>): string {
  const fm = /^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(body);
  const end = fm ? fm[0].length : 0;
  const m = /^(\s*)#[ \t]+([^\r\n]+?)[ \t]*(?=\r?\n|$)/.exec(body.slice(end));
  if (!m || m[2] === name || !had.some((x) => x && x === m[2])) return body;
  return `${body.slice(0, end)}${m[1]}# ${name}${body.slice(end + m[0].length)}`;
}

/** Write <dir>/<name>/SKILL.md; returns the file. */
export function saveSkill(input: SaveSkillInput): string {
  const name = input.name.trim();
  if (!NAME_RE.test(name) || name.length > 64) throw new Error(`"${name}" is not a valid skill name: lowercase letters, digits and single hyphens, at most 64 characters`);
  const description = fmString(parseFrontmatter(input.body).data.description)?.trim();
  if (!description) throw new Error('the skill needs a description (the agent decides by it when to open the skill)');
  const folder = join(input.dir, name);
  // moved to another project (or to every project): the folder goes with it
  if (input.previousDir && resolve(input.previousDir) !== resolve(input.dir)) {
    const old = join(input.previousDir, input.previous || name);
    if (existsSync(folder)) throw new Error(`there is already a skill called ${name} there`);
    if (existsSync(old)) {
      mkdirSync(input.dir, { recursive: true });
      copyTree(old, folder);
      rmSync(old, { recursive: true, force: true });
    }
  } else if (input.previous && input.previous !== name) {
    if (existsSync(folder)) throw new Error(`there is already a skill called ${name}`);
    const old = join(input.dir, input.previous);
    if (existsSync(old)) {
      mkdirSync(input.dir, { recursive: true });
      renameSync(old, folder);
    }
  }
  mkdirSync(folder, { recursive: true });
  const file = join(folder, 'SKILL.md');
  const body = withTitle(input.body, name, [fmString(parseFrontmatter(input.body).data.name)?.trim(), input.previous, 'new-skill']);
  writeFileSync(file, setFrontmatter(body, { name, tag: input.tag && input.tag !== 'general' ? input.tag : undefined, enabled: input.enabled ? undefined : false, always: input.always ? true : undefined, keywords: input.keywords.map((k) => k.trim().toLowerCase()).filter(Boolean) }));
  return file;
}

/** Delete one skill of a folder the user owns (never outside it). */
export function deleteSkill(dir: string, name: string): void {
  if (!NAME_RE.test(name)) throw new Error(`not a skill name: ${name}`);
  const folder = resolve(dir, name);
  if (!folder.startsWith(resolve(dir) + sep)) throw new Error('outside the skills folder');
  if (existsSync(folder)) rmSync(folder, { recursive: true, force: true });
  else rmSync(resolve(dir, `${name}.md`), { force: true });
}

/**
 * A valid skill name from any name (Agent Skills: lowercase letters, digits and single hyphens,
 * at most 64 characters): "Build Kuralları" -> "build-kurallari", "My_Skill" -> "my-skill".
 */
export function skillName(s: string): string {
  return s
    .replace(/İ/g, 'i')
    .replace(/ı/g, 'i')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/, '');
}

/**
 * Copy skills from a folder: the folder itself (it has a SKILL.md) or every skill folder in it.
 * A skill keeps its name (frontmatter name, else the folder name) made valid: the folder and the
 * name in SKILL.md get the valid form, so the skill can be edited and deleted on the screen.
 */
export function importSkills(from: string, dir: string): string[] {
  const src = resolve(from);
  if (!existsSync(src)) throw new Error(`no such folder: ${from}`);
  const roots = existsSync(join(src, 'SKILL.md')) ? [src] : readdirSync(src).map((n) => join(src, n)).filter((p) => existsSync(join(p, 'SKILL.md')));
  if (!roots.length) throw new Error(`no skill in ${from} (a skill is a folder with a SKILL.md)`);
  const plan = roots.map((r) => {
    let declared: string | undefined;
    try {
      declared = fmString(parseFrontmatter(readFileSync(join(r, 'SKILL.md'), 'utf8')).data.name)?.trim() || undefined;
    } catch {
      declared = undefined;
    }
    const name = skillName(declared ?? '') || skillName(basename(r)) || 'skill';
    return { root: r, declared, name };
  });
  // two skills that would get one name: nothing is copied
  const seen = new Map<string, string>();
  for (const p of plan) {
    const other = seen.get(p.name);
    if (other) throw new Error(`"${basename(other)}" and "${basename(p.root)}" would both be imported as ${p.name}; rename one of them`);
    seen.set(p.name, p.root);
  }
  const done: string[] = [];
  mkdirSync(dir, { recursive: true });
  for (const { root, declared, name } of plan) {
    const to = join(dir, name);
    if (resolve(root) === resolve(to)) continue;
    // imported before under another case ("Build-Rules"): that folder becomes the valid one
    const earlier = readdirSync(dir).find((e) => e !== name && e.toLowerCase() === name);
    if (earlier && !readdirSync(dir).includes(name) && resolve(root) !== resolve(dir, earlier)) {
      const step = join(dir, `.${name}.${process.pid}.tmp`);
      renameSync(join(dir, earlier), step);
      renameSync(step, to);
    }
    copyTree(root, to, (p) => !relative(root, p).split(sep).some((x) => x === 'node_modules' || x === '.git'));
    if (declared !== undefined && declared !== name) {
      const file = join(to, 'SKILL.md');
      writeFileSync(file, setFrontmatter(readFileSync(file, 'utf8'), { name }));
    }
    done.push(name);
  }
  return done;
}

/** the agents' own skill folders in a project (.opencode/skills, .qwen/skills …): not `skills/`, which may be the project's own code */
export const AGENT_SKILL_ROOTS = PROJECT_SKILL_ROOTS.filter((r) => r !== 'skills');

/** What is there before a turn: the skill folders in the agents' places, and which of those places exist. */
export interface AgentSkillsBefore {
  skills: Set<string>;
  places: Set<string>;
}

export function agentSkillsBefore(root: string): AgentSkillsBefore {
  const skills = new Set<string>();
  const places = new Set<string>();
  for (const r of AGENT_SKILL_ROOTS) {
    const parts = r.split('/');
    // .opencode and .opencode/skills: each place up to the folder of skills
    for (let i = 1; i <= parts.length; i++) if (existsSync(join(root, ...parts.slice(0, i)))) places.add(parts.slice(0, i).join('/'));
    const dir = join(root, ...parts);
    if (!existsSync(dir)) continue;
    for (const n of readdirSync(dir)) if (existsSync(join(dir, n, 'SKILL.md'))) skills.add(`${r}/${n}`);
  }
  return { skills, places };
}

export interface AdoptedSkill {
  name: string;
  /** where the agent wrote it, relative to the project */
  from: string;
  to: string;
}

/**
 * Skills an agent wrote into the project during a turn, in its own place (OpenCode: .opencode/skills,
 * Qwen Code: .qwen/skills …) instead of Kurultay's skills of the project: each new skill folder that
 * git does not track is moved whole – SKILL.md with its scripts, references and assets – into `dest`,
 * named as a valid skill; the places the agent made for them go when they are left empty. Nothing of
 * Kurultay stays in the project, and the skill is on the Skills screen, editable.
 */
export function adoptAgentSkills(root: string, dest: string, before: AgentSkillsBefore, tracked: (path: string) => boolean): AdoptedSkill[] {
  const out: AdoptedSkill[] = [];
  for (const r of AGENT_SKILL_ROOTS) {
    const dir = join(root, ...r.split('/'));
    if (!existsSync(dir)) continue;
    for (const n of readdirSync(dir).sort()) {
      const from = join(dir, n);
      const rel = `${r}/${n}`;
      if (before.skills.has(rel) || !existsSync(join(from, 'SKILL.md')) || tracked(join(from, 'SKILL.md'))) continue;
      let declared: string | undefined;
      try {
        declared = fmString(parseFrontmatter(readFileSync(join(from, 'SKILL.md'), 'utf8')).data.name)?.trim() || undefined;
      } catch {
        declared = undefined;
      }
      const name = skillName(declared ?? '') || skillName(n) || 'skill';
      const to = join(dest, name);
      mkdirSync(dest, { recursive: true });
      // the same skill written again: the newer one counts
      if (existsSync(to)) rmSync(to, { recursive: true, force: true });
      copyTree(from, to);
      if (declared !== name) writeFileSync(join(to, 'SKILL.md'), setFrontmatter(readFileSync(join(to, 'SKILL.md'), 'utf8'), { name }));
      rmSync(from, { recursive: true, force: true });
      out.push({ name, from: rel, to });
    }
  }
  // the places made for them in this turn (.opencode/skills, then .opencode), when nothing else is in them
  const made = [...new Set(AGENT_SKILL_ROOTS.flatMap((r) => r.split('/').map((_, i, a) => a.slice(0, i + 1).join('/'))))].filter((p) => !before.places.has(p)).sort((a, b) => b.split('/').length - a.split('/').length);
  for (const p of made) {
    const at = join(root, ...p.split('/'));
    try {
      if (existsSync(at) && statSync(at).isDirectory() && !readdirSync(at).length) rmSync(at, { recursive: true, force: true });
    } catch {
      /* in use: left */
    }
  }
  return out;
}
