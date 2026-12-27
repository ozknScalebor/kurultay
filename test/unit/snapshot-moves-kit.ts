import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { rewindCheckpoint } from '../../src/agents/checkpoint.js';
import { FolderSnapshot } from '../../src/agents/snapshot.js';
import { tmpProject } from '../helpers.js';

/** A repository with two branches and one turn in it, for the tests of what git itself brings into a folder while an agent works (agents-snapshot-moves*.test.ts). */

export const g = (root: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
/** main and the branch "other", on which a.txt and b.txt are others, c.txt is gone and d/e.txt and f.txt are new; the folder is on main */
export const project = (o: { config?: Record<string, string>; init?: string[]; files?: Record<string, string>; other?: Record<string, string> } = {}) => {
  const root = tmpProject({ 'a.txt': 'a1\na2\n', 'b.txt': 'b1\n', 'c.txt': 'c1\n', 'same.txt': 'same\n', ...o.files }, { prefix: 'k-snap-brought-' });
  g(root, 'init', '-q', '-b', 'main', ...(o.init ?? []));
  // (Git for Windows writes the files with its own line ends otherwise: a test that is about them says so)
  for (const [k, v] of Object.entries({ 'core.autocrlf': 'false', ...o.config })) g(root, 'config', k, v);
  g(root, 'add', '-f', '.');
  g(root, 'commit', '-qm', 'one');
  g(root, 'checkout', '-qb', 'other');
  rmSync(join(root, 'd'), { force: true });
  mkdirSync(join(root, 'd'));
  for (const [f, text] of Object.entries({ 'a.txt': 'a1\nother\n', 'b.txt': 'other\n', 'd/e.txt': 'e1\n', 'f.txt': 'f1\n', ...o.other })) writeFileSync(join(root, f), text);
  rmSync(join(root, 'c.txt'));
  g(root, 'add', '-f', '-A', '.');
  g(root, 'commit', '-qm', 'two');
  g(root, 'checkout', '-q', 'main');
  return root;
};
/** a turn: its files as they are shown (at its end and while it works), what git brought, and what git says of the folder once the turn is discarded */
export const turn = async (root: string, act: () => void, folder = root) => {
  const store = join(root, '..', `${root.split(/[\\/]/).pop()}-store`);
  const before = await new FolderSnapshot(folder, store).take();
  act();
  const snap = new FolderSnapshot(folder, store);
  const look = [...(await snap.preview(before)).matchAll(/^diff --git a\/(\S+)/gm)].map((m) => m[1]);
  const d = await snap.since(before, { checkpoint: join(store, 'cp.json'), diff: join(store, 'd.diff'), label: 'x' });
  const files = d.files.map((f) => `${f.status[0]} ${f.path}`);
  assert.deepEqual(look, d.files.map((f) => f.path), 'the look while it works shows the same');
  if (files.length) rewindCheckpoint(folder, join(store, 'cp.json'));
  return { files, brought: d.brought?.files ?? 0, how: d.brought?.how, diff: d.diff, status: g(root, 'status', '--porcelain', '-uall').trim() };
};
export const put = (root: string, f: string, text: string) => writeFileSync(join(root, f), text);
export const commit = (root: string, files: Record<string, string>) => {
  for (const [f, text] of Object.entries(files)) put(root, f, text);
  g(root, 'add', '-A');
  g(root, 'commit', '-qm', `with ${Object.keys(files).join(', ')}`);
};
export const ten = Array.from({ length: 10 }, (_, i) => `line ${i}\n`).join('');
