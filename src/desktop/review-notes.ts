import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { filesIn, spelled } from '../attachments/store.js';
import { kurultayHome } from '../config.js';
import { replaceFile } from '../util/replace-file.js';

/**
 * The person's notes on a review – of a merge request (Git) or of a project's own changes (Local): what to look at,
 * what to leave alone. A review is given its notes when it starts; one written while it runs is given to the agent
 * when its turn ends, and it reviews again with it. Kept in ~/.kurultay/reviews/notes.json, by the review's run label
 * (review:<id>, local-review:<folder>), for the next reviews too.
 */
export interface ReviewNote {
  id: string;
  text: string;
  at: string;
}

export const reviewKey = (o: { id?: string; root?: string }): string => {
  if (o.id) return `review:${o.id}`;
  if (o.root) return `local-review:${o.root}`;
  throw new Error('a review is named by its merge request (id) or its project folder (root)');
};

export class ReviewNotes {
  constructor(readonly file = join(kurultayHome(), 'reviews', 'notes.json')) {}

  private all(): Record<string, ReviewNote[]> {
    try {
      return existsSync(this.file) ? (JSON.parse(readFileSync(this.file, 'utf8')) as Record<string, ReviewNote[]>) : {};
    } catch {
      return {};
    }
  }

  private write(v: Record<string, ReviewNote[]>): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(v, null, 1));
    replaceFile(tmp, this.file);
  }

  /** the reviews with a file in a note */
  withFiles(): string[] {
    return Object.entries(this.all()).filter(([, notes]) => notes.some((n) => filesIn(n.text).length)).map(([key]) => key);
  }

  /** the words of every note */
  texts(): string[] {
    return Object.values(this.all()).flat().map((n) => n.text);
  }

  /** the files of these reviews' notes are let go: the notes name them in words from now on. Returns the notes as they were */
  dropFiles(of: (key: string) => boolean): string[] {
    const v = this.all();
    const had: string[] = [];
    for (const [key, notes] of Object.entries(v)) {
      if (!of(key)) continue;
      for (const n of notes) {
        if (!filesIn(n.text).length) continue;
        had.push(n.text);
        n.text = spelled(n.text);
      }
    }
    if (had.length) this.write(v);
    return had;
  }

  list(key: string): ReviewNote[] {
    return this.all()[key] ?? [];
  }

  add(key: string, text: string): ReviewNote[] {
    const t = text.trim();
    if (!t) throw new Error('the note is empty');
    const v = this.all();
    v[key] = [...(v[key] ?? []), { id: randomUUID().slice(0, 8), text: t, at: new Date().toISOString() }];
    this.write(v);
    return v[key];
  }

  remove(key: string, id: string): ReviewNote[] {
    const v = this.all();
    v[key] = (v[key] ?? []).filter((n) => n.id !== id);
    if (!v[key].length) delete v[key];
    this.write(v);
    return v[key] ?? [];
  }
}

/** the notes as the agent reads them, at the start of a review */
export function notesSection(notes: readonly ReviewNote[]): string {
  return notes.length ? `Notes from the person who asked for this review – follow them (what to look at, what to leave alone):\n${notes.map((n) => `- ${n.text}`).join('\n')}` : '';
}

/** notes written while the review ran, given to the agent when its turn ends */
export function laterNotes(notes: readonly ReviewNote[]): string {
  return `[Kurultay] The person added ${notes.length === 1 ? 'a note' : 'notes'} to this review while you worked:\n${notes.map((n) => `- ${n.text}`).join('\n')}\nReview again with ${notes.length === 1 ? 'it' : 'them'} in mind: record the findings ${notes.length === 1 ? 'it calls' : 'they call'} for (not the ones you already recorded), and end with your closing word again – the whole of it, as the author reads only the last one.`;
}
