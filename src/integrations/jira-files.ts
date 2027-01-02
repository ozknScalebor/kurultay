/**
 * The files attached to a Jira issue, for the agent that works on it: fetched from Jira, kept and read as the files a
 * person attaches here (attachments/store.ts), and named by their marks in what the agent is told. All of them – what
 * cannot be read is told by its name and why.
 */
import { extname } from 'node:path';
import { addAttachment, getAttachment, markOf, removeAttachment, renameAttachment, wordsOf, type NewAttachment } from '../attachments/store.js';
import { FileProblem } from '../attachments/extract.js';
import { LIMITS } from '../attachments/limits.js';
import { abortable, errorMessage, mapLimit } from '../util/async.js';
import { brokeOff } from '../util/read-again.js';
import { JiraError, type JiraClient, type JiraFile } from './jira.js';

/** Kept with the issue's state, by Jira's id of the file: the attachment it is here, or `!` and why it cannot be read. */
export type KeptFiles = Record<string, string>;

/** makes a picture ready for a model (the app's window does): undefined – it is none, or nobody can */
export type SeePicture = (name: string, data: Uint8Array) => Promise<Pick<NewAttachment, 'view' | 'width' | 'height' | 'unseen'> | undefined>;

export interface ReadFiles {
  /** what is known of them now: those Jira has no more are gone from it, those that did not come are not in it */
  kept: KeptFiles;
  /** the marks of the ones that can be read, the ones named in the issue first, then the newest */
  marks: string[];
  /** the marks of those that were not here before */
  fresh: string[];
  /** those that are not given to the agent, and why (`later`: Jira did not give it now) */
  unread: Array<{ id: string; name: string; why: string; later?: true }>;
}

const PACKED = /^\.(zip|7z|rar|tar|tgz|gz|bz2|xz|jar|war|ear|iso|cab)$/i;
const PROGRAM = /^\.(exe|dll|msi|so|dylib|bin|apk|dmg|deb|rpm|class|pdb|lib|obj|o)$/i;
/** why nothing in a file is read – seen without fetching it (undefined: it is looked at) */
export function noText(f: JiraFile): string | undefined {
  if (!f.size) return 'it is empty';
  if (f.size > LIMITS.fileBytes) return `it is too large – ${Math.ceil(f.size / 1024 / 1024)} MB, and a file may have ${LIMITS.fileBytes / 1024 / 1024} MB`;
  const ext = extname(f.name);
  if (/^video\//i.test(f.type ?? '') && !/^\.tsx?$/i.test(ext)) return 'a video';
  if (/^audio\//i.test(f.type ?? '')) return 'a sound';
  if (PACKED.test(ext)) return 'a packed file: what is in it is not read';
  if (PROGRAM.test(ext)) return 'a program, not a text';
  return undefined;
}

/** a picture the app's window can open, by what Jira says of it */
export const looksLikePicture = (f: JiraFile): boolean => /^image\/(png|jpe?g|gif|webp|avif|bmp|x-ms-bmp|svg\+xml)$/i.test(f.type ?? '') || /\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i.test(f.name);

export const attachmentOf = (kept: KeptFiles | undefined, id: string): string | undefined => {
  const v = kept?.[id];
  return v && !v.startsWith('!') ? v : undefined;
};
/** the attachments an issue's state names */
export const attachmentsOf = (kept: KeptFiles | undefined): string[] => Object.values(kept ?? {}).filter((v) => !v.startsWith('!'));

/**
 * Reads the files of an issue that are not here yet. `text`: what the issue says – the files it names come first.
 * `again`: also try those once more that could not be read (another version of Kurultay may read them). `only`: the
 * others that are not here are left out (asked for too often). A stop ends it at once, and nothing it fetched stays.
 */
export async function readIssueFiles(o: { client: Pick<JiraClient, 'file'>; files: JiraFile[]; kept?: KeptFiles; text?: string; again?: boolean; only?: (f: JiraFile) => boolean; see?: SeePicture; signal?: AbortSignal }): Promise<ReadFiles> {
  const text = (o.text ?? '').normalize('NFC').toLowerCase();
  const named = (f: JiraFile): boolean => text.includes(f.name.normalize('NFC').toLowerCase());
  // (Jira shows the newest of those with one name)
  const newest = new Map(o.files.map((f) => [f.name, f.id]));
  const order = [...o.files].reverse().sort((a, b) => Number(named(b) && newest.get(b.name) === b.id) - Number(named(a) && newest.get(a.name) === a.id));
  let room = LIMITS.issueBytes;
  const added: string[] = [];
  const got = (await mapLimit(order, 2, async (f, i): Promise<{ f: JiraFile; mark?: string; id?: string; why?: string; later?: true } | undefined> => {
    const had = o.kept?.[f.id];
    const own = attachmentOf(o.kept, f.id);
    const a = own ? getAttachment(own) : undefined;
    const ext = extname(f.name);
    const name = newest.get(f.name) === f.id ? f.name : `${f.name.slice(0, f.name.length - ext.length)} (older, ${f.created.slice(0, 16).replace('T', ' ').replace(':', '.')})${ext}`;
    // (one that was the newest of its name may be an older one now, and the other way round)
    if (a) return { f, id: a.id, mark: markOf(renameAttachment(a, name)) };
    if (o.signal?.aborted) return undefined;
    if (had?.startsWith('!') && !o.again) return { f, why: had.slice(1) };
    if (o.only && !o.only(f)) return undefined;
    const no = noText(f) ?? (i >= LIMITS.issueFiles ? `the issue has more than ${LIMITS.issueFiles} files` : f.size > room ? `the issue's files are more than ${LIMITS.issueBytes / 1024 / 1024} MB together` : undefined);
    if (no) return { f, why: no };
    room -= f.size;
    try {
      const data = await twice(() => o.client.file(f, LIMITS.fileBytes, o.signal), o.signal);
      const seen = o.see ? await abortable(o.see(f.name, data), o.signal) : undefined;
      const x = await addAttachment({ name, data, ...seen }, { signal: o.signal });
      added.push(x.id);
      return { f, id: x.id, mark: markOf(x) };
    } catch (e) {
      if (o.signal?.aborted) return undefined;
      const before = `${name.replace(/^.*[\\/]/, '').trim().slice(0, 200)}: `;
      const why = errorMessage(e).startsWith(before) ? errorMessage(e).slice(before.length) : errorMessage(e);
      // (the disk may have room the next time)
      return e instanceof FileProblem && !/no room left/.test(why) ? { f, why } : { f, why: e instanceof JiraError || e instanceof FileProblem ? why : `Jira did not give it (${why.slice(0, 160)})`, later: true };
    }
  })).filter((g) => g !== undefined);
  if (o.signal?.aborted) {
    added.forEach(removeAttachment);
    o.signal.throwIfAborted();
  }
  const kept: KeptFiles = {};
  for (const g of got) if (!g.later) kept[g.f.id] = g.id ?? `!${g.why}`;
  return {
    kept,
    marks: got.flatMap((g) => (g.mark ? [g.mark] : [])),
    // (one that was here and went – the command line keeps none – is not new)
    fresh: got.flatMap((g) => (g.mark && !attachmentOf(o.kept, g.f.id) ? [g.mark] : [])),
    unread: got.filter((g) => !g.mark).map((g) => ({ id: g.f.id, name: g.f.name, why: g.why!, ...(g.later ? { later: true as const } : {}) })),
  };
}

/** a connection that broke in the middle of a file is made once more */
async function twice<T>(get: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  try {
    return await get();
  } catch (e) {
    if (signal?.aborted || (e instanceof JiraError ? e.status !== undefined || !/did not come whole/.test(e.message) : !brokeOff(e))) throw e;
    return get();
  }
}

/** The files as the agent is told of them, after what the issue says (none: nothing). */
export function filesText(r: Pick<ReadFiles, 'marks' | 'unread'>, head = 'Files attached to the issue in Jira'): string {
  const line = (s: string): string => s.replace(/\s+/g, ' ').slice(0, 200);
  return [
    ...(r.marks.length ? [`${head}:\n${r.marks.join(' ')}`] : []),
    ...(r.unread.length ? [`${r.marks.length ? 'Not read' : `${head}, not read`}: ${r.unread.slice(0, 30).map((u) => `${line(u.name)} (${line(u.why)})`).join('; ')}${r.unread.length > 30 ? `; and ${r.unread.length - 30} more` : ''}`] : []),
  ].join('\n');
}

/** The words of a task: without its files, and without the names of those that are not read. */
export const withoutFiles = (task: string): string => wordsOf(task).replace(/^(?:Not read|Files attached to the issue in Jira, not read): .*$/gm, '');
