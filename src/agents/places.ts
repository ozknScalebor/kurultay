/**
 * Where a step of an agent reaches, by what it says: the folder a command runs in, the folders a search by file name looks
 * in, and whether a place is in the project. Judged by the words of a path ("proj/../x" is not in proj) and by the way the
 * system goes it ("proj/link/.." is the folder above the one the link leads to); what a link of the project leads to
 * belongs to the project, as for a command.
 */
import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, join, parse, posix, relative, resolve, sep } from 'node:path';
import { atHome } from './opencode-acp.js';

/**
 * The folders a command may be in when it starts: `names` are the arguments the agent's tool has for the folder of a step
 * (AgentSpec.folder) – it leaves out any other, and the command runs in the project. "link/.." is another folder by its
 * words (OpenCode takes it so, and a shell that is told it) than as the system goes it; and a shell that is not told how
 * it came there (`told`: it is, AgentSpec.tellsFolder) is in the folder a link leads to: "cd .." goes up from that one.
 * `inside`: the path stays in the project, whichever way it is gone (so the folder its link leads to belongs to it).
 */
export function commandDirs(input: unknown, root: string, names: string[], told = false): { dirs: string[]; inside: boolean } {
  const raw = (input ?? {}) as Record<string, unknown>;
  const dir = raw[names.find((n) => raw[n] !== undefined) ?? ''];
  const at = typeof dir === 'string' && dir.trim() ? inFull(dir, root) : root;
  const ways = at === root ? [root] : [...new Set([join(at), asSystem(at)])];
  // (Windows starts it under the name it is given)
  const led = told || process.platform === 'win32' ? [] : ways.map((d) => realPlace(d) ?? d);
  return { dirs: [...new Set([...ways, ...led])], inside: ways.every((d) => inProject(d, root)) };
}

/** a path as an agent gave it, in full, its ".." left in it (on Windows "D:x" is on that drive, wherever the project is) */
function inFull(p: string, root: string): string {
  const at = atHome(p);
  return /^([a-zA-Z]:)?[\\/]/.test(at) || (/^[a-zA-Z]:/.test(at) && /^[a-zA-Z]:/.test(root)) ? at : `${root}/${at}`;
}

/**
 * A full path without its "..", as the system goes it: behind a link, ".." is the folder above the one the link leads to.
 * (Windows takes ".." out by the words of the path, before it follows anything.)
 */
export function asSystem(p: string): string {
  if (process.platform === 'win32' || !p.startsWith('/')) return join(p);
  if (!/\/\.\.(\/|$)/.test(p)) return p;
  // (the system goes no path as long as this)
  if (p.length > 4096) return posix.normalize(p);
  let at: string[] = [];
  for (const part of p.split('/')) {
    if (part !== '..') {
      if (part && part !== '.') at.push(part);
      continue;
    }
    const here = `/${at.join('/')}`;
    if (isLink(here)) at = (realPlace(here) ?? here).split('/').slice(1);
    at.pop();
  }
  return `/${at.join('/')}`;
}

function isLink(p: string): boolean {
  try { return lstatSync(p).isSymbolicLink(); } catch { return false; }
}

/** is p (absolute, or relative to root) inside root? By where it points: root/../x is not. */
export function isInside(p: string, root: string): boolean {
  const at = inFull(p, root);
  return under(at, root) && under(asSystem(at), root);
}

/** is a full path in this folder, by the words of both */
function under(at: string, root: string): boolean {
  const win = process.platform === 'win32' || /^[a-zA-Z]:/.test(root);
  const norm = (x: string, parts: boolean): string => {
    // (Windows may take the blanks and dots behind a ".." for nothing)
    const y = parts ? x.replace(/\\/g, '/') : x;
    const s = posix.normalize(win ? y.replace(/(^|\/)\.[. ]*\.[. ]*(?=\/|$)/g, '$1..') : y).replace(/\/+$/, '');
    return process.platform === 'win32' ? s.toLowerCase() : s;
  };
  // (elsewhere a "\" is a letter of a name: "/w\x" is not in /w)
  return (win ? [true] : [true, false]).every((parts) => { const [a, r] = [norm(at, parts), norm(root, parts)]; return a === r || a.startsWith(`${r}/`); });
}

/** is p inside the project at root, also by another name of it? (A project opened through a link has two.) */
export function inProject(p: string, root: string): boolean {
  return inOneOf(p, [root]);
}

/** … in one of these folders (what the path leads to is asked once: it may be on a slow drive, and there can be a hundred of them) */
export function inOneOf(p: string, roots: string[]): boolean {
  const seen = new Map<string, { ways: string[]; real?: string[] }>();
  const of = (root: string): { ways: string[]; real?: string[] } => {
    const at = inFull(p, root);
    const known = seen.get(at) ?? { ways: [...new Set([at, asSystem(at)])] };
    seen.set(at, known);
    return known;
  };
  if (roots.some((r) => of(r).ways.every((a) => under(a, r)))) return true;
  return roots.some((r) => {
    const top = realPlace(r);
    if (!top) return false;
    const it = of(r);
    if (it.ways.every((a) => under(a, top))) return true;
    // (by its words, too: some of the agents' tools take the ".." out first)
    it.real ??= [...new Set([it.ways[0], join(it.ways[0])])].map(leadsTo);
    return it.real.every((a) => under(a, top));
  });
}

/** where a path leads to when links are followed; none: there is nothing, or it is "C:" – the folder Kurultay itself is in on that drive */
export function realPlace(p: string): string | undefined {
  if (process.platform === 'win32' && /^[a-zA-Z]:(?![\\/])/.test(p)) return undefined;
  try { return realpathSync.native(p); } catch { return undefined; }
}

/** … also of a full path to what is not there yet: as far as there is something, and the rest of the path behind it */
export function leadsTo(p: string): string {
  const there = realPlace(p);
  if (there || !isAbsolute(p)) return there ?? p;
  let at = parse(p).root;
  const parts = p.slice(at.length).split(process.platform === 'win32' ? /[\\/]+/ : /\/+/);
  for (let i = 0; i < parts.length; i++) {
    const next = realPlace(join(at, parts[i]));
    if (!next) return join(at, parts.slice(i).join('/'));
    at = next;
  }
  return at;
}

/**
 * A path as Qwen Code takes it from the model: the blanks around it left out, and (not on Windows) the "\" a shell needs
 * before a blank or a bracket, too. What it tells Kurultay is the path as the model wrote it: " ../x" looked like a folder " .." of the project.
 */
export function asQwenReads(p: string): string {
  const at = p.trim();
  return process.platform === 'win32' ? at : at.replace(/\\([ \t()[\]{};|*?$`'"#&<>!~,])/g, '$1');
}

/**
 * The project as Qwen Code calls it: links are followed, but what Windows knows by two names keeps the one it was opened
 * by – a short name ("PROJE~1"), the letter of a network drive. (realpathSync.native tells the other one)
 */
function asQwenStands(root: string): string {
  try { return realpathSync(root); } catch { return resolve(root); }
}

/** The folders a search by file name looks in, in full; none: its pattern may go up again further on, it can be anywhere. */
export function searchPlaces(input: { pattern?: unknown; path?: unknown } | undefined, root: string): string[] | undefined {
  const { pattern, path } = input ?? {};
  const base = typeof path === 'string' && path ? inFull(path, root) : root;
  // (it takes the folder it searches off a full pattern as the folder is called: "Proje [2024]" is a name there, and no pattern;
  // one it is not given is the project)
  const below = typeof pattern === 'string' && isAbsolute(pattern) && !/\{|(^|[\\/])\.\.([\\/]|$)/.test(pattern) ? relative(base === root ? asQwenStands(root) : resolve(base), pattern) : '';
  if (below && !/^\.\.([\\/]|$)/.test(below) && !isAbsolute(below)) return searchPlaces({ pattern: below.replaceAll(sep, '/'), path }, root);
  const each = typeof pattern === 'string' ? alternatives(pattern) : undefined;
  if (!each) return undefined;
  // (on Windows a "\" stands in paths, but the agent may take it for a part of a name's writing, as elsewhere: "\.\." is "..")
  const places = each.flatMap((p) => (process.platform !== 'win32' ? [false] : p.includes('\\') ? [true, false] : [true]).map((parts) => searchPlace(p, base, parts)));
  // (a drive stays "C:/": "C:" alone is another folder)
  const win = process.platform === 'win32' || /^[a-zA-Z]:/.test(root);
  return places.every((p): p is string => p !== undefined) ? [...new Set(places.flatMap((p) => [p, asSystem(p)]).map((p) => posix.normalize(win ? p.replace(/\\/g, '/') : p).replace(/(?<=[^:/])\/$/, '')))] : undefined;
}

/** … of a pattern without alternatives: as far as it is plain (a folder may be called "project (1)", also written "project\ \(1\)") */
function searchPlace(pattern: string, base: string, /** a "\" stands between two folders */ parts: boolean): string | undefined {
  const [plain] = (parts ? /^(?:(?![@+!]\()[^*?[{])*/ : /^(?:\\.|(?![@+!]\()[^*?[{\\])*/s).exec(pattern)!;
  const win = process.platform === 'win32';
  const dir = plain === pattern && (parts || !win) ? plain : plain.replace(parts ? /[^\\/:]*$/ : /[^/]*$/, '');
  // (on Windows "C:\proj" so written is a name in the folder it searches, "C:proj", and no drive)
  const name = (x: string): string => (parts ? x : x.replace(/\\(.)/gs, '$1').replace(win ? /^(?=[a-zA-Z]:[^/])/ : /^(?!)/, './'));
  // may a later part be ".."? Also written with what a pattern may have: [.][.], \.\.
  const names = pattern.slice(dir.length).split(parts ? /[\\/]/ : '/').map((x) => name(x).replace(/\[(.)\]/g, '$1'));
  if (names.includes('..')) return undefined;
  return dir ? inFull(name(dir), base) : base;
}

/** {a,b}, but not the written brace \{ */
const GROUP = process.platform === 'win32' ? /\{([^{}]*)\}/ : /(?<!\\)\{([^{}]*)\}/;

/** the patterns a pattern with {a,b} stands for; none: too many to look at */
function alternatives(pattern: string): string[] | undefined {
  // (a row of numbers or letters is a name, whichever it is – but between "Z" and "a" there is a "[", which begins a part
  // of the pattern: {Z..a}.] is [.], too)
  const row = /\{(-?\w+)\.\.(-?\w+)(?:\.\.-?\w+)?\}/g;
  if ([...pattern.matchAll(row)].some(([, a, b]) => /^[A-Z]$/i.test(a) && /^[A-Z]$/i.test(b) && /[a-z]/.test(a) !== /[a-z]/.test(b))) return undefined;
  let all = [pattern.replace(row, 'x')];
  for (let i = 0; i < 20 && all.length < 1000; i++) {
    if (!all.some((p) => GROUP.test(p))) return all;
    all = all.flatMap((p) => {
      const m = GROUP.exec(p);
      if (!m) return [p];
      const parts = m[1].split(',');
      return (parts.length > 1 ? parts : [`(${m[1]})`]).map((x) => p.slice(0, m.index) + x + p.slice(m.index + m[0].length));
    });
  }
  return undefined;
}
