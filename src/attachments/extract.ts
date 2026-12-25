/**
 * What a file is (by what is in it, not by its name), and the text in it. Runs in a worker (worker.ts): a large file
 * keeps nothing else waiting, and one that never ends is stopped.
 */
import { open, readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { decodeText } from '../util/encoding.js';
import { LIMITS } from './limits.js';
import { forOlderNode } from './older-node.js';
import { Compound } from './compound.js';
import { docText } from './doc.js';
import { DAMAGED, FileProblem, LOCKED, Parts, broken, docxText, odfText, pptxText, xlsxText, type Extracted } from './office.js';
import { bareXlsText, isBareXls, xlsText } from './xls.js';

export { FileProblem } from './office.js';

export type FileType = 'png' | 'jpeg' | 'webp' | 'gif' | 'pdf' | 'docx' | 'xlsx' | 'pptx' | 'doc' | 'xls' | 'odt' | 'ods' | 'odp' | 'text';
export const IMAGE_TYPES: readonly FileType[] = ['png', 'jpeg', 'webp', 'gif'];
export const MIME: Partial<Record<FileType, string>> = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };

const ascii = (b: Uint8Array, from: number, to: number): string => Buffer.from(b.subarray(from, to)).toString('latin1');

/** a picture the models' servers take, by its first bytes */
export function imageType(b: Uint8Array): FileType | undefined {
  if (b.length >= 8 && b[0] === 0x89 && ascii(b, 1, 8) === 'PNG\r\n\x1a\n') return 'png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (/^GIF8[79]a/.test(ascii(b, 0, 6))) return 'gif';
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP') return 'webp';
  return undefined;
}

/** a picture the app's window can open: these, AVIF, BMP and SVG */
export const isPicture = (b: Uint8Array, name: string): boolean =>
  !!imageType(b) || /^ftypavi[fs]/.test(ascii(b, 4, 12)) || (ascii(b, 0, 2) === 'BM' && b.length > 26 && [12, 40, 52, 56, 64, 108, 124].includes(b[14])) || isSvg(b, name);

/** a drawing (the window's `pictureType` says the same) – not a page or a source file with one in it */
const isSvg = (b: Uint8Array, name: string): boolean => {
  const head = new TextDecoder('utf-8', { ignoreBOM: true }).decode(b.subarray(0, 4096));
  // (every part can end at one place only: one that may end at several takes twice as long with every comment more)
  return /^\uFEFF?\s*(?:<\?xml[^>]*>\s*)?(?:<!--(?:(?!-->)[\s\S])*-->\s*|<!DOCTYPE[^>[]*(?:\[[^\]]*\][^>]*)?>\s*)*<svg[\s>]/i.test(head) || (/\.svg$/i.test(name) && /<svg[\s>]/i.test(head));
};

/** files that are known and not read: what to do instead */
function known(b: Uint8Array, name: string): string | undefined {
  const ext = extname(name).toLowerCase();
  const head = ascii(b, 0, 16);
  if (/^ftyp(heic|heix|hevc|mif1|msf1)/.test(ascii(b, 4, 12))) return 'HEIC pictures cannot be read here – save it as JPEG or PNG';
  if (/^ftypavi[fs]/.test(ascii(b, 4, 12))) return 'AVIF pictures cannot be read here – save it as JPEG or PNG';
  if (head.startsWith('II*\0') || head.startsWith('MM\0*')) return 'TIFF pictures cannot be read here – save it as JPEG or PNG';
  if (head.startsWith('BM') && ext === '.bmp') return 'this BMP picture cannot be read – save it as PNG';
  if (/^(\xdb\xa5|\x9b\xa5|\xfe7)/.test(head)) return 'this Word file is from before 1993 and cannot be read – save it as a Word document (.docx)';
  if (head.startsWith('{\\rtf')) return 'RTF files cannot be read – save it as a Word document (.docx)';
  if (/^(7z\xbc\xaf|Rar!|\x1f\x8b|BZh|\xfd7zXZ)/.test(head)) return 'packed files cannot be read – unpack it and attach what is in it';
  if ((head.startsWith('MZ') && b.includes(0)) || head.startsWith('\x7fELF')) return 'programs cannot be read';
  return undefined;
}

/** an Office file of before 2007, and what else is packed like one: known by what is at the top of it */
function oldType(b: Buffer): FileType {
  const f = broken(() => new Compound(b));
  if (f.has('EncryptedPackage')) throw new FileProblem(LOCKED); // (today's Word and Excel files with a password)
  if (f.has('WordDocument')) return 'doc';
  if (f.has('Workbook') || f.has('Book')) return 'xls';
  if (f.has('PowerPoint Document')) throw new FileProblem('the old .ppt format cannot be read – save it as a PowerPoint presentation (.pptx)');
  if (f.names().some((n) => n.startsWith('__substg1.0_'))) throw new FileProblem('Outlook messages cannot be read – save it as text or PDF');
  throw new FileProblem('this old format cannot be read – save it as PDF, or as .docx, .xlsx or .pptx');
}

/** what the file is; a FileProblem says what cannot be read, and why */
export async function sniff(path: string, name: string): Promise<FileType> {
  const fd = await open(path, 'r');
  let b: Buffer;
  let size: number;
  try {
    size = (await fd.stat()).size;
    b = Buffer.alloc(Math.min(size, 65_536));
    await fd.read(b, 0, b.length, 0);
  } finally {
    await fd.close();
  }
  if (!size) throw new FileProblem('it is empty');
  const image = imageType(b);
  if (image) return image;
  // (some programs write a few bytes before it)
  if (/(?:^|[\r\n])%PDF-\d/.test(ascii(b, 0, 1024)) || (b.includes(0) && ascii(b, 0, 1024).includes('%PDF-'))) return 'pdf';
  // (the list of what is in it may stand at the end)
  if (b.length > 4 && b.readUInt32BE(0) === 0xd0cf11e0) return oldType(await readFile(path));
  if (isBareXls(b)) return 'xls';
  if (ascii(b, 0, 4) === 'PK\x03\x04' || ascii(b, 0, 4) === 'PK\x05\x06') return zipType(path, name);
  const why = known(b, name);
  if (why) throw new FileProblem(why);
  // UTF-16 says so at its start; any other zero byte is no text
  if ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff)) return 'text';
  if (b.includes(0)) throw new FileProblem('there is no text in it that can be read');
  return 'text';
}

async function zipType(path: string, name: string): Promise<FileType> {
  const p = await Parts.open(path);
  const mime = (await p.text('mimetype')).trim();
  const odf = /^application\/vnd\.oasis\.opendocument\.(text|spreadsheet|presentation)/.exec(mime)?.[1];
  if (odf) {
    if (/manifest:encryption-data/.test(await p.text('META-INF/manifest.xml'))) throw new FileProblem(LOCKED);
    return odf === 'text' ? 'odt' : odf === 'spreadsheet' ? 'ods' : 'odp';
  }
  const types = await p.text('[Content_Types].xml');
  if (/wordprocessingml\.(document|template)\.main|ms-word\.(document|template)\.macroEnabled\.main/i.test(types)) return 'docx';
  if (/spreadsheetml\.(sheet|template)\.main|ms-excel\.(sheet|template|addin)\.macroEnabled\.main/i.test(types)) return 'xlsx';
  if (/presentationml\.(presentation|template|slideshow)\.main|ms-powerpoint\.(presentation|template|slideshow)\.macroEnabled\.main/i.test(types)) return 'pptx';
  if (/ms-excel\.sheet\.binary/i.test(types)) throw new FileProblem('the .xlsb format cannot be read – save it as an Excel workbook (.xlsx)');
  if (/^\.(docx|xlsx|pptx|odt|ods|odp)$/i.test(extname(name))) throw new FileProblem(`it is not really a ${extname(name).toLowerCase()} file, or it is damaged`);
  throw new FileProblem('packed files cannot be read – unpack it and attach what is in it');
}

/** the text of a file that is not a picture */
export async function extract(path: string, type: FileType, max: number = LIMITS.textChars): Promise<Extracted> {
  const r = type === 'pdf' ? await pdfText(path, max)
    : type === 'text' ? { text: plainText(await readFile(path)) }
      : type === 'odt' || type === 'ods' || type === 'odp' ? await odfText(await Parts.open(path), max)
        : type === 'docx' ? await docxText(await Parts.open(path))
          : type === 'xlsx' ? await xlsxText(await Parts.open(path), max)
            : type === 'pptx' ? await pptxText(await Parts.open(path))
              : type === 'doc' || type === 'xls' ? oldText(await readFile(path), type, max)
                : { text: '' };
  // (a zero byte ends the text for some programs, the others are for a printer or a terminal)
  const text = r.text.replace(/\r\n?/g, '\n').replace(/[\0-\x08\x0b\x0c\x0e-\x1f]/g, '');
  // (a picture's place alone says nothing; one that was described does)
  if (!text.replaceAll('[picture]', '').trim()) {
    throw new FileProblem(type === 'pdf' ? 'there is no text in this PDF, only pictures (a scan) – attach its pages as pictures' : r.pictures ? 'there is no text in it, only pictures – attach the pictures themselves' : 'there is no text in it');
  }
  // (what an Excel file has beside its rows – formulas, comments – may go a little over)
  if (text.length <= max || (r.until && text.length <= max * 1.1)) return { ...r, text };
  // not in the middle of a line, nor of a letter
  const nl = text.lastIndexOf('\n', max);
  const end = nl > max * 0.9 ? nl : /[\uD800-\uDBFF]/.test(text[max - 1]) ? max - 1 : max;
  return { ...r, text: text.slice(0, end), until: `the first ${max.toLocaleString('en-US')} characters` };
}

const oldText = (b: Buffer, type: 'doc' | 'xls', max: number): Extracted => {
  if (type === 'xls' && isBareXls(b)) return bareXlsText(b, max);
  const f = broken(() => new Compound(b));
  return type === 'doc' ? docText(f) : xlsText(f, max);
};

function plainText(b: Buffer): string {
  if (b[0] === 0xff && b[1] === 0xfe) return b.toString('utf16le', 2);
  if (b[0] === 0xfe && b[1] === 0xff) return Buffer.from(b.subarray(2, b.length - (b.length % 2))).swap16().toString('utf16le');
  return decodeText(b).text;
}

interface PdfItem { str?: string; hasEOL?: boolean }
interface PdfPage { getTextContent(): Promise<{ items: PdfItem[] }>; getAnnotations(): Promise<Array<{ subtype?: string; fieldName?: string; fieldValue?: unknown; radioButton?: boolean; buttonValue?: unknown; contentsObj?: { str?: string }; titleObj?: { str?: string } }>>; cleanup(): void }
interface PdfDocument { numPages: number; getPage(n: number): Promise<PdfPage>; getFieldObjects(): Promise<unknown> }

async function pdfText(path: string, max: number): Promise<Extracted> {
  // Mozilla's PDF.js (licenses/pdfjs), put next to this file by the build
  forOlderNode();
  const { getDocument } = (await import(new URL('./pdfjs.mjs', import.meta.url).href)) as { getDocument(o: Record<string, unknown>): { promise: Promise<PdfDocument>; destroy(): Promise<void> } };
  let doc: PdfDocument;
  // Chinese, Japanese and Korean text whose fonts are not in the file is only numbers of letters, and which letter each
  // one is stands in tables (4 MB) that are not here: such a text is left out, and that is said
  let foreign = false;
  class NoTables { fetch(o: { kind: string }): Promise<never> { if (o.kind === 'cMapUrl') foreign = true; return Promise.reject(new Error('not here')); } }
  const task = getDocument({ BinaryDataFactory: NoTables, useWorkerFetch: false, data: new Uint8Array(await readFile(path)), verbosity: 0, isEvalSupported: false, useSystemFonts: false, disableFontFace: true, stopAtErrors: false });
  try {
    doc = await task.promise;
  } catch (e) {
    if ((e as Error).name === 'PasswordException') throw new FileProblem(LOCKED);
    throw new FileProblem(DAMAGED);
  }
  const out: string[] = [];
  const empty: number[] = [];
  const bad: number[] = [];
  let left = max;
  let until = '';
  try {
    const form = await doc.getFieldObjects().catch(() => null);
    for (let n = 1; n <= doc.numPages; n++) {
      let text = '';
      try {
        const page = await doc.getPage(n);
        text = (await page.getTextContent()).items.map((i) => (i.str ?? '') + (i.hasEOL ? '\n' : '')).join('');
        // what was written on the page: words that stand on it, and notes with their author
        const marks = await page.getAnnotations().catch(() => []);
        const on = marks.filter((a) => a.contentsObj?.str?.trim() && !['Widget', 'Popup', 'Link'].includes(a.subtype ?? '')).map((a) => (a.subtype === 'FreeText' ? a.contentsObj!.str!.trim() : `[comment${a.titleObj?.str ? ` by ${a.titleObj.str}` : ''}: ${a.contentsObj!.str!.trim()}]`));
        if (on.length) text += `\n\n${on.join('\n')}`;
        if (form) {
          // (a group of round buttons has the chosen one's value in each of them)
          const filled = marks.filter((a) => a.subtype === 'Widget' && a.fieldValue && a.fieldValue !== 'Off' && !(a.radioButton && a.buttonValue !== a.fieldValue));
          if (filled.length) text += `\n\nForm fields: ${filled.map((a) => `${a.fieldName}: ${String(a.fieldValue)}`).join('; ')}`;
        }
        page.cleanup();
      } catch {
        bad.push(n);
        continue;
      }
      text = text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
      if (!text) { empty.push(n); continue; }
      const block = `--- page ${n} ---\n${text}`;
      if (out.length && left < block.length) { until = `page ${n}`; break; }
      out.push(block);
      left -= block.length + 2;
    }
  } finally {
    await task.destroy().catch(() => undefined);
  }
  const lost = 'text in Chinese, Japanese or Korean could not be read: its fonts are not in the file';
  if (!out.length && foreign) throw new FileProblem(`its ${lost} – save it with its fonts, or attach its pages as pictures`);
  if (!out.length && bad.length) throw new FileProblem(DAMAGED);
  const pages = (l: number[]): string => `page${l.length === 1 ? '' : 's'} ${l.slice(0, 20).join(', ')}${l.length > 20 ? ` and ${l.length - 20} more` : ''}`;
  const notes = [...(foreign ? [lost] : []), ...(empty.length && out.length ? [`no text on ${pages(empty)} (pictures or empty)`] : []), ...(bad.length ? [`${pages(bad)} could not be read`] : [])];
  return { text: out.join('\n\n'), size: `${doc.numPages} page${doc.numPages === 1 ? '' : 's'}`, ...(notes.length ? { notes } : {}), ...(until ? { until } : {}) };
}
