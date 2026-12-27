/**
 * The files the person attached to a message or a note. Kept in ~/.kurultay/attachments/<id>/: the file as it was (the
 * agent may be asked to put it into the project), and what a model reads of it – a picture made small enough, or the
 * text of a document. Nothing of it is ever written into a project.
 *
 * In a message a file is a mark, `[[file:<id> <name>]]`: wherever the text goes (it waits, is stored, joined with
 * others, given to a work) its files go with it, and what an agent or a model gets is put in at the end (tell.ts).
 */
import { randomBytes } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, isAbsolute, join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { kurultayHome } from '../config.js';
import { Semaphore } from '../util/async.js';
import { writeFileAtomic } from '../util/replace-file.js';
import { FileProblem, IMAGE_TYPES, MIME, imageType, type FileType } from './extract.js';
import { LIMITS } from './limits.js';
import type { Extracted } from './office.js';

export interface Attachment {
  id: string;
  /** as the person knows it */
  name: string;
  type: FileType;
  kind: 'image' | 'text';
  bytes: number;
  at: string;
  /** the file as it was, by its name in the attachment's folder (the shell can take it as it is) */
  file: string;
  /** a picture: what the model gets */
  view?: { file: string; mime: string; width?: number; height?: number };
  /** a document: its text */
  text?: { file: string; chars: number; lines: number } & Omit<Extracted, 'text'>;
}

export const attachmentsDir = (): string => join(kurultayHome(), 'attachments');
const ID = /^[a-z0-9]{12}$/;
const dirOf = (id: string): string => join(attachmentsDir(), id);

const MARK = /\[\[file:([a-z0-9]{12}) ([^\]\n]*)\]\]/g;
/** the name as it stands in a mark */
const inMark = (name: string): string => name.replace(/[\]\n\r]/g, '_').slice(0, 200);
export const markOf = (a: Pick<Attachment, 'id' | 'name'>): string => `[[file:${a.id} ${inMark(a.name)}]]`;
/** the files a text names, each once */
export const filesIn = (text: string): Array<{ id: string; name: string }> => {
  const seen = new Map<string, string>();
  for (const m of text.matchAll(MARK)) if (!seen.has(m[1])) seen.set(m[1], m[2]);
  return [...seen].map(([id, name]) => ({ id, name }));
};
/** the text with something else in the place of its marks */
export const replaceMarks = (text: string, by: (id: string, name: string) => string): string => (text.includes('[[file:') ? text.replace(MARK, (_all, id: string, name: string) => by(id, name)) : text);
/** the words of a message without its files */
export const wordsOf = (text: string): string => (text.includes('[[file:') ? replaceMarks(text, () => '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim() : text);
/** the words of a message, or its files' names when it has none: for a title, a list, a line in the log */
export const titleOf = (text: string): string => wordsOf(text) || filesIn(text).map((f) => f.name).join(', ');
/** the text with its files named in words: where a mark would mean nothing (a commit, a merge request, a comment) */
export const spelled = (text: string): string => replaceMarks(text, (_id, name) => `(attached: ${name})`);

/** a name every shell takes as it is; the letters stay readable (İ, ş, ç become I, s, c) */
export function safeName(name: string): string {
  const ext = extname(name).normalize('NFKD').replace(/[^\w.]/g, '').slice(0, 12);
  const base = basename(name, extname(name)).replaceAll('ı', 'i').normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^\w-]+/g, '-').replace(/^[-.]+|-+$/g, '').slice(0, 60);
  // (names Windows keeps for itself)
  return `${!base || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(base) ? `file${base ? `-${base}` : ''}` : base}${ext === '.' ? '' : ext}`;
}

export function getAttachment(id: string): Attachment | undefined {
  if (!ID.test(id)) return undefined;
  try {
    return JSON.parse(readFileSync(join(dirOf(id), 'meta.json'), 'utf8')) as Attachment;
  } catch {
    return undefined;
  }
}

/** where a file of an attachment is */
export const pathIn = (a: Attachment, file = a.file): string => join(dirOf(a.id), file);

/** a picture as a data URL: for the window, and for a model asked without an agent */
export function pictureUrl(a: Attachment): string | undefined {
  try {
    return a.view ? `data:${a.view.mime};base64,${readFileSync(pathIn(a, a.view.file)).toString('base64')}` : undefined;
  } catch {
    return undefined;
  }
}

export interface NewAttachment {
  name: string;
  /** the file on this computer, or (pasted) what is in it */
  path?: string;
  data?: Uint8Array;
  /** a picture as the window read it and made it small enough: a data URL */
  view?: string;
  width?: number;
  height?: number;
  /** the window took it for a picture and could not open it */
  unseen?: boolean;
  /** how large it is, when that alone is too much (its content does not come along) */
  bytes?: number;
}

const reading = new Semaphore(2);

/** a name without the folder before it */
const plainName = (name: string): string => name.replace(/^.*[\\/]/, '').trim().slice(0, 200) || 'file';

/** the attachment under another name (its file stays as it is) */
export function renameAttachment(a: Attachment, name: string): Attachment {
  const b = { ...a, name: plainName(name) };
  if (b.name === a.name) return a;
  try {
    writeFileAtomic(join(dirOf(a.id), 'meta.json'), JSON.stringify(b, null, 1));
    return b;
  } catch {
    return a;
  }
}

/** keep a file; what is wrong with one that cannot be taken is said in words for the person */
export async function addAttachment(n: NewAttachment, o: { readMs?: number; textChars?: number; signal?: AbortSignal } = {}): Promise<Attachment> {
  const name = plainName(n.name || (n.path ? basename(n.path) : ''));
  const no = (why: string): FileProblem => new FileProblem(`${name}: ${why}`);
  if (n.path !== undefined) {
    if (!isAbsolute(n.path)) throw no('it is not there');
    let st;
    try {
      st = statSync(n.path);
    } catch (e) {
      throw no((e as NodeJS.ErrnoException).code === 'EACCES' || (e as NodeJS.ErrnoException).code === 'EPERM' ? 'you may not read it' : 'it is not there any more');
    }
    if (st.isDirectory()) throw no('a folder cannot be attached – attach the files in it');
    if (!st.isFile()) throw no('it is not a file');
    if (st.size > LIMITS.fileBytes) throw no(tooLarge(st.size));
    if (!st.size) throw no('it is empty');
  } else {
    const size = Math.max(n.data?.length ?? 0, n.bytes ?? 0);
    if (size > LIMITS.fileBytes) throw no(tooLarge(size));
    if (!n.data?.length) throw no('it is empty');
  }

  const id = randomBytes(8).readBigUInt64BE().toString(36).padStart(12, '0').slice(-12);
  const dir = dirOf(id);
  mkdirSync(dir, { recursive: true });
  try {
    // (the names of what is kept beside it are not its own: meta.json, view.png, text.md)
    const safe = safeName(name);
    const file = /^(meta\.json|view\.\w+|text\.md)$/i.test(safe) ? `file-${safe}` : safe;
    const at = join(dir, file);
    try {
      if (n.path !== undefined) {
        copyFileSync(n.path, at);
        // (a read-only file's copy is one too, and Windows deletes none)
        chmodSync(at, statSync(at).mode | 0o200);
      }
      else writeFileSync(at, n.data!);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      throw no(code === 'EACCES' || code === 'EPERM' || code === 'EBUSY' ? 'it could not be read – another program may have it open' : code === 'ENOSPC' ? 'there is no room left on the disk' : 'it is not there any more');
    }
    const bytes = statSync(at).size;
    // (it grew between the two looks at it)
    if (bytes > LIMITS.fileBytes) throw no(tooLarge(bytes));
    const base = { id, name, bytes, at: new Date().toISOString(), file };
    let a: Attachment;
    if (n.view) {
      const m = /^data:image\/[\w.+-]+;base64,([A-Za-z0-9+/=]+)$/.exec(n.view);
      const b = m ? Buffer.from(m[1], 'base64') : Buffer.alloc(0);
      const type = imageType(b);
      if (!type) throw no('the picture could not be read');
      a = keepView({ ...base, type, kind: 'image' }, b, no, n);
    } else {
      const r = await readInWorker(at, name, o).catch((e: Error) => { throw o.signal?.aborted ? e : no(e.message); });
      if (IMAGE_TYPES.includes(r.type)) {
        if (n.unseen) throw no('the picture could not be opened – it is damaged, not complete or far too large');
        a = keepView({ ...base, type: r.type, kind: 'image' }, readFileSync(at), no, n);
      } else a = keepText({ ...base, type: r.type, kind: 'text' }, r.text!, readFileSync(at));
    }
    writeFileSync(join(dir, 'meta.json'), JSON.stringify(a, null, 1));
    return a;
  } catch (e) {
    removeAttachment(id);
    throw e;
  }
}

const mb = (n: number): string => `${Math.ceil((n / 1024 / 1024) * 10) / 10} MB`;
const tooLarge = (n: number): string => `it is too large – ${mb(n)}, and a file may have ${mb(LIMITS.fileBytes)}`;

function keepView(a: Omit<Attachment, 'view'>, b: Buffer, no: (why: string) => FileProblem, n: NewAttachment): Attachment {
  if (b.length > LIMITS.viewBytes) throw no(`the picture is too large for a model (${mb(b.length)}) – make it smaller`);
  const file = `view.${a.type === 'jpeg' ? 'jpg' : a.type}`;
  writeFileSync(join(dirOf(a.id), file), b);
  return { ...a, view: { file, mime: MIME[a.type]!, ...(n.width && n.height ? { width: Math.round(n.width), height: Math.round(n.height) } : {}) } };
}

/** lines an agent's file tool shows whole (they cut a longer one after about 2000 characters) */
const LINE = 1500;
export function wrapLines(text: string): string {
  const all = text.split('\n');
  if (!all.some((l) => l.length > LINE)) return text;
  return all.map((l) => {
    if (l.length <= LINE) return l;
    const out: string[] = [];
    let rest = l;
    while (rest.length > LINE) {
      const sp = rest.lastIndexOf(' ', LINE);
      const end = sp > LINE / 2 ? sp + 1 : /[\uD800-\uDBFF]/.test(rest[LINE - 1]) ? LINE - 1 : LINE;
      out.push(rest.slice(0, end));
      rest = rest.slice(end);
    }
    return [...out, rest].join('\n');
  }).join('\n');
}

function keepText(a: Omit<Attachment, 'text'>, r: Extracted, raw: Buffer): Attachment {
  const { text, ...more } = r;
  const lines = wrapLines(text);
  // a text the agent can read as it is needs no second copy
  const same = a.type === 'text' && raw.equals(Buffer.from(lines, 'utf8'));
  const file = same ? a.file : 'text.md';
  if (!same) writeFileSync(join(dirOf(a.id), file), lines);
  return { ...a, text: { file, chars: lines.length, lines: lines.split('\n').length, ...more } };
}

interface Read { type: FileType; text?: Extracted }

/** reads a file in a thread of its own: the app goes on meanwhile, and a file that takes for ever or all the memory is let go */
async function readInWorker(path: string, name: string, o: { readMs?: number; textChars?: number; signal?: AbortSignal }): Promise<Read> {
  await reading.acquire(o.signal);
  try {
    o.signal?.throwIfAborted();
    const w = new Worker(new URL('./worker.js', import.meta.url), { workerData: { path, name, max: o.textChars }, resourceLimits: { maxOldGenerationSizeMb: 1500 }, stdout: true, stderr: true });
    try {
      return await new Promise<Read>((resolve, reject) => {
        const ms = o.readMs ?? LIMITS.readMs;
        const end = (f: () => void): void => { clearTimeout(t); o.signal?.removeEventListener('abort', stop); f(); };
        const stop = (): void => end(() => reject(o.signal!.reason as Error));
        o.signal?.addEventListener('abort', stop, { once: true });
        const t = setTimeout(() => end(() => reject(new Error(`reading it took longer than ${Math.round(ms / 1000)} seconds`))), ms);
        w.once('message', (m: { type?: FileType; text?: Extracted; problem?: string }) => end(() => (m.problem ? reject(new Error(m.problem)) : resolve({ type: m.type!, text: m.text }))));
        w.once('error', (e: NodeJS.ErrnoException) => end(() => reject(new Error(e.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'what is packed in it is far too large to read' : 'it could not be read'))));
        w.once('exit', () => end(() => reject(new Error('it could not be read'))));
      });
    } finally {
      // (the file is open until it has ended, and Windows removes none that is)
      await w.terminate();
    }
  } finally {
    reading.release();
  }
}

/** one that is held now (Windows: another program looks at it) is left: no text names it any more, a later start sweeps it */
export function removeAttachment(id: string): void {
  if (!ID.test(id)) return;
  try {
    rmSync(dirOf(id), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  } catch {
    /* the sweep */
  }
}

/** remove what no text names any more: attached and never sent, or its message is gone. `minAgeMs`: a new one may wait in a box to be sent; `look`: only say which */
export function sweepAttachments(used: ReadonlySet<string>, minAgeMs: number, look = false): string[] {
  const dir = attachmentsDir();
  if (!existsSync(dir)) return [];
  const gone: string[] = [];
  for (const id of readdirSync(dir)) {
    if (!ID.test(id) || used.has(id)) continue;
    try {
      if (Date.now() - statSync(join(dir, id)).mtimeMs < minAgeMs) continue;
      if (!look) rmSync(join(dir, id), { recursive: true, force: true });
      gone.push(id);
    } catch {
      /* in use (Windows): the next time */
    }
  }
  return gone;
}
