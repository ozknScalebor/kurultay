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

export function platformNote(platform: NodeJS.Platform = process.platform, unixShell = false): string {
  if (platform === 'win32' && unixShell) return '## This computer runs Windows\nCommands run in your own bash, which has the Unix tools built in (ls, grep, sed, cat …) on Windows too. Windows programs (javac, mvn, cl, python) run as usual; paths use backslashes.';
  if (platform === 'win32') return '## This computer runs Windows\nCommands run on Windows: Unix tools such as tail, head, grep, sed, cat or ls -la may not be there. Use the tools Windows has, Python, or read the files yourself – do not pipe through Unix tools. Paths use backslashes.';
  if (platform === 'darwin') return '## This computer runs macOS\nCommands run in a Unix shell on macOS: the tools are the BSD ones (sed -i needs an argument, no GNU-only options).';
  return `## This computer runs ${platform === 'linux' ? 'Linux' : platform}\nCommands run in a Unix shell.`;
}

export function agentGuidance(root: string, stateDir: string, opts: GuidanceOptions = {}): Guidance {
  const ownSkills = join(stateDir, 'skills');
  const globalSkills = join(kurultayHome(), 'skills');
  const extra = [...(existsSync(globalSkills) ? [globalSkills] : []), ...(opts.extraPaths ?? [])];
  const reg = SkillRegistry.discover(root, { stateDir, extraPaths: extra, disabled: opts.disabled, includeUser: !!opts.includeUser });
  // every skill the agent may use; the review ones are for reviews
  const skills = reg.skills.filter((s) => !s.hidden && s.tag !== 'review');
  const rulesDir = join(stateDir, 'rules');
  const rules = existsSync(rulesDir) ? readdirSync(rulesDir).filter((f) => f.endsWith('.md') && !/review/i.test(f)).sort().map((f) => ({ name: f.replace(/\.md$/, ''), body: readFileSync(join(rulesDir, f), 'utf8') })).filter((r) => r.body.trim()) : [];
  const c = opts.commands ?? {};
  const commands = (['build', 'test', 'lint'] as const).filter((k) => c[k]?.trim()).map((k) => `- ${k === 'build' ? 'Build' : k === 'test' ? 'Tests' : 'Lint'}: \`${c[k]!.trim()}\``);
  const parts: string[] = [GUIDANCE_HEAD];
  let used = parts[0].length;
  const add = (s: string): void => {
    if (used + s.length > MAX) return;
    parts.push(s);
    used += s.length;
  };
  add(platformNote(opts.platform ?? process.platform, opts.unixShell));
  add(LANGUAGE_NOTE);
  add(ENCODING_NOTE);
  add(HELPER_NOTE);
  add(COMPUTER_NOTE);
  if (commands.length) add(`## Build and tests of this project\nUse these commands to build and test (run them from the project folder):\n${commands.join('\n')}`);
  for (const r of rules) add(`## Rule: ${r.name}\n${r.body.trim()}`);
  for (const s of skills.filter((x) => x.always)) add(`## Skill: ${s.name}\n${body(s.path)}`);
  const others = skills.filter((x) => !x.always);
  const when = (s: (typeof skills)[number]): string => [s.keywords.length ? `words: ${s.keywords.join(', ')}` : '', s.paths.length ? `files: ${s.paths.join(', ')}` : ''].filter(Boolean).join('; ');
  if (others.length) add(`Other skills – read the file when one applies to the work:\n${others.map((s) => `- ${s.name}: ${s.description}${when(s) ? ` [${when(s)}]` : ''} (${s.path})`).join('\n')}`);
  return { text: parts.join('\n\n'), skills: skills.filter((x) => x.always).map((x) => x.name), readRoots: [...new Set([ownSkills, globalSkills, ...skills.map((s) => s.dir)])] };
}

function body(file: string): string {
  try {
    return parseFrontmatter(readFileSync(file, 'utf8')).body.trim();
  } catch {
    return '';
  }
}
