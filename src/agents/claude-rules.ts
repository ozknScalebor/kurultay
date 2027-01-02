/**
 * The rules a project has for Claude Code, for where it does not read them itself: in a Jira work and in a review none of
 * the project's settings count, and its CLAUDE.md goes with them. Which files these are, what they bring along, when they
 * are told and which the person leaves out is as in a session.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { decodeText } from '../util/encoding.js';
import { alternatives, globMatcher } from '../util/globs.js';
import { atHome } from './opencode-acp.js';
import { leadsTo, realPlace } from './places.js';
import { ruleHead } from './rule-head.js';
import { ruleText } from './rule-text.js';

/** `paths`: it holds for the files that match these */
export interface Rule { file: string; text: string; paths?: string[] }

/** how far one file may bring along the next */
const DEEP = 4;
/** a larger file is no text anybody wrote */
const LARGEST = 4 * 1024 * 1024;
const MOST_FILES = 1000;
/** so many patterns may the rules of a project have together, each "{a,b}" counted, and a long one as several: every file is held against all of them */
const MOST_PATTERNS = 10_000;
const LONG_PATTERN = 50;
/** the files that stand for rules by their name; AGENTS.md counts where there is none of them */
const OWN = ['CLAUDE.md', join('.claude', 'CLAUDE.md'), 'CLAUDE.local.md'];
/** what it reads along of the files a rule names, by their ending (none: README, Makefile): any other is only shown – a picture, also one that is text (svg, drawio), a notebook, a key */
const READ_ALONG = new Set('md txt text json yaml yml toml xml csv html htm css scss sass less js ts tsx jsx mjs cjs mts cts py pyi pyw rb erb rake go rs java kt kts scala c cpp cc cxx h hpp hxx cs swift sh bash zsh fish ps1 bat cmd env ini cfg conf config properties sql graphql gql proto vue svelte astro ejs hbs pug jade php pl pm lua r dart ex exs erl hrl clj cljs cljc edn hs lhs elm ml mli f f90 f95 for cmake make makefile gradle sbt rst adoc asciidoc org tex latex lock log diff patch'.split(' ').map((x) => `.${x}`));
const readAlong = (file: string): boolean => { const end = extname(file).toLowerCase(); return !end || READ_ALONG.has(end); };

const real = (p: string): string => realPlace(p) ?? p;
const isDir = (p: string): boolean => { try { return statSync(p).isDirectory(); } catch { return false; } };
/** the way from a folder to a place in it; none: it is not in it */
function wayTo(dir: string, place: string): string | undefined {
  const way = relative(dir, place);
  return way === '..' || way.startsWith(`..${sep}`) || isAbsolute(way) ? undefined : way;
}

/** a file of its own, as it is now; none: there is no file, or one no person wrote */
function stampOf(file: string): string | undefined {
  try {
    const s = statSync(file);
    return s.isFile() && s.size <= LARGEST ? `${s.mtimeMs} ${s.size} ${s.ino}` : undefined;
  } catch {
    return undefined;
  }
}

function textOf(file: string, named = false): string {
  try {
    if (!stampOf(file) || (named && !readAlong(file))) return '';
    const { text } = decodeText(readFileSync(file));
    return named && text.includes('\0') ? '' : text.replaceAll('\0', '');
  } catch {
    return '';
  }
}

/** the files the person leaves out (`claudeMdExcludes`: whole paths, also with *, **, ?, [ab], {a,b} and @(a|b)) */
export function leftOut(patterns: unknown): (file: string) => boolean {
  const plain = (p: string): string => (process.platform === 'win32' ? p.toLowerCase() : p).replaceAll('\\', '/');
  const all = (Array.isArray(patterns) ? patterns : []).filter((x) => typeof x === 'string').map(plain).filter(Boolean).map((p) => {
    const not = p.startsWith('!') && !p.startsWith('!(');
    const is = globMatcher(not ? p.slice(1) : p, true);
    return (f: string): boolean => is(f) !== not;
  });
  return (file) => all.some((is) => is(plain(file)));
}

/** small letters, each still one ("İ" gives two, and "?" means one) */
const small = (s: string): string => s.replace(/[^]/gu, (c) => { const l = c.toLowerCase(); return l.length === c.length ? l : c; });

/** For which files does a rule hold (by their way from the folder the rule belongs to)? As in a .gitignore: a pattern without a "/" at any depth, a folder for all that is in it, and "!x" not for x – but where the folder it is in was meant */
export function holdsFor(patterns: string[]): (way: string) => boolean {
  const all = patterns.map((x) => {
    const not = x.startsWith('!');
    const p = small(not ? x.slice(1) : x);
    const plain = p.replace(/^\/|\/$/g, '');
    return { not, folder: p.endsWith('/'), is: plain ? globMatcher(/\//.test(p.replace(/\/$/, '')) ? plain : `**/${plain}`) : () => false };
  });
  return (way) => {
    const parts = small(way).split(/[\\/]/);
    // (the folders it is in, the outermost first, and the file)
    return parts.some((_, i) => {
      const at = parts.slice(0, i + 1).join('/');
      return all.reduce((yes, p) => ((!p.folder || i < parts.length - 1) && p.is(at) ? !p.not : yes), false);
    });
  };
}

/** the files of .claude/rules, also in its folders – each once: a link may lead back to where it is. Those a link brings from elsewhere are left out, as where nobody was asked about them */
function inRules(dir: string, top: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const walk = (d: string): void => {
    const at = real(d);
    if (seen.has(at) || seen.size + out.length >= MOST_FILES || wayTo(top, at) === undefined) return;
    seen.add(at);
    let all: string[] = [];
    try { all = readdirSync(d).sort(); } catch { /* none */ }
    for (const name of all) {
      const f = join(d, name);
      if (isDir(f)) walk(f);
      else if (name.endsWith('.md') && out.length < MOST_FILES && wayTo(top, real(f)) !== undefined) out.push(f);
    }
  };
  walk(dir);
  return out;
}

/** the repository a folder is in: as far up as its rules go; in none, they are its own */
function topOf(cwd: string): string {
  for (let d = cwd; ; d = dirname(d)) {
    if (existsSync(join(d, '.git'))) return d;
    if (dirname(d) === d) return cwd;
  }
}

/** the folders from one down to another that is in it, both with them */
function down(from: string, to: string): string[] {
  const way = wayTo(from, to);
  return way === undefined ? [] : [from, ...(way ? way.split(sep).map((_, i, all) => join(from, ...all.slice(0, i + 1))) : [])];
}

/** which files count, as the person has set it for Claude Code (/config, "Project instructions") */
function countedFiles(settings: Record<string, unknown> | undefined): string {
  const all = settings?.pluginConfigs as Record<string, { options?: { instructionFiles?: unknown } } | undefined> | undefined;
  const set = ['cc-plugin-agents-md@builtin', 'agents-md@builtin'].map((id) => all?.[id]?.options?.instructionFiles).find((x) => typeof x === 'string');
  return (set as string | undefined) ?? 'claude-md-or-agents-md';
}

/** what a settings file of the project says (only which files it leaves out is taken from it) */
function saidIn(file: string): Record<string, unknown> | undefined {
  try {
    return (JSON.parse(textOf(file) || '{}') as Record<string, unknown> | null) ?? undefined;
  } catch {
    return undefined;
  }
}

/** the folder a work tree was made from: a Jira work has one of its own, and the person knows only theirs */
function madeFrom(top: string): string | undefined {
  try {
    const git = join(top, '.git');
    const at = statSync(git).isFile() ? /^gitdir: (.+)$/m.exec(readFileSync(git, 'utf8'))?.[1]?.trim() : undefined;
    const all = at && dirname(resolve(top, at));
    return all && basename(all) === 'worktrees' && basename(dirname(all)) === '.git' ? dirname(dirname(all)) : undefined;
  } catch {
    return undefined;
  }
}

/** one look for what has to be told. `told`: where the files are that are known already; `seen`: those it came past, and how deep; `at`: where a name leads */
interface Look { told: Set<string>; seen: Map<string, number>; at: Map<string, string | undefined> }
const lookFor = (told: Set<string>): Look => ({ told, seen: new Map(), at: new Map() });

interface Read { stamp: string; text: string; names: string[][]; paths?: string[]; holds?: (way: string) => boolean; many: number }

export class ProjectRules {
  private readonly cwd: string;
  private readonly top: string;
  private readonly files: string;
  private readonly out: (file: string) => boolean;
  /** does AGENTS.md count? Not where there is a file of Claude Code's own, here or above: for the whole conversation */
  private readonly agents: boolean;
  private readonly known = new Map<string, Read>();
  /** how many patterns they have together */
  private patterns = 0;

  /** `as`: the folder it works in, by the name it has there; `settings`: the person's for Claude Code */
  constructor(private readonly as: string, settings?: Record<string, unknown>) {
    this.cwd = real(as);
    this.top = topOf(this.cwd);
    this.files = countedFiles(settings);
    const out = leftOut([settings, ...['settings.json', 'settings.local.json'].map((f) => saidIn(join(this.cwd, '.claude', f)))].flatMap((s) => s?.claudeMdExcludes ?? []));
    const from = madeFrom(this.top);
    // (by the name the folder was opened with, too, and by the place the person has it at)
    this.out = (file) => [[this.cwd, as], [this.top, from]].some(([dir, by]) => { const way = by && wayTo(dir!, file); return !!way && out(join(by!, way)); }) || out(file);
    this.agents = this.files === 'claude-md-and-agents-md' || (this.files === 'claude-md-or-agents-md' && !down(this.top, this.cwd).some((d) => this.hasOwn(d)));
  }

  private hasOwn(dir: string): boolean {
    return OWN.map((f) => join(dir, f)).some((f) => !this.out(f) && !!this.read(f)?.text);
  }

  /** what stands in a file, read again when it changed */
  private read(file: string, named = false): Read | undefined {
    const stamp = stampOf(file);
    if (!stamp) return undefined;
    const before = this.known.get(file);
    if (before?.stamp === stamp) return before;
    const { paths, body } = ruleHead(textOf(file, named));
    const many = (paths ?? []).reduce((n, p) => (n > MOST_PATTERNS ? n : alternatives(p).reduce((m, x) => m + 1 + Math.floor(x.length / LONG_PATTERN), n)), 0);
    this.patterns += many - (before?.many ?? 0);
    const now = { stamp, many, ...ruleText(body), ...(paths && this.patterns <= MOST_PATTERNS ? { paths, holds: holdsFor(paths) } : {}) };
    this.known.set(file, now);
    return now;
  }

  /** the place of a file of the project that a name leads to. Only what is in it: nobody is asked whether another may be read */
  private placeOf(file: string, look: Look): string | undefined {
    if (!look.at.has(file)) {
      const at = real(file);
      look.at.set(file, wayTo(this.top, at) !== undefined && stampOf(file) ? at : undefined);
    }
    return look.at.get(file);
  }

  /** A file and what it names with "@", behind it – also where it is known itself: what it names may not be (the model read it itself) */
  private rule(file: string, look: Look, of?: string, deep = 0): Rule[] {
    const at = look.at.get(file) ?? real(file);
    // (files that all name each other have more ways than anybody can walk. One that comes again nearer is followed again:
    // what it names may have been too deep the first time)
    if ((look.seen.get(at) ?? Infinity) <= deep || this.out(file)) return [];
    const it = this.read(file, !!deep);
    if (!it?.text) return [];
    look.seen.set(at, deep);
    const known = look.told.has(at);
    look.told.add(at);
    const more = deep >= DEEP ? [] : it.names.flatMap((ways) => {
      const next = ways.map((w) => atHome(w)).map((w) => (isAbsolute(w) ? resolve(w) : resolve(dirname(file), w))).find((f) => this.placeOf(f, look) !== undefined);
      return next ? this.rule(next, look, undefined, deep + 1) : [];
    });
    return [...(known ? [] : [{ file, text: it.text, ...(of && it.paths ? { paths: it.paths } : {}) }]), ...more];
  }

  /** The rules of one folder. `file`: the one they are told with – of `.claude/rules` those for such files, too; `all`: also what holds for every file */
  private ofFolder(dir: string, look: Look, all: boolean, files: string[] = []): Rule[] {
    const named = (names: string[]): Rule[] => (all ? names.flatMap((f) => this.rule(join(dir, f), look)) : []);
    const ways = files.map((f) => wayTo(dir, f)).filter((w) => w !== undefined);
    const rules = inRules(join(dir, '.claude', 'rules'), this.top).filter((f) => {
      // (one that a link brings is left out by where it stands, too)
      if (this.out(real(f))) return false;
      const holds = this.read(f)?.holds;
      return holds ? ways.some(holds) : all;
    });
    const below = !!wayTo(this.cwd, dir);
    // (.claude/AGENTS.md of a folder below it does not read)
    const agents = this.agents && (!below || this.files === 'claude-md-and-agents-md' || !this.hasOwn(dir));
    return [...named(OWN.slice(0, 2)), ...rules.flatMap((f) => this.rule(f, look, dir)), ...named(OWN.slice(2)), ...(agents ? named(below ? ['AGENTS.md'] : ['AGENTS.md', join('.claude', 'AGENTS.md')]) : [])];
  }

  /** Those that hold from the start: of the folder it works in, and as far up as its repository goes, the outermost first */
  atStart(told = new Set<string>()): Rule[] {
    const look = lookFor(told);
    return this.files === 'managed-only' ? [] : down(this.top, this.cwd).flatMap((d) => this.ofFolder(d, look, true));
  }

  /** Those that come with a file of the project: of the folders below that it is in, and those for files like it */
  withFile(file: string, told: Set<string>): Rule[] {
    const at = leadsTo(file);
    if (!wayTo(this.cwd, at)) return [];
    // (by its name, and by where that leads: a folder may have two)
    const named = wayTo(this.as, file) ?? wayTo(this.cwd, file);
    const files = [...new Set([...(named ? [join(this.cwd, named)] : []), at])];
    // (what it reads itself it need not be told)
    told.add(real(file));
    const below = [...new Set(files.flatMap((f) => down(this.cwd, dirname(f)).slice(1)))];
    const look = lookFor(told);
    return [...down(this.top, this.cwd).flatMap((d) => this.ofFolder(d, look, false, files)), ...below.flatMap((d) => this.ofFolder(d, look, true, files))];
  }
}

/** how Kurultay begins when it tells rules later than with the system prompt */
export const TOLD = 'The rules of this project';
const CUT = /<persisted-output>\nOutput too large [^\n]*?saved to: ([^\n]+?[\\/]hook-[\w-]+-additionalContext\.txt)\n[\s\S]*?<\/persisted-output>/g;

/**
 * What a hook says is put into a file when it is longer than 10,000 letters, and the model is shown how it begins. Rules
 * are told whole: a small model does not go and read the rest, and would not know that it misses any.
 */
export function rulesWhole(text: string): string {
  return !text.includes(TOLD) ? text : text.replace(CUT, (cut, file: string) => {
    const whole = textOf(file).trim();
    return whole.startsWith(TOLD) ? whole : cut;
  });
}

export const rulesText = (rules: Rule[]): string => rules.map((r) => `From ${r.file}${r.paths ? ` (for ${r.paths.join(', ')})` : ''}:\n\n${r.text}`).join('\n\n');
