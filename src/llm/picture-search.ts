/**
 * Which pictures of a request a model's server takes. A server that cannot read one of them refuses the whole request,
 * and does not say which one it is: it is looked for – half of them are left out until the server takes the rest – and
 * only that one stays out. One that takes only so many, or no large requests, gets the newest ones.
 */
import { createHash } from 'node:crypto';
import { IMAGE_TOKENS, notTaken } from './images.js';

/** what a picture is called in all this (its URL is up to some MB of text) */
export const pictureId = (url: string): string => createHash('sha256').update(url).digest('base64');

/** why a picture does not go: its server refused it, in these words; it takes only so many at once; there is no room for it in the model's window */
export type Out = { said: string } | 'most' | 'room';

/**
 * What is known of a picture: its server took it (`good`); it is left out until the next work begins, and why (`out`).
 * `found`: it was the one that is refused, and no other (0: it was not) – when, or when it was tried again (a count).
 * `extra`: it was left out once, the conversation went on without it: it goes only as far as there is room for it.
 * `went`: it was in the request its server answered last. `added`: when it was tried again beside those (a count).
 */
interface Known { good: boolean; out?: Out; found: number; extra: boolean; went?: boolean; added?: number }
const NEW: Known = { good: false, found: 0, extra: false };

/** what the server of one model did with the pictures of a conversation */
export class PictureMemory {
  private known = new Map<string, Known>();
  private count = 0;
  /** how many its server takes in one request, where it said so, and whether it may be given more once */
  most = Infinity;
  more = false;
  /** so many go at most: with more of them, that were only tried, a request was too long for the model's window (until the next work begins) */
  fit = Infinity;
  /** it fails at a picture it cannot read, without a word about it: its failures are refusals */
  fails = false;

  /**
   * A new work begins (a message, a question): the pictures that were left out go once more – the server may have been
   * started anew since, or did not like something else then.
   */
  again(): void {
    this.more = true;
    this.fit = Infinity;
    for (const [id, x] of this.known) this.known.set(id, { ...x, out: undefined });
  }

  of(id: string): Readonly<Known> {
    return this.known.get(id) ?? NEW;
  }

  set(id: string, x: Partial<Known>): void {
    this.known.set(id, { ...this.of(id), ...x });
  }

  /** a blame: it is the one that is refused */
  blame(id: string, out: Out): void {
    this.set(id, { good: false, out, found: ++this.count, extra: true });
  }

  /**
   * How many of these the model is given for sure: those its server most likely takes, and that were there all the time.
   * They count for its window; the others are given as far as there is room beside the rest – they shorten nothing.
   */
  sure(ids: readonly string[]): number {
    return Math.min(this.most, ids.filter((id) => !this.of(id).extra).length);
  }

  /** the conversation goes on without these: its model sees none */
  without(ids: readonly string[]): void {
    for (const id of ids) this.set(id, { extra: true });
  }

  /** the one of these that was not tried for the longest time: it is tried now */
  next(ids: string[]): string | undefined {
    const id = [...ids].sort((a, b) => this.of(a).found - this.of(b).found)[0];
    if (id) this.set(id, { found: ++this.count });
    return id;
  }

  /** … of these, that were too much together with the ones that went last: one more with each work, the newest first */
  add(ids: readonly string[]): string {
    const id = [...ids].reverse().sort((a, b) => (this.of(a).added ?? 0) - (this.of(b).added ?? 0))[0];
    this.set(id, { added: ++this.count });
    return id;
  }

  /** its server took these, and none of `but`, which it refused a moment ago */
  take(ids: ReadonlySet<string>, but: ReadonlySet<string>): void {
    // one that was found to be refused, and is not (its server took none then?): the others may be good, too
    if ([...ids].some((id) => this.of(id).found)) for (const [id, x] of this.known) if (x.found && !but.has(id)) this.set(id, { found: 0, out: undefined });
    for (const id of ids) this.set(id, { good: true, out: undefined, found: 0 });
  }
}

/** how many of the pictures that may be left out have room in a window: beside a request that costs so much without them, and the answer it asks for */
export function roomBeside(window: number, costs: number, /** what an answer needs at least */ least: number, answer = 0): number {
  // (the newest one goes when it fits at all, more of them only where the answer stays as long as it may be)
  const one = window - least - costs >= IMAGE_TOKENS ? 1 : 0;
  return Math.max(one, Math.floor(((window - Math.max(least, Math.min(answer, window / 4))) / 1.1 - costs) / IMAGE_TOKENS));
}

/** in words, after "it did not get one of the pictures: " */
export const whyOut = (out: Out, most: number, many = false): string => (out === 'room' ? `there is no room for ${many ? 'them' : 'it'} in its window beside the rest` : out === 'most' ? `its server takes ${most} in one request` : notTaken(out.said, many));

/** how often a request is refused while they are looked for; then only those go that its server took before */
const MOST_REFUSALS = 6;

/** one request: which of its pictures go, refusal after refusal */
export class PictureSearch {
  /** each of them once, the oldest first */
  private readonly all: string[];
  /** what became of them last: those that went, those of them that were only tried */
  private goes: Array<true | Out> = [];
  private now: string[] = [];
  private readonly tried = new Set<string>();
  /** (how many of the tried ones, the same picture twice is two) */
  private tries = 0;
  /** … those that went when the request was refused last, and what the server said then */
  private last: string[] = [];
  private said = '';
  /** while one is looked for: no other ones go than these */
  private only?: ReadonlySet<string>;
  private halvings = 0;
  /** how often its server failed without a word */
  private failures = 0;
  /** those found by this request; those left out because they were too much together */
  private readonly found = new Set<string>();
  private readonly much = new Set<string>();
  /** what was known of those it holds back */
  private readonly was = new Map<string, Known>();
  /** was the request refused before? */
  looking = false;

  /** what was known of how many fit, before this request */
  private readonly fit: number;

  constructor(private readonly memory: PictureMemory, /** the pictures, the oldest first (pictureId) */ private readonly ids: readonly string[]) {
    this.all = [...new Set(ids)];
    this.fit = memory.fit;
  }

  /**
   * What goes, for each picture (the oldest first): the ones its server most likely takes, and of the others the newest
   * `room`. `blind`: it took none before, all of them are only tried.
   */
  pick(room = Infinity, blind = false): Array<true | Out> {
    const m = this.memory;
    const given = (id: string): boolean => !blind && !m.of(id).extra;
    const fit = m.fit - Math.min(m.most, this.ids.filter((id) => given(id) && this.only?.has(id) !== false).length);
    let sure = 0;
    this.tries = 0;
    this.tried.clear();
    const one = (id: string): true | Out => {
      const x = m.of(id);
      if (x.out) return x.out;
      if (this.only?.has(id) === false) return { said: this.said };
      if (sure + this.tries >= (m.more ? Infinity : m.most)) return 'most';
      if (given(id) && sure < m.most) sure++;
      else if (this.tries < Math.min(room, fit)) {
        this.tries++;
        this.tried.add(id);
      } else return 'room';
      return true;
    };
    this.goes = [...this.ids].reverse().map(one).reverse();
    this.now = this.all.filter((id) => this.goes[this.ids.lastIndexOf(id)] === true);
    return this.goes;
  }

  /** went one that its server refused in an earlier work? */
  get known(): boolean {
    return this.now.some((id) => this.memory.of(id).found);
  }

  /** refused now, it would take none: only one went, or its server took each of them before */
  get none(): boolean {
    return this.now.length === 1 || this.now.every((id) => this.memory.of(id).good);
  }

  /** its server takes only so many in one request: the newest ones go */
  limit(n: number): void {
    [this.memory.most, this.memory.more] = [n, false];
  }

  /**
   * The request was too long for the model's window (a picture may cost it more than we count): half of those that are
   * only tried go. False: none of them went, it is too long without them.
   */
  fewer(): boolean {
    const more = this.tries > 0;
    this.looking ||= more;
    this.memory.fit = more ? this.goes.filter((x) => x === true).length - Math.ceil(this.tries / 2) : this.fit;
    return more;
  }

  /**
   * They were too many, or too large together. Those that went last and the new ones go, and one more of the others: with
   * each work another one, so all that fit come back and the one that is too large does not hold up the rest. There are
   * no others: the newest half of them.
   */
  half(said: string): void {
    // (one picture, twice)
    if (this.now.length === 1) return this.refused(said);
    [this.last, this.said, this.looking] = [[], said, true];
    const half = this.now.length >> 1;
    const enough = ++this.halvings > MOST_REFUSALS;
    const sure = this.now.filter((id) => !this.tried.has(id) || this.memory.of(id).went);
    const others = this.now.filter((id) => !sure.includes(id));
    const stay = new Set(enough ? this.before(half) : !sure.length || !others.length ? this.now.slice(half) : others.length > 1 ? [...sure, this.memory.add(others)] : sure);
    if (enough) this.only = stay;
    // (nor do those go instead that had no place beside them)
    for (const id of this.all.filter((x) => !stay.has(x) && !this.memory.of(x).out)) {
      this.hold(id, { said });
      this.much.add(id);
    }
  }

  /** refused often enough: the newest `n` of those its server took before; at least one of them, also when it is held back */
  private before(n = Infinity): string[] {
    const good = this.all.filter((id) => this.memory.of(id).good);
    const free = good.filter((id) => !this.memory.of(id).out).slice(-n);
    if (!free.length && good.length) this.back(good.at(-1)!);
    return free.length ? free : good.slice(-1);
  }

  /** its server refused it with the pictures that went last: what goes next is fewer of them */
  refused(said: string): void {
    const m = this.memory;
    const ids = this.now;
    [this.last, this.said, this.looking] = [ids, said, true];
    // one that it never took, else (its server is another one now?) one of the others
    const fresh = ids.filter((id) => !m.of(id).good);
    const doubt = fresh.length ? fresh : ids;
    // the ones found by an earlier work, too: without them. Of several one goes all the same, each time another one: a
    // good one may be among them, refused in a bad moment
    const known = fresh.filter((id) => m.of(id).found);
    if (known.length) {
      const all = this.all.filter((id) => m.of(id).found);
      const one = m.next(all.filter((id) => known.length > 1 || (id !== known[0] && !m.of(id).out)));
      for (const id of all) if (id !== one) this.hold(id, { said });
      return;
    }
    const enough = ++this.halvings > MOST_REFUSALS;
    if (doubt.length > 1) {
      // half of them, the oldest first: the newest is what the person asks about (where it took them all: the newest first)
      const half = doubt.length >> 1;
      const out = new Set(fresh.length ? doubt.slice(0, half) : doubt.slice(-half));
      this.only = new Set(enough && this.found.size && fresh.length ? this.before() : ids.filter((id) => !out.has(id)));
      return;
    }
    // it took this one before, and no other was with it: it takes none any more (the newest are tried again first)
    if (!fresh.length) for (const id of this.all.filter((x) => x !== doubt[0]).reverse()) this.blame(id);
    // (too large by itself: the others were not too much together)
    if (!enough) for (const id of this.much) this.back(id);
    this.much.clear();
    this.blame(doubt[0]);
    this.only = enough ? new Set(this.before()) : undefined;
  }

  /**
   * Its server failed, and does not say why. A picture it cannot read may do that: the same once more (it was a moment's
   * trouble?), then without those it never took, then without any. When it answers then, each failure is a refusal from
   * there on. False: they are not what it fails at. `alone`: no other model takes the request over.
   */
  failed(said: string, alone: boolean): boolean {
    if (this.memory.fails) {
      this.refused(said);
      return true;
    }
    if (!alone || this.failures === Infinity) return false;
    if (!this.failures++) return true;
    const good = this.now.filter((id) => this.memory.of(id).good);
    [this.last, this.said, this.looking] = [this.now, said, true];
    this.only = new Set(good.length < this.now.length ? good : []);
    return true;
  }

  /** its server answered with the pictures that went last */
  took(): void {
    const m = this.memory;
    const ids = new Set(this.now);
    // refused with it, taken without it: it was that one
    const without = this.last.filter((id) => !ids.has(id));
    if (without.length === 1) this.blame(without[0]);
    // it was given more than it took before
    if (this.goes.filter((x) => x === true).length > m.most) m.most = Infinity;
    // the conversation goes on without the others, and without those that were only tried where there is no room for them
    m.without(this.all.filter((id) => this.tried.has(id) || !ids.has(id)));
    m.take(ids, this.found);
    for (const id of this.all) m.set(id, { went: ids.has(id) });
    if (this.failures > 1) m.fails = true;
  }

  /** it was refused, or its server failed, without pictures, too: they were not what it did not like */
  forget(): void {
    for (const id of this.was.keys()) this.back(id);
    this.memory.fit = this.fit;
    this.memory.fails = false;
    this.failures = Infinity;
    this.only = undefined;
  }

  /** what is known of it is what was known before this request */
  private back(id: string): void {
    this.memory.set(id, { out: undefined, ...this.was.get(id) });
  }

  private keep(id: string): void {
    if (!this.was.has(id)) this.was.set(id, this.memory.of(id));
  }

  private hold(id: string, out: Out): void {
    this.keep(id);
    this.memory.set(id, { out, extra: true });
  }

  private blame(id: string): void {
    this.keep(id);
    this.found.add(id);
    this.memory.blame(id, { said: this.said });
  }
}
