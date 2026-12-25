import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

/**
 * A git that waits: a script in front of the real one on the PATH that holds every command with a given word until it is
 * let go – a slow disk, a server that does not answer. (Not on Windows: there `git` is found as git.exe only.)
 */
export function slowGit(): { /** hold the commands with this word in them */ hold(word: string): void; free(): void; /** a held command waits now */ waits(): boolean; close(): void } {
  const dir = mkdtempSync(join(tmpdir(), 'k-slow-git-'));
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const [word, waiting] = [join(dir, 'word'), join(dir, 'waiting')];
  writeFileSync(join(dir, 'git'), `#!/bin/sh
if [ -f '${word}' ]; then
  w=$(cat '${word}')
  case " $* " in *" $w "*) : > '${waiting}'; while [ -f '${word}' ]; do sleep 0.05; done;; esac
fi
exec '${real}' "$@"
`);
  chmodSync(join(dir, 'git'), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${dir}${delimiter}${path}`;
  const free = () => rmSync(word, { force: true });
  return {
    hold: (w) => {
      rmSync(waiting, { force: true });
      writeFileSync(word, w);
    },
    free,
    waits: () => existsSync(waiting),
    close: () => {
      free();
      process.env.PATH = path;
    },
  };
}
