import { constants, copyFileSync, existsSync, mkdirSync, readdirSync, readlinkSync, statSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * Copy a file or a folder tree. Used instead of fs.cpSync: on Windows, Node 22's cpSync copies
 * nothing (or into a garbled folder) when a path holds non-ASCII letters – a project under
 * "çalışma alanı" would lose its files. copyFileSync, mkdirSync and readdirSync take such paths
 * as they are. The filter gets every path below src (files and folders); false skips it.
 */
export function copyTree(src: string, dst: string, filter?: (path: string) => boolean): void {
  const walk = (from: string, to: string): void => {
    for (const e of readdirSync(from, { withFileTypes: true })) {
      const s = join(from, e.name);
      if (filter && !filter(s)) continue;
      const d = join(to, e.name);
      if (e.isDirectory()) {
        mkdirSync(d, { recursive: true });
        walk(s, d);
      } else if (e.isSymbolicLink()) {
        if (!existsSync(d)) symlinkSync(readlinkSync(s), d);
      } else if (e.isFile()) {
        copyFileSync(s, d, constants.COPYFILE_FICLONE);
      }
    }
  };
  if (!statSync(src).isDirectory()) {
    mkdirSync(dirname(dst), { recursive: true });
    copyFileSync(src, dst, constants.COPYFILE_FICLONE);
    return;
  }
  mkdirSync(dst, { recursive: true });
  walk(src, dst);
}
