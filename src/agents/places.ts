/**
 * Where a step of an agent reaches, by what it says: the folder a command runs in, the folders a search by file name looks
 * in, and whether a place is in the project. Judged by the words of a path ("proj/../x" is not in proj) and by the way the
 * system goes it ("proj/link/.." is the folder above the one the link leads to); what a link of the project leads to
 * belongs to the project, as for a command.
 */
import { lstatSync, realpathSync } from 'node:fs';
import { join, posix } from 'node:path';
import { atHome } from './opencode-acp.js';

/** the folder a command is to run in, when the step names one: `names` are the arguments the agent's tool has for it (AgentSpec.folder) – it leaves out any other, and the command runs in the project */
export function commandDir(input: unknown, root: string, names: string[]): string {
  const raw = (input ?? {}) as Record<string, unknown>;
  const dir = raw[names.find((n) => raw[n] !== undefined) ?? ''];
  return typeof dir === 'string' && dir.trim() ? asSystem(inFull(dir, root)) : root;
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
  let at = '/';
  for (const part of p.split('/')) at = part === '..' ? posix.dirname(isLink(at) ? realPlace(at) ?? at : at) : posix.join(at, part);
  return at;
}

function isLink(p: string): boolean {
  try { return lstatSync(p).isSymbolicLink(); } catch { return false; }
}

/** is p (absolute, or relative to root) inside root? By where it points: root/../x is not. */
export function isInside(p: string, root: string): boolean {
  const at = inFull(p, root);
  const win = process.platform === 'win32' || /^[a-zA-Z]:/.test(root);
  const norm = (x: string, parts = true): string => {
    // (Windows may take the blanks and dots behind a ".." for nothing)
    const y = parts ? x.replace(/\\/g, '/') : x;
    const s = posix.normalize(win ? y.replace(/(^|\/)\.[. ]*\.[. ]*(?=\/|$)/g, '$1..') : y).replace(/\/+$/, '');
    return process.platform === 'win32' ? s.toLowerCase() : s;
  };
  const within = (a: string, r: string): boolean => a === r || a.startsWith(r + '/');
  // (elsewhere a "\" is a letter of a name: "/w\x" is not in /w)
  return [at, asSystem(at)].every((a) => within(norm(a), norm(root)) && (win || within(norm(a, false), norm(root, false))));
}

/** is p inside the project at root, also by another name of it? (A project opened through a link has two.) */
export function inProject(p: string, root: string): boolean {
  if (isInside(p, root)) return true;
  const at = inFull(p, root);
  const top = realPlace(root);
  return !!top && (isInside(at, top) || isInside(realPlace(at) ?? at, top));
}

/** where a path leads to when links are followed; none: there is nothing, or it is "C:" – the folder Kurultay itself is in on that drive */
export function realPlace(p: string): string | undefined {
  if (process.platform === 'win32' && /^[a-zA-Z]:(?![\\/])/.test(p)) return undefined;
  try { return realpathSync.native(p); } catch { return undefined; }
}

/**
 * A path as Qwen Code takes it from the model: the blanks around it left out, and (not on Windows) the "\" a shell needs
 * before a blank or a bracket, too. What it tells Kurultay is the path as the model wrote it: " ../x" looked like a folder " .." of the project.
 */
export function asQwenReads(p: string): string {
  const at = p.trim();
  return process.platform === 'win32' ? at : at.replace(/\\([ \t()[\]{};|*?$`'"#&<>!~,])/g, '$1');
}

/** The folders a search by file name looks in, in full; none: its pattern may go up again further on, it can be anywhere. */
export function searchPlaces(input: { pattern?: unknown; path?: unknown } | undefined, root: string): string[] | undefined {
  const { pattern, path } = input ?? {};
  const each = typeof pattern === 'string' ? alternatives(pattern) : undefined;
  if (!each) return undefined;
  const base = typeof path === 'string' && path ? inFull(path, root) : root;
  // (on Windows a "\" stands in paths, but the agent may take it for a part of a name's writing, as elsewhere: "\.\." is "..")
  const places = each.flatMap((p) => (process.platform === 'win32' ? [true, false] : [false]).map((parts) => searchPlace(p, base, parts)));
  // (a drive stays "C:/": "C:" alone is another folder)
  return places.every((p): p is string => p !== undefined) ? [...new Set(places.flatMap((p) => [p, asSystem(p)]).map((p) => posix.normalize(p.replace(/\\/g, '/')).replace(/(?<=[^:/])\/$/, '')))] : undefined;
}

/** … of a pattern without alternatives: as far as it is plain (a folder may be called "project (1)", also written "project\ \(1\)") */
function searchPlace(pattern: string, base: string, /** a "\" stands between two folders */ parts: boolean): string | undefined {
  const [plain] = (parts ? /^(?:(?![@+!]\()[^*?[{])*/ : process.platform === 'win32' ? /^(?:(?![@+!]\()[^*?[{\\])*/ : /^(?:\\.|(?![@+!]\()[^*?[{\\])*/s).exec(pattern)!;
  const dir = plain === pattern ? plain : plain.replace(parts ? /[^\\/:]*$/ : /[^/]*$/, '');
  const name = (x: string): string => (parts ? x : x.replace(/\\(.)/gs, '$1'));
  // may a later part be ".."? Also written with what a pattern may have: [.][.], \.\.
  const names = pattern.slice(dir.length).split(parts ? /[\\/]/ : '/').map((x) => name(x).replace(/\[(.)\]/g, '$1'));
  if (names.includes('..')) return undefined;
  return dir ? inFull(name(dir), base) : base;
}

/** {a,b}, but not the written brace \{ */
const GROUP = process.platform === 'win32' ? /\{([^{}]*)\}/ : /(?<!\\)\{([^{}]*)\}/;

/** the patterns a pattern with {a,b} stands for; none: too many to look at */
function alternatives(pattern: string): string[] | undefined {
  // (a row of numbers or letters is a name, whichever it is)
  let all = [pattern.replace(/\{-?\w+\.\.-?\w+(\.\.-?\w+)?\}/g, 'x')];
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
