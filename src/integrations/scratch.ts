/**
 * Throwaway files of a run: a self-check, a script that reproduces a bug, a temporary folder. The
 * agent is told to put them under SCRATCH_DIR; they are never applied to the project or committed.
 * New files it puts elsewhere are recognised by their names (repro.py, selfcheck_test.c, tmp/…)
 * before a commit – unless the task asks for that file by name.
 */

export const SCRATCH_DIR = '.kurultay-scratch';

/** a path under SCRATCH_DIR */
export function inScratchDir(path: string): boolean {
  return path === SCRATCH_DIR || path.startsWith(`${SCRATCH_DIR}/`);
}

const SCRATCH_FOLDER = /^(\.kurultay-scratch|tmp|scratch|scratchpad)$/i;
const SCRATCH_NAME = /^(repro(duce)?([-_.]|$)|self[-_]?check|scratch([-_.]|$)|quick[-_]?test([-_.]|$)|(check|test|verify)[-_]fix([-_.]|$))/i;

/**
 * A NEW file (not in the project before) that looks like a throwaway check. `task` is the text of
 * the work: a file it names is wanted, not throwaway.
 */
export function looksLikeScratch(path: string, task = ''): boolean {
  if (inScratchDir(path)) return true;
  const parts = path.split('/');
  const name = parts[parts.length - 1];
  if (!parts.slice(0, -1).some((p) => SCRATCH_FOLDER.test(p)) && !SCRATCH_NAME.test(name)) return false;
  return !(name.length > 2 && task.toLowerCase().includes(name.toLowerCase()));
}
