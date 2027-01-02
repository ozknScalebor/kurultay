/**
 * Where a step of an agent reaches, by what it says: the folder a command runs in, the folders a search by file name looks
 * in, and whether a place is in the project. Judged by the words of a path ("proj/../x" is not in proj); what a link of the
 * project leads to belongs to the project, as for a command.
 */
import { realpathSync } from 'node:fs';
import { join, posix } from 'node:path';
import { atHome } from './opencode-acp.js';

/** the folder a command is to run in, when the step names one (Qwen Code's directory, OpenCode's workdir) */
export function commandDir(input: unknown, root: string): string {
  const raw = (input ?? {}) as Record<string, unknown>;
  const dir = [raw.directory, raw.workdir, raw.cwd].find((d): d is string => typeof d === 'string' && !!d.trim());
  return dir ? inFull(dir, root) : root;
}

/** a path as an agent gave it, in full (on Windows "D:x" is on that drive, wherever the project is) */
function inFull(p: string, root: string): string {
  const at = atHome(p);
  return /^([a-zA-Z]:)?[\\/]/.test(at) || (/^[a-zA-Z]:/.test(at) && /^[a-zA-Z]:/.test(root)) ? at : join(root, at);
}

/** is p (absolute, or relative to root) inside root? By where it points: root/../x is not. */
export function isInside(p: string, root: string): boolean {
  const norm = (x: string): string => { const s = posix.normalize(x.replace(/\\/g, '/')).replace(/\/+$/, ''); return process.platform === 'win32' ? s.toLowerCase() : s; };
  const a = norm(inFull(p, root));
  const r = norm(root);
  return a === r || a.startsWith(r + '/');
}

/** is p inside the project at root, also by another name of it? (A project opened through a link has two.) */
export function inProject(p: string, root: string): boolean {
  if (isInside(p, root)) return true;
  const at = inFull(p, root);
  const top = placeOf(root);
  return !!top && (isInside(at, top) || isInside(placeOf(at) ?? at, top));
}

/** where a path leads to when links are followed; none: there is nothing, or it is "C:" – the folder Kurultay itself is in on that drive */
function placeOf(p: string): string | undefined {
  if (process.platform === 'win32' && /^[a-zA-Z]:(?![\\/])/.test(p)) return undefined;
  try { return realpathSync.native(p); } catch { return undefined; }
}

/** The folders a search by file name looks in, in full; none: its pattern may go up again further on, it can be anywhere. */
export function searchPlaces(input: { pattern?: unknown; path?: unknown } | undefined, root: string): string[] | undefined {
  const { pattern, path } = input ?? {};
  const each = typeof pattern === 'string' ? alternatives(pattern) : undefined;
  if (!each) return undefined;
  const base = typeof path === 'string' && path ? inFull(path, root) : root;
  // (on Windows a "\" stands in paths, but the agent may take it for a part of a name's writing, as elsewhere: "\.\." is "..")
  const places = each.flatMap((p) => (process.platform === 'win32' ? [true, false] : [false]).map((parts) => searchPlace(p, base, parts)));
  return places.every((p): p is string => p !== undefined) ? [...new Set(places)] : undefined;
}

/** … of a pattern without alternatives: as far as it is plain (a folder may be called "project (1)") */
function searchPlace(pattern: string, base: string, /** a "\" stands between two folders */ parts: boolean): string | undefined {
  const [plain] = (parts ? /^(?:(?![@+!]\()[^*?[{])*/ : /^(?:(?![@+!]\()[^*?[{\\])*/).exec(pattern)!;
  const dir = plain === pattern ? plain : plain.replace(parts ? /[^\\/:]*$/ : /[^/]*$/, '');
  // may a later part be ".."? Also written with what a pattern may have: [.][.], \.\.
  const names = pattern.slice(dir.length).split(parts ? /[\\/]/ : '/').map((x) => (parts ? x : x.replace(/\\(.)/g, '$1')).replace(/\[(.)\]/g, '$1'));
  if (names.includes('..')) return undefined;
  // (a drive stays "C:/": "C:" alone is another folder)
  return posix.normalize((dir ? inFull(dir, base) : base).replace(/\\/g, '/')).replace(/(?<=[^:/])\/$/, '');
}

/** the patterns a pattern with {a,b} stands for; none: too many to look at */
function alternatives(pattern: string): string[] | undefined {
  // (a row of numbers or letters is a name, whichever it is)
  let all = [pattern.replace(/\{-?\w+\.\.-?\w+(\.\.-?\w+)?\}/g, 'x')];
  for (let i = 0; i < 20 && all.length < 1000; i++) {
    if (!all.some((p) => /\{[^{}]*\}/.test(p))) return all;
    all = all.flatMap((p) => {
      const m = /\{([^{}]*)\}/.exec(p);
      if (!m) return [p];
      const parts = m[1].split(',');
      return (parts.length > 1 ? parts : [`(${m[1]})`]).map((x) => p.slice(0, m.index) + x + p.slice(m.index + m[0].length));
    });
  }
  return undefined;
}
