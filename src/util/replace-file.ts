import { renameSync, rmSync } from 'node:fs';

/** codes Windows gives for a moment while another program has the file open (an antivirus, a reader) */
const BUSY = new Set(['EPERM', 'EBUSY', 'EACCES']);

const pause = (ms: number): void => {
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
