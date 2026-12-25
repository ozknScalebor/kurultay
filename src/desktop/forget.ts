/**
 * Conversations that are over for good – their session was deleted, their agent changed, their review ended – and had
 * files of the person in them: they go from the agent's own records too (a picture is in there whole, and what was read
 * of a document). In the background, one after another (OpenCode takes about a second for each), and written down
 * first: what could not be deleted (the app closed, a file held on Windows) is deleted at a later start.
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

/** after this many starts it is let be: the records are not there any more, or not readable */
const TRIES = 10;

export class ForgetTalks {
  private talks: OverTalk[];
  private going?: Promise<void>;
  private held = 0;
  private readonly failed = new Set<OverTalk>();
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

  /** delete what is written down; what fails waits for the next start */
  run(): void {
    if (this.going || this.held || this.closed || !this.talks.some((t) => !this.failed.has(t))) return;
    this.going = (async () => {
      for (let t; !this.held && !this.closed && (t = this.talks.find((x) => !this.failed.has(x))); ) {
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
    return !this.going && !this.talks.some((t) => !this.failed.has(t));
  }
}
