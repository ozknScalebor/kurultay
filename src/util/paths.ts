import { existsSync } from 'node:fs';
import { isAbsolute, join, normalize, relative, sep } from 'node:path';

/** A path inside the project as git writes it (posix, relative); a path outside it, or into .git or the state folder, is refused. */
export function safeRelPath(root: string, p: string): string {
  let s = (p ?? '').trim().replace(/^["'`]|["'`]$/g, '');
  if (!s) throw new Error('empty file path');
  // a diff's a/… b/… prefix – unless the project has a folder named a or b and the path is in it
  if (/^[ab]\/[^/]/.test(s) && (!existsSync(join(root, s[0])) || (!existsSync(join(root, s)) && existsSync(join(root, s.slice(2)))))) s = s.slice(2);
  const abs = isAbsolute(s) ? normalize(s) : normalize(join(root, s));
  const rel = relative(root, abs);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error(`path outside the project rejected: ${p}`);
  const posix = rel.split(sep).join('/');
  // git's own folder (a submodule's too) and Kurultay's state are never written by the agent
  if (/(?:^|\/)\.git(?:\/|$)|^\.kurultay(?:\/|$)/.test(posix)) throw new Error(`protected folder: ${p}`);
  return posix;
}
