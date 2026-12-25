/**
 * Conversations that are over for good – their session was deleted, their agent changed, their review ended – and had
 * files of the person in them: they go from the agent's own records too (a picture is in there whole, and what was read
 * of a document). In the background, one after another (OpenCode takes about a second for each), and written down
 * first: what could not be deleted (the app closed, a file held on Windows) is deleted at a later start. One that ends
 * with its run (a review, a Jira run) is written down when its first file goes in: the app may die before the run ends.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { AgentId } from '../agents/specs.js';
import { replaceFile } from '../util/replace-file.js';

export interface OverTalk {
  agent: AgentId;
  /** the folder the agent worked in: its records are kept by it */
  root: string;
  /** the agent's own name for the conversation */
  id: string;
  /** starts of the app that could not delete it */
  tries?: number;
}

const same = (a: OverTalk, b: OverTalk): boolean => a.id === b.id && a.agent === b.agent && a.root === b.root;

/** after this many starts it is let be: the records are not there any more, or not readable */
const TRIES = 10;

export class ForgetTalks {
  private talks: OverTalk[];
  private going?: Promise<void>;
  private held = 0;
  private readonly failed = new Set<OverTalk>();
  /** written down, and still going on */
  private readonly goingOn = new Set<OverTalk>();
  private closed = false;

  constructor(private readonly file: string, private readonly forget: (t: OverTalk) => Promise<void>) {
    this.talks = this.read();
    for (const t of this.talks) t.tries = (t.tries ?? 0) + 1;
    this.talks = this.talks.filter((t) => t.tries! <= TRIES);
  }

  private read(): OverTalk[] {
    try {
      const l = JSON.parse(readFileSync(this.file, 'utf8')) as OverTalk[];
      return Array.isArray(l) ? l.filter((t) => t && typeof t.agent === 'string' && typeof t.root === 'string' && typeof t.id === 'string') : [];
    } catch {
      return [];
    }
  }

  private write(): void {
    if (!this.talks.length) {
      rmSync(this.file, { force: true });
      return;
    }
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.talks, null, 1));
    replaceFile(tmp, this.file);
  }

  add(talks: OverTalk[]): void {
    if (!talks.length) return;
    this.talks.push(...talks);
    this.write();
  }

  /** a conversation that will be over when its run ends: written down now, deleted from `ended` on – or at the next start */
  begin(talk: OverTalk): void {
    if (this.talks.some((t) => same(t, talk))) return;
    this.goingOn.add(talk);
    this.add([talk]);
  }

  ended(talk: OverTalk): void {
    for (const t of this.goingOn) if (same(t, talk)) this.goingOn.delete(t);
    this.run();
  }

  private next(): OverTalk | undefined {
    return this.talks.find((t) => !this.failed.has(t) && !this.goingOn.has(t));
  }

  /** delete what is written down; what fails waits for the next start */
  run(): void {
    if (this.going || this.held || this.closed || !this.next()) return;
    this.going = (async () => {
      for (let t; !this.held && !this.closed && (t = this.next()); ) {
        const talk = t;
        await this.forget(talk).then(() => { this.talks = this.talks.filter((x) => x !== talk); }, () => this.failed.add(talk));
        this.write();
      }
    })().finally(() => {
      this.going = undefined;
      this.run();
    });
  }

  /** nothing is deleted while `work` goes on: it takes the folders away the records are in (what is left is looked at after) */
  async hold<T>(work: () => Promise<T>): Promise<T> {
    this.held++;
    try {
      await this.going;
      return await work();
    } finally {
      this.held--;
      this.run();
    }
  }

  /** what is being deleted now is waited for, the rest is left to the next start (`all`: everything is waited for) */
  async close(all = false): Promise<void> {
    if (!all) this.closed = true;
    while (this.going) await this.going;
  }

  /** nothing waits any more (what failed aside) */
  get idle(): boolean {
    return !this.going && !this.next();
  }
}
