/**
 * Messages for a run that is already going: the Jira issue's description changed, a new
 * comment asks for more. Every agent of the run reads them at the start of its next step and
 * changes course; an agent started later (a fix round) gets all of them, since its task text
 * was written before they came. What no agent read is still there when the run ends, so the
 * caller can hand it over in a follow-up run.
 */
export class Inbox {
  /** from the user (the request changes), or a note of Kurultay itself (what it found out while the agents work) */
  private readonly items: Array<{ text: string; note: boolean }> = [];
  private readonly delivered = new Set<number>();

  post(text: string): void {
    if (text.trim()) this.items.push({ text: text.trim(), note: false });
  }

  /** A note of Kurultay for the agents (not a change of the request; never handed over after the run). */
  note(text: string): void {
    if (text.trim()) this.items.push({ text: text.trim(), note: true });
  }

  /** The messages after `cursor` (marked as read): the user's, Kurultay's notes, and the new cursor. */
  take(cursor: number): { texts: string[]; notes: string[]; cursor: number } {
    const items = this.items.slice(cursor);
    for (let i = cursor; i < this.items.length; i++) this.delivered.add(i);
    return { texts: items.filter((x) => !x.note).map((x) => x.text), notes: items.filter((x) => x.note).map((x) => x.text), cursor: this.items.length };
  }

  /** Whether the user wrote something after `cursor` (a note of Kurultay does not hold a finish back). */
  changedSince(cursor: number): boolean {
    return this.items.slice(cursor).some((x) => !x.note);
  }

  /** Messages of the user no agent has read yet. */
  unread(): string[] {
    return this.items.filter((x, i) => !x.note && !this.delivered.has(i)).map((x) => x.text);
  }

  /** Mark everything as read (handed over some other way). */
  clear(): void {
    for (let i = 0; i < this.items.length; i++) this.delivered.add(i);
  }

  get size(): number {
    return this.items.length;
  }
}

/** What an agent has done so far, saved every step so an interrupted job can go on from there. */
export interface WorkSnapshot {
  worker: string;
  step: number;
  model: string;
  /** every file that differs from the project: content, or null = deleted */
  files: Record<string, string | null>;
  todos?: Array<{ content: string; status: string }>;
  /** the agent's last words (what it was doing) */
  note: string;
  done?: boolean;
}
