/**
 * Which pictures of a request a model's server takes. A server that cannot read one of them refuses the whole request,
 * and does not say which one it is: it is looked for – half of them are left out until the server takes the rest – and
 * only that one stays out.
 */
import { createHash } from 'node:crypto';

/** what a picture is called in all this (its URL is up to some MB of text) */
export const pictureId = (url: string): string => createHash('sha256').update(url).digest('base64');

/**
 * A picture of a request goes, or why not: its server refused it (`said`: its words), takes only so many at once, or
 * there is no room for it in the model's window.
 */
export type Goes = true | { said: string } | 'most' | 'room';

/**
 * What is known of a picture: its server took it (`good`), or refused it with these words (`said`). `found`: it was the
 * one that is refused, and no other (0: it was not) – when, or when it was tried again (a count); `again`: it may go once more.
 */
interface Known { good: boolean; said: string; found: number; again: boolean }

/** what the server of one model did with the pictures of a conversation */
export class PictureMemory {
  private readonly known = new Map<string, Known>();
  private count = 0;

  /**
   * A new work begins (a message, a question): the pictures its server refused go once more – it may have been started
   * anew since, or did not like something else then.
   */
  again(): void {
    for (const x of this.known.values()) x.again = true;
  }

  good(id: string): boolean {
    return this.known.get(id)?.good === true;
  }

  /** its server refused it, and it does not go now: the server's words */
  held(id: string): string | undefined {
    const x = this.known.get(id);
    return x && !x.good && !x.again ? x.said : undefined;
  }

  found(id: string): number {
    return this.known.get(id)?.found ?? 0;
  }

  hold(id: string, said: string, found = false): void {
    this.known.set(id, { good: false, said, found: found ? ++this.count : this.found(id), again: false });
  }

  /** the one of these that was not tried for the longest time: it is tried now */
  next(ids: string[]): string | undefined {
    const id = [...ids].sort((a, b) => this.found(a) - this.found(b))[0];
    if (id) this.known.get(id)!.found = ++this.count;
    return id;
  }

  /** its server took these, and none of `but`, which it refused a moment ago */
  take(ids: ReadonlySet<string>, but: ReadonlySet<string>): void {
    // one that was found to be refused, and is not (its server took none then?): the others may be good, too
    if ([...ids].some((id) => this.found(id))) for (const [id, x] of this.known) if (!but.has(id)) [x.found, x.again] = [0, true];
    for (const id of ids) this.known.set(id, { good: true, said: '', found: 0, again: false });
  }

  forget(id: string): void {
    this.known.delete(id);
  }
}

/** how often a request is refused while they are looked for; then only those go that its server took before */
const MOST_REFUSALS = 6;

/** one request: which of its pictures go, refusal after refusal */
export class PictureSearch {
  /** each of them once, the oldest first */
  private readonly all: string[];
  /** those that went last */
  private now: string[] = [];
  /** … when the request was refused last */
  private last: string[] = [];
  /** what the server said then */
  private said = '';
  /** while one is looked for: no other ones go than these */
  private only?: ReadonlySet<string>;
  private halvings = 0;
  /** those found by this request, and all that it holds back */
  private readonly found = new Set<string>();
  private readonly held = new Set<string>();
  /** how many went last that the server most likely does not take, and how many may */
  private tried = 0;
  private tries = Infinity;
  /** was the request refused before? */
  looking = false;

  constructor(private readonly memory: PictureMemory, /** the pictures, the oldest first (pictureId) */ private readonly ids: readonly string[]) {
    this.all = [...new Set(ids)];
  }

  /**
   * What goes, for each picture (the oldest first): the newest `most` – those its server most likely takes – and, up to
   * `limit` in all, at most `tries` that it most likely does not take: more than so many, or refused before.
   */
  pick(most: number, limit = most, tries = Infinity): Goes[] {
    let sure = 0;
    this.tried = 0;
    const one = (id: string): Goes => {
      const said = this.memory.held(id) ?? (this.only?.has(id) === false ? this.said : undefined);
      if (said !== undefined) return { said };
      if (sure + this.tried >= limit) return 'most';
      if (sure < most && !this.memory.found(id)) sure++;
      else if (this.tried < Math.min(tries, this.tries)) this.tried++;
      else return 'room';
      return true;
    };
    const out = [...this.ids].reverse().map(one).reverse();
    this.now = this.all.filter((id) => out[this.ids.lastIndexOf(id)] === true);
    return out;
  }

  /** went one that its server refused in an earlier work? */
  get known(): boolean {
    return this.now.some((id) => this.memory.found(id));
  }

  /**
   * The request was too long for the model's window (a picture may cost it more than we count): half of the ones it most
   * likely does not take go. False: none of them went, it is too long without them. 'none': none of them goes now.
   */
  fewer(said: string): boolean | 'none' {
    if (!this.tried) return false;
    this.looking = true;
    this.tries = this.tried >> 1;
    if (this.tries) return true;
    this.said = said;
    for (const id of this.now) if (this.memory.found(id)) this.hold(id);
    return 'none';
  }

  /** refused now, it would take none: only one went, or its server took each of them before */
  get none(): boolean {
    return this.now.length === 1 || this.now.every((id) => this.memory.good(id));
  }

  /** they were too many, or too large together: the newest half of them goes next */
  half(said: string): void {
    [this.last, this.said, this.looking] = [[], said, true];
    const newest = this.now.slice(Math.ceil(this.now.length / 2));
    this.only = new Set(++this.halvings > MOST_REFUSALS ? newest.filter((id) => this.memory.good(id)) : newest);
  }

  /** its server refused it with the pictures that went last: what goes next is fewer of them */
  refused(said: string): void {
    const ids = this.now;
    [this.last, this.said, this.looking] = [ids, said, true];
    // one that it never took, else (its server is another one now?) one of the others
    const fresh = ids.filter((id) => !this.memory.good(id));
    const doubt = fresh.length ? fresh : ids;
    // the ones found by an earlier work, too: without them. Of several one goes all the same, each time another one: a
    // good one may be among them, refused in a bad moment
    const known = fresh.filter((id) => this.memory.found(id));
    if (known.length) {
      const all = this.all.filter((id) => this.memory.found(id));
      const one = this.memory.next(all.filter((id) => known.length > 1 || (id !== known[0] && !this.memory.held(id))));
      for (const id of all) if (id !== one) this.hold(id);
      return;
    }
    this.halvings++;
    if (doubt.length > 1) {
      // half of them, the newest first (it was not there before)
      const out = new Set(this.halvings > MOST_REFUSALS && this.found.size ? doubt : doubt.slice(Math.ceil(doubt.length / 2)));
      this.only = new Set(ids.filter((id) => !out.has(id)));
      return;
    }
    // it took this one before, and no other was with it: it takes none any more (the newest are tried again first)
    if (!fresh.length) for (const id of this.all.filter((x) => x !== doubt[0]).reverse()) this.blame(id);
    this.blame(doubt[0]);
    this.only = this.halvings > MOST_REFUSALS ? new Set(this.all.filter((id) => this.memory.good(id))) : undefined;
  }

  /** its server answered with the pictures that went last */
  took(): void {
    const ids = new Set(this.now);
    // refused with it, taken without it: it was that one
    const without = this.last.filter((id) => !ids.has(id));
    if (without.length === 1) this.blame(without[0]);
    this.memory.take(ids, this.found);
  }

  /** it was refused without pictures, too: they were not what its server did not like */
  forget(): void {
    for (const id of this.held) this.memory.forget(id);
  }

  private hold(id: string, found = false): void {
    this.held.add(id);
    this.memory.hold(id, this.said, found);
  }

  private blame(id: string): void {
    this.found.add(id);
    this.hold(id, true);
  }
}
