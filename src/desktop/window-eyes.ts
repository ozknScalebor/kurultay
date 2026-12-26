/**
 * Pictures made ready for a model by the app's window, for files that did not come through it (those attached to a Jira
 * issue): it opens every format a browser does and makes a large picture smaller – nothing in the core can. The window
 * takes them one after the other; while there is none, or it does not answer, a picture goes as it is.
 */
import { randomUUID } from 'node:crypto';
import { isPicture } from '../attachments/extract.js';
import type { SeePicture } from '../integrations/jira-files.js';

type Seen = Awaited<ReturnType<SeePicture>>;

export class WindowEyes {
  private there = false;
  private readonly open = new Map<string, { name: string; data: Uint8Array; taken?: () => void; done: (seen: Seen) => void }>();

  /** `tell`: there is one to take (`next`). `takeMs`: how long the window has to take it, `lookMs`: to look at it */
  constructor(private readonly o: { tell: () => void; takeMs?: number; lookMs?: number }) {}

  /** the window takes the next picture (none: it says that it is there) */
  next(): { id: string; name: string; data: Uint8Array } | Record<string, never> {
    this.there = true;
    for (const [id, x] of this.open) {
      if (!x.taken) continue;
      x.taken();
      x.taken = undefined;
      return { id, name: x.name, data: x.data };
    }
    return {};
  }

  /** what the window made of it */
  seen(id: string, seen: Seen): void {
    this.open.get(id)?.done(seen);
  }

  readonly see: SeePicture = (name, data) => {
    if (!this.there || !isPicture(data, name)) return Promise.resolve(undefined);
    const id = randomUUID();
    return new Promise<Seen>((resolve) => {
      let timer = setTimeout(() => {
        // (it was closed: the next pictures do not wait for it)
        this.there = false;
        done(undefined);
      }, this.o.takeMs ?? 15_000);
      const done = (seen: Seen): void => {
        clearTimeout(timer);
        this.open.delete(id);
        resolve(seen);
      };
      const taken = (): void => {
        clearTimeout(timer);
        timer = setTimeout(() => done(undefined), this.o.lookMs ?? 60_000);
      };
      this.open.set(id, { name, data, taken, done });
      this.o.tell();
    });
  };
}
