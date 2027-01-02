/**
 * What Kurultay knows about a project that a bundled agent cannot find on its own: the skills and
 * rules the user wrote in Kurultay (Skills screen, kept in Kurultay's folder, not in the project),
 * the skills of the user's own folders and of folders added in the settings, and the skills the
 * repository carries (.agents/skills, .claude/skills …): the agents run without their own skill
 * search (OpenCode with OPENCODE_DISABLE_EXTERNAL_SKILLS), and each looks in other folders, so
 * Kurultay names them all the same way. A new agent session gets them once with its first message:
 * the skills marked "always" and the rules in full, the others by name and description with the
 * file to read when one applies. Review skills go to reviews (src/review/skills.ts), not here.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { kurultayHome } from '../config.js';
import { SkillRegistry, type Skill, type SkillTag } from '../skills/skills.js';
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

export interface GuidanceOptions {
  extraPaths?: string[];
  disabled?: string[];
  /** also the skills of the user's own folders (~/.agents/skills, ~/.claude/skills): Settings › Agents */
  includeUser?: boolean;
  /** the build, test and lint commands set in Kurultay (Settings › Agents, kurultay.config.json) */
  commands?: { build?: string; test?: string; lint?: string };
  /** the operating system the agent's commands run on (tests; default: this one) */
  platform?: NodeJS.Platform;
  /** the agent runs its commands in a shell of its own with the Unix tools built in (Oh My Pi) */
  unixShell?: boolean;
  /** the steps the whole work goes through (a Jira issue: all of them): the skills tagged for one are given in full */
  steps?: SkillTag[];
  /** the person may ask for a skill (a session of the app, which lets the agent write into Kurultay's skills): it goes into this folder */
  writesSkills?: string;
}

/** the steps of a whole piece of work – a Jira issue analyses, plans, codes, builds, tests, formats and delivers */
export const WORK_STEPS: SkillTag[] = ['analysis', 'planning', 'coding', 'build', 'testing', 'formatting', 'deliver'];

/**
 * Words of a message that name a step, in Turkish and English – a word that starts with one of them
 * ("analiz et", "analyse", "inceler misin", "testleri") asks for that step. Broad words that are part
 * of many others ("yaz", "ekle") are left out: a wrong step only adds a skill, but it should be rare.
 */
const STEP_WORDS: Partial<Record<SkillTag, string[]>> = {
  analysis: ['analiz', 'analy', 'analys', 'incele', 'mimari', 'architect', 'açıkla', 'explain', 'özetle', 'summar', 'anlat', 'investigat'],
  planning: ['plan'],
  coding: ['implement', 'kodla', 'refactor', 'düzelt', 'fix', 'geliştir', 'develop'],
  build: ['build', 'derle', 'compil'],
  testing: ['test'],
  formatting: ['format', 'biçimlendir'],
  deliver: ['commit', 'merge'],
};

/** the words of a text, lower case, letters of any language */
const words = (text: string): string[] => text.replace(/İ/g, 'i').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** two words are one when they are the same or share their first five letters (Turkish and English suffixes: analizi, analysis) */
const sameWord = (a: string, b: string): boolean => a === b || (a.length >= 5 && b.length >= 5 && a.slice(0, 5) === b.slice(0, 5));

/** A skill that applies to a message, and why. */
export interface TurnSkill {
  skill: Skill;
  why: 'named' | 'its words' | 'its name' | 'the step';
  body: string;
}

/**
 * The skills a message asks for, given with it in full – the agent does not have to decide to read
 * them (they ignored a skill listed by name more often than not): the ones named with $name, the
 * ones whose keywords or whose name the message has, and the ones tagged for the step it asks for
 * ("analiz et" → the analysis skills). Not the "always" ones (they are in the instructions) nor the
 * review ones (they are for reviews), unless named.
 */
export function turnSkills(text: string, root: string, stateDir: string, opts: GuidanceOptions = {}): TurnSkill[] {
  const reg = registry(root, stateDir, opts);
  const out: TurnSkill[] = [];
  const add = (s: Skill, why: TurnSkill['why']) => {
    if (out.some((x) => x.skill.name === s.name)) return;
    const b = body(s.path);
    if (b) out.push({ skill: s, why, body: b });
  };
  for (const s of reg.mentioned(text)) add(s, 'named');
  const usable = reg.visible().filter((s) => !s.always && s.tag !== 'review');
  const said = words(text);
  for (const s of reg.triggered(text)) if (usable.includes(s)) add(s, 'its words');
  for (const s of usable) {
    const name = words(s.name.replace(/[-_]/g, ' ')).filter((w) => w.length >= 4);
    if (name.length && name.some((n) => said.some((w) => sameWord(n, w)))) add(s, 'its name');
  }
  const steps = (Object.entries(STEP_WORDS) as Array<[SkillTag, string[]]>).filter(([, stems]) => said.some((w) => stems.some((st) => w.startsWith(st)))).map(([tag]) => tag);
  for (const s of usable) if (steps.includes(s.tag)) add(s, 'the step');
  return out;
}

/** The message part that gives a turn's skills (empty without any). */
export function turnSkillsText(list: TurnSkill[]): string {
  if (!list.length) return '';
  return [`[Kurultay] Skills for this message – the user wrote them for this kind of work; follow them:`, ...list.map((x) => `## Skill: ${x.skill.name}\n${x.body}`)].join('\n\n');
}

/**
 * The skills of a message for a conversation that has some already (`given`, by name; it takes the new ones): what the
 * agent is told – a new one in full, one it has by its name – and what the log says: each skill with why.
 */
export function tellSkills(picked: TurnSkill[], given: string[]): { text: string; log: string } {
  if (!picked.length) return { text: '', log: '' };
  const fresh = picked.filter((x) => !given.includes(x.skill.name));
  const again = picked.filter((x) => given.includes(x.skill.name));
  given.push(...fresh.map((x) => x.skill.name));
  const one = again.length === 1;
  return {
    text: [
      turnSkillsText(fresh),
      again.length ? `[Kurultay] Follow the skill${one ? '' : 's'} ${again.map((x) => x.skill.name).join(', ')} given earlier in this conversation – ${one ? 'it applies' : 'they apply'} to this message.` : '',
    ].filter(Boolean).join('\n\n'),
    // why each one: named with $, its words or its name in the message, or the step the message asks for
    log: `skill${picked.length === 1 ? '' : 's'} for this message: ${picked.map((x) => `${x.skill.name} (${x.why === 'the step' ? x.skill.tag : x.why})`).join(', ')}`,
  };
}

/** Every skill that is switched on for work in this folder, the ones only named with $ too (the + menu of an issue's note). */
export function usableSkills(root: string, stateDir: string, opts: GuidanceOptions = {}): Skill[] {
  return registry(root, stateDir, opts).skills;
}

function registry(root: string, stateDir: string, opts: GuidanceOptions): SkillRegistry {
  const globalSkills = join(kurultayHome(), 'skills');
  const extra = [...(existsSync(globalSkills) ? [globalSkills] : []), ...(opts.extraPaths ?? [])];
  return SkillRegistry.discover(root, { stateDir, extraPaths: extra, disabled: opts.disabled, includeUser: !!opts.includeUser });
}

/**
 * The computer the agent's commands run on: always told – the agents do not all take it into account on
 * their own (on Windows they still wrote Unix pipes such as `| tail -5`, which fail or do something else there).
 */
/** the first line of what Kurultay tells a new agent session */
export const GUIDANCE_HEAD = '[Kurultay] Instructions for this project – the user wrote them in Kurultay, or they are about this computer. Follow the ones that apply.';

/**
 * The language of the answers: the agents' own prompts, the tools and these instructions are in English,
 * and some agents answered a Turkish message in English.
 */
export const LANGUAGE_NOTE = '## Language\nAnswer in the language the person writes in (their message, or the text of the issue) – also when the code, the tools or these instructions are in English.';

/** files that are not UTF-8: the agent's edit tool may lose their letters; Kurultay puts the encoding back – the agent must not guess them */
export const ENCODING_NOTE = '## File encodings\nSome files may not be UTF-8 – Turkish text is often Windows-1254. Keep every file\'s encoding and line ends. If your tools show a file\'s letters as \uFFFD, change only what you were asked: Kurultay puts the file\'s encoding and its letters back after each edit. Never write letters you cannot see, and never "repair" a file\'s encoding yourself.';

/** a file the agent makes only to check something (seen: a Maven toolchains file left after a question) is not part of the work */
export const HELPER_NOTE = '## Your helper files\nA file you make only to find something out – a script, a config for a build or a test run, an output – is not part of the work: delete it before you end your turn. Leave in the project only the changes the person asked for; when they asked a question, leave the project as it was.';

/** seen: Cline fetched a JDK and wrote it into the person's Maven toolchains, OpenCode ran choco install, Goose fetched upstream code */
export const COMPUTER_NOTE = '## The computer is not yours\nDo not change the computer to get a build or a test to run, and do not fetch anything from the internet: no downloads, no installers or package managers putting tools on it (a JDK, an SDK, choco, winget), no settings outside the project (~/.m2, ~/.gitconfig, environment variables), no links. When something the work needs is missing or too old, say what it is and go on with what you can do without it – the person sets up their computer.';

/**
 * Where a skill the person asks for is written: Kurultay's skills, not the project – seen: OpenCode wrote
 * a project's skills into .opencode/skills (they reached Kurultay only as files of the project)
 */
export function skillsNote(own: string, global: string): string {
  return `## Skills you write\nWhen you are asked to write or change a skill, write it into Kurultay's skills – never into the project (.opencode, .qwen, .agents, .claude or any other folder of it). The skills of this project are in ${own}; a skill for every project goes into ${global}. A skill is a folder named as the skill (lowercase letters, digits and hyphens) with a SKILL.md in it, which starts with a frontmatter giving its name and description; its other files (scripts/, references/, assets/) go beside SKILL.md in that folder.`;
}

export function platformNote(platform: NodeJS.Platform = process.platform, unixShell = false): string {
  if (platform === 'win32' && unixShell) return '## This computer runs Windows\nCommands run in your own bash, which has the Unix tools built in (ls, grep, sed, cat …) on Windows too. Windows programs (javac, mvn, cl, python) run as usual. Paths use backslashes: in a command write them in quotes ("C:\\dir\\file") or with "/".';
  if (platform === 'win32') return '## This computer runs Windows\nCommands run on Windows: Unix tools such as tail, head, grep, sed, cat or ls -la may not be there. Use the tools Windows has, Python, or read the files yourself – do not pipe through Unix tools. Paths use backslashes.';
  if (platform === 'darwin') return '## This computer runs macOS\nCommands run in a Unix shell on macOS: the tools are the BSD ones (sed -i needs an argument, no GNU-only options).';
  return `## This computer runs ${platform === 'linux' ? 'Linux' : platform}\nCommands run in a Unix shell.`;
}

export function agentGuidance(root: string, stateDir: string, opts: GuidanceOptions = {}): Guidance {
  const ownSkills = join(stateDir, 'skills');
  const globalSkills = join(kurultayHome(), 'skills');
  const reg = registry(root, stateDir, opts);
  // every skill the agent may use; the review ones are for reviews
  const skills = reg.skills.filter((s) => !s.hidden && s.tag !== 'review');
  const rulesDir = join(stateDir, 'rules');
  const rules = existsSync(rulesDir) ? readdirSync(rulesDir).filter((f) => f.endsWith('.md') && !/review/i.test(f)).sort().map((f) => ({ name: f.replace(/\.md$/, ''), body: readFileSync(join(rulesDir, f), 'utf8') })).filter((r) => r.body.trim()) : [];
  const c = opts.commands ?? {};
  const commands = (['build', 'test', 'lint'] as const).filter((k) => c[k]?.trim()).map((k) => `- ${k === 'build' ? 'Build' : k === 'test' ? 'Tests' : 'Lint'}: \`${c[k]!.trim()}\``);
  const parts: string[] = [GUIDANCE_HEAD];
  let used = parts[0].length;
  const add = (s: string): boolean => {
    if (used + s.length > MAX) return false;
    parts.push(s);
    used += s.length;
    return true;
  };
  add(platformNote(opts.platform ?? process.platform, opts.unixShell));
  add(LANGUAGE_NOTE);
  add(ENCODING_NOTE);
  add(HELPER_NOTE);
  add(COMPUTER_NOTE);
  if (opts.writesSkills) add(skillsNote(opts.writesSkills, globalSkills));
  if (commands.length) add(`## Build and tests of this project\nUse these commands to build and test (run them from the project folder):\n${commands.join('\n')}`);
  for (const r of rules) add(`## Rule: ${r.name}\n${r.body.trim()}`);
  // given in full: the "always" ones, and the ones of the steps the whole work goes through (a Jira issue)
  const full = (x: Skill) => x.always || !!opts.steps?.includes(x.tag);
  const given: Skill[] = [];
  const long: Skill[] = [];
  for (const s of skills.filter(full)) (add(`## Skill: ${s.name}\n${body(s.path)}`) ? given : long).push(s);
  // no skill is left out without a word: one there is no room for is named with its file, and is to be read
  if (long.length) parts.push(`These skills apply to this work too, but are too long to be given here – read each file before you start:\n${long.map((s) => `- ${s.name}: ${s.description} (${s.path})`).join('\n')}`);
  const others = skills.filter((x) => !full(x));
  const when = (s: (typeof skills)[number]): string => [s.keywords.length ? `words: ${s.keywords.join(', ')}` : '', s.paths.length ? `files: ${s.paths.join(', ')}` : ''].filter(Boolean).join('; ');
  const list = (line: (s: Skill) => string): string => `Other skills – read the file when one applies to the work:\n${others.map(line).join('\n')}`;
  // (the same for the list: with little room left, the descriptions are cut short)
  if (others.length && !add(list((s) => `- ${s.name}: ${s.description}${when(s) ? ` [${when(s)}]` : ''} (${s.path})`))) parts.push(list((s) => `- ${s.name}: ${s.description.length > 80 ? `${s.description.slice(0, 79)}…` : s.description} (${s.path})`));
  return { text: parts.join('\n\n'), skills: given.map((x) => x.name), readRoots: [...new Set([ownSkills, globalSkills, ...skills.map((s) => s.dir)])] };
}

function body(file: string): string {
  try {
    return parseFrontmatter(readFileSync(file, 'utf8')).body.trim();
  } catch {
    return '';
  }
}
