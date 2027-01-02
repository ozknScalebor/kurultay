import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';

/** codes Windows gives for a moment while another program has the file open (an antivirus, a reader) */
const BUSY = new Set(['EPERM', 'EBUSY', 'EACCES']);

/** stand still: for the few steps that cannot wait any other way */
export const pause = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

/**
 * Put `tmp` in the place of `file` in one step (a crash never leaves half a file). On Windows the step fails
 * for a moment while another program has `file` open – an antivirus scanning it, a reader – so it is tried
 * again, for about 2 seconds, before it gives up; the temporary file goes then. A save of the settings was
 * lost that way: the window showed the change, the file did not keep it.
 */
export function replaceFile(tmp: string, file: string, o: { rename?: (from: string, to: string) => void; tries?: number; waitMs?: number } = {}): void {
  const rename = o.rename ?? renameSync;
  const tries = o.tries ?? 40;
  for (let i = 1; ; i++) {
    try {
      rename(tmp, file);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? '';
      if (!BUSY.has(code) || i >= tries) {
        rmSync(tmp, { force: true });
        throw e;
      }
      pause(o.waitMs ?? 50);
    }
  }
}

/**
 * The text of a file (undefined: it is not there). While another program has it for itself Windows refuses it for a
 * moment: it is asked for again, for about 2 seconds, before that is an error – what is in such a file is not taken for
 * nothing, and written over.
 */
export function readHeld(file: string, o: { read?: (file: string) => string; tries?: number; waitMs?: number } = {}): string | undefined {
  const read = o.read ?? ((f: string) => readFileSync(f, 'utf8'));
  // (elsewhere a refusal does not go away by itself)
  const tries = o.tries ?? (process.platform === 'win32' ? 40 : 1);
  for (let i = 1; ; i++) {
    try {
      return read(file);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? '';
      if (code === 'ENOENT' && !existsSync(file)) return undefined;
      if (!BUSY.has(code) || i >= tries) throw e;
      pause(o.waitMs ?? 50);
    }
  }
}

/**
 * Write a file in one step: the text goes to a file beside it, which then takes its place – a crash, a power cut or
 * a killed app never leaves half a file (a settings or state file cut in the middle was read as empty, and the next
 * write lost everything in it).
 */
export function writeFileAtomic(file: string, text: string): void {
  const tmp = `${file}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    writeFileSync(tmp, text);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  replaceFile(tmp, file);
}
